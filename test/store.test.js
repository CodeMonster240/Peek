const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStore, hashAccessToken } = require('../src/store');
const { addTodo, addChatMessage, editTodo, reorderTodos, normalizeRoom } = require('../src/roomState');

test('createStore auto-generates data folder and room files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'peek-test-'));
  const store = createStore({ root });

  store.ensureStorage();
  const room = store.loadRoom('team-room');

  assert.equal(room.id, 'team-room');
  assert.equal(fs.existsSync(path.join(root, 'data')), true);
  assert.equal(fs.existsSync(path.join(root, 'data', 'users.json')), true);
  assert.equal(fs.existsSync(path.join(root, 'data', 'rooms', 'main.json')), true);
  assert.equal(fs.existsSync(path.join(root, 'data', 'rooms', 'team-room.json')), true);
});

test('startup preserves existing user and room data', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'peek-test-'));
  const rooms = path.join(root, 'data', 'rooms');
  fs.mkdirSync(rooms, { recursive: true });
  const users = { users: [{ id: 'human', name: 'Keep this user' }] };
  const mainRoom = {
    id: 'main',
    todos: [{ id: 'saved-task', text: 'Keep this task', done: false }],
    chat: []
  };
  fs.writeFileSync(path.join(root, 'data', 'users.json'), JSON.stringify(users));
  fs.writeFileSync(path.join(rooms, 'main.json'), JSON.stringify(mainRoom));

  const store = createStore({ root });
  store.ensureStorage();

  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'data', 'users.json'), 'utf8')), users);
  assert.equal(store.loadRoom('main').todos[0].text, 'Keep this task');
});

test('room updates are persisted', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'peek-test-'));
  const store = createStore({ root });
  const room = store.loadRoom('persist-room');

  addTodo(room, 'ship prototype', 'Default Human');
  addChatMessage(room, { user: 'Boss', mode: 'yell', text: 'STATUS???' });
  store.saveRoom('persist-room');

  const file = path.join(root, 'data', 'rooms', 'persist-room.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));

  assert.equal(saved.todos.length, 1);
  assert.equal(saved.chat.length, 1);
  assert.equal(saved.chat[0].mode, 'yell');
});

test('new rooms keep role credentials hashed and boss permissions off by default', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'peek-test-'));
  const store = createStore({ root });
  const ownerKey = 'owner-secret-with-enough-entropy';
  const shareKey = 'share-secret-with-enough-entropy';
  const room = store.createRoom({
    id: 'new-room',
    title: 'Release checklist',
    ownerName: 'Room Owner',
    ownerTokenHash: hashAccessToken(ownerKey),
    settings: { allowBossAdd: false, allowBossEdit: false },
    todos: [],
    chat: [],
    shares: [{ tokenHash: hashAccessToken(shareKey), role: 'boss' }]
  });

  assert.equal(store.getRole(room, ownerKey), 'owner');
  assert.equal(store.getRole(room, shareKey), 'boss');
  assert.equal(store.getRole(room, 'not-the-key'), null);
  assert.equal(room.ownerName, 'Room Owner');
  assert.deepEqual(room.settings, { allowBossAdd: false, allowBossEdit: false });
  assert.equal(JSON.stringify(room).includes(ownerKey), false);
  assert.equal(JSON.stringify(room).includes(shareKey), false);
});

test('legacy rooms gain safe defaults without losing their existing tasks', () => {
  const room = normalizeRoom({
    id: 'legacy',
    todos: [{ id: 'one', text: 'Keep this task', done: false }],
    chat: []
  });

  assert.equal(room.todos[0].text, 'Keep this task');
  assert.deepEqual(room.settings, { allowBossAdd: false, allowBossEdit: false });
  assert.equal(room.title, 'Untitled list');
  assert.equal(room.ownerName, 'Collaborator');
});

test('editTodo updates a matching task and ignores empty replacement text', () => {
  const room = normalizeRoom({ id: 'edit-room', todos: [{ id: 'one', text: 'Draft' }], chat: [] });
  editTodo(room, 'one', 'Final draft');
  editTodo(room, 'one', '   ');

  assert.equal(room.todos[0].text, 'Final draft');
});

test('reorderTodos persists a complete valid task order and rejects stale or duplicate IDs', () => {
  const room = normalizeRoom({
    id: 'reorder-room',
    todos: [{ id: 'one', text: 'First' }, { id: 'two', text: 'Second' }],
    chat: []
  });

  assert.equal(reorderTodos(room, ['two', 'one']), true);
  assert.deepEqual(room.todos.map((todo) => todo.id), ['two', 'one']);
  assert.equal(reorderTodos(room, ['one', 'one']), false);
  assert.deepEqual(room.todos.map((todo) => todo.id), ['two', 'one']);
  assert.equal(reorderTodos(room, ['missing', 'one']), false);
  assert.deepEqual(room.todos.map((todo) => todo.id), ['two', 'one']);
});
