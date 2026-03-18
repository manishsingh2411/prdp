// ═══════════════════════════════════════════════════════════
//  FMPT Board — Multi-project Intelligent Whiteboard
// ═══════════════════════════════════════════════════════════

// ─── State ───────────────────────────────────────────────
let currentProjectId = null;
const board = { nodes: [], edges: [] };
let selectedNodeId = null;
let saveTimer = null;

// ─── Browser sessions state ──────────────────────────────
// Key = nodeId, Value = { iframe, url, history[], historyIdx }
const browserSessions = {};
let activeBrowserNodeId = null;

// ─── DOM refs (board view) ───────────────────────────────
const projectsView = document.getElementById('projects-view');
const boardView = document.getElementById('board-view');
const projectsGrid = document.getElementById('projects-grid');
const newProjectBtn = document.getElementById('new-project-btn');
const backBtn = document.getElementById('back-btn');
const projectNameEl = document.getElementById('project-name');
const canvas = document.getElementById('canvas');
const canvasWrapper = document.getElementById('canvas-wrapper');
const svg = document.getElementById('connections-svg');
const saveBtn = document.getElementById('save-btn');
const saveStatus = document.getElementById('save-status');

// ─── Browser panel DOM refs ──────────────────────────────
const browserPanel = document.getElementById('browser-panel');
const bpTabs = document.getElementById('bp-tabs');
const bpUrl = document.getElementById('bp-url');
const bpGo = document.getElementById('bp-go');
const bpBack = document.getElementById('bp-back');
const bpForward = document.getElementById('bp-forward');
const bpCloseAll = document.getElementById('bp-close-all');
const bpViewport = document.getElementById('bp-viewport');
const bpEmpty = document.getElementById('bp-empty');

// ─── Utilities ───────────────────────────────────────────
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

function esc(str) {
  const d = document.createElement('div');
  d.textContent = str || '';
  return d.innerHTML;
}

function relativeTime(isoStr) {
  if (!isoStr) return '';
  const diff = Date.now() - new Date(isoStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

// ═══════════════════════════════════════════════════════════
//  ROUTER
// ═══════════════════════════════════════════════════════════

function navigate(hash) {
  window.location.hash = hash;
}

function getRoute() {
  const hash = window.location.hash || '#/projects';
  const boardMatch = hash.match(/^#\/board\/(.+)$/);
  if (boardMatch) return { view: 'board', id: boardMatch[1] };
  return { view: 'projects' };
}

async function handleRoute() {
  const route = getRoute();
  if (route.view === 'board') {
    projectsView.style.display = 'none';
    boardView.style.display = 'flex';
    await openBoard(route.id);
  } else {
    boardView.style.display = 'none';
    projectsView.style.display = 'flex';
    currentProjectId = null;
    clearBoard();
    await loadProjectsList();
  }
}

window.addEventListener('hashchange', handleRoute);

// ═══════════════════════════════════════════════════════════
//  PROJECTS LIST
// ═══════════════════════════════════════════════════════════

async function loadProjectsList() {
  try {
    const res = await fetch('/api/projects');
    const projects = await res.json();
    renderProjectsGrid(projects);
  } catch (e) {
    console.error('Failed to load projects:', e);
    projectsGrid.innerHTML = '<p class="empty-msg">Failed to load projects.</p>';
  }
}

function renderProjectsGrid(projects) {
  if (!projects.length) {
    projectsGrid.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📋</div>
        <h3>No projects yet</h3>
        <p>Create your first project to get started</p>
      </div>`;
    return;
  }

  projectsGrid.innerHTML = projects.map(p => `
    <div class="project-card" data-project-id="${p.id}">
      <div class="project-card-header">
        <h3 class="project-card-name">${esc(p.name)}</h3>
        <button class="project-card-delete" data-delete-project="${p.id}" title="Delete project">✕</button>
      </div>
      <div class="project-card-stats">
        <span>${p.node_count} element${p.node_count !== 1 ? 's' : ''}</span>
        <span>${p.edge_count} connection${p.edge_count !== 1 ? 's' : ''}</span>
      </div>
      <div class="project-card-footer">
        <span class="project-card-time">${relativeTime(p.updated_at)}</span>
        <button class="btn-open" data-open-project="${p.id}">Open →</button>
      </div>
    </div>`).join('');

  // Wire events
  projectsGrid.querySelectorAll('[data-open-project]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      navigate(`#/board/${btn.dataset.openProject}`);
    });
  });

  projectsGrid.querySelectorAll('.project-card').forEach(card => {
    card.addEventListener('click', () => {
      navigate(`#/board/${card.dataset.projectId}`);
    });
  });

  projectsGrid.querySelectorAll('[data-delete-project]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.deleteProject;
      const name = btn.closest('.project-card').querySelector('.project-card-name').textContent;
      if (!confirm(`Delete "${name}"? This cannot be undone.`)) return;
      await fetch(`/api/projects/${id}`, { method: 'DELETE' });
      await loadProjectsList();
    });
  });
}

