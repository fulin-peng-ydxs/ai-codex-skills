import { test } from 'node:test';
import assert from 'node:assert/strict';
import { variablePreferences, previewMemory, previewRows, selectedPreviewText, missingPreviewVariables, templateVariables } from './public/preview.mjs';

test('变量识别与替换支持跨行留白，变量值不再展开', () => {
  const content = '前{{\r\n 材料 \n}}后\n{{材料}}：{{空}}';
  assert.deepEqual(templateVariables(content), ['材料', '空']);
  const rows = previewRows(content, name => name === '材料' ? '{{空}}' : ' \t');
  assert.deepEqual(rows.flat().map(line => line.text), ['前{{空}}后', '{{空}}：{{空}}']);
  assert.equal(selectedPreviewText(rows), '前{{空}}后\n{{空}}：');
});

test('未填跨行标记只占一行，勾选与复制位置一致', () => {
  const rows = previewRows('甲{{\n材料\n}}乙\n尾', () => '');
  assert.equal(rows[0][0].text, '甲{{材料}}乙');
  assert.deepEqual(missingPreviewVariables(rows), ['材料']);
  rows[1][0].excluded = true;
  assert.equal(selectedPreviewText(rows), '甲乙');
});

test('仅提醒选中行的空变量，重复名称合并，补齐后不再提醒', () => {
  const content = '{{甲}}、{{ 乙 }}、{{甲}}\n{{乙}}\n{{丙}}';
  const rows = previewRows(content, () => ' \t');
  assert.deepEqual(missingPreviewVariables(rows), ['甲', '乙', '丙']);
  rows[0][0].excluded = true;
  assert.deepEqual(missingPreviewVariables(rows), ['乙', '丙']);
  const next = previewRows(content, key => key === '甲' ? '' : '已填', rows);
  assert.deepEqual(missingPreviewVariables(next), ['甲']);
  assert.equal(selectedPreviewText(next), '、已填、\n已填\n已填');
  next[0][0].excluded = true;
  assert.deepEqual(missingPreviewVariables(next), []);
  assert.equal(selectedPreviewText(next), '已填\n已填');
});

test('多行变量前后的空变量按所在行提醒，填入的占位符按原文复制', () => {
  const content = '{{前}}{{正文}}{{中}}{{正文}}{{后}}\n{{尾}}';
  const value = key => key === '正文' ? '{{原文}}\r\n二\n三' : '';
  const rows = previewRows(content, value);
  assert.deepEqual(missingPreviewVariables(rows), ['前', '中', '后', '尾']);
  const saved = new Set([rows[0][2].key, rows[1][0].key]);
  const restored = previewRows(content, value, [], saved);
  assert.deepEqual(missingPreviewVariables(restored), ['前', '后']);
  assert.equal(selectedPreviewText(restored), '{{原文}}\n二\n二\n三');
});

test('排除的行随变量前后插入、删除和重排保留，其他模板行相互独立', () => {
  const update = (value, previous) => previewRows('{{材料}}\n乙\n尾', () => value, previous);
  let rows = update('甲\n乙');
  rows[0][1].excluded = true;
  rows[2][0].excluded = true;
  for (const value of ['甲\n乙\n丙', '新\n甲\n乙\n末', '乙\n甲', '甲\n乙']) {
    rows = update(value, rows);
    assert.equal(selectedPreviewText(rows), value.split('\n').filter(line => line !== '乙').concat('乙').join('\n'));
  }
  rows = update('甲\n改字', rows);
  assert.equal(selectedPreviewText(rows), '甲\n改字\n乙');
  assert.equal(selectedPreviewText(update('甲\n改字')), '甲\n改字\n乙\n尾');
});

test('恢复排除状态后等行数替换原始任务，新限制默认复制，固定正文仍按原选择', () => {
  const content = '{{background}}\n【保存为文档】';
  const original = () => '任务甲\n一次性备注';
  const rows = previewRows(content, original);
  const saved = new Set([rows[0][1].key, rows[1][0].key]);
  const restored = previewRows(content, original, [], saved);
  assert.equal(selectedPreviewText(restored), '任务甲');
  const next = previewRows(content, () => '任务乙\n仅可查看，禁止修改', restored);
  assert.equal(selectedPreviewText(next), '任务乙\n仅可查看，禁止修改');
});

test('重复行可分开排除，空白行保留格式且不计数', () => {
  const value = '重复\r\n\t\r\n重复\n　\n';
  const rows = previewRows('{{材料}}', () => value);
  assert.equal(rows.flat().filter(line => line.selectable).length, 2);
  rows[0][2].excluded = true;
  const next = previewRows('{{材料}}', () => value + '尾', rows);
  assert.equal(selectedPreviewText(next), '重复\n\t\n　\n尾');
  assert.equal(selectedPreviewText(previewRows('', () => '')), '');
});

