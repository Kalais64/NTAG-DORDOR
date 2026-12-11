import type { ComponentType } from 'react';

/**
 * Satu bagian halaman setelan outlet (CORE_POS-005 kerangka). Tiap bagian memuat datanya sendiri (TanStack Query) dan
 * punya tombol Simpan sendiri. Story lain menambah bagian cukup dengan satu berkas `sections/<nama>.section.tsx`
 * yang mengekspor `section`; route dan berkas ini tidak diubah.
 */
export interface SettingsSection {
  /** Unik; dipakai sebagai id anchor (`#setelan-<id>`). */
  id: string;
  /** Urutan tampil (kecil dulu). */
  order: number;
  title: string;
  Component: ComponentType<{ outletId: string }>;
}

/** Kumpulkan bagian dari modul hasil glob, urut `order` lalu `id`; id ganda = galat pemrograman. */
export function collectSections(modules: Record<string, { section?: SettingsSection }>) {
  const list: SettingsSection[] = [];
  for (const [file, mod] of Object.entries(modules)) {
    if (!mod.section) throw new Error(`${file} tidak mengekspor \`section\``);
    if (list.some((s) => s.id === mod.section?.id))
      throw new Error(`id bagian setelan ganda: ${mod.section.id}`);
    list.push(mod.section);
  }
  return list.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

export const SETTINGS_SECTIONS = collectSections(
  import.meta.glob<{ section?: SettingsSection }>('./*.section.tsx', { eager: true }),
);
