import { initDisplayScale } from '/display-scale.mjs';
import { validateStore, migrateStore, projectData, projectPrompt, resolvePrompt } from '/schema.mjs';
import { createPreviewDraft, previewMemory, variablePreferences, previewRows, setPreviewSelection, selectedPreviewText, missingPreviewVariables, templateVariables } from '/preview.mjs';
import { MAX_COMMON_CONTENTS, MAX_CONTENT_ITEMS, contentItems, validateCommonContents, mergeCommonContents } from '/common-content-store.mjs';
import { categoryName, categoryNames, renameCategory, removeCategory, moveCategoryInto } from '/category-store.mjs';
import { isIndexNode, indexNodes, nodeAncestors, nodeRows, subtreeIds, moveNode, removeNode, referencingIndexes, copyImportedNodes } from '/node-store.mjs';

const $ = (selector) => document.querySelector(selector);
const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const paths = {
  book: '<path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  edit: '<path d="m14 5 5 5M4 20l5-1L20 8a2 2 0 0 0-5-5L4 14v6Z"/>',
  more: '<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></g>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  move: '<path d="M3 8V5a1 1 0 0 1 1-1h6l2 3h8a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-2M2 13h12m-4-4 4 4-4 4"/>',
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
const preferences = variablePreferences();
const lineMemory = previewMemory();
const previewDrafts = new Map();

// 改指向后，同名变量和相同行也可能用于完全不同的任务。
function previewKey({ id, targetId }) {
  return targetId ? JSON.stringify([id, targetId]) : id;
}

function previewDraft(owner) {
  let draft = previewDrafts.get(owner.id);
  if (!draft || draft.targetId !== owner.targetId) {
    draft = createPreviewDraft(previewKey(owner), preferences, lineMemory);
    draft.targetId = owner.targetId;
    previewDrafts.set(owner.id, draft);
  }
  return draft;
}

const storeDraft = { revision: '', dirty: false, editVersion: 0, saving: false, conflict: false, failure: '', loaded: false, loading: false };
let principlesEditor;
let workspaceView = 'prompts';
let commonSearch = '';
const commonContents = () => data?.commonContents || [];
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

let indexPreview;
const prompt = () => indexPreview?.owner ?? data?.prompts.find(item => item.id === nodeId);
const paneId = name => indexPreview ? 'index-' + name : name;
const pane = selector => indexPreview
  ? $('#index-pane').querySelector(selector.startsWith('#') ? '#' + paneId(selector.slice(1)) : selector)
  : $(selector);

function ensureSelection() {
  if (!data) return;
  const current = prompt();
  const editable = entry => entry && entry.isPrompt !== false && !isIndexNode(entry);
  if (editable(current)) return;
  // 索引只通过弹窗打开，不能作为可编辑的主区正文。
  const rows = nodeRows(data.prompts).rows;
  const first = current || data.prompts[0];
  const branch = first && subtreeIds(data.prompts, first.id);
  const next = (branch && rows.find(({ entry }) => branch.has(entry.id) && editable(entry))?.entry)
    || rows.find(({ entry }) => editable(entry))?.entry;
  if (next && first?.isPrompt === false && workspaceView === 'prompts') revealNode(next.id);
  nodeId = next?.id;
  view = preferredView;
}

function notify(message) {
  $('#toast').textContent = message;
  $('#toast').classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('visible'), 2800);
}

function unsavedState() {
  const previews = [...previewDrafts].filter(([, draft]) => draft.pending || draft.warning);
  const unsaved = previews.length > 0 || storeDraft.dirty || storeDraft.saving ||
    storeDraft.conflict || principlesEditor?.dirty || principlesEditor?.saving;
  return { previews, unsaved };
}

function showPreviewDraft(id) {
  const entry = data.prompts.find(item => item.id === id);
  if (entry?.targetId) return openIndexPreview(entry);
  nodeId = id;
  workspaceView = 'prompts';
  view = 'preview';
  render();
}

function discardPreviewDraft(id) {
  const draft = previewDrafts.get(id);
  const name = data.prompts.find(p => p.id === id)?.name || id;
  openModal(`<h2>放弃“${escape(name)}”的本页预览修改？</h2><p>将重新读取已保存的变量和行选择。其他提示词不受影响。</p>`, () => {
    draft.restore();
    previewOwner = null;
    render({ keepSidebar: true });
  }, '放弃本页修改', true);
}

function updateSaveFeedback() {
  const { failure, saving, dirty, loading, loaded, conflict } = storeDraft;
  $('#save-status').textContent = failure ? (loaded ? '保存失败' : '加载失败') : saving ? '正在保存…' : dirty ? '等待保存…' : loading ? '正在加载…' : '所有更改已保存';
  $('#save-status').className = failure ? 'failed' : dirty || saving || loading ? '' : 'saved';
  if (!failure && !saving && !dirty && !loading && principlesEditor?.dirty) {
    $('#save-status').textContent = principlesEditor.saving ? '正在保存工作台理念…' : '工作台理念未保存';
    $('#save-status').className = '';
  }
  const { previews } = unsavedState();
  const warnings = previews.filter(([, draft]) => draft.warning);
  if (previews.length && !failure) {
    $('#save-status').textContent = warnings.length ? '预览修改未保存' : '正在保存预览…';
    $('#save-status').className = warnings.length ? 'failed' : '';
  }
  const messages = failure ? [escape(failure)] : [];
  for (const [id, draft] of warnings) {
    const name = data.prompts.find(item => item.id === id)?.name || id;
    if (indexPreview && indexPreview.owner.id !== id) continue;
    const current = view === 'preview' && (indexPreview ? indexPreview.owner.id === id : workspaceView === 'prompts' && nodeId === id);
    const action = (type, label) => `<button class="quiet quiet-inline" data-preview-${type}="${escape(id)}">${label}</button>`;
    const controls = current
      ? action('retry', '重试保存') + ' ' + action('discard', '放弃本页修改')
      : action('open', '返回预览');
    messages.push(`<div>「${escape(name)}」${escape(draft.warning)} ${draft.pending ? '' : controls}</div>`);
  }
  $('#error-banner').innerHTML = messages.join('');
  $('#error-banner').hidden = !messages.length;
  $('#retry-save').textContent = loaded ? '重试保存' : '重试加载';
  $('#retry-save').hidden = !failure || conflict || (loaded && !dirty);
  $('#reload-data').hidden = !conflict;
}

async function request(options = {}, url = '/api/store') {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10000) });
  const result = await response.json();
  if (!response.ok) {
    const failure = new Error(result.error || '请求失败');
    failure.status = response.status;
    throw failure;
  }
  return result;
}

// 保存期间的新修改留到下一次写入，避免用旧快照覆盖。
async function save() {
  clearTimeout(saveTimer);
  if (!storeDraft.dirty || storeDraft.saving || storeDraft.conflict || !storeDraft.loaded) return;
  storeDraft.saving = true;
  const snapshotVersion = storeDraft.editVersion;
  updateSaveFeedback();
  let succeeded = false;
  try {
    const snapshot = projectData(data);
    const result = await request({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: snapshot, revision: storeDraft.revision }) });
    storeDraft.revision = result.revision;
    storeDraft.dirty = storeDraft.editVersion !== snapshotVersion;
    // 目标删除变量后，同步清除已落盘的无效覆盖，避免下次编辑时恢复。
    if (!storeDraft.dirty) {
      for (const [i, item] of data.prompts.entries()) {
        if (item.targetId) item.variableValues = snapshot.prompts[i].variableValues;
      }
    }
    storeDraft.failure = '';
    succeeded = true;
  } catch (failure) {
    storeDraft.conflict = failure.status === 409;
    storeDraft.failure = storeDraft.conflict ? failure.message : `${failure.message} 请重试保存，或导出 JSON 保留当前草稿。`;
  } finally {
    storeDraft.saving = false;
    updateSaveFeedback();
    if (storeDraft.dirty && succeeded) {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 150);
    }
  }
}

function changed(renderAll = true) {
  storeDraft.dirty = true;
  storeDraft.editVersion++;
  updateSaveFeedback();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 600);
  if (renderAll) render();
}

function installStore(result) {
  data = validateStore(result.data);
  storeDraft.revision = result.revision;
  storeDraft.dirty = false;
  storeDraft.conflict = false;
  storeDraft.failure = '';
  storeDraft.loaded = true;
  // 旧项目首次打开时先迁入浏览器，再通过原有版本校验清理文件。
  const migration = preferences.migrate(data.prompts);
  if (migration.found && migration.saved) changed(false);
  if (!migration.saved) notify('浏览器无法保存旧偏好，暂未自动清理项目文件');
}

