const assert = require('node:assert/strict');
const { test } = require('node:test');
const data = require('../menu-data.cjs');

test('all modifier groups have valid bounds, stable IDs and valid defaults', () => {
  const menu = data.MENU_ITEMS;
  for (const item of menu) {
    const groups = data.getModifierGroups(item);
    const optionIds = groups.flatMap((group) => group.options.map((option) => option.id));
    assert.equal(new Set(optionIds).size, optionIds.length);
    for (const { min, max, options } of groups) {
      assert.ok(
        Number.isInteger(min) && Number.isInteger(max) && min >= 0 && max >= 1 && min <= max,
      );
      assert.ok(options.length >= min);
      assert.ok(options.filter((option) => option.isDefault).length <= max);
      assert.ok(options.every((option) => Number.isSafeInteger(option.price) && option.price >= 0));
    }
  }
  assert.deepEqual(data.getDefaultModifierIds(data.getItemById('latte')), ['dairy']);
});

test('required, optional, duplicate and product eligibility constraints', () => {
  const matcha = data.getItemById('matcha-latte');
  const check = (ids) => data.resolveModifiers(matcha, ids).error;
  assert.match(check([]), /minimal 1/);
  assert.equal(check(['dairy']), null);
  assert.equal(check(['dairy', 'brown-boba', 'whip-cream']), null);
  assert.match(check(['dairy', 'brown-boba', 'whip-cream', 'cheese-foam']), /maksimal 2/);
  assert.match(check(['dairy', 'oat']), /maksimal 1/);
  assert.match(check(['dairy', 'dairy']), /duplikat/);
  assert.match(check(['dairy', 'invalid']), /tidak tersedia/);
  assert.match(
    data.resolveModifiers(data.getItemById('espresso'), ['oat']).error,
    /tidak tersedia/,
  );
});

test('catalog uses variant plus modifier price per unit and retains standard items', () => {
  const latte = data.getItemById('latte');
  const result = data.priceOrderLine(latte, 'large', ['oat'], 2);
  assert.equal(result.unitPrice, 42000);
  assert.equal(result.lineTotal, 84000);
  assert.deepEqual(
    result.addons.map((option) => option.id),
    ['oat'],
  );
  assert.equal(data.priceOrderLine(data.getItemById('espresso'), 'medium', [], 1).unitPrice, 20000);
  assert.throws(() => data.priceOrderLine(latte, '__proto__', ['dairy'], 1), /tidak valid/);
});
