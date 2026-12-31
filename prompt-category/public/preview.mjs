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

// 用模板行和展开行各自的出现顺序区分重复项。缓存只保存指纹，不保存正文和变量值。
function occurrence(text, counts) {
  const index = counts.get(text) || 0;
  counts.set(text, index + 1);
  let a = 2166136261;
  let b = 5381;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 16777619);
    b = Math.imul(b, 33) ^ code;
  }
  return (a >>> 0).toString(36) + '.' + (b >>> 0).toString(36) + '.' + index;
}

export function previewRows(content, valueOf, previous = [], saved) {
  if (!content) return [];
  const groups = [];
  const templates = new Map();
  let template = '';
  let display = '';
  let output = '';
  let expandedLine = 0;
  const missing = new Map();
  function finishRow() {
    const templateId = occurrence(template, templates);
    const repeats = new Map();
    const copies = output.split(newline);
    const lines = display.split(newline).map((text, i) => {
      const selectable = Boolean(text.trim());
      const key = selectable ? templateId + ':' + occurrence(text, repeats) : null;
      const excluded = selectable && Boolean(saved?.has(key));
      return { key, text, output: copies[i], selectable, excluded, missing: missing.get(i) };
    });
    retainSelection(lines, previous[groups.length]);
    groups.push(lines);
    template = '';
    display = '';
    output = '';
    expandedLine = 0;
    missing.clear();
  }
  function appendLiteral(literal) {
    const parts = literal.split(newline);
    for (const [index, part] of parts.entries()) {
      if (index) finishRow();
      template += part;
      display += part;
      output += part;
    }
  }
  let offset = 0;
  for (const match of content.matchAll(placeholder)) {
    appendLiteral(content.slice(offset, match.index));
    template += match[0];
    const value = valueOf(match[1]);
    // 未填变量只在预览中显示标记，跨行标记压到一行，确保复制与勾选一一对应。
    if (value.trim()) {
      display += value;
      output += value;
      if (newline.test(value)) expandedLine += value.split(newline).length - 1;
    } else {
      // 按展开后的行记录空变量，避免把已填内容里的双花括号当成变量。
      if (!missing.has(expandedLine)) missing.set(expandedLine, []);
      missing.get(expandedLine).push(match[1]);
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

export function missingPreviewVariables(groups) {
  return [...new Set(groups.flat().flatMap(line => line.excluded ? [] : line.missing || []))];
}

// 按提示词单独保存。存储被禁用或写满时，仍在当前页面内记住选择。
export function previewMemory(storage = () => localStorage) {
  const fallback = new Map();
  const key = id => 'prompt-category-excluded-lines-v1:' + id;
  return {
    read(id) {
      if (fallback.has(id)) return fallback.get(id);
      try {
        const saved = JSON.parse(storage().getItem(key(id)));
        if (Array.isArray(saved) && saved.every(value => typeof value === 'string')) return new Set(saved);
      } catch {}
      return new Set();
    },
    write(id, excluded) {
      try {
        if (excluded.size) storage().setItem(key(id), JSON.stringify([...excluded]));
        else storage().removeItem(key(id));
        fallback.delete(id);
        return true;
      } catch {
        fallback.set(id, excluded);
        return false;
      }
    },
  };
}

// 交互偏好与工作空间数据分离。预览值和高度独立写入，避免拖动时重写长文本。
export function variablePreferences(storage = () => localStorage) {
  const memory = new Map();
  const fields = ['previewVariableValues', 'variableHeights'];
  const key = (id, field) => 'prompt-category-' + field + ':' + id;

  function read(id, field) {
    const name = key(id, field);
    if (!memory.has(name)) {
      let values = {};
      try {
        const saved = JSON.parse(storage().getItem(name));
        if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
          values = Object.fromEntries(Object.entries(saved).filter(([, value]) =>
            field === 'variableHeights' ? Number.isInteger(value) && value >= 96 && value <= 10000
              : typeof value === 'string' && value.length <= 100000));
        }
      } catch {}
      memory.set(name, values);
    }
    return memory.get(name);
  }

  function write(id, field, values) {
    const name = key(id, field);
    memory.set(name, values);
    try {
      if (Object.keys(values).length) storage().setItem(name, JSON.stringify(values));
      else storage().removeItem(name);
      return true;
    } catch {
      return false;
    }
  }

  function migrate(prompts) {
    let found = false;
    let saved = true;
    for (const prompt of prompts) {
      for (const field of fields) {
        if (!Object.hasOwn(prompt, field) || prompt[field] === undefined) continue;
        found = true;
        const values = { ...prompt[field], ...read(prompt.id, field) };
        if (!write(prompt.id, field, values)) saved = false;
        delete prompt[field];
      }
    }
    return { found, saved };
  }

  function clear(id) {
    for (const field of fields) {
      write(id, field, {});
      memory.delete(key(id, field));
    }
  }

  return { read, write, migrate, clear };
}
