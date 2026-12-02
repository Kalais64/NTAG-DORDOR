import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Folder keluaran screenshot + temuan JSON. Default di luar git (lihat .gitignore). */
export const outDir = path.resolve(process.env.UI_OUT ?? path.join(here, '.artifacts'));

/** Viewport wajib (CSS px). Lebar ≤ 480 = ponsel, selainnya tablet. */
export const VIEWPORTS: readonly (readonly [number, number])[] = [
  [360, 740],
  [390, 844],
  [430, 932],
  [768, 1024],
  [820, 1180],
  [1024, 1366],
  [1366, 1024],
  [800, 1280],
];
