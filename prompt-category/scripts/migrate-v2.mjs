import { readFile, writeFile, rename, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { migrateStore } from '../schema.mjs';
const path = fileURLToPath(new URL('../data/categories.json', import.meta.url));
const source = await readFile(path, 'utf8');
const old = JSON.parse(source);
if (old.version === 3) { console.log('已是新版结构，无需迁移'); process.exit(0); }
const data = migrateStore(old);
const backup = `${path}.v${old.version}-${Date.now()}.bak`;
await copyFile(path, backup);
await writeFile(`${path}.tmp`, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
await rename(`${path}.tmp`, path);
console.log(JSON.stringify({ backup, prompts: data.prompts.length }));
