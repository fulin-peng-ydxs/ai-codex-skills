import { validateStore, migrateStore } from '/schema.mjs';
import { renderMarkdown } from '/markdown.mjs';
import { MAX_COMMON_CONTENTS, MAX_CONTENT_ITEMS, contentItems, validateCommonContents, mergeCommonContents } from '/common-content-store.mjs';
import { categoryName, categoryNames, renameCategory, removeCategory } from '/category-store.mjs';
import { nextPromptName, MAX_NODE_PROMPTS, transferPrompt, indexNodes, nodeAncestors, nodeRows, subtreeIds, moveNode, removeNode, copyImportedNodes } from '/node-store.mjs';

const $ = (selector) => document.querySelector(selector);
const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const paths = {
  document: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8M8 17h6"/>',
  flow: '<rect x="3" y="3" width="6" height="6" rx="1.5"/><rect x="15" y="15" width="6" height="6" rx="1.5"/><path d="M9 6h6a3 3 0 0 1 3 3v6M6 9v6a3 3 0 0 0 3 3h6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  edit: '<path d="m14 5 5 5M4 20l5-1L20 8a2 2 0 0 0-5-5L4 14v6Z"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/>',
  left: '<path d="m14 6-6 6 6 6"/>',
  right: '<path d="m10 6 6 6-6 6"/>',
  variable: '<path d="M8 3H6a2 2 0 0 0-2 2v4l-2 3 2 3v4a2 2 0 0 0 2 2h2M16 3h2a2 2 0 0 1 2 2v4l2 3-2 3v4a2 2 0 0 1-2 2h-2M10 12h4"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.flow}</svg>`;
const iconButton = (action, label, glyph, disabled = false) => `<button class="icon-button" data-action="${action}" title="${label}" aria-label="${label}" ${disabled ? 'disabled' : ''}>${icon(glyph)}</button>`;
const id = () => crypto.randomUUID();
let data = null;
// Persistence state is shared in shape, while each document keeps its own revision and draft.
const draft = (endpoint, label) => ({ endpoint, label, revision: '', dirty: false, editVersion: 0, saving: false, conflict: false, failure: '', loaded: false, loading: false });
const storeDraft = draft('/api/store', '工作空间');
const guideDraft = { ...draft('/api/guide', '使用指南'), content: '' };
let workspaceView = 'guide';
let commonSearch = '';
const commonContents = () => data?.commonContents || [];
let guideView = 'preview';
let nodeId, promptId;
const collapsedCategories = new Set();
try { for (const name of JSON.parse(localStorage.getItem('prompt-flow-collapsed') || '[]')) collapsedCategories.add(name); } catch {}
const collapsedNodes = new Set();
try { for (const id of JSON.parse(localStorage.getItem('prompt-flow-collapsed-nodes') || '[]')) collapsedNodes.add(id); } catch {}
function saveCollapsedNodes() {
  try { localStorage.setItem('prompt-flow-collapsed-nodes', JSON.stringify([...collapsedNodes])); } catch {}
}

function saveCollapsedCategories() {
  try { localStorage.setItem('prompt-flow-collapsed', JSON.stringify([...collapsedCategories])); } catch {}
}

function revealNode(id) {
  const item = data.nodes.find((entry) => entry.id === id);
  collapsedCategories.delete(flowCategory(item));
  for (const ancestor of nodeAncestors(data.nodes, id)) collapsedNodes.delete(ancestor.id);
  saveCollapsedNodes();
  saveCollapsedCategories();
}
const flowCategory = categoryName;
const categories = () => categoryNames(data);
const categoryGroups = () => {
  const names = new Set([...categories(), ...(data.nodes.some((entry) => !flowCategory(entry)) ? [''] : [])]);
  return [...new Set([...(data.categoryOrder || []).filter((name) => names.has(name)), ...names])];
};
let saveTimer, toastTimer;
// 只记住主动选择的模式，查看 JSON 和新建时自动进入编辑都只是临时切换。
const promptViewKey = 'prompt-flow-prompt-view';
let preferredView = 'preview';
try {
  if (localStorage.getItem(promptViewKey) === 'edit') preferredView = 'edit';
} catch {
  // 浏览器禁用本地存储时，仍可在当前页面切换。
}
let view = preferredView;

function selectPromptView(mode) {
  preferredView = mode;
  view = mode;
  try {
    localStorage.setItem(promptViewKey, mode);
  } catch {
    notify('浏览器无法保存视图偏好，本次选择仅在当前页面有效');
  }
  render();
}

let promptTabsObserver;
let variableResizeObserver;
let cleanupPromptDrag;
let cleanupFlowDrag;
let cleanupCategoryDrag;
let modalSubmit = null;

const node = () => data?.nodes.find((item) => item.id === nodeId);
const prompt = () => node()?.prompts.find((item) => item.id === promptId);
const promptCount = (item) => item.prompts.length;

function ensureSelection() {
  if (!data) return;
  if (!node()) nodeId = data?.nodes[0]?.id;
  if (!prompt()) { promptId = node()?.prompts[0]?.id; view = preferredView; }
}

function notify(message) {
  $('#toast').textContent = message;
  $('#toast').classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('visible'), 2800);
}

function updateSaveFeedback() {
  const resources = [storeDraft, guideDraft];
  const failures = resources.filter((entry) => entry.failure);
  const saving = resources.some((entry) => entry.saving);
  const pending = resources.some((entry) => entry.dirty);
  const loading = resources.some((entry) => entry.loading);
  $('#save-status').textContent = failures.length ? '部分内容尚未保存或加载' : saving ? '正在保存…' : pending ? '等待保存…' : loading ? '正在加载…' : '所有更改已保存';
  $('#save-status').className = failures.length ? 'failed' : pending || saving || loading ? '' : 'saved';
  $('#error-banner').textContent = failures.map((entry) => `${entry.label}：${entry.failure}`).join(' ');
  $('#error-banner').hidden = !failures.length;
  const loadFailed = resources.some((entry) => entry.failure && !entry.loaded);
  $('#retry-save').textContent = loadFailed ? '重试加载' : '重试保存';
  $('#retry-save').hidden = !loadFailed && !resources.some((entry) => entry.dirty && entry.failure && !entry.conflict);
  $('#reload-data').hidden = !resources.some((entry) => entry.conflict);
}

async function request(endpoint, options = {}) {
  const response = await fetch(endpoint, { ...options, signal: AbortSignal.timeout(10000) });
  const result = await response.json();
  if (!response.ok) {
    const failure = new Error(result.error || '请求失败');
    failure.status = response.status;
    throw failure;
  }
  return result;
}

// One in-flight snapshot per resource; edits during a write are saved next.
async function persist(resource, payload) {
  if (!resource.dirty || resource.saving || resource.conflict || !resource.loaded) return;
  resource.saving = true;
  const snapshotVersion = resource.editVersion;
  updateSaveFeedback();
  let succeeded = false;
  try {
    const result = await request(resource.endpoint, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, revision: resource.revision }) });
    resource.revision = result.revision;
    resource.dirty = resource.editVersion !== snapshotVersion;
    resource.failure = '';
    succeeded = true;
  } catch (failure) {
    resource.conflict = failure.status === 409;
    const backup = resource === guideDraft ? '下载指南' : '导出 JSON';
    resource.failure = resource.conflict ? failure.message : `${failure.message} 请重试保存，或${backup}保留当前草稿。`;
  } finally {
    resource.saving = false;
    updateSaveFeedback();
    if (resource.dirty && succeeded) {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 150);
    }
  }
}

async function save() {
  clearTimeout(saveTimer);
  await Promise.all([persist(storeDraft, { data }), persist(guideDraft, { content: guideDraft.content })]);
}

function changed(renderAll = true, resource = storeDraft) {
  resource.dirty = true;
  resource.editVersion++;
  updateSaveFeedback();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 600);
  if (renderAll) render();
}

async function loadResource(resource) {
  if (resource.loading || resource.saving) return;
  resource.loading = true;
  updateSaveFeedback();
  try {
    const result = await request(resource.endpoint);
    if (resource === storeDraft) data = validateStore(result.data);
    else guideDraft.content = result.content;
    resource.revision = result.revision;
    resource.dirty = false;
    resource.conflict = false;
    resource.failure = '';
    resource.loaded = true;
  } catch (failure) {
    resource.failure = failure.message;
  } finally {
    resource.loading = false;
    updateSaveFeedback();
    render();
  }
}

const load = () => loadResource(storeDraft);

