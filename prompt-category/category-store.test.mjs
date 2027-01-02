import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renameCategory, removeCategory, moveCategoryInto } from './category-store.mjs';
import { nodeRows, moveNode, copyImportedNodes } from './node-store.mjs';
import { validateStore, projectData } from './schema.mjs';

test('分类整体移入后成为首个分组，保留子树、同级顺序、正文和变量', () => {
  const store = { version: 3, categories: ['目标', '来源', '其他'], categoryOrder: ['其他', '来源', '目标'], prompts: [
    { id: 'a', name: '原提示词', category: '目标', description: '', content: '原内容' },
    { id: 'b', name: '下级', category: '来源', parentId: 'c', description: '', content: '{{x}}', variableValues: { x: '值' } },
    { id: 'c', name: '分组', category: '来源', isPrompt: false, description: '', content: '' },
    { id: 'd', name: '同级', category: '来源', description: '', content: '正文' },
  ] };
  moveCategoryInto(store, '来源', '目标', 'group');
  const saved = validateStore(JSON.parse(JSON.stringify(projectData(store))));
  assert.deepEqual(saved.categories, ['目标', '其他']);
  assert.deepEqual(saved.categoryOrder, ['其他', '目标']);
  const { rows } = nodeRows(saved.prompts);
  assert.deepEqual(rows.map(({ entry, depth }) => [entry.id, depth]), [['group', 0], ['c', 1], ['b', 2], ['d', 1], ['a', 0]]);
  assert.equal(rows[0].entry.name, '来源');
  assert.equal(rows[0].entry.isPrompt, false);
  assert.ok(rows.every(({ entry }) => entry.category === '目标'));
  assert.equal(rows[2].entry.content, '{{x}}');
  assert.deepEqual(rows[2].entry.variableValues, { x: '值' });
  assert.equal(rows[3].entry.content, '正文');
});

test('支持从隐式分类移入空分类，拒绝无效目标或同名冲突时不改动原数据', () => {
  const store = { categories: ['空', '目标'], prompts: [
    { id: 'a', name: '说明', category: '来源' },
    { id: 'b', name: '来源', category: '目标' },
  ] };
  const original = structuredClone(store);
  for (const [source, destination] of [['空', '目标'], ['来源', '来源'], ['', '目标'], ['来源', ''], ['来源', '无'], ['来源', '目标']]) {
    assert.throws(() => moveCategoryInto(store, source, destination, 'group'));
    assert.deepEqual(store, original);
  }
  assert.throws(() => moveCategoryInto(store, '来源', '空', 'a'));
  assert.deepEqual(store, original);
  moveCategoryInto(store, '来源', '空', 'group');
  assert.equal(store.prompts[1].parentId, 'group');
  assert.equal(store.prompts[1].category, '空');
  assert.deepEqual(store.categories, ['空', '目标']);
});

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

function directoryStore() {
  return { version: 3, categories: ['开发', '审查', '其他'], prompts: [
    { id: 'group', name: '入口', category: '开发', isPrompt: false, description: '', content: '原正文' },
    { id: 'link', name: '审查目录', category: '开发', parentId: 'group', categoryTarget: '审查', description: '', content: '' },
    { id: 'review', name: '审查内容', category: '审查', description: '', content: '审查正文' },
  ] };
}

test('目录索引独立保存，导入后保留上级和分类指向，目标改名和删除同步生效', () => {
  const saved = validateStore(JSON.parse(JSON.stringify(projectData(directoryStore()))));
  let seq = 0;
  saved.prompts = copyImportedNodes(saved.prompts, () => String(++seq));
  const [group, link, review] = saved.prompts;
  assert.equal(link.parentId, group.id);
  assert.equal(link.categoryTarget, '审查');
  renameCategory(saved, '审查', '通用审查');
  assert.equal(link.categoryTarget, '通用审查');
  validateStore(saved);
  removeCategory(saved, '通用审查');
  assert.deepEqual(saved.prompts, [group, review]);
  assert.equal(group.isPrompt, undefined);
  assert.equal(group.content, '原正文');
  assert.equal(review.category, undefined);
  validateStore(saved);
});

test('目录索引可以移动和排序，不能移入目标分类、作为上级或留下失效指向', () => {
  const store = directoryStore();
  const original = structuredClone(store);
  assert.throws(() => moveNode(store, 'group', { category: '审查' }), /目录索引/);
  assert.throws(() => moveNode(store, 'review', { parentId: 'link' }), /索引/);
  assert.throws(() => moveCategoryInto(store, '审查', '其他', 'new'), /目录索引/);
  assert.throws(() => moveCategoryInto(store, '开发', '审查', 'new'), /目录索引/);
  assert.deepEqual(store, original);
  moveNode(store, 'link', { category: '开发', beforeId: 'group' });
  assert.equal(store.prompts[0].id, 'link');
  moveNode(store, 'link', { category: '其他' });
  assert.equal(store.prompts.at(-1).categoryTarget, '审查');
  validateStore(store);
});

test('拒绝目录索引指向不存在的分类、指向自身、混用类型、携带正文或被其他索引引用', () => {
  for (const patch of [{ categoryTarget: '无' }, { categoryTarget: '开发' }, { isPrompt: false },
    { targetId: 'review' }, { content: '正文' }, { variableValues: { 变量: '值' } }]) {
    const store = directoryStore();
    Object.assign(store.prompts[1], patch);
    assert.throws(() => validateStore(store), /索引|目录/);
  }
  const store = directoryStore();
  store.prompts.push({ id: 'ref', name: '引用', description: '', content: '', targetId: 'link' });
  assert.throws(() => validateStore(store), /普通提示词/);
  store.prompts[3] = { id: 'child', name: '下级', description: '', content: '', category: '开发', parentId: 'link' };
  assert.throws(() => validateStore(store), /索引不能作为上级/);
});
