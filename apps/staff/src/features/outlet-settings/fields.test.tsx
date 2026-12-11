// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiFailure } from '../../lib/api';
import { Choice, SaveBar, VERSION_CONFLICT_TEXT } from './fields';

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
