const state = {
  roomId: null,
  key: null,
  role: null,
  room: null,
  socket: null,
  reconnectTimer: null,
  activity: 'reviewing the list',
  chatVisible: true,
  chatCollapsed: false,
  taskFilter: 'all',
  pointerDrag: null,
  dragSubmitted: false,
  dragExpectedOrder: null
};

const byId = (id) => document.getElementById(id);
const dashboard = byId('dashboard');
const workspace = byId('workspace');
const appShell = byId('appShell');
const toast = byId('toast');
let toastTimer;
let loaderFeedbackTimer;
let loaderStartedAt = 0;
let isLoading = true;

function renderIcons() {
  if (!window.lucide) {
    console.error('Lucide icons failed to load.');
    return;
  }
  window.lucide.createIcons();
}

renderIcons();

function updateDom(update) {
  update();
}

function readStorage(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    showToast('Your browser could not save this locally. The current page will still work.');
  }
}

function getName() {
  try {
    return localStorage.getItem('peek-display-name') || 'Collaborator';
  } catch {
    return 'Collaborator';
  }
}

function setName(name) {
  try {
    localStorage.setItem('peek-display-name', name);
  } catch {
    showToast('Your browser could not save your name locally.');
  }
}

function showToast(message, isError = false) {
  toast.textContent = message;
  toast.classList.toggle('is-error', isError);
  toast.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 3000);
}

function updateLoaderMessage() {
  if (!isLoading) return;
  if (!navigator.onLine) {
    byId('loaderMessage').textContent = 'No internet connection. Check your connection and try again.';
  } else if (Date.now() - loaderStartedAt >= 15000) {
    byId('loaderMessage').textContent = 'Still loading? Please check the server status.';
  } else {
    byId('loaderMessage').textContent = 'Getting things in order';
  }
}

function startLoaderFeedback(startedAt) {
  loaderStartedAt = startedAt;
  updateLoaderMessage();
  window.addEventListener('online', updateLoaderMessage);
  window.addEventListener('offline', updateLoaderMessage);
  loaderFeedbackTimer = setTimeout(updateLoaderMessage, Math.max(0, 15000 - (Date.now() - startedAt)));
}

function finishLoading(startedAt) {
  isLoading = false;
  clearTimeout(loaderFeedbackTimer);
  window.removeEventListener('online', updateLoaderMessage);
  window.removeEventListener('offline', updateLoaderMessage);
  const remaining = Math.max(0, 450 - (Date.now() - startedAt));
  setTimeout(() => byId('loader').classList.add('is-done'), remaining);
}

async function hasConnection() {
  if (!navigator.onLine) return false;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch('/health', { cache: 'no-store', signal: controller.signal });
    return response.ok;
  } catch (error) {
    if (error.name !== 'AbortError' && !(error instanceof TypeError)) {
      console.error('Connectivity check failed.', error);
    }
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function waitForConnection() {
  while (!(await hasConnection())) {
    await new Promise((resolve) => {
      const retryTimer = setTimeout(finishWait, 1500);
      function finishWait() {
        clearTimeout(retryTimer);
        window.removeEventListener('online', finishWait);
        resolve();
      }
      window.addEventListener('online', finishWait, { once: true });
    });
  }
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error('The server returned an unreadable response.');
  }
  if (!response.ok) throw new Error(payload.error || 'That request could not be completed.');
  return payload;
}

function getRecents() {
  const recents = readStorage('peek-recents', []);
  return Array.isArray(recents) ? recents.filter((item) => item && item.roomId) : [];
}

function saveRecent(room) {
  const recents = getRecents().filter((item) => item.roomId !== room.id);
  recents.push({
    roomId: room.id,
    title: room.title,
    role: state.role,
    updatedAt: room.updatedAt || new Date().toISOString(),
    key: state.role === 'owner' ? null : state.key
  });
  recents.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  writeStorage('peek-recents', recents.slice(0, 30));
  renderSidebar();
}

function formatRelativeDate(value) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return 'Recently';
  const elapsed = Math.max(0, Date.now() - time);
  const minutes = Math.floor(elapsed / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(time);
}

function showDashboard() {
  closeSocket();
  state.roomId = null;
  state.key = null;
  state.role = null;
  state.room = null;
  document.body.dataset.ownerName = '';
  document.body.dataset.isOwner = 'false';
  document.body.dataset.ownerRole = '';
  const url = new URL('/app', window.location.origin);
  history.pushState({}, '', url);
  updateDom(() => {
    workspace.hidden = true;
    dashboard.hidden = false;
    byId('identityButton').hidden = true;
    byId('connectionLabel').textContent = '';
    renderRecents();
  });
}

