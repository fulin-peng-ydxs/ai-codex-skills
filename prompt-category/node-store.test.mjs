import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateStore, migrateStore, projectData, resolvePrompt } from './schema.mjs';
import { nodeRows, nodeAncestors, subtreeIds, moveNode, removeNode, copyImportedNodes } from './node-store.mjs';
import { renameCategory, removeCategory } from './category-store.mjs';

const node = (id, parentId, category = '开发') => ({ id, name: id, description: '', category, ...(parentId ? { parentId } : {}), content: '' });
const fixture = () => ({ version: 3, categories: ['开发', '内容'], prompts: [node('root'), node('a', 'root'), node('a1', 'a'), node('b', 'root'), node('other', undefined, '内容')] });
const ids = (rows) => rows.map(({ entry }) => entry.id);

test('multiple children, deeper nesting and child-first imports preserve sibling order', () => {
  const store = fixture();
  store.prompts.unshift(store.prompts.splice(2, 1)[0]);
  assert.equal(validateStore(store), store);
  assert.equal(migrateStore(store), store);
  const { rows } = nodeRows(store.prompts);
  assert.deepEqual(ids(rows), ['root', 'a', 'a1', 'b', 'other']);
  assert.deepEqual(rows.map((row) => row.depth), [0, 1, 2, 1, 0]);
  assert.deepEqual(nodeAncestors(store.prompts, 'a1').map((entry) => entry.id), ['root', 'a']);
});

test('reject orphan, non-node parent, cycle, cross-category and malformed parent links', () => {
  for (const parentId of ['missing', 'p', 'a1', 'a', null, '', 1, [], {}]) {
    const store = fixture();
    store.prompts[1].parentId = parentId;
    assert.throws(() => validateStore(store));
  }
  const store = fixture();
  store.prompts[1].parentId = 'other';
  assert.throws(() => validateStore(store), /同一个分类/);
});

test('search reveals matching descendants with ancestors without changing collapse state', () => {
  const store = fixture(), collapsed = new Set(['root', 'a']);
  store.prompts[2].content = '唯一路径关键字';
  assert.deepEqual(ids(nodeRows(store.prompts, { collapsed }).rows), ['root', 'other']);
  const search = nodeRows(store.prompts, { search: '唯一路径', collapsed });
  assert.deepEqual(ids(search.rows), ['root', 'a', 'a1']);
  assert.deepEqual([...search.matches], ['a1']);
  assert.deepEqual([...collapsed], ['root', 'a']);
  assert.deepEqual(ids(nodeRows(store.prompts, { search: '找不到' }).rows), []);
});

test('move a subtree across parents and categories, sort siblings and promote to root', () => {
  const store = fixture();
  assert.equal(moveNode(store, 'a', { parentId: 'other' }), true);
  assert.equal(store.prompts.find((entry) => entry.id === 'a').parentId, 'other');
  assert.deepEqual(store.prompts.filter((entry) => ['a', 'a1'].includes(entry.id)).map((entry) => entry.category), ['内容', '内容']);
  assert.equal(store.prompts.find((entry) => entry.id === 'a1').parentId, 'a');
  validateStore(store);
  moveNode(store, 'a', { parentId: 'root', beforeId: 'b' });
  assert.deepEqual(ids(nodeRows(store.prompts).rows), ['root', 'a', 'a1', 'b', 'other']);
  moveNode(store, 'b', { parentId: 'root', beforeId: 'a' });
  assert.deepEqual(ids(nodeRows(store.prompts).rows), ['root', 'b', 'a', 'a1', 'other']);
  moveNode(store, 'a', { category: '', beforeId: undefined });
  assert.equal('parentId' in store.prompts.find((entry) => entry.id === 'a'), false);
  assert.equal('category' in store.prompts.find((entry) => entry.id === 'a1'), false);
  validateStore(store);
});

test('invalid destinations leave all data untouched', () => {
  for (const destination of [{ parentId: 'a' }, { parentId: 'a1' }, { parentId: 'missing' }, { parentId: 'root', beforeId: 'a1' }, { parentId: 'root', beforeId: 'other' }]) {
    const store = fixture(), before = structuredClone(store);
    assert.throws(() => moveNode(store, 'a', destination));
    assert.deepEqual(store, before);
  }
});

