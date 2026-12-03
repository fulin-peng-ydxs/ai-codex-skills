// Shared by the browser import boundary and the file API. Array order is node order.
export function validateStore(data) {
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
  list(data.flows, '流程', 100);
  for (const flow of data.flows) {
    identity(flow);
    string(flow.description, '流程描述', 2000);
    if (flow.category !== undefined) string(flow.category, '流程分类', 40);
    if (!['blue', 'purple', 'green', 'orange'].includes(flow.color)) fail('流程颜色不正确');
    list(flow.nodes, '节点', 100);
    for (const node of flow.nodes) {
      identity(node);
      string(node.description, '节点描述', 2000);
      list(node.prompts, '提示词', 100);
      for (const prompt of node.prompts) {
        identity(prompt);
        string(prompt.content, '提示词正文', 100000);
      }
    }
  }
  return data;
}
