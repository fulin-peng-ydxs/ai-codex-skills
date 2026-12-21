import { validateStore, migrateStore } from '/schema.mjs';
import { previewRows, selectedPreviewText, templateVariables } from '/preview.mjs';
import { renderMarkdown } from '/markdown.mjs';
import { MAX_COMMON_CONTENTS, MAX_CONTENT_ITEMS, contentItems, validateCommonContents, mergeCommonContents } from '/common-content-store.mjs';
import { categoryName, categoryNames, renameCategory, removeCategory } from '/category-store.mjs';
import { indexNodes, nodeAncestors, nodeRows, subtreeIds, moveNode, removeNode, copyImportedNodes } from '/node-store.mjs';

const $ = (selector) => document.querySelector(selector);
const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const paths = {
  document: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8M8 17h6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  edit: '<path d="m14 5 5 5M4 20l5-1L20 8a2 2 0 0 0-5-5L4 14v6Z"/>',
  more: '<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></g>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/>',
  left: '<path d="m14 6-6 6 6 6"/>',
  right: '<path d="m10 6 6 6-6 6"/>',
  variable: '<path d="M8 3H6a2 2 0 0 0-2 2v4l-2 3 2 3v4a2 2 0 0 0 2 2h2M16 3h2a2 2 0 0 1 2 2v4l2 3-2 3v4a2 2 0 0 1-2 2h-2M10 12h4"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.node}</svg>`;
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
let nodeId;
const collapsedCategories = new Set();
try { for (const name of JSON.parse(localStorage.getItem('prompt-category-collapsed') || '[]')) collapsedCategories.add(name); } catch {}
const collapsedNodes = new Set();
try { for (const id of JSON.parse(localStorage.getItem('prompt-category-collapsed-nodes') || '[]')) collapsedNodes.add(id); } catch {}
function saveCollapsedNodes() {
  try { localStorage.setItem('prompt-category-collapsed-nodes', JSON.stringify([...collapsedNodes])); } catch {}
}

function saveCollapsedCategories() {
  try { localStorage.setItem('prompt-category-collapsed', JSON.stringify([...collapsedCategories])); } catch {}
}

function revealNode(id) {
  const item = data.prompts.find((entry) => entry.id === id);
  collapsedCategories.delete(categoryName(item));
  for (const ancestor of nodeAncestors(data.prompts, id)) collapsedNodes.delete(ancestor.id);
  saveCollapsedNodes();
  saveCollapsedCategories();
}
const categories = () => categoryNames(data);
const categoryGroups = () => {
  const names = new Set([...categories(), ...(data.prompts.some((entry) => !categoryName(entry)) ? [''] : [])]);
  return [...new Set([...(data.categoryOrder || []).filter((name) => names.has(name)), ...names])];
};
let saveTimer, toastTimer;
// 只记住主动选择的模式，查看 JSON 和新建时自动进入编辑都只是临时切换。
const promptViewKey = 'prompt-category-prompt-view';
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
  render({ keepSidebar: true });
  if (mode === 'edit') $('#prompt-content').focus({ preventScroll: true });
}

let variableResizeObserver;
let editorResizeObserver;
// 视图切换会重建编辑区。按提示词对象保存浏览位置，删除后随对象一起释放。
const positions = new WeakMap();
let rememberEditorPosition;
let cleanupNodeDrag;
let cleanupCategoryDrag;
let modalSubmit = null;

const prompt = () => data?.prompts.find((item) => item.id === nodeId);

