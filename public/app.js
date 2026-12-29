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
  dragExpectedOrder: null,
  reorderPending: false,
  seenTodoIds: new Set(),
  display: {
    mode: null,
    filter: 'all',
    lastTodos: [],
    lastChatIds: new Set(),
    flashes: new Map(),
    heroFlashUntil: 0,
    ticker: [],
    lastControllerKey: null,
    controllerPendingKey: null
  }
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

function showDashboard({ mode = null, updateUrl = true, replace = false } = {}) {
  if (state.display.mode) exitDisplayMode({ restoreFocus: false, updateUrl: false });
  closeSocket();
  state.roomId = null;
  state.key = null;
  state.role = null;
  state.room = null;
  document.body.dataset.ownerName = '';
  document.body.dataset.isOwner = 'false';
  document.body.dataset.ownerRole = '';
  if (updateUrl) {
    const url = routeUrl(null, null, mode);
    if (replace) history.replaceState({}, '', url);
    else history.pushState({}, '', url);
  }
  updateDom(() => {
    workspace.hidden = true;
    dashboard.hidden = false;
    byId('identityButton').hidden = true;
    setConnectionLabel('');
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
      openRoom(recent.roomId, recent.key || ownerKey(recent.roomId), { mode: displayModeFromPath() });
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
      openRoom(recent.roomId, recent.key || ownerKey(recent.roomId), { mode: displayModeFromPath() });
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

const phoneViewport = window.matchMedia('(max-width: 680px)');

function closeSidebarOnMobile() {
  if (!phoneViewport.matches) return;
  setSidebarCollapsed(true);
}

function setSidebarCollapsed(collapsed, persist = true) {
  appShell.classList.toggle('sidebar-collapsed', collapsed);
  const button = byId('sidebarToggle');
  button.setAttribute('aria-expanded', String(!collapsed));
  button.setAttribute('aria-label', collapsed ? 'Open navigation' : 'Collapse navigation');
  button.title = collapsed ? 'Open navigation' : 'Collapse navigation';
  byId('sidebarScrim').hidden = collapsed || !phoneViewport.matches;
  if (persist) writeStorage('peek-sidebar-collapsed', collapsed);
}

setSidebarCollapsed(phoneViewport.matches || readStorage('peek-sidebar-collapsed', false), false);
phoneViewport.addEventListener('change', ({ matches }) => {
  setSidebarCollapsed(matches || readStorage('peek-sidebar-collapsed', false), false);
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

function displayModeFromPath() {
  const path = window.location.pathname;
  if (path === '/controller') return 'controller';
  if (path === '/viewboard') return 'viewboard';
  return null;
}

function routeUrl(roomId, key, mode = null) {
  const url = new URL(mode ? `/${mode}` : '/app', window.location.origin);
  if (roomId) url.searchParams.set('room', roomId);
  if (key) url.searchParams.set('key', key);
  return url;
}

function roomUrl(roomId, key) {
  return routeUrl(roomId, key).toString();
}

function roomRoute(roomId, key, mode = null) {
  return routeUrl(roomId, key && !ownerKey(roomId) ? key : null, mode);
}

function rememberInvite(roomId, key) {
  const recents = getRecents();
  if (recents.some((item) => item.roomId === roomId)) return;
  recents.push({
    roomId,
    title: 'Shared list',
    role: 'shared',
    updatedAt: new Date().toISOString(),
    key
  });
  recents.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  writeStorage('peek-recents', recents.slice(0, 30));
}

async function openRoom(roomId, key, { retryOnNetworkError = false, mode = null, updateUrl = true } = {}) {
  if (state.display.mode) exitDisplayMode({ restoreFocus: false, updateUrl: false });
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
  const url = roomRoute(roomId, key, mode);
  if (updateUrl) {
    if (retryOnNetworkError) history.replaceState({}, '', url);
    else history.pushState({}, '', url);
  }
  updateDom(() => {
    dashboard.hidden = true;
    workspace.hidden = false;
    byId('identityButton').hidden = false;
    byId('identityButton').textContent = getName();
    setConnectionLabel('Connecting…');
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
    if (mode) await enterDisplayMode(mode, { updateUrl: false, fullscreen: false });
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
    const roleArticle = room.role === 'editor' ? 'an' : 'a';
    byId('roomSummary').textContent = isOwner
      ? ''
      : `You're ${roleArticle} ${room.role} in ${room.ownerName}'s list`;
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

const workspaceTaskView = { list: 'taskList', empty: 'emptyTasks', tabs: 'workspaceTabs', status: 'taskReorderStatus' };
const controllerTaskView = { list: 'controllerTaskList', empty: 'controllerEmptyTasks', tabs: 'controllerTabs', status: 'controllerReorderStatus' };

function filterTodos(todos, filter = state.taskFilter) {
  return todos.filter((todo) =>
    filter === 'all' ||
    (filter === 'todo' && !todo.done) ||
    (filter === 'completed' && todo.done)
  );
}

function emptyTasksMessage(todos, filter = state.taskFilter) {
  if (!todos.length) return 'No tasks yet. A suspiciously quiet start.';
  return filter === 'todo' ? 'No tasks to do.' : 'No completed tasks yet.';
}

function renderTaskTabs(view, todos, filter = state.taskFilter) {
  const root = byId(view.tabs);
  if (!root) return;
  const completed = todos.filter((todo) => todo.done).length;
  const counts = { all: todos.length, todo: todos.length - completed, completed };
  for (const tab of root.querySelectorAll('.task-tab')) {
    const active = tab.dataset.filter === filter;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
    const count = tab.querySelector('[data-count]');
    if (count) count.textContent = counts[tab.dataset.filter] ?? 0;
    if (active) {
      if (tab.id) byId(view.list).setAttribute('aria-labelledby', tab.id);
      else byId(view.list).removeAttribute('aria-labelledby');
    }
  }
}

function startRowEdit(row, todo) {
  if (row.classList.contains('is-editing')) return;
  row.classList.add('is-editing');
  const copy = row.querySelector('.task-copy');
  const originalChildren = [...copy.children];
  const input = document.createElement('input');
  input.className = 'task-inline-input';
  input.value = todo.text;
  input.maxLength = 240;
  input.setAttribute('aria-label', `Edit task: ${todo.text}`);
  const buttons = document.createElement('div');
  buttons.className = 'task-inline-actions';
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'button button-primary';
  save.textContent = 'Save';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'button button-secondary';
  cancel.textContent = 'Cancel';
  buttons.append(save, cancel);
  copy.replaceChildren(input, buttons);
  input.focus();
  input.select();

  function finish(commit) {
    if (row.classList.contains('is-editing') === false) return;
    row.classList.remove('is-editing');
    const nextText = input.value.trim();
    if (commit && nextText && nextText !== todo.text) sendSocket({ type: 'todo:edit', todoId: todo.id, text: nextText });
    copy.replaceChildren(...originalChildren);
    row.querySelector('.task-edit-button')?.focus({ preventScroll: true });
    flushControllerPending();
  }

  save.addEventListener('click', () => finish(true));
  cancel.addEventListener('click', () => finish(false));
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      finish(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }
  });
}

function startRowDeleteConfirm(row, todo, actions) {
  if (row.classList.contains('is-confirming') || row.classList.contains('is-editing')) return;
  row.classList.add('is-confirming');
  const original = [...actions.children];
  const wrap = document.createElement('div');
  wrap.className = 'task-confirm';
  const ask = document.createElement('span');
  ask.className = 'task-confirm-ask';
  ask.textContent = 'Remove task?';
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'button task-confirm-remove';
  remove.textContent = 'Remove';
  remove.setAttribute('aria-label', `Remove task: ${todo.text}`);
  const keep = document.createElement('button');
  keep.type = 'button';
  keep.className = 'button button-secondary';
  keep.textContent = 'Keep';

  function close() {
    row.classList.remove('is-confirming');
    actions.replaceChildren(...original);
    actions.querySelector('.task-edit-button')?.focus({ preventScroll: true });
    flushControllerPending();
  }

  keep.addEventListener('click', close);
  remove.addEventListener('click', () => {
    if (sendSocket({ type: 'todo:delete', todoId: todo.id })) close();
  });
  wrap.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close();
  });
  wrap.append(ask, remove, keep);
  actions.replaceChildren(wrap);
  remove.focus();
}

function buildTaskRow(todo, { mayEdit, reorderable, inlineEdit = false }) {
  const row = document.createElement('div');
  row.className = `task-row${todo.done ? ' is-done' : ''}`;
  row.dataset.todoId = todo.id;
  row.classList.toggle('is-reorderable', reorderable);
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
    dragHandle.disabled = !reorderable;
    dragHandle.setAttribute('aria-label', `Reorder task: ${todo.text}`);
    dragHandle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
    dragHandle.setAttribute('aria-description', 'Use the Up and Down arrow keys to reorder this task.');
    dragHandle.title = reorderable ? 'Drag to reorder' : 'Switch to All Tasks to reorder';
    dragHandle.innerHTML = '<i data-lucide="grip-vertical" aria-hidden="true"></i>';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'task-icon-button task-edit-button';
    edit.title = 'Edit task';
    edit.innerHTML = '<i data-lucide="pencil" aria-hidden="true"></i>';
    edit.setAttribute('aria-label', `Edit task: ${todo.text}`);
    edit.addEventListener('click', () => {
      if (inlineEdit) {
        startRowEdit(row, todo);
        return;
      }
      const nextText = window.prompt('Edit this task', todo.text);
      if (nextText !== null && nextText.trim()) sendSocket({ type: 'todo:edit', todoId: todo.id, text: nextText });
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'task-icon-button task-remove-button';
    remove.title = 'Remove task';
    remove.innerHTML = '<i data-lucide="trash-2" aria-hidden="true"></i>';
    remove.setAttribute('aria-label', `Remove task: ${todo.text}`);
    remove.addEventListener('click', () => {
      if (inlineEdit) {
        startRowDeleteConfirm(row, todo, actions);
        return;
      }
      if (window.confirm(`Remove "${todo.text}" from the list?`)) sendSocket({ type: 'todo:delete', todoId: todo.id });
    });
    actions.append(dragHandle, edit, remove);
    row.appendChild(actions);
  }
  return row;
}

function renderTaskRows(view, todos, { animate = true, inlineEdit = false, filter = state.taskFilter } = {}) {
  const list = byId(view.list);
  const empty = byId(view.empty);
  const firstRender = !state.seenTodoIds.size;
  list.setAttribute('aria-busy', 'false');
  const oldPositions = animate
    ? new Map([...list.children].map((row) => [row.dataset.todoId, row.getBoundingClientRect().top]))
    : new Map();
  list.replaceChildren();
  const filteredTodos = filterTodos(todos, filter);
  empty.hidden = filteredTodos.length > 0;
  empty.textContent = emptyTasksMessage(todos, filter);
  const mayEdit = canEditTask(state.role, state.room?.settings);
  const reorderable = mayEdit && filter === 'all' && todos.length > 1;

  for (const todo of filteredTodos) {
    const row = buildTaskRow(todo, { mayEdit, reorderable, inlineEdit });
    const isNew = !firstRender && !state.seenTodoIds.has(todo.id);
    if (!isNew) row.classList.add('is-settled');
    list.appendChild(row);
    const oldTop = oldPositions.get(todo.id);
    if (state.reorderPending && oldTop !== undefined) {
      const offset = oldTop - row.getBoundingClientRect().top;
      if (Math.abs(offset) > 1 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        row.animate(
          [{ transform: `translateY(${offset}px)` }, { transform: 'translateY(0)' }],
          { duration: 230, easing: 'cubic-bezier(0.2, 0.75, 0.25, 1)' }
        );
      }
    }
  }
  state.reorderPending = false;
  for (const todo of todos) state.seenTodoIds.add(todo.id);
  renderIcons();
}

function renderTasks(todos) {
  const completedCount = todos.filter((todo) => todo.done).length;
  byId('taskCount').textContent = `${todos.length} ${todos.length === 1 ? 'task' : 'tasks'}`;
  byId('progressLabel').textContent = todos.length ? `${completedCount} of ${todos.length} done` : '';
  renderTaskTabs(workspaceTaskView, todos);
  renderTaskRows(workspaceTaskView, todos);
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

function attachTaskListInteractions(view) {
  const list = byId(view.list);
  const status = byId(view.status);
  if (!list || !status) return;

  list.addEventListener('keydown', (event) => {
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
      state.reorderPending = true;
      row.classList.add('is-settled');
      status.textContent = `Reorder requested for ${row.querySelector('.task-text').textContent}.`;
    }
  });

  list.addEventListener('pointerdown', (event) => {
    const row = event.target.closest('.task-row');
    const handle = event.target.closest('.task-drag-handle');
    if (!row || !row.classList.contains('is-reorderable') || state.dragSubmitted) return;
    if (row.classList.contains('is-editing') || row.classList.contains('is-confirming')) return;
    if (event.button !== 0 || !event.isPrimary) return;
    if (event.target.closest('button, input') && !handle) return;
    if (event.pointerType === 'touch' && !handle) return;

    event.preventDefault();
    state.pointerDrag = {
      pointerId: event.pointerId,
      row,
      list,
      startX: event.clientX,
      startY: event.clientY,
      started: false
    };
    list.setPointerCapture(event.pointerId);
  });

  list.addEventListener('pointermove', (event) => {
    const drag = state.pointerDrag;
    if (!drag || drag.pointerId !== event.pointerId || drag.list !== list) return;
    if (!drag.row.isConnected) {
      state.pointerDrag = null;
      if (list.hasPointerCapture(event.pointerId)) list.releasePointerCapture(event.pointerId);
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
    moveTaskRowByPointer(list, drag.row, event.clientY);
  });

  list.addEventListener('pointerup', (event) => {
    const drag = state.pointerDrag;
    if (!drag || drag.pointerId !== event.pointerId || drag.list !== list) return;
    if (drag.started && drag.row.isConnected && state.room) {
      const todoIds = [...list.querySelectorAll('.task-row')].map((row) => row.dataset.todoId);
      const originalIds = state.room.todos.map((todo) => todo.id);
      if (todoIds.join(',') !== originalIds.join(',')) {
        state.dragSubmitted = sendSocket({ type: 'todo:reorder', todoIds });
        if (state.dragSubmitted) {
          state.dragExpectedOrder = todoIds;
          state.reorderPending = true;
          status.textContent = 'Task order updated.';
        } else {
          renderTaskViews();
        }
      }
    }
    drag.row.classList.remove('is-dragging');
    drag.row.classList.add('is-settled');
    state.pointerDrag = null;
    if (list.hasPointerCapture(event.pointerId)) list.releasePointerCapture(event.pointerId);
  });

  list.addEventListener('pointercancel', (event) => {
    const drag = state.pointerDrag;
    if (!drag || drag.pointerId !== event.pointerId || drag.list !== list) return;
    state.pointerDrag = null;
    if (drag.started && state.room) renderTaskViews();
  });
}

function renderTaskViews() {
  renderTasks(state.room?.todos || []);
  if (state.display.mode === 'controller') renderController({ preserveFocus: true });
}

attachTaskListInteractions(workspaceTaskView);
attachTaskListInteractions(controllerTaskView);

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
    details.append(name, ' · ', activity);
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
    setConnectionLabel('Live');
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
        state.reorderPending = false;
        renderTaskViews();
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
      syncDisplay(payload);
    }
  });
  socket.addEventListener('close', () => {
    if (state.socket !== socket) return;
    setConnectionLabel('Reconnecting…');
    state.reconnectTimer = setTimeout(() => {
      if (state.roomId) connectSocket();
    }, 1400);
  });
  socket.addEventListener('error', () => {
    setConnectionLabel('Connection issue');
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

function wireTaskTabs(root, setFilter) {
  if (!root) return;
  for (const tab of root.querySelectorAll('.task-tab')) {
    tab.addEventListener('click', () => setFilter(tab.dataset.filter));
    tab.addEventListener('keydown', (event) => {
      const tabs = [...root.querySelectorAll('.task-tab')];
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
}
wireTaskTabs(byId('workspaceTabs'), (filter) => {
  state.taskFilter = filter;
  renderTaskViews();
});
wireTaskTabs(byId('controllerTabs'), (filter) => {
  state.display.filter = filter;
  renderController();
});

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
    await openRoom(result.roomId, result.key, { mode: displayModeFromPath() });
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

function setConnectionLabel(text) {
  byId('connectionLabel').textContent = text;
  for (const id of ['controllerConnection', 'viewboardConnection']) {
    const label = byId(id);
    if (label) label.textContent = text;
  }
}

function clipText(text, limit = 64) {
  const value = String(text || '');
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

function describeTodoChanges(previousTodos, nextTodos) {
  const previousById = new Map(previousTodos.map((todo) => [todo.id, todo]));
  const nextIds = new Set(nextTodos.map((todo) => todo.id));
  const changes = [];
  for (const todo of nextTodos) {
    const previous = previousById.get(todo.id);
    if (!previous) {
      changes.push({ type: 'added', todo });
      continue;
    }
    if (!previous.done && todo.done) changes.push({ type: 'completed', todo });
    else if (previous.done && !todo.done) changes.push({ type: 'reopened', todo });
    if (previous.text !== todo.text) changes.push({ type: 'edited', todo });
  }
  for (const previous of previousTodos) {
    if (!nextIds.has(previous.id)) changes.push({ type: 'removed', todo: previous });
  }
  return changes;
}

function describeChangeText(change) {
  const text = clipText(change.todo.text);
  if (change.type === 'added') return `Task added: ${text}`;
  if (change.type === 'completed') return `Checked off: ${text}`;
  if (change.type === 'reopened') return `Reopened: ${text}`;
  if (change.type === 'edited') return `Edited: ${text}`;
  return `Removed: ${text}`;
}

function renderTicker() {
  const root = byId('viewboardTicker');
  if (!root) return;
  root.replaceChildren();
  if (state.display.mode !== 'viewboard') return;
  for (const note of state.display.ticker) {
    const chip = document.createElement('div');
    chip.className = `ticker-chip${note.kind === 'chat' ? ' is-chat' : ''}`;
    chip.textContent = note.text;
    root.appendChild(chip);
  }
}

function pushTickerNote(text, kind = 'todo') {
  const note = { id: `${Date.now()}-${Math.random()}`, text, kind };
  state.display.ticker.push(note);
  if (state.display.ticker.length > 3) state.display.ticker.splice(0, state.display.ticker.length - 3);
  renderTicker();
  setTimeout(() => {
    state.display.ticker = state.display.ticker.filter((item) => item.id !== note.id);
    renderTicker();
  }, 6500);
}

function controllerDataKey(room) {
  return JSON.stringify([room.title || '', room.role || '', room.settings || null, room.todos || []]);
}

function getControllerFocus() {
  const active = document.activeElement;
  const row = active?.closest?.('#controllerTaskList .task-row');
  if (!row) return null;
  const selector = active.classList.contains('task-check') ? '.task-check'
    : active.classList.contains('task-drag-handle') ? '.task-drag-handle'
      : active.classList.contains('task-edit-button') ? '.task-edit-button'
        : active.classList.contains('task-remove-button') ? '.task-remove-button' : null;
  return selector ? { todoId: row.dataset.todoId, selector } : null;
}

function restoreControllerFocus(info) {
  if (!info) return;
  const list = byId('controllerTaskList');
  const row = [...list.querySelectorAll('.task-row')].find((item) => item.dataset.todoId === info.todoId);
  const target = row?.querySelector(info.selector);
  if (target && !target.disabled) target.focus({ preventScroll: true });
  else list.focus({ preventScroll: true });
}

function flushControllerPending() {
  if (state.display.mode !== 'controller') return false;
  const pendingKey = state.display.controllerPendingKey;
  if (!pendingKey || pendingKey === state.display.lastControllerKey) return false;
  if (byId('controllerTaskList').querySelector('.task-row.is-editing, .task-row.is-confirming')) return false;
  state.display.lastControllerKey = pendingKey;
  state.display.controllerPendingKey = null;
  renderController({ preserveFocus: true });
  return true;
}

function syncDisplay(payload) {
  if (!state.display.mode || !state.room || !payload) return;
  const nextTodos = payload.todos || [];
  const previousTodos = state.display.lastTodos;
  const previousChatIds = state.display.lastChatIds;
  const chat = payload.chat || [];
  const newMessages = chat.filter((message) => !previousChatIds.has(message.id));
  state.display.lastTodos = nextTodos.map((todo) => ({ ...todo }));
  state.display.lastChatIds = new Set(chat.map((message) => message.id));

  if (state.display.mode === 'controller') {
    const key = controllerDataKey(payload);
    if (key === state.display.lastControllerKey) return;
    if (byId('controllerTaskList').querySelector('.task-row.is-editing, .task-row.is-confirming')) {
      state.display.controllerPendingKey = key;
      return;
    }
    state.display.lastControllerKey = key;
    state.display.controllerPendingKey = null;
    renderController({ preserveFocus: true });
    return;
  }

  const changes = describeTodoChanges(previousTodos, nextTodos);
  const orderChanged = previousTodos.length === nextTodos.length &&
    previousTodos.some((todo, index) => todo.id !== nextTodos[index]?.id);
  if (!changes.length && !orderChanged && !newMessages.length) return;

  const now = Date.now();
  const flashUntil = now + 2600;
  const previousCurrent = previousTodos.find((todo) => !todo.done)?.id || null;
  const nextCurrent = nextTodos.find((todo) => !todo.done)?.id || null;
  const boardChanged = changes.length > 0 || orderChanged;
  if (boardChanged) {
    for (const change of changes) {
      if (change.type !== 'removed') state.display.flashes.set(change.todo.id, flashUntil);
      pushTickerNote(describeChangeText(change));
    }
    if (orderChanged && !changes.length) pushTickerNote('List reordered');
    const heroAffected = changes.some((change) => change.todo.id === previousCurrent || change.todo.id === nextCurrent);
    if (heroAffected || previousCurrent !== nextCurrent) state.display.heroFlashUntil = flashUntil;
    for (const [id, expires] of state.display.flashes) {
      if (expires <= now) state.display.flashes.delete(id);
    }
  }
  for (const message of newMessages.slice(-2)) {
    pushTickerNote(`${message.user}: ${clipText(message.text)}`, 'chat');
  }
  if (boardChanged) renderViewboard();
}

function renderController({ preserveFocus = false } = {}) {
  const room = state.room;
  if (!room) return;
  const todoFocus = preserveFocus ? getControllerFocus() : null;
  const todos = room.todos || [];
  const completed = todos.filter((todo) => todo.done).length;
  byId('controllerTitle').textContent = room.title || 'Untitled list';
  byId('controllerCount').textContent = `${todos.length} ${todos.length === 1 ? 'task' : 'tasks'}`;
  byId('controllerProgress').textContent = todos.length ? `${completed} of ${todos.length} done` : '';
  byId('controllerAddForm').hidden = !canAddTask(room.role, room.settings);
  renderTaskTabs(controllerTaskView, todos, state.display.filter);
  renderTaskRows(controllerTaskView, todos, { animate: false, inlineEdit: true, filter: state.display.filter });
  restoreControllerFocus(todoFocus);
}

function buildBoardItem(todo, { index = null, done = false } = {}) {
  const item = document.createElement('li');
  item.className = `board-item${done ? ' is-done' : ''}`;
  item.dataset.todoId = todo.id;
  if ((state.display.flashes.get(todo.id) || 0) > Date.now()) item.classList.add('is-flash');
  const marker = document.createElement('span');
  marker.className = 'board-marker';
  marker.setAttribute('aria-hidden', 'true');
  if (done) marker.innerHTML = '<i data-lucide="check"></i>';
  else marker.textContent = String(index ?? '');
  const copy = document.createElement('div');
  copy.className = 'board-copy';
  const text = document.createElement('span');
  text.className = 'board-text';
  text.textContent = todo.text;
  const author = document.createElement('span');
  author.className = 'board-author';
  author.textContent = `Added by ${todo.author || 'someone'}`;
  copy.append(text, author);
  item.append(marker, copy);
  return item;
}

function renderViewboard() {
  const room = state.room;
  if (!room) return;
  const todos = room.todos || [];
  const open = todos.filter((todo) => !todo.done);
  const done = todos.filter((todo) => todo.done);
  const current = open[0] || null;
  const upNext = open.slice(1);
  const percent = todos.length ? Math.round((done.length / todos.length) * 100) : 0;

  byId('viewboardTitle').textContent = room.title || 'Untitled list';
  byId('viewboardProgressText').textContent = todos.length ? `${done.length} of ${todos.length} done` : 'No tasks yet';
  const progress = byId('viewboardProgress');
  progress.setAttribute('aria-valuenow', String(percent));
  progress.setAttribute('aria-valuetext', `${done.length} of ${todos.length} tasks done`);
  byId('viewboardProgressBar').style.width = `${percent}%`;

  const nowCard = byId('viewboardNow');
  nowCard.classList.toggle('is-flash', state.display.heroFlashUntil > Date.now());
  byId('viewboardNowLabel').textContent = current ? 'Task now' : todos.length ? 'All done' : 'Task now';
  const nowText = byId('viewboardNowText');
  const currentText = current ? current.text : '';
  nowText.textContent = current
    ? current.text
    : todos.length ? 'Every task is checked off.' : 'Nothing on the list yet.';
  nowText.classList.toggle('is-medium', currentText.length > 48 && currentText.length <= 110);
  nowText.classList.toggle('is-long', currentText.length > 110);
  nowText.classList.toggle('is-empty', !current);
  byId('viewboardNowMeta').textContent = current
    ? `Added by ${current.author || 'someone'} · 1 of ${open.length} open`
    : '';

  const upNextList = byId('viewboardUpNext');
  upNextList.replaceChildren();
  for (const [index, todo] of upNext.entries()) {
    upNextList.appendChild(buildBoardItem(todo, { index: index + 2 }));
  }
  const upNextEmpty = byId('viewboardUpNextEmpty');
  upNextEmpty.hidden = upNext.length > 0;
  upNextEmpty.textContent = current
    ? 'Nothing else waiting.'
    : todos.length ? 'Everything is checked off.' : 'New tasks will show up here.';
  byId('viewboardUpNextCount').textContent = upNext.length ? String(upNext.length) : '';

  const doneList = byId('viewboardDone');
  doneList.replaceChildren();
  for (const todo of done) doneList.appendChild(buildBoardItem(todo, { done: true }));
  byId('viewboardDoneEmpty').hidden = done.length > 0;
  byId('viewboardDoneCount').textContent = done.length ? String(done.length) : '';

  renderTicker();
  renderIcons();
}

function updateDisplayMenuState() {
  const ready = Boolean(state.room && state.roomId);
  for (const item of byId('moreMenu').querySelectorAll('[data-display-mode]')) item.disabled = !ready;
  byId('moreMenuHint').hidden = ready;
}

function openMoreMenu() {
  updateDisplayMenuState();
  const menu = byId('moreMenu');
  menu.hidden = false;
  byId('moreButton').setAttribute('aria-expanded', 'true');
  const first = menu.querySelector('.topbar-menu-item:not(:disabled)');
  if (first) {
    first.focus();
  } else {
    menu.tabIndex = -1;
    menu.focus();
  }
}

function closeMoreMenu({ returnFocus = false } = {}) {
  const menu = byId('moreMenu');
  if (menu.hidden) return;
  menu.hidden = true;
  byId('moreButton').setAttribute('aria-expanded', 'false');
  if (returnFocus) byId('moreButton').focus();
}

async function enterDisplayMode(mode, { updateUrl = true, fullscreen = true } = {}) {
  if (!state.room || !state.roomId) {
    showToast('Open a list first to use big screen mode.', true);
    return;
  }
  closeMoreMenu();
  if (updateUrl) history.pushState({ displayMode: mode }, '', roomRoute(state.roomId, state.key, mode));
  const root = byId('displayMode');
  state.display.mode = mode;
  state.display.filter = 'all';
  for (const todo of state.room.todos || []) state.seenTodoIds.add(todo.id);
  state.display.lastControllerKey = mode === 'controller' ? controllerDataKey(state.room) : null;
  state.display.controllerPendingKey = null;
  state.display.lastTodos = (state.room.todos || []).map((todo) => ({ ...todo }));
  state.display.lastChatIds = new Set((state.room.chat || []).map((message) => message.id));
  state.display.flashes = new Map();
  state.display.heroFlashUntil = 0;
  state.display.ticker = [];
  root.setAttribute('aria-label', mode === 'controller' ? 'Controller' : 'Viewboard');
  byId('displayController').hidden = mode !== 'controller';
  byId('displayViewboard').hidden = mode !== 'viewboard';
  root.appendChild(toast);
  root.hidden = false;
  document.body.classList.add('display-active');
  const topbar = document.querySelector('.topbar');
  topbar.inert = true;
  topbar.setAttribute('aria-hidden', 'true');
  appShell.inert = true;
  appShell.setAttribute('aria-hidden', 'true');
  setConnectionLabel(byId('connectionLabel').textContent || 'Live');
  if (mode === 'controller') renderController();
  else renderViewboard();
  (mode === 'controller' ? byId('controllerExit') : byId('viewboardExit')).focus({ preventScroll: true });
  const requestFullscreen = root.requestFullscreen || root.webkitRequestFullscreen;
  if (fullscreen && typeof requestFullscreen === 'function') {
    try {
      await requestFullscreen.call(root, { navigationUI: 'hide' });
      if (state.display.mode !== mode && (document.fullscreenElement || document.webkitFullscreenElement) === root) {
        const exitFullscreen = document.exitFullscreen || document.webkitExitFullscreen;
        if (typeof exitFullscreen === 'function') await exitFullscreen.call(document);
      }
    } catch {
      // The overlay still covers the screen when fullscreen is not available.
    }
  }
}

function exitDisplayMode({ restoreFocus = true, updateUrl = true } = {}) {
  if (!state.display.mode) return;
  state.display.mode = null;
  if (updateUrl && state.roomId) history.replaceState({}, '', roomRoute(state.roomId, state.key, null));
  state.display.ticker = [];
  state.display.flashes = new Map();
  state.display.lastControllerKey = null;
  state.display.controllerPendingKey = null;
  byId('displayMode').hidden = true;
  if (toast.parentElement === byId('displayMode')) document.body.appendChild(toast);
  toast.classList.remove('is-visible');
  document.body.classList.remove('display-active');
  const topbar = document.querySelector('.topbar');
  topbar.inert = false;
  topbar.removeAttribute('aria-hidden');
  appShell.inert = false;
  appShell.removeAttribute('aria-hidden');
  const restoreFocusNow = () => {
    if (restoreFocus) byId('moreButton').focus({ preventScroll: true });
  };
  if (document.fullscreenElement || document.webkitFullscreenElement) {
    const exitFullscreen = document.exitFullscreen || document.webkitExitFullscreen;
    if (typeof exitFullscreen === 'function') {
      Promise.resolve(exitFullscreen.call(document)).then(restoreFocusNow).catch(restoreFocusNow);
    } else {
      restoreFocusNow();
    }
  } else {
    restoreFocusNow();
  }
}

function handleFullscreenChange() {
  if (!state.display.mode) return;
  if (!(document.fullscreenElement || document.webkitFullscreenElement)) exitDisplayMode();
}

document.addEventListener('fullscreenchange', handleFullscreenChange);
document.addEventListener('webkitfullscreenchange', handleFullscreenChange);

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (!byId('moreMenu').hidden) {
    closeMoreMenu({ returnFocus: true });
    return;
  }
  if (!state.display.mode) return;
  event.preventDefault();
  exitDisplayMode();
});

byId('moreButton').addEventListener('click', () => {
  if (byId('moreMenu').hidden) openMoreMenu();
  else closeMoreMenu();
});
for (const item of byId('moreMenu').querySelectorAll('[data-display-mode]')) {
  item.addEventListener('click', () => enterDisplayMode(item.dataset.displayMode));
}
byId('moreMenu').addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    closeMoreMenu({ returnFocus: true });
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = [...byId('moreMenu').querySelectorAll('.topbar-menu-item:not(:disabled)')];
  if (!items.length) return;
  event.preventDefault();
  const currentIndex = items.indexOf(document.activeElement);
  let nextIndex = event.key === 'ArrowDown' ? currentIndex + 1
    : event.key === 'ArrowUp' ? currentIndex - 1
      : event.key === 'Home' ? 0 : items.length - 1;
  if (nextIndex < 0) nextIndex = items.length - 1;
  if (nextIndex >= items.length) nextIndex = 0;
  items[nextIndex].focus();
});
byId('moreMenu').addEventListener('focusout', () => {
  window.setTimeout(() => {
    const menu = byId('moreMenu');
    if (menu.hidden) return;
    if (menu.contains(document.activeElement) || document.activeElement === byId('moreButton')) return;
    closeMoreMenu();
  }, 0);
});
document.addEventListener('pointerdown', (event) => {
  if (byId('moreMenu').hidden) return;
  if (event.target.closest('#moreMenu') || event.target.closest('#moreButton')) return;
  closeMoreMenu();
});

byId('controllerExit').addEventListener('click', () => exitDisplayMode());
byId('viewboardExit').addEventListener('click', () => exitDisplayMode());
byId('controllerAddForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = byId('controllerTaskInput');
  if (!input.value.trim()) return;
  if (sendSocket({ type: 'todo:add', text: input.value })) input.value = '';
});
byId('controllerTaskInput').addEventListener('focus', () => sendActivity('editing the list'));

window.addEventListener('popstate', () => {
  const mode = displayModeFromPath();
  const params = new URLSearchParams(window.location.search);
  const roomId = params.get('room');
  const key = roomId ? (params.get('key') || ownerKey(roomId)) : null;
  if (mode) {
    if (!roomId) {
      showDashboard({ mode, updateUrl: false });
      return;
    }
    if (state.roomId === roomId && state.room) {
      if (state.display.mode !== mode) enterDisplayMode(mode, { updateUrl: false, fullscreen: false });
      return;
    }
    openRoom(roomId, key, { mode, updateUrl: false });
    return;
  }
  if (roomId) {
    if (state.roomId === roomId && state.room) {
      if (state.display.mode) exitDisplayMode({ restoreFocus: false, updateUrl: false });
      return;
    }
    openRoom(roomId, key, { updateUrl: false });
    return;
  }
  showDashboard({ updateUrl: false });
});

async function start() {
  const startedAt = Date.now();
  startLoaderFeedback(startedAt);
  byId('identityButton').textContent = getName();
  const mode = displayModeFromPath();
  const params = new URLSearchParams(window.location.search);
  const roomId = params.get('room');
  const key = roomId ? (params.get('key') || ownerKey(roomId)) : null;
  if (mode && roomId) {
    if (key) {
      while (true) {
        await waitForConnection();
        if (await openRoom(roomId, key, { retryOnNetworkError: true, mode, updateUrl: false })) break;
      }
      finishLoading(startedAt);
      return;
    }
    showToast('This list needs its invite link or the owner key saved in this browser.', true);
  }
  if (!mode && roomId && key && key !== ownerKey(roomId)) {
    while (true) {
      await waitForConnection();
      if (await openRoom(roomId, key, { retryOnNetworkError: true })) break;
    }
    finishLoading(startedAt);
    return;
  }
  if (!mode && roomId && key) rememberInvite(roomId, key);
  showDashboard({ mode, updateUrl: true, replace: true });
  finishLoading(startedAt);
}

start();
