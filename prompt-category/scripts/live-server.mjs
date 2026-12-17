import { watch } from 'node:fs';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';

// 主进程保持服务脚本登记的 PID。新线程加载成功后才让旧线程停止接收请求，
// 等它完成在途写入并退出，再由新线程监听同一端口，保持 JSON 单写者。
export function serve(entry, createApp, dependencies) {
  if (!isMainThread) {
    const server = createApp();
    const port = Number(process.env.PORT || 4173);
    parentPort.on('message', command => {
      if (command === 'start') {
        server.listen(port, '127.0.0.1', () => console.log(`Prompt Studio · http://127.0.0.1:${port}`));
      } else if (command === 'stop') {
        server.close(() => parentPort.close());
        server.closeIdleConnections();
      }
    });
    parentPort.postMessage('ready');
    return;
  }

  let current, pending, timer, stopping = false;
  const watcher = watch(new URL('.', entry), (_, name) => {
    if (!dependencies.has(name)) return;
    clearTimeout(timer);
    timer = setTimeout(prepare, 400);
  });

  function prepare() {
    if (stopping) return;
    // 连续保存时只保留最新的候选线程。
    pending?.terminate();
    const next = new Worker(entry);
    pending = next;
    next.on('error', error => console.error('工作台代码加载失败：', error));
    next.once('exit', code => {
      if (pending === next) pending = undefined;
      if (current === next) current = undefined;
      if (!current && !pending && !stopping) {
        watcher.close();
        process.exitCode = code || 1;
      }
    });
    next.once('message', async () => {
      if (pending !== next || stopping) return;
      if (current) {
        const previous = current;
        await new Promise(resolve => {
          previous.once('exit', resolve);
          previous.postMessage('stop');
        });
      }
      if (pending !== next || stopping) return;
      current = next;
      pending = undefined;
      next.postMessage('start');
    });
  }

  function shutdown() {
    if (stopping) return;
    stopping = true;
    console.log('正在停止：等待已接收的请求及 JSON 写入完成。');
    watcher.close();
    clearTimeout(timer);
    pending?.terminate();
    current?.postMessage('stop');
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  prepare();
}
