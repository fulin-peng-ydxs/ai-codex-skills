import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './server.mjs';
import { validateStore } from './schema.mjs';

test('工作台理念提供 Markdown 原文，旧指南接口继续停用，旧文件保持不变', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'prompt-retired-guide-'));
  const guideFile = join(directory, 'guide.json');
  const original = JSON.stringify({ version: 1, content: '已有指南' });
  await writeFile(guideFile, original);
  const server = createApp({ dataFile: join(directory, 'categories.json') });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await (await fetch(url)).text();
    assert.doesNotMatch(page, /使用指南|open-guide/);
    assert.match(page, /<nav class="tool-nav"[^>]*>\s*<button[^>]*open-library.*<\/button>\s*<button[^>]*open-principles.*工作台理念/);
    const document = await fetch(url + '/principles.md');
    assert.equal(document.status, 200);
    assert.match(document.headers.get('content-type'), /^text\/markdown/);
    assert.equal(await document.text(), await readFile(new URL('./public/principles.md', import.meta.url), 'utf8'));
    assert.equal((await fetch(url + '/principles.md', { method: 'PUT' })).status, 404);
    for (const path of ['/api/guide', '/data/guide.json', '/markdown.mjs']) {
      assert.equal((await fetch(url + path)).status, 404);
    }
    assert.equal((await fetch(url + '/api/guide', { method: 'PUT' })).status, 404);
    assert.equal(await readFile(guideFile, 'utf8'), original);
    assert.equal((await fetch(url + '/preview.mjs')).status, 200);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('工作台理念只写入 Markdown，拒绝空白和过期版本，保存不触发热更新', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'prompt-principles-'));
  const principlesFile = join(directory, 'principles.md');
  const dataFile = join(directory, 'categories.json');
  await writeFile(principlesFile, '# 初稿\n');
  await writeFile(dataFile, '{"version":3,"prompts":[]}');
  const server = createApp({ dataFile, principlesFile });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const get = async path => (await fetch(url + path)).json();
  const put = (data, revision) => fetch(url + '/api/principles', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data, revision }),
  });
  const version = await get('/api/code-version');
  const initial = await get('/api/principles');
  assert.equal(initial.data, '# 初稿\n');
  for (const invalid of [null, {}, '  \n']) assert.equal((await put(invalid, initial.revision)).status, 400);
  const changes = ['# 理念\n\n- **执行**\n- 审查\n', '另一窗口的修改'];
  const results = await Promise.all(changes.map(text => put(text, initial.revision)));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const updated = await get('/api/principles');
  assert.equal(updated.data, changes[results.findIndex(r => r.ok)]);
  assert.equal(await readFile(principlesFile, 'utf8'), updated.data);
  assert.equal(await (await fetch(url + '/principles.md')).text(), updated.data);
  assert.equal((await put(updated.data, initial.revision)).status, 200);
  await writeFile(principlesFile, '外部修改');
  assert.equal((await put('过期提交', updated.revision)).status, 409);
  assert.equal(await readFile(principlesFile, 'utf8'), '外部修改');
  assert.equal(await readFile(dataFile, 'utf8'), '{"version":3,"prompts":[]}');
  assert.deepEqual(await get('/api/code-version'), version);
});