function renderSidebar() {
  cleanupFlowDrag?.();
  cleanupCategoryDrag?.();
  $('#guide-entry').setAttribute('aria-current', workspaceView === 'guide' ? 'page' : 'false');
  $('#library-entry').setAttribute('aria-current', workspaceView === 'library' ? 'page' : 'false');
  if (!data) { $('#flow-list').innerHTML = ''; return; }
  const list = $('#flow-list'), scroll = list.scrollTop;
  const search = $('#search').value.trim().toLocaleLowerCase();
  const { rows } = nodeRows(data.nodes, { search, collapsed: collapsedNodes });
  const rowGroups = new Map();
  for (const row of rows) {
    const category = flowCategory(row.entry);
    if (!rowGroups.has(category)) rowGroups.set(category, []);
    rowGroups.get(category).push(row);
  }
  const groups = categoryGroups();
  // 空流程也计入总数，“未分组”只是没有所属流程的节点的展示位置。
  const flows = groups.filter(Boolean);
  const matchedFlows = search
    ? flows.filter(name => rowGroups.has(name) || name.toLocaleLowerCase().includes(search)).length
    : flows.length;
  $('#flow-count').textContent = matchedFlows === flows.length ? flows.length : `${matchedFlows} / ${flows.length}`;
  list.innerHTML = groups.map((name, index) => {
    const entries = rowGroups.get(name) || [];
    // 子节点命中搜索时保留所属流程，展示路径中的一级节点不计入匹配数。
    const rootCount = entries.filter(row => row.depth === 0 && row.matched).length;
    const closed = !search && collapsedCategories.has(name);
    return `<section class="flow-group" data-category="${escape(name)}"><div class="category-header"><button class="category-heading" title="${name ? escape(name) + ' · 双击重命名' : '未分组'}" aria-expanded="${!closed}" aria-controls="category-items-${index}"><span class="category-chevron" aria-hidden="true">${icon('right')}</span><strong>${escape(name || '未分组')}</strong><small>${rootCount}</small></button><div class="category-actions">${iconButton('category-new-node', `新建节点：${escape(name || '未分组')}`, 'plus')}${name ? `${iconButton('rename-category', `重命名流程：${escape(name)}`, 'edit')}${iconButton('remove-category', `删除流程：${escape(name)}`, 'trash')}` : ''}</div></div><div class="category-items" id="category-items-${index}" ${closed ? 'hidden' : ''}>${entries.map(({ entry, depth, childCount, matched }) => `<div class="flow-item node-depth-${Math.min(depth, 4)} ${workspaceView === 'prompts' && entry.id === nodeId ? 'active' : ''} ${search && !matched ? 'search-ancestor' : ''}" data-flow="${escape(entry.id)}">${childCount ? `<button class="node-toggle" aria-label="${!search && collapsedNodes.has(entry.id) ? '展开' : '收起'}子节点：${escape(entry.name)}" aria-expanded="${Boolean(search) || !collapsedNodes.has(entry.id)}">${icon('right')}</button>` : '<span class="node-toggle-spacer" aria-hidden="true"></span>'}<button class="node-select" data-flow="${escape(entry.id)}" title="${escape(entry.name)}（第 ${depth + 1} 层）· 双击重命名" aria-current="${workspaceView === 'prompts' && entry.id === nodeId ? 'page' : 'false'}"><span class="flow-icon ${entry.color}">${icon('flow')}</span><span class="flow-copy"><strong>${escape(entry.name)}</strong><small>${promptCount(entry)} 个提示词${childCount ? ` · ${childCount} 个子节点` : ''}</small></span></button><div class="node-actions">${iconButton('sidebar-new-child', `新建子节点：${escape(entry.name)}`, 'plus')}${iconButton('sidebar-edit-node', `编辑节点：${escape(entry.name)}`, 'edit')}${iconButton('sidebar-delete-node', `删除节点：${escape(entry.name)}`, 'trash')}</div></div>`).join('') || `<div class="category-empty">${search ? '没有匹配的节点' : '拖入节点'}</div>`}</div></section>`;
  }).join('');
  list.scrollTop = scroll;
  list.querySelectorAll('.category-heading').forEach(button => {
    const group = button.closest('.flow-group');
    const name = group.dataset.category;
    let timer, wasClosed;
    const toggle = () => {
      if (!button.isConnected || search || group.querySelector('.inline-name')) return;
      const items = group.querySelector('.category-items');
      items.hidden = !items.hidden;
      button.setAttribute('aria-expanded', String(!items.hidden));
      const key = group.dataset.category;
      if (items.hidden) collapsedCategories.add(key); else collapsedCategories.delete(key);
      saveCollapsedCategories();
    };
    button.addEventListener('click', event => {
      clearTimeout(timer);
      // 名称单击稍候再折叠，避免双击改名时列表跳动。箭头和键盘仍即时响应。
      if (name && event.detail && !event.target.closest('.category-chevron')) {
        if (event.detail === 1) {
          wasClosed = group.querySelector('.category-items').hidden;
          timer = setTimeout(toggle, 320);
        }
      } else toggle();
    });
    if (name) button.addEventListener('dblclick', event => {
      if (event.target.closest('.category-chevron')) return;
      clearTimeout(timer);
      if (group.querySelector('.category-items').hidden !== wasClosed) toggle();
      renameGroup(group);
    });
  });
  list.querySelectorAll('.node-select').forEach(button => button.addEventListener('dblclick', () => {
    const item = data.nodes.find(entry => entry.id === button.dataset.flow);
    editName(button.parentElement, button, '节点名称', item.name, name => {
      const previous = item.name;
      item.name = name;
      sidebarNameChanged(button, previous, name);
    });
  }));
  list.querySelectorAll('.category-actions button').forEach((button) => button.addEventListener('click', () => {
    const group = button.closest('.flow-group');
    if (button.dataset.action === 'category-new-node') createFlow(group.dataset.category);
    else if (button.dataset.action === 'remove-category') deleteGroup(group.dataset.category);
    else renameGroup(group);
  }));
  list.querySelectorAll('.node-actions button').forEach((button) => button.addEventListener('click', () => {
    const item = data.nodes.find((entry) => entry.id === button.closest('.flow-item').dataset.flow);
    if (button.dataset.action === 'sidebar-delete-node') removeEntity('node', item);
    else if (button.dataset.action === 'sidebar-new-child') createFlow(flowCategory(item), item);
    else editNode(item);
  }));
  list.querySelectorAll('.node-toggle').forEach((button) => button.addEventListener('click', () => {
    const id = button.closest('.flow-item').dataset.flow;
    if ($('#search').value.trim()) return notify('搜索时展开匹配节点的路径，清空搜索后可折叠');
    if (collapsedNodes.has(id)) collapsedNodes.delete(id); else collapsedNodes.add(id);
    saveCollapsedNodes();
    renderSidebar();
    [...list.querySelectorAll('.node-toggle')].find((entry) => entry.closest('.flow-item').dataset.flow === id)?.focus();
  }));
  initFlowGroupDrag(list);
  cleanupCategoryDrag = initSortableList(list, {
    selector: '.flow-group', handle: '.category-heading', key: 'category', axis: 'y', restore: renderSidebar,
    commit: (names) => {
      if (names.some((name, index) => name !== categoryGroups()[index])) {
        data.categoryOrder = names;
        changed(false);
      }
      renderSidebar();
    },
  });
}

function sidebarNameChanged(button, previous, name) {
  changed(false);
  if (workspaceView === 'prompts') updateBreadcrumb();
  // 只更新当前行，避免失焦保存时销毁下一次双击的目标。
  button.title = name + button.title.slice(previous.length);
  const actions = button.parentElement.querySelectorAll('.icon-button, .node-toggle');
  for (const action of actions) {
    for (const attr of ['title', 'aria-label']) {
      const text = action.getAttribute(attr);
      if (text?.endsWith(previous)) action.setAttribute(attr, text.slice(0, -previous.length) + name);
    }
  }
  afterPointerClick(() => {
    button.querySelector('strong').textContent = name;
    if ($('#search').value.trim() && !$('.inline-name')) renderSidebar();
  });
}

function renameGroup(group) {
  const previous = group.dataset.category;
  if (!previous) return;
  editName(group.querySelector('.category-header'), group.querySelector('.category-heading'), '流程名称', previous, name => {
    const next = renameCategory(data, previous, name);
    group.dataset.category = next;
    if (collapsedCategories.delete(previous)) collapsedCategories.add(next);
    saveCollapsedCategories();
    sidebarNameChanged(group.querySelector('.category-heading'), previous, next);
  });
}

function deleteGroup(name) {
  const count = data.nodes.filter(entry => flowCategory(entry) === name).length;
  openModal(`<h2>删除流程“${escape(name)}”？</h2><p>其中 ${count} 个节点将移到“未分组”，其中的提示词会保留。</p>`, () => {
    removeCategory(data, name);
    collapsedCategories.delete(name);
    if (count) collapsedCategories.delete('');
    saveCollapsedCategories();
    changed();
  }, '仅删除流程');
}