function ensureSelection() {
  if (!data) return;
  const current = prompt();
  if (current && current.isPrompt !== false) return;
  // 当前节点改为分组、导入或删除后，沿树顺序打开首个可用的下级。
  let next = current || data.prompts[0];
  if (next?.isPrompt === false) {
    const { children } = indexNodes(data.prompts);
    while (next?.isPrompt === false) next = children.get(next.id)?.[0];
    if (next && workspaceView === 'prompts') revealNode(next.id);
  }
  nodeId = next?.id;
  view = preferredView;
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

function setCategoryClosed(group, closed) {
  const name = group.dataset.category;
  if (closed) collapsedCategories.add(name);
  else collapsedCategories.delete(name);
  group.querySelector('.category-items').hidden = closed;
  group.querySelector('.category-heading').setAttribute('aria-expanded', String(!closed));
}

function setBranchClosed(button, row, closed) {
  const id = row.dataset.nodeId;
  if (closed) collapsedNodes.add(id);
  else collapsedNodes.delete(id);
  button.setAttribute('aria-expanded', String(!closed));
  row.querySelector('.node-select[aria-expanded]')?.setAttribute('aria-expanded', String(!closed));
  button.setAttribute('aria-label', `${closed ? '展开' : '收起'}子提示词：${row.querySelector('strong').textContent}`);
}

function hasCollapsedBranch() {
  return Boolean($('#category-list :is(.category-heading, .node-toggle)[aria-expanded="false"]'));
}

function syncTreeToggle() {
  const button = $('[data-action="toggle-all"]');
  const list = $('#category-list');
  const searching = Boolean($('#search').value.trim());
  // 只看当前列表，避免已删除的分类或已无下级的提示词影响切换方向。
  const expand = hasCollapsedBranch();
  const label = expand ? '全部展开' : '全部折叠';
  button.disabled = searching || !list.childElementCount;
  button.title = searching ? '清空搜索后可使用' : label;
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-expanded', String(!expand));
}

function setAllClosed(closed) {
  const list = $('#category-list');
  // 每行只处理一次，避免深层列表重复遍历同一批后代。
  collapsedCategories.clear();
  collapsedNodes.clear();
  for (const group of list.querySelectorAll('.category-group')) {
    setCategoryClosed(group, closed);
  }
  for (const row of list.querySelectorAll('.node-item')) {
    const hidden = closed && row.dataset.depth !== '0';
    if (row.hidden !== hidden) row.hidden = hidden;
    const button = row.querySelector('.node-toggle');
    if (button) setBranchClosed(button, row, closed);
  }
  saveCollapsedCategories();
  saveCollapsedNodes();
  syncTreeToggle();
}

function rowMoreButton(escapedName) {
  return `<button class="row-more icon-button" type="button" aria-expanded="false" aria-label="更多操作：${escapedName}" title="更多操作">${icon('more')}</button>`;
}

function renderPromptRow({ entry, depth, childCount, matched }, search, hidden) {
  const key = escape(entry.id);
  const name = escape(entry.name);
  const active = workspaceView === 'prompts' && entry.id === nodeId;
  const expanded = Boolean(search) || !collapsedNodes.has(entry.id);
  const groupOnly = entry.isPrompt === false;
  const selection = groupOnly ? `aria-expanded="${expanded}"` : `aria-current="${active ? 'page' : 'false'}"`;
  const toggle = childCount
    ? `<button class="node-toggle" aria-label="${expanded ? '收起' : '展开'}子提示词：${name}" aria-expanded="${expanded}">${icon('right')}</button>`
    : '<span class="node-toggle-spacer" aria-hidden="true"></span>';
  const count = childCount ? `<small aria-label="${groupOnly ? '分组，' : ''}${childCount} 条子提示词">${childCount}</small>` : '';
  const clickHint = groupOnly ? '点击展开或收起' : '点击打开正文';
  return `<div class="node-item node-depth-${Math.min(depth, 4)} ${active ? 'active' : ''} ${search && !matched ? 'search-ancestor' : ''}"
    data-depth="${depth}" ${hidden ? 'hidden' : ''} data-node-id="${key}">
    ${toggle}
    <button class="node-select" data-node-id="${key}" title="${name}（第 ${depth + 1} 层）· ${clickHint}，双击重命名" ${selection}>
      <span class="node-copy"><strong>${name}</strong>${count}</span>
    </button>
    ${rowMoreButton(name)}
    <div class="node-actions row-actions">
      ${iconButton('sidebar-new-child', `新建子提示词：${name}`, 'plus')}
      ${iconButton('sidebar-edit-node', `编辑提示词：${name}`, 'edit')}
      ${iconButton('sidebar-delete-node', `删除提示词：${name}`, 'trash')}
    </div>
  </div>`;
}

function renderSidebar() {
  cleanupNodeDrag?.();
  cleanupCategoryDrag?.();
  $('#guide-entry').setAttribute('aria-current', workspaceView === 'guide' ? 'page' : 'false');
  $('#library-entry').setAttribute('aria-current', workspaceView === 'library' ? 'page' : 'false');
  if (!data) { $('#category-list').innerHTML = ''; return; }
  const list = $('#category-list'), scroll = list.scrollTop;
  const search = $('#search').value.trim().toLocaleLowerCase();
  const { rows } = nodeRows(data.prompts, { search });
  const rowGroups = new Map();
  const hiddenIds = new Set();
  for (const row of rows) {
    const category = categoryName(row.entry);
    const parent = row.entry.parentId;
    if (!search && (collapsedNodes.has(parent) || hiddenIds.has(parent))) hiddenIds.add(row.entry.id);
    if (!rowGroups.has(category)) rowGroups.set(category, []);
    rowGroups.get(category).push(row);
  }
  const groups = categoryGroups();
  // 空分类也计入总数，“未分类”只是没有所属分类的提示词的展示位置。
  const namedCategories = groups.filter(Boolean);
  const visibleGroups = search
    ? groups.filter(name => rowGroups.has(name) || name.toLocaleLowerCase().includes(search))
    : groups;
  const matchedCategoryCount = visibleGroups.filter(Boolean).length;
  $('#category-count').textContent = matchedCategoryCount === namedCategories.length ? namedCategories.length : `${matchedCategoryCount} / ${namedCategories.length}`;
  list.innerHTML = visibleGroups.map((name, index) => {
    const entries = rowGroups.get(name) || [];
    // 搜索时统计直接命中的各级提示词，排除仅为展示路径保留的上级。
    const count = entries.filter(row => search ? row.matched : row.depth === 0).length;
    const closed = !search && collapsedCategories.has(name);
    const title = escape(name || '未分类');
    const actions = iconButton('category-new-node', `新建提示词：${title}`, 'plus')
      + (name ? iconButton('rename-category', `重命名分类：${title}`, 'edit')
        + iconButton('remove-category', `删除分类：${title}`, 'trash') : '');
    const items = entries.map(row => renderPromptRow(row, search, hiddenIds.has(row.entry.id))).join('');
    return `<section class="category-group" data-category="${escape(name)}">
      <div class="category-header">
        <button class="category-heading" title="${title}" aria-expanded="${!closed}" aria-controls="category-items-${index}">
          <span class="category-chevron" aria-hidden="true">${icon('right')}</span><strong>${title}</strong><small>${count}</small>
        </button>
        ${rowMoreButton(title)}
        <div class="category-actions row-actions">${actions}</div>
      </div>
      <div class="category-items" id="category-items-${index}" ${closed ? 'hidden' : ''}>
        ${items || `<div class="category-empty">${search ? '空分类' : '拖入提示词'}</div>`}
      </div>
    </section>`;
  }).join('');
  if (search && !visibleGroups.length) {
    list.innerHTML = '<div class="category-empty" role="status">没有匹配的分类或提示词，请更换关键词。</div>';
  }
  list.scrollTop = scroll;
  syncTreeToggle();
  list.querySelectorAll('.category-heading').forEach(button => {
    const group = button.closest('.category-group');
    button.addEventListener('click', () => {
      if (search || group.querySelector('.inline-name')) return;
      setCategoryClosed(group, !collapsedCategories.has(group.dataset.category));
      saveCollapsedCategories();
      syncTreeToggle();
    });
  });
  list.querySelectorAll('.node-select').forEach(button => button.addEventListener('dblclick', () => {
    const item = data.prompts.find(entry => entry.id === button.dataset.nodeId);
    editName(button.parentElement, button, '提示词名称', item.name, name => {
      const previous = item.name;
      item.name = name;
      sidebarNameChanged(button, previous, name);
    });
  }));
  list.querySelectorAll('.category-actions button').forEach((button) => button.addEventListener('click', () => {
    const group = button.closest('.category-group');
    if (button.dataset.action === 'category-new-node') createNode(group.dataset.category);
    else if (button.dataset.action === 'remove-category') deleteGroup(group.dataset.category);
    else renameGroup(group);
  }));
  list.querySelectorAll('.node-actions button').forEach((button) => button.addEventListener('click', () => {
    const item = data.prompts.find((entry) => entry.id === button.closest('.node-item').dataset.nodeId);
    if (button.dataset.action === 'sidebar-delete-node') deletePrompt(item);
    else if (button.dataset.action === 'sidebar-new-child') createNode(categoryName(item), item);
    else editNode(item);
  }));
  list.querySelectorAll('.node-toggle, .node-select[aria-expanded]').forEach(button => button.addEventListener('click', () => {
    if (search) return notify('清空搜索后可折叠提示词');
    const row = button.closest('.node-item');
    const closing = !collapsedNodes.has(row.dataset.nodeId);
    setBranchClosed(row.querySelector('.node-toggle'), row, closing);
    // 行按深度优先排列。遇到已折叠的下级，保留它自己的折叠状态。
    const depth = Number(row.dataset.depth);
    let hiddenBelow = closing ? depth : Infinity;
    for (let next = row.nextElementSibling; next; next = next.nextElementSibling) {
      if (!next.matches('.node-item')) continue;
      const level = Number(next.dataset.depth);
      if (level <= depth) break;
      if (level <= hiddenBelow) hiddenBelow = collapsedNodes.has(next.dataset.nodeId) ? level : Infinity;
      const hidden = level > hiddenBelow;
      if (next.hidden !== hidden) next.hidden = hidden;
    }
    saveCollapsedNodes();
    syncTreeToggle();
  }));
  initNodeDrag(list);
  // 搜索时只展示部分分类，不能用筛选结果覆盖完整顺序。
  if (search) return;
  cleanupCategoryDrag = initSortableList(list, {
    selector: '.category-group', handle: '.category-heading', key: 'category', axis: 'y', restore: renderSidebar,
    commit: (names) => {
      if (names.some((name, index) => name !== categoryGroups()[index])) {
        data.categoryOrder = names;
        changed(false);
      }
      renderSidebar();
    },
  });
}

// 窄行复用同一组操作。焦点离开本行或按 Esc 时收起，避免覆盖其他标题。
$('#category-list').addEventListener('click', event => {
  const actions = event.target.closest('.row-actions');
  if (actions) actions.previousElementSibling.setAttribute('aria-expanded', 'false');
  const button = event.target.closest('.row-more');
  if (!button) return;
  button.focus({ preventScroll: true });
  button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true'));
});
// 某些浏览器点击按钮不转移焦点，避免 blur 在 click 前隐藏操作。
$('#category-list').addEventListener('mousedown', event => {
  if (event.target.closest('.row-more[aria-expanded="true"] + .row-actions')) event.preventDefault();
});
$('#category-list').addEventListener('focusout', event => {
  const row = event.target.closest('.node-item, .category-header');
  if (row && !row.contains(event.relatedTarget)) {
    row.querySelector('.row-more').setAttribute('aria-expanded', 'false');
  }
});
$('#category-list').addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const button = event.target.closest('.node-item, .category-header')?.querySelector('.row-more[aria-expanded="true"]');
  if (button) {
    button.setAttribute('aria-expanded', 'false');
    button.focus();
  }
});

