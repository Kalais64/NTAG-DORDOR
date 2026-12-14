/** Kontrak bersama API & frontend: skema Zod + fungsi domain murni. */
export const PACKAGE_ID = 'contracts' as const;

export * from './catalog/index.js';
export * from './common/http.js';
export * from './common/rupiah.js';
export * from './common/text.js';
export * from './events/registry.js';
export * from './events/stream.js';
export * from './iam/index.js';
export * from './modules/index.js';
export * from './modules/cli.js';
export * from './platform/index.js';
export * from './pos/index.js';
export * from './print/index.js';
export * from './shift/index.js';
// Fixture E1 (mock MSW, test): subpath `@seduhin/contracts/fixtures/e1`, tidak ikut ekspor utama.
