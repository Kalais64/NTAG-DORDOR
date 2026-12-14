import {
  paymentMethodAcceptsReference,
  PaymentMethodLabelSchema,
  PaymentMethodsResponseSchema,
  UpdatePaymentMethodRequestSchema,
  UpdatePaymentMethodResponseSchema,
  type OutletPaymentMethod,
  type PaymentMethodKind,
  type UpdatePaymentMethodRequest,
} from '@seduhin/contracts';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';

import { Button } from '../../../components/button';
import { ApiFailure } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { commonErrorText } from '../../../lib/error-text';
import { boApi, boGet } from '../../backoffice-auth/bo-session';
import { SaveBar, Switch } from '../fields';
import type { SettingsSection } from './registry';

/** `GET /outlets/{outletId}/payment-methods` (CORE_POS-006); di bawah `['bo']` agar ikut dibuang saat Keluar. */
export const paymentMethodsQuery = (outletId: string) =>
  queryOptions({
    queryKey: ['bo', 'outlet', outletId, 'payment-methods'] as const,
    queryFn: () => boGet(`/outlets/${outletId}/payment-methods`, PaymentMethodsResponseSchema),
  });

const KIND_LABEL: Record<PaymentMethodKind, string> = {
  cash: 'Tunai',
  qris_static: 'QRIS statis',
  edc: 'Kartu / EDC',
  qris_dynamic: 'QRIS dinamis',
  aggregator: 'Ojol (manual)',
  transfer: 'Transfer bank',
};

const ERRORS: Partial<Record<string, string>> = {
  CASH_ALWAYS_ACTIVE: 'Tunai selalu aktif untuk mode offline dan tidak bisa dinonaktifkan.',
  NOT_APPLICABLE: 'Pilihan wajib no. referensi tidak berlaku untuk metode tunai.',
};
const errorText = (e: unknown) =>
  (e instanceof ApiFailure && e.code ? ERRORS[e.code] : undefined) ?? commonErrorText(e);

/** Validasi label langsung memakai skema kontrak agar perbaikan karakter kontrol otomatis ikut. */
function labelError(raw: string): string | null {
  if (PaymentMethodLabelSchema.safeParse(raw).success) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return 'Label wajib diisi.';
  return trimmed.length > 30
    ? 'Maksimal 30 karakter.'
    : 'Label harus satu baris tanpa karakter kontrol.';
}

type Draft = Pick<OutletPaymentMethod, 'isActive' | 'requiresReference' | 'label'>;
interface PendingPatch {
  id: string;
  body: UpdatePaymentMethodRequest;
}

const draftOf = (m: OutletPaymentMethod): Draft => ({
  isActive: m.isActive,
  requiresReference: m.requiresReference,
  label: m.label,
});

function diffOf(m: OutletPaymentMethod, v: Draft): PendingPatch | null {
  const body: UpdatePaymentMethodRequest = {};
  if (m.kind !== 'cash' && v.isActive !== m.isActive) body.isActive = v.isActive;
  if (paymentMethodAcceptsReference(m.kind) && v.requiresReference !== m.requiresReference)
    body.requiresReference = v.requiresReference;
  const trimmed = PaymentMethodLabelSchema.parse(v.label);
  if (trimmed !== m.label) body.label = trimmed;
  return Object.keys(body).length > 0 ? { id: m.id, body } : null;
}

