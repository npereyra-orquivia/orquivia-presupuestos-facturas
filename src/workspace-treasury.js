import { escapeHTML as esc, money, todayISO } from './domain.js';
import { forecastLedger } from './forecast-ledger.js';
import { icon } from './icons.js';
import { normalizePlanning } from './planning.js';
import { statementCents as cents, statementEuros as euros, statementValidDate as validDate } from './profit-loss.js';

const groups = [
  ['sales', 'Cobros de ventas'], ['costs', 'Gastos operativos'], ['taxes', 'Impuestos'],
  ['assets', 'Activos'], ['financing', 'Movimientos financieros'], ['transfers', 'Traspasos y retenciones'], ['review', 'Por clasificar'],
];
const categoryGroups = new Map([
  ['liquidacion de impuestos', 'taxes'], ['liquidaciones fiscales', 'taxes'], ['iva y retenciones', 'taxes'],
  ['inmovilizado', 'assets'], ['inversiones', 'assets'], ['activos fijos', 'assets'],
  ['principal de prestamo', 'financing'], ['aportacion de capital', 'financing'], ['aportaciones de capital', 'financing'],
  ['gastos financieros', 'financing'], ['intereses', 'financing'], ['intereses de prestamos', 'financing'],
  ['traspasos', 'transfers'], ['transferencias internas', 'transfers'], ['retenciones bancarias temporales', 'transfers'],
  ['prestamos', 'review'], ['cuotas de prestamo', 'review'], ['financiacion', 'review'],
]);
const treatmentGroups = { asset: 'assets', tax: 'taxes', transfer: 'transfers' };
const normalized = value => String(value || '').trim().normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es');
const dateFormat = new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeZone: 'UTC' });
const displayDate = value => dateFormat.format(new Date(`${value}T00:00:00Z`));
const monthEnd = key => new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)), 0)).toISOString().slice(0, 10);
const amountLabel = value => value === null ? '—' : esc(money(value));
const sum = (rows, amount) => euros(rows.reduce((total, entry) => total + cents(amount(entry)), 0n));

export function treasuryYears(state, today = todayISO()) {
  const { settings, items } = normalizePlanning(state.planning, { today });
  const dates = [today, settings.asOf, settings.horizon, state.company?.openingBalanceDate, ...Object.values(settings.collectionDates)];
  for (const list of [state.documents, state.payments, state.expenses, state.taxRecords, items]) {
    for (const record of list || []) {
      dates.push(record.date, record.dueDate, record.paidDate, record.startDate, record.endDate);
      for (const move of record.cashMovements || []) dates.push(move.date);
    }
  }
  const years = new Set(dates.filter(validDate).map(date => Number(date.slice(0, 4))));
  for (let year = Number(today.slice(0, 4)); year <= Number(settings.horizon.slice(0, 4)); year++) years.add(year);
  return [...years].filter(year => year >= 1900 && year <= 2200).sort((a, b) => b - a);
}