function sidebarNameChanged(button, previous, name) {
  changed(false);
  if (workspaceView === 'prompts') {
    updateBreadcrumb();
    if (view === 'json') $('#resolved-preview').textContent = JSON.stringify(prompt(), null, 2);
  }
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
  editName(group.querySelector('.category-header'), group.querySelector('.category-heading'), '分类名称', previous, name => {
    const next = renameCategory(data, previous, name);
    group.dataset.category = next;
    if (collapsedCategories.delete(previous)) collapsedCategories.add(next);
    saveCollapsedCategories();
    sidebarNameChanged(group.querySelector('.category-heading'), previous, next);
  });
}

function deleteGroup(name) {
  const count = data.prompts.filter(entry => categoryName(entry) === name).length;
  openModal(`<h2>删除分类“${escape(name)}”？</h2><p>其中 ${count} 条提示词将移到“未分类”，原有层级会保留。</p>`, () => {
    removeCategory(data, name);
    collapsedCategories.delete(name);
    if (count) collapsedCategories.delete('');
    saveCollapsedCategories();
    changed();
  }, '仅删除分类');
}

function initNodeDrag(list) {
  const controller = new AbortController(), options = { signal: controller.signal };
  const index = indexNodes(data.prompts);
  let drag, frame;
  const clear = () => list.querySelectorAll('.drop-target, .drop-before, .drop-after, .drop-inside').forEach((item) => item.classList.remove('drop-target', 'drop-before', 'drop-after', 'drop-inside'));
  const target = () => {
    clear();
    const hit = document.elementFromPoint(drag.x, drag.y);
    const group = hit?.closest('.category-group');
    drag.target = group && list.contains(group) ? group : null;
    drag.destination = null;
    if (!drag.target) return;
    drag.destination = { category: group.dataset.category };
    const card = hit.closest('.node-item');
    if (card && drag.branch.has(card.dataset.nodeId)) { drag.target = null; drag.destination = null; return; }
    if (card) {
      const item = index.byId.get(card.dataset.nodeId);
      const box = card.getBoundingClientRect();
      const fraction = (drag.y - box.top) / box.height;
      if (fraction >= .25 && fraction <= .75) {
        card.classList.add('drop-inside');
        drag.destination.parentId = item.id;
      } else {
        const before = fraction < .25;
        const siblings = (index.children.get(item.parentId || null) || []).filter((entry) => categoryName(entry) === group.dataset.category && !drag.branch.has(entry.id));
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
        if (moveNode(data, done.card.dataset.nodeId, done.destination)) {
          data.categories = names;
          revealNode(done.card.dataset.nodeId);
          if (done.destination.parentId) collapsedNodes.delete(done.destination.parentId);
          saveCollapsedNodes();
          changed(false);
        }
      } catch (failure) { notify(failure.message); }
    }
    render();
  };
  list.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.node-actions, .row-more, .node-toggle, .inline-name')) return;
    const card = event.target.closest('.node-item');
    if (!card || event.button !== 0 || !event.isPrimary) return;
    drag = { card, branch: subtreeIds(data.prompts, card.dataset.nodeId, index), id: event.pointerId, startY: event.clientY, x: event.clientX, y: event.clientY, active: false };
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
  cleanupNodeDrag = () => { cancelAnimationFrame(frame); controller.abort(); drag = null; };
}

