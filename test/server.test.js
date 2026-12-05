const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const net = require('node:net');
const WebSocket = require('ws');

let serverProcess;
let baseUrl;
let dataRoot;

async function reservePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function startServer() {
  const port = await reservePort();
  baseUrl = `http://127.0.0.1:${port}`;
  serverProcess = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), PEEK_DATA_DIR: dataRoot },
    stdio: 'ignore'
  });

  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (serverProcess.exitCode !== null) throw new Error('Peek server exited before becoming ready.');
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Peek server did not become ready.');
}

async function stopServer() {
  if (serverProcess && serverProcess.exitCode === null) {
    const exited = new Promise((resolve) => serverProcess.once('exit', resolve));
    serverProcess.kill('SIGTERM');
    await exited;
  }
  if (dataRoot) fs.rmSync(dataRoot, { recursive: true, force: true });
}

async function requestJson(pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  return { response, body: await response.json() };
}

function waitForSocketMessage(socket, predicate) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off('message', onMessage);
      reject(new Error('Timed out waiting for a WebSocket message.'));
    }, 2500);
    function onMessage(raw) {
      const message = JSON.parse(String(raw));
      if (!predicate(message)) return;
      clearTimeout(timeout);
      socket.off('message', onMessage);
      resolve(message);
    }
    socket.on('message', onMessage);
  });
}

async function joinSocket(roomId, key, user) {
  const socketUrl = baseUrl.replace(/^http/, 'ws');
  const socket = new WebSocket(socketUrl);
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  const firstSnapshot = waitForSocketMessage(socket, (message) => message.type === 'snapshot');
  socket.send(JSON.stringify({ type: 'join', roomId, key, user }));
  await firstSnapshot;
  return socket;
}

