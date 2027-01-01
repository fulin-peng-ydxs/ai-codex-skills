import { validateScale } from './public/display-scale.mjs';
import http from 'node:http';
import { readFile, writeFile, rename, mkdir, stat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateStore, validateStore, projectData, legacyBackup } from './schema.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const maxBytes = 5 * 1024 * 1024;
const revision = (text) => createHash('sha256').update(text).digest('hex');
const assets = new Map([
  ['/', ['public/index.html', 'text/html']],
  ['/favicon.svg', ['public/favicon.svg', 'image/svg+xml']],
  ['/live-reload.js', ['public/live-reload.js', 'text/javascript']],
  ['/display-scale.mjs', ['public/display-scale.mjs', 'text/javascript']],
  ['/app.js', ['public/app.js', 'text/javascript']],
  ['/theme.js', ['public/theme.js', 'text/javascript']],
  ['/style.css', ['public/style.css', 'text/css']],
  ['/category-store.mjs', ['category-store.mjs', 'text/javascript']],
  ['/node-store.mjs', ['node-store.mjs', 'text/javascript']],
  ['/common-content-store.mjs', ['common-content-store.mjs', 'text/javascript']],
  ['/schema.mjs', ['schema.mjs', 'text/javascript']],
  ['/preview.mjs', ['public/preview.mjs', 'text/javascript']],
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
export function createApp({
  dataFile = join(root, 'data/categories.json'),
  principlesFile = join(root, 'public/principles.md'),
} = {}) {
  const scaleFile = join(dirname(dataFile), 'display-scale.json');
  async function readPrinciples() {
    const data = await readFile(principlesFile, 'utf8');
    return { data, revision: revision(data) };
  }
  async function readScale() {
    let text;
    try {
      text = await readFile(scaleFile, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      text = '{}';
    }
    const value = JSON.parse(text);
    const empty = value?.constructor === Object && !Object.keys(value).length;
    return { data: empty ? null : validateScale(value), revision: revision(text) };
  }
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
      result.backup = { path: `${dataFile}.v${source.version}-${Date.now()}.bak`, text: legacyBackup(text) };
    }
    return result;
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
        // 工作空间变动只通知编辑器，不触发页面重载。
        const storeRevision = await readFile(dataFile).then(revision, () => null);
        return send(res, 200, { version: await codeVersion(), storeRevision });
      }
      if (path === '/api/health' && req.method === 'GET') {
        await read();
        return send(res, 200, { service: 'prompt-category', pid: process.pid, ready: true });
      }
      // 理念正文是可编辑内容，保存时不触发整个工作台的代码热更新。
      if (path === '/principles.md' && ['GET', 'HEAD'].includes(req.method)) {
        const text = await readFile(principlesFile);
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
        return res.end(req.method === 'HEAD' ? undefined : text);
      }
      const isStore = path === '/api/store';
      const isScale = path === '/api/display-scale';
      const isPrinciples = path === '/api/principles';
      const resource = isStore || isScale || isPrinciples;
      const readCurrent = isPrinciples ? readPrinciples : isScale ? readScale : read;
      const file = isPrinciples ? principlesFile : isScale ? scaleFile : dataFile;
      if (resource && req.method === 'GET') return send(res, 200, await readCurrent());
      if (resource && req.method === 'PUT') {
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
          if (isPrinciples) {
            if (typeof payload?.data !== 'string' || !payload.data.trim()) throw new Error('工作台理念正文不能为空');
          } else if (isScale) validateScale(payload.data);
          else validateStore(payload.data);
        } catch (error) {
          return send(res, 400, { error: error.message });
        }
        const write = queue.then(async () => {
          const current = await readCurrent(true);
          if (isPrinciples && current.data === payload.data) {
            return send(res, 200, { revision: current.revision });
          }
          if (payload.revision !== current.revision) {
            if (isPrinciples) return send(res, 409, { error: '工作台理念已在别处修改。请先复制草稿，再重新加载并合并修改。' });
            send(res, 409, { error: isScale ? '界面比例已变更，请重新读取' : '文件已被其他窗口修改。请先导出当前草稿，再重新加载。' });
            return;
          }
          const text = isPrinciples ? payload.data : JSON.stringify(isScale ? payload.data : projectData(payload.data), null, 2) + '\n';
          await mkdir(dirname(file), { recursive: true });
          if (current.backup) {
            await writeFile(current.backup.path, current.backup.text, { flag: 'wx', mode: 0o600 });
          }
          await writeFile(`${file}.tmp`, text, { mode: 0o600 });
          await rename(`${file}.tmp`, file);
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
        // 单独打开图标时只允许其自身的明暗配色样式。
        if (path === '/favicon.svg') {
          const style = content.toString().match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
          const hash = createHash('sha256').update(style).digest('base64');
          res.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'sha256-${hash}'; base-uri 'none'; frame-ancestors 'none'`);
        }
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
