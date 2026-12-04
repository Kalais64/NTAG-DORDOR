// Cetak token perangkat untuk seed dev (CORE_IAM-001: "token dicetak seed"; UI pairing di luar E1).
// Dipanggil `db:seed:e1` (PLATFORM-004) setelah perangkat ditulis: klaim dari baris device (tid, oid, did, ver).
import type { DeviceClaimsInput, TokenService } from '../platform/auth/index.js';

export interface SeedDevice {
  /** Label konsol, mis. `A·SNP·K1`. */
  label: string;
  tenantId: string;
  outletId: string;
  deviceId: string;
  tokenVersion: number;
}

/** Satu baris `label<TAB>token` per perangkat (urut masukan), untuk ditempel di `/pos/dev-device`. */
export async function deviceTokenLines(
  tokens: TokenService,
  devices: readonly SeedDevice[],
): Promise<string[]> {
  const lines: string[] = [];
  for (const d of devices) {
    const claims: DeviceClaimsInput = {
      typ: 'device',
      tid: d.tenantId,
      oid: d.outletId,
      did: d.deviceId,
      ver: d.tokenVersion,
    };
    lines.push(`${d.label}\t${await tokens.signDevice(claims)}`);
  }
  return lines;
}
