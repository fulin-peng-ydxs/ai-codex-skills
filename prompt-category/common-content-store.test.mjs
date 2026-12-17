import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeCommonContents } from './common-content-store.mjs';
import { validateStore, migrateStore } from './schema.mjs';

test('old stores remain valid and independent library entries validate at the import boundary', () => {
  const store = { version: 3, prompts: [] };
  assert.equal(validateStore(store), store);
  const entry = { id: 'file', name: '项目说明', content: 'README.md\n第二行 🌱' };
  assert.deepEqual(migrateStore({ ...store, commonContents: [entry] }).commonContents, [entry]);
  for (const commonContents of [null, {}, 'text', [null], [{ ...entry, content: '' }], [{ ...entry, content: '   ' }], [{ ...entry, content: 2 }], [{ ...entry, name: '字'.repeat(121) }], [{ ...entry, content: 'x'.repeat(100001) }], [entry, entry], Array(1001).fill(entry)]) {
    assert.throws(() => validateStore({ ...store, commonContents }), /常用内容/);
  }
});

test('import skips exact duplicates, preserves same-name alternatives and assigns independent identities', () => {
  const original = [{ id: 'original', name: '文件', content: 'README.md' }];
  const snapshot = structuredClone(original);
  let next = 0;
  const incoming = [
    { id: 'original', name: '文件', content: 'README.md' },
    { id: 'original', name: '文件', content: 'AGENTS.md' },
    { id: 'duplicate', name: '文件', content: 'AGENTS.md' },
    { id: 'other', name: '多行材料', content: '第一行\n第二行' },
  ];
  const merged = mergeCommonContents(original, incoming, () => `new-${++next}`);
  assert.deepEqual(merged, [...original, { id: 'new-1', name: '文件', content: 'AGENTS.md' }, { id: 'new-2', name: '多行材料', content: '第一行\n第二行' }]);
  assert.deepEqual(original, snapshot);
  const full = Array.from({ length: 1000 }, (_, index) => ({ id: `item-${index}`, name: `名称${index}`, content: '正文' }));
  assert.equal(mergeCommonContents(full, [full[0]], () => 'unused').length, 1000);
  assert.throws(() => mergeCommonContents(full, [{ id: 'extra', name: '新增', content: '新增正文' }], () => 'extra'), /1000/);
  assert.equal(full.length, 1000);
});

test('content lists preserve item boundaries, order and independent copies across imports', () => {
  const legacy = { id: 'old', name: '文件', content: 'a\nb' };
  const list = { ...legacy, id: 'list', content: ['a', 'b'] };
  const incoming = [{ ...legacy, content: ['a\nb'] }, list, structuredClone(list), { ...list, content: ['b', 'a'] }];
  let next = 0;
  const merged = mergeCommonContents([legacy], incoming, () => String(++next));
  assert.deepEqual(merged.map(entry => entry.content), ['a\nb', ['a', 'b'], ['b', 'a']]);
  list.content[0] = 'changed';
  assert.equal(merged[1].content[0], 'a');
  for (const content of [[], [null], ['a', ' '], [['x']], ['a'.repeat(99999), 'b']]) {
    assert.throws(() => validateStore({ version: 3, prompts: [], commonContents: [{ ...legacy, content }] }), /常用内容/);
  }
});
