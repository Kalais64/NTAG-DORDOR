import type { OutletTimezone, StaffListResponse, StaffPinStatus } from '@seduhin/contracts';

import { cn } from '../../lib/cn';
import { formatOutletTime } from './use-outlet';

type Staff = StaffListResponse['staff'][number];

export const PIN_BLOCKED_TEXT = 'PIN diblokir, minta Manager/Owner membuka.';

/** Kunci sementara yang jamnya sudah lewat = normal lagi (server membuka otomatis, ERD §3 `user`). */
export const effectivePinStatus = (s: Staff, now = Date.now()) =>
  s.pinStatus === 'locked' && (!s.lockedUntil || Date.parse(s.lockedUntil) <= now)
    ? 'normal'
    : s.pinStatus;

/** Teks status PIN untuk kasir (zona outlet), null bila normal. */
export function pinStatusText(s: Staff, tz: OutletTimezone): string | null {
  const status = effectivePinStatus(s);
  if (status === 'blocked') return PIN_BLOCKED_TEXT;
  if (status === 'locked' && s.lockedUntil)
    return `Terkunci sampai ${formatOutletTime(s.lockedUntil, tz)}.`;
  return null;
}

/** Ikon gembok (prototipe: garis 1.85, warna mengikuti teks). Label dibaca dari teks status di sebelahnya. */
export const LockIcon = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true" data-icon="lock">
    <rect
      x="5"
      y="10.5"
      width="14"
      height="10"
      rx="2.5"
      fill="currentColor"
      fillOpacity="0.2"
      stroke="currentColor"
      strokeWidth="1.85"
    />
    <path
      d="M8.5 10.5V7.8a3.5 3.5 0 0 1 7 0v2.7"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
    />
  </svg>
);

/** Ikon + label pendek status PIN (daftar staf POS & backoffice CORE_IAM-007); tidak tampil bila normal. */
export function PinBadge({ status }: { status: StaffPinStatus }) {
  if (status === 'normal') return null;
  return (
    <span
      className={cn(
        'ml-auto flex items-center gap-1 text-xs font-bold',
        status === 'locked' ? 'text-amber' : 'text-danger',
      )}
    >
      <LockIcon className="size-5" />
      {PIN_BADGE_LABEL[status]}
    </span>
  );
}
const PIN_BADGE_LABEL = { locked: 'Terkunci', blocked: 'Diblokir', reset_required: 'Wajib reset' };
