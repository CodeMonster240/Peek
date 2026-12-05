const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { normalizeRoom } = require('./roomState');

function safeRoomId(roomId) {
  const trimmed = String(roomId || '').trim();
  if (!trimmed) {
    return 'main';
  }
  return trimmed.replace(/[^a-zA-Z0-9-_]/g, '').slice(0, 64) || 'main';
}

function createStore(options = {}) {
  const root = options.root || process.cwd();
  const dataDir = options.dataDir || path.join(root, 'data');
  const roomsDir = path.join(dataDir, 'rooms');
  const usersFile = path.join(dataDir, 'users.json');
  const roomCache = new Map();

  function ensureStorage() {
    fs.mkdirSync(roomsDir, { recursive: true });

    if (!fs.existsSync(usersFile)) {
      const defaultUsers = { users: [{ id: 'default-user', name: 'Default Human' }] };
      fs.writeFileSync(usersFile, JSON.stringify(defaultUsers, null, 2));
    }

    const defaultRoomFile = path.join(roomsDir, 'main.json');
    if (!fs.existsSync(defaultRoomFile)) {
      const mainRoom = normalizeRoom({ id: 'main', todos: [], chat: [] });
      fs.writeFileSync(defaultRoomFile, JSON.stringify(mainRoom, null, 2));
    }
  }

  function roomFile(roomId) {
    return path.join(roomsDir, `${safeRoomId(roomId)}.json`);
  }

  function writeRoomFile(file, room, exclusive = false) {
    const temporaryFile = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(temporaryFile, JSON.stringify(room, null, 2), { flag: 'wx' });
    try {
      if (exclusive && fs.existsSync(file)) {
        throw new Error('Room already exists');
      }
      fs.renameSync(temporaryFile, file);
    } catch (error) {
      fs.rmSync(temporaryFile, { force: true });
      throw error;
    }
  }

  function createRoom(roomData) {
    ensureStorage();
    const id = safeRoomId(roomData.id);
    const file = roomFile(id);
    if (fs.existsSync(file)) {
      throw new Error('Room already exists');
    }
    const room = normalizeRoom({ ...roomData, id });
    writeRoomFile(file, room, true);
    roomCache.set(id, room);
    return room;
  }

  function loadRoom(roomId) {
    ensureStorage();
    const id = safeRoomId(roomId);
    const file = roomFile(id);
    const existing = findRoom(id);
    if (existing) return existing;

    const room = normalizeRoom({ id, todos: [], chat: [] });
    writeRoomFile(file, room);
    roomCache.set(id, room);
    return room;
  }

  function findRoom(roomId) {
    ensureStorage();
    const id = safeRoomId(roomId);
    if (roomCache.has(id)) return roomCache.get(id);
    const file = roomFile(id);
    if (!fs.existsSync(file)) return null;
    const room = normalizeRoom(JSON.parse(fs.readFileSync(file, 'utf8')));
    room.id = id;
    roomCache.set(id, room);
    return room;
  }

  function saveRoom(roomId) {
    const id = safeRoomId(roomId);
    const room = loadRoom(id);
    writeRoomFile(roomFile(id), room);
  }

  function getRole(room, accessToken) {
    if (typeof accessToken !== 'string' || accessToken.length < 16) {
      return null;
    }
    const tokenHash = crypto.createHash('sha256').update(accessToken).digest();
    const matches = (storedHash) => {
      if (typeof storedHash !== 'string') return false;
      const expected = Buffer.from(storedHash, 'hex');
      return expected.length === tokenHash.length && crypto.timingSafeEqual(expected, tokenHash);
    };

    if (matches(room.ownerTokenHash)) {
      return 'owner';
    }
    const share = room.shares.find((item) => matches(item.tokenHash));
    return share?.role || null;
  }

  return {
    dataDir,
    roomsDir,
    usersFile,
    ensureStorage,
    createRoom,
    loadRoom,
    findRoom,
    saveRoom,
    safeRoomId,
    getRole
  };
}

module.exports = {
  createStore,
  hashAccessToken: (token) => crypto.createHash('sha256').update(token).digest('hex')
};
