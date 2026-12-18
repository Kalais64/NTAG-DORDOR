// @vitest-environment jsdom
import { PosProductSchema } from '@seduhin/contracts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ModifierSheet } from './modifier-sheet';

const id = (n: number) => `01a22ee6-b000-7000-8000-${String(n).padStart(12, '0')}`;
const product = PosProductSchema.parse({
  id: id(1),
  categoryId: id(2),
  name: 'Caffè Latte',
  taxable: true,
  variants: [{ id: id(3), name: 'Medium', price: 32000, isDefault: true }],
  modifierGroups: [
    {
      id: id(4),
      name: 'Susu',
      minSelect: 1,
      maxSelect: 1,
      maxQtyPerOption: 1,
      options: [
        { id: id(5), name: 'Fresh Milk', priceDelta: 0, isDefault: true },
        { id: id(6), name: 'Oat Milk', priceDelta: 8000, isDefault: false },
      ],
    },
  ],
});

afterEach(cleanup);

describe('ModifierSheet [CORE_POS-007]', () => {
  it('render ulang dengan onClose baru (mis. refetch katalog) tidak melepas fokus/inert; Escape memanggil onClose terbaru', () => {
    const app = document.createElement('div');
    app.id = 'app';
    const opener = document.createElement('button');
    app.append(opener);
    document.body.append(app);
    opener.focus();

    const sheet = (onClose: () => void) => (
      <ModifierSheet
        product={product}
        initialVariantId={id(3)}
        mode="add"
        onConfirm={vi.fn()}
        onClose={onClose}
      />
    );
    const first = vi.fn();
    const { rerender, unmount } = render(sheet(first));
    expect(app.hasAttribute('inert')).toBe(true);
    const oat = screen.getByRole('radio', { name: /Oat Milk/ });
    oat.focus();

    const latest = vi.fn();
    rerender(sheet(latest));
    expect(document.activeElement).toBe(oat);
    expect(app.hasAttribute('inert')).toBe(true);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);

    unmount();
    expect(app.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(opener);
    app.remove();
  });
});
