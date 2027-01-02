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
  for (const node of store.prompts) if (node.categoryTarget === previous) node.categoryTarget = next;
  return next;
}

export function removeCategory(store, name) {
  if (!name) throw new Error('未分类不能删除');
  store.categories = categoryNames(store).filter((entry) => entry !== name);
  if (store.categoryOrder) store.categoryOrder = store.categoryOrder.filter((entry) => entry !== name);
  const parents = new Set();
  store.prompts = store.prompts.filter(node => {
    if (node.categoryTarget !== name) return true;
    if (node.parentId) parents.add(node.parentId);
    return false;
  });
  for (const node of store.prompts) {
    if (categoryName(node) === name) delete node.category;
    parents.delete(node.parentId);
  }
  // 目录索引是分组的最后一个子项时，恢复上级的提示词入口。
  for (const node of store.prompts) {
    if (node.isPrompt === false && parents.has(node.id)) delete node.isPrompt;
  }
}

// 分类转为目标分类下的首个分组。只重挂原顶层节点，保留下级关系和提示词标识。
export function moveCategoryInto(store, source, destination, groupId) {
  const names = categoryNames(store);
  if (!source || !destination || !names.includes(source) || !names.includes(destination)) throw new Error('请选择已有分类');
  if (source === destination) throw new Error('分类不能移入自身');
  const members = store.prompts.filter(node => categoryName(node) === source);
  if (!members.length) throw new Error('空分类无法转为分组');
  if (store.prompts.some(node => node.categoryTarget === source)) throw new Error('请先修改或删除指向该分类的目录索引');
  if (members.some(node => node.categoryTarget === destination)) throw new Error('目录索引不能移入所指向的分类');
  if (store.prompts.length >= 10000) throw new Error('新增分组后将超过 10000 条提示词上限');
  if (!groupId || store.prompts.some(node => node.id === groupId)) throw new Error('分组标识无效或重复');
  if (store.prompts.some(node => !node.parentId && categoryName(node) === destination && node.name === source)) {
    throw new Error('目标分类下已有同名项，请先重命名');
  }

  const group = { id: groupId, name: source, description: '', category: destination, isPrompt: false, content: '' };
  const first = store.prompts.findIndex(node => !node.parentId && [source, destination].includes(categoryName(node)));
  store.prompts.splice(first, 0, group);
  for (const node of members) {
    node.category = destination;
    if (!node.parentId) node.parentId = groupId;
  }
  store.categories = names.filter(name => name !== source);
  if (store.categoryOrder) store.categoryOrder = store.categoryOrder.filter(name => name !== source);
  return group;
}