function updateBreadcrumb() {
  const n = prompt();
  $('#breadcrumb').textContent = n ? [categoryName(n) || '未分类', ...nodeAncestors(data.prompts, n.id).map((entry) => entry.name), n.name].join(' / ') : '提示词工作台';
  $('#breadcrumb').title = $('#breadcrumb').textContent;
}

function render({ keepSidebar = false } = {}) {
  rememberEditorPosition?.();
  rememberEditorPosition = null;
  ensureSelection();
  if (workspaceView !== 'prompts' || view !== 'preview' || previewOwner !== prompt()) {
    previewGroups = [];
    previewOwner = null;
  }
  editorResizeObserver?.disconnect();
  variableResizeObserver?.disconnect();
  if (!keepSidebar) renderSidebar();
  if (workspaceView === 'guide') { renderGuide(); return; }
  if (!data) {
    $('#breadcrumb').textContent = workspaceView === 'library' ? '常用内容库' : '提示词库';
    $('#main-content').innerHTML = storeDraft.loading ? '<div class="empty">正在读取工作空间…</div>' : '<div class="empty"><h2>暂时无法打开工作空间</h2><p>请检查本地服务和数据文件后重试。</p><button class="button" data-action="load">重新加载工作空间</button></div>';
    return;
  }
  if (workspaceView === 'library') { renderLibrary(); return; }
  const n = prompt();
  updateBreadcrumb();
  if (!n) {
    $('#main-content').innerHTML = '<div class="empty"><h2>新建第一条提示词</h2><p>在分类中创建提示词，直接编辑正文。</p><button class="button primary" data-action="new-node">添加提示词</button></div>';
    return;
  }
  $('#main-content').innerHTML = `<section class="prompt-workspace prompt-pane"><div class="editor-layout"><section class="editor-card"></section><div id="editor-divider" class="pane-divider" role="separator" tabindex="0" aria-label="调整正文与变量区域宽度" aria-orientation="vertical" aria-valuemin="35" aria-valuemax="85" title="拖拽调整宽度，双击恢复默认"></div><aside class="inspector"><div class="variables-heading"><h3>${icon('variable')}变量</h3><div class="variable-actions"><button class="quiet" data-action="clear-variables">清空变量</button>${view === 'preview' ? '<button class="quiet" data-action="restore-variables" title="重新使用编辑时填写的变量值">恢复默认值</button>' : ''}</div></div><div id="variables"></div></aside></div></section>`;
  initEditorResize();
  renderPromptBody();
  restoreEditorPosition(n, view);
}

function restoreEditorPosition(item, mode) {
  const editor = $('#prompt-content, #resolved-preview');
  const variables = $('#variables');
  const state = positions.get(item) || {};
  const previous = state[mode];
  if (previous) {
    if (mode === 'edit') editor.setSelectionRange(previous.start, previous.end, previous.direction);
    editor.scrollTop = previous.top;
    editor.scrollLeft = previous.left;
  }
  variables.scrollTop = state.variableTop || 0;
  rememberEditorPosition = () => {
    state[mode] = {
      top: editor.scrollTop, left: editor.scrollLeft,
      start: editor.selectionStart, end: editor.selectionEnd, direction: editor.selectionDirection,
    };
    state.variableTop = variables.scrollTop;
    positions.set(item, state);
  };
}

function editorToolbar(mode, { guide = false } = {}) {
  const tabs = guide
    ? [['edit', 'guide-edit', '编辑'], ['preview', 'guide-preview', '预览']]
    : [['edit', 'view-edit', '编辑'], ['preview', 'preview', '预览'], ['json', 'view-json', 'JSON']];
  const buttons = tabs.map(([key, action, label]) =>
    `<button data-action="${action}" class="${mode === key ? 'active' : ''}">${label}</button>`
  ).join('');
  const copyLabel = { edit: '复制提示词', preview: '复制完整提示词', json: '复制 JSON' };
  const actions = guide
    ? `<div class="guide-actions"><button class="button" data-action="download-guide">下载指南</button><button class="button" data-action="copy-guide">${icon('copy')}复制正文</button></div>`
    : `<button class="button button-compact" data-action="copy">${icon('copy')}${copyLabel[mode]}</button>`;
  return `<div class="editor-toolbar"><div class="segmented">${buttons}</div>${actions}</div>`;
}

function renderPromptBody() {
  const p = prompt();
  $('.editor-card').innerHTML = `${editorToolbar(view)}${view === 'edit' ? `<textarea autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" id="prompt-content" aria-label="提示词正文" maxlength="100000" placeholder="写下提示词正文。用 {{变量名}} 标记可替换的内容。">${escape(p.content)}</textarea>` : `<pre class="code-preview ${view === 'preview' ? 'text-preview' : 'json-preview'}" id="resolved-preview">${escape(view === 'preview' ? '' : JSON.stringify(p, null, 2))}</pre>`}<div class="editor-bottom"><span><span id="char-count">${p.content.length}</span> 字符</span></div>`;
  if (view === 'preview') {
    previewOwner = p;
    $('.editor-bottom').innerHTML = '<span id="line-count" aria-live="polite"></span><button class="quiet quiet-inline" id="restore-lines">全部选中</button>';
    $('#restore-lines').onclick = () => {
      previewGroups = [];
      renderPreview();
    };
    renderPreview();
  }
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
  $('#main-content').innerHTML = `<section class="prompt-workspace guide-workspace"><section class="editor-card"><div class="guide-heading"><strong>${icon('document')}使用指南</strong><span>工作台指南 · 独立文档</span></div>${editorToolbar(guideView, { guide: true })}${guideView === 'edit' ? `<textarea autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" id="guide-content" aria-label="使用指南正文" placeholder="使用 Markdown 维护 AI 场景使用指南。">${escape(guideDraft.content)}</textarea>` : `<article class="markdown-preview" aria-label="使用指南预览">${renderMarkdown(guideDraft.content) || '<p class="field-hint">指南暂无内容，点击“编辑”开始维护。</p>'}</article>`}<div class="editor-bottom"><span><span id="guide-char-count">${guideDraft.content.length}</span> 字符</span><span>自动保存到本地工作台</span></div></section></section>`;
}

