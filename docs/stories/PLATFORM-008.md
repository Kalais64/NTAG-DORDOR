# PLATFORM-008 — SSE per outlet + heartbeat + catch-up `?since=<seq>` + header keamanan
**Modul:** lapisan platform (`platform/sse`) · **BP:** BP-04.S6, BP-05.S1–S2, BP-02.S7 (penerima realtime) · **Backlog:** F1-PLT-4, QA-E1-03
· **Estimasi:** ≤1 hari agen · **Status:** Draft (review)
**Dependensi:** PLATFORM-006 (`RelayPublished`, registry event), PLATFORM-005 (refresh saat sambung ulang); uji perangkat nyata butuh
domain + Cloudflare Tunnel bernama (Quick Tunnel tidak mendukung SSE [1]; KEPUTUSAN §6, METODE M8) · **Dibutuhkan oleh:** KDS layar, cetak lewat Print Station, QR
**Konteks (≤5):** `CLAUDE.md`, `adr/0001-outbox-relay-event-rules.md` (§5–6), `ARCHITECTURE.md` §7, `qa/E2E-E1.md` (QA-E1-03), `PLATFORM-006.md`.

**User story:** Sebagai perangkat outlet (POS, layar KDS, Print Station), saya menerima perubahan outlet saya secara realtime dan, setelah
koneksi putus, menyusul semua yang terlewat tanpa celah dan tanpa melihat data outlet atau tenant lain.

## Aturan
- `GET /outlets/:outletId/stream?since=<seq>` · `Bearer` (access token PIN) atau `Device`. `:outletId` ≠ `oid` token → 404 `NOT_FOUND` (tidak membocorkan keberadaan).
- **Event tipis:** hanya tipe yang di registry contracts punya proyeksi `sse` yang dikirim, dengan isi `{seq, type, v, outletId, occurredAt, ref}`;
  `ref` = ID entitas dari proyeksi (mis. `OrderPaid` → `{orderId}`). Payload penuh tidak dikirim; klien mengambil data lewat REST (izin
  berlaku) dan membatalkan cache TanStack Query. Event `outlet_id` kosong (level tenant) dikirim ke semua outlet tenant itu.
- **Urutan tanpa celah:** saat sambung, pelanggan didaftarkan ke hub (buffer) lebih dulu, lalu catch-up `seq > since` dari DB (halaman 500,
  RLS `withTenant`), lalu buffer dikirim dengan `seq` > terakhir terkirim (dedup per `seq`). Format SSE: `id: <seq>`, `event: <type>`, `data: <json>`.
- **Kontrol:** pesan pertama `event: hello` `{headSeq}`. `since` kosong → mulai dari `headSeq`. `since` > `headSeq`, atau selisih > 1.000 event
  → `event: reset` lalu tutup (klien memuat ulang data penuh dan menyambung dengan `headSeq` baru). Heartbeat komentar `: hb` tiap 25 dtk
  (jauh di bawah Proxy Read Timeout Cloudflare 125 dtk [2]); setiap heartbeat status perangkat/staf dicek ulang (`DeviceStatusPort`, `UserStatusPort`),
  tidak sah → tutup. Stream `Bearer` ditutup server saat `exp` token. Maks 2 stream per perangkat; stream ke-3 menutup yang tertua (aturan sistem).
- **Header (QA-E1-03):** respons ditulis lewat `reply.hijack()` + `reply.raw.writeHead(200, {...reply.getHeaders(), ...})`, sehingga header
  CORS dan `SECURITY_HEADERS` tetap ada; plus `content-type: text/event-stream; charset=utf-8`, `cache-control: no-store, no-transform`,
  `x-accel-buffering: no`. HSTS dipasang di edge (DevOps).
- **Klien** (`apps/staff`): `fetch` + `ReadableStream` (EventSource tidak bisa mengirim header `Authorization`), sambung ulang dengan backoff
  1→30 dtk + jitter memakai `since` = `seq` terakhir; 401 → refresh (PLATFORM-005) lalu sambung; `visibilitychange` ke terlihat (iPad Safari
  menangguhkan tab latar) → sambung ulang segera; indikator kecil "Realtime terputus" setelah >10 dtk.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** stream A·SNP terbuka dengan `since=s` **When** relay menerbitkan `OrderPaid` A·SNP, `OrderPaid` A·KMG, dan `OrderPaid` B **Then** hanya event A·SNP diterima, berisi `ref.orderId` tanpa payload penuh; `id` = `seq` | `sse.routing` |
