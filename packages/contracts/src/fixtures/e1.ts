// Fixture E1 (docs/stories/E1-seed.md) dalam bentuk JSON wire, untuk handler MSW dan test. Bukan rahasia:
// token berbentuk JWT dengan tanda tangan palsu yang tidak pernah diterima server.
import type { z } from 'zod';

import type { PosCatalogResponseSchema } from '../catalog/index.js';
import type { ApiErrorSchema } from '../common/http.js';
import type {
  AccessTokenClaimsSchema,
  PinLoginResponseSchema,
  RefreshResponseSchema,
  StaffListResponseSchema,
} from '../iam/index.js';
import type { CreateCashOrderRequestSchema, CreateCashOrderResponseSchema } from '../pos/orders.js';
import { DEFAULT_OUTLET_TAX_SETTINGS, type OutletTaxSettings } from '../pos/tax-settings.js';
import type { CurrentShiftResponseSchema, OpenShiftRequestSchema } from '../shift/index.js';

type Wire<S extends z.ZodType> = z.input<S>;
const v7 = (suffix: string) => `01a22ee6-b000-7000-8000-${suffix.padStart(12, '0')}`;

/** UUIDv7 tetap (2026-12-01). Seed API sebaiknya mengimpor ini agar test BE & mock FE memakai ID sama. */
export const E1_IDS = {
  tenant: { A: v7('a00000'), B: v7('b00000') },
  outlet: { A_SNP: v7('a10000'), A_KMG: v7('a20000'), B_SNP: v7('b10000') },
  user: { Rina: v7('a00001'), Sari: v7('a10001'), Bima: v7('a10002'), Joko: v7('a20001') },
  userB: { Andi: v7('b00001'), Dewi: v7('b10001') },
  device: { A_SNP_K1: v7('a1d001'), A_SNP_K2: v7('a1d002'), A_KMG_K1: v7('a2d001') },
  deviceB: { B_SNP_K1: v7('b1d001'), B_SNP_K9: v7('b1d009') },
  catalogA: {
    kopi: v7('a0c001'),
    arenLatte: v7('a0f001'),
    medium: v7('a0e001'),
    large: v7('a0e002'),
  },
  catalogB: {
    kopi: v7('b0c001'),
    americano: v7('b0f001'),
    medium: v7('b0e001'),
    large: v7('b0e002'),
  },
  /** Metode bayar `cash` "Tunai" per outlet (seed PLATFORM-002). */
  paymentMethod: { A_SNP: v7('a1ca51'), A_KMG: v7('a2ca51'), B_SNP: v7('b1ca51') },
  shift: { A_SNP_K1: v7('a15001') },
  order: { A_SNP: v7('a10a01'), B_SNP: v7('b10a01') },
  payment: { A_SNP: v7('a10b01'), B_SNP: v7('b10b01') },
  idempotencyKey: v7('1d0001'),
} as const;
const I = E1_IDS;

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
/** base64url tanpa padding untuk teks ASCII (tanpa btoa/Buffer agar jalan di browser & Node). */
export function base64UrlAscii(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i += 3) {
    const n = (s.charCodeAt(i) << 16) | (s.charCodeAt(i + 1) << 8) | s.charCodeAt(i + 2);
    for (const k of [18, 12, 6, 0]) out += B64URL.charAt((n >> k) & 63);
  }
  return out.slice(0, out.length - ((3 - (s.length % 3)) % 3));
}
const mockJwt = (claims: object) =>
  `${base64UrlAscii('{"alg":"EdDSA","kid":"e1-mock"}')}.${base64UrlAscii(JSON.stringify(claims))}.mock`;

const device = (tid: string, oid: string, did: string, ver = 1) =>
  ({ typ: 'device', tid, oid, did, ver }) as const;
/** Klaim token perangkat; K9 `revoked` (ver 2) → 401 `DEVICE_REVOKED`. */
export const E1_DEVICE_CLAIMS = {
  A_SNP_K1: device(I.tenant.A, I.outlet.A_SNP, I.device.A_SNP_K1),
  A_SNP_K2: device(I.tenant.A, I.outlet.A_SNP, I.device.A_SNP_K2),
  A_KMG_K1: device(I.tenant.A, I.outlet.A_KMG, I.device.A_KMG_K1),
  B_SNP_K1: device(I.tenant.B, I.outlet.B_SNP, I.deviceB.B_SNP_K1),
  B_SNP_K9: device(I.tenant.B, I.outlet.B_SNP, I.deviceB.B_SNP_K9, 2),
};
export const E1_DEVICE_TOKENS = Object.fromEntries(
  Object.entries(E1_DEVICE_CLAIMS).map(([k, c]) => [k, mockJwt(c)]),
) as Record<keyof typeof E1_DEVICE_CLAIMS, string>;

