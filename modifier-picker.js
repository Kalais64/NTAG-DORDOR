(() => {
  'use strict';

  const DATA = window.GOOD_GIRL_DATA;

  function render(container, item, ids, onChange) {
    const focusedId = container.contains(document.activeElement)
      ? document.activeElement.dataset.optionId
      : null;
    container.replaceChildren();
    for (const group of DATA.getModifierGroups(item)) {
      const field = document.createElement('fieldset');
      field.className = 'modifier-field';
      const legend = document.createElement('legend');
      legend.textContent = group.label;
      const hint = document.createElement('small');
      hint.textContent =
        group.min === group.max
          ? `Wajib pilih ${group.min}`
          : group.min > 0
            ? `Wajib pilih ${group.min}–${group.max}`
            : `Opsional · maksimal ${group.max}`;
      field.append(legend, hint);

      const selectedIds = group.options
        .filter((option) => ids.includes(option.id))
        .map((option) => option.id);
      for (const option of group.options) {
        const selected = ids.includes(option.id);
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.optionId = option.id;
        button.className = 'modifier-option';
        button.setAttribute('aria-pressed', String(selected));
        button.disabled = group.max > 1 && selectedIds.length >= group.max && !selected;
        button.textContent = option.price
          ? `${option.label} · +${DATA.formatRp(option.price)}`
          : option.label;
        button.addEventListener('click', () => {
          const remove = group.max === 1 ? selectedIds : [option.id];
          const next = ids.filter((id) => !remove.includes(id));
          if (!selected) next.push(option.id);
          onChange(next);
        });
        field.append(button);
      }
      container.append(field);
    }
    if (focusedId) {
      [...container.querySelectorAll('button')]
        .find((button) => button.dataset.optionId === focusedId)
        ?.focus();
    }
  }

  window.SAHABAT_MODIFIER_PICKER = { render };
})();