test('多变量共用一行时，保留前后文字、标点和排除状态', () => {
  const content = '前{{甲}}，{{乙}}后';
  const rows = previewRows(content, name => name === '甲' ? 'A\nB' : 'C\nD');
  rows[0][1].excluded = true;
  const next = previewRows(content, name => name === '甲' ? 'A\n新\nB' : 'C\nD', rows);
  assert.equal(selectedPreviewText(next), '前A\n新\nD后');
});

test('分提示词记住排除行，刷新、重排和插入正文后按内容恢复，全选清空缓存', () => {
  const store = new Map();
  const storage = () => ({
    getItem: key => store.get(key),
    setItem: (key, value) => store.set(key, value),
    removeItem: key => store.delete(key),
  });
  const cache = previewMemory(storage);
  const rows = previewRows('甲\n乙\n{{材料}}\n尾', () => '乙\n乙');
  const keys = new Set([rows[1][0].key, rows[2][1].key]);
  assert.ok(cache.write('p1', keys));
  assert.ok(cache.write('p2', new Set([rows[0][0].key])));
  assert.doesNotMatch(JSON.stringify([...store.values()]), /材料|甲|乙/);
  const reloaded = previewMemory(storage);
  const restore = (id, text) => previewRows(text, () => '首\n乙\n乙', [], reloaded.read(id));
  const text = '新\n尾\n{{材料}}\n   \n乙\n甲';
  assert.equal(selectedPreviewText(restore('p1', text)), '新\n尾\n首\n乙\n   \n甲');
  assert.equal(selectedPreviewText(restore('p2', text)), '新\n尾\n首\n乙\n乙\n   \n乙');
  assert.equal(selectedPreviewText(restore('p1', '甲\n新正文\n尾')), '甲\n新正文\n尾');
  reloaded.write('p1', new Set());
  assert.equal(store.size, 1);
  assert.equal(cache.read('p1').size, 0);
  assert.equal(cache.read('p2').size, 1);
});

test('相同正文行和不同变量展开的同名行分别记忆，空白行不参与恢复', () => {
  const content = '重复\n重复\n{{甲}}\n{{乙}}\n\t';
  const rows = previewRows(content, () => '重复');
  const saved = new Set([rows[1][0].key, rows[2][0].key, null]);
  const restored = previewRows(content, () => '重复', [], saved);
  assert.deepEqual(restored.flat().map(line => line.excluded), [false, true, true, false, false]);
  assert.equal(selectedPreviewText(restored), '重复\n重复\n\t');
});

test('缓存损坏时默认全选，存储不可用时仍可在本页记忆和恢复全选', () => {
  for (const data of ['{', '{}', '[1,null]']) {
    const cache = previewMemory(() => ({ getItem: () => data }));
    assert.equal(cache.read('p').size, 0);
  }
  const cache = previewMemory(() => { throw new Error('存储受限'); });
  const keys = new Set(['a']);
  assert.equal(cache.write('p', keys), false);
  assert.deepEqual(cache.read('p'), keys);
  cache.write('p', new Set());
  assert.equal(cache.read('p').size, 0);
});

test('旧预览值和输入框高度迁入浏览器，编辑值仍可独立导出', () => {
  const store = new Map();
  const storage = () => ({
    getItem: key => store.get(key),
    setItem: (key, value) => store.set(key, value),
    removeItem: key => store.delete(key),
  });
  const cache = variablePreferences(storage);
  const prompts = [{ id: 'a', variableValues: { x: '默认' }, previewVariableValues: { x: '', y: '预览' }, variableHeights: { x: 220 } }];
  assert.deepEqual(cache.migrate(prompts), { found: true, saved: true });
  assert.deepEqual(prompts, [{ id: 'a', variableValues: { x: '默认' } }]);
  assert.equal(cache.migrate(prompts).found, false);
  const next = variablePreferences(storage);
  assert.deepEqual(next.read('a', 'previewVariableValues'), { x: '', y: '预览' });
  assert.deepEqual(next.read('a', 'variableHeights'), { x: 220 });
  assert.deepEqual(next.read('b', 'variableHeights'), {});
  next.write('a', 'previewVariableValues', {});
  assert.equal(store.size, 1);
  next.clear('a');
  assert.equal(store.size, 0);
});

test('浏览器存储受限时不自动覆盖旧项目，允许在本页使用变量偏好', () => {
  const prefs = variablePreferences(() => { throw new Error('不可用'); });
  const prompts = [{ id: 'a', previewVariableValues: { x: '原值' } }];
  assert.deepEqual(prefs.migrate(prompts), { found: true, saved: false });
  assert.deepEqual(prefs.read('a', 'previewVariableValues'), { x: '原值' });
  assert.equal(prefs.write('a', 'variableHeights', { x: 200 }), false);
  assert.deepEqual(prefs.read('a', 'variableHeights'), { x: 200 });
});
