import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, cp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const root = fileURLToPath(new URL('.', import.meta.url));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Exercise the shipped shell entry in a separate checkout and data directory.
test('service script lifecycle, PID protection, conflicts and graceful save', { timeout: 90000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'prompt-category-service-'));
  for (const path of ['start.sh', 'scripts', 'server.mjs', 'schema.mjs', 'category-store.mjs', 'node-store.mjs', 'common-content-store.mjs', 'public']) {
    await cp(join(root, path), join(directory, path), { recursive: true });
  }
  await mkdir(join(directory, 'data'));
  await writeFile(join(directory, 'data/categories.json'), JSON.stringify({ version: 3, prompts: [] }));
  const occupied = http.createServer((req, res) => res.end('other service'));
  await new Promise((resolve) => occupied.listen(0, '127.0.0.1', resolve));
  const occupiedPort = occupied.address().port;
  const reserve = http.createServer();
  await new Promise((resolve) => reserve.listen(0, '127.0.0.1', resolve));
  const port = reserve.address().port;
  await new Promise((resolve) => reserve.close(resolve));
  const run = (args = [], env = {}) => new Promise((resolve, reject) => {
    const child = spawn('bash', [join(directory, 'start.sh'), ...args], {
      cwd: tmpdir(), env: { ...process.env, PORT: String(port), ...env },
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, output }));
  });
  const state = async () => JSON.parse(await readFile(join(directory, 'logs/server-runtime.json'), 'utf8'));
  const check = async (args, env) => {
    const result = await run(args, env);
    assert.equal(result.code, 0, result.output);
    return result.output;
  };
  const jobs = [];
  const verifyLaunchd = (pid) => {
    if (process.platform !== 'darwin') return;
    const parent = Number(execFileSync('ps', ['-p', String(pid), '-o', 'ppid='], { encoding: 'utf8' }).trim());
    assert.notEqual(parent, process.pid, 'server must not belong to the test caller');
    assert.equal(Number(execFileSync('ps', ['-p', String(parent), '-o', 'ppid='], { encoding: 'utf8' }).trim()), 1,
      'service supervisor must be created by launchd');
    const job = execFileSync('/bin/launchctl', ['list'], { encoding: 'utf8' }).split('\n')
      .find((line) => line.startsWith(`${parent}\t`) && line.includes('local.prompt-category.server.'));
    assert.ok(job, 'supervisor must be registered as our transient launchd job');
    jobs.push(job.split('\t').at(-1));
  };
  try {
    assert.match(await check(['status']), /未运行/);
    assert.equal((await run(['invalid'])).code, 1);
    assert.equal((await run([], { PORT: 'abc' })).code, 1);
    assert.match((await run([], { PORT: String(occupiedPort) })).output, /其他进程占用/);
    assert.equal((await fetch(`http://127.0.0.1:${occupiedPort}`)).status, 200);
    const starts = await Promise.all([run(), run()]);
    assert.ok(starts.some((result) => result.code === 0), JSON.stringify(starts));
    const first = await state();
    verifyLaunchd(first.pid);
    assert.match(await check(['status']), /运行中/);
    await pause(150);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/health`)).status, 200);
    assert.match(await check(), /已在运行/);
    assert.equal((await state()).pid, first.pid);
    // 页面文件和后端模块的改动都发布新版本，数据保存不触发更新。
    const version = async () => (await (await fetch(`http://127.0.0.1:${port}/api/code-version`)).json()).version;
    const initialVersion = await version();
    assert.match(await (await fetch(`http://127.0.0.1:${port}/`)).text(), new RegExp(initialVersion));
    await writeFile(join(directory, 'data/categories.json'), JSON.stringify({ version: 3, prompts: [] }, null, 2));
    assert.equal(await version(), initialVersion);
    await writeFile(join(directory, 'public/style.css'), '/* refresh */', { flag: 'a' });
    const pageVersion = await version();
    assert.notEqual(pageVersion, initialVersion);
    const serverFile = join(directory, 'server.mjs');
    await writeFile(serverFile, (await readFile(serverFile, 'utf8')).replace('ready: true', 'ready: true, updated: true'));
    const until = Date.now() + 6000;
    let updated;
    while (Date.now() < until && !updated) {
      await pause(100);
      const health = await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => null);
      if (health?.ok) updated = (await health.json()).updated;
    }
    assert.equal(updated, true);
    assert.notEqual(await version(), pageVersion);
    assert.equal((await state()).pid, first.pid);
    // Changing PORT must not create another writer for this project's data file.
    await check([], { PORT: String(occupiedPort) });
    assert.equal((await state()).pid, first.pid);
    assert.equal((await run(['restart'], { PORT: String(occupiedPort) })).code, 1);
    assert.equal((await state()).pid, first.pid);
    await check(['restart']);
    assert.notEqual((await state()).pid, first.pid);
    verifyLaunchd((await state()).pid);

    const current = await (await fetch(`http://127.0.0.1:${port}/api/store`)).json();
    const saved = { version: 3, prompts: [{ id: 'saved', name: '停服期间完成保存', description: '', color: 'blue', content: '' }] };
    const body = JSON.stringify({ revision: current.revision, data: saved });
    const previousStops = (await readFile(join(directory, 'logs/server.log'), 'utf8')).split('正在停止').length;
    let request;
    const response = new Promise((resolve, reject) => {
      request = http.request(`http://127.0.0.1:${port}/api/store`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      request.on('error', reject);
      request.flushHeaders();
      request.write(body.slice(0, 10));
    });
    await pause(150);
    const stopping = run(['stop']);
    // Finish a request already accepted by the server after TERM has been sent.
    const deadline = Date.now() + 5000;
    let observedStop = false;
    while (Date.now() < deadline) {
      const stops = (await readFile(join(directory, 'logs/server.log'), 'utf8')).split('正在停止').length;
      if (stops > previousStops) { observedStop = true; break; }
      await pause(50);
    }
    request.end(body.slice(10));
    assert.equal(await response, 200);
    assert.ok(observedStop, 'must observe this stop signal before finishing the save request');
    assert.equal((await stopping).code, 0);
    assert.deepEqual(JSON.parse(await readFile(join(directory, 'data/categories.json'), 'utf8')), saved);
    assert.match(await check(['stop']), /未运行/);
    await check();
    process.kill((await state()).pid, 'SIGSTOP');
    assert.equal((await run(['status'])).code, 1);
    await check(['stop']);
    // A stale record pointing at this test runner must never stop the runner.
    await writeFile(join(directory, 'logs/server-runtime.json'), JSON.stringify({ pid: process.pid, started: 'stale', command: 'node', port }));
    assert.match(await check(['stop']), /未运行/);
    process.kill(process.pid, 0);
    await writeFile(join(directory, 'data/categories.json'), '{broken');
    assert.equal((await run()).code, 1);
    assert.match(await check(['status']), /未运行/);
    assert.equal(await readFile(join(directory, 'data/categories.json'), 'utf8'), '{broken');
  } finally {
    await run(['stop', '--force']);
    occupied.closeAllConnections();
    await new Promise((resolve) => occupied.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
  if (jobs.length) {
    // The supervisor reaps the server before removing its one-shot job.
    const deadline = Date.now() + 5000;
    let listing;
    do {
      listing = execFileSync('/bin/launchctl', ['list'], { encoding: 'utf8' });
      if (jobs.every((label) => !listing.includes(label))) break;
      await pause(50);
    } while (Date.now() < deadline);
    assert.ok(jobs.every((label) => !listing.includes(label)), 'stopped launchd jobs must be removed');
  }
});
