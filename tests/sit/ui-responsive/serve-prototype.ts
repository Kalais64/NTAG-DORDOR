/**
 * Menjalankan server prototipe (CommonJS) apa adanya. Sejak root package.json `"type": "module"`,
 * berkasnya bernama `server.cjs` (branch `chore/ai-team-planning` dan turunannya); `main` lama masih
 * `server.js`. Launcher memilih `server.cjs` bila ada, lalu `server.js`, dan membungkusnya sebagai CJS
 * supaya `server.js` di root ESM tidak gagal (`require is not defined`).
 * Pemakaian: node serve-prototype.ts <folder berisi server.cjs atau server.js>
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import path from 'node:path';
import { runInThisContext } from 'node:vm';

const root = path.resolve(process.argv[2] ?? process.cwd());
const candidates = ['server.cjs', 'server.js'].map((name) => path.join(root, name));
const file = candidates.find((candidate) => existsSync(candidate));
if (!file) {
  console.error(`serve-prototype: tidak ada server.cjs maupun server.js di ${root}`);
  process.exit(1);
}
const source = readFileSync(file, 'utf8').replace(/^#!.*\n/, '\n');
const mod = { exports: {} as unknown };
const wrapped = runInThisContext(Module.wrap(source), { filename: file }) as (
  exports: unknown,
  require: NodeJS.Require,
  module: { exports: unknown },
  filename: string,
  dirname: string,
) => void;
wrapped(mod.exports, createRequire(file), mod, file, root);