function variableNames() {
  return templateVariables(prompt()?.content || '');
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
    if (view === 'preview') renderPreview();
    if (view === 'json') $('#resolved-preview').textContent = JSON.stringify(owner, null, 2);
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
  $('#variables').innerHTML = names.length ? names.map((name, index) => `<div class="variable"><div class="variable-heading"><label for="variable-${index}">{{${escape(name)}}}</label><div class="variable-actions"><button type="button" class="quiet quiet-field" data-pick-variable="${escape(name)}" aria-label="为变量 ${escape(name)} 选择常用内容">选择常用内容</button>${showSingleRestore ? `<button type="button" class="quiet quiet-field" data-restore-variable="${escape(name)}" aria-label="恢复变量 ${escape(name)} 的默认值">恢复默认值</button>` : ''}</div></div><textarea autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" id="variable-${index}" rows="4" maxlength="100000" data-variable="${escape(name)}" aria-label="变量 ${escape(name)}" placeholder="输入${escape(name)}">${escape(variableValue(name))}</textarea></div>`).join('') : '<p>正文中的 <code>{{变量名}}</code> 会自动显示在这里。</p>';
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

let previewOwner;
let previewGroups = [];

function renderPreview() {
  const preview = $('#resolved-preview');
  const owner = prompt();
  previewGroups = previewRows(owner.content, name => variableValue(name, owner), previewGroups);
  const lines = previewGroups.flat();
  let total = 0;
  let excluded = 0;
  preview.innerHTML = lines.map((line, index) => {
    if (!line.selectable) return '<span class="preview-gap" aria-hidden="true"></span>';
    total++;
    if (line.excluded) excluded++;
    return `<label class="preview-line"><input type="checkbox" data-line="${index}" aria-label="复制第 ${total} 行" ${line.excluded ? '' : 'checked'}><span>${escape(line.text)}</span></label>`;
  }).join('');

  const updateSelection = () => {
    const count = total - excluded;
    $('#line-count').textContent = `已选 ${count} / ${total} 行`;
    $('#restore-lines').disabled = !excluded;
    const button = $('[data-action="copy"]');
    button.disabled = !count;
    button.innerHTML = icon('copy') + (excluded ? '复制选中行' : '复制完整提示词');
  };
  preview.onchange = ({ target }) => {
    const line = lines[target.dataset.line];
    line.excluded = !target.checked;
    excluded += line.excluded ? 1 : -1;
    updateSelection();
  };
  updateSelection();
}

let originalForm;

function formSnapshot() {
  return JSON.stringify([...new FormData($('#dialog-form'))]);
}

function hasModalChanges() {
  return originalForm !== undefined && formSnapshot() !== originalForm;
}

function cancelModal() {
  if (hasModalChanges()) $('#discard-dialog').showModal();
  else $('#dialog').close();
}

$('#dialog').addEventListener('cancel', event => {
  event.preventDefault();
  cancelModal();
});
$('#discard-dialog').addEventListener('close', event => {
  if (event.target.returnValue === 'discard') $('#dialog').close();
  event.target.returnValue = '';
});

function openModal(html, submit, label = '保存', danger = false) {
  $('#dialog').classList.remove('content-preview-dialog');
  $('#dialog-content').innerHTML = html;
  $('#dialog-error').textContent = '';
  $('#dialog-submit').textContent = label;
  $('#dialog-submit').className = `button ${danger ? 'danger' : 'primary'}`;
  $('#dialog-submit').disabled = false;
  $('#dialog-submit').hidden = false;
  $('#dialog-form [data-action="cancel"]').textContent = '取消';
  originalForm = undefined;
  modalSubmit = submit;
  $('#dialog').showModal();
}

function renderLibrary() {
  $('#breadcrumb').textContent = '常用内容库';
  $('#main-content').innerHTML = `<section class="prompt-workspace library-workspace"><section class="editor-card"><div class="guide-heading"><strong>${icon('copy')}常用内容库</strong><button class="button primary" data-action="new-common-content">${icon('plus')}新增内容</button></div><div class="library-toolbar"><p class="field-hint">保存文件名或多行文本，在任意提示词的变量中选择填入。</p><input autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" id="common-search" class="search-field library-search" type="search" aria-label="搜索常用内容" placeholder="搜索名称或正文" value="${escape(commonSearch)}"></div><div id="common-list" class="common-list"></div></section></section>`;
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
  originalForm = formSnapshot();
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

const pickerKey = 'prompt-category-last-common-selection';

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
// 草稿只在侧栏占位，提交有效名称后才写入工作空间。
function createSidebarEntry(label, anchor, commit) {
  const row = document.createElement('div');
  row.className = 'sidebar-draft';
  if (anchor) anchor.after(row);
  else $('#category-list').append(row);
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
        const next = $('#category-list .inline-name');
        if (!next) return refresh();
        // 已开始下一项操作时，只同步列表，不抢回新提示词的选中状态。
        refresh = renderSidebar;
        next.addEventListener('blur', () => afterPointerClick(update), { once: true });
      }
      update();
    });
  });
}

