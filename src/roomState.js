const { randomUUID } = require('crypto');

function normalizeRoom(room) {
  return {
    ...room,
    id: room.id,
    title: typeof room.title === 'string' && room.title.trim() ? room.title : 'Untitled list',
    ownerName: typeof room.ownerName === 'string' && room.ownerName.trim()
      ? room.ownerName.trim().slice(0, 32)
      : 'Collaborator',
    createdAt: room.createdAt || new Date().toISOString(),
    updatedAt: room.updatedAt || room.createdAt || new Date().toISOString(),
    settings: {
      allowBossAdd: room.settings?.allowBossAdd === true,
      allowBossEdit: room.settings?.allowBossEdit === true
    },
    todos: Array.isArray(room.todos) ? room.todos : [],
    chat: Array.isArray(room.chat) ? room.chat : [],
    shares: Array.isArray(room.shares) ? room.shares : []
  };
}

function addTodo(room, text, author) {
  const safeText = String(text || '').trim().slice(0, 240);
  if (!safeText) {
    return room;
  }

  room.todos.unshift({
    id: randomUUID(),
    text: safeText,
    done: false,
    author,
    createdAt: new Date().toISOString()
  });

  return room;
}

function toggleTodo(room, todoId) {
  const todo = room.todos.find((item) => item.id === todoId);
  if (todo) {
    todo.done = !todo.done;
  }
  return room;
}

function deleteTodo(room, todoId) {
  room.todos = room.todos.filter((item) => item.id !== todoId);
  return room;
}

function editTodo(room, todoId, text) {
  const todo = room.todos.find((item) => item.id === todoId);
  const safeText = String(text || '').trim().slice(0, 240);
  if (todo && safeText) {
    todo.text = safeText;
  }
  return room;
}

function reorderTodos(room, todoIds) {
  if (!Array.isArray(todoIds) || todoIds.length !== room.todos.length) return false;
  const todosById = new Map(room.todos.map((todo) => [todo.id, todo]));
  if (new Set(todoIds).size !== todoIds.length || todoIds.some((id) => !todosById.has(id))) {
    return false;
  }
  room.todos = todoIds.map((id) => todosById.get(id));
  return true;
}

function addChatMessage(room, payload) {
  const text = String(payload.text || '').trim().slice(0, 500);
  if (!text) {
    return room;
  }

  room.chat.push({
    id: randomUUID(),
    user: payload.user || 'Anonymous',
    mode: payload.mode === 'yell' ? 'yell' : 'say',
    role: payload.role === 'boss' ? 'boss' : 'member',
    text,
    createdAt: new Date().toISOString()
  });

  if (room.chat.length > 200) {
    room.chat = room.chat.slice(-200);
  }

  return room;
}

module.exports = {
  normalizeRoom,
  addTodo,
  toggleTodo,
  deleteTodo,
  editTodo,
  reorderTodos,
  addChatMessage
};
