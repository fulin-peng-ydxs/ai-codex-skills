// 先识别完整占位符，再处理换行。变量值中的双花括号只作为普通文本。
const placeholder = /\{\{\s*([^{}\r\n]+?)\s*\}\}/g;
const newline = /\r\n?|\n/;

export function templateVariables(content) {
  return [...new Set(Array.from(content.matchAll(placeholder), match => match[1]))];
}

// 各模板行独立匹配。相同文字按出现顺序配对，避免重复行互相影响。
// 未匹配的行只在行数不变且原位置也未匹配时继承选择，支持就地改字。
function retainSelection(lines, previous) {
  if (!previous?.some(line => line.excluded)) return;
  const indices = new Map();
  for (let i = previous.length - 1; i >= 0; i--) {
    const { text } = previous[i];
    if (!indices.has(text)) indices.set(text, []);
    indices.get(text).push(i);
  }
  const matches = lines.map(line => indices.get(line.text)?.pop());
  const used = new Set(matches);
  for (const [i, line] of lines.entries()) {
    if (!line.selectable) continue;
    const match = matches[i];
    if (match !== undefined) line.excluded = previous[match].excluded;
    else if (lines.length === previous.length && !used.has(i)) line.excluded = previous[i].excluded;
  }
}

export function previewRows(content, valueOf, previous = []) {
  if (!content) return [];
  const groups = [];
  let display = '';
  let output = '';
  function finishRow() {
    const copies = output.split(newline);
    const lines = display.split(newline).map((text, i) => ({
      text, output: copies[i], selectable: Boolean(text.trim()), excluded: false,
    }));
    retainSelection(lines, previous[groups.length]);
    groups.push(lines);
    display = '';
    output = '';
  }
  function appendLiteral(literal) {
    const parts = literal.split(newline);
    for (const [index, part] of parts.entries()) {
      if (index) finishRow();
      display += part;
      output += part;
    }
  }
  let offset = 0;
  for (const match of content.matchAll(placeholder)) {
    appendLiteral(content.slice(offset, match.index));
    const value = valueOf(match[1]);
    // 未填变量只在预览中显示标记，跨行标记压到一行，确保复制与勾选一一对应。
    if (value.trim()) {
      display += value;
      output += value;
    } else {
      display += newline.test(match[0]) ? `{{${match[1]}}}` : match[0];
    }
    offset = match.index + match[0].length;
  }
  appendLiteral(content.slice(offset));
  finishRow();
  return groups;
}

export function selectedPreviewText(groups) {
  return groups.flat().filter(line => !line.excluded).map(line => line.output).join('\n');
}
