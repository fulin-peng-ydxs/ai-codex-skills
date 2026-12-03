import { validateStore } from '/schema.mjs';
import { categoryName, categoryNames, renameCategory, removeCategory } from '/category-store.mjs';

const $ = (selector) => document.querySelector(selector);
const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const paths = {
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
let revision = '';
let flowId, nodeId, promptId;
const collapsedCategories = new Set();
try { for (const name of JSON.parse(localStorage.getItem('prompt-flow-collapsed') || '[]')) collapsedCategories.add(name); } catch {}
const flowCategory = categoryName;
const categories = () => categoryNames(data);
const categoryGroups = () => {
  const names = new Set([...categories(), '']);
  return [...new Set([...(data.categoryOrder || []).filter((name) => names.has(name)), ...names])];
};
let dirty = false;
let editVersion = 0;
let saving = false;
let conflict = false;
let saveTimer, toastTimer;
let view = 'edit';
let canvasZoom = 100;
let canvasPan = { x: 16, y: 16 };
let suppressCanvasClick = false;
let canvasObserver;
let canvasLayout = { key: null, width: 0, height: 0 };
let promptTabsObserver;
let cleanupPromptDrag;
let cleanupFlowDrag;
let cleanupCategoryDrag;
let cleanupCanvasDrag;
let variablePage = 0;
let modalSubmit = null;
const variableValues = new Map();

const flow = () => data?.flows.find((item) => item.id === flowId);
const node = () => flow()?.nodes.find((item) => item.id === nodeId);
const prompt = () => node()?.prompts.find((item) => item.id === promptId);
const promptCount = (item) => item.nodes.reduce((sum, entry) => sum + entry.prompts.length, 0);

function ensureSelection() {
  if (!flow()) flowId = data?.flows[0]?.id;
  if (!node()) nodeId = flow()?.nodes[0]?.id;
  if (!prompt()) promptId = node()?.prompts[0]?.id;
}

function notify(message) {
  $('#toast').textContent = message;
  $('#toast').classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('visible'), 2800);
}

function status(text, className = '') {
  $('#save-status').textContent = text;
  $('#save-status').className = className;
}

function error(message) {
  $('#error-banner').textContent = message;
  $('#error-banner').hidden = !message;
}

async function request(options = {}) {
  const response = await fetch('/api/store', { ...options, signal: AbortSignal.timeout(10000) });
  const result = await response.json();
  if (!response.ok) {
    const failure = new Error(result.error || '请求失败');
    failure.status = response.status;
    throw failure;
  }
  return result;
}

// One in-flight snapshot at a time; edits made during a write are saved next.
async function save() {
  clearTimeout(saveTimer);
  if (!dirty || saving || conflict || !data) return;
  saving = true;
  const snapshotVersion = editVersion;
  status('正在保存…');
  let succeeded = false;
  try {
    const result = await request({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data, revision }) });
    revision = result.revision;
    dirty = editVersion !== snapshotVersion;
    status(dirty ? '等待保存…' : '所有更改已保存', dirty ? '' : 'saved');
    error('');
    $('#retry-save').hidden = true;
    $('#reload-data').hidden = true;
    succeeded = true;
  } catch (failure) {
    conflict = failure.status === 409;
    status('更改尚未保存', 'failed');
    error(conflict ? failure.message : `${failure.message} 请重试保存，或导出 JSON 保留当前草稿。`);
    $('#retry-save').hidden = conflict;
    $('#reload-data').hidden = !conflict;
  } finally {
    saving = false;
    if (dirty && succeeded) saveTimer = setTimeout(save, 150);
  }
}

