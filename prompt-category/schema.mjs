import { isIndexNode, validateNodeHierarchy } from './node-store.mjs';
import { categoryName, categoryNames } from './category-store.mjs';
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
    list(data.categories, '分类', 100);
    for (const name of data.categories) string(name, '分类名称', 40, true);
  }
  if (data.categoryOrder !== undefined) {
    list(data.categoryOrder, '分类顺序', 101);
    for (const name of data.categoryOrder) string(name, '分类顺序名称', 40);
    if (new Set(data.categoryOrder).size !== data.categoryOrder.length) fail('分类顺序不能重复');
  }
  list(data.flows, '分类', 100);
  for (const legacyCategory of data.flows) {
    identity(legacyCategory);
    string(legacyCategory.description, '分类描述', 2000);
    if (legacyCategory.category !== undefined) string(legacyCategory.category, '旧版条目的所属分组', 40);
    if (!['blue', 'purple', 'green', 'orange'].includes(legacyCategory.color)) fail('分类颜色不正确');
    list(legacyCategory.nodes, '提示词', 100);
    for (const node of legacyCategory.nodes) {
      identity(node);
      string(node.description, '提示词描述', 2000);
      list(node.prompts, '提示词', 100);
      for (const prompt of node.prompts) {
        identity(prompt);
        string(prompt.content, '提示词正文', 100000);
      }
    }
  }
  return data;
}


