import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewRows, selectedPreviewText, templateVariables } from './public/preview.mjs';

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
  rows[1][0].excluded = true;
  assert.equal(selectedPreviewText(rows), '甲乙');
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
  assert.equal(selectedPreviewText(rows), '甲\n乙');
  assert.equal(selectedPreviewText(update('甲\n改字')), '甲\n改字\n乙\n尾');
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
