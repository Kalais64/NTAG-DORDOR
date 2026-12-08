import { DeviceTokenClaimsSchema } from '@seduhin/contracts';
import Dexie, { type EntityTable } from 'dexie';

/** Satu baris per perangkat: token perangkat (seed/pairing) + nomor nota terakhir. */
export interface DeviceRow {
  id: 'self';
  token: string;
  tenantId: string;
  outletId: string;
  deviceId: string;
  lastReceiptSeq: number;
  /** Refresh token sesi PIN yang berjalan (PLATFORM-005); dibuang saat Kunci, ditolak, atau ganti perangkat. */
  refreshToken?: string;
  refreshExpiresAt?: string;
}

/** Keranjang tersimpan (uang sebagai string desimal agar aman di IndexedDB Safari). */
export interface CartRow {
  id: 'current';
  data: string;
}

export const db = new Dexie('seduhin-staff') as Dexie & {
  device: EntityTable<DeviceRow, 'id'>;
  cart: EntityTable<CartRow, 'id'>;
};
db.version(1).stores({ device: 'id', cart: 'id' });

export const getDevice = async () => (await db.device.get('self')) ?? null;

/** Klaim payload JWT dibaca tanpa verifikasi (hanya untuk deteksi ganti outlet, bukan otorisasi). */
export function readDeviceClaims(token: string) {
  const payload = token.split('.')[1] ?? '';
  const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
  return DeviceTokenClaimsSchema.parse(JSON.parse(json));
}

/**
 * Simpan token perangkat. Bila tenant/outlet berbeda dari yang tersimpan, keranjang (termasuk kunci
 * idempotensi tertunda) dibuang dan `lastReceiptSeq` direset (CORE_POS-003).
 */
export async function saveDeviceToken(token: string): Promise<DeviceRow> {
  const c = readDeviceClaims(token.trim());
  return db.transaction('rw', db.device, db.cart, async () => {
    const prev = await db.device.get('self');
    const sameOutlet = prev?.tenantId === c.tid && prev.outletId === c.oid;
    if (!sameOutlet) await db.cart.clear();
    const row: DeviceRow = {
      id: 'self',
      token: token.trim(),
      tenantId: c.tid,
      outletId: c.oid,
      deviceId: c.did,
      lastReceiptSeq: sameOutlet ? prev.lastReceiptSeq : 0,
    };
    await db.device.put(row);
    return row;
  });
}

export async function saveReceiptSeq(seq: number) {
  await db.device.update('self', { lastReceiptSeq: seq });
}

export async function saveRefreshToken(refreshToken: string, refreshExpiresAt: string) {
  await db.device.update('self', { refreshToken, refreshExpiresAt });
}

export async function clearRefreshToken() {
  await db.device.update('self', { refreshToken: undefined, refreshExpiresAt: undefined });
}
