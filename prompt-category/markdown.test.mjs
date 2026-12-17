import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from './public/markdown.mjs';

test('guide preview renders headings, lists, emphasis and repository references', () => {
  const html = renderMarkdown('# AI 场景使用指南\n\n## 简单任务\n\n直接描述需求。\n\n## 专项任务\n\n[提示词工作台](prompt-category/README.md)\n\n## 复杂任务\n\n- **核心工作必须协作**：按流程推进。');
  assert.match(html, /<h1>AI 场景使用指南<\/h1>/);
  assert.equal((html.match(/<h2>/g) || []).length, 3);
  assert.match(html, /<ul>/);
  assert.match(html, /<strong>核心工作必须协作<\/strong>/);
  assert.match(html, /<code>prompt-category\/README.md<\/code>/);
});

test('guide preview escapes HTML and prevents unsafe link schemes', () => {
  const html = renderMarkdown('# <img src=x onerror=alert(1)>\n\n**<script>alert(1)</script>**\n\n[危险](javascript:alert) [安全](https://example.com/?a=1&b=2)\n\n```html\n<script>恶意代码</script>\n```\n\n1. `{{原文}}`\n2. 正常正文');
  assert.doesNotMatch(html, /<script|<img|href="javascript:/);
  assert.match(html, /&lt;img/);
  assert.match(html, /<pre><code>&lt;script&gt;/);
  assert.match(html, /href="https:\/\/example.com\/\?a=1&amp;b=2"/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.match(html, /<ol>\n<li><code>\{\{原文\}\}<\/code><\/li>/);
  assert.match(renderMarkdown('```\n未闭合 <代码>'), /<pre><code>未闭合 &lt;代码&gt;<\/code><\/pre>/);
  assert.equal(renderMarkdown(''), '');
});