newProjectBtn.addEventListener('click', async () => {
  const name = prompt('Project name:', 'New Project');
  if (!name || !name.trim()) return;
  try {
    const res = await fetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.trim() }),
    });
    const project = await res.json();
    navigate(`#/board/${project.id}`);
  } catch (e) {
    console.error('Failed to create project:', e);
  }
});

// ═══════════════════════════════════════════════════════════
//  BOARD — API
// ═══════════════════════════════════════════════════════════

async function loadBoardData(projectId) {
  try {
    const res = await fetch(`/api/projects/${projectId}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    console.error('Load failed:', e);
    return null;
  }
}

async function persistBoard() {
  if (!currentProjectId) return { status: 'error' };
  try {
    const res = await fetch(`/api/projects/${currentProjectId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodes: board.nodes, edges: board.edges }),
    });
    return await res.json();
  } catch (e) {
    console.error('Save failed:', e);
    return { status: 'error' };
  }
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const res = await persistBoard();
    if (res.status === 'saved') flashSave('Auto-saved ✓');
  }, 1500);
}

function flashSave(msg) {
  saveStatus.textContent = msg;
  saveStatus.classList.add('visible');
  setTimeout(() => saveStatus.classList.remove('visible'), 2500);
}

// ─── Open / Close board ──────────────────────────────────

async function openBoard(projectId) {
  clearBoard();
  currentProjectId = projectId;

  const data = await loadBoardData(projectId);
  if (!data) {
    navigate('#/projects');
    return;
  }

  projectNameEl.textContent = data.name || 'Untitled';
  document.title = `${data.name || 'Untitled'} — FMPT Board`;

  if (data.nodes?.length) {
    board.nodes = data.nodes;
    for (const node of board.nodes) {
      const el = buildNodeEl(node);
      canvas.appendChild(el);
      attachNodeEvents(el, node.id);
    }
  }

  if (data.edges?.length) {
    board.edges = data.edges;
  }

  drawAllConnections();
}

function clearBoard() {
  if (saveTimer) clearTimeout(saveTimer);
  closeAllBrowserSessions();
  board.nodes = [];
  board.edges = [];
  selectedNodeId = null;
  canvas.innerHTML = '';
  svg.innerHTML = '';
}

// ─── Project name editing ────────────────────────────────