| AC2 | **Given** klien terputus setelah `seq` 10 dan event 11–14 terbit (13 terbit tepat saat catch-up berjalan) **When** sambung `since=10` **Then** diterima 11, 12, 13, 14 tepat sekali, berurutan; `since` > head atau selisih >1.000 → `event: reset` | `sse.catch-up`, `sse.reset` |
| AC3 | **Isolasi.** **Given** token A·SNP **When** `GET /outlets/<id KMG>/stream` atau `<id outlet B>` **Then** 404; **Given** perangkat K1 dicabut atau staf dinonaktifkan saat stream terbuka **Then** stream ditutup ≤ 1 heartbeat; stream `Bearer` ditutup saat `exp` | `sse.authz`, `sse.revocation` |
| AC4 | **Given** respons stream **Then** memuat semua `SECURITY_HEADERS` + header CORS untuk origin terdaftar + `content-type: text/event-stream` + `cache-control: no-store, no-transform` (dibandingkan dengan konstanta, bukan daftar tulisan tangan); heartbeat tiap 25 dtk (jam palsu) | `sse.headers`, `sse.heartbeat` |
| AC5 | **Given** POS di Chrome Android dan Safari iPad (Playwright Chromium + WebKit) **When** server dimatikan 5 dtk lalu hidup lagi, atau tab disembunyikan lalu ditampilkan **Then** klien menyambung dengan `since` dan tidak ada event terlewat (event uji `ShiftOpened`); indikator terputus muncul >10 dtk. Uji tablet Android + iPad nyata lewat domain + tunnel bernama dicatat di log run | `e2e/sse-reconnect.spec.ts` |

## Sketsa kontrak
| Unit | Bentuk |
|---|---|
| Endpoint | `GET /outlets/:outletId/stream?since=<int ≥0>` → `text/event-stream` · 401 `UNAUTHENTICATED`/`DEVICE_*` · 404 `NOT_FOUND` · 400 `VALIDATION` |
| `packages/contracts/src/events/` | `SseMessageSchema = { seq: int, type, v: int, outletId: uuid \| null, occurredAt, ref: Record<string, uuid> }` · `HelloSchema {headSeq}` · proyeksi `sse?: (payload) => ref` di `EVENT_REGISTRY` (`ShiftOpened` → `{shiftId}`, `OrderPaid` → `{orderId}`, `OrderSubmitted` → `{orderId}`) |
| FE | `useOutletStream()` + peta `invalidateOn[type] → queryKey[]` |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| platform.outbox_event | baca catch-up (`tenant_id, outlet_id, seq`, indeks `outbox_event_stream_idx`) | tenant / outlet |
| device.device, iam.user, iam.user_outlet_role | baca lewat port saat heartbeat | outlet / tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±260 baris non-test) | Proyeksi `sse` + skema pesan di contracts (±40), hub + routing + buffer/dedup (±90), controller + catch-up + kontrol + header (±100), cek ulang heartbeat + batas stream (±30), test AC1–4 | `packages/contracts/src/events/`, `apps/api/src/platform/sse/` |
| FE · PR 2 (±170 baris non-test) | Parser stream `fetch`, sambung ulang/backoff/`visibilitychange`, refresh 401, hook + peta invalidasi, indikator, smoke AC5 | `apps/staff/src/lib/stream/`, `apps/staff/src/features/realtime/`, `apps/staff/e2e/` |
| DevOps (±20 baris) | Ingress tunnel bernama ke `api.` tanpa buffering; HSTS di edge; catat bahwa Quick Tunnel tidak dipakai untuk uji SSE | `infra/home-server/cloudflared/` |

**Di luar scope:** LISTEN/NOTIFY (>1 instance, ARCH §9), payload penuh di stream, aliran untuk aplikasi `order` (QR), pembersihan event lama.

[1] Cloudflare, Quick Tunnels tidak mendukung SSE: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/
[2] Cloudflare, Proxy Read Timeout bawaan 125 dtk (galat 524): https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-524/
