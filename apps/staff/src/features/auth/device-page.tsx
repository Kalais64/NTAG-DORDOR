import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';

import { Button } from '../../components/button';
import { Shell } from '../../components/shell';
import { saveDeviceToken } from '../../lib/device';
import { session } from '../../lib/session';

/** Token contoh hanya dimuat di mode mock; kondisi ditulis langsung agar build produksi membuangnya. */
const loadMockTokens = async (): Promise<Record<string, string>> =>
  import.meta.env.DEV && import.meta.env.VITE_API_MOCK !== '0'
    ? (await import('@seduhin/contracts/fixtures/e1')).E1_DEVICE_TOKENS
    : {};

/** Halaman dev E1: tempel token perangkat cetakan seed (UI pairing di luar scope E1). */
export function DevicePage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const mockTokens = useQuery({ queryKey: ['mock-device-tokens'], queryFn: loadMockTokens });

  const save = async (value: string) => {
    try {
      await saveDeviceToken(value);
    } catch {
      setError('Token perangkat tidak dikenali. Salin ulang dari keluaran seed.');
      return;
    }
    session.clear();
    queryClient.clear();
    await navigate({ to: '/pos/login' });
  };

  return (
    <Shell title="Pasang perangkat">
      <section className="glass-panel mx-auto mt-4 flex w-full max-w-xl flex-col gap-3 rounded-[28px] p-5">
        <label htmlFor="device-token" className="text-sm font-bold">
          Token perangkat
        </label>
        <textarea
          id="device-token"
          value={token}
          onChange={(e) => {
            setToken(e.target.value);
            setError(null);
          }}
          rows={4}
          className="rounded-2xl border border-field-line bg-field p-3 font-mono text-xs break-all"
          placeholder="eyJhbGciOi…"
        />
        {error && (
          <p role="alert" className="text-sm font-semibold text-danger">
            {error}
          </p>
        )}
        <Button
          variant="primary"
          size="lg"
          disabled={token.trim() === ''}
          onClick={() => {
            void save(token);
          }}
        >
          Simpan token
        </Button>
        {Object.keys(mockTokens.data ?? {}).length > 0 && (
          <div className="flex flex-wrap gap-2 border-t border-panel-line pt-3">
            <span className="w-full text-xs text-ink-dim">Perangkat contoh (mock E1):</span>
            {Object.entries(mockTokens.data ?? {}).map(([name, value]) => (
              <Button
                key={name}
                onClick={() => {
                  void save(value);
                }}
              >
                {name.replaceAll('_', ' · ')}
              </Button>
            ))}
          </div>
        )}
      </section>
    </Shell>
  );
}