test('delete a subtree, rename and delete its category without orphaned descendants', () => {
  const store = fixture();
  renameCategory(store, '开发', '工程');
  validateStore(store);
  removeCategory(store, '工程');
  validateStore(store);
  assert.deepEqual([...removeNode(store, 'a')].sort(), ['a', 'a1']);
  assert.deepEqual(store.prompts.map((entry) => entry.id), ['root', 'b', 'other']);
  validateStore(store);
  assert.deepEqual([...subtreeIds(store.prompts, 'root')].sort(), ['b', 'root']);
});

test('import remaps all parent links and prompt identities, keeping original data intact', () => {
  const original = fixture(), snapshot = structuredClone(original);
  Object.assign(original.prompts[2], { content: '{{主题}}', variableValues: { 主题: '内容' }, variableHeights: { 主题: 220 } });
  const expected = structuredClone(original);
  original.prompts.reverse();
  let counter = 0;
  const copied = copyImportedNodes(original.prompts, () => `new-${counter++}`);
  const store = { ...snapshot, prompts: [...original.prompts, ...copied] };
  validateStore(store);
  const copiedChild = copied.find((entry) => entry.name === 'a1');
  assert.equal(copied.find((entry) => entry.id === copiedChild.parentId).name, 'a');
  assert.deepEqual(copiedChild.variableValues, { 主题: '内容' });
  assert.deepEqual(copiedChild.variableHeights, { 主题: 220 });
  assert.deepEqual([...original.prompts].reverse(), expected.prompts);
});

test('the 10000-node capacity supports deep trees without recursive stack overflow', () => {
  const nodes = Array.from({ length: 10000 }, (_, i) => node(`n${i}`, i ? `n${i - 1}` : undefined));
  validateStore({ version: 3, prompts: nodes });
  assert.equal(nodeRows(nodes).rows.length, 10000);
  assert.equal(nodeAncestors(nodes, 'n9999').length, 9999);
  assert.equal(subtreeIds(nodes, 'n0').size, 10000);
});

test('仅分组保留正文和变量，搜索不匹配隐藏正文，导入后仍关联下级', () => {
  const store = fixture();
  const root = store.prompts[0];
  Object.assign(root, { isPrompt: false, content: '隐藏正文{{主题}}', variableValues: { 主题: '材料' } });
  let nextId = 0;
  const copied = copyImportedNodes(store.prompts, () => String(++nextId));
  validateStore({ version: 3, prompts: copied });
  assert.equal(copied[0].isPrompt, false);
  assert.equal(copied[1].parentId, copied[0].id);
  assert.equal(copied[0].content, root.content);
  assert.deepEqual(copied[0].variableValues, root.variableValues);
  assert.equal(nodeRows(copied, { search: '隐藏正文' }).rows.length, 0);
  assert.deepEqual(ids(nodeRows(copied, { search: 'a1' }).rows), ['1', '2', '3']);
});

test('只有非叶子节点允许设为分组，旧数据默认可打开正文', () => {
  const store = fixture();
  validateStore(store);
  store.prompts[0].isPrompt = 'false';
  assert.throws(() => validateStore(store), /布尔值/);
  store.prompts[0].isPrompt = true;
  store.prompts[2].isPrompt = false;
  assert.throws(() => validateStore(store), /子项/);
});

test('移动或删除最后一个子项才恢复提示词，移动分组保留类型', () => {
  const store = fixture();
  const [root, group] = store.prompts;
  root.isPrompt = group.isPrompt = false;
  group.content = '保留的提示词';
  moveNode(store, 'a', { parentId: 'root' });
  assert.equal(root.isPrompt, false);
  moveNode(store, 'a', { parentId: 'other' });
  assert.equal(root.isPrompt, false);
  assert.equal(group.isPrompt, false);
  removeNode(store, 'b');
  assert.equal(root.isPrompt, undefined);
  moveNode(store, 'a1', { parentId: 'root' });
  assert.equal(group.isPrompt, undefined);
  assert.equal(group.content, '保留的提示词');
  validateStore(store);
});

