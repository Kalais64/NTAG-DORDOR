/**
 * Menjalankan server.js prototipe (CommonJS) apa adanya, termasuk dari branch yang root
 * package.json-nya `"type": "module"` (di situ `node server.js` gagal: require is not defined).
 * Pemakaian: node serve-prototype.ts <folder berisi server.js>
 */
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import path from 'node:path';
import { runInThisContext } from 'node:vm';

const root = path.resolve(process.argv[2] ?? process.cwd());
const file = path.join(root, 'server.js');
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