function renderRecents() {
  const list = byId('recentList');
  const recents = getRecents().sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  list.replaceChildren();
  byId('recentCount').textContent = recents.length ? `${recents.length} ${recents.length === 1 ? 'list' : 'lists'}` : '';
  byId('emptyState').hidden = recents.length > 0;
  list.hidden = recents.length === 0;
  renderSidebar();

  for (const recent of recents) {
    const link = document.createElement('a');
    link.className = 'recent-item';
    link.href = roomUrl(recent.roomId, recent.key || ownerKey(recent.roomId));
    link.addEventListener('click', (event) => {
      event.preventDefault();
      openRoom(recent.roomId, recent.key || ownerKey(recent.roomId));
    });

    const name = document.createElement('span');
    name.className = 'recent-name';
    name.textContent = recent.title || 'Untitled list';
    const role = document.createElement('span');
    role.className = 'role-tag';
    role.textContent = recent.role || 'owner';
    const updated = document.createElement('span');
    updated.className = 'recent-date';
    updated.textContent = formatRelativeDate(recent.updatedAt);
    link.append(name, role, updated);
    list.appendChild(link);
  }
}

function renderSidebar() {
  const list = byId('sidebarLists');
  if (!list) return;
  const dashboardLink = byId('dashboardLink');
  if (state.roomId) dashboardLink.removeAttribute('aria-current');
  else dashboardLink.setAttribute('aria-current', 'page');
  list.replaceChildren();
  const recents = getRecents().sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  for (const recent of recents) {
    const link = document.createElement('a');
    link.className = 'sidebar-link sidebar-list-link';
    link.href = roomUrl(recent.roomId, recent.key || ownerKey(recent.roomId));
    link.title = recent.title || 'Untitled list';
    link.setAttribute('aria-label', recent.title || 'Untitled list');
    if (recent.roomId === state.roomId) link.setAttribute('aria-current', 'page');
    link.addEventListener('click', (event) => {
      event.preventDefault();
      openRoom(recent.roomId, recent.key || ownerKey(recent.roomId));
      closeSidebarOnMobile();
    });

    const initial = document.createElement('span');
    initial.className = 'sidebar-list-initial';
    initial.setAttribute('aria-hidden', 'true');
    initial.textContent = (recent.title || '?').slice(0, 1).toUpperCase();
    const label = document.createElement('span');
    label.className = 'sidebar-link-label';
    label.textContent = recent.title || 'Untitled list';
    link.append(initial, label);
    list.appendChild(link);
  }
}

function closeSidebarOnMobile() {
  if (!window.matchMedia('(max-width: 680px)').matches) return;
  setSidebarCollapsed(true);
}

function setSidebarCollapsed(collapsed, persist = true) {
  appShell.classList.toggle('sidebar-collapsed', collapsed);
  const button = byId('sidebarToggle');
  button.setAttribute('aria-expanded', String(!collapsed));
  button.setAttribute('aria-label', collapsed ? 'Open navigation' : 'Collapse navigation');
  button.title = collapsed ? 'Open navigation' : 'Collapse navigation';
  byId('sidebarScrim').hidden = collapsed || !window.matchMedia('(max-width: 680px)').matches;
  if (persist) writeStorage('peek-sidebar-collapsed', collapsed);
}

setSidebarCollapsed(
  readStorage('peek-sidebar-collapsed', window.matchMedia('(max-width: 680px)').matches),
  false
);
window.addEventListener('resize', () => {
  const collapsed = appShell.classList.contains('sidebar-collapsed');
  byId('sidebarScrim').hidden = collapsed || !window.matchMedia('(max-width: 680px)').matches;
});

function ownerKey(roomId) {
  try {
    return localStorage.getItem(`peek-owner-${roomId}`);
  } catch {
    return null;
  }
}

function setOwnerKey(roomId, key) {
  try {
    localStorage.setItem(`peek-owner-${roomId}`, key);
  } catch {
    showToast('The owner key could not be saved. Keep this tab open to retain access.');
  }
}

function roomUrl(roomId, key) {
  const url = new URL('/app', window.location.origin);
  url.searchParams.set('room', roomId);
  if (key) url.searchParams.set('key', key);
  return url.toString();
}