test('share roles and boss settings are enforced over HTTP and WebSocket', async (t) => {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'peek-server-test-'));
  await startServer();
  t.after(stopServer);

  const home = await fetch(`${baseUrl}/`);
  assert.equal(home.status, 200);
  const homepage = await home.text();
  assert.match(homepage, /Good work gets/);
  assert.match(homepage, /\/assets\/images\/peek-list\.webp/);
  assert.doesNotMatch(homepage, /placehold\.co/);
  assert.match(home.headers.get('cache-control'), /no-store/);
  assert.doesNotMatch(homepage, /serviceWorker\.register/);
  assert.equal((await fetch(`${baseUrl}/login`)).status, 200);
  const appPage = await fetch(`${baseUrl}/app`);
  assert.equal(appPage.status, 200);
  assert.match(appPage.headers.get('cache-control'), /no-store/);
  const appHtml = await appPage.text();
  assert.doesNotMatch(appHtml, /serviceWorker\.register/);
  assert.match(appHtml, /id="appSidebar"/);
  assert.match(appHtml, /id="dashboard"/);
  assert.match(appHtml, /id="workspace"/);
  const legacyAppPage = await fetch(`${baseUrl}/app.html`);
  assert.equal(legacyAppPage.status, 200);
  assert.equal(await legacyAppPage.text(), appHtml);
  assert.equal((await fetch(`${baseUrl}/login.html`)).status, 200);
  const appScript = await fetch(`${baseUrl}/app.js`);
  assert.equal(appScript.status, 200);
  assert.match(appScript.headers.get('cache-control'), /no-store/);
  assert.equal((await fetch(`${baseUrl}/landing.js`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/landing.css`)).status, 200);
  const appStyles = await fetch(`${baseUrl}/styles.css`);
  assert.equal(appStyles.status, 200);
  assert.match(appStyles.headers.get('cache-control'), /no-store/);
  const workerResponse = await fetch(`${baseUrl}/service-worker.js`);
  assert.equal(workerResponse.status, 200);
  assert.match(workerResponse.headers.get('cache-control'), /no-store/);
  assert.match(await workerResponse.text(), /unregister/);
  assert.equal((await fetch(`${baseUrl}/assets/noto-peeking.webp`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/assets/noto-peeking.gif`)).status, 200);

  const created = await requestJson('/api/rooms', {
    method: 'POST',
    body: JSON.stringify({ title: 'Release checklist', ownerName: 'Owner <One>' })
  });
  assert.equal(created.response.status, 201);
  const { roomId, key: ownerKey } = created.body;

  const ownerPage = await fetch(`${baseUrl}/app?room=${roomId}&key=${ownerKey}`);
  const ownerHtml = await ownerPage.text();
  assert.match(ownerHtml, /data-owner-name="Owner &lt;One&gt;"/);
  assert.match(ownerHtml, /data-is-owner="true"/);
  assert.match(ownerHtml, /data-owner-role="owner"/);
  const unauthorizedOwnerPage = await fetch(`${baseUrl}/app?room=${roomId}&key=invalid`);
  const unauthorizedOwnerHtml = await unauthorizedOwnerPage.text();
  assert.match(unauthorizedOwnerHtml, /data-owner-name=""/);
  assert.match(unauthorizedOwnerHtml, /data-is-owner="false"/);
  assert.doesNotMatch(unauthorizedOwnerHtml, /Owner &lt;One&gt;/);

  const missingRoom = await requestJson('/api/rooms/uninvited-room?key=invalid');
  assert.equal(missingRoom.response.status, 403);
  assert.equal(fs.existsSync(path.join(dataRoot, 'data', 'rooms', 'uninvited-room.json')), false);

  const viewerInvite = await requestJson(`/api/rooms/${roomId}/shares`, {
    method: 'POST',
    body: JSON.stringify({ key: ownerKey, role: 'viewer' })
  });
  const bossInvite = await requestJson(`/api/rooms/${roomId}/shares`, {
    method: 'POST',
    body: JSON.stringify({ key: ownerKey, role: 'boss' })
  });
  assert.equal(viewerInvite.response.status, 201);
  assert.equal(bossInvite.response.status, 201);

  const viewer = await requestJson(`/api/rooms/${roomId}?key=${viewerInvite.body.key}`);
  assert.equal(viewer.body.role, 'viewer');
  assert.equal(viewer.body.ownerName, 'Owner <One>');
  assert.equal(viewer.body.ownerRole, 'owner');
  assert.equal('chat' in viewer.body, false);
  assert.equal('collaborators' in viewer.body, false);
  assert.equal('settings' in viewer.body, false);

  const unauthorizedShare = await requestJson(`/api/rooms/${roomId}/shares`, {
    method: 'POST',
    body: JSON.stringify({ key: viewerInvite.body.key, role: 'editor' })
  });
  assert.equal(unauthorizedShare.response.status, 403);

  const bossSocket = await joinSocket(roomId, bossInvite.body.key, 'Boss');
  const deniedAdd = waitForSocketMessage(bossSocket, (message) => message.type === 'error');
  bossSocket.send(JSON.stringify({ type: 'todo:add', text: 'Unapproved task' }));
  assert.match((await deniedAdd).message, /cannot add tasks/i);

  await requestJson(`/api/rooms/${roomId}/settings`, {
    method: 'PATCH',
    body: JSON.stringify({ key: ownerKey, allowBossAdd: true, allowBossEdit: false })
  });
  const addedTask = waitForSocketMessage(bossSocket, (message) =>
    message.type === 'snapshot' && message.todos.some((todo) => todo.text === 'Approved task'));
  bossSocket.send(JSON.stringify({ type: 'todo:add', text: 'Approved task' }));
  const updated = await addedTask;
  const task = updated.todos.find((todo) => todo.text === 'Approved task');
  assert.equal(task.author, 'Boss');

  const deniedEdit = waitForSocketMessage(bossSocket, (message) => message.type === 'error');
  bossSocket.send(JSON.stringify({ type: 'todo:toggle', todoId: task.id }));
  assert.match((await deniedEdit).message, /cannot edit tasks/i);

  await requestJson(`/api/rooms/${roomId}/settings`, {
    method: 'PATCH',
    body: JSON.stringify({ key: ownerKey, allowBossAdd: true, allowBossEdit: true })
  });
  const editedTask = waitForSocketMessage(bossSocket, (message) =>
    message.type === 'snapshot' && message.todos.some((todo) => todo.id === task.id && todo.done));
  bossSocket.send(JSON.stringify({ type: 'todo:toggle', todoId: task.id }));
  await editedTask;

  const ownerSocket = await joinSocket(roomId, ownerKey, 'Owner');
  const secondTaskSnapshot = waitForSocketMessage(bossSocket, (message) =>
    message.type === 'snapshot' && message.todos.some((todo) => todo.text === 'Second task'));
  bossSocket.send(JSON.stringify({ type: 'todo:add', text: 'Second task' }));
  const secondTask = (await secondTaskSnapshot).todos.find((todo) => todo.text === 'Second task');
  const expectedOrder = [secondTask.id, task.id];
  const reorderedForOwner = waitForSocketMessage(ownerSocket, (message) =>
    message.type === 'snapshot' && message.todos.map((todo) => todo.id).join(',') === expectedOrder.join(','));
  const reorderedForBoss = waitForSocketMessage(bossSocket, (message) =>
    message.type === 'snapshot' && message.todos.map((todo) => todo.id).join(',') === expectedOrder.join(','));
  bossSocket.send(JSON.stringify({ type: 'todo:reorder', todoIds: expectedOrder }));
  assert.deepEqual((await reorderedForOwner).todos.map((todo) => todo.id), expectedOrder);
  assert.deepEqual((await reorderedForBoss).todos.map((todo) => todo.id), expectedOrder);

  const bossChat = waitForSocketMessage(bossSocket, (message) =>
    message.type === 'snapshot' && message.chat.some((chat) => chat.text === 'Status update'));
  bossSocket.send(JSON.stringify({ type: 'chat', text: 'Status update' }));
  assert.equal((await bossChat).chat.find((chat) => chat.text === 'Status update').role, 'boss');

  const viewerSocket = await joinSocket(roomId, viewerInvite.body.key, 'Observer');
  const deniedChat = waitForSocketMessage(viewerSocket, (message) => message.type === 'error');
  viewerSocket.send(JSON.stringify({ type: 'chat', text: 'Can I join in?' }));
  assert.match((await deniedChat).message, /read-only/i);
  bossSocket.close();
  viewerSocket.close();
  ownerSocket.close();
});