test('命中分组或分类展示下属整棵树，命中子项仅保留路径并按实际子项计数', () => {
  const { prompts } = fixture();
  Object.assign(prompts[0], { name: '结果验收', isPrompt: false });
  Object.assign(prompts[1], { name: '前端处理', isPrompt: false });
  prompts[2].name = '视觉审查';
  prompts.push(node('布局审查', 'a'), node('交互审查', 'a'));
  const collapsed = new Set(['root', 'a']);
  const find = search => nodeRows(prompts, { search, collapsed }).rows;
  assert.deepEqual(ids(find('前端处理')), ['root', 'a', 'a1', '布局审查', '交互审查']);
  assert.deepEqual(find('前端处理').map(row => row.childCount), [1, 3, 0, 0, 0]);
  assert.deepEqual(ids(find('结果验收')), ids(find('开发')));
  assert.deepEqual(ids(find('视觉审查')), ['root', 'a', 'a1']);
  assert.deepEqual(find('视觉审查').map(row => row.childCount), [1, 1, 0]);
  assert.deepEqual(ids(find('')), ['root', 'other']);
  prompts[1].isPrompt = true;
  assert.deepEqual(ids(find('前端处理')), ['root', 'a']);
  assert.equal(find('前端处理')[1].childCount, 0);
  prompts.push(node('未归档', undefined, ''));
  assert.deepEqual(ids(find('未分类')), ['未归档']);
});

test('索引跨分类移动、目标改名和整库导入后仍按 ID 引用，删除目标及其上级前检查引用', () => {
  const store = fixture();
  const link = { ...node('入口', undefined, '内容'), targetId: 'a', variableValues: { x: '特定场景' } };
  store.prompts.unshift(link);
  const target = store.prompts.find(p => p.id === 'a');
  target.content = '{{x}}';
  target.name = '更新后的名称';
  moveNode(store, link.id, { parentId: 'root', beforeId: 'b' });
  assert.deepEqual(ids(nodeRows(store.prompts).rows), ['root', 'a', 'a1', '入口', 'b', 'other']);
  moveNode(store, 'root', { category: '内容' });
  moveNode(store, link.id, { category: '开发' });
  validateStore(store);
  assert.equal(resolvePrompt(link, store.prompts).targetName, target.name);
  const before = structuredClone(store);
  assert.throws(() => removeNode(store, target.id), /入口/);
  assert.throws(() => removeNode(store, 'root'), /入口/);
  assert.throws(() => moveNode(store, target.id, { parentId: link.id }), /索引/);
  assert.deepEqual(store, before);

  const exported = JSON.parse(JSON.stringify(projectData(store)));
  let count = 0;
  const copied = copyImportedNodes(migrateStore(exported).prompts.reverse(), () => 'import-' + count++);
  const imported = copied.find(p => p.name === link.name);
  assert.equal(imported.targetId, copied.find(p => p.name === target.name).id);
  assert.notEqual(imported.targetId, target.id);
  assert.deepEqual(imported.variableValues, link.variableValues);
  validateStore({ ...store, prompts: [...store.prompts, ...copied] });
  removeNode(store, link.id);
  assert.ok(store.prompts.includes(target));
  removeNode(store, 'root');
  validateStore(store);
});

test('拒绝悬空、自引用、索引间引用、指向分组及自带正文的索引', () => {
  const store = fixture();
  store.prompts[0].isPrompt = false;
  store.prompts.push({ ...node('入口'), targetId: 'a' });
  for (const targetId of ['未找到', '自身', '入口', 'root', '', null]) {
    const item = { ...node('自身'), targetId };
    assert.throws(() => validateStore({ ...store, prompts: [...store.prompts, item] }), /索引/);
  }
  store.prompts.at(-1).content = '重复的正文';
  assert.throws(() => validateStore(store), /索引/);
});

test('索引显式空值覆盖、未配置变量继承，增删变量和正文变化同步到预览和导出', () => {
  const target = { ...node('源'), content: '{{甲}} {{乙}}', variableValues: { 甲: '1', 乙: '2' } };
  const link = { ...node('索引'), targetId: target.id, variableValues: { 甲: '' } };
  const prompts = [link, target];
  assert.deepEqual(resolvePrompt(link, prompts).variableValues, { 甲: '', 乙: '2' });
  target.variableValues.乙 = '新值';
  target.content = '更新 {{乙}} {{丙}}';
  target.variableValues.丙 = '3';
  const saved = JSON.parse(JSON.stringify(projectData({ prompts })));
  assert.deepEqual(saved.prompts[0].variableValues, {});
  assert.equal(saved.prompts[0].content, '');
  const updated = resolvePrompt(saved.prompts[0], saved.prompts);
  assert.equal(updated.content, target.content);
  assert.deepEqual(updated.variableValues, { 乙: '新值', 丙: '3' });
});