function initFlowGroupDrag(list) {
  const controller = new AbortController(), options = { signal: controller.signal };
  const index = indexNodes(data.nodes);
  let drag, frame;
  const clear = () => list.querySelectorAll('.drop-target, .drop-before, .drop-after, .drop-inside').forEach((item) => item.classList.remove('drop-target', 'drop-before', 'drop-after', 'drop-inside'));
  const target = () => {
    clear();
    const hit = document.elementFromPoint(drag.x, drag.y);
    const group = hit?.closest('.flow-group');
    drag.target = group && list.contains(group) ? group : null;
    drag.destination = null;
    if (!drag.target) return;
    drag.destination = { category: group.dataset.category };
    const card = hit.closest('.flow-item');
    if (card && drag.branch.has(card.dataset.flow)) { drag.target = null; drag.destination = null; return; }
    if (card) {
      const item = index.byId.get(card.dataset.flow);
      const box = card.getBoundingClientRect();
      const fraction = (drag.y - box.top) / box.height;
      if (fraction >= .25 && fraction <= .75) {
        card.classList.add('drop-inside');
        drag.destination.parentId = item.id;
      } else {
        const before = fraction < .25;
        const siblings = (index.children.get(item.parentId || null) || []).filter((entry) => flowCategory(entry) === group.dataset.category && !drag.branch.has(entry.id));
        card.classList.add(before ? 'drop-before' : 'drop-after');
        drag.destination.parentId = item.parentId;
        drag.destination.beforeId = before ? item.id : siblings[siblings.indexOf(item) + 1]?.id;
      }
    } else group.classList.add('drop-target');
  };
  const tick = () => {
    if (!drag?.active) return;
    const box = list.getBoundingClientRect();
    if (drag.y < box.top + 28) list.scrollTop -= 6;
    else if (drag.y > box.bottom - 28) list.scrollTop += 6;
    target(); frame = requestAnimationFrame(tick);
  };
  const finish = (commit) => {
    if (!drag) return;
    const done = drag; drag = null; cancelAnimationFrame(frame); clear();
    done.card.classList.remove('dragging');
    if (list.hasPointerCapture(done.id)) list.releasePointerCapture(done.id);
    if (!done.active) return;
    const suppress = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
    document.addEventListener('click', suppress, { capture: true, once: true });
    setTimeout(() => document.removeEventListener('click', suppress, true), 0);
    if (commit && done.destination) {
      // Keep empty categories available after moving a whole branch to another category.
      const names = categories();
      try {
        if (moveNode(data, done.card.dataset.flow, done.destination)) {
          data.categories = names;
          revealNode(done.card.dataset.flow);
          if (done.destination.parentId) collapsedNodes.delete(done.destination.parentId);
          saveCollapsedNodes();
          changed(false);
        }
      } catch (failure) { notify(failure.message); }
    }
    render();
  };
  list.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.node-actions, .node-toggle, .inline-name')) return;
    const card = event.target.closest('.flow-item');
    if (!card || event.button !== 0 || !event.isPrimary) return;
    drag = { card, branch: subtreeIds(data.nodes, card.dataset.flow, index), id: event.pointerId, startY: event.clientY, x: event.clientX, y: event.clientY, active: false };
  }, options);
  list.addEventListener('pointermove', (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    drag.x = event.clientX; drag.y = event.clientY;
    if (!drag.active) {
      if (Math.abs(drag.y - drag.startY) < 5) return;
      drag.active = true; list.setPointerCapture(drag.id); drag.card.classList.add('dragging');
      frame = requestAnimationFrame(tick);
    }
    event.preventDefault(); target();
  }, options);
  list.addEventListener('pointerup', () => finish(true), options);
  list.addEventListener('pointercancel', () => finish(false), options);
  list.addEventListener('lostpointercapture', () => finish(false), options);
  list.addEventListener('pointerleave', () => { if (drag && !drag.active) drag = null; }, options);
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') finish(false); }, options);
  cleanupFlowDrag = () => { cancelAnimationFrame(frame); controller.abort(); drag = null; };
}

function updateBreadcrumb() {
  const n = node();
  $('#breadcrumb').textContent = n ? [flowCategory(n) || '未分组', ...nodeAncestors(data.nodes, n.id).map((entry) => entry.name), n.name].join(' / ') : '提示词工作台';
  $('#breadcrumb').title = $('#breadcrumb').textContent;
}

function render({ keepSidebar = false } = {}) {
  variableResizeObserver?.disconnect();
  cleanupPromptDrag?.();
  promptTabsObserver?.disconnect();
  ensureSelection();
  if (!keepSidebar) renderSidebar();
  if (workspaceView === 'guide') { renderGuide(); return; }
  if (!data) {
    $('#breadcrumb').textContent = workspaceView === 'library' ? '常用内容库' : '我的流程';
    $('#main-content').innerHTML = storeDraft.loading ? '<div class="empty">正在读取工作空间…</div>' : '<div class="empty"><h2>暂时无法打开工作空间</h2><p>请检查本地服务和数据文件后重试。</p><button class="button" data-action="load">重新加载工作空间</button></div>';
    return;
  }
  if (workspaceView === 'library') { renderLibrary(); return; }
  const n = node();
  updateBreadcrumb();
  if (!n) {
    $('#main-content').innerHTML = '<div class="empty"><h2>从一个节点开始</h2><p>在流程中创建节点，添加并管理提示词。</p><button class="button primary" data-action="new-node">添加节点</button></div>';
    return;
  }
  $('#main-content').innerHTML = `<section class="prompt-workspace prompt-pane"><div class="editor-layout"><section class="editor-card"><div class="prompt-navigation"><div class="prompt-count">提示词 · ${n.prompts.length} 个</div><div class="prompt-tab-row">${iconButton('tabs-left', '向左滚动提示词标签', 'left')}<div class="prompt-tab-strip" role="tablist" aria-label="当前节点的提示词">${n.prompts.map((entry) => `<div class="prompt-tab-item ${entry.id === promptId ? 'active' : ''}" data-prompt-id="${escape(entry.id)}"><button role="tab" class="prompt-tab ${entry.id === promptId ? 'active' : ''}" data-prompt="${escape(entry.id)}" aria-selected="${entry.id === promptId}" tabindex="${entry.id === promptId ? '0' : '-1'}" title="${escape(promptTabTitle(entry.name))}">${escape(entry.name)}</button><span class="prompt-tab-actions">${iconButton('tab-rename-prompt', `重命名提示词：${escape(entry.name)}`, 'edit')}${iconButton('tab-delete-prompt', `删除提示词：${escape(entry.name)}`, 'trash')}</span></div>`).join('')}</div>${iconButton('tabs-right', '向右滚动提示词标签', 'right')}${iconButton('new-prompt', '添加提示词', 'plus')}</div></div></section><div id="editor-divider" class="pane-divider" role="separator" tabindex="0" aria-label="调整正文与变量区域宽度" aria-orientation="vertical" aria-valuemin="35" aria-valuemax="85" title="拖拽调整宽度，双击恢复默认"></div><aside class="inspector"><div class="variables-heading"><h3>${icon('variable')}变量</h3><div class="variable-actions"><button class="quiet" data-action="clear-variables">清空变量</button>${view === 'preview' ? '<button class="quiet" data-action="restore-variables" title="重新使用编辑时填写的变量值">恢复默认值</button>' : ''}</div></div><div id="variables"></div></aside></div></section>`;
  renderPromptBody();
  initPromptTabs();
  initEditorResize();
}

// 单击切换只更新内容，保留标签元素以接收第二次点击和原生双击事件。
function renderPromptBody() {
  const p = prompt();
  const navigation = $('.prompt-navigation');
  while (navigation.nextElementSibling) navigation.nextElementSibling.remove();
  navigation.insertAdjacentHTML('afterend', `${p ? `<div class="editor-toolbar"><div class="segmented"><button data-action="view-edit" class="${view === 'edit' ? 'active' : ''}">编辑</button><button data-action="preview" class="${view === 'preview' ? 'active' : ''}">预览</button><button data-action="view-json" class="${view === 'json' ? 'active' : ''}">JSON</button></div><button class="button" data-action="copy">${icon('copy')}${view === 'json' ? '复制 JSON' : view === 'preview' ? '复制完整提示词' : '复制提示词'}</button></div>${view === 'edit' ? `<textarea autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" id="prompt-content" aria-label="提示词正文" maxlength="100000" placeholder="写下这个节点的提示词。用 {{变量名}} 标记可替换的内容。">${escape(p.content)}</textarea>` : `<pre class="code-preview ${view === 'preview' ? 'text-preview' : 'json-preview'}" id="resolved-preview">${escape(view === 'preview' ? resolvedPrompt() : JSON.stringify(p, null, 2))}</pre>`}<div class="editor-bottom"><span><span id="char-count">${p.content.length}</span> 字符</span></div>` : '<div class="empty"><h2>暂无提示词</h2><p>点击标签栏右侧的 + 添加提示词。</p></div>'}`);
  renderVariables();
}

function renderGuide() {
  $('#breadcrumb').textContent = '使用指南';
  if (!guideDraft.loaded) {
    $('#main-content').innerHTML = guideDraft.loading
      ? '<div class="empty">正在读取使用指南…</div>'
      : '<div class="empty"><h2>暂时无法打开使用指南</h2><p>请检查指南数据及本地服务后重试。</p><button class="button" data-action="load-guide">重新加载指南</button></div>';
    return;
  }
  $('#main-content').innerHTML = `<section class="prompt-workspace guide-workspace"><section class="editor-card"><div class="guide-heading"><strong>${icon('document')}使用指南</strong><span>工作台指南 · 独立文档</span></div><div class="editor-toolbar"><div class="segmented"><button data-action="guide-edit" class="${guideView === 'edit' ? 'active' : ''}">编辑</button><button data-action="guide-preview" class="${guideView === 'preview' ? 'active' : ''}">预览</button></div><div class="guide-actions"><button class="button" data-action="download-guide">下载指南</button><button class="button" data-action="copy-guide">${icon('copy')}复制正文</button></div></div>${guideView === 'edit' ? `<textarea autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" id="guide-content" aria-label="使用指南正文" placeholder="使用 Markdown 维护 AI 场景使用指南。">${escape(guideDraft.content)}</textarea>` : `<article class="markdown-preview" aria-label="使用指南预览">${renderMarkdown(guideDraft.content) || '<p class="field-hint">指南暂无内容，点击“编辑”开始维护。</p>'}</article>`}<div class="editor-bottom"><span><span id="guide-char-count">${guideDraft.content.length}</span> 字符</span><span>自动保存到本地工作台</span></div></section></section>`;
}

function variableNames() {
  return [...new Set([...(prompt()?.content || '').matchAll(/\{\{\s*([^{}\n]+?)\s*\}\}/g)].map((match) => match[1]))];
}

// JSON 视图沿用编辑值。预览只保存改过的变量，显式空串也要覆盖编辑值。
function variableField() {
  return view === 'preview' ? 'previewVariableValues' : 'variableValues';
}

function variableValue(name, owner = prompt()) {
  const overrides = owner?.[variableField()];
  if (overrides && Object.hasOwn(overrides, name)) return overrides[name];
  const defaults = owner?.variableValues;
  return defaults && Object.hasOwn(defaults, name) ? defaults[name] : '';
}