async function openRoom(roomId, key, { retryOnNetworkError = false } = {}) {
  const swappingLists = Boolean(state.roomId && state.roomId !== roomId);
  const showEyesLoader = !isLoading && !swappingLists;
  const loadingStartedAt = showEyesLoader ? Date.now() : null;
  if (showEyesLoader) {
    isLoading = true;
    byId('loader').classList.remove('is-done');
    startLoaderFeedback(loadingStartedAt);
  }
  closeSocket();
  state.roomId = roomId;
  state.key = key;
  state.taskFilter = 'all';
  renderSidebar();
  const url = new URL('/app', window.location.origin);
  url.searchParams.set('room', roomId);
  if (key && !ownerKey(roomId)) url.searchParams.set('key', key);
  if (retryOnNetworkError) history.replaceState({}, '', url);
  else history.pushState({}, '', url);
  updateDom(() => {
    dashboard.hidden = true;
    workspace.hidden = false;
    byId('identityButton').hidden = false;
    byId('identityButton').textContent = getName();
    byId('connectionLabel').textContent = 'Connecting…';
    if (swappingLists) {
      byId('workspaceGrid').setAttribute('aria-busy', 'true');
      byId('workspaceGrid').classList.add('panel-hidden');
      byId('roomTitle').textContent = 'Loading list…';
      byId('roomSummary').textContent = '';
      byId('taskCount').textContent = '';
      byId('progressLabel').textContent = '';
      byId('ownerActions').hidden = true;
      byId('chatToggle').hidden = true;
      byId('sidePanel').hidden = true;
      showTaskSkeletons();
    } else {
      byId('taskList').replaceChildren();
    }
  });

  try {
    const room = await requestJson(`/api/rooms/${encodeURIComponent(roomId)}?key=${encodeURIComponent(key || '')}`);
    state.role = room.role;
    state.room = room;
    renderWorkspace(room);
    saveRecent(room);
    connectSocket();
    return true;
  } catch (error) {
    if (retryOnNetworkError && error instanceof TypeError) return false;
    showToast(error.message, true);
    showDashboard();
    return true;
  } finally {
    if (showEyesLoader) finishLoading(loadingStartedAt);
  }
}

function renderWorkspace(room) {
  state.role = room.role;
  state.room = room;
  document.body.dataset.ownerName = room.ownerName || '';
  document.body.dataset.isOwner = String(room.role === 'owner');
  document.body.dataset.ownerRole = room.ownerRole || '';
  updateDom(() => {
    byId('workspaceGrid').removeAttribute('aria-busy');
    const isViewer = room.role === 'viewer';
    const isOwner = room.role === 'owner';
    byId('roomTitle').textContent = room.title;
    byId('roomSummary').textContent = isViewer
      ? `You\'re a viewer in ${room.ownerName}\'s list`
      : isOwner ? '' : `You're a ${room.role} in ${room.ownerName}'s list`;
    byId('ownerActions').hidden = !isOwner;
    byId('backButton').hidden = isViewer;
    byId('chatToggle').hidden = isViewer;
    byId('sidePanel').hidden = isViewer || !state.chatVisible;
    byId('workspaceGrid').classList.toggle('panel-hidden', isViewer || !state.chatVisible);
    byId('addTaskForm').hidden = isViewer || !canAddTask(room.role, room.settings);
    byId('chatForm').hidden = isViewer;
    byId('identityButton').hidden = isViewer;
    if (isOwner && room.settings) {
      byId('allowBossAdd').checked = room.settings.allowBossAdd;
      byId('allowBossEdit').checked = room.settings.allowBossEdit;
    }
    renderTasks(room.todos || []);
    if (!isViewer) {
      renderChat(room.chat || []);
      renderPresence(room.collaborators || []);
      byId('chatToggle').setAttribute('aria-expanded', String(state.chatVisible));
    }
  });
}

function canAddTask(role, settings = {}) {
  return role === 'owner' || role === 'editor' || (role === 'boss' && settings.allowBossAdd);
}

function canEditTask(role, settings = {}) {
  return role === 'owner' || role === 'editor' || (role === 'boss' && settings.allowBossEdit);
}

