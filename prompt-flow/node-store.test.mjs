import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateStore, migrateStore } from './schema.mjs';
import { nextPromptName, transferPrompt, MAX_NODE_PROMPTS, nodeRows, nodeAncestors, subtreeIds, moveNode, removeNode, copyImportedNodes } from './node-store.mjs';
import { renameCategory, removeCategory } from './category-store.mjs';

const node = (id, parentId, category = '开发') => ({ id, name: id, description: '', color: 'blue', category, ...(parentId ? { parentId } : {}), prompts: [] });
const fixture = () => ({ version: 2, categories: ['开发', '内容'], nodes: [node('root'), node('a', 'root'), node('a1', 'a'), node('b', 'root'), node('other', undefined, '内容')] });
const ids = (rows) => rows.map(({ entry }) => entry.id);

test('multiple children, deeper nesting and child-first imports preserve sibling order', () => {
  const store = fixture();
  store.nodes.unshift(store.nodes.splice(2, 1)[0]);
  assert.equal(validateStore(store), store);
  assert.equal(migrateStore(store), store);
  const { rows } = nodeRows(store.nodes);
  assert.deepEqual(ids(rows), ['root', 'a', 'a1', 'b', 'other']);
  assert.deepEqual(rows.map((row) => row.depth), [0, 1, 2, 1, 0]);
  assert.deepEqual(nodeAncestors(store.nodes, 'a1').map((entry) => entry.id), ['root', 'a']);
});

test('reject orphan, non-node parent, cycle, cross-category and malformed parent links', () => {
  for (const parentId of ['missing', 'p', 'a1', 'a', null, '', 1, [], {}]) {
    const store = fixture();
    store.nodes[1].parentId = parentId;
    store.nodes[0].prompts.push({ id: 'p', name: '提示词', content: '' });
    assert.throws(() => validateStore(store));
  }
  const store = fixture();
  store.nodes[1].parentId = 'other';
  assert.throws(() => validateStore(store), /同一个流程/);
});

test('search reveals matching descendants with ancestors without changing collapse state', () => {
  const store = fixture(), collapsed = new Set(['root', 'a']);
  store.nodes[2].prompts.push({ id: 'p', name: '调查', content: '唯一路径关键字' });
  assert.deepEqual(ids(nodeRows(store.nodes, { collapsed }).rows), ['root', 'other']);
  const search = nodeRows(store.nodes, { search: '唯一路径', collapsed });
  assert.deepEqual(ids(search.rows), ['root', 'a', 'a1']);
  assert.deepEqual([...search.matches], ['a1']);
  assert.deepEqual([...collapsed], ['root', 'a']);
  assert.deepEqual(ids(nodeRows(store.nodes, { search: '找不到' }).rows), []);
});

test('move a subtree across parents and categories, sort siblings and promote to root', () => {
  const store = fixture();
  assert.equal(moveNode(store, 'a', { parentId: 'other' }), true);
  assert.equal(store.nodes.find((entry) => entry.id === 'a').parentId, 'other');
  assert.deepEqual(store.nodes.filter((entry) => ['a', 'a1'].includes(entry.id)).map((entry) => entry.category), ['内容', '内容']);
  assert.equal(store.nodes.find((entry) => entry.id === 'a1').parentId, 'a');
  validateStore(store);
  moveNode(store, 'a', { parentId: 'root', beforeId: 'b' });
  assert.deepEqual(ids(nodeRows(store.nodes).rows), ['root', 'a', 'a1', 'b', 'other']);
  moveNode(store, 'b', { parentId: 'root', beforeId: 'a' });
  assert.deepEqual(ids(nodeRows(store.nodes).rows), ['root', 'b', 'a', 'a1', 'other']);
  moveNode(store, 'a', { category: '', beforeId: undefined });
  assert.equal('parentId' in store.nodes.find((entry) => entry.id === 'a'), false);
  assert.equal('category' in store.nodes.find((entry) => entry.id === 'a1'), false);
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
  assert.deepEqual(store.nodes.map((entry) => entry.id), ['root', 'b', 'other']);
  validateStore(store);
  assert.deepEqual([...subtreeIds(store.nodes, 'root')].sort(), ['b', 'root']);
});

