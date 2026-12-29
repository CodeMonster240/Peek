require('dotenv').config();

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const http = require('http');
const { Resend } = require('resend');
const { WebSocketServer } = require('ws');
const { createStore, hashAccessToken } = require('./src/store');
const { addTodo, toggleTodo, deleteTodo, editTodo, reorderTodos, addChatMessage } = require('./src/roomState');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
const dataRoot = process.env.PEEK_DATA_DIR || __dirname;
const store = createStore({ root: dataRoot });
const roomSockets = new Map();
const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

store.ensureStorage();
app.use(express.json({ limit: '16kb' }));

function getRoomAccess(roomId, token) {
  const room = store.findRoom(roomId);
  if (!room) return null;
  const role = store.getRole(room, token);
  return role ? { room, role } : null;
}

function serializeRoom(room, role, peers = []) {
  const result = {
    id: room.id,
    title: room.title,
    ownerName: room.ownerName,
    ownerRole: 'owner',
    updatedAt: room.updatedAt,
    todos: room.todos,
    role,
    settings: role === 'viewer' ? undefined : room.settings
  };
  if (role !== 'viewer') {
    result.chat = room.chat;
    result.collaborators = peers.map(({ user, role: peerRole, activity }) => ({
      user,
      role: peerRole,
      activity
    }));
  }
  return result;
}

function snapshotFor(roomId, role) {
  const room = store.loadRoom(roomId);
  const peers = [...(roomSockets.get(roomId) || [])]
    .filter((socket) => socket.readyState === socket.OPEN)
    .map((socket) => socket.presence);
  return { type: 'snapshot', ...serializeRoom(room, role, peers) };
}

function broadcastRoom(roomId) {
  for (const socket of roomSockets.get(roomId) || []) {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify(snapshotFor(roomId, socket.presence.role)));
    }
  }
}

function leaveRoom(socket) {
  if (!socket.roomId) return;
  const roomId = socket.roomId;
  const peers = roomSockets.get(roomId);
  peers?.delete(socket);
  if (peers?.size === 0) roomSockets.delete(roomId);
  socket.roomId = null;
  socket.presence = null;
  broadcastRoom(roomId);
}

function sendSocketError(socket, message) {
  if (socket.readyState === socket.OPEN) {
    socket.send(JSON.stringify({ type: 'error', message }));
  }
}

function canManageTasks(role, settings, action) {
  if (role === 'owner' || role === 'editor') return true;
  return role === 'boss' && (action === 'add' ? settings.allowBossAdd : settings.allowBossEdit);
}

function cleanUser(value) {
  const user = String(value || '').trim().slice(0, 32);
  return user || 'Collaborator';
}

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

app.post('/api/rooms', (req, res) => {
  const title = String(req.body.title || '').trim().slice(0, 80) || 'Untitled list';
  const ownerToken = crypto.randomBytes(32).toString('base64url');
  const room = {
    id: crypto.randomBytes(9).toString('base64url'),
    title,
    ownerName: cleanUser(req.body.ownerName),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ownerTokenHash: hashAccessToken(ownerToken),
    settings: { allowBossAdd: false, allowBossEdit: false },
    todos: [],
    chat: [],
    shares: []
  };
  const created = store.createRoom(room);
  res.status(201).json({ roomId: created.id, key: ownerToken });
});

app.get('/api/rooms/:roomId', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const access = getRoomAccess(req.params.roomId, req.query.key);
  if (!access) return res.status(403).json({ error: 'This room link is not valid.' });
  res.json(serializeRoom(access.room, access.role));
});

app.post('/api/rooms/:roomId/shares', (req, res) => {
  const { room, role } = getRoomAccess(req.params.roomId, req.body.key) || {};
  if (!room || role !== 'owner') return res.status(403).json({ error: 'Only the list owner can create share links.' });
  if (!['viewer', 'editor', 'boss'].includes(req.body.role)) {
    return res.status(400).json({ error: 'Choose Viewer, Editor, or Boss.' });
  }

  const token = crypto.randomBytes(32).toString('base64url');
  room.shares.push({
    tokenHash: hashAccessToken(token),
    role: req.body.role,
    createdAt: new Date().toISOString()
  });
  room.updatedAt = new Date().toISOString();
  store.saveRoom(room.id);
  res.status(201).json({ key: token, role: req.body.role });
});