function hasVariableValues(owner) {
  return Object.values(owner?.[variableField()] || {}).some(Boolean) ||
    (view === 'preview' && Object.keys(owner?.variableValues || {}).some(name => variableValue(name, owner)));
}

function syncVariableActions(owner, name) {
  $('[data-action="clear-variables"]').disabled = !hasVariableValues(owner);
  // 主动清空也属于预览设置，即使所有值都为空，仍可恢复默认值。
  const restore = $('[data-action="restore-variables"]');
  if (!restore) return;
  const overrides = owner?.previewVariableValues || {};
  restore.disabled = !Object.keys(overrides).length;
  for (const button of $('#variables').querySelectorAll('[data-restore-variable]')) {
    const key = button.dataset.restoreVariable;
    if (name === undefined || name === key) button.disabled = !Object.hasOwn(overrides, key);
  }
}

// 单项填写和批量操作都原地刷新，保留输入焦点、滚动位置和文本框高度。
function variablesChanged(owner, name) {
  if (prompt() === owner && workspaceView === 'prompts') {
    for (const field of $('#variables').querySelectorAll('textarea')) {
      if (name !== undefined && field.dataset.variable !== name) continue;
      const value = variableValue(field.dataset.variable, owner);
      if (field.value !== value) field.value = value;
    }
    syncVariableActions(owner, name);
    if (view !== 'edit' && $('#resolved-preview')) $('#resolved-preview').textContent = view === 'preview' ? resolvedPrompt() : JSON.stringify(owner, null, 2);
  }
  changed(false);
}

// 只删除指定的预览值，之后自动沿用编辑值。省略名称时恢复整个提示词。
function restoreVariables(name) {
  const current = prompt();
  if (view !== 'preview' || !current?.previewVariableValues) return;
  if (name !== undefined) delete current.previewVariableValues[name];
  if (name === undefined || !Object.keys(current.previewVariableValues).length) delete current.previewVariableValues;
  variablesChanged(current, name);
}

function fillVariable(owner, name, value) {
  const key = variableField();
  owner[key] = { ...owner[key], [name]: value };
  variablesChanged(owner, name);
}

function renderVariables() {
  variableResizeObserver?.disconnect();
  const names = variableNames();
  const showSingleRestore = view === 'preview' && names.length > 1;
  $('#variables').innerHTML = names.length ? names.map((name, index) => `<div class="variable"><div class="variable-heading"><label for="variable-${index}">{{${escape(name)}}}</label><div class="variable-actions"><button type="button" class="quiet" data-pick-variable="${escape(name)}" aria-label="为变量 ${escape(name)} 选择常用内容">选择常用内容</button>${showSingleRestore ? `<button type="button" class="quiet" data-restore-variable="${escape(name)}" aria-label="恢复变量 ${escape(name)} 的默认值">恢复默认值</button>` : ''}</div></div><textarea autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" id="variable-${index}" rows="4" maxlength="100000" data-variable="${escape(name)}" aria-label="变量 ${escape(name)}" placeholder="输入${escape(name)}">${escape(variableValue(name))}</textarea></div>`).join('') : '<p>正文中的 <code>{{变量名}}</code> 会自动显示在这里。</p>';
  const owner = prompt();
  syncVariableActions(owner);
  const heights = new WeakMap();
  // Ignore initial layout and width changes; only persist a changed field height.
  variableResizeObserver = new ResizeObserver((entries) => {
    let resized = false;
    for (const { target } of entries) {
      const height = Math.round(target.getBoundingClientRect().height);
      if (height === heights.get(target)) continue;
      heights.set(target, height);
      owner.variableHeights = { ...owner.variableHeights, [target.dataset.variable]: height };
      resized = true;
    }
    if (resized) changed(false);
  });
  $('#variables').querySelectorAll('textarea').forEach((field) => {
    const stored = owner.variableHeights || {};
    if (Object.hasOwn(stored, field.dataset.variable)) field.style.height = `${stored[field.dataset.variable]}px`;
    heights.set(field, Math.round(field.getBoundingClientRect().height));
    variableResizeObserver.observe(field);
  });
}

// 预览保留未填标记，复制时只处理模板里的占位符，避免误删变量值中的同形文本。
function resolvedPrompt({ forCopy = false } = {}) {
  return (prompt()?.content || '').replace(/\{\{\s*([^{}\n]+?)\s*\}\}/g, (match, name) => {
    const value = variableValue(name);
    if (forCopy) return value.trim() ? value : '';
    return value || match;
  });
}

function openModal(html, submit, label = '保存', danger = false) {
  $('#dialog').classList.remove('content-preview-dialog');
  $('#dialog-content').innerHTML = html;
  $('#dialog-error').textContent = '';
  $('#dialog-submit').textContent = label;
  $('#dialog-submit').className = `button ${danger ? 'danger' : 'primary'}`;
  $('#dialog-submit').disabled = false;
  $('#dialog-submit').hidden = false;
  $('#dialog-form [data-action="cancel"]').textContent = '取消';
  modalSubmit = submit;
  $('#dialog').showModal();
}

function renderLibrary() {
  $('#breadcrumb').textContent = '常用内容库';
  $('#main-content').innerHTML = `<section class="prompt-workspace library-workspace"><section class="editor-card"><div class="guide-heading"><strong>${icon('copy')}常用内容库</strong><button class="button primary" data-action="new-common-content">${icon('plus')}新增内容</button></div><div class="library-toolbar"><p class="field-hint">保存文件名或多行文本，在任意提示词的变量中选择填入。</p><input autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" id="common-search" class="library-search" type="search" aria-label="搜索常用内容" placeholder="搜索名称或正文" value="${escape(commonSearch)}"></div><div id="common-list" class="common-list"></div></section></section>`;
  renderCommonList();
}

function matchingContents(query) {
  return commonContents().filter(({ name, content }) =>
    [name, ...contentItems(content)].some(text => text.toLocaleLowerCase().includes(query)));
}

function renderCommonList() {
  const query = commonSearch.trim().toLocaleLowerCase();
  const entries = matchingContents(query);
  $('#common-list').innerHTML = entries.length ? entries.map((entry) => `<article class="common-item"><button type="button" class="common-card-preview" data-preview-content="${escape(entry.id)}" aria-label="预览常用内容：${escape(entry.name)}"><span class="common-card-title" title="${escape(entry.name)}">${escape(entry.name)}</span><span class="common-preview common-excerpt">${escape(contentItems(entry.content).join('\n'))}</span></button><div class="common-actions"><button type="button" class="icon-button" data-edit-content="${escape(entry.id)}" aria-label="编辑常用内容：${escape(entry.name)}" title="编辑常用内容：${escape(entry.name)}">${icon('edit')}</button><button type="button" class="icon-button" data-delete-content="${escape(entry.id)}" aria-label="删除常用内容：${escape(entry.name)}" title="删除常用内容：${escape(entry.name)}">${icon('trash')}</button></div></article>`).join('') : `<div class="empty"><h2>${query ? '没有匹配的常用内容' : '还没有常用内容'}</h2><p>${query ? '请调整搜索条件。' : '点击“新增内容”保存第一条，所有提示词都可使用。'}</p></div>`;
}

function previewCommonContent(entry) {
  const items = contentItems(entry.content);
  const body = items.length === 1 ? escape(items[0]) : `<ol>${items.map(text => `<li>${escape(text)}</li>`).join('')}</ol>`;
  openModal(`<h2>${escape(entry.name)}</h2><div class="common-preview common-full-preview" tabindex="0" aria-label="常用内容全文">${body}</div>`, () => {});
  $('#dialog').classList.add('content-preview-dialog');
  $('#dialog-submit').hidden = true;
  $('#dialog-form [data-action="cancel"]').textContent = '关闭';
}

function editCommonContent(entry) {
  openModal(`<h2>${entry ? '编辑' : '新增'}常用内容</h2>
    <label>名称<input autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" name="name" required maxlength="120" value="${escape(entry?.name || '')}" autofocus></label>
    <div class="content-list-heading"><strong>内容列表</strong><button type="button" class="quiet" id="add-content-item">${icon('plus')}添加一项</button></div>
    <ol id="content-items" aria-label="内容列表"></ol>
    <p class="field-hint">修改内容库不会覆盖已经填入变量的文本。</p>`, (form) => {
    const name = form.get('name').trim();
    const items = form.getAll('content');
    const next = { id: entry?.id || id(), name, content: items.length === 1 ? items[0] : items };
    validateCommonContents([next]);
    if (entry) Object.assign(entry, next);
    else {
      if (commonContents().length >= MAX_COMMON_CONTENTS) throw new Error(`最多支持 ${MAX_COMMON_CONTENTS} 条常用内容`);
      data.commonContents = [...commonContents(), next];
      commonSearch = '';
    }
    changed();
  });

  const list = $('#content-items');
  const add = $('#add-content-item');
  function updateRows() {
    add.disabled = list.children.length >= MAX_CONTENT_ITEMS;
    [...list.children].forEach((row, index) => {
      row.querySelector('textarea').setAttribute('aria-label', `内容 ${index + 1}`);
      const remove = row.querySelector('button');
      remove.disabled = list.children.length === 1;
      remove.setAttribute('aria-label', `移除第 ${index + 1} 项`);
    });
  }
  function appendItem(text) {
    const row = document.createElement('li');
    row.innerHTML = `<textarea autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" name="content" required maxlength="100000" rows="2" placeholder="输入文件名或多行文本"></textarea>
      <button type="button" class="icon-button" title="移除此项">${icon('trash')}</button>`;
    const field = row.querySelector('textarea');
    field.value = text;
    row.querySelector('button').addEventListener('click', () => {
      const target = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      updateRows();
      target.querySelector('textarea').focus();
    });
    list.append(row);
    return field;
  }
  contentItems(entry?.content ?? '').forEach(appendItem);
  updateRows();
  add.addEventListener('click', () => {
    const field = appendItem('');
    updateRows();
    field.focus();
  });
}

