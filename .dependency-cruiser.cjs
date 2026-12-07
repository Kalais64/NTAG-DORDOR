// @ts-check
// Pagar arsitektur (docs/architecture/ARCHITECTURE.md §2, §8). Dijalankan di CI: `pnpm depcruise`.
// Mengubah file ini butuh persetujuan pemilik (hook .claude/settings.json).
const MODULES = '^apps/api/src/modules/';

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'core-not-to-mod',
      severity: 'error',
      comment:
        'Arah dependensi hanya mod-* → core-*. Core tidak pernah memanggil modul opsional; ' +
        'core memancarkan event, modul opsional berlangganan.',
      from: { path: `${MODULES}core-[^/]+/` },
      to: { path: `${MODULES}mod-[^/]+/` },
    },
    {
      name: 'no-cross-module-internals',
      severity: 'error',
      comment:
        'Antar modul hanya lewat facade publik modules/<x>/index.ts (atau domain event). ' +
        'Import ke api/, application/, domain/, infra/ modul lain dilarang.',
      from: { path: `${MODULES}([^/]+)/` },
      to: {
        path: `${MODULES}[^/]+/`,
        pathNot: [`${MODULES}$1/`, `${MODULES}[^/]+/index\\.ts$`],
      },
    },
    {
      name: 'platform-not-to-modules',
      severity: 'error',
      comment: 'platform/ adalah fondasi bersama; tidak boleh bergantung pada modul ERP mana pun.',
      from: { path: '^apps/api/src/platform/' },
      to: { path: MODULES },
    },
    {
      name: 'no-external-module-internals',
      severity: 'error',
      comment:
        'Kode di luar modules/ (seed, cli, platform) hanya memakai facade modules/<x>/index.ts, ' +
        'bukan api/, application/, domain/, infra/ (PLATFORM-004: seed tidak mengimpor core-iam/domain/).',
      from: {
        path: '^apps/api/src/',
        pathNot: [`${MODULES}`, '^apps/api/src/seed/', '\\.(test|spec)\\.ts$'],
      },
      to: { path: `${MODULES}[^/]+/.+/` },
    },
    {
      // Pengecualian SEMPIT untuk seed dev (disetujui orchestrator 2026-12-04, integrasi E1 PLATFORM-002/004):
      // seed bagian 2 menulis tabel katalog/pos/shift dengan tabel Drizzle bertipe, jadi seed boleh mengimpor
      // HANYA modules/<x>/infra/schema.ts. domain/, application/, api/ dan infra lain tetap dilarang
      // (bukti: apps/api/src/seed/seed-boundaries.test.ts). Seed tidak pernah jalan di DB berisi data kafe nyata.
      name: 'seed-only-module-schema',
      severity: 'error',
      comment:
        'src/seed hanya boleh memakai facade modules/<x>/index.ts atau tabel modules/<x>/infra/schema.ts; ' +
        'domain/, application/, api/ dan infra lain dilarang.',
      from: { path: '^apps/api/src/seed/', pathNot: '\\.(test|spec)\\.ts$' },
      to: {
        path: `${MODULES}[^/]+/.+/`,
        pathNot: `${MODULES}[^/]+/infra/schema\\.ts$`,
      },
    },
    {
      name: 'for-provisioning-only-cli',
      severity: 'error',
      comment:
        'forProvisioning() membuat TenantContext baru (ADR-002 Adendum 1 §4); hanya use case CLI provisioning.',
      from: { pathNot: ['^apps/api/src/platform/provisioning/', '\\.(test|spec)\\.ts$'] },
      to: { path: '^apps/api/src/platform/provisioning/for-provisioning\\.ts$' },
    },
    {
      name: 'for-seed-only-seed-and-tests',
      severity: 'error',
      comment: 'forSeed() hanya untuk seed (src/seed) dan test.',
      from: {
        pathNot: ['^apps/api/src/seed/', '^apps/api/test/', '\\.(test|spec)\\.ts$'],
      },
      to: { path: '^apps/api/src/platform/tenancy/for-seed\\.ts$' },
    },
    {
      // Memperketat (PLATFORM-011): audit_log append-only, ditulis hanya lewat facade `audit.record`
      // (platform/audit/index.ts). Melengkapi audit-writers.test.ts (regex) dengan resolusi import sungguhan.
      // Bukti penolakan: infra/ci/depcruise-negative.sh (dijalankan di CI).
      name: 'audit-schema-only-audit',
      severity: 'error',
      comment:
        'Tabel audit_log (platform/audit/schema.ts) hanya boleh diimpor dari platform/audit/** dan test; ' +
        'kode lain menulis audit lewat facade platform/audit (audit.record).',
      from: {
        pathNot: ['^apps/api/src/platform/audit/', '^apps/api/test/', '\\.(test|spec)\\.ts$'],
      },
      to: { path: '^apps/api/src/platform/audit/schema\\.ts$' },
    },
    {
      name: 'no-app-to-app',
      severity: 'error',
      comment: 'App tidak saling import. Kode bersama masuk packages/* (mis. packages/contracts).',
      from: { path: '^apps/([^/]+)/' },
      to: { path: '^apps/', pathNot: '^apps/$1/' },
    },
    {
      name: 'packages-not-to-apps',
      severity: 'error',
      comment: 'packages/* adalah pustaka; tidak boleh bergantung pada apps/*.',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'contracts-no-runtime-coupling',
      severity: 'error',
      comment: 'packages/contracts diimpor API dan frontend; tidak boleh menarik packages/ui.',
      from: { path: '^packages/contracts/' },
      to: { path: '^packages/ui/' },
    },
    {
      name: 'contracts-no-node-builtins',
      severity: 'error',
      comment:
        'packages/contracts juga dijalankan di browser (staff/order, iPad Safari); ' +
        'modul bawaan Node (node:crypto, fs, ...) dilarang di kode produksinya.',
      from: { path: '^packages/contracts/src/', pathNot: '\\.test\\.ts$' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Dependensi melingkar membuat batas modul kabur.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'not-to-unresolvable',
      severity: 'error',
      comment: 'Import harus bisa di-resolve.',
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: 'not-to-test',
      severity: 'error',
      comment: 'Kode produksi tidak boleh mengimpor file test.',
      from: { pathNot: '\\.(test|spec)\\.tsx?$' },
      to: { path: '\\.(test|spec)\\.tsx?$' },
    },
    {
      name: 'not-to-dev-dep',
      severity: 'error',
      comment: 'Kode produksi tidak boleh bergantung pada devDependencies.',
      from: {
        path: '^(apps|packages)/[^/]+/src/',
        pathNot: '\\.(test|spec)\\.tsx?$',
      },
      to: { dependencyTypes: ['npm-dev'], dependencyTypesNot: ['type-only'] },
    },
  ],
  options: {
    doNotFollow: { path: ['node_modules'] },
    exclude: { path: ['(^|/)dist/', '(^|/)coverage/', '(^|/)\\.turbo/'] },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.base.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['module', 'main', 'types', 'typings'],
      extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json'],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
