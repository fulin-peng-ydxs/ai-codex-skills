// Workspace-wide snippets have no prompt or variable references. Filling a
// variable copies text, so subsequent library edits cannot change that value.
export const MAX_COMMON_CONTENTS = 1000;

export function validateCommonContents(entries) {
  if (!Array.isArray(entries) || entries.length > MAX_COMMON_CONTENTS) throw new Error(`常用内容必须是数组，且不超过 ${MAX_COMMON_CONTENTS} 项`);
  const ids = new Set();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('常用内容格式不正确');
    for (const [key, max, label] of [['id', 100, '标识'], ['name', 120, '名称'], ['content', 100000, '正文']]) {
      if (typeof entry[key] !== 'string' || !entry[key].trim() || entry[key].length > max) throw new Error(`常用内容${label}格式不正确`);
    }
    if (ids.has(entry.id)) throw new Error('常用内容标识不能重复');
    ids.add(entry.id);
  }
  return entries;
}

// Imports append independent copies. Exact name/content duplicates are skipped;
// a matching name with different text never overwrites existing workspace data.
export function mergeCommonContents(current, incoming, createId) {
  const merged = current.map((entry) => ({ ...entry }));
  const seen = new Map();
  for (const entry of current) {
    if (!seen.has(entry.name)) seen.set(entry.name, new Set());
    seen.get(entry.name).add(entry.content);
  }
  for (const { name, content } of incoming) {
    if (seen.get(name)?.has(content)) continue;
    merged.push({ id: createId(), name, content });
    if (!seen.has(name)) seen.set(name, new Set());
    seen.get(name).add(content);
  }
  return validateCommonContents(merged);
}
