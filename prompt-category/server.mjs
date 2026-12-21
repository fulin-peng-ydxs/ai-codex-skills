import http from 'node:http';
import { readFile, writeFile, rename, mkdir, stat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateStore, validateStore } from './schema.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const maxBytes = 5 * 1024 * 1024;
const revision = (text) => createHash('sha256').update(text).digest('hex');
const assets = new Map([
  ['/', ['public/index.html', 'text/html']],
  ['/live-reload.js', ['public/live-reload.js', 'text/javascript']],
  ['/app.js', ['public/app.js', 'text/javascript']],
  ['/theme.js', ['public/theme.js', 'text/javascript']],
  ['/style.css', ['public/style.css', 'text/css']],
  ['/category-store.mjs', ['category-store.mjs', 'text/javascript']],
  ['/node-store.mjs', ['node-store.mjs', 'text/javascript']],
  ['/common-content-store.mjs', ['common-content-store.mjs', 'text/javascript']],
  ['/schema.mjs', ['schema.mjs', 'text/javascript']],
  ['/preview.mjs', ['public/preview.mjs', 'text/javascript']],
  ['/markdown.mjs', ['public/markdown.mjs', 'text/javascript']],
]);

// 只检查实际提供的页面资源。共享模块与接口由服务线程重载，版本随线程切换。
const serviceVersion = randomUUID();
const pageFiles = [...assets.values()].map(([file]) => file).filter(file => file.startsWith('public/'));
async function codeVersion() {
  const stamps = await Promise.all(pageFiles.map(async file => {
    const info = await stat(join(root, file), { bigint: true });
    return `${info.ino}:${info.mtimeNs}:${info.size}`;
  }));
  return revision(serviceVersion + stamps.join('|'));
}

// A single server owns these resources. Writes are serialized and atomically replace each file.
export function createApp({ dataFile = join(root, 'data/categories.json'), guideFile = join(dirname(dataFile), 'guide.json') } = {}) {
  let queue = Promise.resolve();
  const send = (res, status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(value));
  };
  const read = async (beforeWrite = false) => {
    const text = await readFile(dataFile, 'utf8');
    const source = JSON.parse(text);
    const result = { data: migrateStore(source), revision: revision(text) };
    // 只在首次覆盖旧格式时备份，读取和健康检查均不改动磁盘。
    if (beforeWrite && source.version !== 3) {
      result.backup = { path: `${dataFile}.v${source.version}-${Date.now()}.bak`, text };
    }
    return result;
  };
  // The guide has its own workspace data file and revision, separate from ordinary nodes.
  const readGuide = async () => {
    const text = await readFile(guideFile, 'utf8');
    const guide = JSON.parse(text);
    if (guide?.version !== 1 || typeof guide.content !== 'string') throw new Error('使用指南数据格式无效');
    return { content: guide.content, revision: revision(text) };
  };
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    const host = req.headers.host || '';
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) return send(res, 403, { error: '仅允许本机访问' });
    if (req.headers.origin && req.headers.origin !== `http://${host}`) return send(res, 403, { error: '来源不匹配' });
    const path = new URL(req.url, `http://${host}`).pathname;
    try {
      if (path === '/api/code-version' && req.method === 'GET') {
        return send(res, 200, { version: await codeVersion() });
      }
      if (path === '/api/health' && req.method === 'GET') {
        await read();
        return send(res, 200, { service: 'prompt-category', pid: process.pid, ready: true });
      }
      const isGuide = path === '/api/guide';
      const isResource = isGuide || path === '/api/store';
      const readResource = isGuide ? readGuide : read;
      if (isResource && req.method === 'GET') return send(res, 200, await readResource());
      if (isResource && req.method === 'PUT') {
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: '请提交 JSON' });
        const chunks = [];
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > maxBytes) return send(res, 413, { error: '文件不能超过 5 MB' });
          chunks.push(chunk);
        }
        let payload;
        try {
          payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (isGuide) {
            if (typeof payload?.content !== 'string') throw new Error('使用指南正文必须是文本');
          } else validateStore(payload.data);
        } catch (error) {
          return send(res, 400, { error: error.message });
        }
        const write = queue.then(async () => {
          const current = await readResource(true);
          if (payload.revision !== current.revision) {
            send(res, 409, { error: isGuide ? '使用指南已被其他窗口或编辑器修改。请先下载指南，再重新加载。' : '文件已被其他窗口修改。请先导出当前草稿，再重新加载。' });
            return;
          }
          // Normalize storage to the documented hierarchy; unknown import fields are ignored.
          const clean = isGuide ? { version: 1, content: payload.content } : {
            version: 3,
            ...(payload.data.categoryOrder !== undefined ? { categoryOrder: payload.data.categoryOrder } : {}),
            ...(payload.data.categories !== undefined ? { categories: payload.data.categories } : {}),
            ...(payload.data.commonContents !== undefined ? { commonContents: payload.data.commonContents.map(({ id, name, content }) => ({ id, name, content })) } : {}),
            prompts: payload.data.prompts.map(({ id, name, description, color, category, parentId, isPrompt, content, variableValues, previewVariableValues, variableHeights }) => ({
              id, name, description, color,
              ...(category !== undefined ? { category } : {}),
              ...(parentId !== undefined ? { parentId } : {}),
              isPrompt, content, variableHeights, variableValues, previewVariableValues,
            })),
          };
          const text = JSON.stringify(clean, null, 2) + '\n';
          const target = isGuide ? guideFile : dataFile;
          await mkdir(dirname(target), { recursive: true });
          if (current.backup) {
            await writeFile(current.backup.path, current.backup.text, { flag: 'wx', mode: 0o600 });
          }
          await writeFile(`${target}.tmp`, text, { mode: 0o600 });
          await rename(`${target}.tmp`, target);
          send(res, 200, { revision: revision(text) });
        });
        queue = write.catch(() => {});
        await write;
        return;
      }
      if (['GET', 'HEAD'].includes(req.method) && assets.has(path)) {
        const [file, type] = assets.get(path);
        const content = path === '/'
          ? (await readFile(join(root, file), 'utf8')).replace('__CODE_VERSION__', await codeVersion())
          : await readFile(join(root, file));
        res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
        res.end(req.method === 'HEAD' ? undefined : content);
        return;
      }
      send(res, 404, { error: '未找到内容' });
    } catch (error) {
      console.error('Request failed:', error.code || error.message);
      if (!res.headersSent) send(res, 500, { error: '无法读写数据文件，请检查文件格式及目录权限。当前编辑仍保留在页面中。' });
      else res.end();
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { serve } = await import('./scripts/live-server.mjs');
  const shared = [...assets.values()].map(([file]) => file).filter(file => !file.startsWith('public/'));
  serve(new URL(import.meta.url), createApp, new Set(['server.mjs', ...shared]));
}