// 轮询提示可能已经过期，复制时也直接核实文件。请求返回后再次检查草稿和版本。
async function refreshStore(picker) {
  const { revision } = storeDraft;
  const result = await request();
  if (picker && (picker !== modalSubmit || !$('#dialog').open)) return false;
  if (result.revision === storeDraft.revision) return true;
  if (revision !== storeDraft.revision || storeDraft.loading || storeDraft.saving) return false;
  if (storeDraft.dirty || storeDraft.conflict) {
    storeDraft.conflict = true;
    storeDraft.failure = '文件已在别处修改。请先导出当前草稿，再重新加载并合并修改。';
    updateSaveFeedback();
    return false;
  }
  if ($('.inline-name') || ($('#dialog').open && !picker) || $('#import-file').files.length || $('.dragging')) return false;
  if (indexPreview) {
    const entry = result.data.prompts.find(item => item.id === indexPreview.owner.id);
    const latest = entry?.targetId && resolvePrompt(entry, result.data.prompts);
    installStore(result);
    indexPreview.refresh = true;
    if (!latest) {
      $('#index-preview').close();
      notify('索引已在别处删除或变更');
      return false;
    }
    if (JSON.stringify(latest) === JSON.stringify(indexPreview.owner) &&
        JSON.stringify(entry.variableValues || {}) === JSON.stringify(indexPreview.overrides)) return true;
    indexPreview.owner = latest;
    renderIndexPreview();
    notify('索引或原提示词已更新，请核对后再复制');
    return false;
  }
  const current = prompt();
  const next = result.data.prompts.find(item => item.id === nodeId);
  const same = current && next && JSON.stringify(current) === JSON.stringify(next);
  if (same) result.data.prompts[result.data.prompts.indexOf(next)] = current;
  const libraryChanged = JSON.stringify(data.commonContents) !== JSON.stringify(result.data.commonContents);
  installStore(result);
  updateSaveFeedback();
  if (workspaceView !== 'prompts' || same) {
    // 无关更新不重建当前输入区，保留选区、滚动位置和输入焦点。
    renderSidebar();
    if (workspaceView === 'prompts') updateBreadcrumb();
    if (workspaceView === 'library' && libraryChanged) renderCommonList();
    return true;
  }
  if (next && current && rememberEditorPosition) {
    rememberEditorPosition();
    positions.set(next, positions.get(current));
  }
  render();
  notify('提示词已在别处更新，请核对后再复制');
  return false;
}

let refreshing = false;
window.addEventListener('prompt-store-version', async ({ detail }) => {
  if (!storeDraft.loaded || detail === storeDraft.revision || refreshing || storeDraft.loading ||
      storeDraft.saving || storeDraft.conflict) return;
  refreshing = true;
  try {
    await refreshStore();
  } catch {
    // 文件可能正在替换，下次轮询重试。复制时单独反馈读取失败。
  } finally {
    refreshing = false;
  }
});

async function load() {
  if (storeDraft.loading || storeDraft.saving) return;
  storeDraft.loading = true;
  updateSaveFeedback();
  try {
    const result = await request();
    installStore(result);
  } catch (failure) {
    storeDraft.failure = failure.message;
  } finally {
    storeDraft.loading = false;
    updateSaveFeedback();
    render();
  }
}

function setCategoryClosed(group, closed, folded = collapsedCategories) {
  const name = group.dataset.category;
  if (closed) folded.add(name);
  else folded.delete(name);
  group.querySelector('.category-items').hidden = closed;
  group.querySelector('.category-heading').setAttribute('aria-expanded', String(!closed));
}

function setBranchClosed(button, row, closed, folded = collapsedNodes) {
  const id = row.dataset.nodeId;
  if (closed) folded.add(id);
  else folded.delete(id);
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
  const kind = entry.categoryTarget ? '目录索引' : entry.targetId ? '索引' : '提示词';
  const selection = groupOnly ? `aria-expanded="${expanded}"` : `aria-current="${active ? 'page' : 'false'}"`;
  const toggle = childCount
    ? `<button class="node-toggle" aria-label="${expanded ? '收起' : '展开'}子提示词：${name}" aria-expanded="${expanded}">${icon('right')}</button>`
    : '<span class="node-toggle-spacer" aria-hidden="true"></span>';
  const count = childCount ? `<small aria-label="${groupOnly ? '分组，' : ''}${childCount} 条子提示词">${childCount}</small>` : '';
  const clickHint = entry.targetId ? '索引，点击预览' : entry.categoryTarget ? `目录索引，跳到${escape(entry.categoryTarget)}` : (groupOnly ? '点击展开或收起' : '点击打开正文') + '，双击重命名';
  return `<div class="node-item node-depth-${Math.min(depth, 4)} ${active ? 'active' : ''} ${search && !matched ? 'search-ancestor' : ''}"
    data-depth="${depth}" ${hidden ? 'hidden' : ''} data-node-id="${key}">
    ${toggle}
    <button class="node-select" data-node-id="${key}" title="${name}（第 ${depth + 1} 层）· ${clickHint}" ${entry.targetId ? 'aria-haspopup="dialog"' : ''} ${selection}>
      <span class="node-copy"><strong>${name}</strong>${isIndexNode(entry) ? '<span class="index-mark" aria-label="' + kind + '">↗</span>' : ''}${count}</span>
    </button>
    ${rowMoreButton(name)}
    <div class="node-actions row-actions">
      ${isIndexNode(entry) ? '' : iconButton('sidebar-new-child', `新建子提示词：${name}`, 'plus')}
      ${iconButton('sidebar-edit-node', `编辑${kind}：${name}`, 'edit')}
      ${iconButton('sidebar-delete-node', `删除${kind}：${name}`, 'trash')}
    </div>
  </div>`;
}

function renderSidebar() {
  cleanupNodeDrag?.();
  cleanupCategoryDrag?.();
  if (!data) { $('#category-list').innerHTML = ''; return; }
  const list = $('#category-list'), scroll = list.scrollTop;
  const search = $('#search').value.trim().toLocaleLowerCase();
  const { rows } = nodeRows(data.prompts, { search });
  // 搜索中的展开和折叠只影响本次结果，不写回原树。
  const foldedCategories = search ? new Set() : collapsedCategories;
  const foldedNodes = search ? new Set() : collapsedNodes;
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
    // 搜索数量只计算可打开的结果，排除纯分组和路径上的祖先。
    const count = entries.filter(row => search ? row.matched && row.entry.isPrompt !== false : row.depth === 0).length;
    const closed = !search && collapsedCategories.has(name);
    const title = escape(name || '未分类');
    const actions = iconButton('category-new-node', `新建提示词：${title}`, 'plus')
      + (name && entries.length && namedCategories.length > 1 ? iconButton('move-category', `移入其他分类：${title}`, 'move') : '')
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
      if (group.querySelector('.inline-name')) return;
      setCategoryClosed(group, !foldedCategories.has(group.dataset.category), foldedCategories);
      if (!search) saveCollapsedCategories();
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
    else if (button.dataset.action === 'move-category') moveGroup(group.dataset.category);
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
    const row = button.closest('.node-item');
    const closing = !foldedNodes.has(row.dataset.nodeId);
    setBranchClosed(row.querySelector('.node-toggle'), row, closing, foldedNodes);
    // 行按深度优先排列。遇到已折叠的下级，保留它自己的折叠状态。
    const depth = Number(row.dataset.depth);
    let hiddenBelow = closing ? depth : Infinity;
    for (let next = row.nextElementSibling; next; next = next.nextElementSibling) {
      if (!next.matches('.node-item')) continue;
      const level = Number(next.dataset.depth);
      if (level <= depth) break;
      if (level <= hiddenBelow) hiddenBelow = foldedNodes.has(next.dataset.nodeId) ? level : Infinity;
      const hidden = level > hiddenBelow;
      if (next.hidden !== hidden) next.hidden = hidden;
    }
    if (!search) saveCollapsedNodes();
    syncTreeToggle();
  }));
  initNodeDrag(list);
  // 搜索时只展示部分分类，不能用筛选结果覆盖完整顺序。
  if (search) return;
  cleanupCategoryDrag = initSortableList(list, {
    selector: '.category-group', handle: '.category-heading', key: 'category', axis: 'y', restore: renderSidebar,
    dropInside: moveGroup,
    commit: (names) => {
      if (names.some((name, index) => name !== categoryGroups()[index])) {
        data.categoryOrder = names;
        changed(false);
      }
      renderSidebar();
    },
  });
}

$('#category-list').addEventListener('click', event => {
  // 行边缘、间隙和圆点复用名称按钮的行为，保留分组折叠和独立操作。
  if (event.target.matches('.node-item, .node-toggle-spacer')) {
    event.target.closest('.node-item').querySelector('.node-select').click();
    return;
  }
  // 窄行复用同一组操作。焦点离开本行或按 Esc 时收起，避免覆盖其他标题。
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
    if (view === 'json') $('#resolved-preview').textContent = promptJson(prompt());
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
    if (data.prompts.some(entry => entry.categoryTarget === next)) afterPointerClick(renderSidebar);
  });
}

