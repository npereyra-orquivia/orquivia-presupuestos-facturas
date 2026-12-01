import { documentAmounts, escapeHTML as esc, money } from './domain.js';
import { expenseTotals } from './expenses.js';
import { projectRecordChoices } from './sales-organization.js';

const types = [['quotes', 'Presupuestos'], ['invoices', 'Facturas independientes'], ['expenses', 'Gastos']];
const fold = value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es');

export function projectRecordLinkForm(state, projectId, { dateLabel }) {
  const choices = projectRecordChoices(state, projectId);
  return `<form id="sales-project-link-form">
    <p class="confirm-copy">Las facturas convertidas y sus cobros se incorporan al vincular su presupuesto.</p>
    <label class="field"><span>Buscar registros</span><input type="search" data-project-link-search placeholder="Número, proveedor o concepto"></label>
    <div class="sales-project-link-scroll">${types.map(([key, title], index) => {
      const candidates = [...choices[key]].sort((a, b) => Number(b.linked) - Number(a.linked) || b.record.date.localeCompare(a.record.date));
      const selected = candidates.filter(row => row.linked).length;
      return `<details data-project-link-group${index === 0 || selected ? ' open' : ''}>
        <summary>${title} <small data-project-selection-count>${selected} vinculados</small></summary>
        ${candidates.length ? candidates.map(({ record, linked }) => {
          const label = key === 'expenses' ? [record.supplier, record.description].filter(Boolean).join(' · ')
            : [record.number, record.title].filter(Boolean).join(' · ');
          const amount = key === 'expenses' ? expenseTotals(record).total : documentAmounts(record).total;
          return `<label class="sales-project-link-row" data-project-link-row>
            <input type="checkbox" name="${key}" value="${esc(record.id)}"${linked ? ' checked' : ''}>
            <span><strong>${esc(label || 'Sin referencia')}</strong><small>${esc(dateLabel(record.date))}</small></span>
            <strong>${esc(money(amount))}</strong></label>`;
        }).join('') : '<p class="settings-copy">Sin registros disponibles.</p>'}
      </details>`;
    }).join('')}<p class="settings-copy" data-project-no-matches hidden>Sin resultados.</p></div>
    <div class="modal-actions"><button type="button" class="button secondary" data-close>Cancelar</button>
      <button type="submit" class="button primary">Guardar vínculos</button></div></form>`;
}

export function bindProjectRecordLinks(form, save) {
  const groups = [...form.querySelectorAll('[data-project-link-group]')];
  const originalOpen = groups.map(group => group.open);
  const search = form.querySelector('[data-project-link-search]');
  search.addEventListener('input', () => {
    const term = fold(search.value.trim());
    let matches = 0;
    groups.forEach((group, index) => {
      let groupMatches = 0;
      for (const row of group.querySelectorAll('[data-project-link-row]')) {
        row.hidden = !fold(row.textContent).includes(term);
        if (!row.hidden) groupMatches++;
      }
      group.hidden = Boolean(term && !groupMatches);
      group.open = term ? groupMatches > 0 : originalOpen[index];
      matches += groupMatches;
    });
    form.querySelector('[data-project-no-matches]').hidden = !term || Boolean(matches);
  });
  form.addEventListener('change', event => {
    const group = event.target.closest('[data-project-link-group]');
    if (!group) return;
    const count = group.querySelectorAll('input:checked').length;
    group.querySelector('[data-project-selection-count]').textContent = count + (count === 1 ? ' vinculado' : ' vinculados');
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('[type="submit"]');
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      const data = new FormData(form);
      await save(Object.fromEntries(types.map(([key]) => [key, data.getAll(key)])));
    } finally { submit.disabled = false; }
  });
}
