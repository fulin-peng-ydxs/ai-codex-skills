export const categoryName = (flow) => (flow.category || '').trim();
export const categoryNames = (store) => [...new Set([...(store.categories || []), ...store.nodes.map(categoryName)].filter(Boolean))];

export function renameCategory(store, previous, next) {
  next = next.trim();
  const names = categoryNames(store);
  if (!previous || !names.includes(previous)) throw new Error('该流程不存在');
  if (!next || next.length > 120) throw new Error('流程名称须为 1–120 个字符');
  if (next !== previous && names.includes(next)) throw new Error('该流程已存在，请使用其他名称');
  store.categories = names.map((name) => name === previous ? next : name);
  if (store.categoryOrder) store.categoryOrder = [...new Set(store.categoryOrder.map((name) => name === previous ? next : name))];
  for (const flow of store.nodes) if (categoryName(flow) === previous) flow.category = next;
  return next;
}

export function removeCategory(store, name) {
  if (!name) throw new Error('未分组不能删除');
  store.categories = categoryNames(store).filter((entry) => entry !== name);
  if (store.categoryOrder) store.categoryOrder = store.categoryOrder.filter((entry) => entry !== name);
  for (const flow of store.nodes) if (categoryName(flow) === name) delete flow.category;
}
