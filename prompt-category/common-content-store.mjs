// Workspace-wide snippets have no prompt or variable references. Filling a
// variable copies text, so subsequent library edits cannot change that value.
export const MAX_COMMON_CONTENTS = 1000;
export const MAX_CONTENT_ITEMS = 1000;

// Legacy text may contain line breaks within one item. Never split it on import.
export function contentItems(content) {
  return Array.isArray(content) ? content : [content];
}

export function validateCommonContents(entries) {
  if (!Array.isArray(entries) || entries.length > MAX_COMMON_CONTENTS) throw new Error(`常用内容必须是数组，且不超过 ${MAX_COMMON_CONTENTS} 项`);
  const ids = new Set();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('常用内容格式不正确');
    for (const [key, max, label] of [['id', 100, '标识'], ['name', 120, '名称']]) {
      if (typeof entry[key] !== 'string' || !entry[key].trim() || entry[key].length > max) throw new Error(`常用内容${label}格式不正确`);
    }
    const items = contentItems(entry.content);
    if (items.length > MAX_CONTENT_ITEMS) throw new Error(`常用内容列表最多支持 ${MAX_CONTENT_ITEMS} 项`);
    if (!items.length || items.some((text) => typeof text !== 'string' || !text.trim())) throw new Error('常用内容每项都需要填写正文');
    // Joined text must fit the variable field, including separators.
    if (items.join('\n').length > 100000) throw new Error('常用内容正文合计不能超过 100000 字符');
    if (ids.has(entry.id)) throw new Error('常用内容标识不能重复');
    ids.add(entry.id);
  }
  return entries;
}

// Imports append independent copies. Exact name/content duplicates are skipped;
// a matching name with different text never overwrites existing workspace data.
export function mergeCommonContents(current, incoming, createId) {
  const merged = structuredClone(current);
  // Compare item boundaries as well as text, treating legacy text as a single item.
  const key = ({ name, content }) => JSON.stringify([name, contentItems(content)]);
  const seen = new Set(current.map(key));
  for (const entry of incoming) {
    const identity = key(entry);
    if (seen.has(identity)) continue;
    merged.push({ id: createId(), name: entry.name, content: structuredClone(entry.content) });
    seen.add(identity);
  }
  return validateCommonContents(merged);
}