function deleteCommonContent(entry) {
  openModal(`<h2>删除常用内容？</h2><p>“${escape(entry.name)}”将从内容库删除，已经填入变量的文本会保留。</p>`, () => {
    data.commonContents = commonContents().filter((item) => item.id !== entry.id);
    changed();
  }, '确认删除', true);
}

const pickerKey = 'prompt-flow-last-common-selection';

// 只缓存选择位置和列表指纹，避免复制正文或在列表修改后误选同一位置的新内容。
function itemFingerprint(items) {
  let hash = 2166136261;
  const text = JSON.stringify(items);
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  }
  return hash;
}

function lastCommonSelection() {
  try {
    const saved = JSON.parse(localStorage.getItem(pickerKey));
    const entry = commonContents().find(item => item.id === saved?.id);
    if (!entry) return;
    const items = contentItems(entry.content);
    if (saved.fingerprint !== itemFingerprint(items)) return;
    // 旧记录仅在恰好选了一项时恢复，避免替用户从多项中挑选。
    const index = saved.index ?? (Array.isArray(saved.indices) && saved.indices.length === 1 ? saved.indices[0] : undefined);
    if (!Number.isInteger(index) || index < 0 || index >= items.length) return;
    return { id: entry.id, index };
  } catch {
    // 存储不可用或缓存损坏时沿用首次打开的选择。
    return;
  }
}

function pickCommonContent(name) {
  const owner = prompt();
  if (!owner || !variableNames().includes(name)) return;
  openModal(`<h2>选择常用内容</h2><p>填入变量 {{${escape(name)}}}，替换当前填写值。</p>${commonContents().length ? `<label>搜索<input autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" id="common-picker-search" type="search" placeholder="搜索名称或正文" autofocus></label><div id="common-picker" class="common-picker-options" role="radiogroup" aria-label="选择常用内容"></div><div id="picker-items"></div>` : '<p>内容库为空。请先在左侧“常用内容库”中新增内容，再回到变量中选择。</p>'}`, (form) => {
    const entry = commonContents().find((item) => item.id === form.get('entry'));
    if (!entry) throw new Error('请选择一条常用内容');
    const items = contentItems(entry.content);
    const index = items.length === 1 ? 0 : Number.parseInt(form.get('part'), 10);
    if (!Object.hasOwn(items, index)) throw new Error('请选择一项内容');
    fillVariable(owner, name, items[index]);
    try {
      localStorage.setItem(pickerKey, JSON.stringify({ id: entry.id, index, fingerprint: itemFingerprint(items) }));
    } catch {
      notify('已填入变量，浏览器无法记住本次选择');
    }
  }, '填入变量');
  if (!commonContents().length) { $('#dialog-submit').disabled = true; return; }
  const saved = lastCommonSelection();
  const options = $('#common-picker');
  const selectedId = () => options.querySelector('input:checked')?.value;
  const parts = $('#picker-items');
  const preview = () => {
    const entry = commonContents().find((item) => item.id === selectedId());
    $('#dialog-submit').disabled = !entry;
    const items = entry ? contentItems(entry.content) : [];
    if (items.length < 2) {
      parts.innerHTML = `<pre class="common-preview picker-preview" aria-label="常用内容预览">${escape(items[0] || '没有匹配的内容，请调整搜索条件。')}</pre>`;
      return;
    }
    const selected = saved?.id === entry.id ? saved.index : undefined;
    parts.innerHTML = `<div class="content-list-heading"><strong id="picker-items-title">选择一项填入</strong></div>
      <div class="common-picker-options" role="radiogroup" aria-labelledby="picker-items-title">${items.map((text, index) => `<label class="common-choice"><input type="radio" name="part" value="${index}" ${index === selected ? 'checked' : ''}><span class="common-choice-name">${escape(text)}</span></label>`).join('')}</div>`;
    $('#dialog-submit').disabled = selected === undefined;
    parts.querySelector('.common-picker-options').addEventListener('change', () => {
      $('#dialog-submit').disabled = false;
    });
  };
  const filter = () => {
    const query = $('#common-picker-search').value.trim().toLocaleLowerCase();
    const previous = selectedId();
    const preferred = previous ?? saved?.id;
    const entries = matchingContents(query);
    const selection = entries.some((entry) => entry.id === preferred) ? preferred : entries[0]?.id;
    // Native radio semantics preserve keyboard navigation and form submission;
    // the rows use the workspace's own hover, selection and focus tokens.
    options.innerHTML = entries.map((entry) => `<label class="common-choice"><input type="radio" name="entry" value="${escape(entry.id)}" aria-label="${escape(entry.name)}" ${entry.id === selection ? 'checked' : ''}><span class="common-choice-name">${escape(entry.name)}</span></label>`).join('');
    if (!parts.children.length || previous !== selection) preview();
  };
  // 输入框和候选项回车不代表确认填入，保留按钮的键盘操作。
  $('#common-picker-search').addEventListener('keydown', preventImplicitFill);
  options.addEventListener('keydown', preventImplicitFill);
  parts.addEventListener('keydown', preventImplicitFill);
  function preventImplicitFill(event) {
    if (event.target.matches('input') && event.key === 'Enter' && !event.isComposing) event.preventDefault();
  }
  $('#common-picker-search').addEventListener('input', filter);
  options.addEventListener('change', preview);
  filter();
  if (saved) {
    options.querySelector('input:checked')?.closest('label').scrollIntoView({ block: 'nearest' });
    parts.querySelector('input:checked')?.closest('label').scrollIntoView({ block: 'nearest' });
  }
}

// 新建后直接写正文，临时进入编辑模式，保留用户的预览偏好。
function createPrompt() {
  const current = node();
  if (!current) return;
  if (current.prompts.length >= MAX_NODE_PROMPTS) return notify(`每个节点最多添加 ${MAX_NODE_PROMPTS} 个提示词`);
  const item = { id: id(), name: nextPromptName(current.prompts), content: '' };
  current.prompts.push(item);
  promptId = item.id;
  view = 'edit';
  changed();
  $('#prompt-content').focus();
}

// 草稿只在侧栏占位，提交有效名称后才写入工作空间。
function createSidebarEntry(label, anchor, commit) {
  const row = document.createElement('div');
  row.className = 'sidebar-draft';
  if (anchor) anchor.after(row);
  else $('#flow-list').append(row);
  row.scrollIntoView({ block: 'nearest' });
  const trigger = document.activeElement;
  let refresh;
  editName(row, trigger, label, '', name => {
    refresh = commit(name);
    changed(false);
  }, () => {
    // 保留点击目标，连续新建时等下一次输入结束再重绘。
    afterPointerClick(() => {
      if (!row.isConnected) return;
      row.remove();
      if (!refresh) return;
      function update() {
        const next = $('#flow-list .inline-name');
        if (!next) return refresh();
        // 已开始下一项操作时，只同步列表，不抢回新节点的选中状态。
        refresh = renderSidebar;
        next.addEventListener('blur', () => afterPointerClick(update), { once: true });
      }
      update();
    });
  });
}

function createGroup() {
  createSidebarEntry('流程名称', null, name => {
    const names = categories();
    if (names.includes(name)) throw new Error('该流程已存在');
    if (names.length >= 1000) throw new Error('最多支持 1000 个流程');
    data.categories = [...names, name];
    return renderSidebar;
  });
}

function createFlow(category = workspaceView === 'prompts' ? node()?.category ?? '' : '', parent) {
  const group = [...$('#flow-list').querySelectorAll('.flow-group')].find(entry => entry.dataset.category === category);
  const anchor = parent
    ? [...group.querySelectorAll('.flow-item')].find(entry => entry.dataset.flow === parent.id)
    : group?.querySelector('.category-header');
  createSidebarEntry(parent ? '子节点名称' : '节点名称', anchor, name => {
    if (data.nodes.length >= 10000) throw new Error('最多支持 10000 个节点');
    const item = { id: id(), name, description: '', color: parent?.color || 'blue', prompts: [] };
    if (category) item.category = category;
    if (parent) item.parentId = parent.id;
    data.nodes.push(item);
    revealNode(item.id);
    return () => {
      workspaceView = 'prompts';
      nodeId = item.id;
      $('#search').value = '';
      render();
      $('.flow-item.active')?.scrollIntoView({ block: 'nearest' });
    };
  });
}

