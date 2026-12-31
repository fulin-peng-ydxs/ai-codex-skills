import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateStore, validateStore, projectData, projectPrompt } from './schema.mjs';
test('legacy flows become distinct categories with all node and prompt data retained', () => {
  const old = { version: 1, categories: ['旧分组'], flows: [
    { id: 'f1', name: '开发', description: '', category: '旧分组', color: 'blue', nodes: [
      { id: 'n1', name: '需求', description: '描述', prompts: [{ id: 'p1', name: '第一版', content: '{{主题}}' }, { id: 'p2', name: '第二版', content: '保留正文' }] },
      { id: 'n2', name: '实现', description: '', prompts: [] },
    ] },
    { id: 'f2', name: '开发', description: '', color: 'green', nodes: [] },
  ] };
  const snapshot = structuredClone(old);
  const next = migrateStore(old);
  assert.deepEqual(old, snapshot);
  assert.deepEqual(next.categories, ['开发', '开发 (2)']);
  assert.deepEqual(next.categoryOrder, ['开发', '开发 (2)', '']);
  assert.deepEqual(next.prompts.map(p => [p.id, p.name, p.content]), [
    ['n1', '需求 · 第一版', '{{主题}}'], ['p2', '需求 · 第二版', '保留正文'], ['n2', '实现', ''],
  ]);
  assert.equal(next.prompts[1].description, '描述');
  assert.equal(next.prompts[0].category, '开发');
  assert.equal(migrateStore(next), next);
  assert.equal(validateStore(next), next);
});

test('v2 splits siblings, retains links and variables, and v3 rejects nested prompts', () => {
  const base = { description: '', category: '开发' };
  const variables = { variableValues: { x: '初始' }, previewVariableValues: { x: '' }, variableHeights: { x: 180 } };
  const old = { version: 2, nodes: [
    { ...base, color: 'blue', id: 'child', parentId: 'root', name: '下级', prompts: [] },
    { ...base, color: 'blue', id: 'root', name: '任务', prompts: [
      { id: 'a', name: '默认', content: '第一条' },
      { id: 'b', name: '草稿', content: '{{x}}', ...variables },
    ] },
  ] };
  const snapshot = structuredClone(old);
  const result = migrateStore(old);
  assert.deepEqual(old, snapshot);
  assert.equal(result.version, 3);
  assert.deepEqual(result.prompts.map(p => p.id), ['child', 'root', 'b']);
  assert.equal(result.prompts[0].parentId, 'root');
  assert.equal(result.prompts[1].name, '任务');
  assert.deepEqual(JSON.parse(JSON.stringify(result.prompts[2])), {
    ...base, id: 'b', name: '任务 · 草稿', content: '{{x}}', ...variables,
  });
  result.prompts[0].prompts = [];
  assert.throws(() => validateStore(result), /一份正文/);
  assert.throws(() => validateStore(old), /v3/);
});

test('v3 import retains browser preferences until migration and exports only project fields', () => {
  const prompt = { id: 'a', name: '任务', description: '', content: '{{color}}', variableValues: { color: '编辑' } };
  const prefs = { previewVariableValues: { color: '' }, variableHeights: { color: 180 } };
  const input = { version: 3, prompts: [{ ...prompt, ...prefs, color: 'green' }] };
  const data = migrateStore(input);
  assert.deepEqual(data.prompts[0], { ...prompt, ...prefs });
  assert.deepEqual(JSON.parse(JSON.stringify(projectData(data))), { version: 3, prompts: [prompt] });
  assert.equal(input.prompts[0].color, 'green');
});

test('删除、重命名和恢复占位符时，导出仅包含正文中的默认值，编辑值仍可复用', () => {
  const prompt = { id: 'p', name: '任务', content: '{{目标}}', variableValues: { 目标: '原值', 空值: '' } };
  function exported() {
    const single = JSON.parse(JSON.stringify(projectPrompt(prompt)));
    const workspace = JSON.parse(JSON.stringify(projectData({ prompts: [prompt] })));
    assert.deepEqual(single, workspace.prompts[0]);
    return single.variableValues;
  }
  assert.deepEqual(exported(), { 目标: '原值' });
  prompt.content = '无变量';
  assert.deepEqual(exported(), {});
  prompt.content = '{{范围}}';
  assert.deepEqual(exported(), {});
  prompt.variableValues.范围 = '新值';
  assert.deepEqual(exported(), { 范围: '新值' });
  prompt.content = '{{\n 目标 }}、{{目标}}、{{空值}}';
  assert.deepEqual(exported(), { 目标: '原值', 空值: '' });
  assert.deepEqual(prompt.variableValues, { 目标: '原值', 空值: '', 范围: '新值' });
});

test('offline migration cleans preferences from project and recoverable legacy backup', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'prompt-migrate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'scripts'));
  await mkdir(join(dir, 'data'));
  for (const file of ['scripts/migrate-v2.mjs', 'schema.mjs', 'category-store.mjs', 'node-store.mjs', 'common-content-store.mjs']) {
    await copyFile(new URL(file, import.meta.url), join(dir, file));
  }
  const values = { variableHeights: '编辑', previewVariableValues: '保留' };
  const entry = { id: 'p', name: '默认', content: '{{variableHeights}}{{previewVariableValues}}', variableValues: values };
  const old = { version: 2, nodes: [{ id: 'n', name: '任务', description: '', color: 'blue', prompts: [entry] }] };
  const expectedBackup = structuredClone(old);
  entry.previewVariableValues = { variableHeights: '预览' };
  entry.variableHeights = { variableHeights: 220 };
  const file = join(dir, 'data/categories.json');
  await writeFile(file, JSON.stringify(old));
  const run = () => execFileSync(process.execPath, ['scripts/migrate-v2.mjs'], { cwd: dir, encoding: 'utf8' });
  const { backup } = JSON.parse(run());
  const recovered = JSON.parse(await readFile(backup, 'utf8'));
  assert.deepEqual(recovered, expectedBackup);
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(saved, JSON.parse(JSON.stringify(migrateStore(recovered))));
  assert.deepEqual(saved.prompts[0].variableValues, values);
  assert.ok(!Object.hasOwn(saved.prompts[0], 'color'));
  assert.match(run(), /无需迁移/);
});