function renderTasks(todos) {
  const list = byId('taskList');
  list.setAttribute('aria-busy', 'false');
  const oldPositions = new Map(
    [...list.children].map((row) => [row.dataset.todoId, row.getBoundingClientRect().top])
  );
  list.replaceChildren();
  const completedCount = todos.filter((todo) => todo.done).length;
  const filteredTodos = todos.filter((todo) =>
    state.taskFilter === 'all' ||
    (state.taskFilter === 'todo' && !todo.done) ||
    (state.taskFilter === 'completed' && todo.done)
  );
  byId('emptyTasks').hidden = filteredTodos.length > 0;
  byId('emptyTasks').textContent = todos.length
    ? state.taskFilter === 'todo' ? 'No tasks to do.' : 'No completed tasks yet.'
    : 'No tasks yet. A suspiciously quiet start.';
  const doneCount = todos.filter((todo) => todo.done).length;
  byId('taskCount').textContent = `${todos.length} ${todos.length === 1 ? 'task' : 'tasks'}`;
  byId('progressLabel').textContent = todos.length ? `${doneCount} of ${todos.length} done` : '';
  byId('allTaskCount').textContent = todos.length;
  byId('todoTaskCount').textContent = todos.length - doneCount;
  byId('completedTaskCount').textContent = doneCount;
  for (const tab of document.querySelectorAll('.task-tab')) {
    const active = tab.dataset.filter === state.taskFilter;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
    if (active) byId('taskList').setAttribute('aria-labelledby', tab.id);
  }
  const mayEdit = canEditTask(state.role, state.room?.settings);

  for (const todo of filteredTodos) {
    const row = document.createElement('div');
    row.className = `task-row${todo.done ? ' is-done' : ''}`;
    row.dataset.todoId = todo.id;
    row.classList.toggle('is-reorderable', mayEdit && state.taskFilter === 'all' && todos.length > 1);
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'task-check';
    checkbox.checked = Boolean(todo.done);
    checkbox.disabled = !mayEdit;
    checkbox.setAttribute('aria-label', `${todo.done ? 'Mark incomplete' : 'Mark complete'}: ${todo.text}`);
    checkbox.addEventListener('change', () => sendSocket({ type: 'todo:toggle', todoId: todo.id }));

    const copy = document.createElement('div');
    copy.className = 'task-copy';
    const text = document.createElement('span');
    text.className = 'task-text';
    text.textContent = todo.text;
    const author = document.createElement('span');
    author.className = 'task-author';
    author.textContent = `Added by ${todo.author || 'someone'}`;
    copy.append(text, author);
    row.append(checkbox, copy);

    if (mayEdit) {
      const actions = document.createElement('div');
      actions.className = 'task-actions';
      const dragHandle = document.createElement('button');
      dragHandle.type = 'button';
      dragHandle.className = 'task-icon-button task-drag-handle';
      dragHandle.disabled = state.taskFilter !== 'all' || todos.length < 2;
      dragHandle.setAttribute('aria-label', `Reorder task: ${todo.text}`);
      dragHandle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
      dragHandle.setAttribute('aria-description', 'Use the Up and Down arrow keys to reorder this task.');
      dragHandle.title = dragHandle.disabled ? 'Switch to All Tasks to reorder' : 'Drag to reorder';
      dragHandle.innerHTML = '<i data-lucide="grip-vertical" aria-hidden="true"></i>';
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'task-icon-button';
      edit.title = 'Edit task';
      edit.innerHTML = '<i data-lucide="pencil" aria-hidden="true"></i>';
      edit.setAttribute('aria-label', `Edit task: ${todo.text}`);
      edit.addEventListener('click', () => {
        const nextText = window.prompt('Edit this task', todo.text);
        if (nextText !== null && nextText.trim()) sendSocket({ type: 'todo:edit', todoId: todo.id, text: nextText });
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'task-icon-button';
      remove.title = 'Remove task';
      remove.innerHTML = '<i data-lucide="trash-2" aria-hidden="true"></i>';
      remove.setAttribute('aria-label', `Remove task: ${todo.text}`);
      remove.addEventListener('click', () => {
        if (window.confirm(`Remove "${todo.text}" from the list?`)) sendSocket({ type: 'todo:delete', todoId: todo.id });
      });
      actions.append(dragHandle, edit, remove);
      row.appendChild(actions);
    }
    list.appendChild(row);
    const oldTop = oldPositions.get(todo.id);
    if (oldTop !== undefined && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const offset = oldTop - row.getBoundingClientRect().top;
      if (Math.abs(offset) > 1) {
        row.animate(
          [{ transform: `translateY(${offset}px)` }, { transform: 'translateY(0)' }],
          { duration: 230, easing: 'cubic-bezier(0.2, 0.75, 0.25, 1)' }
        );
      }
    }
  }
  renderIcons();
}

function showTaskSkeletons() {
  const list = byId('taskList');
  list.replaceChildren();
  list.setAttribute('aria-busy', 'true');
  byId('emptyTasks').hidden = true;
  for (let index = 0; index < 5; index += 1) {
    const row = document.createElement('div');
    row.className = 'task-skeleton-row';
    row.setAttribute('aria-hidden', 'true');
    row.innerHTML = '<span class="skeleton-check"></span><span class="skeleton-copy"><span></span><span></span></span>';
    list.appendChild(row);
  }
}

function reorderTodoIds(todoIds, draggedId, targetId, afterTarget) {
  const ids = [...todoIds];
  const draggedIndex = ids.indexOf(draggedId);
  const targetIndex = ids.indexOf(targetId);
  if (draggedIndex === -1 || targetIndex === -1 || draggedId === targetId) return null;
  ids.splice(draggedIndex, 1);
  const insertionIndex = ids.indexOf(targetId) + (afterTarget ? 1 : 0);
  ids.splice(insertionIndex, 0, draggedId);
  return ids;
}

byId('taskList').addEventListener('keydown', (event) => {
  const handle = event.target.closest('.task-drag-handle');
  if (!handle || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const row = handle.closest('.task-row');
  const sourceId = row.dataset.todoId;
  const currentIds = state.room.todos.map((todo) => todo.id);
  const sourceIndex = currentIds.indexOf(sourceId);
  const moveDown = event.key === 'ArrowDown';
  const targetIndex = sourceIndex + (moveDown ? 1 : -1);
  if (targetIndex < 0 || targetIndex >= currentIds.length) return;
  const nextOrder = reorderTodoIds(currentIds, sourceId, currentIds[targetIndex], moveDown);
  if (nextOrder && sendSocket({ type: 'todo:reorder', todoIds: nextOrder })) {
    byId('taskReorderStatus').textContent = `Reorder requested for ${row.querySelector('.task-text').textContent}.`;
  }
});

function moveTaskRowByPointer(list, draggedRow, clientY) {
  const rows = [...list.querySelectorAll('.task-row')].filter((row) => row !== draggedRow);
  const listY = clientY - list.getBoundingClientRect().top + list.scrollTop;
  const insertBefore = rows.find((row) => listY < row.offsetTop + row.offsetHeight / 2) || null;
  if (draggedRow.nextElementSibling === insertBefore) return;

  const allRows = [...list.querySelectorAll('.task-row')];
  const oldPositions = new Map(allRows.map((row) => [row, row.offsetTop]));
  list.insertBefore(draggedRow, insertBefore);
  for (const row of allRows) {
    const offset = oldPositions.get(row) - row.offsetTop;
    for (const animation of row.getAnimations()) animation.cancel();
    if (Math.abs(offset) > 1 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      row.animate(
        [{ transform: `translateY(${offset}px)` }, { transform: 'translateY(0)' }],
        { duration: 190, easing: 'cubic-bezier(0.2, 0.75, 0.25, 1)' }
      );
    }
  }
}

byId('taskList').addEventListener('pointerdown', (event) => {
  const row = event.target.closest('.task-row');
  const handle = event.target.closest('.task-drag-handle');
  if (!row || !row.classList.contains('is-reorderable') || state.dragSubmitted) return;
  if (event.button !== 0 || !event.isPrimary) return;
  if (event.target.closest('button, input') && !handle) return;
  if (event.pointerType === 'touch' && !handle) return;

  event.preventDefault();
  state.pointerDrag = {
    pointerId: event.pointerId,
    row,
    startX: event.clientX,
    startY: event.clientY,
    started: false
  };
  byId('taskList').setPointerCapture(event.pointerId);
});

byId('taskList').addEventListener('pointermove', (event) => {
  const drag = state.pointerDrag;
  if (!drag || drag.pointerId !== event.pointerId) return;
  if (!drag.row.isConnected) {
    state.pointerDrag = null;
    if (byId('taskList').hasPointerCapture(event.pointerId)) {
      byId('taskList').releasePointerCapture(event.pointerId);
    }
    return;
  }
  const deltaX = event.clientX - drag.startX;
  const deltaY = event.clientY - drag.startY;
  if (!drag.started) {
    if (Math.abs(deltaY) < 6 || Math.abs(deltaY) <= Math.abs(deltaX)) return;
    drag.started = true;
    drag.row.classList.add('is-dragging');
  }
  event.preventDefault();
  moveTaskRowByPointer(byId('taskList'), drag.row, event.clientY);
});

byId('taskList').addEventListener('pointerup', (event) => {
  const drag = state.pointerDrag;
  if (!drag || drag.pointerId !== event.pointerId) return;
  if (drag.started && drag.row.isConnected && state.room) {
    const todoIds = [...byId('taskList').querySelectorAll('.task-row')].map((row) => row.dataset.todoId);
    const originalIds = state.room.todos.map((todo) => todo.id);
    if (todoIds.join(',') !== originalIds.join(',')) {
      state.dragSubmitted = sendSocket({ type: 'todo:reorder', todoIds });
      if (state.dragSubmitted) {
        state.dragExpectedOrder = todoIds;
        byId('taskReorderStatus').textContent = 'Task order updated.';
      } else {
        renderTasks(state.room.todos);
      }
    }
  }
  drag.row.classList.remove('is-dragging');
  state.pointerDrag = null;
  if (byId('taskList').hasPointerCapture(event.pointerId)) {
    byId('taskList').releasePointerCapture(event.pointerId);
  }
});

byId('taskList').addEventListener('pointercancel', (event) => {
  const drag = state.pointerDrag;
  if (!drag || drag.pointerId !== event.pointerId) return;
  state.pointerDrag = null;
  if (drag.started && state.room) renderTasks(state.room.todos);
});

function renderChat(messages) {
  const log = byId('chatLog');
  const wasAtBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  log.replaceChildren();
  if (!messages.length) {
    const empty = document.createElement('p');
    empty.className = 'chat-empty';
    empty.textContent = 'A quiet channel. For now.';
    log.appendChild(empty);
    return;
  }

  for (const message of messages) {
    const row = document.createElement('article');
    const isBoss = message.role === 'boss';
    row.className = `chat-message${isBoss ? ' is-boss' : ''}${message.user === getName() ? ' is-own' : ''}`;
    const byline = document.createElement('div');
    byline.className = 'chat-byline';
    const author = document.createElement('span');
    author.textContent = isBoss ? `${message.user} · BOSS` : message.user;
    const time = document.createElement('time');
    time.className = 'chat-time';
    time.dateTime = message.createdAt || '';
    time.textContent = message.createdAt
      ? new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(Date.parse(message.createdAt))
      : '';
    byline.append(author, time);
    const content = document.createElement('div');
    content.textContent = message.text;
    row.append(byline, content);
    log.appendChild(row);
  }
  if (wasAtBottom) log.scrollTop = log.scrollHeight;
}

function renderPresence(collaborators) {
  const list = byId('presenceList');
  list.replaceChildren();
  byId('presenceCount').textContent = `${collaborators.length} here`;
  for (const person of collaborators) {
    const item = document.createElement('li');
    item.className = 'presence-person';
    const avatar = document.createElement('span');
    avatar.className = 'presence-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = (person.user || '?').slice(0, 1).toUpperCase();
    const details = document.createElement('span');
    details.className = 'presence-details';
    const name = document.createElement('span');
    name.className = 'presence-name';
    name.textContent = person.user;
    const activity = document.createElement('span');
    activity.className = 'presence-activity';
    activity.textContent = person.activity || 'reviewing the list';
    details.append(name, activity);
    const role = document.createElement('span');
    role.className = 'presence-role';
    role.textContent = person.role;
    item.append(avatar, details, role);
    list.appendChild(item);
  }
}

function connectSocket() {
  clearTimeout(state.reconnectTimer);
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(`${protocol}//${window.location.host}`);
  state.socket = socket;
  socket.addEventListener('open', () => {
    byId('connectionLabel').textContent = 'Live';
    socket.send(JSON.stringify({
      type: 'join',
      roomId: state.roomId,
      key: state.key,
      user: getName()
    }));
    sendActivity(state.activity);
  });
  socket.addEventListener('message', (event) => {
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch {
      showToast('A live update could not be read.', true);
      return;
    }
    if (payload.type === 'error') {
      showToast(payload.message, true);
      if (state.dragSubmitted && state.room) {
        state.dragSubmitted = false;
        state.dragExpectedOrder = null;
        renderTasks(state.room.todos);
      }
      return;
    }
    if (payload.type === 'snapshot') {
      if (state.dragSubmitted && payload.todos.map((todo) => todo.id).join(',') === state.dragExpectedOrder.join(',')) {
        state.dragSubmitted = false;
        state.dragExpectedOrder = null;
      }
      renderWorkspace(payload);
      saveRecent(payload);
    }
  });
  socket.addEventListener('close', () => {
    if (state.socket !== socket) return;
    byId('connectionLabel').textContent = 'Reconnecting…';
    state.reconnectTimer = setTimeout(() => {
      if (state.roomId) connectSocket();
    }, 1400);
  });
  socket.addEventListener('error', () => {
    byId('connectionLabel').textContent = 'Connection issue';
  });
}

function sendSocket(payload) {
  if (!state.socket || state.socket.readyState !== WebSocket.OPEN) {
    showToast('The live connection is reconnecting. Try again in a moment.', true);
    return false;
  }
  state.socket.send(JSON.stringify(payload));
  return true;
}

function sendActivity(activity) {
  state.activity = activity;
  sendSocket({ type: 'activity', activity });
}

function closeSocket() {
  clearTimeout(state.reconnectTimer);
  if (state.socket) {
    const socket = state.socket;
    state.socket = null;
    socket.close();
  }
}

function openDialog(id) {
  byId(id).showModal();
}

for (const button of document.querySelectorAll('[data-close-dialog]')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
}

function createList() {
  openDialog('createDialog');
  byId('listName').focus();
}

byId('newListButton').addEventListener('click', createList);
byId('emptyCreateButton').addEventListener('click', createList);
byId('sidebarAddButton').addEventListener('click', createList);
byId('dashboardLink').addEventListener('click', (event) => {
  event.preventDefault();
  showDashboard();
  closeSidebarOnMobile();
});
byId('sidebarToggle').addEventListener('click', () => {
  setSidebarCollapsed(!appShell.classList.contains('sidebar-collapsed'));
});
byId('sidebarScrim').addEventListener('click', () => setSidebarCollapsed(true));

for (const tab of document.querySelectorAll('.task-tab')) {
  tab.addEventListener('click', () => {
    state.taskFilter = tab.dataset.filter;
    renderTasks(state.room?.todos || []);
  });
  tab.addEventListener('keydown', (event) => {
    const tabs = [...document.querySelectorAll('.task-tab')];
    const currentIndex = tabs.indexOf(tab);
    const nextIndex = event.key === 'ArrowRight'
      ? (currentIndex + 1) % tabs.length
      : event.key === 'ArrowLeft' ? (currentIndex - 1 + tabs.length) % tabs.length : -1;
    if (nextIndex < 0) return;
    event.preventDefault();
    tabs[nextIndex].focus();
    tabs[nextIndex].click();
  });
}

byId('createForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const result = await requestJson('/api/rooms', {
      method: 'POST',
      body: JSON.stringify({ title: byId('listName').value, ownerName: getName() })
    });
    setOwnerKey(result.roomId, result.key);
    byId('createDialog').close();
    byId('createForm').reset();
    await openRoom(result.roomId, result.key);
  } catch (error) {
    showToast(error.message, true);
  } finally {
    button.disabled = false;
  }
});