function editNode(source) {
  const excluded = subtreeIds(data.nodes, source.id);
  const parentOptions = nodeRows(data.nodes).rows.filter(({ entry }) => !excluded.has(entry.id));
  const locationFields = `<label>描述<textarea autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" name="description" maxlength="2000">${escape(source.description || '')}</textarea></label><label>父节点<select name="parentId"><option value="">无（流程下的顶层节点）</option>${parentOptions.map(({ entry, depth }) => `<option value="${escape(entry.id)}" ${source.parentId === entry.id ? 'selected' : ''}>${escape(flowCategory(entry) || '未分组')} / ${'　'.repeat(Math.min(depth, 8))}${escape(entry.name)}</option>`).join('')}</select></label><label>流程<input autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" name="category" list="category-options" maxlength="120" value="${escape(flowCategory(source))}" placeholder="选择已有流程或输入新流程"></label><datalist id="category-options">${categories().map((name) => `<option value="${escape(name)}"></option>`).join('')}</datalist><p class="field-hint">子节点沿用父节点所在的流程；顶层节点可填写新流程或留空。</p><label>位置<select name="beforeId"></select></label>`;
  openModal(`<h2>编辑节点</h2><label>名称<input autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" name="name" required maxlength="120" value="${escape(source.name || '')}" autofocus></label>${locationFields}`, (form) => {
    const name = form.get('name').trim();
    if (!name) throw new Error('请输入名称');
    const parentId = form.get('parentId') || undefined;
    const parent = data.nodes.find((entry) => entry.id === parentId);
    const category = parent ? flowCategory(parent) : form.get('category').trim();
    const nextCategories = [...new Set([...categories(), ...(category ? [category] : [])])];
    if (nextCategories.length > 1000) throw new Error('流程数量超过上限');
    moveNode(data, source.id, { parentId, category, beforeId: form.get('beforeId') || undefined });
    source.name = name;
    source.description = form.get('description').trim();
    data.categories = nextCategories;
    revealNode(source.id);
    changed();
  });
  const parentField = $('#dialog-content select[name="parentId"]');
  const categoryField = $('#dialog-content input[name="category"]');
  const positionField = $('#dialog-content select[name="beforeId"]');
  const updateLocation = (initial = false) => {
    const parentId = parentField.value || undefined;
    const parent = data.nodes.find((entry) => entry.id === parentId);
    categoryField.readOnly = Boolean(parent);
    if (parent) categoryField.value = flowCategory(parent);
    const category = parent ? flowCategory(parent) : categoryField.value.trim();
    const siblings = data.nodes.filter((entry) => !excluded.has(entry.id) && (entry.parentId || undefined) === parentId && flowCategory(entry) === category);
    positionField.innerHTML = `<option value="">同级末尾</option>${siblings.map((entry) => `<option value="${escape(entry.id)}">在「${escape(entry.name)}」之前</option>`).join('')}`;
    if (initial) {
      const currentSiblings = data.nodes.filter((entry) => (entry.parentId || undefined) === parentId && flowCategory(entry) === category);
      positionField.value = currentSiblings[currentSiblings.indexOf(source) + 1]?.id || '';
    }
  };
  parentField.addEventListener('change', () => updateLocation());
  categoryField.addEventListener('input', () => updateLocation());
  updateLocation(true);
}

function removeEntity(kind, target) {
  const item = target || (kind === 'node' ? node() : prompt());
  const branch = kind === 'node' ? subtreeIds(data.nodes, item.id) : null;
  const label = kind === 'node' ? '节点及其中的提示词' : '提示词';
  const descendants = branch ? branch.size - 1 : 0;
  openModal(`<h2>删除${label}？</h2><p>“${escape(item.name)}”${descendants ? `及其全部 ${descendants} 个子节点、其中的提示词` : ''}将被删除。需要时可先导出 JSON 备份。</p>`, () => {
    if (kind === 'node') {
      const removed = removeNode(data, item.id);
      for (const id of removed) collapsedNodes.delete(id);
      saveCollapsedNodes();
      if (removed.has(nodeId)) nodeId = item.parentId;
    } else node().prompts = node().prompts.filter((entry) => entry.id !== item.id);
    changed();
  }, '确认删除', true);
}