function validateRecords(data, legacy) {
  const records = legacy ? data.nodes : data.prompts;
  if (!Array.isArray(records) || records.length > 10000) throw new Error('提示词必须是数组且不超过 10000 项');
  if (data.commonContents !== undefined) validateCommonContents(data.commonContents);
  const ids = new Set();
  const text = (value, max, label, required = false) => {
    if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw new Error(`${label}格式不正确`);
  };
  for (const key of ['categories', 'categoryOrder']) {
    if (data[key] !== undefined) {
      if (!Array.isArray(data[key]) || data[key].length > 1001) throw new Error('分类必须是数组且不超过 1001 项');
      for (const name of data[key]) text(name, 120, '分类', key === 'categories');
      if (new Set(data[key]).size !== data[key].length) throw new Error('分类不能重复');
    }
  }
  const identity = (item) => {
    if (!item || typeof item !== 'object') throw new Error('数据项必须是对象');
    text(item.id, 100, '标识', true); text(item.name, 120, '名称', true);
    if (ids.has(item.id)) throw new Error('数据中存在重复标识');
    ids.add(item.id);
  };
  for (const node of records) {
    identity(node); text(node.description, 2000, '提示词描述');
    if (node.targetId !== undefined) {
      if (legacy) throw new Error('旧版数据不支持索引');
      text(node.targetId, 100, '索引目标', true);
    }
    if (node.categoryTarget !== undefined) {
      if (legacy) throw new Error('旧版数据不支持分类目录');
      text(node.categoryTarget, 120, '目录目标', true);
    }
    if (node.parentId !== undefined) text(node.parentId, 100, '父提示词标识', true);
    if (node.category !== undefined) text(node.category, 120, '分类');
    if ((legacy || node.color !== undefined) && !['blue', 'purple', 'green', 'orange'].includes(node.color)) throw new Error('提示词颜色不正确');
    if (!legacy && 'prompts' in node) throw new Error('每条提示词只能有一份正文');
    if (legacy && (!Array.isArray(node.prompts) || node.prompts.length > 100)) throw new Error(`提示词必须是数组且不超过 100 项`);
    for (const prompt of legacy ? node.prompts : [node]) {
      if (legacy) identity(prompt);
      text(prompt.content, 100000, '提示词正文');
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
  validateNodeHierarchy(records);
  const categorySet = new Set(categoryNames({ categories: data.categories, prompts: records }));
  for (const node of records) {
    if (node.categoryTarget === undefined) continue;
    if (!categorySet.has(node.categoryTarget)) throw new Error('目录目标分类不存在');
    if (categoryName(node) === node.categoryTarget) throw new Error('目录索引不能指向所在分类');
  }
  return data;
}

export function validateStore(data) {
  if (data?.version !== 3 || 'nodes' in data) throw new Error('需要 v3 提示词数据，请刷新页面或导入旧版 JSON');
  return validateRecords(data, false);
}

// 第一条沿用旧条目标识，已有下级仍指向它。其余条目按原顺序插入同级。
function flattenStore(data) {
  validateRecords(data, true);
  const { nodes, categories, categoryOrder, commonContents } = data;
  const prompts = [];
  for (const group of nodes) {
    const { description, category, parentId } = group;
    const entries = group.prompts.length ? group.prompts : [{ content: '' }];
    for (const [index, entry] of entries.entries()) {
      const { content, variableValues, previewVariableValues, variableHeights } = entry;
      const title = entry.name && entry.name !== group.name && entry.name !== '默认'
        ? `${group.name} · ${entry.name}` : group.name;
      prompts.push({
        id: index ? entry.id : group.id, name: title.length <= 120 ? title : entry.name,
        description, category, parentId, content, variableValues, previewVariableValues, variableHeights,
      });
    }
  }
  return validateStore({ version: 3, categories, categoryOrder, commonContents, prompts });
}

export function migrateStore(input) {
  if (input?.version === 3) {
    validateStore(input);
    if (!input.prompts.some(prompt => Object.hasOwn(prompt, 'color'))) return input;
    return { ...input, prompts: input.prompts.map(({ color, ...prompt }) => prompt) };
  }
  if (input?.version === 2) return flattenStore(input);
  validateLegacyStore(input);
  const categories = [], nodes = [];
  for (const legacyCategory of input.flows) {
    let name = legacyCategory.name.trim(), suffix = 2;
    while (categories.includes(name)) name = `${legacyCategory.name.trim().slice(0, 110)} (${suffix++})`;
    categories.push(name);
    for (const node of legacyCategory.nodes) nodes.push({ ...node, category: name, color: legacyCategory.color, prompts: node.prompts.map((prompt) => ({ ...prompt })) });
  }
  return flattenStore({ version: 2, categories, categoryOrder: [...categories, ''], nodes });
}

// 预览与保存共用占位符识别规则，变量值中的双花括号只作为普通文本。
export function variableMatches(content) {
  return content.matchAll(/\{\{\s*([^{}\r\n]+?)\s*\}\}/g);
}

export function templateVariableSet(content) {
  return new Set(Array.from(variableMatches(content), match => match[1]));
}

// 索引保留自己的预览身份。只在读取时合并默认值，空串也是明确的覆盖。
export function resolvePrompt(entry, prompts) {
  if (!entry?.targetId) return entry;
  const target = prompts.find(item => item.id === entry.targetId);
  if (!target || target.isPrompt === false || isIndexNode(target)) throw new Error('索引目标已失效');
  const variableValues = { ...target.variableValues, ...entry.variableValues };
  return { ...entry, content: target.content, variableValues, targetName: target.name };
}

// 仅过滤输出，编辑期间恢复占位符时仍可沿用原值。
export function projectPrompt({ id, name, description, category, parentId, isPrompt, targetId, categoryTarget, content, variableValues }, target) {
  if (variableValues && (!targetId || target)) {
    const names = templateVariableSet(targetId ? target.content : content);
    variableValues = Object.fromEntries(Object.entries(variableValues).filter(([name]) => names.has(name)));
  }
  return { id, name, description, category, parentId, isPrompt, targetId, categoryTarget, content, variableValues };
}

// 读取时保留旧偏好供浏览器接收，保存和导出时只写工作空间字段。
export function projectData({ categoryOrder, categories, commonContents, prompts }) {
  const byId = new Map(prompts.map(p => [p.id, p]));
  return {
    version: 3, categoryOrder, categories,
    commonContents: commonContents?.map(({ id, name, content }) => ({ id, name, content })),
    prompts: prompts.map(p => projectPrompt(p, byId.get(p.targetId))),
  };
}

// 仅处理旧版提示词自身的偏好字段，保留同名变量、旧版结构和恢复所需的颜色。
export function legacyBackup(text) {
  const source = JSON.parse(text);
  const nodes = source.version === 1 ? source.flows.flatMap(flow => flow.nodes) : source.nodes;
  let changed = false;
  for (const node of nodes) {
    for (const prompt of node.prompts) {
      if ('previewVariableValues' in prompt || 'variableHeights' in prompt) {
        delete prompt.previewVariableValues;
        delete prompt.variableHeights;
        changed = true;
      }
    }
  }
  return changed ? JSON.stringify(source, null, 2) + '\n' : text;
}
