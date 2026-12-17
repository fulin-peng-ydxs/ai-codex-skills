export const categoryName = (node) => (node.category || '').trim();
export const categoryNames = (store) => [...new Set([...(store.categories || []), ...store.prompts.map(categoryName)].filter(Boolean))];

export function renameCategory(store, previous, next) {
  next = next.trim();
  const names = categoryNames(store);
  if (!previous || !names.includes(previous)) throw new Error('该分类不存在');
  if (!next || next.length > 120) throw new Error('分类名称须为 1–120 个字符');
  if (next !== previous && names.includes(next)) throw new Error('该分类已存在，请使用其他名称');
  store.categories = names.map((name) => name === previous ? next : name);
  if (store.categoryOrder) store.categoryOrder = [...new Set(store.categoryOrder.map((name) => name === previous ? next : name))];
  for (const node of store.prompts) if (categoryName(node) === previous) node.category = next;
  return next;
}

export function removeCategory(store, name) {
  if (!name) throw new Error('未分类不能删除');
  store.categories = categoryNames(store).filter((entry) => entry !== name);
  if (store.categoryOrder) store.categoryOrder = store.categoryOrder.filter((entry) => entry !== name);
  for (const node of store.prompts) if (categoryName(node) === name) delete node.category;
}