app.post('/api/rooms/:roomId/email', async (req, res) => {
  const { room, role } = getRoomAccess(req.params.roomId, req.body.key) || {};
  if (!room || role !== 'owner') return res.status(403).json({ error: 'Only the list owner can invite collaborators.' });
  if (!['viewer', 'editor', 'boss'].includes(req.body.role)) {
    return res.status(400).json({ error: 'Choose Viewer, Editor, or Boss.' });
  }
  const email = String(req.body.email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  if (!resend || !process.env.RESEND_FROM_EMAIL) {
    return res.status(503).json({ error: 'Email invitations need RESEND_API_KEY and RESEND_FROM_EMAIL in your environment.' });
  }

  const token = crypto.randomBytes(32).toString('base64url');
  const baseUrl = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  const inviteUrl = new URL('/app', baseUrl);
  inviteUrl.searchParams.set('room', room.id);
  inviteUrl.searchParams.set('key', token);
  const roleLabel = req.body.role[0].toUpperCase() + req.body.role.slice(1);
  const safeTitle = room.title.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  const { error } = await resend.emails.send({
    from: process.env.RESEND_FROM_EMAIL,
    to: email,
    subject: `You're invited to Peek: ${room.title}`,
    html: `<p>You have been invited to <strong>${safeTitle}</strong> as a ${roleLabel}.</p><p><a href="${inviteUrl.toString()}">Open the shared list</a></p>`
  });
  if (error) {
    console.error('Resend invitation failed:', error.message);
    return res.status(502).json({ error: 'Resend could not deliver the invitation.' });
  }

  room.shares.push({ tokenHash: hashAccessToken(token), role: req.body.role, createdAt: new Date().toISOString() });
  room.updatedAt = new Date().toISOString();
  store.saveRoom(room.id);
  res.status(202).json({ sent: true });
});

app.patch('/api/rooms/:roomId/settings', (req, res) => {
  const { room, role } = getRoomAccess(req.params.roomId, req.body.key) || {};
  if (!room || role !== 'owner') return res.status(403).json({ error: 'Only the list owner can change settings.' });
  if (typeof req.body.allowBossAdd !== 'boolean' || typeof req.body.allowBossEdit !== 'boolean') {
    return res.status(400).json({ error: 'Boss permissions must be on or off.' });
  }
  room.settings = { allowBossAdd: req.body.allowBossAdd, allowBossEdit: req.body.allowBossEdit };
  room.updatedAt = new Date().toISOString();
  store.saveRoom(room.id);
  broadcastRoom(room.id);
  res.json({ settings: room.settings });
});

app.get(['/app', '/app.html', '/controller', '/viewboard'], (req, res) => {
  res.set('Cache-Control', 'no-store');
  const access = getRoomAccess(req.query.room, req.query.key);
  res.render('app', {
    ownerName: access?.room.ownerName || '',
    isOwner: access?.role === 'owner',
    ownerRole: access ? 'owner' : ''
  });
});
app.get('/login', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile('login.html', { root: path.join(__dirname, 'public') });
});

app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders(res, filePath) {
    if (['.css', '.html', '.js'].includes(path.extname(filePath))) {
      res.setHeader('Cache-Control', 'no-store');
    }
  }
}));

wss.on('connection', (socket) => {
  socket.on('message', (raw) => {
    let data;
    try {
      data = JSON.parse(String(raw));
    } catch {
      sendSocketError(socket, 'That message could not be read.');
      return;
    }

    if (data.type === 'join') {
      const roomId = store.safeRoomId(data.roomId);
      const access = getRoomAccess(roomId, data.key);
      if (!access) {
        leaveRoom(socket);
        sendSocketError(socket, 'This room link is not valid.');
        socket.close(1008, 'Invalid room access');
        return;
      }

      leaveRoom(socket);
      socket.roomId = roomId;
      socket.presence = { user: cleanUser(data.user), role: access.role, activity: 'just arrived' };
      if (!roomSockets.has(roomId)) roomSockets.set(roomId, new Set());
      roomSockets.get(roomId).add(socket);
      socket.send(JSON.stringify(snapshotFor(roomId, access.role)));
      broadcastRoom(roomId);
      return;
    }

    if (!socket.roomId || !socket.presence) return;
    const roomId = socket.roomId;
    const room = store.loadRoom(roomId);
    const { role } = socket.presence;
    let changed = false;

    if (data.type === 'todo:add') {
      if (!canManageTasks(role, room.settings, 'add')) {
        sendSocketError(socket, 'Your role cannot add tasks.');
        return;
      }
      const text = String(data.text || '').trim();
      if (!text || text.length > 240) {
        sendSocketError(socket, 'Tasks must be between 1 and 240 characters.');
        return;
      }
      addTodo(room, text, socket.presence.user);
      socket.presence.activity = 'adding a task';
      changed = true;
    } else if (data.type === 'todo:toggle' || data.type === 'todo:delete' || data.type === 'todo:edit' || data.type === 'todo:reorder') {
      if (!canManageTasks(role, room.settings, 'edit')) {
        sendSocketError(socket, 'Your role cannot edit tasks.');
        return;
      }
      if (data.type === 'todo:reorder' && !reorderTodos(room, data.todoIds)) {
        sendSocketError(socket, 'The task order is no longer current. Refresh the list and try again.');
        return;
      }
      if (data.type === 'todo:toggle') toggleTodo(room, data.todoId);
      if (data.type === 'todo:delete') deleteTodo(room, data.todoId);
      if (data.type === 'todo:edit') editTodo(room, data.todoId, data.text);
      socket.presence.activity = 'editing the list';
      changed = true;
    } else if (data.type === 'chat') {
      if (role === 'viewer') {
        sendSocketError(socket, 'Viewer links are read-only.');
        return;
      }
      const text = String(data.text || '').trim();
      if (!text || text.length > 500) {
        sendSocketError(socket, 'Messages must be between 1 and 500 characters.');
        return;
      }
      addChatMessage(room, { user: socket.presence.user, role, text });
      socket.presence.activity = 'in the side chat';
      changed = true;
    } else if (data.type === 'activity') {
      if (role !== 'viewer') {
        const activity = String(data.activity || '');
        if (['reviewing the list', 'in the side chat', 'editing the list'].includes(activity)) {
          socket.presence.activity = activity;
          broadcastRoom(roomId);
        }
      }
      return;
    } else if (data.type === 'identity') {
      socket.presence.user = cleanUser(data.user);
      broadcastRoom(roomId);
      return;
    } else {
      sendSocketError(socket, 'That action is not available.');
      return;
    }

    if (changed) {
      room.updatedAt = new Date().toISOString();
      store.saveRoom(roomId);
      broadcastRoom(roomId);
    }
  });

  socket.on('close', () => {
    leaveRoom(socket);
  });
});

const port = Number(process.env.PORT || 3000);
server.listen(port, () => {
  console.log(`Peek running at http://localhost:${port}`);
  console.log(`Data stored under: ${path.join(dataRoot, 'data')}`);
});