function moveGroup(source, destination) {
  let moved;
  const options = categoryGroups().filter(name => name && name !== source).map(name =>
    `<option value="${escape(name)}" ${name === destination ? 'selected' : ''}>${escape(name)}</option>`
  ).join('');
  openModal(`<h2>移入其他分类</h2>
    <label>目标分类<select name="destination" required autofocus>
      <option value="" disabled ${destination ? '' : 'selected'}>请选择分类</option>${options}
    </select></label>
    <p>“${escape(source)}”将成为目标分类下的首个分组，全部内容及原有层级一同移入。</p>`, form => {
    moved = moveCategoryInto(data, source, form.get('destination'), id());
    collapsedCategories.delete(source);
    revealNode(moved.id);
    $('#search').value = '';
    changed();
  }, '确认移入');
  // 窄屏下原生对话框会收起侧栏，关闭后回到本次操作的分组或原分类。
  $('#dialog').addEventListener('close', () => {
    openSidebar();
    const button = moved
      ? $(`.node-select[data-node-id="${moved.id}"]`)
      : $(`.category-group[data-category="${CSS.escape(source)}"] .category-heading`);
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: 'nearest' });
  }, { once: true });
}

function deleteGroup(name) {
  const count = data.prompts.filter(entry => categoryName(entry) === name).length;
  const links = data.prompts.filter(entry => entry.categoryTarget === name);
  openModal(`<h2>删除分类“${escape(name)}”？</h2><p>其中 ${count} 条提示词将移到“未分类”，原有层级会保留。${links.length ? `另有 ${links.length} 个目录索引指向此分类，确认后会一并删除。` : ''}</p>`, () => {
    removeCategory(data, name);
    collapsedCategories.delete(name);
    if (count) collapsedCategories.delete('');
    saveCollapsedCategories();
    changed();
  }, links.length ? '删除分类及关联索引' : '仅删除分类', Boolean(links.length));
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
      if (!isIndexNode(item) && fraction >= .25 && fraction <= .75) {
        card.classList.add('drop-inside');
        drag.destination.parentId = item.id;
      } else {
        const before = fraction < .5;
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
      if (Math.abs(drag.y - drag.startY) < 10) return;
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
  if (indexPreview) return renderIndexPreview();
  rememberEditorPosition?.();
  rememberEditorPosition = null;
  ensureSelection();
  updateSaveFeedback();
  if (workspaceView !== 'prompts' || view !== 'preview' || previewOwner !== prompt()) {
    previewGroups = [];
    previewOwner = null;
  }
  editorResizeObserver?.disconnect();
  variableResizeObserver?.disconnect();
  if (!keepSidebar) renderSidebar();
  for (const entry of document.querySelectorAll('.tool-entry')) {
    entry.setAttribute('aria-current', entry.dataset.action === `open-${workspaceView}` ? 'page' : 'false');
  }
  $('#breadcrumb').removeAttribute('title');
  if (workspaceView === 'principles') { renderPrinciples(); return; }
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
  renderEditor($('#main-content'));
  restoreEditorPosition(n, view);
}

// 复用编辑器的预览能力，保留弹窗下方的活动页面、滚动位置和逐行勾选。
function openIndexPreview(entry) {
  if (indexPreview) return;
  const dialog = $('#index-preview');
  const sidebarOpen = $('#sidebar').matches(':popover-open');
  const scroll = $('#category-list').scrollTop;
  const previous = { background: prompt(), view, previewOwner, previewGroups, reusedVariables, variableResizeObserver, editorResizeObserver };
  indexPreview = { owner: resolvePrompt(entry, data.prompts) };
  variableResizeObserver = editorResizeObserver = null;
  view = 'preview';
  $('#index-pane').before($('#error-banner'));
  dialog.append($('#toast'));
  dialog.addEventListener('close', () => {
    const refresh = indexPreview.refresh;
    if (refresh && previous.background && rememberEditorPosition) {
      rememberEditorPosition();
      const next = data.prompts.find(item => item.id === nodeId);
      if (next) positions.set(next, positions.get(previous.background));
    }
    editorResizeObserver?.disconnect();
    variableResizeObserver?.disconnect();
    $('#index-pane').replaceChildren();
    $('#main-content').before($('#error-banner'));
    document.body.append($('#toast'));
    indexPreview = null;
    ({ view, previewOwner, previewGroups, reusedVariables, variableResizeObserver, editorResizeObserver } = previous);
    if (refresh) render();
    else updateSaveFeedback();
    if (sidebarOpen && $('#sidebar').hasAttribute('popover')) {
      openSidebar();
      $('#category-list').scrollTop = scroll;
      const trigger = [...document.querySelectorAll('.node-select')].find(button => button.dataset.nodeId === entry.id);
      trigger?.focus({ preventScroll: true });
    }
  }, { once: true });
  dialog.showModal();
  renderIndexPreview();
}

function renderIndexPreview() {
  const owner = indexPreview.owner;
  $('#index-title').textContent = `${owner.name} ↗ ${owner.targetName}`;
  indexPreview.overrides = data.prompts.find(p => p.id === owner.id).variableValues || {};
  previewGroups = [];
  previewOwner = null;
  editorResizeObserver?.disconnect();
  renderEditor($('#index-pane'));
  updateSaveFeedback();
}

function renderEditor(host) {
  host.innerHTML = `<section class="prompt-workspace prompt-pane"><div class="editor-layout"><section class="editor-card"></section><div id="${paneId('editor-divider')}" class="pane-divider" role="separator" tabindex="0" aria-label="调整正文与变量区域宽度" aria-orientation="vertical" aria-valuemin="35" aria-valuemax="85" title="拖拽调整宽度，双击恢复默认"></div><aside class="inspector"><div class="variables-heading"><h3>${icon('variable')}变量</h3><div class="variable-actions"><button class="quiet" data-action="clear-variables">清空变量</button>${view === 'preview' ? '<button class="quiet" data-action="restore-variables" title="重新使用编辑时填写的变量值">恢复默认值</button>' : ''}</div></div><div id="${paneId('variables')}"></div></aside></div></section>`;
  initEditorResize();
  renderPromptBody();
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

function editorToolbar(mode) {
  if (indexPreview) return `<div class="editor-toolbar"><span>预览</span><button class="button button-compact" data-action="copy"></button></div>`;
  const tabs = [['edit', 'view-edit', '编辑'], ['preview', 'preview', '预览'], ['json', 'view-json', 'JSON']];
  const buttons = tabs.map(([key, action, label]) =>
    `<button data-action="${action}" class="${mode === key ? 'active' : ''}">${label}</button>`
  ).join('');
  const copyLabel = { edit: '复制提示词', preview: '复制完整提示词', json: '复制 JSON' };
  const actions = `<button class="button button-compact" data-action="copy">${icon('copy')}${copyLabel[mode]}</button>`;
  return `<div class="editor-toolbar"><div class="segmented">${buttons}</div>${actions}</div>`;
}

function renderPromptBody() {
  const p = prompt();
  pane('.editor-card').innerHTML = `${editorToolbar(view)}${view === 'edit' ? `<textarea autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" id="prompt-content" aria-label="提示词正文" maxlength="100000" placeholder="写下提示词正文。用 {{变量名}} 标记可替换的内容。">${escape(p.content)}</textarea>` : `<pre class="code-preview ${view === 'preview' ? 'text-preview' : 'json-preview'}" id="${paneId('resolved-preview')}">${escape(view === 'preview' ? '' : promptJson(p))}</pre>`}<div class="editor-bottom"><span><span id="char-count">${p.content.length}</span> 字符</span></div>`;
  if (view === 'preview') {
    if (previewOwner !== p) {
      previewOwner = p;
      reusedVariables = new Set(Object.keys(activeValues(p)));
    }
    pane('.editor-bottom').innerHTML = `<span id="${paneId('line-count')}" aria-live="polite"></span><button class="quiet quiet-inline" id="${paneId('restore-lines')}">全部选中</button>`;
    pane('#restore-lines').onclick = () => {
      for (const line of previewGroups.flat()) line.excluded = false;
      renderPreview();
    };
    renderPreview();
  }
  renderVariables();
}

function promptJson(owner) {
  return JSON.stringify(projectPrompt(owner), null, 2);
}

function variableNames() {
  return templateVariables(prompt()?.content || '');
}

// JSON 视图沿用编辑值。预览只保存改过的变量，显式空串也要覆盖编辑值。
function activeValues(owner) {
  return view === 'preview' ? previewDraft(owner).values : owner.variableValues || {};
}

function savePreference(owner, field, values) {
  if (!preferences.write(owner.id, field, values)) notify('浏览器无法保存变量偏好，本次更改仅在当前页面有效');
}

function variableValue(name, owner = prompt()) {
  const values = activeValues(owner);
  if (Object.hasOwn(values, name)) return values[name];
  const defaults = owner.variableValues || {};
  return Object.hasOwn(defaults, name) ? defaults[name] : '';
}

function hasVariableValues(owner) {
  return Object.values(activeValues(owner)).some(Boolean) ||
    (view === 'preview' && Object.keys(owner.variableValues || {}).some(name => variableValue(name, owner)));
}

function syncVariableActions(owner, name) {
  pane('[data-action="clear-variables"]').disabled = !hasVariableValues(owner);
  // 主动清空也属于预览设置，即使所有值都为空，仍可恢复默认值。
  const restore = pane('[data-action="restore-variables"]');
  if (!restore) return;
  const overrides = activeValues(owner);
  restore.disabled = !Object.keys(overrides).length;
  for (const field of pane('#variables').querySelectorAll('textarea')) {
    const key = field.dataset.variable;
    if (name !== undefined && name !== key) continue;
    const variable = field.closest('.variable');
    const button = variable.querySelector('[data-restore-variable]');
    const custom = Object.hasOwn(overrides, key);
    if (button) button.disabled = !custom;
    const source = variable.querySelector('.variable-source');
    const label = custom && !overrides[key].trim() ? '自定义空值' : '自定义值';
    const fallback = indexPreview
      ? (Object.hasOwn(indexPreview.overrides, key) ? '索引默认值' : '继承原提示词') : '';
    source.textContent = custom ? (reusedVariables.has(key) ? '沿用上次' + label : label) : fallback;
  }
}

// 单项填写和批量操作都原地刷新，保留输入焦点、滚动位置和文本框高度。
function updateVariables(owner, values, name, replaced) {
  if (view === 'preview') {
    previewDraft(owner).values = values;
    if (name === undefined) reusedVariables.clear();
    else reusedVariables.delete(name);
  } else {
    owner.variableValues = values;
    changed(false);
  }
  if (prompt() === owner && (indexPreview || workspaceView === 'prompts')) {
    for (const field of pane('#variables').querySelectorAll('textarea')) {
      if (name !== undefined && field.dataset.variable !== name) continue;
      const value = variableValue(field.dataset.variable, owner);
      if (field.value !== value) field.value = value;
    }
    syncVariableActions(owner, name);
    if (view === 'preview') renderPreview(replaced, true);
    if (view === 'json') pane('#resolved-preview').textContent = promptJson(owner);
  }
}

// 只删除指定的预览值，之后自动沿用编辑值。省略名称时恢复整个提示词。
function restoreVariables(name) {
  const current = prompt();
  if (view !== 'preview' || !current) return;
  const overrides = activeValues(current);
  const values = name === undefined ? {} : { ...overrides };
  if (name !== undefined) delete values[name];
  const restored = Object.keys(overrides).filter(key => !Object.hasOwn(values, key) &&
    overrides[key] !== (current.variableValues?.[key] ?? ''));
  updateVariables(current, values, name, new Set(restored));
}

function fillVariable(owner, name, value, replace = true) {
  updateVariables(owner, { ...activeValues(owner), [name]: value }, name, replace ? new Set([name]) : undefined);
}

function renderVariables() {
  variableResizeObserver?.disconnect();
  const names = variableNames();
  const showSingleRestore = view === 'preview' && names.length > 1;
  pane('#variables').innerHTML = names.length ? names.map((name, index) => `<div class="variable"><div class="variable-heading"><label for="${paneId('variable-')}${index}">{{${escape(name)}}}<span class="variable-source"></span></label><div class="variable-actions"><button type="button" class="quiet quiet-field" data-pick-variable="${escape(name)}" aria-label="为变量 ${escape(name)} 选择常用内容">选择常用内容</button>${showSingleRestore ? `<button type="button" class="quiet quiet-field" data-restore-variable="${escape(name)}" aria-label="恢复变量 ${escape(name)} 的默认值">恢复默认值</button>` : ''}</div></div><textarea autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" id="${paneId('variable-')}${index}" rows="4" maxlength="100000" data-variable="${escape(name)}" aria-label="变量 ${escape(name)}" placeholder="输入${escape(name)}">${escape(variableValue(name))}</textarea></div>`).join('') : '<p>正文中的 <code>{{变量名}}</code> 会自动显示在这里。</p>';
  const owner = prompt();
  syncVariableActions(owner);
  const heights = new WeakMap();
  // Ignore initial layout and width changes; only persist a changed field height.
  variableResizeObserver = new ResizeObserver((entries) => {
    let resized;
    for (const { target } of entries) {
      const height = target.offsetHeight;
      if (height === heights.get(target)) continue;
      heights.set(target, height);
      if (height < 96 || height > 10000) continue;
      resized ??= { ...preferences.read(owner.id, 'variableHeights') };
      resized[target.dataset.variable] = height;
    }
    if (resized) savePreference(owner, 'variableHeights', resized);
  });
  pane('#variables').querySelectorAll('textarea').forEach((field) => {
    const stored = preferences.read(owner.id, 'variableHeights');
    if (Object.hasOwn(stored, field.dataset.variable)) field.style.height = `${stored[field.dataset.variable]}px`;
    heights.set(field, field.offsetHeight);
    variableResizeObserver.observe(field);
  });
}

let reusedVariables = new Set();
let previewOwner;
let previewGroups = [];

function persistPreview(draft, keys, scopes, replaced) {
  const saving = draft.save(keys, scopes, replaced);
  updateSaveFeedback();
  return saving.then(updateSaveFeedback);
}

function previewLineHtml(line) {
  return line.parts.map(({ text, name, missing }) => {
    if (!name) return escape(text);
    return `<mark class="preview-variable${missing ? ' is-missing' : ''}" title="{{${escape(name)}}}">${escape(text)}</mark>`;
  }).join('');
}

function renderPreview(replaced, valuesChanged = false) {
  const preview = pane('#resolved-preview');
  const owner = prompt();
  // 进入预览时按指纹恢复；在预览内修改变量时沿用实时逐行匹配。
  const draft = previewDraft(owner);
  const saved = previewGroups.length ? undefined : draft.excluded;
  const scopes = new Map();
  previewGroups = previewRows(owner.content, name => variableValue(name, owner), previewGroups, saved, replaced, scopes);
  const lines = previewGroups.flat();
  let total = 0;
  const keys = new Set();
  preview.innerHTML = lines.map((line, index) => {
    if (!line.selectable) return '<span class="preview-gap" aria-hidden="true"></span>';
    total++;
    if (line.excluded) keys.add(line.key);
    return `<label class="preview-line"><input type="checkbox" data-line="${index}" aria-label="复制第 ${total} 行" ${line.excluded ? '' : 'checked'}><span>${previewLineHtml(line)}</span></label>`;
  }).join('');

  if (valuesChanged || keys.size !== draft.excluded.size || [...keys].some(key => !draft.excluded.has(key))) {
    persistPreview(draft, keys, scopes, replaced);
  }

  const updateSelection = () => {
    const excluded = keys.size;
    const count = total - excluded;
    pane('#line-count').textContent = `已选 ${count} / ${total} 行`;
    pane('#restore-lines').disabled = !excluded;
    const button = pane('[data-action="copy"]');
    button.disabled = !count;
    button.innerHTML = icon('copy') + (excluded ? '复制选中行' : '复制完整提示词');
  };
  preview.onchange = ({ target }) => {
    setPreviewSelection(previewGroups, lines[target.dataset.line], target.checked);
    for (const [index, line] of lines.entries()) {
      if (!line.selectable || keys.has(line.key) === line.excluded) continue;
      preview.children[index].querySelector('input').checked = !line.excluded;
      if (line.excluded) keys.add(line.key);
      else keys.delete(line.key);
    }
    persistPreview(draft, keys, scopes);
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
  $('#dialog-content').inert = false;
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

// 说明页只使用标题、列表、引用、段落和粗体，正文中的 HTML 按文本显示。
function principlesHtml(source) {
  const inline = text => escape(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  const blocks = [];
  let inList = false;
  for (const line of source.split(/\r?\n/)) {
    const item = /^[-*+]\s+(.+)/.exec(line);
    if (item) {
      if (!inList) blocks.push('<ul>');
      blocks.push(`<li>${inline(item[1])}</li>`);
      inList = true;
      continue;
    }
    if (inList) blocks.push('</ul>');
    inList = false;
    if (!line.trim()) continue;
    const heading = /^(#{1,6})\s+(.+)/.exec(line);
    if (heading) {
      const level = heading[1].length;
      blocks.push(`<h${level}>${inline(heading[2])}</h${level}>`);
    } else if (line.startsWith('> ')) {
      blocks.push(`<blockquote>${inline(line.slice(2))}</blockquote>`);
    } else {
      blocks.push(`<p>${inline(line)}</p>`);
    }
  }
  if (inList) blocks.push('</ul>');
  return blocks.join('');
}

async function renderPrinciples() {
  $('#breadcrumb').textContent = '工作台理念';
  const main = $('#main-content');
  // 保留正在编辑的节点，切换侧栏后仍能继续编辑、撤销或重试保存。
  if (principlesEditor?.dirty) {
    if (!principlesEditor.card.isConnected) main.replaceChildren(principlesEditor.card);
    return;
  }
  principlesEditor = null;
  const card = document.createElement('section');
  card.className = 'editor-card';
  card.setAttribute('aria-label', '工作台理念');
  card.innerHTML = '<div class="empty">正在读取说明…</div>';
  main.replaceChildren(card);
  try {
    const result = await request({}, '/api/principles');
    if (card.isConnected) principlesEditor = createPrinciplesEditor(card, result);
  } catch {
    card.innerHTML = '<div class="empty">暂时无法读取工作台理念 <button class="button" data-action="open-principles">重新加载</button></div>';
  }
}

function createPrinciplesEditor(card, documentFile) {
  card.innerHTML = `<div class="editor-toolbar">
    <div class="segmented" role="group" aria-label="工作台理念视图">
      <button id="principles-edit">编辑</button><button id="principles-preview">预览</button>
    </div>
    <div>
      <button class="button button-compact" id="principles-reset" hidden>放弃修改</button>
      <button class="button button-compact primary" id="principles-save" disabled>保存</button>
    </div>
  </div>
  <div class="principles-error" role="alert" hidden><span></span>
    <button class="button button-compact" id="principles-copy">复制草稿</button>
  </div>
  <textarea id="principles-content" aria-label="工作台理念 Markdown 正文" spellcheck="false" hidden></textarea>
  <div class="principles" tabindex="0" aria-label="工作台理念预览"><article></article></div>`;
  const field = card.querySelector('textarea');
  const preview = card.querySelector('.principles');
  const editButton = card.querySelector('#principles-edit');
  const previewButton = card.querySelector('#principles-preview');
  const resetButton = card.querySelector('#principles-reset');
  const saveButton = card.querySelector('#principles-save');
  const error = card.querySelector('.principles-error');
  field.value = documentFile.data;
  let original = field.value;
  let conflict = false;
  const editor = { card, saving: false, save: saveDocument, get dirty() { return field.value !== original; } };

  function showView(editing) {
    field.hidden = !editing;
    preview.hidden = editing;
    for (const button of [editButton, previewButton]) {
      const active = button === (editing ? editButton : previewButton);
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    if (editing) field.focus();
    else preview.querySelector('article').innerHTML = principlesHtml(field.value);
  }
  function update(message = '') {
    field.readOnly = editor.saving;
    resetButton.hidden = !editor.dirty && !conflict;
    resetButton.disabled = editor.saving;
    resetButton.textContent = conflict ? '重新加载' : '放弃修改';
    saveButton.disabled = !editor.dirty || editor.saving || conflict;
    saveButton.textContent = editor.saving ? '保存中…' : '保存';
    error.hidden = !message;
    error.querySelector('span').textContent = message;
    updateSaveFeedback();
  }
  async function saveDocument() {
    if (saveButton.disabled) return;
    const data = field.value;
    if (!data.trim()) return update('工作台理念正文不能为空');
    editor.saving = true;
    update();
    let message = '';
    try {
      const result = await request({
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data, revision: documentFile.revision }),
      }, '/api/principles');
      documentFile.revision = result.revision;
      original = data;
      notify('工作台理念已保存');
    } catch (failure) {
      conflict = failure.status === 409;
      message = failure.status ? failure.message : '未能确认保存结果，草稿已保留，请重试';
    } finally {
      editor.saving = false;
      update(message);
    }
  }
  editButton.onclick = () => showView(true);
  previewButton.onclick = () => showView(false);
  field.oninput = () => update(conflict ? error.querySelector('span').textContent : '');
  saveButton.onclick = saveDocument;
  card.querySelector('#principles-copy').onclick = () => copy(field.value);
  resetButton.onclick = () => openModal('<h2>放弃修改并重新加载工作台理念？</h2><p>未保存的正文将被文件中的最新内容替换。</p>', () => {
    principlesEditor = null;
    updateSaveFeedback();
    renderPrinciples();
  }, '放弃修改', true);
  showView(false);
  return editor;
}

function renderLibrary() {
  $('#breadcrumb').textContent = '常用内容库';
  $('#main-content').innerHTML = `<section class="prompt-workspace library-workspace"><section class="editor-card"><div class="library-heading"><strong>${icon('copy')}常用内容库</strong><button class="button primary" data-action="new-common-content">${icon('plus')}新增内容</button></div><div class="library-toolbar"><p class="field-hint">保存文件名或多行文本，在任意提示词的变量中选择填入。</p><input autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" id="common-search" class="search-field library-search" type="search" aria-label="搜索常用内容" placeholder="搜索名称或正文" value="${escape(commonSearch)}"></div><div id="common-list" class="common-list"></div></section></section>`;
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
  openModal(`<h2>选择常用内容</h2><p>填入变量 {{${escape(name)}}}，替换当前填写值。</p>${commonContents().length ? `<label>搜索<input autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" id="common-picker-search" type="search" placeholder="搜索名称或正文" autofocus></label><div id="common-picker" class="common-picker-options" role="radiogroup" aria-label="选择常用内容"></div><div id="picker-items"></div>` : '<p>内容库为空。请先在左侧“常用内容库”中新增内容，再回到变量中选择。</p>'}`, async function confirmSelection(form) {
    const entry = commonContents().find((item) => item.id === form.get('entry'));
    if (!entry) throw new Error('请选择一条常用内容');
    const items = contentItems(entry.content);
    const index = items.length === 1 ? 0 : Number.parseInt(form.get('part'), 10);
    if (!Object.hasOwn(items, index)) throw new Error('请选择一项内容');
    // 弹窗打开时轮询不会替换数据。确认时按条目和原文核对，避免重排后误用旧下标。
    $('#dialog-content').inert = true;
    let ready;
    try {
      ready = await refreshStore(confirmSelection);
    } catch {
      throw new Error('无法核实常用内容，请检查本地服务后重试');
    } finally {
      if (modalSubmit === confirmSelection) $('#dialog-content').inert = false;
    }
    if (modalSubmit !== confirmSelection || !$('#dialog').open) return;
    if (prompt() !== owner) {
      notify('提示词已在别处更新，请核对后重新选择常用内容');
      return;
    }
    if (!ready) throw new Error(storeDraft.failure || '无法核实常用内容，请稍后重试');
    const latest = commonContents().find(item => item.id === entry.id);
    const currentItems = latest ? contentItems(latest.content) : [];
    const value = items[index];
    const position = currentItems.indexOf(value);
    const unchanged = JSON.stringify(currentItems) === JSON.stringify(items);
    if (!unchanged && (position < 0 || position !== currentItems.lastIndexOf(value))) {
      pickCommonContent(name);
      $('#dialog-error').textContent = '所选常用内容已变化，请重新选择';
      return;
    }
    fillVariable(owner, name, value);
    try {
      localStorage.setItem(pickerKey, JSON.stringify({
        id: entry.id, index: unchanged ? index : position, fingerprint: itemFingerprint(currentItems),
      }));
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
  openSidebar();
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

function jumpToCategory(name) {
  if (!categories().includes(name)) return notify('目标分类不存在');
  $('#search').value = '';
  collapsedCategories.delete(name);
  saveCollapsedCategories();
  renderSidebar();
  openSidebar();
  requestAnimationFrame(() => {
    const group = [...document.querySelectorAll('.category-group')].find(entry => entry.dataset.category === name);
    if (!group) return;
    // 长分类整体居中会把需要提示的标题滚出可视区。
    group.scrollIntoView({ block: group.offsetHeight > $('#category-list').clientHeight ? 'start' : 'center' });
    group.querySelector('.category-heading').focus({ preventScroll: true });
    group.querySelector('.category-header').classList.add('jump-target');
  });
}

function createNode(category = workspaceView === 'prompts' ? prompt()?.category ?? '' : '', parent) {
  const group = [...$('#category-list').querySelectorAll('.category-group')].find(entry => entry.dataset.category === category);
  const anchor = parent
    ? [...group.querySelectorAll('.node-item')].find(entry => entry.dataset.nodeId === parent.id)
    : group?.querySelector('.category-header');
  createSidebarEntry(parent ? '子提示词名称' : '提示词名称', anchor, name => {
    if (data.prompts.length >= 10000) throw new Error('最多支持 10000 条提示词');
    const item = { id: id(), name, description: '', content: '' };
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
      closeSidebar();
      $('#prompt-content').focus({ preventScroll: true });
      $('.node-item.active')?.scrollIntoView({ block: 'nearest' });
    };
  });
}

function configureIndex(source) {
  const type = $('#dialog-content select[name="nodeType"]');
  const box = $('#index-fields');
  const targetField = box.querySelector('select');
  const directory = $('#directory-fields');
  const categoryTarget = directory.querySelector('select');
  const defaults = box.querySelector('.index-defaults');
  const drafts = new Map();
  let selected;

  function values() {
    const entries = [];
    for (const field of defaults.querySelectorAll('textarea')) {
      if (!field.disabled) entries.push([field.dataset.key, field.value]);
    }
    return Object.fromEntries(entries);
  }

  function showDefaults() {
    if (selected) drafts.set(selected.id, values());
    selected = data.prompts.find(p => p.id === targetField.value);
    defaults.replaceChildren();
    if (!selected) return;
    const overrides = drafts.get(selected.id) ?? (selected.id === source.targetId ? source.variableValues : {}) ?? {};
    const keys = templateVariables(selected.content);
    defaults.innerHTML = keys.length ? '<h3>变量默认值</h3>' : '<p>该提示词没有变量</p>';
    for (const [i, key] of keys.entries()) {
      const group = document.createElement('div');
      group.className = 'index-default';
      group.innerHTML = `<div class="variable-heading"><label for="default-${i}">{{${escape(key)}}}</label>
        <label><input type="checkbox" name="inherit-${i}">继承原提示词</label></div>
        <textarea id="default-${i}" name="default-${i}" rows="2" maxlength="100000" spellcheck="false"></textarea>`;
      const checkbox = group.querySelector('input');
      const field = group.querySelector('textarea');
      field.dataset.key = key;
      const base = selected.variableValues || {};
      const inherited = Object.hasOwn(base, key) ? base[key] : '';
      checkbox.checked = !Object.hasOwn(overrides, key);
      let custom = checkbox.checked ? inherited : overrides[key];
      const sync = () => {
        field.disabled = checkbox.checked;
        field.value = checkbox.checked ? inherited : custom;
      };
      checkbox.onchange = () => {
        if (checkbox.checked) custom = field.value;
        sync();
        if (!checkbox.checked) field.focus();
      };
      sync();
      defaults.append(group);
    }
  }

  function toggle() {
    box.hidden = type.value !== 'index';
    targetField.disabled = box.hidden;
    directory.hidden = type.value !== 'categoryIndex';
    categoryTarget.disabled = directory.hidden;
    $('#dialog-submit').disabled = (!box.hidden && !targetField.value) || (!directory.hidden && !categoryTarget.value);
  }
  type.addEventListener('change', toggle);
  targetField.addEventListener('change', () => { showDefaults(); toggle(); });
  showDefaults();
  toggle();
  categoryTarget.addEventListener('change', toggle);
  return {
    values,
    updateCategory(category) {
      for (const option of categoryTarget.options) {
        if (option.value) option.disabled = option.value === category;
      }
      if (categoryTarget.value === category) categoryTarget.value = '';
      toggle();
    },
  };
}

function editNode(source, creating = false) {
  const excluded = subtreeIds(data.prompts, source.id);
  const all = nodeRows(data.prompts).rows;
  const parentOptions = all.filter(({ entry }) => !excluded.has(entry.id) && !isIndexNode(entry));
  const index = indexNodes(data.prompts);
  const isIndex = creating || isIndexNode(source);
  const canIndex = isIndex || (excluded.size === 1 && !source.content && source.isPrompt !== false);
  const targets = canIndex ? all.filter(({ entry }) => entry.id !== source.id && !isIndexNode(entry) && entry.isPrompt !== false) : [];
  const typeField = `<label ${!canIndex && excluded.size === 1 ? 'hidden' : ''}>节点类型<select name="nodeType">
      ${isIndexNode(source) ? '' : '<option value="prompt">提示词（点击打开正文）</option>'}
      ${excluded.size > 1 && !source.targetId ? `<option value="group" ${source.isPrompt === false ? 'selected' : ''}>仅分组（点击展开或收起）</option>` : ''}
      ${canIndex ? `<option value="index" ${isIndex && !source.categoryTarget ? 'selected' : ''}>索引（点击弹窗预览）</option>
      <option value="categoryIndex" ${source.categoryTarget ? 'selected' : ''}>目录索引（点击跳转到分类）</option>` : ''}
    </select></label>
    ${excluded.size > 1 && !source.targetId ? '<p class="field-hint">仅分组时保留正文和变量。没有子项后自动恢复为提示词。</p>' : ''}
    <section id="index-fields" hidden>
      <label>指向提示词<select name="targetId" required>
        <option value="">${targets.length ? '请选择提示词' : '请先创建一条普通提示词'}</option>
        ${targets.map(({ entry }) => {
          const path = [categoryName(entry) || '未分类', ...nodeAncestors(data.prompts, entry.id, index).map(p => p.name), entry.name];
          return `<option value="${escape(entry.id)}" ${entry.id === source.targetId ? 'selected' : ''}>${escape(path.join(' / '))}</option>`;
        }).join('')}
      </select></label>
      <div class="index-defaults"></div>
    </section>
    <section id="directory-fields" hidden>
      <label>指向分类<select name="categoryTarget" required>
        <option value="">请选择其他分类</option>
        ${categoryGroups().filter(Boolean).map(name => `<option value="${escape(name)}" ${name === source.categoryTarget ? 'selected' : ''}>${escape(name)}</option>`).join('')}
      </select></label>
    </section>`;
  const locationFields = `<label>描述<textarea autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" name="description" maxlength="2000">${escape(source.description || '')}</textarea></label><label>上级提示词<select name="parentId"><option value="">无（分类下的顶层提示词）</option>${parentOptions.map(({ entry, depth }) => `<option value="${escape(entry.id)}" ${source.parentId === entry.id ? 'selected' : ''}>${escape(categoryName(entry) || '未分类')} / ${'　'.repeat(Math.min(depth, 8))}${escape(entry.name)}</option>`).join('')}</select></label><label>分类<input autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" name="category" list="category-options" maxlength="120" value="${escape(categoryName(source))}" placeholder="选择已有分类或输入新分类"></label><datalist id="category-options">${categories().map((name) => `<option value="${escape(name)}"></option>`).join('')}</datalist><p class="field-hint">子提示词沿用上级提示词所在的分类；顶层提示词可填写新分类或留空。</p><label>位置<select name="beforeId"></select></label>`;
  openModal(`<h2>${creating ? '新建索引' : isIndexNode(source) ? '编辑索引' : '编辑提示词'}</h2><label>名称<input autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" name="name" required maxlength="120" value="${escape(source.name || '')}" autofocus></label>${typeField}${locationFields}`, (form) => {
    const name = form.get('name').trim();
    if (!name) throw new Error('请输入名称');
    const parentId = form.get('parentId') || undefined;
    const parent = data.prompts.find((entry) => entry.id === parentId);
    const category = parent ? categoryName(parent) : form.get('category').trim();
    const nextCategories = [...new Set([...categories(), ...(category ? [category] : [])])];
    if (nextCategories.length > 1000) throw new Error('分类数量超过上限');
    const type = form.get('nodeType');
    const targetId = form.get('targetId');
    const categoryTarget = form.get('categoryTarget');
    if (type === 'categoryIndex' && (!categories().includes(categoryTarget) || categoryTarget === category)) {
      throw new Error('请选择其他分类作为目录索引目标');
    }
    if (type !== 'prompt') {
      const links = referencingIndexes(data.prompts, new Set([source.id]));
      if (links.length) throw new Error(`请先修改或删除关联索引：${links.map(item => item.name).join('、')}`);
    }
    if (type === 'index' && !targets.some(({ entry }) => entry.id === targetId)) throw new Error('请选择要引用的提示词');
    if (creating) {
      if (data.prompts.length >= 10000) throw new Error('最多支持 10000 条提示词');
      data.prompts.push(source);
    }
    // 同时修改位置和指向时，按新目标校验移动。
    const previousCategoryTarget = source.categoryTarget;
    if (type === 'categoryIndex') source.categoryTarget = categoryTarget;
    else delete source.categoryTarget;
    try {
      moveNode(data, source.id, { parentId, category, beforeId: form.get('beforeId') || undefined });
    } catch (error) {
      if (previousCategoryTarget) source.categoryTarget = previousCategoryTarget;
      else delete source.categoryTarget;
      if (creating) data.prompts.pop();
      throw error;
    }
    if (type === 'index') {
      if (source.targetId !== targetId) clearPreview(source);
      source.targetId = targetId;
      source.variableValues = indexFields.values();
    } else if (type === 'categoryIndex') {
      if (!previousCategoryTarget) clearPreview(source);
      delete source.targetId;
      delete source.variableValues;
    }
    if (type === 'group') source.isPrompt = false;
    else delete source.isPrompt;
    source.name = name;
    source.description = form.get('description').trim();
    data.categories = nextCategories;
    revealNode(source.id);
    if (creating) $('#search').value = '';
    changed();
    if (creating) {
      const row = [...document.querySelectorAll('.node-item')].find(item => item.dataset.nodeId === source.id);
      row?.scrollIntoView({ block: 'nearest' });
    }
  });
  const indexFields = configureIndex(source);
  const parentField = $('#dialog-content select[name="parentId"]');
  const categoryField = $('#dialog-content input[name="category"]');
  const positionField = $('#dialog-content select[name="beforeId"]');
  const updateLocation = (initial = false) => {
    const parentId = parentField.value || undefined;
    const parent = data.prompts.find((entry) => entry.id === parentId);
    categoryField.readOnly = Boolean(parent);
    if (parent) categoryField.value = categoryName(parent);
    const category = parent ? categoryName(parent) : categoryField.value.trim();
    indexFields.updateCategory(category);
    const siblings = data.prompts.filter((entry) => !excluded.has(entry.id) && (entry.parentId || undefined) === parentId && categoryName(entry) === category);
    positionField.innerHTML = `<option value="">同级末尾</option>${siblings.map((entry) => `<option value="${escape(entry.id)}">在「${escape(entry.name)}」之前</option>`).join('')}`;
    if (initial && !creating) {
      const currentSiblings = data.prompts.filter((entry) => (entry.parentId || undefined) === parentId && categoryName(entry) === category);
      positionField.value = currentSiblings[currentSiblings.indexOf(source) + 1]?.id || '';
    }
  };
  parentField.addEventListener('change', () => updateLocation());
  categoryField.addEventListener('input', () => updateLocation());
  updateLocation(true);
  originalForm = formSnapshot();
}

function clearPreview(entry) {
  previewDrafts.delete(entry.id);
  const key = previewKey(entry);
  lineMemory.write(key, new Set());
  preferences.clear(key);
  if (entry.targetId) preferences.clear(entry.id);
}

function deletePrompt(item) {
  const branch = subtreeIds(data.prompts, item.id);
  const links = referencingIndexes(data.prompts, branch);
  if (links.length) {
    openModal(`<h2>提示词仍被引用</h2><p>请先修改或删除以下索引，再删除「${escape(item.name)}」。</p>
      ${links.map(p => `<p>${escape(categoryName(p) || '未分类')} / ${escape(p.name)}</p>`).join('')}`, null, '知道了');
    return;
  }
  const descendants = branch.size - 1;
  openModal(`<h2>删除${isIndexNode(item) ? '索引' : '提示词'}？</h2><p>“${escape(item.name)}”${descendants ? `及其全部 ${descendants} 条子提示词` : ''}将被删除。需要时可先导出 JSON 备份。</p>`, () => {
    const { byId } = indexNodes(data.prompts);
    const removed = removeNode(data, item.id);
    for (const id of removed) {
      collapsedNodes.delete(id);
      clearPreview(byId.get(id));
    }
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
  download(JSON.stringify(projectData(data), null, 2), `prompt-categories-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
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

function copyPrompt() {
  const owner = prompt();
  const mode = view;
  const text = mode === 'json' ? promptJson(owner)
    : mode === 'preview' ? selectedPreviewText(previewGroups) : owner.content;
  const groups = previewGroups;
  const missing = mode === 'preview' ? missingPreviewVariables(groups) : [];

  async function copyCurrent() {
    try {
      if (!await refreshStore() || (!indexPreview && workspaceView !== 'prompts') || prompt() !== owner ||
          mode !== view || (mode === 'preview' && (groups !== previewGroups || text !== selectedPreviewText(groups))) ||
          (mode === 'edit' && text !== prompt().content) || (mode === 'json' && text !== promptJson(prompt()))) {
        notify('内容已变化，请核对当前内容后再复制');
        return;
      }
      await copy(text);
    } catch {
      notify('无法核实提示词版本，请检查本地服务后重试');
    }
  }
  if (!missing.length) return copyCurrent();

  const names = missing.map(name => `{{${escape(name)}}}`).join('、');
  let confirmed = false;
  openModal(`<h2>选中行中有未填写的变量</h2><p>${names}</p><p>继续复制会省略这些变量的占位符。</p>`, () => {
    confirmed = true;
    return copyCurrent();
  }, '继续复制');
  $('#dialog-form [data-action="cancel"]').textContent = '返回补充';
  $('#dialog').addEventListener('close', () => {
    if (confirmed) return;
    const fields = pane('#variables').querySelectorAll('textarea');
    [...fields].find(field => field.dataset.variable === missing[0])?.focus();
  }, { once: true });
}

const actions = {
  'open-library': () => { closeSidebar(); workspaceView = 'library'; render(); },
  'open-principles': () => { closeSidebar(); workspaceView = 'principles'; render(); },
  'new-common-content': () => editCommonContent(),
  'restore-variables': () => restoreVariables(),
  'clear-variables': () => {
    const current = prompt();
    if (!current) return;
    const preview = view === 'preview';
    const scope = preview ? '编辑值会保留。' : '预览中单独填写的值会保留，沿用编辑值的变量会同步清空。';
    openModal(`<h2>清空${preview ? '预览' : '编辑'}变量值？</h2><p>确认清空“${escape(current.name)}”的${preview ? '预览' : '编辑'}变量值？${scope}文本框高度将保留。</p>`, () => {
      // 清空预览时用空串遮住已有默认值，避免切换视图后重新带入。
      const values = preview
        ? Object.fromEntries([...Object.keys(current.variableValues || {}), ...Object.keys(activeValues(current))].map(name => [name, '']))
        : {};
      updateVariables(current, values, undefined, new Set(variableNames()));
    }, '确认清空', true);
  },
  'toggle-all': () => setAllClosed(!hasCollapsedBranch()),
  'new-category': createGroup,
  'new-node': () => createNode(),
  'new-index': () => editNode({ id: id(), name: '', description: '', category: categoryName(prompt() || {}), content: '' }, true),
  'close-index': () => $('#index-preview').close(),
  'view-edit': () => selectPromptView('edit'),
  'view-json': () => { view = 'json'; render({ keepSidebar: true }); },
  cancel: cancelModal,
  copy: copyPrompt,
  preview: () => selectPromptView('preview'),
  export: exportData,
  import: () => $('#import-file').click(),
  retry: () => storeDraft.loaded ? save() : load(),
  load,
  reload: () => openModal('<h2>重新加载工作空间？</h2><p>未保存的修改将被替换。请先导出 JSON 保留草稿。</p>', load, '重新加载'),
};

document.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (button.dataset.previewOpen) return showPreviewDraft(button.dataset.previewOpen);
  if (button.dataset.previewDiscard) return discardPreviewDraft(button.dataset.previewDiscard);
  if (button.dataset.previewRetry) return renderPreview(undefined, true);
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
    if (!data && !['load', 'cancel', 'open-library', 'open-principles', 'retry', 'reload'].includes(action)) return notify('工作空间尚未加载，请先重试');
    actions[action]?.();
  }
  if (button.dataset.nodeId && !button.hasAttribute('aria-expanded')) {
    const entry = data.prompts.find(item => item.id === button.dataset.nodeId);
    if (entry?.targetId) return openIndexPreview(entry);
    if (entry?.categoryTarget) return jumpToCategory(entry.categoryTarget);
    closeSidebar();
    if (workspaceView === 'prompts' && nodeId === button.dataset.nodeId && !$('#search').value.trim()) return;
    workspaceView = 'prompts';
    view = preferredView;
    nodeId = button.dataset.nodeId;
    // 保留首次点击的名称元素，浏览器才能把第二次点击识别为双击。
    const active = $('.node-item.active');
    active?.classList.remove('active');
    active?.querySelector('.node-select').setAttribute('aria-current', 'false');
    button.closest('.node-item').classList.add('active');
    button.setAttribute('aria-current', 'page');
    render({ keepSidebar: true });
  }
});

// 输入完成后选区已经消失，在覆盖前区分全选替换和局部修改。
const wholeField = new WeakMap();
function rememberReplacement({ target }) {
  if (!target.dataset.variable) return;
  wholeField.set(target, target.selectionStart === 0 && target.selectionEnd === target.value.length);
}
document.addEventListener('paste', rememberReplacement);
document.addEventListener('beforeinput', rememberReplacement);

document.addEventListener('input', (event) => {
  if (event.target.id === 'common-search') { commonSearch = event.target.value; renderCommonList(); }
  if (event.target.id === 'search' && data) {
    $('#category-list').scrollTop = 0;
    renderSidebar();
  }
  if (event.target.id === 'prompt-content') {
    const before = variableNames().join('\0');
    prompt().content = event.target.value;
    $('#char-count').textContent = prompt().content.length;
    if (before !== variableNames().join('\0')) renderVariables();
    changed(false);
  }
  if (event.target.dataset.variable) {
    const field = event.target;
    // 部分输入方式只派发 input，整段写入时不能套用前一份材料的选择。
    const replace = wholeField.get(field) ?? (!event.inputType || event.data === field.value);
    wholeField.delete(field);
    fillVariable(prompt(), field.dataset.variable, field.value, replace);
  }
});

$('#dialog-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('#dialog-submit');
  const submit = modalSubmit;
  if (button.disabled) return;
  button.disabled = true;
  try {
    await submit?.(new FormData(event.target));
    if (submit === modalSubmit) $('#dialog').close();
  } catch (failure) {
    if (submit === modalSubmit) $('#dialog-error').textContent = failure.message;
  } finally {
    if (submit === modalSubmit) button.disabled = false;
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
      const migration = preferences.migrate(importedNodes);
      data.prompts.push(...importedNodes);
      data.categories = nextCategories;
      data.categoryOrder = [...new Set([...categoryGroups(), ...(imported.categoryOrder || [])])];
      if (data.commonContents !== undefined || imported.commonContents !== undefined) data.commonContents = nextContents;
      if (importedNodes.length) { nodeId = importedNodes[0].id; view = preferredView; workspaceView = 'prompts'; revealNode(nodeId); }
      else if (imported.commonContents?.length) { workspaceView = 'library'; commonSearch = ''; }
      $('#search').value = '';
      changed(); notify(migration.saved ? '工作空间内容已导入，正在保存' : '导入成功，旧变量偏好仅在当前页面有效');
    }, '导入内容');
  } catch (failure) {
    openModal(`<h2>无法导入 JSON</h2><p>${escape(failure.message)}</p><p>请使用此工作台导出的 JSON 结构，再修正并重试。</p>`, () => {}, '知道了');
  } finally {
    event.target.value = '';
  }
});

document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    if ($('#dialog').open || indexPreview) return;
    event.preventDefault();
    openSidebar();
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
    if (indexPreview) return;
    if (workspaceView === 'principles') principlesEditor?.save();
    else save();
  }
});
window.addEventListener('beforeunload', (event) => {
  if (unsavedState().unsaved || ($('#dialog').open && hasModalChanges())) {
    event.preventDefault();
    event.returnValue = '';
  }
});
// 仅在自动更新时临时记录当前位置，不保存正文，也不改变手动刷新时的启动页。
const resume = history.state?.workspaceReload;
if (resume) {
  history.replaceState(null, '');
  ({ workspaceView, nodeId, view, commonSearch } = resume);
  if (!['library', 'principles'].includes(workspaceView)) workspaceView = 'prompts';
  $('#search').value = resume.search;
}

// 保存失败、弹窗填写或拖拽时暂缓更新。下次版本检查会再次询问。
window.addEventListener('prompt-studio-reload', event => {
  if (indexPreview || unsavedState().unsaved || storeDraft.loading || $('.inline-name') || $('#dialog').open || $('#import-file').files.length || $('.dragging')) {
    event.preventDefault();
    return;
  }
  history.replaceState({ workspaceReload: {
    workspaceView, nodeId, view, commonSearch, search: $('#search').value,
  } }, '');
});

const resizeSidebar = initSidebarResize();
initDisplayScale(() => {
  const sidebar = $('#sidebar');
  // 侧栏至少 180，主区预留 360，放不下时改用浮层。
  const compact = document.body.clientWidth < 540;
  if (compact !== sidebar.hasAttribute('popover')) {
    closeSidebar();
    sidebar.toggleAttribute('popover', compact);
  }
  resizeSidebar();
});
$('[data-action="new-category"]').innerHTML = icon('plus');
$('#search-icon').innerHTML = icon('search');
$('#library-icon').innerHTML = icon('copy');
$('#principles-icon').innerHTML = icon('book');
initToolOrder($('.tool-nav'));
load();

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

function initToolOrder(nav) {
  const key = 'prompt-category-tool-order';
  const entries = [...nav.querySelectorAll('.tool-entry')];
  const getOrder = () => [...nav.children].map(entry => entry.dataset.action);
  let order = getOrder();
  const restore = () => {
    for (const action of order) nav.append(entries.find(entry => entry.dataset.action === action));
  };
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved)) {
      order = [...new Set([...saved.filter(action => order.includes(action)), ...order])];
      restore();
    }
  } catch {
    // 浏览器禁用存储或偏好损坏时沿用页面顺序。
  }
  const commit = next => {
    if (next.every((action, index) => order[index] === action)) return;
    order = next;
    try {
      localStorage.setItem(key, JSON.stringify(order));
    } catch {
      notify('无法保存工具顺序，当前页面仍可使用');
    }
  };
  initSortableList(nav, { selector: '.tool-entry', key: 'action', axis: 'y', commit, restore });
  nav.addEventListener('keydown', event => {
    if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key) || nav.querySelector('.dragging')) return;
    event.preventDefault();
    const entry = event.target.closest('.tool-entry');
    const up = event.key === 'ArrowUp';
    const neighbor = up ? entry.previousElementSibling : entry.nextElementSibling;
    if (!neighbor) return;
    if (up) neighbor.before(entry);
    else neighbor.after(entry);
    entry.focus();
    commit(getOrder());
  });
}

// 分类拖动时固定列表位置，标题中部用于移入，上下边缘用于同级排序。
function categoryPlacement(strip, drag) {
  const bounds = strip.getBoundingClientRect();
  if (drag.clientX < bounds.left || drag.clientX > bounds.right || drag.x < bounds.top || drag.x > bounds.bottom) return;
  const canMove = drag.tab.dataset.category && drag.tab.querySelector('.node-item');
  const groups = [...strip.querySelectorAll('.category-group')];
  for (const group of groups) {
    const header = group.querySelector('.category-header').getBoundingClientRect();
    const fraction = (drag.x - header.top) / header.height;
    if (fraction < 0.25) return { group, position: 'before' };
    if (fraction <= 0.75 && canMove && group.dataset.category && group !== drag.tab) {
      return { group, position: 'inside' };
    }
    if (drag.x <= group.getBoundingClientRect().bottom) {
      return { group, position: fraction < 0.5 ? 'before' : 'after' };
    }
  }
  return { group: groups.at(-1), position: 'after' };
}

function initSortableList(strip, { selector, handle, key, axis, commit, restore, dropInside }) {
  const coordinate = axis === 'x' ? 'clientX' : 'clientY';
  const start = axis === 'x' ? 'left' : 'top';
  const end = axis === 'x' ? 'right' : 'bottom';
  const size = axis === 'x' ? 'width' : 'height';
  const scroll = axis === 'x' ? 'scrollLeft' : 'scrollTop';
  let drag = null, frame = 0;
  const controller = new AbortController();
  const options = { signal: controller.signal };
  const reorder = () => {
    if (dropInside) {
      const target = categoryPlacement(strip, drag);
      if (target?.group === drag.target?.group && target?.position === drag.target?.position) return;
      if (drag.target) delete drag.target.group.dataset.drop;
      drag.target = target;
      if (target && target.group !== drag.tab) target.group.dataset.drop = target.position;
      return;
    }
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
    const { active, pointerId, tab, target } = drag;
    if (target) delete target.group.dataset.drop;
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
    if (dropInside) {
      if (!target || target.group === tab) return;
      if (target.position === 'inside') {
        // 等本次松手产生的点击结束，避免原生弹窗把它当作点击遮罩。
        setTimeout(() => dropInside(tab.dataset[key], target.group.dataset[key]), 0);
        return;
      }
      if (target.position === 'before') target.group.before(tab);
      else target.group.after(tab);
    }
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
    drag.clientX = event.clientX;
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
    if (drag.active && dropInside) {
      drag.x = event[coordinate];
      drag.clientX = event.clientX;
      reorder();
    }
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


function openSidebar() {
  $('#sidebar[popover]:not(:popover-open)')?.showPopover();
}

function closeSidebar() {
  $('#sidebar:popover-open')?.hidePopover();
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
    const delta = (event.clientX - drag.x) / Number(document.body.style.zoom);
    preferred = clamp(drag.value + delta * range.unitsPerPixel);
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
  return bindDivider($('#sidebar-divider'), {
    key: 'prompt-category-sidebar-width', initial: 240, min: 180, max: 480, step: 10,
    measure: () => ({ lower: 180, upper: Math.max(180, Math.min(480, workspace.clientWidth - 360)), unitsPerPixel: 1 }),
    paint: width => workspace.style.setProperty('--sidebar-width', `${width}px`),
  });
}

function initEditorResize() {
  const layout = pane('.editor-layout');
  const editorMin = 300, variablesMin = 240, dividerWidth = 12;
  const apply = bindDivider(pane('#editor-divider'), {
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