function createGroup() {
  createSidebarEntry('分类名称', null, name => {
    const names = categories();
    if (names.includes(name)) throw new Error('该分类已存在');
    if (names.length >= 1000) throw new Error('最多支持 1000 个分类');
    data.categories = [...names, name];
    return () => {
      $('#search').value = '';
      renderSidebar();
      const group = [...document.querySelectorAll('.category-group')].find(entry => entry.dataset.category === name);
      group?.scrollIntoView({ block: 'nearest' });
    };
  });
}

function createNode(category = workspaceView === 'prompts' ? prompt()?.category ?? '' : '', parent) {
  const group = [...$('#category-list').querySelectorAll('.category-group')].find(entry => entry.dataset.category === category);
  const anchor = parent
    ? [...group.querySelectorAll('.node-item')].find(entry => entry.dataset.nodeId === parent.id)
    : group?.querySelector('.category-header');
  createSidebarEntry(parent ? '子提示词名称' : '提示词名称', anchor, name => {
    if (data.prompts.length >= 10000) throw new Error('最多支持 10000 条提示词');
    const item = { id: id(), name, description: '', color: parent?.color || 'blue', content: '' };
    if (category) item.category = category;
    if (parent) item.parentId = parent.id;
    data.prompts.push(item);
    revealNode(item.id);
    return () => {
      workspaceView = 'prompts';
      nodeId = item.id;
      view = 'edit';
      $('#search').value = '';
      render();
      $('#prompt-content').focus({ preventScroll: true });
      $('.node-item.active')?.scrollIntoView({ block: 'nearest' });
    };
  });
}

