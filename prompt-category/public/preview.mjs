import { variableMatches, templateVariableSet } from '../schema.mjs';

const newline = /\r\n?|\n/;

export function templateVariables(content) {
  return [...templateVariableSet(content)];
}

// 各模板行独立匹配。相同文字按出现顺序配对，避免重复行互相影响。
function retainSelection(lines, previous) {
  if (!previous?.some(line => line.excluded)) return;
  // 整段取消后换入新材料时，公共行也属于新材料。
  if (previous.every(line => !line.selectable || line.excluded) &&
      (lines.length !== previous.length || lines.some((line, i) => line.text !== previous[i].text))) return;
  const indices = new Map();
  for (let i = previous.length - 1; i >= 0; i--) {
    const { text } = previous[i];
    if (!indices.has(text)) indices.set(text, []);
    indices.get(text).push(i);
  }
  for (const line of lines) {
    const match = indices.get(line.text)?.pop();
    if (line.selectable && match !== undefined) line.excluded = previous[match].excluded;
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

// 只识别模板中的限制说明和连续的材料段，避免把粘贴的原始任务当作模板。
function linkReviewMaterials(groups, sources) {
  // 以独立的材料变量为锚点，向前关联可选的小标题和共用说明。
  const labels = { background: /^原始任务[：:]$/, error: /^(?:此前)?审查意见[：:]$/, result: /^处理反馈[：:]$/ };
  const rows = sources.flatMap((source, i) => source ? [{ source, lines: groups[i] }] : []);
  let notice, last = -1;
  for (const [i, row] of rows.entries()) {
    const name = /^\{\{\s*(background|error|result)\s*\}\}$/.exec(row.source)?.[1];
    if (!name || !i) continue;
    const label = labels[name].test(rows[i - 1].source) ? rows[i - 1].lines[0] : null;
    const before = i - (label ? 2 : 1);
    if (!notice || last !== before) {
      const heading = rows[before];
      if (!heading || !/[：:]$/.test(heading.source) || heading.source.includes('{{')) continue;
      notice = heading.lines[0];
      notice.children = [];
    }
    const items = row.lines.filter(line => line.selectable);
    if (label) {
      label.children = items;
      notice.children.push(label);
    } else {
      for (const item of items) notice.children.push(item);
    }
    last = i;
  }
  syncHeadings(groups);
}

// 由实际选中的材料反推小标题和总说明，兼容原来分开保存的勾选状态。
function syncHeadings(groups) {
  for (let i = groups.length - 1; i >= 0; i--) {
    const heading = groups[i][0];
    if (heading.children) heading.excluded = heading.children.every(line => line.excluded);
  }
}

export function setPreviewSelection(groups, line, checked) {
  function select(item) {
    item.excluded = !checked;
    item.children?.forEach(select);
  }
  select(line);
  syncHeadings(groups);
}

export function previewRows(content, valueOf, previous = [], saved, replaced = new Set()) {
  if (!content) return [];
  const groups = [];
  const sources = [];
  const templates = new Map();
  let template = '';
  let display = '';
  let output = '';
  let expandedLine = 0;
  const variables = new Set();
  const missing = new Map();
  function finishRow() {
    // 缓存只复用内容相同的变量展开结果。局部编辑的选择由实时逐行匹配保留。
    const templateId = occurrence(template, templates) +
      (variables.size ? ':' + occurrence(display, new Map()) : '');
    const repeats = new Map();
    const copies = output.split(newline);
    const lines = display.split(newline).map((text, i) => {
      const selectable = Boolean(text.trim());
      const key = selectable ? templateId + ':' + occurrence(text, repeats) : null;
      const excluded = selectable && Boolean(saved?.has(key));
      return { key, text, output: copies[i], selectable, excluded, missing: missing.get(i) };
    });
    if (![...variables].some(name => replaced.has(name))) retainSelection(lines, previous[groups.length]);
    variables.clear();
    groups.push(lines);
    sources.push(template.trim());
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
  for (const match of variableMatches(content)) {
    appendLiteral(content.slice(offset, match.index));
    template += match[0];
    variables.add(match[1]);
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
  linkReviewMaterials(groups, sources);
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
