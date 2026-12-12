import { MAX_NODE_PROMPTS, validateNodeHierarchy } from './node-store.mjs';
import { validateCommonContents } from './common-content-store.mjs';

// Shared by the browser import boundary and file API. Array order is sibling order.
function validateLegacyStore(data) {
  const fail = (message) => { throw new Error(message); };
  const string = (value, label, max, required = false) => {
    if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
      fail(`${label}格式不正确${required ? '，且不能为空' : ''}`);
    }
  };
  const list = (value, label, max) => {
    if (!Array.isArray(value) || value.length > max) fail(`${label}必须是数组，且不超过 ${max} 项`);
  };
  const object = (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('数据项必须是对象');
  };
  const ids = new Set();
  const identity = (item) => {
    object(item);
    string(item.id, '标识', 100, true);
    if (ids.has(item.id)) fail('数据中存在重复标识');
    ids.add(item.id);
    string(item.name, '名称', 120, true);
  };
  object(data);
  if (data.version !== 1) fail('仅支持 version 为 1 的 JSON 文件');
  if (data.categories !== undefined) {
    list(data.categories, '流程', 100);
    for (const name of data.categories) string(name, '流程名称', 40, true);
  }
  if (data.categoryOrder !== undefined) {
    list(data.categoryOrder, '流程顺序', 101);
    for (const name of data.categoryOrder) string(name, '流程顺序名称', 40);
    if (new Set(data.categoryOrder).size !== data.categoryOrder.length) fail('流程顺序不能重复');
  }
  list(data.flows, '流程', 100);
  for (const flow of data.flows) {
    identity(flow);
    string(flow.description, '流程描述', 2000);
    if (flow.category !== undefined) string(flow.category, '旧版流程的所属分组', 40);
    if (!['blue', 'purple', 'green', 'orange'].includes(flow.color)) fail('流程颜色不正确');
    list(flow.nodes, '节点', 100);
    for (const node of flow.nodes) {
      identity(node);
      string(node.description, '节点描述', 2000);
      list(node.prompts, '提示词', MAX_NODE_PROMPTS);
      for (const prompt of node.prompts) {
        identity(prompt);
        string(prompt.content, '提示词正文', 100000);
      }
    }
  }
  return data;
}


export function validateStore(data) {
  if (!data || data.version !== 2 || !Array.isArray(data.nodes)) throw new Error('需要 version 为 2 的流程和节点数据');
  if (data.nodes.length > 10000) throw new Error('最多支持 10000 个节点');
  if (data.commonContents !== undefined) validateCommonContents(data.commonContents);
  const ids = new Set();
  const text = (value, max, label, required = false) => {
    if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw new Error(`${label}格式不正确`);
  };
  for (const key of ['categories', 'categoryOrder']) {
    if (data[key] !== undefined) {
      if (!Array.isArray(data[key]) || data[key].length > 1001) throw new Error('流程必须是数组且不超过 1001 项');
      for (const name of data[key]) text(name, 120, '流程', key === 'categories');
      if (new Set(data[key]).size !== data[key].length) throw new Error('流程不能重复');
    }
  }
  const identity = (item) => {
    if (!item || typeof item !== 'object') throw new Error('数据项必须是对象');
    text(item.id, 100, '标识', true); text(item.name, 120, '名称', true);
    if (ids.has(item.id)) throw new Error('数据中存在重复标识');
    ids.add(item.id);
  };
  for (const node of data.nodes) {
    identity(node); text(node.description, 2000, '节点描述');
    if (node.parentId !== undefined) text(node.parentId, 100, '父节点标识', true);
    if (node.category !== undefined) text(node.category, 120, '流程');
    if (!['blue', 'purple', 'green', 'orange'].includes(node.color)) throw new Error('节点颜色不正确');
    if (!Array.isArray(node.prompts) || node.prompts.length > MAX_NODE_PROMPTS) throw new Error(`提示词必须是数组且不超过 ${MAX_NODE_PROMPTS} 项`);
    for (const prompt of node.prompts) {
      identity(prompt); text(prompt.content, 100000, '提示词正文');
      // Optional for existing files; each variable stores a plain string value.
      if (prompt.variableHeights !== undefined) {
        const heights = prompt.variableHeights;
        if (!heights || typeof heights !== 'object' || Array.isArray(heights)) throw new Error('变量高度必须是对象');
        for (const [name, height] of Object.entries(heights)) {
          text(name, 100000, '变量名称', true);
          if (!Number.isInteger(height) || height < 96 || height > 10000) throw new Error('变量高度必须是 96 到 10000 的整数');
        }
      }
      for (const values of [prompt.variableValues, prompt.previewVariableValues]) {
        if (values === undefined) continue;
        if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('变量值必须是对象');
        for (const [name, value] of Object.entries(values)) {
          text(name, 100000, '变量名称', true);
          text(value, 100000, '变量值');
        }
      }
    }
  }
  validateNodeHierarchy(data.nodes);
  return data;
}

export function migrateStore(input) {
  if (input?.version === 2) return validateStore(input);
  validateLegacyStore(input);
  const categories = [], nodes = [];
  for (const flow of input.flows) {
    let name = flow.name.trim(), suffix = 2;
    while (categories.includes(name)) name = `${flow.name.trim().slice(0, 110)} (${suffix++})`;
    categories.push(name);
    for (const node of flow.nodes) nodes.push({ ...node, category: name, color: flow.color, prompts: node.prompts.map((prompt) => ({ ...prompt })) });
  }
  return validateStore({ version: 2, categories, categoryOrder: [...categories, ''], nodes });
}
