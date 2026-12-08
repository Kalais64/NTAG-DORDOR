// Pemuat CommonJS untuk menu-data.js (skrip browser). Root monorepo memakai "type": "module",
// sehingga require('./menu-data.js') dibaca sebagai ESM dan menghasilkan objek kosong.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const mod = { exports: {} };
const src = fs.readFileSync(path.join(__dirname, 'menu-data.js'), 'utf8');
// Realm yang sama (bukan runInNewContext) agar array/objek lolos deepStrictEqual.
vm.runInThisContext(`(function (module) {${src}\n})`, { filename: 'menu-data.js' })(mod);
module.exports = mod.exports;