byId('backButton').addEventListener('click', showDashboard);
byId('shareButton').addEventListener('click', () => {
  byId('shareMessage').textContent = '';
  byId('shareMessage').classList.remove('is-error');
  byId('shareLink').value = '';
  byId('copyLinkButton').disabled = true;
  openDialog('shareDialog');
});

byId('createLinkButton').addEventListener('click', async () => {
  const button = byId('createLinkButton');
  button.disabled = true;
  byId('shareMessage').textContent = '';
  try {
    const invite = await requestJson(`/api/rooms/${encodeURIComponent(state.roomId)}/shares`, {
      method: 'POST',
      body: JSON.stringify({ key: state.key, role: byId('shareRole').value })
    });
    byId('shareLink').value = roomUrl(state.roomId, invite.key);
    byId('copyLinkButton').disabled = false;
    byId('shareMessage').textContent = `${invite.role[0].toUpperCase()}${invite.role.slice(1)} link ready to share.`;
  } catch (error) {
    byId('shareMessage').textContent = error.message;
    byId('shareMessage').classList.add('is-error');
  } finally {
    button.disabled = false;
  }
});

byId('copyLinkButton').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(byId('shareLink').value);
    showToast('Invite link copied.');
  } catch {
    byId('shareLink').select();
    if (document.execCommand('copy')) showToast('Invite link copied.');
    else showToast('Copy failed. Select the link and copy it manually.', true);
  }
});