const staff = (
  outlet: { code: string; name: string; timezone: 'Asia/Jakarta' | 'Asia/Makassar' },
  users: Record<string, string>,
) => ({
  outlet,
  staff: Object.entries(users).map(([displayName, id]) => ({
    id,
    displayName,
    pinStatus: 'normal' as const,
  })),
});
const WIB = 'Asia/Jakarta' as const;
/** `GET /pos/staff` (owner tanpa outlet ikut tampil di semua outlet tenant-nya), urut nama. */
export const E1_STAFF = {
  A_SNP: staff(
    { code: 'SNP', name: 'Senopati', timezone: WIB },
    { Bima: I.user.Bima, Rina: I.user.Rina, Sari: I.user.Sari },
  ),
  A_KMG: staff(
    { code: 'KMG', name: 'Kemang', timezone: WIB },
    { Joko: I.user.Joko, Rina: I.user.Rina },
  ),
  B_SNP: staff({ code: 'SNP', name: 'Pettarani', timezone: 'Asia/Makassar' }, I.userB),
} satisfies Record<string, Wire<typeof StaffListResponseSchema>>;

/** Sari login di A·SNP·K1 pada 2026-12-02T01:00Z, berlaku 15 menit. */
export const E1_ACCESS_CLAIMS_SARI = {
  kind: 'pos_pin',
  sub: I.user.Sari,
  tid: I.tenant.A,
  oid: I.outlet.A_SNP,
  did: I.device.A_SNP_K1,
  ver: 1,
  iat: 1796173200,
  exp: 1796174100,
} satisfies Wire<typeof AccessTokenClaimsSchema>;

export const E1_PIN_LOGIN_SARI = {
  accessToken: mockJwt(E1_ACCESS_CLAIMS_SARI),
  expiresIn: 900,
  refreshToken: 'e1-mock-refresh-sari-000000000000000000000A',
  refreshExpiresAt: '2026-12-02T05:00:00.000Z',
  user: {
    id: I.user.Sari,
    displayName: 'Sari',
    roleCode: 'kasir',
    permissions: ['shift.open', 'pos.order.create', 'pos.payment.cash'],
  },
} satisfies Wire<typeof PinLoginResponseSchema>;

/** `POST /auth/refresh` Sari 14 menit setelah login: access token baru +15 mnt, refresh token dirotasi. */
export const E1_REFRESH_SARI = {
  accessToken: mockJwt({ ...E1_ACCESS_CLAIMS_SARI, iat: 1796174040, exp: 1796174940 }),
  expiresIn: 900,
  refreshToken: 'e1-mock-refresh-sari-000000000000000000000B',
  refreshExpiresAt: '2026-12-02T05:14:00.000Z',
} satisfies Wire<typeof RefreshResponseSchema>;

const tax = (o: Partial<OutletTaxSettings>) => ({
  ...DEFAULT_OUTLET_TAX_SETTINGS,
  ...o,
  version: 1,
});
const menu = (
  ids: { kopi: string; medium: string; large: string },
  product: [id: string, name: string],
  [medium, large]: [number, number],
  taxSettings: ReturnType<typeof tax>,
) => ({
  categories: [{ id: ids.kopi, name: 'Kopi', sortOrder: 1 }],
  products: [
    {
      id: product[0],
      categoryId: ids.kopi,
      name: product[1],
      taxable: true,
      variants: [
        { id: ids.medium, name: 'Medium', price: medium, isDefault: true },
        { id: ids.large, name: 'Large', price: large, isDefault: false },
      ],
      modifierGroups: [],
    },
  ],
  taxSettings,
  catalogVersion: 1,
});
/** `GET /pos/catalog`: A·SNP exclude + SC 5% + bulat 500; A·KMG default; B·SNP include. */
export const E1_CATALOG = {
  A_SNP: menu(
    I.catalogA,
    [I.catalogA.arenLatte, 'Aren Palm Latte'],
    [32000, 38000],
    tax({ scBp: 500, cashRoundingMode: 'down', cashRoundingUnit: 500 }),
  ),
  A_KMG: menu(I.catalogA, [I.catalogA.arenLatte, 'Aren Palm Latte'], [32000, 38000], tax({})),
  B_SNP: menu(
    I.catalogB,
    [I.catalogB.americano, 'Iced Americano'],
    [28000, 33000],
    tax({ priceIncludesTax: true }),
  ),
} satisfies Record<string, Wire<typeof PosCatalogResponseSchema>>;

const shiftSari = {
  id: I.shift.A_SNP_K1,
  outletId: I.outlet.A_SNP,
  deviceId: I.device.A_SNP_K1,
  businessDate: '2026-12-02',
  openingFloat: 200000,
  openedBy: I.user.Sari,
  openedAt: '2026-12-02T01:00:30Z',
  openedOffline: false,
  status: 'open' as const,
};
/** `POST /shifts/open {id}` → `shiftSari`; `GET /shifts/current` sebelum/sesudah. */
export const E1_SHIFT = {
  openRequest: { id: I.shift.A_SNP_K1 } satisfies Wire<typeof OpenShiftRequestSchema>,
  currentNone: { shift: null, defaultOpeningFloat: 200000 },
  currentOpen: { shift: shiftSari, defaultOpeningFloat: 200000 },
} satisfies Record<string, Wire<typeof OpenShiftRequestSchema | typeof CurrentShiftResponseSchema>>;