function editNode(source) {
  const excluded = subtreeIds(data.prompts, source.id);
  const parentOptions = nodeRows(data.prompts).rows.filter(({ entry }) => !excluded.has(entry.id));
  const typeField = excluded.size > 1 ? `
    <label>节点类型<select name="nodeType">
      <option value="prompt">提示词（点击打开正文）</option>
      <option value="group" ${source.isPrompt === false ? 'selected' : ''}>仅分组（点击展开或收起）</option>
    </select></label>
    <p class="field-hint">仅分组时保留正文和变量。没有子项后自动恢复为提示词。</p>` : '';
  const locationFields = `<label>描述<textarea autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" name="description" maxlength="2000">${escape(source.description || '')}</textarea></label><label>上级提示词<select name="parentId"><option value="">无（分类下的顶层提示词）</option>${parentOptions.map(({ entry, depth }) => `<option value="${escape(entry.id)}" ${source.parentId === entry.id ? 'selected' : ''}>${escape(categoryName(entry) || '未分类')} / ${'　'.repeat(Math.min(depth, 8))}${escape(entry.name)}</option>`).join('')}</select></label><label>分类<input autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" name="category" list="category-options" maxlength="120" value="${escape(categoryName(source))}" placeholder="选择已有分类或输入新分类"></label><datalist id="category-options">${categories().map((name) => `<option value="${escape(name)}"></option>`).join('')}</datalist><p class="field-hint">子提示词沿用上级提示词所在的分类；顶层提示词可填写新分类或留空。</p><label>位置<select name="beforeId"></select></label>`;
  openModal(`<h2>编辑提示词</h2><label>名称<input autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" name="name" required maxlength="120" value="${escape(source.name || '')}" autofocus></label>${typeField}${locationFields}`, (form) => {
    const name = form.get('name').trim();
    if (!name) throw new Error('请输入名称');
    const parentId = form.get('parentId') || undefined;
    const parent = data.prompts.find((entry) => entry.id === parentId);
    const category = parent ? categoryName(parent) : form.get('category').trim();
    const nextCategories = [...new Set([...categories(), ...(category ? [category] : [])])];
    if (nextCategories.length > 1000) throw new Error('分类数量超过上限');
    moveNode(data, source.id, { parentId, category, beforeId: form.get('beforeId') || undefined });
    if (form.get('nodeType') === 'group') source.isPrompt = false;
    else delete source.isPrompt;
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
    const parent = data.prompts.find((entry) => entry.id === parentId);
    categoryField.readOnly = Boolean(parent);
    if (parent) categoryField.value = categoryName(parent);
    const category = parent ? categoryName(parent) : categoryField.value.trim();
    const siblings = data.prompts.filter((entry) => !excluded.has(entry.id) && (entry.parentId || undefined) === parentId && categoryName(entry) === category);
    positionField.innerHTML = `<option value="">同级末尾</option>${siblings.map((entry) => `<option value="${escape(entry.id)}">在「${escape(entry.name)}」之前</option>`).join('')}`;
    if (initial) {
      const currentSiblings = data.prompts.filter((entry) => (entry.parentId || undefined) === parentId && categoryName(entry) === category);
      positionField.value = currentSiblings[currentSiblings.indexOf(source) + 1]?.id || '';
    }
  };
  parentField.addEventListener('change', () => updateLocation());
  categoryField.addEventListener('input', () => updateLocation());
  updateLocation(true);
  originalForm = formSnapshot();
}

function deletePrompt(item) {
  const descendants = subtreeIds(data.prompts, item.id).size - 1;
  openModal(`<h2>删除提示词？</h2><p>“${escape(item.name)}”${descendants ? `及其全部 ${descendants} 条子提示词` : ''}将被删除。需要时可先导出 JSON 备份。</p>`, () => {
    const removed = removeNode(data, item.id);
    for (const id of removed) collapsedNodes.delete(id);
    saveCollapsedNodes();
    if (removed.has(nodeId)) {
      nodeId = item.parentId;
      view = preferredView;
    }
    changed();
  }, '确认删除', true);
}

function exportData() {
  if (!data) return notify('请先加载工作空间');
  download(JSON.stringify(data, null, 2), `prompt-categories-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
  notify(storeDraft.dirty ? '已导出当前草稿' : '已导出全部分类、提示词与常用内容');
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
  'toggle-all': () => setAllClosed(!hasCollapsedBranch()),
  'new-category': createGroup,
  'new-node': () => createNode(),
  'view-edit': () => selectPromptView('edit'),
  'view-json': () => { view = 'json'; render({ keepSidebar: true }); },
  cancel: cancelModal,
  copy: () => copy(view === 'json' ? JSON.stringify(prompt(), null, 2) : view === 'preview' ? selectedPreviewText(previewGroups) : prompt().content),
  preview: () => selectPromptView('preview'),
  export: exportData,
  import: () => $('#import-file').click(),
  retry: () => Promise.all([save(), ...[storeDraft, guideDraft].filter((entry) => entry.failure && !entry.loaded).map(loadResource)]),
  load,
  reload: () => {
    const conflicted = [storeDraft, guideDraft].filter((entry) => entry.conflict);
    openModal('<h2>重新加载冲突的内容？</h2><p>冲突内容的未保存修改将被替换。请先导出提示词 JSON 或下载指南，再继续。</p>', () => Promise.all(conflicted.map(loadResource)), '重新加载');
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
  if (button.dataset.nodeId && !button.hasAttribute('aria-expanded')) {
    if (workspaceView === 'prompts' && nodeId === button.dataset.nodeId && !$('#search').value.trim()) return;
    workspaceView = 'prompts';
    view = preferredView;
    nodeId = button.dataset.nodeId;
    // 保留首次点击的名称元素，浏览器才能把第二次点击识别为双击。
    $('#guide-entry').setAttribute('aria-current', 'false');
    $('#library-entry').setAttribute('aria-current', 'false');
    const active = $('.node-item.active');
    active?.classList.remove('active');
    active?.querySelector('.node-select').setAttribute('aria-current', 'false');
    button.closest('.node-item').classList.add('active');
    button.setAttribute('aria-current', 'page');
    render({ keepSidebar: true });
  }
});

document.addEventListener('input', (event) => {
  if (event.target.id === 'common-search') { commonSearch = event.target.value; renderCommonList(); }
  if (event.target.id === 'search' && data) {
    $('#category-list').scrollTop = 0;
    renderSidebar();
  }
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
    if (!imported.prompts.length && !imported.categories?.length && !imported.commonContents?.length) throw new Error('文件中没有可导入的分类、提示词或常用内容');
    if (data.prompts.length + imported.prompts.length > 10000) throw new Error('导入后提示词不能超过 10000 条');
    openModal(`<h2>导入工作空间内容？</h2><p>将追加 ${imported.prompts.length} 条提示词、${imported.commonContents?.length || 0} 条常用内容。同名分类会合并；名称和正文都相同的常用内容会跳过，其余追加，原有内容保留。</p>`, () => {
      const nextCategories = [...new Set([...categories(), ...categoryNames(imported)])];
      if (nextCategories.length > 1000) throw new Error('分类数量超过上限');
      // Validate the full merge before mutating either nodes or the library.
      const nextContents = mergeCommonContents(commonContents(), imported.commonContents || [], id);
      const importedNodes = copyImportedNodes(imported.prompts, id);
      data.prompts.push(...importedNodes);
      data.categories = nextCategories;
      data.categoryOrder = [...new Set([...categoryGroups(), ...(imported.categoryOrder || [])])];
      if (data.commonContents !== undefined || imported.commonContents !== undefined) data.commonContents = nextContents;
      if (importedNodes.length) { nodeId = importedNodes[0].id; view = preferredView; workspaceView = 'prompts'; revealNode(nodeId); }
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
    if ($('#dialog').open) {
      if (originalForm !== undefined && !$('#discard-dialog').open && !$('#dialog-submit').disabled) {
        $('#dialog-form').requestSubmit();
      }
      return;
    }
    save();
  }
});
window.addEventListener('beforeunload', (event) => {
  if (($('#dialog').open && hasModalChanges()) || [storeDraft, guideDraft].some((entry) => entry.dirty || entry.saving)) { event.preventDefault(); event.returnValue = ''; }
});
// 仅在自动更新时临时记录当前位置，不保存正文，也不改变手动刷新时的启动页。
const resume = history.state?.workspaceReload;
if (resume) {
  history.replaceState(null, '');
  ({ workspaceView, nodeId, view, guideView, commonSearch } = resume);
  $('#search').value = resume.search;
}

// 保存失败、弹窗填写或拖拽时暂缓更新。下次版本检查会再次询问。
window.addEventListener('prompt-studio-reload', event => {
  const busy = [storeDraft, guideDraft].some(entry => entry.dirty || entry.saving || entry.loading || entry.conflict);
  if (busy || $('.inline-name') || $('#dialog').open || $('#import-file').files.length || $('.dragging')) {
    event.preventDefault();
    return;
  }
  history.replaceState({ workspaceReload: {
    workspaceView, nodeId, view, guideView, commonSearch, search: $('#search').value,
  } }, '');
});

initSidebarResize();
$('[data-action="new-category"]').innerHTML = icon('plus');
$('#search-icon').innerHTML = icon('search');
$('#guide-icon').innerHTML = icon('document');
$('#library-icon').innerHTML = icon('copy');
load();
loadResource(guideDraft);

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
  input.className = 'inline-name';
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
    if (document.activeElement === document.body) tab.focus();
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

function initSortableList(strip, { selector, handle, key, axis, commit, restore }) {
  const coordinate = axis === 'x' ? 'clientX' : 'clientY';
  const start = axis === 'x' ? 'left' : 'top';
  const end = axis === 'x' ? 'right' : 'bottom';
  const size = axis === 'x' ? 'width' : 'height';
  const scroll = axis === 'x' ? 'scrollLeft' : 'scrollTop';
  let drag = null, frame = 0;
  const controller = new AbortController();
  const options = { signal: controller.signal };
  const reorder = () => {
    const before = [...strip.querySelectorAll(selector)].find((tab) => {
      const bounds = tab.getBoundingClientRect();
      return tab !== drag.tab && drag.x < bounds[start] + bounds[size] / 2;
    });
    strip.insertBefore(drag.tab, before || null);
  };
  const tick = () => {
    if (!drag?.active) return;
    const bounds = strip.getBoundingClientRect();
    const edge = Math.min(28, bounds[size] / 3);
    const speed = drag.x < bounds[start] + edge ? -6 : drag.x > bounds[end] - edge ? 6 : 0;
    if (speed) { strip[scroll] += speed; reorder(); }
    frame = requestAnimationFrame(tick);
  };
  const finish = (shouldCommit) => {
    if (!drag) return;
    const { active, pointerId, tab } = drag;
    drag = null;
    cancelAnimationFrame(frame);
    tab.classList.remove('dragging');
    if (strip.hasPointerCapture(pointerId)) strip.releasePointerCapture(pointerId);
    if (!active) return;
    // A completed drag must not activate the tab under the release point.
    const suppressClick = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
    document.addEventListener('click', suppressClick, { capture: true, once: true });
    setTimeout(() => document.removeEventListener('click', suppressClick, true), 0);
    if (!shouldCommit) return restore();
    commit([...strip.querySelectorAll(selector)].map(item => item.dataset[key]));
  };
  strip.addEventListener('pointerdown', (event) => {
    if (handle && !event.target.closest(handle)) return;
    const tab = event.target.closest(selector);
    if (!tab || event.button !== 0 || !event.isPrimary || strip.querySelectorAll(selector).length < 2) return;
    drag = { tab, pointerId: event.pointerId, startX: event[coordinate], x: event[coordinate], active: false };
  }, options);
  strip.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.x = event[coordinate];
    if (!drag.active) {
      if (Math.abs(drag.x - drag.startX) < 5) return;
      drag.active = true;
      strip.setPointerCapture(event.pointerId);
      drag.tab.classList.add('dragging');
      frame = requestAnimationFrame(tick);
    }
    event.preventDefault();
    reorder();
  }, options);
  strip.addEventListener('pointerup', (event) => {
    if (drag?.pointerId !== event.pointerId) return;
    finish(true);
  }, options);
  strip.addEventListener('pointercancel', (event) => {
    if (drag?.pointerId === event.pointerId) finish(false);
  }, options);
  strip.addEventListener('lostpointercapture', () => finish(false), options);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && drag) { event.preventDefault(); finish(false); }
  }, options);
  strip.addEventListener('pointerleave', () => { if (drag && !drag.active) drag = null; }, options);
  return () => {
    cancelAnimationFrame(frame);
    controller.abort();
    if (drag && strip.hasPointerCapture(drag.pointerId)) strip.releasePointerCapture(drag.pointerId);
    drag = null;
  };
}


// 两个分隔条共享输入与存储逻辑。只在用户操作时修改偏好，窗口缩小时仅限制显示值。
function bindDivider(divider, { key, initial, min, max, step, measure, paint }) {
  let preferred = initial;
  try {
    const saved = Number(localStorage.getItem(key));
    if (saved >= min && saved <= max) preferred = saved;
  } catch { /* 禁用本地存储时使用默认尺寸。 */ }

  let range, current, drag;
  const clamp = value => Math.max(range.lower, Math.min(range.upper, value));
  function apply() {
    range = measure();
    if (!range) return;
    current = clamp(preferred);
    paint(current);
    divider.setAttribute('aria-valuemin', Math.round(range.lower));
    divider.setAttribute('aria-valuemax', Math.round(range.upper));
    divider.setAttribute('aria-valuenow', Math.round(current));
  }
  function persist() {
    try { localStorage.setItem(key, String(preferred)); }
    catch { /* 当前窗口仍可调整尺寸。 */ }
  }
  divider.addEventListener('pointerdown', event => {
    if (!range || drag || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    drag = { id: event.pointerId, x: event.clientX, value: current };
    divider.setPointerCapture(event.pointerId);
    divider.classList.add('dragging');
  });
  divider.addEventListener('pointermove', event => {
    if (!range || drag?.id !== event.pointerId || !divider.hasPointerCapture(event.pointerId)) return;
    preferred = clamp(drag.value + (event.clientX - drag.x) * range.unitsPerPixel);
    apply();
  });
  function finish(event) {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    divider.classList.remove('dragging');
    persist();
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    divider.addEventListener(type, finish);
  }
  divider.addEventListener('dblclick', () => {
    preferred = initial;
    apply();
    persist();
  });
  divider.addEventListener('keydown', event => {
    if (!range || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Home') preferred = range.lower;
    else if (event.key === 'End') preferred = range.upper;
    else preferred = clamp(current + (event.key === 'ArrowRight' ? step : -step));
    apply();
    persist();
  });
  apply();
  return apply;
}

function initSidebarResize() {
  const workspace = $('.workspace');
  const apply = bindDivider($('#sidebar-divider'), {
    key: 'prompt-category-sidebar-width', initial: 240, min: 180, max: 480, step: 10,
    measure: () => ({ lower: 180, upper: Math.max(180, Math.min(480, window.innerWidth - 360)), unitsPerPixel: 1 }),
    paint: width => workspace.style.setProperty('--sidebar-width', `${width}px`),
  });
  window.addEventListener('resize', apply);
}

function initEditorResize() {
  const layout = $('.editor-layout');
  const editorMin = 300, variablesMin = 240, dividerWidth = 12;
  const apply = bindDivider($('#editor-divider'), {
    key: 'prompt-category-editor-ratio', initial: 72, min: 35, max: 85, step: 2,
    measure() {
      const width = layout.clientWidth - dividerWidth;
      const stacked = width < editorMin + variablesMin;
      layout.classList.toggle('stacked', stacked);
      if (stacked) {
        layout.style.removeProperty('grid-template-columns');
        return null;
      }
      return {
        lower: Math.max(35, editorMin / width * 100),
        upper: Math.min(85, 100 - variablesMin / width * 100),
        unitsPerPixel: 100 / width,
      };
    },
    paint(ratio) {
      layout.style.gridTemplateColumns = `minmax(0, ${ratio}fr) ${dividerWidth}px minmax(0, ${100 - ratio}fr)`;
    },
  });
  editorResizeObserver = new ResizeObserver(apply);
  editorResizeObserver.observe(layout);
}