export function workspaceTreasuryReport(state, { today = todayISO(), year = Number(today.slice(0, 4)) } = {}) {
  const planning = normalizePlanning(state.planning, { today });
  // Follow the current company cash position, independently of any saved scenario's reference day or simulated starting balance.
  planning.settings.asOf = today;
  if (planning.settings.horizon < today) planning.settings.horizon = today;
  planning.settings.cashBalanceOverride = null;
  const ledger = forecastLedger(state, planning, { today, year });
  const expenses = new Map((state.expenses || []).map(expense => [expense.id, expense]));
  const items = new Map(planning.items.map(item => [item.id, item]));
  const uncertain = new Set((state.documents || []).filter(doc => doc.kind === 'invoice' && doc.paymentReviewNeeded && ['issued', 'overdue', 'partial', 'paid'].includes(doc.status)).map(doc => doc.id));
  const uncertainFlows = new Set([...uncertain].map(id => `invoice:${id}`));
  for (const entry of state.payments || []) if (uncertain.has(entry.documentId)) uncertainFlows.add(`payment:${entry.id}`);
  const omitted = ledger.projection.flows.filter(flow => uncertainFlows.has(flow.id));
  const rows = new Map(ledger.months.map(month => [month.key, []]));
  for (const row of ledger.rows) {
    for (const [key, cell] of Object.entries(row.months)) {
      for (const entry of cell.entries) {
        if (entry.status === 'expected' && entry.recordType === 'invoice' && uncertain.has(entry.recordId)) continue;
        const expense = expenses.get(entry.recordId);
        const item = items.get(row.itemId);
        const group = entry.recordType === 'tax' ? 'taxes'
          : ['invoice', 'quote'].includes(entry.recordType) || item?.kind === 'income' ? 'sales'
          : expense ? categoryGroups.get(normalized(expense.category)) || 'costs'
          : treatmentGroups[item?.treatment] || (entry.amount >= 0 ? 'sales' : 'costs');
        rows.get(key).push({ ...entry, group });
      }
    }
  }
  const months = ledger.months.map((month, index) => {
    const entries = rows.get(month.key), balance = ledger.series[index];
    const actual = entries.filter(entry => entry.status === 'actual'), expected = entries.filter(entry => entry.status === 'expected');
    const correction = omitted.filter(flow => flow.date.slice(0, 7) <= month.key);
    const future = `${month.key}-01` <= ledger.horizon && monthEnd(month.key) > today;
    return { ...month, actual, expected, actualBalance: balance.closingActual,
      expectedBalance: !future || balance.closingExpected === null ? null
        : euros(cents(balance.closingExpected) - correction.reduce((total, flow) => total + cents(flow.amount), 0n)) };
  });
  const reviews = new Map(ledger.unscheduled.filter(row => !uncertain.has(row.id)).map(row => [row.id, row]));
  for (const row of ledger.projection.receivables) {
    if (uncertain.has(row.id)) reviews.set(row.id, { ...row, reason: 'Cobro por confirmar.' });
    else if (!row.included && row.date && row.date <= today) reviews.set(row.id, { ...row, reason: 'La fecha prevista ha vencido.' });
  }
  const actual = months.flatMap(month => month.actual);
  const openingAmount = state.company?.openingBalance;
  const openingDate = state.company?.openingBalanceDate;
  return { year, today, horizon: ledger.horizon, months, review: [...reviews.values(), ...ledger.overdueOccurrences],
    opening: typeof openingAmount === 'number' && openingDate === ledger.balanceKnownFrom && openingDate !== null
      ? { amount: openingAmount, date: openingDate } : null,
    totals: { receipts: sum(actual.filter(entry => entry.amount > 0), entry => entry.amount),
      payments: sum(actual.filter(entry => entry.amount < 0), entry => entry.amount), movement: sum(actual, entry => entry.amount) } };
}

function cell(actual, expected) {
  return `<td><span>${amountLabel(actual)}</span>${expected === null ? '' : `<small>Prev. ${amountLabel(expected)}</small>`}</td>`;
}

const groupTotal = entries => entries.length ? sum(entries, entry => entry.amount) : null;
const groupCells = (months, group) => months.map(month => cell(
  groupTotal(month.actual.filter(entry => entry.group === group)),
  groupTotal(month.expected.filter(entry => entry.group === group)),
)).join('');

function reviewMarkup(review) {
  if (!review.length) return '';
  return `<details class="card treasury-review"><summary>Partidas pendientes de revisar <span>${review.length}</span></summary><ul>${review.map(row => {
    const type = row.kind === 'accepted-quote' ? 'quote' : row.kind;
    const link = ['invoice', 'quote', 'expense', 'tax'].includes(type) ? `<button class="text-button" type="button" data-treasury-record="${esc(type)}" data-id="${esc(row.id)}">Ver registro</button>` : '';
    return `<li><div><strong>${esc(row.label)}</strong><small>${esc(row.reason)}</small></div><b>${amountLabel(row.amount ?? null)}</b>${link}</li>`;
  }).join('')}</ul></details>`;
}

