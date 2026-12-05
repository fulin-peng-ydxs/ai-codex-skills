import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renameCategory, removeCategory } from './category-store.mjs';

test('rename and delete categories retain every flow, node, prompt and ordering', () => {
  const store = { categories: ['开发', '内容'], categoryOrder: ['内容', '', '开发'], nodes: [
    { id: 'a', category: '开发', nodes: [{ id: 'n', prompts: [{ id: 'p', content: '重要内容' }] }] },
    { id: 'b', nodes: [] }, { id: 'c', category: '内容', nodes: [] }, { id: 'd', category: '开发', nodes: [] },
  ] };
  const original = structuredClone(store.nodes);
  assert.equal(renameCategory(store, '开发', ' 工程 '), '工程');
  assert.deepEqual(store.categoryOrder, ['内容', '', '工程']);
  assert.equal(store.nodes[0].category, '工程');
  assert.equal(store.nodes[3].category, '工程');
  const beforeInvalid = structuredClone(store);
  for (const name of ['', '内容', 'x'.repeat(121)]) assert.throws(() => renameCategory(store, '工程', name));
  assert.deepEqual(store, beforeInvalid);
  removeCategory(store, '工程');
  assert.deepEqual(store.categories, ['内容']);
  assert.deepEqual(store.categoryOrder, ['内容', '']);
  for (const flow of original) if (flow.category === '开发') delete flow.category;
  assert.deepEqual(store.nodes, original);
  assert.throws(() => removeCategory(store, ''));
});

test('legacy and empty categories can be renamed and removed', () => {
  const store = { nodes: [{ id: 'f', category: '旧分类' }], categories: ['空分类'] };
  renameCategory(store, '旧分类', '新分类');
  renameCategory(store, '空分类', '空分类二');
  removeCategory(store, '空分类二');
  assert.deepEqual(store.categories, ['新分类']);
  assert.equal(store.nodes[0].category, '新分类');
});