byId('emailForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  byId('shareMessage').textContent = '';
  byId('shareMessage').classList.remove('is-error');
  try {
    await requestJson(`/api/rooms/${encodeURIComponent(state.roomId)}/email`, {
      method: 'POST',
      body: JSON.stringify({
        key: state.key,
        role: byId('shareRole').value,
        email: byId('inviteEmail').value
      })
    });
    byId('shareMessage').textContent = 'Invitation sent. Someone has a meeting to join.';
    byId('emailForm').reset();
  } catch (error) {
    byId('shareMessage').textContent = error.message;
    byId('shareMessage').classList.add('is-error');
  } finally {
    button.disabled = false;
  }
});

byId('settingsButton').addEventListener('click', () => openDialog('settingsDialog'));
byId('settingsForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const result = await requestJson(`/api/rooms/${encodeURIComponent(state.roomId)}/settings`, {
      method: 'PATCH',
      body: JSON.stringify({
        key: state.key,
        allowBossAdd: byId('allowBossAdd').checked,
        allowBossEdit: byId('allowBossEdit').checked
      })
    });
    state.room.settings = result.settings;
    renderWorkspace(state.room);
    byId('settingsDialog').close();
    showToast('Settings saved. Authority remains opt-in.');
  } catch (error) {
    showToast(error.message, true);
  } finally {
    button.disabled = false;
  }
});