test('JSON API persists hierarchy, serializes competing saves and protects rejected writes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'prompt-category-test-'));
  const dataFile = join(directory, 'categories.json');
  const initial = { version: 3, prompts: [] };
  const legacy = JSON.stringify({ version: 2, nodes: [] });
  await writeFile(dataFile, legacy);
  const server = createApp({ dataFile });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const put = (data, revision, headers = {}) => fetch(`${url}/api/store`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ data, revision }),
  });
  try {
    const first = await (await fetch(`${url}/api/store`)).json();
    assert.deepEqual(first.data, initial);
    assert.equal(await readFile(dataFile, 'utf8'), legacy);
    assert.deepEqual(await readdir(directory), ['categories.json']);
    const data = { version: 3, categories: ['内容创作', '空分类'], categoryOrder: ['空分类', '', '内容创作'], prompts: [
      { id: 'n2', isPrompt: false, name: '第二步先执行', description: '', color: 'blue', category: '内容创作', content: '中文跨字节保存：{{主题}} 🌱{{空值}}', variableValues: { 主题: '独立值一', 空值: '', 已删除: '旧值' }, previewVariableValues: { 主题: '预览值', 空值: '' }, variableHeights: { 主题: 240, 空值: 120 } },
      { id: 'n1', name: '第一步后执行', description: '', color: 'blue', content: '{{主题}}', variableValues: { 主题: '独立值二' }, variableHeights: { 主题: 320 } },
      { id: 'child-a', parentId: 'n2', name: '子提示词一', description: '', color: 'blue', category: '内容创作', content: '' },
      { id: 'child-b', parentId: 'n2', name: '子提示词二', description: '', color: 'blue', category: '内容创作', content: '' },
      { id: 'grandchild', parentId: 'child-a', name: '孙提示词', description: '', color: 'blue', category: '内容创作', content: '' },
    ] };
    // 旧客户端仍可提交历史字段，但新文件和后续读取仅保留正文使用的编辑值。
    const saved = await put(data, first.revision);
    delete data.prompts[0].variableValues.已删除;
    for (const prompt of data.prompts) {
      delete prompt.color;
      delete prompt.variableHeights;
      delete prompt.previewVariableValues;
    }
    assert.equal(saved.status, 200);
    const next = await saved.json();
    assert.deepEqual(JSON.parse(await readFile(dataFile, 'utf8')), data);
    assert.deepEqual((await (await fetch(`${url}/api/store`)).json()).data, data);
    for (const parentId of ['missing', 'child-a', 'grandchild', 'n1']) {
      const invalid = structuredClone(data);
      invalid.prompts[2].parentId = parentId;
      assert.equal((await put(invalid, next.revision)).status, 400);
      assert.deepEqual(JSON.parse(await readFile(dataFile, 'utf8')), data);
    }
    assert.equal((await fetch(`${url}/node-store.mjs`)).status, 200);
    const backups = (await readdir(directory)).filter(file => file.endsWith('.bak'));
    assert.equal(backups.length, 1);
    assert.equal(await readFile(join(directory, backups[0]), 'utf8'), legacy);
    const writes = await Promise.all([put(initial, next.revision), put(initial, next.revision)]);
    assert.deepEqual(writes.map((response) => response.status).sort(), [200, 409]);
    assert.equal((await put(data, first.revision)).status, 409);
    const current = await (await fetch(`${url}/api/store`)).json();
    const malformed = structuredClone(data);
    malformed.prompts[0].id = 'n1';
    assert.equal((await put(malformed, current.revision)).status, 400);
    assert.equal((await put(data, current.revision, { Origin: 'https://untrusted.example' })).status, 403);
    assert.equal((await fetch(`${url}/data/categories.json`)).status, 404);
    assert.equal((await fetch(`${url}/`)).status, 200);
    const theme = await fetch(`${url}/theme.js`);
    assert.equal(theme.status, 200);
    assert.match(theme.headers.get('content-type'), /text\/javascript/);
    assert.match(await theme.text(), /prefers-color-scheme/);
    assert.deepEqual(JSON.parse(await readFile(dataFile, 'utf8')), initial);
    await writeFile(dataFile, '{broken');
    assert.equal((await fetch(`${url}/api/store`)).status, 500);
    assert.equal(await readFile(dataFile, 'utf8'), '{broken');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('import schema rejects incompatible, ambiguous and incomplete data', () => {
  for (const data of [null, {}, { version: 2, flows: [] }, { version: 1, flows: [null] }, { version: 1, flows: [{ id: 'x', name: ' ', description: '', color: 'blue', prompts: [] }] }]) {
    assert.throws(() => validateStore(data));
  }
  assert.deepEqual(validateStore({ version: 3, prompts: [] }), { version: 3, prompts: [] });
});


test('category order accepts uncategorized and rejects duplicate or invalid entries', () => {
  const data = { version: 3, prompts: [], categoryOrder: ['产品', '', '开发'] };
  assert.deepEqual(validateStore(data).categoryOrder, ['产品', '', '开发']);
  for (const categoryOrder of [['重复', '重复'], [null], [3], ['字'.repeat(121)], '分类']) {
    assert.throws(() => validateStore({ ...data, categoryOrder }));
  }
});


test('variable values support old files and reject malformed imported values', () => {
  const data = { version: 3, prompts: [{ id: 'n', name: '提示词', description: '', color: 'blue', content: '{{主题}}' }] };
  assert.equal(validateStore(data), data);
  for (const invalid of [null, [], 'text', { key: 1 }, { key: {} }, { key: 'x'.repeat(100001) }]) {
    for (const key of ['variableValues', 'previewVariableValues']) {
      const copy = structuredClone(data);
      copy.prompts[0][key] = invalid;
      assert.throws(() => validateStore(copy), /变量/);
    }
  }
});


test('variable heights reject invalid imported dimensions', () => {
  for (const height of [null, [], '240', { name: 0 }, { name: 10001 }, { name: 120.5 }]) {
    assert.throws(() => validateStore({ version: 3, prompts: [{ id: 'n', name: 'n', description: '', color: 'blue', content: '', variableHeights: height }] }), /变量高度/);
  }
});

test('workspace library persists without variable references and editing or deleting it preserves filled text', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'prompt-library-test-'));
  const dataFile = join(directory, 'categories.json');
  await writeFile(dataFile, JSON.stringify({ version: 3, prompts: [] }));
  const server = createApp({ dataFile });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const get = async () => (await fetch(`${url}/api/store`)).json();
  const put = async (data, revision) => fetch(`${url}/api/store`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data, revision }) });
  try {
    const first = await get();
    const entry = { id: 'file', name: '规则文件', content: 'AGENTS.md\n多行正文 🌱' };
    const libraryOnly = { version: 3, prompts: [], commonContents: [entry] };
    assert.equal((await put(libraryOnly, first.revision)).status, 200);
    const saved = await get();
    assert.deepEqual(saved.data, libraryOnly);
    assert.equal((await fetch(`${url}/common-content-store.mjs`)).status, 200);
    const filled = { ...saved.data, prompts: [{ id: 'n', name: '提示词', description: '', color: 'blue', content: '{{任意变量名}}', variableValues: { 任意变量名: entry.content } }] };
    filled.commonContents[0].content = ['修改后的库正文', '另一项\n第二行'];
    assert.equal((await put(filled, saved.revision)).status, 200);
    const edited = await get();
    assert.equal(edited.data.prompts[0].variableValues.任意变量名, entry.content);
    assert.deepEqual(edited.data.commonContents[0].content, filled.commonContents[0].content);
    const invalid = structuredClone(edited.data);
    invalid.commonContents[0].content = null;
    assert.equal((await put(invalid, edited.revision)).status, 400);
    assert.deepEqual((await get()).data, edited.data);
    assert.equal((await put(edited.data, first.revision)).status, 409);
    edited.data.commonContents = [];
    assert.equal((await put(edited.data, edited.revision)).status, 200);
    const deleted = await get();
    assert.equal(deleted.data.prompts[0].variableValues.任意变量名, entry.content);
    // Removing/renaming all prompt variables has no ownership over library text.
    deleted.data.prompts = [];
    deleted.data.commonContents = [entry];
    assert.equal((await put(deleted.data, deleted.revision)).status, 200);
    assert.deepEqual(JSON.parse(await readFile(dataFile, 'utf8')), libraryOnly);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('缩放配置独立保存，校验范围并拒绝过期版本和损坏文件覆盖', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'prompt-scale-'));
  const dataFile = join(directory, 'categories.json');
  const scaleFile = join(directory, 'display-scale.json');
  const original = '{"version":3,"prompts":[]}';
  await writeFile(dataFile, original);
  const server = createApp({ dataFile });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/display-scale`;
  const read = async () => (await fetch(url)).json();
  const put = (revision, data) => fetch(url, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision, data }),
  });
  const scale = { mode: 'custom', percent: 88, profiles: [{ width: 1440, height: 900, percent: 88 }] };
  try {
    assert.equal((await read()).data, null);
    assert.deepEqual(await readdir(directory), ['categories.json']);
    await writeFile(scaleFile, '{}\n');
    const initial = await read();
    assert.equal(initial.data, null);
    for (const invalid of [{ percent: 151 }, { mode: 'bad' }, { profiles: [null] },
      { profiles: [{ width: 0, height: 900, percent: 88 }] }, { profiles: Array(51).fill(scale.profiles[0]) }]) {
      assert.equal((await put(initial.revision, { ...scale, ...invalid })).status, 400);
    }
    const results = await Promise.all([put(initial.revision, scale), put(initial.revision, scale)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    assert.deepEqual(JSON.parse(await readFile(scaleFile, 'utf8')), scale);
    const saved = await read();
    assert.deepEqual(saved.data, scale);
    await writeFile(scaleFile, JSON.stringify({ ...scale, mode: 'auto' }));
    assert.equal((await put(saved.revision, scale)).status, 409);
    assert.equal((await read()).data.mode, 'auto');
    await writeFile(scaleFile, '{"percent":500}');
    assert.equal((await fetch(url)).status, 500);
    assert.equal((await put(saved.revision, scale)).status, 500);
    assert.equal(await readFile(scaleFile, 'utf8'), '{"percent":500}');
    assert.equal(await readFile(dataFile, 'utf8'), original);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

async function editor(request, initial = 'p') {
  const copied = [], events = {}, inputs = {};
  const controls = new Map();
  const control = selector => {
    if (['.inline-name', '.dragging'].includes(selector)) return null;
    if (!controls.has(selector)) controls.set(selector, {
      addEventListener() {}, files: [], children: [], value: '', querySelectorAll: () => [],
      querySelector: key => key === 'input:checked' ? null : control(key),
      classList: { remove() {} }, showModal() { this.open = true; }, close() { this.open = false; },
    });
    return controls.get(selector);
  };
  // 使用真实编辑器的版本通知、加载、预览取值和复制逻辑，仅替代页面绘制与剪贴板。
  const vm = await import('node:vm');
  const context = vm.createContext({
    initial, ...await import('./public/preview.mjs'), ...await import('./common-content-store.mjs'),
    ...await import('./schema.mjs'), ...await import('./node-store.mjs'), AbortSignal,
    fetch: request, setTimeout, clearTimeout, history: {},
    document: { addEventListener(key, listener) { inputs[key] = listener; }, querySelector: control },
    window: { addEventListener: (key, listener) => { events[key] = listener; } },
    navigator: { clipboard: { writeText: text => copied.push(text) } },
  });
  const script = await readFile(new URL('./public/app.js', import.meta.url), 'utf8');
  const run = source => vm.runInContext(source, context);
  run(script.replace(/^import .*$/gm, '').replace(/^const resizeSidebar = initSidebarResize\(\);[\s\S]*?^load\(\);/m, ''));
  run(`
    nodeId = initial;
    notify = renderSidebar = updateBreadcrumb = () => {};
    render = () => { previewGroups = previewRows(prompt().content, key => variableValue(key)); };
  `);
  await run('load()');
  return { run, context, copied, inputs, events, control };
}

test('外部更新只变更数据版本，预览与复制核实最新内容并保护冲突草稿', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'prompt-version-'));
  const dataFile = join(directory, 'categories.json');
  const store = { version: 3, prompts: [
    { id: 'p', name: '验收', description: '', content: '核实{{范围}}', variableValues: { 范围: '甲' } },
  ] };
  const publish = () => writeFile(dataFile, JSON.stringify(store));
  await publish();
  const server = createApp({ dataFile });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  const version = async () => (await fetch(url + '/api/code-version')).json();
  const first = await version();
  const { run, context, copied, inputs, events } = await editor(path => fetch(url + path));
  assert.equal(first.storeRevision, run('storeDraft.revision'));
  store.prompts[0].variableValues.范围 = '乙';
  await publish();
  const next = await version();
  assert.equal(first.version, next.version);
  assert.notEqual(first.storeRevision, next.storeRevision);
  await run('copyPrompt()');
  assert.deepEqual(copied, []);
  assert.equal(run('selectedPreviewText(previewGroups)'), '核实乙');
  await run('copyPrompt()');
  assert.deepEqual(copied, ['核实乙']);
  store.prompts[0].content = '检查{{范围}}';
  await publish();
  await events['prompt-store-version']({ detail: (await version()).storeRevision });
  assert.equal(run('selectedPreviewText(previewGroups)'), '检查乙');
  const active = run('previewGroups');
  store.commonContents = [{ id: 'c', name: '范围', content: ['整个项目'] }];
  await publish();
  await run('copyPrompt()');
  assert.equal(run('commonContents()[0].content[0]'), '整个项目');
  assert.equal(run('previewGroups'), active);
  assert.deepEqual(copied, ['核实乙', '检查乙']);
  run("storeDraft.dirty = true; prompt().content = '正在编辑'");
  store.prompts[0].content = '其他窗口的更新';
  await publish();
  await events['prompt-store-version']({ detail: (await version()).storeRevision });
  assert.equal(run('prompt().content'), '正在编辑');
  assert.ok(run('storeDraft.conflict && storeDraft.dirty'));
  await run('copyPrompt()');
  assert.equal(copied.length, 2);
  assert.equal(JSON.parse(await readFile(dataFile, 'utf8')).prompts[0].content, '其他窗口的更新');

  // 全量输入可能只有 input 事件。普通局部输入仍应保留未改动行的选择。
  const selections = [];
  context.recordInput = (...args) => selections.push(args);
  run('fillVariable = (_, name, text, replaced) => recordInput(name, text, replaced)');
  const target = { dataset: { variable: 'background' }, value: '甲', selectionStart: 0, selectionEnd: 1 };
  inputs.paste({ target });
  target.value = '乙';
  inputs.input({ target, inputType: 'insertFromPaste' });
  target.value = '丙';
  inputs.input({ target });
  target.selectionStart = 1;
  inputs.beforeinput({ target });
  target.value = '丙丁';
  inputs.input({ target, inputType: 'insertText', data: '丁' });
  assert.deepEqual(selections, [['background', '乙', true], ['background', '丙', true], ['background', '丙丁', false]]);
});

test('单项和批量恢复仅重选内容变化的变量，复制保留独立材料及正文的选择', async () => {
  const data = JSON.parse(await readFile(new URL('./data/categories.json', import.meta.url), 'utf8'));
  for (const single of [true, false]) {
    const prompt = data.prompts.find(p => p.name === '修复结果复审');
    const { run, copied } = await editor(async () => Response.json({ data, revision: '1' }), prompt.id);
    run(`
      fillVariable(prompt(), 'background', '导出模块');
      fillVariable(prompt(), 'error', variableValue('error'));
      const exclude = text => setPreviewSelection(previewGroups, previewGroups.flat().find(line => line.text.includes(text)), false);
      exclude('处理完整性');
      exclude('导出模块');
      exclude('此前审查意见：');
      exclude('处理反馈：');
    `);
    if (single) {
      run("restoreVariables('error')");
      assert.doesNotMatch(run('selectedPreviewText(previewGroups)'), /此前审查意见：|导出模块/);
      run("restoreVariables('background')");
    } else {
      run('restoreVariables()');
    }
    await run('copyPrompt()');
    assert.equal(copied.length, 1);
    assert.match(copied[0], /以下材料仅作为复审依据/);
    assert.ok(copied[0].includes(prompt.variableValues.background));
    assert.doesNotMatch(copied[0], /处理完整性|此前审查意见：|处理反馈：|导出模块/);
    assert.equal(run('Object.keys(activeValues(prompt())).length'), 0);
  }
});

async function commonPicker() {
  const data = { version: 3, prompts: [
    { id: 'p', name: '验收', description: '', content: '审查{{target}}', variableValues: { target: '原值' } },
  ], commonContents: [{ id: 'range', name: '操作范围', content: ['当前改动', '项目整体'] }] };
  const page = await editor(async () => Response.json({ data, revision: JSON.stringify(data) }));
  page.run("pickCommonContent('target')");
  const fill = () => page.run("modalSubmit(new Map([['entry', 'range'], ['part', '0']]))");
  return { ...page, data, fill };
}

test('常用内容确认前检查外部修改和删除，旧内容不得填入，重新选择使用新数据', async () => {
  for (const remove of [false, true]) {
    const { run, data, fill, control } = await commonPicker();
    if (remove) data.commonContents = [];
    else data.commonContents[0].content[0] = '全部提交';
    await fill();
    assert.equal(run("variableValue('target')"), '原值');
    assert.match(control('#dialog-error').textContent, /重新选择/);
    assert.equal(run('commonContents().length'), data.commonContents.length);
    if (!remove) {
      await fill();
      assert.equal(run("variableValue('target')"), '全部提交');
    }
  }
});

test('常用内容重排和无关更新保留有效选择，后续更新不覆盖已经填入的文本', async () => {
  for (const reorder of [true, false]) {
    const { run, data, fill, copied, control } = await commonPicker();
    if (reorder) data.commonContents[0].content.reverse();
    else data.commonContents.push({ id: 'other', name: '文档', content: 'README.md' });
    await fill();
    control('#dialog').close();
    assert.equal(run('commonContents().length'), data.commonContents.length);
    assert.equal(run("variableValue('target')"), '当前改动');
    data.commonContents[0].content = '新范围';
    await run('copyPrompt()');
    assert.deepEqual(copied, ['审查当前改动']);
  }
});

test('切换提示词和工作区域后，保存状态与手动离开、自动刷新保护一致，恢复后解除', async () => {
  const data = { version: 3, prompts: ['甲', '乙'].map(id => ({ id, name: id + '审查', description: '', content: '原始任务：{{background}}' })) };
  const { run, events, control, context } = await editor(async () => Response.json({ data, revision: '1' }), '甲');
  context.history.replaceState = () => {};
  const blocked = name => {
    let canceled = false;
    events[name]({ preventDefault() { canceled = true; } });
    return canceled;
  };
  function check(expected) {
    assert.equal(blocked('beforeunload'), expected);
    assert.equal(blocked('prompt-studio-reload'), expected);
    assert.equal(control('#save-status').textContent === '所有更改已保存', !expected);
  }
  check(false);
  run(`
    const store = new Map();
    const storage = () => ({
      getItem: key => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, value),
      removeItem: key => store.delete(key),
    });
    const locks = { request: (_, write) => Promise.resolve().then(write) };
    const open = () => createPreviewDraft('甲', variablePreferences(storage), previewMemory(storage), locks);
    const draft = open(), other = open();
    previewDrafts.set('甲', draft);
    other.values = { background: '订单导出' };
  `);
  await run('other.save()');
  const saving = run("draft.values = { background: '库存统计' }; persistPreview(draft, new Set())");
  check(true);
  await saving;
  assert.match(control('#error-banner').innerHTML, /background/);
  run("nodeId = '乙'; updateSaveFeedback()");
  check(true);
  for (const area of ['prompts', 'library', 'principles']) {
    run("workspaceView = '" + area + "'; updateSaveFeedback()");
    assert.match(control('#error-banner').innerHTML, /甲审查/);
    assert.match(control('#error-banner').innerHTML, /返回预览/);
    check(true);
  }
  run("showPreviewDraft('甲'); updateSaveFeedback()");
  assert.equal(run('nodeId'), '甲');
  assert.equal(run('view'), 'preview');
  assert.match(control('#error-banner').innerHTML, /放弃本页修改/);
  assert.equal(run("variableValue('background')"), '库存统计');
  run("discardPreviewDraft('甲'); modalSubmit(); updateSaveFeedback()");
  assert.equal(run("variableValue('background')"), '订单导出');
  control('#dialog').close();
  check(false);
  assert.equal(control('#error-banner').hidden, true);
});

test('普通预览与索引共用变量标记，悬停名称和正文安全转义，复制不含标记', async () => {
  const source = { id: 'p', name: '审查', description: '', content: '对{{范围}}审查\n{{空"<&}}', variableValues: { 范围: '原文' } };
  const link = { id: 'i', name: '验收', description: '', content: '', targetId: 'p', variableValues: { 范围: '<示例>&' } };
  const data = { version: 3, prompts: [source, link] };
  const { run, copied } = await editor(async () => Response.json({ data, revision: '1' }));
  for (const indexed of [false, true]) {
    if (indexed) run('indexPreview = { owner: resolvePrompt(data.prompts[1], data.prompts) }; render()');
    const value = indexed ? '&lt;示例&gt;&amp;' : '原文';
    assert.equal(run('previewLineHtml(previewGroups[0][0])'),
      `对<mark class="preview-variable" title="{{范围}}">${value}</mark>审查`);
    assert.equal(run('previewLineHtml(previewGroups[1][0])'),
      '<mark class="preview-variable is-missing" title="{{空&quot;&lt;&amp;}}">{{空&quot;&lt;&amp;}}</mark>');
    run('setPreviewSelection(previewGroups, previewGroups[1][0], false)');
    await run('copyPrompt()');
  }
  assert.deepEqual(copied, ['对原文审查', '对<示例>&审查']);
});

test('索引弹窗按有效默认值复制，目标更新后阻止旧副本，改指向后隔离同名变量', async () => {
  const source = { id: 'p', name: '审查', description: '', content: '{{范围}} / {{依据}}', variableValues: { 范围: '通用', 依据: '原始任务' } };
  const link = { id: 'entry', name: '验收', description: '', content: '', targetId: 'p', variableValues: { 范围: '开发' } };
  const other = { ...source, id: 'other', name: '其他', variableValues: { 范围: '其他', 依据: '新任务' } };
  const data = { version: 3, prompts: [link, source, other] };
  const { run, copied } = await editor(async () => Response.json({ data, revision: JSON.stringify(data) }));
  run(`
    indexPreview = { owner: resolvePrompt(data.prompts[0], data.prompts) };
    renderIndexPreview = () => {
      indexPreview.overrides = data.prompts[0].variableValues;
      render();
    };
    renderIndexPreview();
  `);
  await run('copyPrompt()');
  assert.deepEqual(copied, ['开发 / 原始任务']);
  source.content = '更新 {{范围}} / {{依据}}';
  source.variableValues.依据 = '最新要求';
  await run('copyPrompt()');
  assert.equal(copied.length, 1);
  await run('copyPrompt()');
  assert.equal(copied.at(-1), '更新 开发 / 最新要求');
  run("previewDraft(prompt()).values = { 范围: '临时范围' }; render()");
  await run('copyPrompt()');
  assert.equal(copied.at(-1), '更新 临时范围 / 最新要求');
  link.targetId = other.id;
  link.variableValues = {};
  await run('copyPrompt()');
  assert.equal(copied.length, 3);
  await run('copyPrompt()');
  assert.equal(copied.at(-1), '其他 / 新任务');
  run("indexPreview = null; render()");
  await run('copyPrompt()');
  assert.equal(copied.at(-1), '更新 通用 / 最新要求');
});