function MethodCard({
  method,
  value,
  error,
  onChange,
}: {
  method: OutletPaymentMethod;
  value: Draft;
  error: string | null;
  onChange: (patch: Partial<Draft>) => void;
}) {
  const id = useId();
  const isCash = method.kind === 'cash';
  return (
    <div
      role="group"
      aria-labelledby={`${id}-judul`}
      className={cn(
        'flex min-w-0 flex-col gap-3 rounded-[22px] border border-field-line p-4 transition-colors',
        value.isActive ? 'bg-card/85' : 'bg-field/70',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id={`${id}-judul`} className="truncate text-base font-bold text-ink">
            {method.label}
          </h3>
          <p className="text-xs font-semibold text-ink-dim">{KIND_LABEL[method.kind]}</p>
        </div>
        <Switch
          label="Aktif"
          checked={isCash ? true : value.isActive}
          disabled={isCash}
          onChange={(isActive) => {
            if (!isCash) onChange({ isActive });
          }}
        />
      </div>
      {isCash && (
        <p className="rounded-xl bg-field px-3 py-2 text-xs font-semibold text-ink-dim">
          Selalu aktif untuk mode offline
        </p>
      )}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-label`} className="text-xs font-bold text-ink-dim">
          Label
        </label>
        <input
          id={`${id}-label`}
          type="text"
          autoComplete="off"
          value={value.label}
          aria-invalid={error !== null}
          aria-describedby={error ? `${id}-err` : undefined}
          onChange={(e) => {
            onChange({ label: e.target.value });
          }}
          className="min-h-11 w-full rounded-2xl border border-field-line bg-field px-3 text-base font-semibold text-ink aria-invalid:border-danger disabled:opacity-60"
        />
        {error && (
          <p id={`${id}-err`} className="text-xs font-semibold text-danger">
            {error}
          </p>
        )}
      </div>
      {paymentMethodAcceptsReference(method.kind) && (
        <Switch
          label="Wajib no. referensi"
          checked={value.requiresReference}
          onChange={(requiresReference) => {
            onChange({ requiresReference });
          }}
          className="w-full justify-between"
        />
      )}
    </div>
  );
}

/** Bagian "Metode bayar" (CORE_POS-006): sakelar aktif, wajib no. referensi, label, simpan per bagian. */
function PaymentMethodsForm({ outletId }: { outletId: string }) {
  const queryClient = useQueryClient();
  const query = useQuery(paymentMethodsQuery(outletId));
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [saved, setSaved] = useState<string | null>(null);

  const applySaved = (updated: readonly OutletPaymentMethod[]) => {
    const byId = new Map(updated.map((m) => [m.id, m]));
    queryClient.setQueryData(paymentMethodsQuery(outletId).queryKey, (old) =>
      old ? { ...old, methods: old.methods.map((m) => byId.get(m.id) ?? m) } : old,
    );
    setDrafts((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !byId.has(k))));
  };

  const save = useMutation({
    mutationFn: async (items: readonly PendingPatch[]) => {
      const updated: OutletPaymentMethod[] = [];
      try {
        for (const item of items) {
          updated.push(
            await boApi(
              `/outlets/${outletId}/payment-methods/${item.id}`,
              UpdatePaymentMethodResponseSchema,
              { method: 'PATCH', body: UpdatePaymentMethodRequestSchema.encode(item.body) },
            ),
          );
        }
        return updated;
      } catch (err) {
        if (updated.length > 0) applySaved(updated);
        throw err;
      }
    },
    onSuccess: (updated) => {
      applySaved(updated);
      setSaved('Setelan metode bayar tersimpan.');
    },
  });

  if (query.isPending) return <p role="status">Memuat metode bayar…</p>;
  if (query.isError)
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p role="alert" className="text-sm font-semibold text-danger">
          {commonErrorText(query.error)}
        </p>
        <Button onClick={() => void query.refetch()}>Coba lagi</Button>
      </div>
    );

  const { methods, canEdit } = query.data;
  const rows = methods.map((method) => {
    const value = drafts[method.id] ?? draftOf(method);
    return { method, value, error: labelError(value.label) };
  });
  const hasInvalid = rows.some((r) => r.error !== null);
  const dirty = hasInvalid
    ? []
    : rows.map((r) => diffOf(r.method, r.value)).filter((x): x is PendingPatch => x !== null);

  const edit = (m: OutletPaymentMethod, patch: Partial<Draft>) => {
    setDrafts((prev) => ({ ...prev, [m.id]: { ...(prev[m.id] ?? draftOf(m)), ...patch } }));
    setSaved(null);
    save.reset();
  };

  return (
    <div className="flex flex-col gap-4">
      <fieldset disabled={!canEdit} className="flex min-w-0 flex-col gap-3 border-0 p-0">
        <legend className="sr-only">Setelan metode bayar</legend>
        {!canEdit && (
          <p role="note" className="rounded-2xl bg-field px-3 py-2 text-sm font-semibold">
            Hanya-baca: setelan metode bayar hanya bisa diubah Owner.
          </p>
        )}
        {methods.length === 0 ? (
          <p className="text-sm text-ink-dim">Belum ada metode bayar untuk outlet ini.</p>
        ) : (
          <div className="grid gap-3 min-[760px]:grid-cols-2">
            {rows.map(({ method, value, error }) => (
              <MethodCard
                key={method.id}
                method={method}
                value={value}
                error={error}
                onChange={(patch) => {
                  edit(method, patch);
                }}
              />
            ))}
          </div>
        )}
      </fieldset>
      {canEdit && (
        <SaveBar
          disabled={dirty.length === 0 || hasInvalid}
          pending={save.isPending}
          saved={saved}
          error={save.error}
          saveLabel="Simpan metode bayar"
          errorText={errorText}
          onSave={() => {
            save.mutate(dirty);
          }}
          onReload={() => {
            setDrafts({});
            save.reset();
            void query.refetch();
          }}
        />
      )}
    </div>
  );
}

export const section: SettingsSection = {
  id: 'metode-bayar',
  order: 20,
  title: 'Metode bayar',
  Component: PaymentMethodsForm,
};
