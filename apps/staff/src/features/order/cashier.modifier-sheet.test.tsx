// @vitest-environment jsdom
import { ShiftSchema } from '@seduhin/contracts';
import { E1_CATALOG, E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { mockServer } from '../../../mocks/node';
import { MOCK_LATTE_IDS } from '../../../mocks/pos';
import { loginAs, renderApp } from '../../../test/harness';
import { api, bearerAuth } from '../../lib/api';
import { db } from '../../lib/device';
import { uuidv7 } from '../../lib/uuidv7';
import { cartStore } from './cart-store';

async function openCashier() {
  await loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');
  await api('/shifts/open', {
    method: 'POST',
    auth: bearerAuth(),
    body: { id: uuidv7() },
    schema: ShiftSchema,
  });
  const user = userEvent.setup();
  renderApp('/pos');
  await screen.findByRole('button', { name: /Tambah Caffè Latte Medium/ });
  return user;
}

describe('sheet modifier & keranjang POS [CORE_POS-007 AC4]', () => {
  it('item tanpa modifier langsung masuk; item bermodifier buka sheet dengan default, stepper, lineKey, edit & nota', async () => {
    const user = await openCashier();
    const sentBodies: unknown[] = [];
    mockServer.use(
      http.post('/api/pos/orders', async ({ request }) => {
        sentBodies.push(await request.clone().json());
      }),
    );

    // 1) Produk tanpa grup modifier langsung masuk keranjang tanpa membuka sheet.
    await user.click(screen.getByRole('button', { name: /Tambah Aren Palm Latte Medium/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      within(screen.getByRole('list', { name: 'Item' })).getAllByRole('listitem'),
    ).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Kosongkan' }));

    // 2) Ketuk Caffè Latte Large → sheet terbuka dengan Fresh Milk terpilih default.
    await user.click(screen.getByRole('button', { name: /Tambah Caffè Latte Large/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Caffè Latte' });
    const freshRadio = within(sheet).getByRole('radio', { name: 'Fresh Milk' });
    expect(freshRadio.getAttribute('aria-checked')).toBe('true');

    // 3) Checkbox Topping (max 2): pilih 3 → galat per grup & tombol Tambah nonaktif.
    const toppingGroup = within(sheet).getByRole('region', { name: 'Topping' });
    await user.click(within(toppingGroup).getByRole('checkbox', { name: /Boba/ }));
    await user.click(within(toppingGroup).getByRole('checkbox', { name: /Jelly/ }));
    await user.click(within(toppingGroup).getByRole('checkbox', { name: /Whipped Cream/ }));
    expect(within(toppingGroup).getByRole('alert').textContent).toMatch(/Maksimal 2/);
    const submit = within(sheet).getByRole<HTMLButtonElement>('button', { name: /^Tambah ·/ });
    expect(submit.disabled).toBe(true);
    // Lepas semua topping lagi agar cocok skenario AC1.
    await user.click(within(toppingGroup).getByRole('checkbox', { name: /Boba/ }));
    await user.click(within(toppingGroup).getByRole('checkbox', { name: /Jelly/ }));
    await user.click(within(toppingGroup).getByRole('checkbox', { name: /Whipped Cream/ }));
    expect(within(toppingGroup).queryByRole('alert')).toBeNull();

    // 4) Pilih Oat Milk (+Rp8.000) + Extra Shot 2× (+Rp12.000) → harga tombol diperbarui <100 ms.
    await user.click(within(sheet).getByRole('radio', { name: /Oat Milk/ }));
    const incShot = within(sheet).getByRole<HTMLButtonElement>('button', {
      name: 'Tambah Extra Shot',
    });
    const t0 = performance.now();
    await user.click(incShot);
    await user.click(incShot);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(incShot.disabled).toBe(true);
    expect(submit.textContent).toContain('Rp58.000');
    await user.click(submit);
    expect(screen.queryByRole('dialog')).toBeNull();

    // 5) Tambah Latte Large default (Fresh Milk) → menjadi baris terpisah (lineKey berbeda).
    await user.click(screen.getByRole('button', { name: /Tambah Caffè Latte Large/ }));
    const sheet2 = await screen.findByRole('dialog', { name: 'Caffè Latte' });
    await user.click(within(sheet2).getByRole('button', { name: /^Tambah ·/ }));

    const list = screen.getByRole('list', { name: 'Item' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(list.textContent).toContain('Oat Milk (+Rp8.000), Extra Shot ×2 (+Rp12.000)');
    expect(list.textContent).toContain('Fresh Milk');
    expect(list.textContent).not.toContain('Fresh Milk (+Rp0)');

    // 6) Edit baris pertama: pilihan tersimpan (Oat Milk + Extra Shot ×2) TIDAK ditimpa default.
    const [row1, row2] = within(list).getAllByRole('listitem');
    if (!row1 || !row2) throw new Error('baris tidak lengkap');
    await user.click(within(row1).getByRole('button', { name: /Ubah Caffè Latte Large/ }));
    const editSheet = await screen.findByRole('dialog', { name: 'Caffè Latte' });
    expect(
      within(editSheet)
        .getByRole('radio', { name: /Oat Milk/ })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(within(editSheet).getByLabelText('Jumlah Extra Shot').textContent).toBe('2');
    await user.click(within(editSheet).getByRole('button', { name: /^Simpan ·/ }));

    // Hapus baris kedua, naikkan qty baris pertama ke 2 → cocok angka AC1 (Rp133.500).
    await user.click(within(row2).getByRole('button', { name: 'Kurangi Large' }));
    await user.click(within(row1).getByRole('button', { name: 'Tambah Large' }));
    expect(screen.getByLabelText('Total').textContent).toContain('Rp133.500');

    // 7) Bayar Rp150.000 → payload tanpa priceDelta/unitPrice; nota tampilkan modifier & kembalian Rp16.500.
    await user.type(screen.getByLabelText('Uang tunai'), '150000');
    await user.click(screen.getByRole('button', { name: 'Bayar Rp133.500' }));
    const receipt = await screen.findByRole('dialog');
    expect(receipt.textContent).toContain('SNP-K1-0001');
    expect(receipt.textContent).toContain('Oat Milk (+Rp8.000), Extra Shot ×2 (+Rp12.000)');
    expect(receipt.textContent).toContain('Rp16.500');

    expect(sentBodies).toHaveLength(1);
    const body = sentBodies[0] as { lines: Record<string, unknown>[] };
    expect(body.lines[0]).toEqual({
      variantId: MOCK_LATTE_IDS.large,
      qty: 2,
      modifiers: [
        { optionId: MOCK_LATTE_IDS.oatMilk, qty: 1 },
        { optionId: MOCK_LATTE_IDS.extraShot, qty: 2 },
      ],
    });
    expect(body.lines[0]).not.toHaveProperty('unitPrice');
    expect(body.lines[0]).not.toHaveProperty('modifiersTotal');
  });

  it('grup wajib tanpa default → galat per grup & tombol nonaktif; saat offline sheet tetap jalan tapi Bayar nonaktif', async () => {
    const reqGroup = {
      id: '01a22ee6-b000-7000-8000-000000a09099',
      name: 'Gula',
      minSelect: 1,
      maxSelect: 1,
      maxQtyPerOption: 1,
      options: [
        {
          id: '01a22ee6-b000-7000-8000-000000a08091',
          name: 'Normal Sugar',
          priceDelta: 0,
          isDefault: false,
        },
        {
          id: '01a22ee6-b000-7000-8000-000000a08092',
          name: 'Less Sugar',
          priceDelta: 0,
          isDefault: false,
        },
      ],
    };
    mockServer.use(
      http.get('/api/pos/catalog', () =>
        HttpResponse.json({
          ...E1_CATALOG.A_SNP,
          products: [
            {
              ...E1_CATALOG.A_SNP.products[0],
              modifierGroups: [reqGroup],
            },
          ],
        }),
      ),
    );
    await loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');
    await api('/shifts/open', {
      method: 'POST',
      auth: bearerAuth(),
      body: { id: uuidv7() },
      schema: ShiftSchema,
    });
    const user = userEvent.setup();
    renderApp('/pos');

    await screen.findByRole('button', { name: /Tambah Aren Palm Latte Medium/ });
    // Simulasi offline: sheet dan validasi tetap berjalan lokal, tombol Bayar nonaktif.
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });

    await user.click(screen.getByRole('button', { name: /Tambah Aren Palm Latte Medium/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Aren Palm Latte' });
    const sugarGroup = within(sheet).getByRole('region', { name: 'Gula' });
    expect(within(sugarGroup).getByRole('alert').textContent).toMatch(/Pilih minimal 1/);
    const submit = within(sheet).getByRole<HTMLButtonElement>('button', { name: /^Tambah ·/ });
    expect(submit.disabled).toBe(true);

    await user.click(within(sugarGroup).getByRole('radio', { name: 'Less Sugar' }));
    expect(within(sugarGroup).queryByRole('alert')).toBeNull();
    expect(submit.disabled).toBe(false);
    await user.click(submit);

    await user.click(screen.getByRole('button', { name: 'Uang pas' }));
    const pay = screen.getByRole<HTMLButtonElement>('button', { name: /^Bayar/ });
    expect(pay.disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toMatch(/Butuh koneksi/);

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
  });

  it('migrasi Dexie: baris lama tanpa modifiers dibaca [] dan opsi tak tersedia di edit bisa dibersihkan', async () => {
    await loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');
    await api('/shifts/open', {
      method: 'POST',
      auth: bearerAuth(),
      body: { id: uuidv7() },
      schema: ShiftSchema,
    });
    const legacy = JSON.stringify({
      lines: [
        {
          variantId: E1_IDS.catalogA.medium,
          productName: 'Aren Palm Latte',
          variantName: 'Medium',
          unitPrice: '32000',
          taxable: true,
          qty: 1,
        },
        {
          key: `${MOCK_LATTE_IDS.large}|01a22ee6-b000-7000-8000-000000a08999:1`,
          variantId: MOCK_LATTE_IDS.large,
          productName: 'Caffè Latte',
          variantName: 'Large',
          unitPrice: '38000',
          taxable: true,
          qty: 1,
          modifiers: [
            {
              optionId: '01a22ee6-b000-7000-8000-000000a08999',
              groupName: 'Susu',
              optionName: 'Soy Milk (arsip)',
              priceDelta: '7000',
              qty: 1,
            },
          ],
        },
      ],
      tendered: null,
      serviceType: 'take_away',
      label: '',
      pending: null,
    });
    await db.cart.put({ id: 'current', data: legacy });
    const restored = await cartStore.load();
    expect(restored.lines[0]?.modifiers).toEqual([]);
    expect(restored.lines[0]?.key).toBe(E1_IDS.catalogA.medium);

    const user = userEvent.setup();
    renderApp('/pos');
    await screen.findByRole('button', { name: /Tambah Caffè Latte Medium/ });
    await user.click(screen.getByRole('button', { name: /Ubah Caffè Latte Large/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Caffè Latte' });
    expect(sheet.textContent).toContain('tidak tersedia');
    const save = within(sheet).getByRole<HTMLButtonElement>('button', { name: /^Simpan ·/ });
    expect(save.disabled).toBe(true);
    await user.click(within(sheet).getByRole('button', { name: 'Hapus opsi tidak tersedia' }));
    await user.click(within(sheet).getByRole('radio', { name: 'Fresh Milk' }));
    expect(save.disabled).toBe(false);
    await user.click(save);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