function exportData() {
  if (!data) return notify('请先加载工作空间');
  download(JSON.stringify(data, null, 2), `prompt-flow-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
  notify(storeDraft.dirty ? '已导出当前草稿' : '已导出全部流程、节点与常用内容');
}

function download(content, filename, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    notify('已复制到剪贴板');
  } catch {
    notify('复制失败，请选中正文后手动复制');
  }
}

const actions = {
  'open-guide': () => { workspaceView = 'guide'; render(); },
  'open-library': () => { workspaceView = 'library'; render(); },
  'new-common-content': () => editCommonContent(),
  'load-guide': () => loadResource(guideDraft),
  'guide-edit': () => { guideView = 'edit'; render(); },
  'guide-preview': () => { guideView = 'preview'; render(); },
  'copy-guide': () => copy(guideDraft.content),
  'download-guide': () => download(guideDraft.content, '使用指南.md', 'text/markdown;charset=utf-8'),
  'restore-variables': () => restoreVariables(),
  'clear-variables': () => {
    const current = prompt();
    if (!current) return;
    const key = variableField();
    const preview = view === 'preview';
    const scope = preview ? '编辑值会保留。' : '预览中单独填写的值会保留，沿用编辑值的变量会同步清空。';
    openModal(`<h2>清空${preview ? '预览' : '编辑'}变量值？</h2><p>确认清空“${escape(current.name)}”的${preview ? '预览' : '编辑'}变量值？${scope}文本框高度将保留。</p>`, () => {
      // 清空预览时用空串遮住已有默认值，避免切换视图后重新带入。
      current[key] = preview
        ? Object.fromEntries([...Object.keys(current.variableValues || {}), ...Object.keys(current[key] || {})].map(name => [name, '']))
        : {};
      variablesChanged(current);
    }, '确认清空', true);
  },
  'new-category': createGroup,
  'tabs-left': () => scrollPromptTabs(-1),
  'tabs-right': () => scrollPromptTabs(1),
  'new-node': () => createFlow(),
  'edit-node': () => editNode(node()),
  'new-prompt': createPrompt,
  'delete-node': () => removeEntity('node'),
  'delete-prompt': () => removeEntity('prompt'),
  'view-edit': () => selectPromptView('edit'),
  'view-json': () => { view = 'json'; render(); },
  cancel: () => $('#dialog').close(),
  copy: () => copy(view === 'json' ? JSON.stringify(prompt(), null, 2) : view === 'preview' ? resolvedPrompt({ forCopy: true }) : prompt().content),
  preview: () => selectPromptView('preview'),
  export: exportData,
  import: () => $('#import-file').click(),
  retry: () => Promise.all([save(), ...[storeDraft, guideDraft].filter((entry) => entry.failure && !entry.loaded).map(loadResource)]),
  load,
  reload: () => {
    const conflicted = [storeDraft, guideDraft].filter((entry) => entry.conflict);
    openModal('<h2>重新加载冲突的内容？</h2><p>冲突内容的未保存修改将被替换。请先导出节点 JSON 或下载指南，再继续。</p>', () => Promise.all(conflicted.map(loadResource)), '重新加载');
  },
};

document.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (button.dataset.previewContent) {
    const entry = commonContents().find((item) => item.id === button.dataset.previewContent);
    if (entry) previewCommonContent(entry);
  }
  if (button.hasAttribute('data-restore-variable')) restoreVariables(button.dataset.restoreVariable);
  if (button.hasAttribute('data-pick-variable')) pickCommonContent(button.dataset.pickVariable);
  if (button.dataset.editContent) editCommonContent(commonContents().find((entry) => entry.id === button.dataset.editContent));
  if (button.dataset.deleteContent) {
    const entry = commonContents().find((item) => item.id === button.dataset.deleteContent);
    if (entry) deleteCommonContent(entry);
  }
  if (button.dataset.action) {
    const action = button.dataset.action;
    if (!data && !['load', 'cancel', 'open-guide', 'open-library', 'load-guide', 'guide-edit', 'guide-preview', 'copy-guide', 'download-guide', 'retry', 'reload'].includes(action)) return notify('工作空间尚未加载，请先重试');
    actions[action]?.();
  }
  if (button.dataset.flow) {
    if (workspaceView === 'prompts' && nodeId === button.dataset.flow && !$('#search').value.trim()) return;
    workspaceView = 'prompts';
    view = preferredView;
    nodeId = button.dataset.flow;
    const term = $('#search').value.trim().toLocaleLowerCase();
    if (term) promptId = node().prompts.find((p) => `${p.name} ${p.content}`.toLocaleLowerCase().includes(term))?.id;
    // 保留首次点击的名称元素，浏览器才能把第二次点击识别为双击。
    $('#guide-entry').setAttribute('aria-current', 'false');
    $('#library-entry').setAttribute('aria-current', 'false');
    const active = $('.flow-item.active');
    active?.classList.remove('active');
    active?.querySelector('.node-select').setAttribute('aria-current', 'false');
    button.closest('.flow-item').classList.add('active');
    button.setAttribute('aria-current', 'page');
    render({ keepSidebar: true });
  }
});

document.addEventListener('input', (event) => {
  if (event.target.id === 'common-search') { commonSearch = event.target.value; renderCommonList(); }
  if (event.target.id === 'search') { if (data) renderSidebar(); }
  if (event.target.id === 'guide-content') {
    guideDraft.content = event.target.value;
    $('#guide-char-count').textContent = guideDraft.content.length;
    changed(false, guideDraft);
  }
  if (event.target.id === 'prompt-content') {
    const before = variableNames().join('\0');
    prompt().content = event.target.value;
    $('#char-count').textContent = prompt().content.length;
    if (before !== variableNames().join('\0')) renderVariables();
    changed(false);
  }
  if (event.target.dataset.variable) {
    fillVariable(prompt(), event.target.dataset.variable, event.target.value);
  }
});

$('#dialog-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('#dialog-submit');
  button.disabled = true;
  try {
    await modalSubmit?.(new FormData(event.target));
    $('#dialog').close();
  } catch (failure) {
    $('#dialog-error').textContent = failure.message;
  } finally {
    button.disabled = false;
  }
});

$('#import-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error('JSON 文件不能超过 5 MB');
    const imported = migrateStore(JSON.parse(await file.text()));
    if (!imported.nodes.length && !imported.categories?.length && !imported.commonContents?.length) throw new Error('文件中没有可导入的流程、节点或常用内容');
    if (data.nodes.length + imported.nodes.length > 10000) throw new Error('导入后节点不能超过 10000 个');
    openModal(`<h2>导入工作空间内容？</h2><p>将追加 ${imported.nodes.length} 个节点、${imported.commonContents?.length || 0} 条常用内容。同名流程会合并；名称和正文都相同的常用内容会跳过，其余追加，原有内容保留。</p>`, () => {
      const nextCategories = [...new Set([...categories(), ...categoryNames(imported)])];
      if (nextCategories.length > 1000) throw new Error('流程数量超过上限');
      // Validate the full merge before mutating either nodes or the library.
      const nextContents = mergeCommonContents(commonContents(), imported.commonContents || [], id);
      const importedNodes = copyImportedNodes(imported.nodes, id);
      data.nodes.push(...importedNodes);
      data.categories = nextCategories;
      data.categoryOrder = [...new Set([...categoryGroups(), ...(imported.categoryOrder || [])])];
      if (data.commonContents !== undefined || imported.commonContents !== undefined) data.commonContents = nextContents;
      if (importedNodes.length) { nodeId = importedNodes[0].id; workspaceView = 'prompts'; revealNode(nodeId); }
      else if (imported.commonContents?.length) { workspaceView = 'library'; commonSearch = ''; }
      $('#search').value = '';
      changed(); notify('工作空间内容已导入，正在保存');
    }, '导入内容');
  } catch (failure) {
    openModal(`<h2>无法导入 JSON</h2><p>${escape(failure.message)}</p><p>请使用此工作台导出的 JSON 结构，再修正并重试。</p>`, () => {}, '知道了');
  } finally {
    event.target.value = '';
  }
});

document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    if ($('#dialog').open) return;
    event.preventDefault();
    $('#search').focus();
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    save();
  }
});
window.addEventListener('beforeunload', (event) => {
  if ([storeDraft, guideDraft].some((entry) => entry.dirty || entry.saving)) { event.preventDefault(); event.returnValue = ''; }
});
// 仅在自动更新时临时记录当前位置，不保存正文，也不改变手动刷新时的启动页。
const resume = history.state?.promptFlowReload;
if (resume) {
  history.replaceState(null, '');
  ({ workspaceView, nodeId, promptId, view, guideView, commonSearch } = resume);
  $('#search').value = resume.search;
}

// 保存失败、弹窗填写或拖拽时暂缓更新。下次版本检查会再次询问。
window.addEventListener('prompt-flow-reload', event => {
  const busy = [storeDraft, guideDraft].some(entry => entry.dirty || entry.saving || entry.loading || entry.conflict);
  if (busy || $('.inline-name') || $('#dialog').open || $('#import-file').files.length || $('.dragging')) {
    event.preventDefault();
    return;
  }
  history.replaceState({ promptFlowReload: {
    workspaceView, nodeId, promptId, view, guideView, commonSearch, search: $('#search').value,
  } }, '');
});

initSidebarResize();
$('#search-icon').innerHTML = icon('search');
$('#guide-icon').innerHTML = icon('document');
$('#library-icon').innerHTML = icon('copy');
load();
loadResource(guideDraft);

function scrollPromptTabs(direction) {
  const strip = document.querySelector('.prompt-tab-strip');
  if (strip) strip.scrollBy({ left: direction * Math.max(100, strip.clientWidth * 0.8), behavior: 'auto' });
}

function promptTabTitle(name) {
  return `${name} · 双击重命名 · 拖到其他节点可移动，按住 Option 可复制`;
}

// 鼠标按下时失焦，先保存数据，等点击结束后再更新布局，避免移走点击目标。
function afterPointerClick(update) {
  if (!document.querySelector('button:active')) return update();
  const controller = new AbortController();
  const finish = () => {
    controller.abort();
    setTimeout(update, 0);
  };
  for (const type of ['pointerup', 'pointercancel', 'blur']) {
    window.addEventListener(type, finish, { signal: controller.signal });
  }
}

function editName(row, tab, label, original, commit, onFinish) {
  const input = document.createElement('input');
  input.className = tab.matches('[role=tab]') ? 'inline-name prompt-name-input' : 'inline-name';
  input.setAttribute('aria-label', label);
  input.maxLength = 120;
  input.autocomplete = 'off';
  input.autocapitalize = 'off';
  input.setAttribute('autocorrect', 'off');
  input.spellcheck = false;
  input.placeholder = label;
  input.value = original;
  row.append(input);
  input.focus();
  input.select();

  // 回车与 Esc 都通过失焦结束，只提交一次。输入法确认候选词时继续编辑。
  let cancelled = false;
  input.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || !['Enter', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    cancelled = event.key === 'Escape';
    input.blur();
    tab.focus();
  });
  input.addEventListener('blur', () => {
    const name = input.value.trim();
    input.remove();
    try {
      if (cancelled || name === original) return;
      if (!name) return notify(`${label}不能为空，已保留原名称`);
      commit(name);
    } catch (error) {
      notify(error.message);
    } finally {
      onFinish?.();
    }
  }, { once: true });
}

function renamePrompt(row, item) {
  const tab = row.querySelector('[role="tab"]');
  editName(row, tab, '提示词名称', item.name, name => {
    item.name = name;
    afterPointerClick(() => {
      tab.textContent = name;
      if ($('#search').value.trim()) renderSidebar();
    });
    tab.title = promptTabTitle(name);
    for (const button of row.querySelectorAll('.prompt-tab-actions button')) {
      button.title = `${button.dataset.action === 'tab-delete-prompt' ? '删除' : '重命名'}提示词：${name}`;
      button.setAttribute('aria-label', button.title);
    }
    if (item === prompt() && view === 'json') $('#resolved-preview').textContent = JSON.stringify(item, null, 2);
    changed(false);
  });
}

function initPromptTabs() {
  const strip = document.querySelector('.prompt-tab-strip');
  if (!strip) return;
  initPromptTabDrag(strip);
  strip.addEventListener('click', event => {
    const button = event.target.closest('button');
    const row = button?.closest('.prompt-tab-item');
    if (!row) return;
    const item = node().prompts.find(entry => entry.id === row.dataset.promptId);
    if (button.dataset.action === 'tab-delete-prompt') return removeEntity('prompt', item);
    if (button.dataset.action === 'tab-rename-prompt') return renamePrompt(row, item);
    if (promptId === item.id) return;
    promptId = item.id;
    view = preferredView;
    for (const tab of strip.querySelectorAll('[role="tab"]')) {
      const active = tab === button;
      tab.classList.toggle('active', active);
      tab.closest('.prompt-tab-item').classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    renderPromptBody();
  });
  strip.addEventListener('dblclick', event => {
    const tab = event.target.closest('[role="tab"]');
    if (tab && tab.dataset.prompt === promptId) renamePrompt(tab.closest('.prompt-tab-item'), prompt());
  });
  const revealSelected = () => {
    const selected = strip.querySelector('.prompt-tab-item.active');
    if (!selected) return;
    const parent = strip.getBoundingClientRect(), child = selected.getBoundingClientRect();
    strip.scrollLeft += child.left - parent.left - (parent.width - child.width) / 2;
  };
  revealSelected();
  const update = () => {
    document.querySelector('[data-action="tabs-left"]').disabled = strip.scrollLeft <= 1;
    document.querySelector('[data-action="tabs-right"]').disabled = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1;
  };
  strip.addEventListener('scroll', update, { passive: true });
  promptTabsObserver = new ResizeObserver(() => { revealSelected(); update(); });
  promptTabsObserver.observe(strip);
  update();
  strip.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...strip.querySelectorAll('[role="tab"]')];
    const current = tabs.indexOf(event.target);
    if (current < 0) return;
    event.preventDefault();
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + (event.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length;
    tabs[index].click();
    document.querySelector('.prompt-tab-strip [aria-selected="true"]')?.focus();
  });
}

function initPromptTabDrag(strip) {
  const list = $('#flow-list');
  const hint = document.createElement('div');
  hint.className = 'prompt-drag-hint';
  hint.setAttribute('role', 'status');
  cleanupPromptDrag = initSortableList(strip, {
    external: {
      list,
      target(hit) {
        const row = hit?.closest('.flow-item');
        return row && list.contains(row) && row.dataset.flow !== nodeId ? row : null;
      },
      feedback(drag) {
        if (!drag || drag.inside) {
          hint.remove();
          return;
        }
        const target = drag.target;
        const message = target
          ? (drag.altKey ? '＋ 松开复制，保留原提示词' : '松开移动，按住 Option 复制')
          : (drag.altKey ? '拖到其他节点即可复制' : '拖到其他节点移动，按住 Option 复制');
        if (!hint.isConnected) document.body.append(hint);
        if (hint.textContent !== message) hint.textContent = message;
        hint.style.left = `${list.getBoundingClientRect().right + 12}px`;
        hint.style.top = `${Math.max(28, Math.min(innerHeight - 28, drag.y))}px`;
      },
      drop(sourceId, row, copying) {
        const target = data.nodes.find(entry => entry.id === row.dataset.flow);
        let item;
        try {
          item = transferPrompt(node(), target, sourceId, copying ? { copyId: id() } : {});
          if (!item) return render();
        } catch (error) {
          render();
          return notify(error.message);
        }
        nodeId = target.id;
        promptId = item.id;
        revealNode(nodeId);
        changed();
        notify(copying ? `已复制到“${target.name}”，原提示词已保留` : `提示词已移至“${target.name}”`);
      },
    },
    selector: '.prompt-tab-item', handle: '[role="tab"]', key: 'promptId', axis: 'x', restore: render,
    commit: (ids) => {
      const prompts = node().prompts;
      if (ids.some((id, index) => id !== prompts[index].id)) {
        const byId = new Map(prompts.map((item) => [item.id, item]));
        node().prompts = ids.map((id) => byId.get(id));
        changed();
      } else render();
    },
  });
}

function initSortableList(strip, { selector, handle, key, axis, commit, restore, external }) {
  const coordinate = axis === 'x' ? 'clientX' : 'clientY';
  const start = axis === 'x' ? 'left' : 'top';
  const end = axis === 'x' ? 'right' : 'bottom';
  const size = axis === 'x' ? 'width' : 'height';
  const scroll = axis === 'x' ? 'scrollLeft' : 'scrollTop';
  let drag = null, frame = 0;
  const controller = new AbortController();
  const options = { signal: controller.signal };
  // 跨列表拖动时，第一次移动就可能越过标签栏边界。
  const surface = external ? document : strip;
  function updateTarget(x, y) {
    const hit = document.elementFromPoint(x, y);
    const target = external.target(hit);
    if (target !== drag.target) {
      drag.target?.classList.remove('drop-inside');
      target?.classList.add('drop-inside');
      drag.target = target;
    }
    drag.inside = strip.contains(hit);
    external.feedback(drag);
  }
  const reorder = () => {
    const before = [...strip.querySelectorAll(selector)].find((tab) => {
      const bounds = tab.getBoundingClientRect();
      return tab !== drag.tab && drag.x < bounds[start] + bounds[size] / 2;
    });
    strip.insertBefore(drag.tab, before || null);
  };
  const tick = () => {
    if (!drag?.active) return;
    if (external && !drag.inside) {
      const list = external.list;
      const box = list.getBoundingClientRect();
      if (drag.x >= box.left && drag.x <= box.right && drag.y >= box.top && drag.y <= box.bottom) {
        const previous = list.scrollTop;
        if (drag.y < box.top + 28) list.scrollTop -= 6;
        else if (drag.y > box.bottom - 28) list.scrollTop += 6;
        if (list.scrollTop !== previous) updateTarget(drag.x, drag.y);
      }
      frame = requestAnimationFrame(tick);
      return;
    }
    const bounds = strip.getBoundingClientRect();
    const edge = Math.min(28, bounds[size] / 3);
    const speed = drag.x < bounds[start] + edge ? -6 : drag.x > bounds[end] - edge ? 6 : 0;
    if (speed) { strip[scroll] += speed; reorder(); }
    frame = requestAnimationFrame(tick);
  };
  const finish = (shouldCommit) => {
    if (!drag) return;
    const { active, pointerId, tab, target, inside, altKey } = drag;
    external?.feedback(null);
    target?.classList.remove('drop-inside');
    drag = null;
    cancelAnimationFrame(frame);
    tab.classList.remove('dragging');
    if (strip.hasPointerCapture(pointerId)) strip.releasePointerCapture(pointerId);
    if (!active) return;
    // A completed drag must not activate the tab under the release point.
    const suppressClick = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
    document.addEventListener('click', suppressClick, { capture: true, once: true });
    setTimeout(() => document.removeEventListener('click', suppressClick, true), 0);
    // 放到节点时忽略途中产生的临时排序，落在空白处或原节点则撤销。
    if (!shouldCommit) return restore();
    if (target) return external.drop(tab.dataset[key], target, altKey);
    if (external && !inside) return restore();
    commit([...strip.querySelectorAll(selector)].map(item => item.dataset[key]));
  };
  strip.addEventListener('pointerdown', (event) => {
    if (handle && !event.target.closest(handle)) return;
    const tab = event.target.closest(selector);
    if (!tab || event.button !== 0 || !event.isPrimary || (!external && strip.querySelectorAll(selector).length < 2)) return;
    drag = { tab, pointerId: event.pointerId, startX: event[coordinate], startY: event.clientY, x: event[coordinate], active: false };
  }, options);
  surface.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.x = event[coordinate];
    drag.y = event.clientY;
    drag.altKey = event.altKey;
    if (!drag.active) {
      if (Math.abs(drag.x - drag.startX) < 5 && (!external || Math.abs(drag.y - drag.startY) < 5)) return;
      drag.active = true;
      strip.setPointerCapture(event.pointerId);
      drag.tab.classList.add('dragging');
      frame = requestAnimationFrame(tick);
    }
    event.preventDefault();
    if (external) updateTarget(event.clientX, event.clientY);
    if (!external || drag.inside) reorder();
  }, options);
  surface.addEventListener('pointerup', (event) => {
    if (drag?.pointerId !== event.pointerId) return;
    // 提示跟随按键变化，实际操作以松开鼠标时的 Option 状态为准。
    drag.altKey = event.altKey;
    if (external && drag.active) updateTarget(event.clientX, event.clientY);
    finish(true);
  }, options);
  surface.addEventListener('pointercancel', (event) => {
    if (drag?.pointerId === event.pointerId) finish(false);
  }, options);
  strip.addEventListener('lostpointercapture', () => finish(false), options);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && drag) { event.preventDefault(); finish(false); }
  }, options);
  if (external) {
    const updateModifier = (event) => {
      if (!drag?.active || drag.altKey === event.altKey) return;
      drag.altKey = event.altKey;
      external.feedback(drag);
    };
    document.addEventListener('keydown', updateModifier, options);
    document.addEventListener('keyup', updateModifier, options);
    window.addEventListener('blur', () => finish(false), options);
  } else {
    strip.addEventListener('pointerleave', () => { if (drag && !drag.active) drag = null; }, options);
  }
  return () => {
    cancelAnimationFrame(frame);
    controller.abort();
    external?.feedback(null);
    drag?.target?.classList.remove('drop-inside');
    if (drag && strip.hasPointerCapture(drag.pointerId)) strip.releasePointerCapture(drag.pointerId);
    drag = null;
  };
}


function initSidebarResize() {
  const workspace = document.querySelector('.workspace');
  const divider = $('#sidebar-divider');
  let preferred = 240;
  try { const saved = Number(localStorage.getItem('prompt-flow-sidebar-width')); if (saved >= 180 && saved <= 480) preferred = saved; } catch {}
  const maximum = () => Math.max(180, Math.min(480, window.innerWidth - 360));
  const apply = () => {
    const width = Math.min(preferred, maximum());
    workspace.style.setProperty('--sidebar-width', `${width}px`);
    divider.setAttribute('aria-valuemin', '180');
    divider.setAttribute('aria-valuemax', String(maximum()));
    divider.setAttribute('aria-valuenow', String(Math.round(width)));
  };
  const persist = () => { try { localStorage.setItem('prompt-flow-sidebar-width', String(preferred)); } catch {} };
  let drag;
  divider.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    drag = { x: event.clientX, width: document.querySelector('.sidebar').getBoundingClientRect().width };
    divider.setPointerCapture(event.pointerId);
    divider.classList.add('dragging');
  });
  divider.addEventListener('pointermove', (event) => {
    if (!drag || !divider.hasPointerCapture(event.pointerId)) return;
    preferred = Math.max(180, Math.min(maximum(), drag.width + event.clientX - drag.x));
    apply();
  });
  const end = () => { drag = null; divider.classList.remove('dragging'); persist(); };
  divider.addEventListener('pointerup', end);
  divider.addEventListener('pointercancel', end);
  divider.addEventListener('lostpointercapture', end);
  divider.addEventListener('dblclick', () => { preferred = 240; apply(); persist(); });
  divider.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const width = Number(divider.getAttribute('aria-valuenow'));
    preferred = event.key === 'Home' ? 180 : event.key === 'End' ? maximum() : Math.max(180, Math.min(maximum(), width + (event.key === 'ArrowLeft' ? -10 : 10)));
    apply(); persist();
  });
  window.addEventListener('resize', apply);
  apply();
}


// Resize only the columns, keeping the active editor and its selection intact.
function initEditorResize() {
  const layout = $('.editor-layout'), divider = $('#editor-divider');
  let ratio = 72;
  try { const saved = Number(localStorage.getItem('prompt-flow-editor-ratio')); if (saved >= 35 && saved <= 85) ratio = saved; } catch {}
  const apply = () => {
    layout.style.gridTemplateColumns = `minmax(0, ${ratio}fr) 12px minmax(0, ${100 - ratio}fr)`;
    divider.setAttribute('aria-valuenow', String(Math.round(ratio)));
  };
  const persist = () => { try { localStorage.setItem('prompt-flow-editor-ratio', String(ratio)); } catch {} };
  apply();
  divider.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
    divider.classList.add('dragging');
  });
  divider.addEventListener('pointermove', (event) => {
    if (!divider.hasPointerCapture(event.pointerId)) return;
    const bounds = layout.getBoundingClientRect();
    ratio = Math.max(35, Math.min(85, (event.clientX - bounds.left - 6) / (bounds.width - 12) * 100));
    apply();
  });
  const finish = (event) => {
    if (divider.hasPointerCapture(event.pointerId)) divider.releasePointerCapture(event.pointerId);
    divider.classList.remove('dragging');
    persist();
  };
  divider.addEventListener('pointerup', finish);
  divider.addEventListener('pointercancel', finish);
  divider.addEventListener('lostpointercapture', () => { divider.classList.remove('dragging'); persist(); });
  divider.addEventListener('dblclick', () => { ratio = 72; apply(); persist(); });
  divider.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    ratio = event.key === 'Home' ? 35 : event.key === 'End' ? 85 : Math.max(35, Math.min(85, ratio + (event.key === 'ArrowRight' ? 2 : -2)));
    apply(); persist();
  });
}