type OrderReq = Wire<typeof CreateCashOrderRequestSchema>;
type Totals = Wire<typeof CreateCashOrderResponseSchema>['order']['totals'];
const line = (lineNo: number, productName: string, variantName: string, price: number, qty = 1) => {
  const gross = price * qty;
  return {
    lineNo,
    productName,
    variantName,
    unitPrice: price,
    modifiersTotal: 0,
    modifiers: [],
    qty,
    gross,
    discount: 0,
    net: gross,
  };
};
const paidOrder = (
  ids: [order: string, payment: string],
  req: OrderReq,
  lines: ReturnType<typeof line>[],
  totals: Totals,
  taxSnapshot: ReturnType<typeof tax>,
) => ({
  order: {
    id: ids[0],
    receiptNo: 'SNP-K1-0001',
    receiptSeq: 1,
    status: 'paid' as const,
    businessDate: '2026-12-02',
    serviceType: req.serviceType,
    label: req.label ?? null,
    lines,
    totals,
    taxSnapshot,
    createdAt: '2026-12-02T01:05:00Z',
    payment: {
      id: ids[1],
      amount: totals.grandTotal,
      tendered: req.payment.tendered,
      change: req.payment.tendered - totals.grandTotal,
    },
  },
});

const reqA: OrderReq = {
  serviceType: 'take_away',
  lines: [
    { variantId: I.catalogA.medium, qty: 1 },
    { variantId: I.catalogA.large, qty: 1 },
  ],
  payment: { kind: 'cash', tendered: 100000 },
};
const reqB: OrderReq = {
  serviceType: 'dine_in',
  label: 'Meja 3',
  lines: [
    { variantId: I.catalogB.medium, qty: 2 },
    { variantId: I.catalogB.large, qty: 1 },
  ],
  payment: { kind: 'cash', tendered: 100000 },
};
/** `POST /pos/orders` (+ `Idempotency-Key: E1_IDS.idempotencyKey`); angka = E1-seed §Angka acuan. */
export const E1_ORDER = {
  requestA_SNP: reqA,
  responseA_SNP: paidOrder(
    [I.order.A_SNP, I.payment.A_SNP],
    reqA,
    [line(1, 'Aren Palm Latte', 'Medium', 32000), line(2, 'Aren Palm Latte', 'Large', 38000)],
    {
      gross: 70000,
      discount: 0,
      net: 70000,
      taxableNet: 70000,
      serviceCharge: 3500,
      tax: 7350,
      rounding: -350,
      grandTotal: 80500,
      paid: 80500,
    },
    E1_CATALOG.A_SNP.taxSettings,
  ),
  requestB_SNP: reqB,
  responseB_SNP: paidOrder(
    [I.order.B_SNP, I.payment.B_SNP],
    reqB,
    [line(1, 'Iced Americano', 'Medium', 28000, 2), line(2, 'Iced Americano', 'Large', 33000)],
    {
      gross: 89000,
      discount: 0,
      net: 89000,
      taxableNet: 89000,
      serviceCharge: 0,
      tax: 8091,
      rounding: 0,
      grandTotal: 89000,
      paid: 89000,
    },
    E1_CATALOG.B_SNP.taxSettings,
  ),
} satisfies Record<
  string,
  Wire<typeof CreateCashOrderRequestSchema | typeof CreateCashOrderResponseSchema>
>;

/** Contoh body galat; status HTTP = `ERROR_STATUS[code]`. */
export const E1_ERRORS = {
  invalidPin: { code: 'INVALID_CREDENTIALS', message: 'PIN salah', details: { attemptsLeft: 4 } },
  pinLocked: {
    code: 'PIN_LOCKED',
    message: 'PIN terkunci',
    details: { lockedUntil: '2026-12-02T01:15:00Z' },
  },
  pinBlocked: { code: 'PIN_BLOCKED', message: 'PIN diblokir' },
  rateLimited: {
    code: 'RATE_LIMITED',
    message: 'Terlalu banyak PIN salah di perangkat ini',
    details: { retryAt: '2026-12-02T01:15:00Z' },
  },
  deviceRevoked: { code: 'DEVICE_REVOKED', message: 'Perangkat dicabut' },
  unauthenticated: { code: 'UNAUTHENTICATED', message: 'Login PIN diperlukan' },
  noOpenShift: { code: 'NO_OPEN_SHIFT', message: 'Buka shift dulu' },
  variantNotFound: {
    code: 'VARIANT_NOT_FOUND',
    message: 'Varian tidak tersedia',
    details: { variantIds: [I.catalogA.large] },
  },
  insufficientTender: {
    code: 'INSUFFICIENT_TENDER',
    message: 'Uang tunai kurang',
    details: { payable: 80500 },
  },
  paymentMethodInactive: {
    code: 'PAYMENT_METHOD_INACTIVE',
    message: 'Metode bayar tidak aktif',
    details: { kind: 'cash' },
  },
  idempotencyInProgress: { code: 'IDEMPOTENCY_IN_PROGRESS', message: 'Sedang diproses' },
} satisfies Record<string, Wire<typeof ApiErrorSchema>>;
