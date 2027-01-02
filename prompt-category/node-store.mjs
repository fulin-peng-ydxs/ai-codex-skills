import { categoryName } from './category-store.mjs';

export const isIndexNode = node => node?.targetId !== undefined || node?.categoryTarget !== undefined;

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
  const { byId, children } = indexNodes(nodes);
  for (const node of nodes) {
    if (node.isPrompt !== undefined && typeof node.isPrompt !== 'boolean') throw new Error('提示词节点标记必须为布尔值');
    if (isIndexNode(node)) {
      if (children.has(node.id)) throw new Error('索引不能作为上级节点');
      if (node.content !== '' || node.isPrompt !== undefined) throw new Error('索引不能保存正文或同时设为其他类型');
      if (node.categoryTarget !== undefined && (node.targetId !== undefined || Object.keys(node.variableValues || {}).length)) {
        throw new Error('目录索引不能同时指向提示词或设置变量');
      }
    }
    if (node.targetId !== undefined) {
      const target = byId.get(node.targetId);
      if (!target || target.isPrompt === false || isIndexNode(target)) {
        throw new Error(`索引「${node.name}」只能指向已有的普通提示词`);
      }
    }
    if (node.isPrompt === false && !children.has(node.id)) throw new Error('仅有子项的节点可以设为分组');
    if (node.parentId === undefined) continue;
    const parent = byId.get(node.parentId);
    if (!parent) throw new Error('父提示词不存在');
    if (categoryName(parent) !== categoryName(node)) throw new Error('子提示词必须与父提示词属于同一个分类');
  }
  // Iterative traversal also handles a deeply nested import without a stack overflow.
  const complete = new Set();
  for (const node of nodes) {
    const path = new Set();
    let current = node;
    while (current && !complete.has(current.id)) {
      if (path.has(current.id)) throw new Error('提示词不能移入自身或其子提示词');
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

// 命中纯分组时展示整个分支。仅为定位子项保留的祖先不展开其他分支。
export function nodeRows(nodes, { search = '', collapsed = new Set() } = {}) {
  const index = indexNodes(nodes), visible = new Set(), matches = new Set();
  for (const node of nodes) {
    if (!search || [node.name, categoryName(node) || '未分类', node.description, node.isPrompt === false ? '' : node.content].join(' ').toLocaleLowerCase().includes(search)) matches.add(node.id);
  }
  if (search) {
    const branchesSeen = new Set();
    const branches = [...matches].filter(id => index.byId.get(id).isPrompt === false);
    while (branches.length) {
      const id = branches.pop();
      if (branchesSeen.has(id)) continue;
      branchesSeen.add(id);
      matches.add(id);
      for (const child of index.children.get(id) || []) branches.push(child.id);
    }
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
    let children = index.children.get(row.entry.id) || [];
    if (search) children = children.filter(child => visible.has(child.id));
    rows.push({ ...row, childCount: children.length, matched: matches.has(row.entry.id) });
    if (!search && collapsed.has(row.entry.id)) continue;
    for (let i = children.length - 1; i >= 0; i--) pending.push({ entry: children[i], depth: row.depth + 1 });
  }
  return { rows, matches };
}

// 分组失去最后一个子项后，恢复原正文入口。移动和整树删除都走这里。
function restoreLeaf(parent, index) {
  if (parent?.isPrompt === false && index.children.get(parent.id)?.length === 1) delete parent.isPrompt;
}

// Move the whole branch atomically, including its category and sibling order.
export function moveNode(store, id, { parentId, category, beforeId } = {}) {
  const index = indexNodes(store.prompts), item = index.byId.get(id);
  if (!item) throw new Error('提示词不存在');
  const branch = subtreeIds(store.prompts, id, index);
  const parent = parentId ? index.byId.get(parentId) : null;
  if (parentId && !parent) throw new Error('父提示词不存在');
  if (isIndexNode(parent)) throw new Error('索引不能作为上级节点');
  if (parent && branch.has(parentId)) throw new Error('不能移入自身或其子提示词');
  category = parent ? categoryName(parent) : (category ?? categoryName(item)).trim();
  const before = beforeId ? index.byId.get(beforeId) : null;
  if (beforeId && (!before || branch.has(beforeId) || (before.parentId || null) !== (parentId || null) || categoryName(before) !== category)) throw new Error('排序目标必须是同级提示词');
  const original = store.prompts;
  const rest = original.filter((node) => !branch.has(node.id));
  const moving = original.filter((node) => branch.has(node.id));
  if (moving.some(node => node.categoryTarget === category)) throw new Error('目录索引不能移入所指向的分类');
  const position = before ? rest.indexOf(before) : rest.length;
  const changed = (item.parentId || null) !== (parentId || null) || categoryName(item) !== category;
  if (item.parentId !== parentId) restoreLeaf(index.byId.get(item.parentId), index);
  if (parentId) item.parentId = parentId;
  else delete item.parentId;
  for (const node of moving) {
    if (category) node.category = category;
    else delete node.category;
  }
  store.prompts = [...rest.slice(0, position), ...moving, ...rest.slice(position)];
  return changed || original.some((node, i) => node !== store.prompts[i]);
}

export function referencingIndexes(nodes, removed) {
  return nodes.filter(node => !removed.has(node.id) && removed.has(node.targetId));
}

export function removeNode(store, id) {
  const index = indexNodes(store.prompts);
  const removed = subtreeIds(store.prompts, id, index);
  const links = referencingIndexes(store.prompts, removed);
  if (links.length) throw new Error(`请先修改或删除关联索引：${links.map(node => node.name).join('、')}`);
  restoreLeaf(index.byId.get(index.byId.get(id)?.parentId), index);
  store.prompts = store.prompts.filter((node) => !removed.has(node.id));
  return removed;
}

// Allocate every node identity before remapping links, including child-first imports.
export function copyImportedNodes(nodes, createId) {
  const ids = new Map(nodes.map((node) => [node.id, createId()]));
  return nodes.map((node) => ({ ...structuredClone(node), id: ids.get(node.id),
    ...(node.targetId ? { targetId: ids.get(node.targetId) } : {}),
    ...(node.parentId !== undefined ? { parentId: ids.get(node.parentId) } : {}),
  }));
}