byId('addTaskForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = byId('taskInput');
  if (!input.value.trim()) return;
  if (sendSocket({ type: 'todo:add', text: input.value })) input.value = '';
});
byId('taskInput').addEventListener('focus', () => sendActivity('editing the list'));

byId('chatForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = byId('chatInput');
  if (!input.value.trim()) return;
  if (sendSocket({ type: 'chat', text: input.value })) input.value = '';
});
byId('chatInput').addEventListener('focus', () => sendActivity('in the side chat'));

byId('chatToggle').addEventListener('click', () => {
  state.chatVisible = !state.chatVisible;
  updateDom(() => {
    byId('sidePanel').hidden = !state.chatVisible;
    byId('workspaceGrid').classList.toggle('panel-hidden', !state.chatVisible);
    byId('chatToggle').setAttribute('aria-expanded', String(state.chatVisible));
  });
});

byId('collapseChatButton').addEventListener('click', () => {
  state.chatCollapsed = !state.chatCollapsed;
  updateDom(() => {
    byId('sidePanel').classList.toggle('chat-collapsed', state.chatCollapsed);
    byId('collapseChatButton').innerHTML = `<i data-lucide="${state.chatCollapsed ? 'plus' : 'minus'}" aria-hidden="true"></i>`;
    renderIcons();
    byId('collapseChatButton').setAttribute('aria-expanded', String(!state.chatCollapsed));
    byId('collapseChatButton').setAttribute('aria-label', state.chatCollapsed ? 'Expand side chat' : 'Collapse side chat');
  });
});

