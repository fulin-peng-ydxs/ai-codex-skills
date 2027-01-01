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

const reviewLabels = { background: /^原始任务[：:]$/, error: /^(?:此前)?审查意见[：:]$/, result: /^处理反馈[：:]$/ };
const scopeOf = key => key.split(':', 1)[0];

// 只识别模板中的限制说明和连续的材料段，避免把粘贴的原始任务当作模板。
function linkReviewMaterials(groups, sources, scopes) {
  // 以独立的材料变量为锚点，向前关联可选的小标题和共用说明。
  const rows = sources.flatMap((source, i) => source ? [{ source, lines: groups[i] }] : []);
  let notice, last = -1;
  for (const [i, row] of rows.entries()) {
    const name = /^\{\{\s*(\w+)\s*\}\}$/.exec(row.source)?.[1];
    if (!i || !Object.hasOwn(reviewLabels, name)) continue;
    const label = reviewLabels[name].test(rows[i - 1].source) ? rows[i - 1].lines[0] : null;
    const before = i - (label ? 2 : 1);
    if (!notice || last !== before) {
      const heading = rows[before];
      if (!heading || !/[：:]$/.test(heading.source) || heading.source.includes('{{')) continue;
      notice = heading.lines[0];
      notice.children = [];
    }
    // 标题的选择由材料决定，跨窗口保存时也随材料一起判断冲突。
    scopes?.get(scopeOf(notice.key)).push(name);
    const items = row.lines.filter(line => line.selectable);
    if (label) {
      scopes?.get(scopeOf(label.key)).push(name);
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

export function previewRows(content, valueOf, previous = [], saved, replaced = new Set(), scopes) {
  if (!content) return [];
  const groups = [];
  const sources = [];
  const templates = new Map();
  let template = '';
  let display = '';
  let rows = [[]];
  const variables = new Set();
  // 在展开时保留来源，避免把同名正文或变量值中的双花括号误标为变量。
  function append(text, name, missing = false) {
    display += text;
    for (const [index, part] of text.split(newline).entries()) {
      if (index) rows.push([]);
      if (part) rows.at(-1).push({ text: part, name, missing });
    }
  }
  function finishRow() {
    // 缓存只复用内容相同的变量展开结果。局部编辑的选择由实时逐行匹配保留。
    const scope = occurrence(template, templates);
    scopes?.set(scope, [...variables]);
    const templateId = scope +
      (variables.size ? ':' + occurrence(display, new Map()) : '');
    const repeats = new Map();
    const lines = rows.map(parts => {
      const text = parts.map(part => part.text).join('');
      const missing = parts.filter(part => part.missing).map(part => part.name);
      const output = missing.length ? parts.filter(part => !part.missing).map(part => part.text).join('') : text;
      const selectable = Boolean(text.trim());
      const key = selectable ? templateId + ':' + occurrence(text, repeats) : null;
      const excluded = selectable && Boolean(saved?.has(key));
      return { key, text, parts, output, selectable, excluded, missing: missing.length ? missing : undefined };
    });
    if (![...variables].some(name => replaced.has(name))) retainSelection(lines, previous[groups.length]);
    variables.clear();
    groups.push(lines);
    sources.push(template.trim());
    template = '';
    display = '';
    rows = [[]];
  }
  function appendLiteral(literal) {
    const parts = literal.split(newline);
    for (const [index, part] of parts.entries()) {
      if (index) finishRow();
      template += part;
      append(part);
    }
  }
  let offset = 0;
  for (const match of variableMatches(content)) {
    appendLiteral(content.slice(offset, match.index));
    template += match[0];
    variables.add(match[1]);
    const value = valueOf(match[1]);
    // 未填变量只在预览中显示标记，跨行标记压到一行，确保复制与勾选一一对应。
    if (value.trim()) append(value, match[1]);
    else append(newline.test(match[0]) ? `{{${match[1]}}}` : match[0], match[1], true);
    offset = match.index + match[0].length;
  }
  appendLiteral(content.slice(offset));
  finishRow();
  linkReviewMaterials(groups, sources, scopes);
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
  function readStored(id) {
    const raw = storage().getItem(key(id));
    let saved;
    try { saved = JSON.parse(raw); } catch { return new Set(); }
    return new Set(Array.isArray(saved) && saved.every(value => typeof value === 'string') ? saved : []);
  }
  return {
    readStored,
    read(id) {
      if (fallback.has(id)) return fallback.get(id);
      try { return readStored(id); } catch { return new Set(); }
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

  function readStored(id, field) {
    const raw = storage().getItem(key(id, field));
    let saved;
    try { saved = JSON.parse(raw); } catch { return {}; }
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {};
    return Object.fromEntries(Object.entries(saved).filter(([, value]) =>
      field === 'variableHeights' ? Number.isInteger(value) && value >= 96 && value <= 10000
        : typeof value === 'string' && value.length <= 100000));
  }

  function read(id, field) {
    const name = key(id, field);
    if (!memory.has(name)) {
      try { memory.set(name, readStored(id, field)); } catch { memory.set(name, {}); }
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

  return { read, readStored, write, migrate, clear };
}

// 当前窗口按自己的草稿预览和复制。持锁后再读取共享状态，只合并本窗口相对上次保存的差异。
export function createPreviewDraft(id, preferences, lines, locks = globalThis.navigator?.locks) {
  const field = 'previewVariableValues';
  const initial = preferences.read(id, field);
  const base = new Map(Object.entries(initial));
  let baseLines = lines.read(id);
  const draft = { values: initial, excluded: new Set(baseLines), warning: '', pending: 0, save, restore };
  const invalidated = new Set();

  function restore() {
    if (draft.pending) throw new Error('预览正在保存，请稍后重试');
    const values = preferences.readStored(id, field);
    const excluded = lines.readStored(id);
    base.clear();
    for (const [key, value] of Object.entries(values)) base.set(key, value);
    baseLines = excluded;
    invalidated.clear();
    draft.values = values;
    draft.excluded = new Set(excluded);
    draft.warning = '';
  }

  function merge(values, excluded, scopes, replaced) {
    const stored = new Map(Object.entries(preferences.readStored(id, field)));
    const local = new Map(Object.entries(values));
    const keys = new Set([...base.keys(), ...local.keys(), ...stored.keys()]);
    const conflicts = [];
    const accepted = [];
    // 先核对整组材料，再决定哪些变量可以写入，避免字段顺序影响冲突判定。
    const foreign = new Set([...keys].filter(key =>
      stored.get(key) !== base.get(key) && stored.get(key) !== local.get(key)));
    // 审查对象与原始任务共同确定审查依据。按当前模板判断，避免已删除的变量干扰合并。
    const fields = scopes.size ? new Set([...scopes.values()].flat()) : keys;
    const materials = Object.keys(reviewLabels).filter(key => fields.has(key));
    if (fields.has('background') && fields.has('target')) materials.push('target');
    const latest = lines.readStored(id);
    const lineKeys = new Set([...baseLines, ...excluded, ...latest]);
    const pending = materials.filter(key => local.get(key) !== base.get(key) && local.get(key) !== stored.get(key));
    let materialConflict = materials.some(key => foreign.has(key));
    // 写入新材料前核对沿用的关联行。被替换材料自身的旧选择仍按原规则清理。
    if (pending.length && !materialConflict) {
      for (const key of lineKeys) {
        if (latest.has(key) === baseLines.has(key) || latest.has(key) === excluded.has(key)) continue;
        const names = scopes.get(scopeOf(key));
        if (names?.some(name => materials.includes(name) && !pending.includes(name))) {
          materialConflict = true;
          break;
        }
      }
    }
    const conflictsWithStored = key => foreign.has(key) || (materialConflict && materials.includes(key));
    for (const key of keys) {
      const next = local.get(key);
      if (base.get(key) === next) continue;
      if (stored.get(key) !== next && conflictsWithStored(key)) {
        conflicts.push(key);
        continue;
      }
      if (next === undefined) stored.delete(key);
      else stored.set(key, next);
      accepted.push(key);
    }
    if (accepted.length) {
      if (!preferences.write(id, field, Object.fromEntries(stored))) return false;
      for (const key of accepted) {
        if (local.has(key)) base.set(key, local.get(key));
        else base.delete(key);
      }
    }

    // 按模板行清理共享存储中的旧指纹，包括本窗口从未见过的排除项。
    // 当前展开结果已由 previewRows 保留局部编辑后仍有效的选择。
    const changed = new Set([...accepted, ...replaced]);
    for (const [scope, names] of scopes) {
      if (names.some(name => changed.has(name))) invalidated.add(scope);
    }
    const blocked = new Set();
    for (const [scope, names] of scopes) {
      if (names.some(conflictsWithStored)) blocked.add(scope);
    }
    const nextBase = new Set(baseLines);
    let writeLines = false;
    let lineConflict = false;
    for (const key of lineKeys) {
      const scope = scopeOf(key);
      if (!invalidated.has(scope) && baseLines.has(key) === excluded.has(key)) continue;
      if (blocked.has(scope) || (!scopes.size && foreign.size)) {
        if (baseLines.has(key) !== excluded.has(key)) lineConflict = true;
        continue;
      }
      const omit = excluded.has(key);
      if (latest.has(key) !== omit) writeLines = true;
      for (const selection of [latest, nextBase]) {
        if (omit) selection.add(key);
        else selection.delete(key);
      }
    }
    if (writeLines && !lines.write(id, latest)) return false;
    baseLines = nextBase;
    invalidated.clear();
    if (lineConflict) conflicts.push('行选择');
    draft.warning = conflicts.length
      ? '其他窗口已更新预览，以下修改仅保留在本页（' + conflicts.join('、') + '）。请先复制需要保留的内容。'
      : '';
    return true;
  }

  async function save(keys = draft.excluded, scopes = new Map(), replaced = new Set()) {
    const values = draft.values;
    const excluded = new Set(keys);
    draft.excluded = excluded;
    draft.pending++;
    try {
      if (await locks.request('prompt-category-preview:' + id, () => merge(values, excluded, scopes, replaced))) return;
    } catch {
      // 存储或跨窗口锁不可用时不执行无保护的写入。
    } finally {
      draft.pending--;
    }
    draft.warning = '浏览器无法保存预览偏好，本次更改仅在当前页面有效。';
  }

  return draft;
}
