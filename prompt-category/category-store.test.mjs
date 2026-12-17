import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renameCategory, removeCategory } from './category-store.mjs';

test('rename and delete categories preserve nodes, prompts and their order', () => {
  const store = { categories: ['开发', '内容'], categoryOrder: ['内容', '', '开发'], prompts: [
    { id: 'a', category: '开发', content: '重要内容' },
    { id: 'b', content: '' }, { id: 'c', category: '内容', content: '' }, { id: 'd', category: '开发', content: '' },
  ] };
  const original = structuredClone(store.prompts);
  assert.equal(renameCategory(store, '开发', ' 工程 '), '工程');
  assert.deepEqual(store.categoryOrder, ['内容', '', '工程']);
  assert.equal(store.prompts[0].category, '工程');
  assert.equal(store.prompts[3].category, '工程');
  const beforeInvalid = structuredClone(store);
  for (const name of ['', '内容', 'x'.repeat(121)]) assert.throws(() => renameCategory(store, '工程', name));
  assert.deepEqual(store, beforeInvalid);
  removeCategory(store, '工程');
  assert.deepEqual(store.categories, ['内容']);
  assert.deepEqual(store.categoryOrder, ['内容', '']);
  for (const node of original) if (node.category === '开发') delete node.category;
  assert.deepEqual(store.prompts, original);
  assert.throws(() => removeCategory(store, ''));
});

test('legacy and empty categories can be renamed and removed', () => {
  const store = { prompts: [{ id: 'f', category: '旧分类' }], categories: ['空分类'] };
  renameCategory(store, '旧分类', '新分类');
  renameCategory(store, '空分类', '空分类二');
  removeCategory(store, '空分类二');
  assert.deepEqual(store.categories, ['新分类']);
  assert.equal(store.prompts[0].category, '新分类');
});