byId('identityButton').addEventListener('click', () => {
  byId('displayName').value = getName();
  openDialog('identityDialog');
});
byId('identityForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = byId('displayName').value.trim().slice(0, 32);
  if (!name) return;
  setName(name);
  updateDom(() => {
    byId('identityButton').textContent = name;
    sendSocket({ type: 'identity', user: name });
    byId('identityDialog').close();
  });
});

window.addEventListener('popstate', () => {
  const params = new URLSearchParams(window.location.search);
  const roomId = params.get('room');
  if (roomId) openRoom(roomId, params.get('key') || ownerKey(roomId));
  else showDashboard();
});

async function start() {
  const startedAt = Date.now();
  startLoaderFeedback(startedAt);
  byId('identityButton').textContent = getName();
  await waitForConnection();
  const params = new URLSearchParams(window.location.search);
  const roomId = params.get('room');
  if (roomId) {
    const key = params.get('key') || ownerKey(roomId);
    if (key) {
      while (true) {
        await waitForConnection();
        if (await openRoom(roomId, key, { retryOnNetworkError: true })) break;
      }
      finishLoading(startedAt);
      return;
    }
    showToast('This list needs its invite link or the owner key saved in this browser.', true);
  }
  showDashboard();
  finishLoading(startedAt);
}

start();