function renderReport(report) {
  const { months, today, totals, opening } = report;
  return `<section class="card treasury-cash" aria-labelledby="treasury-cash-title">
    <div class="card-header"><div><h2 id="treasury-cash-title">Flujo de caja mensual</h2><p>Registrado hasta el ${esc(displayDate(today))} · Previsión hasta el ${esc(displayDate(report.horizon))}</p></div></div>
    <div class="treasury-totals">
      <div><span>Entradas registradas</span><strong>${amountLabel(totals.receipts)}</strong></div>
      <div><span>Salidas registradas</span><strong>${amountLabel(totals.payments)}</strong></div>
      <div><span>Flujo neto registrado</span><strong>${amountLabel(totals.movement)}</strong></div>
      <div><span>Saldo inicial${opening ? ' · ' + esc(displayDate(opening.date)) : ''}</span><strong>${amountLabel(opening?.amount ?? null)}</strong></div>
    </div>
    <div class="treasury-scroll" role="region" aria-label="Flujo de caja mensual" tabindex="0">
      <table class="treasury-table"><thead><tr><th scope="col">Actividad</th>${months.map(month =>
        `<th scope="col"${today.startsWith(month.key) ? ' aria-current="date"' : ''}>${esc(month.label)}</th>`).join('')}</tr></thead>
      <tbody>${groups.map(([group, label]) => `<tr><th scope="row">${esc(label)}</th>${groupCells(months, group)}</tr>`).join('')}</tbody>
      <tfoot><tr><th scope="row">Flujo neto</th>${months.map(month => cell(groupTotal(month.actual), groupTotal(month.expected))).join('')}</tr>
        <tr><th scope="row">Saldo final</th>${months.map(month => cell(month.actualBalance, month.expectedBalance)).join('')}</tr></tfoot></table>
    </div>
    <p class="treasury-caption">${opening ? 'Los saldos se calculan a partir de la fecha del saldo inicial.' : 'Añade un saldo inicial para calcular los saldos finales.'} Los cobros que necesitan confirmación o una fecha vigente aparecen pendientes de revisar.</p>
  </section>${reviewMarkup(report.review)}`;
}

export function workspaceTreasuryPage(state, { today = todayISO() } = {}) {
  const year = Number(today.slice(0, 4));
  return `<div class="workspace-treasury" data-treasury>
    <div class="page-heading"><div><h1>Tesorería</h1></div>
      <div class="treasury-actions">
        <label class="field treasury-period"><span>Año</span><select data-treasury-year data-native-control>${treasuryYears(state, today)
          .map(value => `<option value="${value}"${year === value ? ' selected' : ''}>${value}</option>`).join('')}</select></label>
        <button type="button" class="button secondary" data-action="opening-balance">${icon('edit')}Saldo inicial</button>
        <button type="button" class="button secondary" data-nav="bank">Conciliación ${icon('arrow')}</button>
        <button type="button" class="button secondary" data-nav="forecast">Ver previsión ${icon('arrow')}</button>
      </div></div>
    <div data-treasury-output>${renderReport(workspaceTreasuryReport(state, { today, year }))}</div>
  </div>`;
}

export function bindWorkspaceTreasury(root, { getState, today = todayISO(), openForecastRecord } = {}) {
  const current = root.querySelector('[data-treasury]');
  if (!current) return;
  const select = current.querySelector('[data-treasury-year]');
  const output = current.querySelector('[data-treasury-output]');
  const scrollToCurrent = () => {
    const element = output.querySelector('.treasury-scroll'), month = element.querySelector('[aria-current="date"]');
    const beyond = month?.getBoundingClientRect().right - element.getBoundingClientRect().right;
    if (beyond > 0) element.scrollLeft += beyond + 8;
  };
  select.addEventListener('change', () => {
    output.innerHTML = renderReport(workspaceTreasuryReport(getState(), { today, year: Number(select.value) }));
    scrollToCurrent();
  });
  output.addEventListener('click', event => {
    const source = event.target.closest('[data-treasury-record]');
    if (source) openForecastRecord?.(source.dataset.treasuryRecord, source.dataset.id);
  });
  scrollToCurrent();
}