function changed(renderAll = true) {
  dirty = true;
  editVersion++;
  if (!conflict) status('等待保存…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 600);
  if (renderAll) render();
}

async function load() {
  try {
    status('正在加载…');
    const result = await request();
    data = validateStore(result.data);
    revision = result.revision;
    dirty = false;
    conflict = false;
    error('');
    $('#reload-data').hidden = true;
    $('#retry-save').hidden = true;
    status('所有更改已保存', 'saved');
    render();
  } catch (failure) {
    status('加载失败', 'failed');
    error(failure.message);
    $('#main-content').innerHTML = '<div class="empty"><h2>暂时无法打开工作空间</h2><p>请检查本地服务是否启动，以及 JSON 文件是否有效。</p><button class="button" data-action="load">重新加载</button></div>';
  }
}

function renderSidebar() {
  cleanupFlowDrag?.();
  cleanupCategoryDrag?.();
  const list = $('#flow-list'), scroll = list.scrollTop;
  const search = $('#search').value.trim().toLocaleLowerCase();
  const matches = data.flows.filter((entry) => [entry.name, flowCategory(entry), entry.description, ...entry.nodes.flatMap((n) => [n.name, n.description, ...n.prompts.flatMap((p) => [p.name, p.content])])].join(' ').toLocaleLowerCase().includes(search));
  $('#flow-count').textContent = matches.length === data.flows.length ? data.flows.length : `${matches.length} / ${data.flows.length}`;
  list.innerHTML = categoryGroups().map((name, index) => {
    const entries = matches.filter((entry) => flowCategory(entry) === name);
    const closed = !search && collapsedCategories.has(name);
    return `<section class="flow-group" data-category="${escape(name)}"><div class="category-header"><button class="category-heading" title="${escape(name || '未分类')}" aria-expanded="${!closed}" aria-controls="category-items-${index}"><span class="category-chevron" aria-hidden="true">${icon('right')}</span><strong>${escape(name || '未分类')}</strong><small>${entries.length}</small></button>${name ? `<div class="category-actions">${iconButton('rename-category', `重命名分类：${name}`, 'edit')}${iconButton('remove-category', `删除分类：${name}`, 'trash')}</div>` : ''}</div><div class="category-items" id="category-items-${index}" ${closed ? 'hidden' : ''}>${entries.map((entry) => `<button class="flow-item ${entry.id === flowId ? 'active' : ''}" data-flow="${escape(entry.id)}" aria-current="${entry.id === flowId ? 'page' : 'false'}"><span class="flow-icon ${entry.color}">${icon('flow')}</span><span class="flow-copy"><strong>${escape(entry.name)}</strong><small>${entry.nodes.length} 个节点 · ${promptCount(entry)} 个提示词</small></span></button>`).join('') || '<div class="category-empty">拖入流程</div>'}</div></section>`;
  }).join('');
  list.scrollTop = scroll;
  list.querySelectorAll('.category-heading').forEach((button) => button.addEventListener('click', () => {
    const name = button.closest('.flow-group').dataset.category;
    if (collapsedCategories.has(name)) collapsedCategories.delete(name); else collapsedCategories.add(name);
    try { localStorage.setItem('prompt-flow-collapsed', JSON.stringify([...collapsedCategories])); } catch {}
    renderSidebar();
  }));
  list.querySelectorAll('.category-actions button').forEach((button) => button.addEventListener('click', () => {
    editCategory(button.closest('.flow-group').dataset.category, button.dataset.action === 'remove-category');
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

function editCategory(name, deleting) {
  const count = data.flows.filter((entry) => flowCategory(entry) === name).length;
  const html = deleting
    ? `<h2>删除分类“${escape(name)}”？</h2><p>其中 ${count} 个流程将移到“未分类”，流程、节点和提示词均会保留。</p>`
    : `<h2>重命名分类</h2><label>分类名称<input name="category" value="${escape(name)}" required maxlength="40" autofocus></label>`;
  openModal(html, (form) => {
    if (deleting) {
      removeCategory(data, name);
      collapsedCategories.delete(name);
      if (count) collapsedCategories.delete('');
    } else {
      const next = renameCategory(data, name, form.get('category'));
      if (collapsedCategories.delete(name)) collapsedCategories.add(next);
    }
    try { localStorage.setItem('prompt-flow-collapsed', JSON.stringify([...collapsedCategories])); } catch {}
    changed(false);
    renderSidebar();
  }, deleting ? '删除分类并保留流程' : '保存');
}

function initFlowGroupDrag(list) {
  const controller = new AbortController(), options = { signal: controller.signal };
  let drag, frame;
  const clear = () => list.querySelectorAll('.drop-target, .drop-before, .drop-after').forEach((item) => item.classList.remove('drop-target', 'drop-before', 'drop-after'));
  const target = () => {
    clear();
    const hit = document.elementFromPoint(drag.x, drag.y);
    const group = hit?.closest('.flow-group');
    drag.target = group && list.contains(group) ? group : null;
    drag.before = null;
    if (!drag.target) return;
    group.classList.add('drop-target');
    const card = hit.closest('.flow-item');
    if (card === drag.card) { clear(); drag.target = null; return; }
    if (card) {
      const box = card.getBoundingClientRect();
      const before = drag.y < box.top + box.height / 2;
      card.classList.add(before ? 'drop-before' : 'drop-after');
      drag.before = before ? card.dataset.flow : card.nextElementSibling?.dataset.flow;
    }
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
    if (commit && done.target) {
      const item = data.flows.find((entry) => entry.id === done.card.dataset.flow);
      const category = done.target.dataset.category;
      const original = data.flows.map((entry) => entry.id).join(',');
      const previous = flowCategory(item);
      // Keep empty categories available as drop destinations.
      const names = categories();
      const rest = data.flows.filter((entry) => entry !== item);
      let index = done.before ? rest.findIndex((entry) => entry.id === done.before) : -1;
      if (index < 0) {
        index = rest.reduce((last, entry, i) => flowCategory(entry) === category ? i + 1 : last, rest.length);
      }
      rest.splice(index, 0, item);
      if (category) item.category = category; else delete item.category;
      data.flows = rest;
      if (previous !== category || original !== rest.map((entry) => entry.id).join(',')) {
        data.categories = names;
        collapsedCategories.delete(category);
        try { localStorage.setItem('prompt-flow-collapsed', JSON.stringify([...collapsedCategories])); } catch {}
        changed(false);
      }
    }
    renderSidebar();
  };
  list.addEventListener('pointerdown', (event) => {
    const card = event.target.closest('.flow-item');
    if (!card || event.button !== 0 || !event.isPrimary) return;
    drag = { card, id: event.pointerId, startY: event.clientY, x: event.clientX, y: event.clientY, active: false };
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

function render() {
  cleanupPromptDrag?.();
  cleanupCanvasDrag?.();
  canvasObserver?.disconnect();
  promptTabsObserver?.disconnect();
  ensureSelection();
  renderSidebar();
  const f = flow(), n = node(), p = prompt();
  $('#breadcrumb').textContent = f?.name || '我的流程';
  if (!f) {
    $('#main-content').innerHTML = '<div class="empty"><h2>让提示词，跟随思路展开。</h2><p>创建一个流程，再把提示词放入每一个工作节点。</p><button class="button primary" data-action="new-flow">新建第一个流程</button></div>';
    return;
  }
  $('#main-content').innerHTML = `
    <section class="flow-heading"><div><p class="eyebrow">YOUR IDEAS, IN FLOW</p><h1>${escape(f.name)}</h1><p class="flow-description">${escape(f.description || '为每一步整理提示词，让工作有迹可循。')}</p></div><div class="heading-actions"><button class="button" data-action="edit-flow">${icon('edit')}编辑流程</button><button class="button primary" data-action="new-node">${icon('plus')}添加节点</button></div></section>
    <div class="split-workspace"><section class="flow-canvas" aria-label="流程节点"><div class="canvas-heading"><h2>${icon('flow')}流程概览 <span>· ${f.nodes.length} 个节点</span></h2><div class="canvas-tools"><button class="icon-button" data-action="zoom-out" aria-label="缩小流程图">${icon('minus')}</button><button class="quiet" data-action="zoom-reset" id="zoom-value" aria-label="重置流程图缩放">100%</button><button class="icon-button" data-action="zoom-in" aria-label="放大流程图">${icon('plus')}</button><button class="button" data-action="zoom-fit" aria-label="适应画布">适应</button></div></div><div class="canvas-viewport"><div class="node-track">${f.nodes.map((entry, index) => `<button class="node-card ${entry.id === nodeId ? 'selected' : ''}" data-node="${escape(entry.id)}" aria-pressed="${entry.id === nodeId}"><span class="node-top"><span class="node-step">${String(index + 1).padStart(2, '0')}</span>${entry.id === nodeId ? '正在编辑' : icon('flow')}</span><strong>${escape(entry.name)}</strong><small>${entry.prompts.length} 个提示词</small></button>`).join('')}<button class="node-add" data-action="new-node" title="添加节点" aria-label="添加节点">＋</button></div></div></section>
    <div class="pane-divider" role="separator" tabindex="0" aria-label="调整流程图和提示词区域宽度" aria-orientation="vertical" aria-valuemin="25" aria-valuemax="65" aria-valuenow="40"></div><section class="prompt-pane">${n ? `<section class="node-heading"><div><h2>${escape(n.name)}</h2><p>${escape(n.description || '在这个节点中，管理你的提示词。')}</p></div><div class="node-tools">${iconButton('move-before', '节点前移', 'left', f.nodes.indexOf(n) === 0)}${iconButton('move-after', '节点后移', 'right', f.nodes.indexOf(n) === f.nodes.length - 1)}${iconButton('edit-node', '编辑节点', 'edit')}${iconButton('delete-node', '删除节点', 'trash')}</div></section>
    <div class="editor-layout"><section class="editor-card"><div class="prompt-navigation"><div class="prompt-count">提示词 · ${n.prompts.length} 个</div><div class="prompt-tab-row">${iconButton('tabs-left', '向左滚动提示词标签', 'left')}<div class="prompt-tab-strip" role="tablist" aria-label="当前节点的提示词">${n.prompts.map((entry) => `<button role="tab" class="prompt-tab ${entry.id === promptId ? 'active' : ''}" data-prompt="${escape(entry.id)}" aria-selected="${entry.id === promptId}" tabindex="${entry.id === promptId ? '0' : '-1'}" title="${escape(entry.name)}">${escape(entry.name)}</button>`).join('')}</div>${iconButton('tabs-right', '向右滚动提示词标签', 'right')}${iconButton('new-prompt', '添加提示词', 'plus')}</div></div>${p ? `<div class="editor-toolbar"><div class="editor-title"><strong>${escape(p.name)}</strong>${iconButton('edit-prompt', '重命名提示词', 'edit')}${iconButton('delete-prompt', '删除提示词', 'trash')}</div><div class="segmented"><button data-action="view-edit" class="${view === 'edit' ? 'active' : ''}">编辑</button><button data-action="preview" class="${view === 'preview' ? 'active' : ''}">预览</button><button data-action="view-json" class="${view === 'json' ? 'active' : ''}">JSON</button></div></div>${view === 'edit' ? `<textarea id="prompt-content" aria-label="提示词正文" spellcheck="false" maxlength="100000" placeholder="写下这个节点的提示词。用 {{变量名}} 标记可替换的内容。">${escape(p.content)}</textarea>` : `<pre class="code-preview" id="resolved-preview">${escape(view === 'preview' ? resolvedPrompt() : JSON.stringify(p, null, 2))}</pre>`}<div class="editor-bottom"><span><span id="char-count">${p.content.length}</span> 字符 · 使用 {{变量}} 插入动态内容</span><button class="button" data-action="copy">${icon('copy')}${view === 'preview' ? '复制完整提示词' : '复制提示词'}</button></div>` : '<div class="empty"><h2>给这个节点一个好起点</h2><p>添加提示词，描述这一步需要完成的任务。</p><button class="button primary" data-action="new-prompt">添加提示词</button></div>'}</section><aside class="inspector"><h3>${icon('variable')}变量与预览</h3><div id="variables"></div><button class="button" data-action="preview" ${p ? '' : 'disabled'}>预览完整提示词</button></aside></div>` : '<div class="empty"><h2>流程的第一步，由你定义。</h2><p>添加节点，例如需求分析、内容起草或质量检查。</p><button class="button primary" data-action="new-node">添加第一个节点</button></div>'}</section></div>`;
  initSplitPane();
  applyCanvasZoom();
  initCanvasPan();
  if (n) renderVariables();
  initCanvasAutoFit();
  initPromptTabs();
}

function variableNames() {
  return [...new Set([...(prompt()?.content || '').matchAll(/\{\{\s*([^{}\n]+?)\s*\}\}/g)].map((match) => match[1]))];
}

function values() {
  if (!variableValues.has(promptId)) variableValues.set(promptId, new Map());
  return variableValues.get(promptId);
}

function renderVariables() {
  const names = variableNames();
  variablePage = Math.max(0, Math.min(variablePage, Math.ceil(names.length / 2) - 1));
  $('#variables').innerHTML = names.length ? names.slice(variablePage * 2, variablePage * 2 + 2).map((name) => `<label class="variable"><span>{{${escape(name)}}}</span><input data-variable="${escape(name)}" aria-label="变量 ${escape(name)}" value="${escape(values().get(name) || '')}" placeholder="输入${escape(name)}"></label>`).join('') : '<p>正文中的 <code>{{变量名}}</code> 会自动显示在这里。</p>';
  if (names.length > 2) $('#variables').insertAdjacentHTML('beforeend', `<div class="variable-pagination"><button class="quiet" data-action="variables-prev" ${variablePage === 0 ? 'disabled' : ''}>上一组</button><span>${variablePage + 1} / ${Math.ceil(names.length / 2)}</span><button class="quiet" data-action="variables-next" ${(variablePage + 1) * 2 >= names.length ? 'disabled' : ''}>下一组</button></div>`);
}

function resolvedPrompt() {
  return (prompt()?.content || '').replace(/\{\{\s*([^{}\n]+?)\s*\}\}/g, (match, name) => values().get(name) || match);
}

function openModal(html, submit, label = '保存', danger = false) {
  $('#dialog-content').innerHTML = html;
  $('#dialog-error').textContent = '';
  $('#dialog-submit').textContent = label;
  $('#dialog-submit').className = `button ${danger ? 'danger' : 'primary'}`;
  modalSubmit = submit;
  $('#dialog').showModal();
}

function editEntity(kind, creating) {
  const labels = { flow: '流程', node: '节点', prompt: '提示词' };
  const source = creating ? {} : ({ flow: flow(), node: node(), prompt: prompt() })[kind];
  openModal(`<h2>${creating ? '新建' : '编辑'}${labels[kind]}</h2><label>名称<input name="name" required maxlength="120" value="${escape(source.name || '')}" placeholder="为${labels[kind]}起个名字" autofocus></label>${kind !== 'prompt' ? `<label>描述<textarea name="description" maxlength="2000" placeholder="说明${labels[kind]}的目标与用途">${escape(source.description || '')}</textarea></label>` : ''}${kind === 'flow' ? `<label>分类<input name="category" list="category-options" maxlength="40" value="${escape(flowCategory(source))}" placeholder="选择已有分类或输入新分类"></label><datalist id="category-options">${categories().map((name) => `<option value="${escape(name)}"></option>`).join('')}</datalist><p class="field-hint">留空为未分类；输入新名称即可创建分类。</p><label>标识颜色<select name="color">${[['blue', '海蓝'], ['purple', '淡紫'], ['green', '松绿'], ['orange', '琥珀']].map(([value, label]) => `<option value="${value}" ${value === source.color ? 'selected' : ''}>${label}</option>`).join('')}</select></label>` : ''}`, (form) => {
    const name = form.get('name').trim();
    if (!name) throw new Error('请输入名称，不能只包含空格。');
    const item = creating ? { id: id(), name } : source;
    item.name = name;
    if (kind !== 'prompt') item.description = form.get('description').trim();
    if (kind === 'flow') {
      item.color = form.get('color');
      const category = form.get('category').trim();
      if (category) item.category = category;
      else delete item.category;
      if (category) data.categories = [...new Set([...categories(), category])];
    }
    if (creating) {
      if (kind === 'flow') {
        if (data.flows.length >= 100) throw new Error('最多支持 100 个流程。');
        item.nodes = [];
        data.flows.push(item);
        flowId = item.id;
        $('#search').value = '';
      } else if (kind === 'node') {
        if (flow().nodes.length >= 100) throw new Error('每个流程最多支持 100 个节点。');
        item.prompts = [];
        flow().nodes.push(item);
        nodeId = item.id;
      } else {
        if (node().prompts.length >= 100) throw new Error('每个节点最多支持 100 个提示词。');
        item.content = '';
        node().prompts.push(item);
        promptId = item.id;
        view = 'edit';
      }
    }
    changed();
  });
  if (kind === 'flow' && !creating) {
    $('#dialog-content').insertAdjacentHTML('beforeend', '<button class="quiet" type="button" data-action="delete-flow">删除此流程…</button>');
  }
}

function removeEntity(kind) {
  const item = ({ flow: flow(), node: node(), prompt: prompt() })[kind];
  const label = { flow: '流程及其全部节点和提示词', node: '节点及其中的提示词', prompt: '提示词' }[kind];
  if ($('#dialog').open) $('#dialog').close();
  openModal(`<h2>删除${{ flow: '流程', node: '节点', prompt: '提示词' }[kind]}？</h2><p>“${escape(item.name)}”的${label}将被删除。此操作无法撤销，需要时可先取消并导出 JSON 备份。</p>`, () => {
    if (kind === 'flow') data.flows = data.flows.filter((entry) => entry.id !== item.id);
    if (kind === 'node') flow().nodes = flow().nodes.filter((entry) => entry.id !== item.id);
    if (kind === 'prompt') node().prompts = node().prompts.filter((entry) => entry.id !== item.id);
    changed();
  }, '确认删除', true);
}

function moveNode(delta) {
  const nodes = flow().nodes;
  const index = nodes.indexOf(node());
  const target = index + delta;
  if (target < 0 || target >= nodes.length) return;
  [nodes[index], nodes[target]] = [nodes[target], nodes[index]];
  changed();
}

function exportData() {
  if (!data) return notify('请先加载工作空间');
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `prompt-flow-${new Date().toISOString().slice(0, 10)}.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  notify(dirty ? '已导出当前草稿' : '已导出全部流程');
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    notify('已复制到剪贴板');
  } catch {
    notify('复制失败，请选中正文后手动复制');
  }
}

function applyCanvasZoom() {
  const track = document.querySelector('.node-track');
  if (!track) return;
  track.style.transform = `translate(${canvasPan.x}px, ${canvasPan.y}px) scale(${canvasZoom / 100})`;
  $('#zoom-value').textContent = `${Math.round(canvasZoom)}%`;
  document.querySelector('[data-action="zoom-out"]').disabled = canvasZoom <= 5;
  document.querySelector('[data-action="zoom-in"]').disabled = canvasZoom >= 200;
}

function zoomCanvas(delta, point) {
  const viewport = document.querySelector('.canvas-viewport');
  if (!viewport) return;
  const anchor = point || { x: viewport.clientWidth / 2, y: viewport.clientHeight / 2 };
  const next = Math.max(5, Math.min(200, canvasZoom + delta));
  const ratio = next / canvasZoom;
  canvasPan = { x: anchor.x - (anchor.x - canvasPan.x) * ratio, y: anchor.y - (anchor.y - canvasPan.y) * ratio };
  canvasZoom = next;
  applyCanvasZoom();
}

function fitCanvas() {
  const viewport = document.querySelector('.canvas-viewport');
  const track = document.querySelector('.node-track');
  if (!viewport || !track) return;
  canvasZoom = Math.min(200, Math.max(0.1, Math.min((viewport.clientWidth - 24) / track.offsetWidth, (viewport.clientHeight - 24) / track.offsetHeight) * 100));
  canvasPan = { x: (viewport.clientWidth - track.offsetWidth * canvasZoom / 100) / 2, y: (viewport.clientHeight - track.offsetHeight * canvasZoom / 100) / 2 };
  applyCanvasZoom();
}

function initCanvasPan() {
  const viewport = document.querySelector('.canvas-viewport');
  const track = viewport.querySelector('.node-track');
  const controller = new AbortController();
  const options = { signal: controller.signal };
  let drag, frame;
  const reorder = () => {
    const before = [...track.querySelectorAll('.node-card')].find((card) => {
      const bounds = card.getBoundingClientRect();
      return card !== drag.card && drag.currentY < bounds.top + bounds.height / 2;
    });
    track.insertBefore(drag.card, before || track.querySelector('.node-add'));
    track.querySelectorAll('.node-step').forEach((step, index) => { step.textContent = String(index + 1).padStart(2, '0'); });
  };
  const tick = () => {
    if (!drag?.moved || !drag.card) return;
    const bounds = viewport.getBoundingClientRect();
    const height = track.offsetHeight * canvasZoom / 100;
    const speed = drag.currentY < bounds.top + 32 ? 6 : drag.currentY > bounds.bottom - 32 ? -6 : 0;
    if (speed && height > viewport.clientHeight - 24) {
      canvasPan.y = Math.max(viewport.clientHeight - height - 12, Math.min(12, canvasPan.y + speed));
      applyCanvasZoom();
      reorder();
    }
    frame = requestAnimationFrame(tick);
  };
  viewport.addEventListener('pointerdown', (event) => {
    if ((event.button !== 0 && event.button !== 1) || !event.isPrimary) return;
    const card = event.button === 0 ? event.target.closest('.node-card') : null;
    if (event.button === 0 && event.target.closest('.node-add')) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, currentY: event.clientY, pan: { ...canvasPan }, moved: false, card };
    suppressCanvasClick = false;
    if (event.button === 1) event.preventDefault();
  }, options);
  viewport.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    drag.currentY = event.clientY;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    if (!drag.moved) {
      drag.moved = true;
      viewport.setPointerCapture(event.pointerId);
      viewport.classList.add('panning');
      if (drag.card) {
        drag.card.classList.add('dragging');
        frame = requestAnimationFrame(tick);
      }
    }
    event.preventDefault();
    if (drag.card) reorder();
    else {
      canvasPan = { x: drag.pan.x + dx, y: drag.pan.y + dy };
      applyCanvasZoom();
    }
  }, options);
  const end = (commit) => {
    if (!drag) return;
    const finished = drag;
    drag = null;
    cancelAnimationFrame(frame);
    suppressCanvasClick = finished.moved;
    if (viewport.hasPointerCapture(finished.id)) viewport.releasePointerCapture(finished.id);
    viewport.classList.remove('panning');
    finished.card?.classList.remove('dragging');
    if (!finished.moved) return;
    if (!commit) { canvasPan = finished.pan; applyCanvasZoom(); }
    if (finished.card) {
      const ids = [...track.querySelectorAll('.node-card')].map((card) => card.dataset.node);
      const nodes = flow().nodes;
      if (commit && ids.some((id, index) => id !== nodes[index].id)) {
        const byId = new Map(nodes.map((item) => [item.id, item]));
        flow().nodes = ids.map((id) => byId.get(id));
        changed();
      } else render();
    }
  };
  viewport.addEventListener('pointerup', () => end(true), options);
  viewport.addEventListener('pointercancel', () => end(false), options);
  viewport.addEventListener('lostpointercapture', () => end(false), options);
  viewport.addEventListener('pointerleave', () => { if (drag && !drag.moved) drag = null; }, options);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && drag) { event.preventDefault(); end(false); }
  }, options);
  cleanupCanvasDrag = () => { cancelAnimationFrame(frame); controller.abort(); drag = null; };
}
// A drag ending over a node must not also select that node.
document.addEventListener('click', (event) => {
  if (suppressCanvasClick && event.target.closest('.canvas-viewport')) {
    event.preventDefault(); event.stopImmediatePropagation(); suppressCanvasClick = false;
  }
}, true);

const actions = {
  'new-category': () => openModal('<h2>新建分类</h2><label>分类名称<input name="category" required maxlength="40" autofocus></label>', (form) => {
    const name = form.get('category').trim();
    if (!name) throw new Error('请输入分类名称');
    if (categories().includes(name)) throw new Error('该分类已存在');
    if (categories().length >= 100) throw new Error('最多支持 100 个分类');
    data.categories = [...categories(), name];
    changed(false); renderSidebar();
  }),
  'tabs-left': () => scrollPromptTabs(-1),
  'tabs-right': () => scrollPromptTabs(1),
  'variables-prev': () => { variablePage--; renderVariables(); },
  'variables-next': () => { variablePage++; renderVariables(); },
  'zoom-fit': fitCanvas,
  'zoom-in': () => zoomCanvas(25),
  'zoom-out': () => zoomCanvas(-25),
  'zoom-reset': () => zoomCanvas(100 - canvasZoom),
  'new-flow': () => editEntity('flow', true),
  'edit-flow': () => editEntity('flow', false),
  'new-node': () => editEntity('node', true),
  'edit-node': () => editEntity('node', false),
  'new-prompt': () => editEntity('prompt', true),
  'edit-prompt': () => editEntity('prompt', false),
  'delete-flow': () => removeEntity('flow'),
  'delete-node': () => removeEntity('node'),
  'delete-prompt': () => removeEntity('prompt'),
  'move-before': () => moveNode(-1),
  'move-after': () => moveNode(1),
  'view-edit': () => { view = 'edit'; render(); },
  'view-json': () => { view = 'json'; render(); },
  cancel: () => $('#dialog').close(),
  copy: () => copy(view === 'preview' ? resolvedPrompt() : prompt().content),
  preview: () => { view = 'preview'; render(); },
  export: exportData,
  import: () => $('#import-file').click(),
  retry: save,
  load,
  reload: () => openModal('<h2>重新加载已保存的数据？</h2><p>当前页面尚未保存的修改将被替换。请先取消并导出 JSON 保留草稿，再继续。</p>', load, '重新加载'),
};

document.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (button.dataset.action) {
    const action = button.dataset.action;
    if (!data && !['load', 'cancel'].includes(action)) return notify('工作空间尚未加载，请先重试');
    actions[action]?.();
  }
  if (button.dataset.flow) {
    flowId = button.dataset.flow;
    const term = $('#search').value.trim().toLocaleLowerCase();
    if (term) {
      const found = flow().nodes.find((n) => [n.name, n.description, ...n.prompts.flatMap((p) => [p.name, p.content])].join(' ').toLocaleLowerCase().includes(term));
      nodeId = found?.id;
      promptId = found?.prompts.find((p) => `${p.name} ${p.content}`.toLocaleLowerCase().includes(term))?.id;
    }
    render();
  }
  if (button.dataset.node) { nodeId = button.dataset.node; render(); }
  if (button.dataset.prompt) { promptId = button.dataset.prompt; variablePage = 0; render(); }
});

document.addEventListener('input', (event) => {
  if (event.target.id === 'search') { if (data) renderSidebar(); }
  if (event.target.id === 'prompt-content') {
    const before = variableNames().join('\0');
    prompt().content = event.target.value;
    $('#char-count').textContent = prompt().content.length;
    if (before !== variableNames().join('\0')) renderVariables();
    changed(false);
  }
  if (event.target.dataset.variable) {
    values().set(event.target.dataset.variable, event.target.value);
    if (view === 'preview' && $('#resolved-preview')) $('#resolved-preview').textContent = resolvedPrompt();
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
    const imported = validateStore(JSON.parse(await file.text()));
    if (!imported.flows.length) throw new Error('文件中没有可导入的流程');
    if (data.flows.length + imported.flows.length > 100) throw new Error('导入后的流程数量不能超过 100 个');
    openModal(`<h2>导入 ${imported.flows.length} 个流程？</h2><p>这些流程将添加到当前工作空间，已有内容会保留。导入时会分配新的标识。</p>`, () => {
      // Re-key the full hierarchy so imports never collide with existing selections.
      for (const f of imported.flows) {
        f.id = id();
        for (const n of f.nodes) {
          n.id = id();
          for (const p of n.prompts) p.id = id();
        }
      }
      data.flows.push(...imported.flows);
      flowId = imported.flows[0].id;
      $('#search').value = '';
      changed();
      notify('流程已导入，正在保存');
    }, '导入流程');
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
  if (dirty || saving) { event.preventDefault(); event.returnValue = ''; }
});
initSidebarResize();
$('#search-icon').innerHTML = icon('search');
load();

// Wheel zoom is confined to the canvas and anchored at the pointer.
document.addEventListener('wheel', (event) => {
  const viewport = event.target.closest('.canvas-viewport');
  if (!viewport) return;
  event.preventDefault();
  const bounds = viewport.getBoundingClientRect();
  zoomCanvas(event.deltaY < 0 ? 5 : -5, { x: event.clientX - bounds.left, y: event.clientY - bounds.top });
}, { passive: false });

let splitRatio = 40;
try { splitRatio = Math.max(25, Math.min(65, Number(localStorage.getItem('prompt-flow-split')) || 40)); } catch { /* Storage is optional. */ }
function initSplitPane() {
  const workspace = document.querySelector('.split-workspace');
  const divider = document.querySelector('.pane-divider');
  if (!workspace || !divider) return;
  const apply = () => {
    workspace.style.gridTemplateColumns = `${splitRatio}fr 12px ${100 - splitRatio}fr`;
    divider.setAttribute('aria-valuenow', String(Math.round(splitRatio)));
  };
  const persist = () => { try { localStorage.setItem('prompt-flow-split', String(splitRatio)); } catch { /* Current layout remains usable. */ } };
  apply();
  divider.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
    divider.classList.add('dragging');
  });
  divider.addEventListener('pointermove', (event) => {
    if (!divider.hasPointerCapture(event.pointerId)) return;
    const bounds = workspace.getBoundingClientRect();
    splitRatio = Math.max(25, Math.min(65, (event.clientX - bounds.left - 6) / (bounds.width - 12) * 100));
    apply();
  });
  const end = () => { divider.classList.remove('dragging'); persist(); };
  divider.addEventListener('pointerup', (event) => { if (divider.hasPointerCapture(event.pointerId)) divider.releasePointerCapture(event.pointerId); end(); });
  divider.addEventListener('lostpointercapture', end);
  divider.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    splitRatio = event.key === 'Home' ? 25 : event.key === 'End' ? 65 : Math.max(25, Math.min(65, splitRatio + (event.key === 'ArrowLeft' ? -2 : 2)));
    apply(); persist();
  });
  divider.addEventListener('dblclick', () => { splitRatio = 40; apply(); persist(); });
}

// Recreating DOM for node/prompt selection must not reset the user's camera.
// Only flow structure or actual viewport dimensions trigger automatic fitting.
function initCanvasAutoFit() {
  const viewport = document.querySelector('.canvas-viewport');
  const key = JSON.stringify([flowId, flow().nodes.map((entry) => entry.id)]);
  const check = () => {
    const width = viewport.clientWidth, height = viewport.clientHeight;
    if (key !== canvasLayout.key || width !== canvasLayout.width || height !== canvasLayout.height) {
      canvasLayout = { key, width, height };
      fitCanvas();
    }
  };
  check();
  canvasObserver = new ResizeObserver(check);
  canvasObserver.observe(viewport);
}

function scrollPromptTabs(direction) {
  const strip = document.querySelector('.prompt-tab-strip');
  if (strip) strip.scrollBy({ left: direction * Math.max(100, strip.clientWidth * 0.8), behavior: 'auto' });
}

function initPromptTabs() {
  const strip = document.querySelector('.prompt-tab-strip');
  if (!strip) return;
  initPromptTabDrag(strip);
  const selected = strip.querySelector('[aria-selected="true"]');
  const revealSelected = () => { if (selected) {
    const parent = strip.getBoundingClientRect(), child = selected.getBoundingClientRect();
    strip.scrollLeft += child.left - parent.left - (parent.width - child.width) / 2;
  } };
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
  cleanupPromptDrag = initSortableList(strip, {
    selector: '[role="tab"]', key: 'prompt', axis: 'x', restore: render,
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
    const ids = [...strip.querySelectorAll(selector)].map((item) => item.dataset[key]);
    if (shouldCommit) commit(ids);
    else restore();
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
  strip.addEventListener('pointerup', () => finish(true), options);
  strip.addEventListener('pointercancel', () => finish(false), options);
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
