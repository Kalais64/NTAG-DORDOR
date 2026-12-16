import type { ReactNode } from 'react';

/** Panel status halaman backoffice (muat, galat, 403). */
export const Notice = ({ children, alert }: { children: ReactNode; alert?: boolean }) => (
  <p
    role={alert ? 'alert' : 'status'}
    className="glass-panel mx-auto mt-2 w-full max-w-4xl rounded-[28px] p-5 text-sm font-semibold"
  >
    {children}
  </p>
);
