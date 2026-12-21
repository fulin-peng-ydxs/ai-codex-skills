import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './server.mjs';
import { validateStore } from './schema.mjs';

test('workspace guide persists separately, detects editor and window conflicts, and protects rejected writes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'prompt-guide-test-'));
  const dataFile = join(directory, 'categories.json');
  const guideFile = join(directory, 'guide.json');
  const readGuideContent = async () => JSON.parse(await readFile(guideFile, 'utf8')).content;
  const data = { version: 3, prompts: [] };
  const original = '# 使用指南\n\n保留现有说明。\n';
  await writeFile(dataFile, JSON.stringify(data));
  await writeFile(guideFile, JSON.stringify({ version: 1, content: original }), { mode: 0o600 });
  const server = createApp({ dataFile });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const get = async (path) => (await fetch(`${url}/api/${path}`)).json();
  const put = (path, payload, headers = {}) => fetch(`${url}/api/${path}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload),
  });
  try {
    const guide = await get('guide');
    const store = await get('store');
    assert.equal(guide.content, original);
    const content = '# AI 场景使用指南\r\n\r\n- **维护指南**：中文 🌱 {{保留原文}}\r\n';
    assert.equal((await put('guide', { content, revision: guide.revision, path: dataFile })).status, 200);
    assert.equal(await readGuideContent(), content);
    assert.equal((await stat(guideFile)).mode & 0o777, 0o600);
    assert.equal((await get('store')).revision, store.revision);
    assert.deepEqual((await get('store')).data, data);
    assert.equal((await put('store', { data, revision: store.revision })).status, 200);
    assert.equal(await readGuideContent(), content);
    assert.equal((await put('guide', { content: '过期版本', revision: guide.revision })).status, 409);
    const latest = await get('guide');
    await writeFile(guideFile, JSON.stringify({ version: 1, content: '# 外部编辑器更新\n' }));
    assert.equal((await put('guide', { content: '不得覆盖外部修改', revision: latest.revision })).status, 409);
    assert.equal(await readGuideContent(), '# 外部编辑器更新\n');
    const external = await get('guide');
    for (const invalid of [null, 5, {}, []]) {
      assert.equal((await put('guide', { content: invalid, revision: external.revision })).status, 400);
    }
    assert.equal((await put('guide', { content: '禁止跨站写入', revision: external.revision }, { Origin: 'https://untrusted.example' })).status, 403);
    assert.equal((await put('guide', { content: 'x'.repeat(5 * 1024 * 1024), revision: external.revision })).status, 413);
    assert.equal(await readGuideContent(), '# 外部编辑器更新\n');
    const writes = await Promise.all([put('guide', { content: '窗口一', revision: external.revision }), put('guide', { content: '窗口二', revision: external.revision })]);
    assert.deepEqual(writes.map((response) => response.status).sort(), [200, 409]);
    const current = await get('guide');
    assert.equal((await put('guide', { content: '', revision: current.revision })).status, 200);
    assert.equal(await readGuideContent(), '');
    assert.deepEqual(JSON.parse(await readFile(guideFile, 'utf8')), { version: 1, content: '' });
    await assert.rejects(readFile(join(directory, 'README.md')), { code: 'ENOENT' });
    for (const malformed of ['{broken', JSON.stringify({ version: 1, content: null }), JSON.stringify({ version: 2, content: 'wrong version' })]) {
      await writeFile(guideFile, malformed);
      assert.equal((await fetch(`${url}/api/guide`)).status, 500);
      assert.equal((await put('guide', { content: '不得覆盖损坏数据', revision: current.revision })).status, 500);
      assert.equal(await readFile(guideFile, 'utf8'), malformed);
    }
    await rm(guideFile);
    assert.equal((await fetch(`${url}/api/guide`)).status, 500);
    assert.deepEqual((await get('store')).data, data);
    assert.equal((await fetch(`${url}/data/guide.json`)).status, 404);
    assert.equal((await fetch(`${url}/markdown.mjs`)).status, 200);
    assert.equal((await fetch(`${url}/preview.mjs`)).status, 200);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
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
      { id: 'n2', isPrompt: false, name: '第二步先执行', description: '', color: 'blue', category: '内容创作', content: '中文跨字节保存：{{主题}} 🌱', variableValues: { 主题: '独立值一', 空值: '' }, previewVariableValues: { 主题: '预览值', 空值: '' }, variableHeights: { 主题: 240, 空值: 120 } },
      { id: 'n1', name: '第一步后执行', description: '', color: 'blue', content: '{{主题}}', variableValues: { 主题: '独立值二' }, variableHeights: { 主题: 320 } },
      { id: 'child-a', parentId: 'n2', name: '子提示词一', description: '', color: 'blue', category: '内容创作', content: '' },
      { id: 'child-b', parentId: 'n2', name: '子提示词二', description: '', color: 'blue', category: '内容创作', content: '' },
      { id: 'grandchild', parentId: 'child-a', name: '孙提示词', description: '', color: 'blue', category: '内容创作', content: '' },
    ] };
    const saved = await put(data, first.revision);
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