projectNameEl.addEventListener('blur', async () => {
  const newName = projectNameEl.textContent.trim();
  if (!newName || !currentProjectId) return;
  document.title = `${newName} — FMPT Board`;
  await fetch(`/api/projects/${currentProjectId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: newName }),
  });
});

projectNameEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    projectNameEl.blur();
  }
});

backBtn.addEventListener('click', () => navigate('#/projects'));

// ═══════════════════════════════════════════════════════════
//  BOARD — Node helpers
// ═══════════════════════════════════════════════════════════

function getNode(id) {
  return board.nodes.find(n => n.id === id);
}

function updateNodeData(id, patch) {
  const node = getNode(id);
  if (node) Object.assign(node.data, patch);
  scheduleSave();
}

function updateNodePosition(id, x, y) {
  const node = getNode(id);
  if (node) { node.position = { x, y }; }
}

function defaultData(type) {
  switch (type) {
    case 'goaler': return { title: '', description: '', status: '' };
    case 'research': return { topic: '', notes: '', findings: [], browserUrl: '' };
    case 'note': return { text: '' };
    default: return {};
  }
}

// ═══════════════════════════════════════════════════════════
//  BOARD — Node DOM
// ═══════════════════════════════════════════════════════════

function buildNodeEl(node) {
  const el = document.createElement('div');
  el.className = `node ${node.type}-node`;
  el.id = `node-${node.id}`;
  el.dataset.nodeId = node.id;
  el.style.left = `${node.position.x}px`;
  el.style.top = `${node.position.y}px`;

  let bodyHTML = '';

  if (node.type === 'goaler') {
    bodyHTML = `
      <div class="field">
        <label>Goal</label>
        <input type="text" data-field="title" value="${esc(node.data.title)}" placeholder="What do you want to achieve?" />
      </div>
      <div class="field">
        <label>Description</label>
        <textarea data-field="description" placeholder="Describe your goal in detail..." rows="3">${esc(node.data.description)}</textarea>
      </div>
      <div class="goaler-status">
        <div class="status-title">Status & Next Steps</div>
        <div class="status-content">${esc(node.data.status) || 'Connect research elements to see progress here.'}</div>
      </div>`;
  } else if (node.type === 'research') {
    const findingsHTML = (node.data.findings || []).map(f => `
      <div class="finding-item" data-finding-id="${f.id}">
        <span class="finding-tag ${f.tag}">${f.tag}</span>
        <span class="finding-text">${esc(f.text)}</span>
        <button class="finding-remove" data-remove-finding="${f.id}">×</button>
      </div>`).join('');

    bodyHTML = `
      <div class="field">
        <label>Topic</label>
        <input type="text" data-field="topic" value="${esc(node.data.topic)}" placeholder="What are you researching?" />
      </div>
      <div class="field">
        <label>Notes</label>
        <textarea data-field="notes" placeholder="Your research notes..." rows="3">${esc(node.data.notes)}</textarea>
      </div>
      <div class="field">
        <label>Findings (${(node.data.findings || []).length})</label>
        <div class="findings-list">${findingsHTML}</div>
        <div class="add-finding-row">
          <input type="text" data-finding-input placeholder="Add a finding..." />
          <select data-finding-tag>
            <option value="concept">Concept</option>
            <option value="product">Product</option>
          </select>
          <button class="btn-add" data-add-finding>+</button>
        </div>
      </div>
      <button class="btn-browser" data-open-browser="${node.id}">
        <span class="browser-dot ${node.data.browserUrl ? 'active' : ''}"></span>
        🌐 Open Browser
      </button>`;
  } else if (node.type === 'note') {
    bodyHTML = `
      <textarea data-field="text" placeholder="Write your thoughts, intuition, reasoning..." rows="5">${esc(node.data.text)}</textarea>`;
  }

  const icon = { goaler: '🎯', research: '🔬', note: '📝' }[node.type] || '📄';
  const label = node.type.toUpperCase();

  el.innerHTML = `
    <div class="port port-in" data-port="in" data-node-id="${node.id}"></div>
    <div class="node-header">
      <span>${icon}</span> ${label}
      <button class="node-delete" data-delete-node="${node.id}" title="Delete">✕</button>
    </div>
    <div class="node-body">${bodyHTML}</div>
    <div class="port port-out" data-port="out" data-node-id="${node.id}"></div>`;

  return el;
}

function rerenderNodeFindings(nodeId) {
  const node = getNode(nodeId);
  if (!node || node.type !== 'research') return;
  const el = document.getElementById(`node-${nodeId}`);
  if (!el) return;
  const newEl = buildNodeEl(node);
  newEl.className = el.className;
  canvas.replaceChild(newEl, el);
  attachNodeEvents(newEl, nodeId);
}

// ═══════════════════════════════════════════════════════════
//  BOARD — Node events
// ═══════════════════════════════════════════════════════════

function attachNodeEvents(el, nodeId) {
  el.querySelectorAll('[data-field]').forEach(input => {
    input.addEventListener('input', () => {
      updateNodeData(nodeId, { [input.dataset.field]: input.value });
    });
  });

  const deleteBtn = el.querySelector('[data-delete-node]');
  if (deleteBtn) {
    deleteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      removeNode(nodeId);
    });
  }

  const addBtn = el.querySelector('[data-add-finding]');
  if (addBtn) {
    const input = el.querySelector('[data-finding-input]');
    const tagSelect = el.querySelector('[data-finding-tag]');
    const doAdd = () => {
      const text = input.value.trim();
      if (!text) return;
      const node = getNode(nodeId);
      const findings = [...(node.data.findings || []), { id: uid(), text, tag: tagSelect.value }];
      updateNodeData(nodeId, { findings });
      rerenderNodeFindings(nodeId);
    };
    addBtn.addEventListener('click', doAdd);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doAdd(); });
  }

  el.querySelectorAll('[data-remove-finding]').forEach(btn => {
    btn.addEventListener('click', () => {
      const fid = btn.dataset.removeFinding;
      const node = getNode(nodeId);
      node.data.findings = (node.data.findings || []).filter(f => f.id !== fid);
      scheduleSave();
      rerenderNodeFindings(nodeId);
    });
  });

  const browserBtn = el.querySelector('[data-open-browser]');
  if (browserBtn) {
    browserBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openBrowserSession(nodeId);
    });
  }

  el.addEventListener('mousedown', (e) => {
    if (e.target.closest('.port')) return;
    selectNode(nodeId);
  });
}

// ═══════════════════════════════════════════════════════════
//  BOARD — Node CRUD
// ═══════════════════════════════════════════════════════════

function addNode(type, x, y) {
  const node = {
    id: uid(),
    type,
    position: { x, y },
    data: defaultData(type),
  };
  board.nodes.push(node);
  const el = buildNodeEl(node);
  canvas.appendChild(el);
  attachNodeEvents(el, node.id);
  selectNode(node.id);
  scheduleSave();
  return node;
}

function removeNode(id) {
  board.nodes = board.nodes.filter(n => n.id !== id);
  board.edges = board.edges.filter(e => e.source !== id && e.target !== id);
  const el = document.getElementById(`node-${id}`);
  if (el) el.remove();
  if (selectedNodeId === id) selectedNodeId = null;
  drawAllConnections();
  scheduleSave();
}

function selectNode(id) {
  document.querySelectorAll('.node.selected').forEach(el => el.classList.remove('selected'));
  selectedNodeId = id;
  if (id) {
    const el = document.getElementById(`node-${id}`);
    if (el) el.classList.add('selected');
  }
}

// ═══════════════════════════════════════════════════════════
//  BOARD — Connections (SVG)
// ═══════════════════════════════════════════════════════════

function bezierPath(x1, y1, x2, y2) {
  const dx = Math.max(Math.abs(x2 - x1) * 0.5, 50);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

function getPortCenter(nodeId, portType) {
  const portEl = document.querySelector(`.port[data-node-id="${nodeId}"][data-port="${portType}"]`);
  if (!portEl) return null;
  const r = portEl.getBoundingClientRect();
  const wr = canvasWrapper.getBoundingClientRect();
  return { x: r.left + r.width / 2 - wr.left, y: r.top + r.height / 2 - wr.top };
}

function drawAllConnections() {
  const temp = svg.querySelector('#temp-connection');
  svg.innerHTML = '';
  if (temp) svg.appendChild(temp);

  for (const edge of board.edges) {
    const from = getPortCenter(edge.source, 'out');
    const to = getPortCenter(edge.target, 'in');
    if (!from || !to) continue;

    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', bezierPath(from.x, from.y, to.x, to.y));
    path.classList.add('active');
    path.dataset.edgeId = edge.id;
    path.addEventListener('click', () => {
      board.edges = board.edges.filter(e => e.id !== edge.id);
      drawAllConnections();
      scheduleSave();
    });
    path.style.pointerEvents = 'stroke';
    svg.insertBefore(path, temp);
  }
}

// ═══════════════════════════════════════════════════════════
//  BOARD — Drag: move nodes
// ═══════════════════════════════════════════════════════════

let nodeDrag = null;

canvas.addEventListener('mousedown', (e) => {
  const header = e.target.closest('.node-header');
  if (!header) return;
  if (e.target.closest('.node-delete')) return;
  const nodeEl = header.closest('.node');
  if (!nodeEl) return;

  selectNode(nodeEl.dataset.nodeId);

  nodeDrag = {
    nodeId: nodeEl.dataset.nodeId,
    el: nodeEl,
    startX: e.clientX,
    startY: e.clientY,
    origLeft: parseInt(nodeEl.style.left),
    origTop: parseInt(nodeEl.style.top),
  };
  e.preventDefault();
});

document.addEventListener('mousemove', (e) => {
  if (!nodeDrag) return;
  const dx = e.clientX - nodeDrag.startX;
  const dy = e.clientY - nodeDrag.startY;
  nodeDrag.el.style.left = `${nodeDrag.origLeft + dx}px`;
  nodeDrag.el.style.top = `${nodeDrag.origTop + dy}px`;
  drawAllConnections();
});

document.addEventListener('mouseup', () => {
  if (nodeDrag) {
    updateNodePosition(nodeDrag.nodeId, parseInt(nodeDrag.el.style.left), parseInt(nodeDrag.el.style.top));
    scheduleSave();
    nodeDrag = null;
  }
});

// ═══════════════════════════════════════════════════════════
//  BOARD — Drag: create connections
// ═══════════════════════════════════════════════════════════

let connDrag = null;

canvas.addEventListener('mousedown', (e) => {
  const port = e.target.closest('.port[data-port="out"]');
  if (!port) return;

  const nodeId = port.dataset.nodeId;
  const center = getPortCenter(nodeId, 'out');
  if (!center) return;

  let tempPath = svg.querySelector('#temp-connection');
  if (!tempPath) {
    tempPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    tempPath.id = 'temp-connection';
    svg.appendChild(tempPath);
  }

  connDrag = { sourceId: nodeId, startX: center.x, startY: center.y };
  tempPath.setAttribute('d', bezierPath(center.x, center.y, center.x, center.y));
  e.preventDefault();
  e.stopPropagation();
});

document.addEventListener('mousemove', (e) => {
  if (!connDrag) return;
  const wr = canvasWrapper.getBoundingClientRect();
  const mx = e.clientX - wr.left;
  const my = e.clientY - wr.top;
  const tempPath = svg.querySelector('#temp-connection');
  if (tempPath) {
    tempPath.setAttribute('d', bezierPath(connDrag.startX, connDrag.startY, mx, my));
  }
});

document.addEventListener('mouseup', (e) => {
  if (!connDrag) return;
  const tempPath = svg.querySelector('#temp-connection');
  if (tempPath) tempPath.remove();

  const port = e.target.closest('.port[data-port="in"]');
  if (port) {
    const targetId = port.dataset.nodeId;
    if (targetId !== connDrag.sourceId) {
      const exists = board.edges.some(
        edge => edge.source === connDrag.sourceId && edge.target === targetId
      );
      if (!exists) {
        board.edges.push({ id: uid(), source: connDrag.sourceId, target: targetId });
        drawAllConnections();
        scheduleSave();
      }
    }
  }
  connDrag = null;
});

// ═══════════════════════════════════════════════════════════
//  BOARD — Drop from sidebar
// ═══════════════════════════════════════════════════════════

document.querySelectorAll('.sidebar-item[draggable]').forEach(item => {
  item.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('text/plain', item.dataset.type);
    e.dataTransfer.effectAllowed = 'copy';
  });
});

canvasWrapper.addEventListener('dragover', (e) => {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  canvasWrapper.classList.add('drag-over');
});

canvasWrapper.addEventListener('dragleave', () => {
  canvasWrapper.classList.remove('drag-over');
});

canvasWrapper.addEventListener('drop', (e) => {
  e.preventDefault();
  canvasWrapper.classList.remove('drag-over');
  const type = e.dataTransfer.getData('text/plain');
  if (!type) return;
  const wr = canvasWrapper.getBoundingClientRect();
  addNode(type, Math.max(0, e.clientX - wr.left - 140), Math.max(0, e.clientY - wr.top - 20));
});

// ─── Deselect / keyboard ─────────────────────────────────

canvasWrapper.addEventListener('mousedown', (e) => {
  if (e.target === canvas || e.target === canvasWrapper) selectNode(null);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Delete' && selectedNodeId) {
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return;
    removeNode(selectedNodeId);
  }
});

saveBtn.addEventListener('click', async () => {
  if (saveTimer) clearTimeout(saveTimer);
  const res = await persistBoard();
  if (res.status === 'saved') flashSave('Saved!');
});

// ═══════════════════════════════════════════════════════════
//  BROWSER SESSION MANAGER
// ═══════════════════════════════════════════════════════════

function openBrowserSession(nodeId) {
  browserPanel.classList.remove('hidden');

  if (browserSessions[nodeId]) {
    switchBrowserSession(nodeId);
    return;
  }

  const node = getNode(nodeId);
  const startUrl = node?.data?.browserUrl || 'https://www.google.com/webhp?igu=1';

  const iframe = document.createElement('iframe');
  iframe.className = 'bp-hidden';
  iframe.src = proxyUrl(startUrl);
  bpViewport.appendChild(iframe);

  browserSessions[nodeId] = {
    iframe,
    url: startUrl,
    history: [startUrl],
    historyIdx: 0,
  };

  switchBrowserSession(nodeId);
}

function switchBrowserSession(nodeId) {
  // Hide all iframes
  bpViewport.querySelectorAll('iframe').forEach(f => f.classList.add('bp-hidden'));

  const session = browserSessions[nodeId];
  if (!session) return;

  activeBrowserNodeId = nodeId;
  session.iframe.classList.remove('bp-hidden');
  bpUrl.value = session.url || '';
  bpEmpty.classList.toggle('bp-hidden', !!session.url);

  renderBrowserTabs();
  updateBrowserDots();
}

function closeBrowserSession(nodeId) {
  const session = browserSessions[nodeId];
  if (!session) return;

  session.iframe.remove();
  delete browserSessions[nodeId];

  if (activeBrowserNodeId === nodeId) {
    const remaining = Object.keys(browserSessions);
    if (remaining.length > 0) {
      switchBrowserSession(remaining[remaining.length - 1]);
    } else {
      activeBrowserNodeId = null;
      browserPanel.classList.add('hidden');
    }
  }

  renderBrowserTabs();
  updateBrowserDots();
}

function closeAllBrowserSessions() {
  for (const nodeId of Object.keys(browserSessions)) {
    browserSessions[nodeId].iframe.remove();
    delete browserSessions[nodeId];
  }
  activeBrowserNodeId = null;
  browserPanel.classList.add('hidden');
  bpTabs.innerHTML = '';
  updateBrowserDots();
}

function toUrl(input) {
  if (/^https?:\/\//.test(input)) return input;
  if (/^[\w-]+(\.[\w-]+)+/.test(input) && !/\s/.test(input)) return 'https://' + input;
  return 'https://www.google.com/search?q=' + encodeURIComponent(input);
}

function proxyUrl(realUrl) {
  return '/api/proxy?url=' + encodeURIComponent(realUrl);
}

function navigateBrowser(url) {
  if (!activeBrowserNodeId) return;
  const session = browserSessions[activeBrowserNodeId];
  if (!session) return;

  url = toUrl(url);

  session.url = url;
  session.iframe.src = proxyUrl(url);
  bpUrl.value = url;
  bpEmpty.classList.add('bp-hidden');

  // Manage simple history
  if (session.historyIdx < session.history.length - 1) {
    session.history = session.history.slice(0, session.historyIdx + 1);
  }
  session.history.push(url);
  session.historyIdx = session.history.length - 1;

  // Persist URL to node data
  updateNodeData(activeBrowserNodeId, { browserUrl: url });
  renderBrowserTabs();
  updateBrowserDots();
}

function browserGoBack() {
  if (!activeBrowserNodeId) return;
  const s = browserSessions[activeBrowserNodeId];
  if (!s || s.historyIdx <= 0) return;
  s.historyIdx--;
  s.url = s.history[s.historyIdx];
  s.iframe.src = proxyUrl(s.url);
  bpUrl.value = s.url;
  updateNodeData(activeBrowserNodeId, { browserUrl: s.url });
}

function browserGoForward() {
  if (!activeBrowserNodeId) return;
  const s = browserSessions[activeBrowserNodeId];
  if (!s || s.historyIdx >= s.history.length - 1) return;
  s.historyIdx++;
  s.url = s.history[s.historyIdx];
  s.iframe.src = proxyUrl(s.url);
  bpUrl.value = s.url;
  updateNodeData(activeBrowserNodeId, { browserUrl: s.url });
}

function renderBrowserTabs() {
  bpTabs.innerHTML = '';
  for (const nodeId of Object.keys(browserSessions)) {
    const node = getNode(nodeId);
    const label = node?.data?.topic || 'Research';
    const isActive = nodeId === activeBrowserNodeId;

    const tab = document.createElement('button');
    tab.className = `bp-tab${isActive ? ' active' : ''}`;
    tab.innerHTML = `
      <span>${esc(label)}</span>
      <span class="bp-tab-close" data-close-session="${nodeId}">×</span>`;

    tab.addEventListener('click', (e) => {
      if (e.target.closest('[data-close-session]')) {
        e.stopPropagation();
        closeBrowserSession(e.target.closest('[data-close-session]').dataset.closeSession);
        return;
      }
      switchBrowserSession(nodeId);
    });

    bpTabs.appendChild(tab);
  }
}

function updateBrowserDots() {
  document.querySelectorAll('.btn-browser').forEach(btn => {
    const nid = btn.dataset.openBrowser;
    const dot = btn.querySelector('.browser-dot');
    if (dot) {
      const hasSession = !!browserSessions[nid];
      const node = getNode(nid);
      const hasUrl = node?.data?.browserUrl;
      dot.classList.toggle('active', hasSession || !!hasUrl);
    }
  });
}

// ─── Browser panel event wiring ──────────────────────────

bpGo.addEventListener('click', () => {
  const url = bpUrl.value.trim();
  if (url) navigateBrowser(url);
});

bpUrl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const url = bpUrl.value.trim();
    if (url) navigateBrowser(url);
  }
});

bpBack.addEventListener('click', browserGoBack);
bpForward.addEventListener('click', browserGoForward);
bpCloseAll.addEventListener('click', closeAllBrowserSessions);

const bpNewTab = document.getElementById('bp-newtab');
bpNewTab.addEventListener('click', () => {
  if (!activeBrowserNodeId) return;
  const session = browserSessions[activeBrowserNodeId];
  if (session?.url) window.open(session.url, '_blank');
});

// ═══════════════════════════════════════════════════════════
//  INIT
// ═══════════════════════════════════════════════════════════

handleRoute();
