import { test } from 'node:test';
import assert from 'node:assert/strict';
import { migrateStore, validateStore } from './schema.mjs';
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
  assert.deepEqual(next.nodes.map(({ category, color, ...node }) => node), old.flows.flatMap(f => f.nodes));
  assert.equal(next.nodes[0].category, '开发');
  assert.equal(migrateStore(next), next);
  assert.equal(validateStore(next), next);
});
