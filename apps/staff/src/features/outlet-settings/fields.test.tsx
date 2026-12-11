// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiFailure } from '../../lib/api';
import { Choice, NumberField, SaveBar, VERSION_CONFLICT_TEXT } from './fields';

afterEach(cleanup);

const conflict = new ApiFailure(409, {
  code: 'VERSION_CONFLICT',
  message: 'x',
  details: { current: { version: 3 } },
});

describe('isian bersama setelan outlet [CORE_POS-005]', () => {
  it('Choice: radiogroup, pilihan aktif aria-checked, ketuk → onChange', async () => {
    const onChange = vi.fn();
    render(
      <Choice
        label="Mode"
        value="none"
        options={[
          ['none', 'Tanpa'],
          ['down', 'Ke bawah'],
        ]}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole('radio', { name: 'Tanpa' }).getAttribute('aria-checked')).toBe('true');
    await userEvent.setup().click(screen.getByRole('radio', { name: 'Ke bawah' }));
    expect(onChange).toHaveBeenCalledWith('down');
  });

  it('Choice: roving tabindex — Tab ke pilihan aktif saja; panah/Home/End pindah fokus + memilih, berputar', async () => {
    const onChange = vi.fn<(v: string) => void>();
    function Harness() {
      const [v, setV] = useState('down');
      return (
        <>
          <button type="button">sebelum</button>
          <Choice
            label="Pembulatan"
            value={v}
            options={[
              ['none', 'Tanpa'],
              ['down', 'Ke bawah'],
              ['up', 'Ke atas'],
            ]}
            onChange={(x) => {
              onChange(x);
              setV(x);
            }}
          />
          <button type="button">sesudah</button>
        </>
      );
    }
    render(<Harness />);
    const radio = (name: string) => screen.getByRole('radio', { name });
    expect(['Tanpa', 'Ke bawah', 'Ke atas'].map((n) => radio(n).tabIndex)).toEqual([-1, 0, -1]);

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'sebelum' }));
    await user.tab();
    expect(document.activeElement).toBe(radio('Ke bawah'));
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(radio('Ke atas'));
    expect(radio('Ke atas').getAttribute('aria-checked')).toBe('true');
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(radio('Tanpa'));
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(radio('Ke atas'));
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(radio('Tanpa'));
    await user.keyboard('{End}');
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(radio('Ke bawah'));
    expect(onChange.mock.calls.map((c) => c[0])).toEqual([
      'up',
      'none',
      'up',
      'none',
      'up',
      'down',
    ]);
    expect(['Tanpa', 'Ke bawah', 'Ke atas'].map((n) => radio(n).tabIndex)).toEqual([-1, 0, -1]);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'sesudah' }));
  });

  it('Choice: nilai di luar pilihan → pilihan pertama tetap bisa di-Tab', () => {
    render(
      <Choice
        label="Mode"
        value="x"
        options={[
          ['a', 'A'],
          ['b', 'B'],
        ]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getAllByRole('radio').map((r) => r.tabIndex)).toEqual([0, -1]);
  });

  it('NumberField: galat → aria-invalid + aria-describedby ke pesan galat; bantuan → describedby tanpa invalid', () => {
    const props = { label: 'Tarif PB1', value: '10', suffix: '%', onChange: vi.fn() };
    const { rerender } = render(<NumberField {...props} error={null} />);
    const input = screen.getByLabelText('Tarif PB1');
    expect(input.getAttribute('aria-invalid')).toBe('false');
    expect(input.hasAttribute('aria-describedby')).toBe(false);

    rerender(<NumberField {...props} error={null} help="0–100, maks. 2 desimal" />);
    const helpId = input.getAttribute('aria-describedby') ?? '';
    expect(helpId).not.toBe('');
    expect(document.getElementById(helpId)?.textContent).toBe('0–100, maks. 2 desimal');
    expect(input.getAttribute('aria-invalid')).toBe('false');

    rerender(<NumberField {...props} error="Isi 0–100." help="0–100, maks. 2 desimal" />);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const errId = input.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(errId)?.textContent).toBe('Isi 0–100.');
    expect(screen.getByRole('textbox', { name: 'Tarif PB1' })).toHaveProperty('value', '10');
  });

  it('SaveBar: 409 VERSION_CONFLICT → teks seragam + Muat ulang; galat lain → teks umum tanpa Muat ulang', async () => {
    const onReload = vi.fn();
    const props = { disabled: false, pending: false, saved: null, onSave: vi.fn(), onReload };
    const { rerender } = render(<SaveBar {...props} error={conflict} />);
    expect(screen.getByRole('alert').textContent).toBe(VERSION_CONFLICT_TEXT);
    expect(VERSION_CONFLICT_TEXT).toBe('Setelan diubah orang lain, muat ulang.');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Muat ulang' }));
    expect(onReload).toHaveBeenCalledOnce();

    rerender(
      <SaveBar {...props} error={new ApiFailure(403, { code: 'FORBIDDEN', message: 'x' })} />,
    );
    expect(screen.getByRole('alert').textContent).toMatch(/tidak punya izin/);
    expect(screen.queryByRole('button', { name: 'Muat ulang' })).toBeNull();

    rerender(<SaveBar {...props} pending error={null} saved="Tersimpan." />);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Menyimpan…' }).disabled).toBe(
      true,
    );
    expect(screen.getByRole('status').textContent).toBe('Tersimpan.');
  });
});
