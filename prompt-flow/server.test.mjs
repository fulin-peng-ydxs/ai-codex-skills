import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './server.mjs';
import { validateStore } from './schema.mjs';

test('JSON API persists hierarchy, serializes competing saves and protects rejected writes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'prompt-flow-test-'));
  const dataFile = join(directory, 'workflows.json');
  const initial = { version: 1, flows: [] };
  await writeFile(dataFile, JSON.stringify(initial));
  const server = createApp({ dataFile });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const put = (data, revision, headers = {}) => fetch(`${url}/api/store`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ data, revision }),
  });
  try {
    const first = await (await fetch(`${url}/api/store`)).json();
    const data = { version: 1, categories: ['内容创作', '空分类'], categoryOrder: ['空分类', '', '内容创作'], flows: [{ id: 'f', name: '流程', description: '', color: 'blue', category: '内容创作', nodes: [
      { id: 'n2', name: '第二步先执行', description: '', prompts: [{ id: 'p', name: '提示词', content: '中文跨字节保存：{{主题}} 🌱' }] },
      { id: 'n1', name: '第一步后执行', description: '', prompts: [] },
    ] }] };
    const saved = await put(data, first.revision);
    assert.equal(saved.status, 200);
    const next = await saved.json();
    assert.deepEqual(JSON.parse(await readFile(dataFile, 'utf8')), data);
    assert.deepEqual((await (await fetch(`${url}/api/store`)).json()).data, data);
    const writes = await Promise.all([put(initial, next.revision), put(initial, next.revision)]);
    assert.deepEqual(writes.map((response) => response.status).sort(), [200, 409]);
    assert.equal((await put(data, first.revision)).status, 409);
    const current = await (await fetch(`${url}/api/store`)).json();
    const malformed = structuredClone(data);
    malformed.flows[0].nodes[0].prompts[0].id = 'f';
    assert.equal((await put(malformed, current.revision)).status, 400);
    assert.equal((await put(data, current.revision, { Origin: 'https://untrusted.example' })).status, 403);
    assert.equal((await fetch(`${url}/data/workflows.json`)).status, 404);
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
  for (const data of [null, {}, { version: 2, flows: [] }, { version: 1, flows: [null] }, { version: 1, flows: [{ id: 'x', name: ' ', description: '', color: 'blue', nodes: [] }] }]) {
    assert.throws(() => validateStore(data));
  }
  assert.deepEqual(validateStore({ version: 1, flows: [] }), { version: 1, flows: [] });
});


test('categories remain optional for legacy imports and reject invalid values', () => {
  const data = { version: 1, flows: [{ id: 'f', name: '流程', description: '', color: 'blue', nodes: [] }] };
  assert.equal(validateStore(data), data);
  assert.equal(Object.hasOwn(data.flows[0], 'category'), false);
  for (const category of ['', '产品设计', 'A & B <测试>']) {
    data.flows[0].category = category;
    assert.equal(validateStore(data).flows[0].category, category);
  }
  for (const category of [null, 42, {}, [], '字'.repeat(41)]) {
    data.flows[0].category = category;
    assert.throws(() => validateStore(data), /流程分类/);
  }
});


test('category order accepts uncategorized and rejects duplicate or invalid entries', () => {
  const data = { version: 1, flows: [], categoryOrder: ['产品', '', '开发'] };
  assert.deepEqual(validateStore(data).categoryOrder, ['产品', '', '开发']);
  for (const categoryOrder of [['重复', '重复'], [null], [3], ['字'.repeat(41)], '分类']) {
    assert.throws(() => validateStore({ ...data, categoryOrder }));
  }
});