test('import remaps all parent links and prompt identities, keeping original data intact', () => {
  const original = fixture(), snapshot = structuredClone(original);
  original.nodes[2].prompts.push({ id: 'p', name: '提示词', content: '{{主题}}', variableValues: { 主题: '内容' }, variableHeights: { 主题: 220 } });
  const expected = structuredClone(original);
  original.nodes.reverse();
  let counter = 0;
  const copied = copyImportedNodes(original.nodes, () => `new-${counter++}`);
  const store = { ...snapshot, nodes: [...original.nodes, ...copied] };
  validateStore(store);
  const copiedChild = copied.find((entry) => entry.name === 'a1');
  assert.equal(copied.find((entry) => entry.id === copiedChild.parentId).name, 'a');
  assert.deepEqual(copiedChild.prompts[0].variableValues, { 主题: '内容' });
  assert.deepEqual(copiedChild.prompts[0].variableHeights, { 主题: 220 });
  assert.deepEqual([...original.nodes].reverse(), expected.nodes);
});

test('the 10000-node capacity supports deep trees without recursive stack overflow', () => {
  const nodes = Array.from({ length: 10000 }, (_, i) => node(`n${i}`, i ? `n${i - 1}` : undefined));
  validateStore({ version: 2, nodes });
  assert.equal(nodeRows(nodes).rows.length, 10000);
  assert.equal(nodeAncestors(nodes, 'n9999').length, 9999);
  assert.equal(subtreeIds(nodes, 'n0').size, 10000);
});

test('moving a prompt appends the original record and preserves both variable sets', () => {
  const store = fixture();
  const source = store.nodes[0], target = store.nodes.at(-1);
  const item = { id: 'p', name: '同名', content: '{{主题}}', variableValues: { 主题: '编辑' },
    previewVariableValues: { 主题: '' }, variableHeights: { 主题: 168 } };
  source.prompts.push(item);
  target.prompts.push({ id: 'q', name: '同名', content: '原有内容' });
  assert.equal(transferPrompt(source, source, 'p'), false);
  assert.equal(transferPrompt(source, target, 'p'), item);
  assert.deepEqual(source.prompts, []);
  assert.deepEqual(target.prompts.map(p => p.id), ['q', 'p']);
  assert.equal(target.prompts[1], item);
  validateStore(store);
});

test('rejected prompt moves leave both lists unchanged', () => {
  const source = node('source'), target = node('target');
  source.prompts.push({ id: 'p' });
  target.prompts = Array.from({ length: MAX_NODE_PROMPTS }, (_, i) => ({ id: String(i) }));
  const before = structuredClone([source, target]);
  assert.throws(() => transferPrompt(source, target, 'p'), /无法移入/);
  assert.throws(() => transferPrompt(source, target, 'p', { copyId: 'new' }), /无法复制/);
  assert.throws(() => transferPrompt(source, target, 'missing'), /提示词不存在/);
  assert.throws(() => transferPrompt(source, undefined, 'p'), /节点不存在/);
  assert.deepEqual([source, target], before);
});

test('copying a prompt preserves source order and isolates all variable data', () => {
  const store = fixture();
  const [source, target] = store.nodes;
  const original = { id: 'p', name: '模板', content: '{{主题}}', variableValues: { 主题: '编辑' },
    previewVariableValues: { 主题: '' }, variableHeights: { 主题: 180 } };
  source.prompts.push(original, { id: 'q', name: '后续', content: '' });
  target.prompts.push({ id: 'r', name: '已有', content: '' });
  const before = structuredClone(source.prompts);
  const copied = transferPrompt(source, target, 'p', { copyId: 'new' });
  assert.deepEqual(target.prompts.map(item => item.id), ['r', 'new']);
  assert.equal(target.prompts[1], copied);
  assert.deepEqual(copied, { ...original, id: 'new' });
  copied.content = '新正文';
  copied.variableValues.主题 = '新编辑';
  copied.previewVariableValues.主题 = '新预览';
  copied.variableHeights.主题 = 250;
  assert.deepEqual(source.prompts, before);
  validateStore(store);
});

test('default prompt numbering is local to the node and skips occupied names', () => {
  assert.equal(nextPromptName([]), '默认');
  assert.equal(nextPromptName([{ name: '默认' }]), '默认1');
  assert.equal(nextPromptName([{ name: '自定义' }]), '默认1');
  assert.equal(nextPromptName([{ name: '默认' }, { name: '默认1' }]), '默认2');
  assert.equal(nextPromptName([{ name: '默认2' }, { name: '默认3' }]), '默认4');
});
