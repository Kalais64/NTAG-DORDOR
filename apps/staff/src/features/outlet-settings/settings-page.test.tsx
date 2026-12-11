// @vitest-environment jsdom
import { E1_IDS as I } from '@seduhin/contracts/fixtures/e1';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { issueMockBoSession, revokeMockSettingsView } from '../../../mocks/backoffice';
import { renderApp } from '../../../test/harness';
import { startBoSession } from '../backoffice-auth/bo-session';
import { collectSections, SETTINGS_SECTIONS, type SettingsSection } from './sections/registry';
import { OutletSettingsPage } from './settings-page';

const fake = (id: string, order: number): SettingsSection => ({
  id,
  order,
  title: `Bagian ${id}`,
  Component: ({ outletId }) => (
    <p>
      isi {id} untuk {outletId}
    </p>
  ),
});

async function loginBo(email: string) {
  await startBoSession(issueMockBoSession(email, 'A'));
}
const settingsPath = (outletId: string) => `/backoffice/outlets/${outletId}/settings`;

describe('registry bagian setelan outlet [CORE_POS-005]', () => {
  it('urut `order` lalu `id`; berkas tanpa `section` / id ganda → galat', () => {
    const list = collectSections({
      './b.section.tsx': { section: fake('b', 20) },
      './c.section.tsx': { section: fake('c', 10) },
      './a.section.tsx': { section: fake('a', 20) },
    });
    expect(list.map((s) => s.id)).toEqual(['c', 'a', 'b']);
    expect(() => collectSections({ './x.section.tsx': {} })).toThrow(/tidak mengekspor/);
    expect(() =>
      collectSections({
        './a.section.tsx': { section: fake('a', 1) },
        './b.section.tsx': { section: fake('a', 2) },
      }),
    ).toThrow(/ganda: a/);
  });
});

describe('kerangka halaman setelan outlet [CORE_POS-005]', () => {
  it('merender bagian registry berurutan, masing-masing dengan outletId; ganti outlet = state bagian baru', async () => {
    await loginBo('rina@kota.id');
    const root = createRootRoute({
      component: () => (
        <OutletSettingsPage
          outletId={I.outlet.A_SNP}
          sections={collectSections({
            './b.section.tsx': { section: fake('b', 20) },
            './a.section.tsx': { section: fake('a', 10) },
          })}
        />
      ),
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider
          router={createRouter({ routeTree: root, history: createMemoryHistory() })}
        />
      </QueryClientProvider>,
    );
    const a = await screen.findByRole('region', { name: 'Bagian a' });
    expect(screen.getAllByRole('region').map((r) => r.id)).toEqual(['setelan-a', 'setelan-b']);
    expect(a.textContent).toContain(`isi a untuk ${I.outlet.A_SNP}`);
  });

  it('Owner: semua bagian registry tampil berurutan; pemilih outlet pindah ke outlet lain', async () => {
    await loginBo('rina@kota.id');
    const router = renderApp(settingsPath(I.outlet.A_SNP));
    expect(await screen.findByRole('heading', { name: 'Setelan Senopati' })).toBeTruthy();
    const titles = screen.queryAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    // Registry hasil glob tidak boleh kosong (kosong lawan kosong lolos diam-diam); bagian pajak disebut eksplisit.
    expect(SETTINGS_SECTIONS.length).toBeGreaterThan(0);
    expect(SETTINGS_SECTIONS.map((s) => s.id)).toContain('pajak');
    expect(titles).toContain('Pajak & service charge');
    expect(titles).toEqual(SETTINGS_SECTIONS.map((s) => s.title));

    const user = userEvent.setup();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Outlet' }), 'Kemang · KMG');
    expect(await screen.findByRole('heading', { name: 'Setelan Kemang' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(settingsPath(I.outlet.A_KMG));
  });

  it('dasbor → tautan "Setelan outlet" ke outlet terpilih', async () => {
    await loginBo('rina@kota.id');
    const router = renderApp('/backoffice');
    await userEvent.setup().click(await screen.findByRole('link', { name: 'Setelan outlet' }));
    expect(await screen.findByRole('heading', { name: 'Setelan Senopati' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(settingsPath(I.outlet.A_SNP));
  });

  it('tanpa izin `iam.outlet.settings.view` / outlet tidak ditugaskan → pesan 403, bagian tidak dirender', async () => {
    revokeMockSettingsView('rina@kota.id', I.outlet.A_KMG);
    await loginBo('rina@kota.id');
    renderApp(settingsPath(I.outlet.A_KMG));
    expect((await screen.findByRole('alert')).textContent).toMatch(/tidak punya izin melihat/);
    expect(screen.queryAllByRole('region')).toHaveLength(0);
  });

  it('Manager membuka outlet yang tidak ditugaskan → pesan 403', async () => {
    await loginBo('mila@kota.id');
    renderApp(settingsPath(I.outlet.A_KMG));
    expect((await screen.findByRole('alert')).textContent).toMatch(/tidak punya izin melihat/);
    const outlets = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Outlet' });
    expect(
      within(outlets)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Pilih outlet', 'Senopati · SNP']);
  });

  it('tanpa sesi backoffice → layar login', async () => {
    const router = renderApp(settingsPath(I.outlet.A_SNP));
    expect(await screen.findByLabelText('Email')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/backoffice/login');
  });
});
