import { categoryName } from './category-store.mjs';

export const MAX_NODE_PROMPTS = 100;

// 首个提示词不带数字，从第二个起按已有数量编号，跳过重名。
export function nextPromptName(prompts) {
  if (!prompts.length) return '默认';
  let number = prompts.length;
  const names = new Set(prompts.map(item => item.name));
  while (names.has(`默认${number}`)) number++;
  return `默认${number}`;
}

// 复制时分配新标识，并隔离两套变量值和文本框高度。移动时保留原记录。
export function transferPrompt(source, target, id, { copyId } = {}) {
  if (!source || !target) throw new Error('节点不存在');
  if (source === target) return false;
  const index = source.prompts.findIndex(item => item.id === id);
  if (index < 0) throw new Error('提示词不存在');
  const copying = copyId !== undefined;
  if (target.prompts.length >= MAX_NODE_PROMPTS) throw new Error(`目标节点已有 ${MAX_NODE_PROMPTS} 个提示词，无法${copying ? '复制' : '移入'}`);
  const item = copying
    ? { ...structuredClone(source.prompts[index]), id: copyId }
    : source.prompts.splice(index, 1)[0];
  target.prompts.push(item);
  return item;
}

// Nodes stay in one array for v2 compatibility; parentId links siblings into a tree.
export function indexNodes(nodes) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const children = new Map();
  for (const node of nodes) {
    const key = node.parentId || null;
    if (!children.has(key)) children.set(key, []);
    children.get(key).push(node);
  }
  return { byId, children };
}

export function validateNodeHierarchy(nodes) {
  const { byId } = indexNodes(nodes);
  for (const node of nodes) {
    if (node.parentId === undefined) continue;
    const parent = byId.get(node.parentId);
    if (!parent) throw new Error('父节点不存在');
    if (categoryName(parent) !== categoryName(node)) throw new Error('子节点必须与父节点属于同一个流程');
  }
  // Iterative traversal also handles a deeply nested import without a stack overflow.
  const complete = new Set();
  for (const node of nodes) {
    const path = new Set();
    let current = node;
    while (current && !complete.has(current.id)) {
      if (path.has(current.id)) throw new Error('节点不能移入自身或其子节点');
      path.add(current.id);
      current = byId.get(current.parentId);
    }
    for (const id of path) complete.add(id);
  }
}

export function subtreeIds(nodes, id, index = indexNodes(nodes)) {
  const result = new Set(), pending = [id];
  while (pending.length) {
    const next = pending.pop();
    if (result.has(next)) continue;
    result.add(next);
    for (const child of index.children.get(next) || []) pending.push(child.id);
  }
  return result;
}

export function nodeAncestors(nodes, id, index = indexNodes(nodes)) {
  const result = [], seen = new Set();
  let parent = index.byId.get(index.byId.get(id)?.parentId);
  while (parent && !seen.has(parent.id)) {
    seen.add(parent.id);
    result.push(parent);
    parent = index.byId.get(parent.parentId);
  }
  return result.reverse();
}

// Search keeps matching nodes and their ancestors visible, ignoring collapsed branches.
export function nodeRows(nodes, { search = '', collapsed = new Set() } = {}) {
  const index = indexNodes(nodes), visible = new Set(), matches = new Set();
  for (const node of nodes) {
    if (!search || [node.name, categoryName(node), node.description, ...node.prompts.flatMap((p) => [p.name, p.content])].join(' ').toLocaleLowerCase().includes(search)) matches.add(node.id);
  }
  for (const id of matches) {
    let current = index.byId.get(id);
    while (current && !visible.has(current.id)) {
      visible.add(current.id);
      current = index.byId.get(current.parentId);
    }
  }
  const rows = [], pending = (index.children.get(null) || []).map((entry) => ({ entry, depth: 0 })).reverse();
  while (pending.length) {
    const row = pending.pop();
    if (!visible.has(row.entry.id)) continue;
    const children = index.children.get(row.entry.id) || [];
    rows.push({ ...row, childCount: children.length, matched: matches.has(row.entry.id) });
    if (!search && collapsed.has(row.entry.id)) continue;
    for (let i = children.length - 1; i >= 0; i--) pending.push({ entry: children[i], depth: row.depth + 1 });
  }
  return { rows, matches };
}

// Move the whole branch atomically, including its category and sibling order.
export function moveNode(store, id, { parentId, category, beforeId } = {}) {
  const index = indexNodes(store.nodes), item = index.byId.get(id);
  if (!item) throw new Error('节点不存在');
  const branch = subtreeIds(store.nodes, id, index);
  const parent = parentId ? index.byId.get(parentId) : null;
  if (parentId && !parent) throw new Error('父节点不存在');
  if (parent && branch.has(parentId)) throw new Error('不能移入自身或其子节点');
  category = parent ? categoryName(parent) : (category ?? categoryName(item)).trim();
  const before = beforeId ? index.byId.get(beforeId) : null;
  if (beforeId && (!before || branch.has(beforeId) || (before.parentId || null) !== (parentId || null) || categoryName(before) !== category)) throw new Error('排序目标必须是同级节点');
  const original = store.nodes;
  const rest = original.filter((node) => !branch.has(node.id));
  const moving = original.filter((node) => branch.has(node.id));
  const position = before ? rest.indexOf(before) : rest.length;
  const changed = (item.parentId || null) !== (parentId || null) || categoryName(item) !== category;
  if (parentId) item.parentId = parentId;
  else delete item.parentId;
  for (const node of moving) {
    if (category) node.category = category;
    else delete node.category;
  }
  store.nodes = [...rest.slice(0, position), ...moving, ...rest.slice(position)];
  return changed || original.some((node, i) => node !== store.nodes[i]);
}

export function removeNode(store, id) {
  const removed = subtreeIds(store.nodes, id);
  store.nodes = store.nodes.filter((node) => !removed.has(node.id));
  return removed;
}

// Allocate every node identity before remapping links, including child-first imports.
export function copyImportedNodes(nodes, createId) {
  const ids = new Map(nodes.map((node) => [node.id, createId()]));
  return nodes.map((node) => ({ ...structuredClone(node), id: ids.get(node.id),
    ...(node.parentId !== undefined ? { parentId: ids.get(node.parentId) } : {}),
    prompts: node.prompts.map((prompt) => ({ ...structuredClone(prompt), id: createId() })),
  }));
}
