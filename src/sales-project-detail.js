import { documentAmounts, escapeHTML as esc, money, status, todayISO } from './domain.js';
import { expenseTotals, expensePaymentLabel } from './expenses.js';
import { icon } from './icons.js';
import { salesProjectRecords } from './sales-project-records.js';
import { expenseCategories } from './expense-allocation.js';
import { salesOrganization } from './sales-organization.js';
import { bankForecastActuals, bankForecastAmount } from './workspace-bank-state.js';
import { projectSupplierOffersMarkup } from './project-supplier-offers-ui.js';

const documentStates = {
  draft: 'Borrador', ready: 'Preparado', sent: 'Enviado', accepted: 'Aceptado', rejected: 'Rechazado',
  issued: 'Pendiente de cobro', partial: 'Cobro parcial', paid: 'Cobrada', overdue: 'Vencida', review: 'Cobro por revisar',
};
const eventIcons = { quote: 'quote', invoice: 'invoice', expense: 'invoice', payment: 'euro', 'expense-payment': 'euro' };
const defaultDateLabel = value => value ? value.split('-').reverse().join('/') : '—';
const amountLabel = value => Number.isFinite(value) ? esc(money(value)) : '—';
const detailText = (...parts) => parts.filter(Boolean).join(' · ');
const byLatestDate = (first, second) => String(second.date || '').localeCompare(String(first.date || ''));

function documentName(document, fallback) {
  if (!document) return fallback;
  return detailText(document.number, document.title || document.items?.[0]?.description) || fallback;
}

function rowTitle(title, action, id) {
  return action && id ? `<button class="sales-project-record-link" type="button" data-action="${action}" data-id="${esc(id)}">${esc(title)}</button>` : `<strong>${esc(title)}</strong>`;
}

function recordRow({ title, description, amount, action, id }) {
  return `<li><div class="sales-project-record-copy">${rowTitle(title, action, id)}
    ${description ? `<small>${esc(description)}</small>` : ''}</div>
    ${Number.isFinite(amount) ? `<strong class="sales-project-record-amount">${amountLabel(amount)}</strong>` : ''}</li>`;
}

function recordGroup(title, rows, empty) {
  return `<details class="sales-project-record-group"${rows.length ? ' open' : ''}>
    <summary><span>${title}</span><span class="sales-project-count">${rows.length}</span></summary>
    ${rows.length ? `<ul class="sales-project-record-list">${rows.map(recordRow).join('')}</ul>` : `<p class="sales-project-empty">${empty}</p>`}
  </details>`;
}

function metric(label, amount, { accent = false, note = '' } = {}) {
  const variant = !accent ? '' : amount < 0 ? ' class="is-negative"' : ' class="is-accent"';
  return `<div${variant}><dt>${label}</dt><dd>${amountLabel(amount)}</dd>${note ? `<dd class="sales-project-metric-note">${note}</dd>` : ''}</div>`;
}

function eventRow(event, dateLabel) {
  const action = ['expense', 'expense-payment'].includes(event.recordType) ? 'view-project-expense'
    : ['quote', 'invoice', 'payment'].includes(event.recordType) ? 'view' : '';
  return `<li><div class="sales-project-event-icon">${icon(eventIcons[event.recordType] || 'clock')}</div>
    <div class="sales-project-record-copy">${rowTitle(event.label, action, event.recordId)}
      ${event.description ? `<small>${esc(event.description)}</small>` : ''}</div>
    <div class="sales-project-event-figures">
      <time datetime="${esc(event.date)}">${esc(dateLabel(event.date))}</time>
      ${Number.isFinite(event.amount) ? `<strong class="sales-project-record-amount">${amountLabel(event.amount)}</strong>` : ''}
    </div></li>`;
}

function activity(events, dateLabel) {
  if (!events.length) return '<p class="sales-project-empty">La actividad aparecerá al vincular los primeros registros.</p>';
  const ordered = [...events].sort(byLatestDate);
  const list = rows => `<ol class="sales-project-events">${rows.map(event => eventRow(event, dateLabel)).join('')}</ol>`;
  const limit = 8;
  return list(ordered.slice(0, limit)) + (ordered.length > limit
    ? `<details class="sales-project-older"><summary>Ver ${ordered.length - limit === 1 ? '1 movimiento anterior' : `${ordered.length - limit} movimientos anteriores`}</summary>${list(ordered.slice(limit))}</details>` : '');
}

function plannedCosts(state, projectId, dateLabel) {
  const links = new Map((salesOrganization(state).forecastExpenseLinks || []).filter(link => link.projectId === projectId)
    .map(link => [link.forecastId, link]));
  const categories = new Map(expenseCategories(state));
  const actuals = bankForecastActuals(state);
  return (state.planning?.items || []).filter(item => links.has(item.id)).sort((first, second) => second.startDate.localeCompare(first.startDate)).map(item => {
    const bankActual = item.recurrence === 'once' ? bankForecastAmount(actuals, item) : 0;
    const remaining = bankActual ? Math.max(0, Math.round((item.amountGross - bankActual) * 100) / 100) : null;
    return { title: item.label, description: detailText(dateLabel(item.startDate), categories.get(links.get(item.id).category),
      item.active === false ? 'En pausa' : '', bankActual ? (remaining ? `${money(remaining)} pendientes de conciliar` : 'Conciliado') : ''),
      amount: item.amountGross, action: 'edit-project-forecast', id: item.id };
  });
}

export function salesProjectDetailPage(state, project, { dateLabel = defaultDateLabel, today = todayISO() } = {}) {
  const { quotes, invoices, expenses, payments, incomeCategories, reconciled, totals, events } = salesProjectRecords(state, project.id, { today });
  const client = state.clients.find(item => item.id === project.clientId);
  const byInvoice = new Map(invoices.map(invoice => [invoice.id, invoice]));
  const documents = (rows, isInvoice) => [...rows].sort(byLatestDate).map(document => ({
    title: documentName(document, isInvoice ? 'Factura sin número' : 'Presupuesto sin número'),
    description: detailText(dateLabel(document.date), documentStates[status(document, payments, today)],
      isInvoice ? '' : incomeCategories.get(document.id)),
    amount: documentAmounts(document).total, action: 'view', id: document.id,
  }));
  const costs = [...expenses].sort(byLatestDate).map(expense => ({
    title: expense.description || 'Gasto sin concepto',
    description: detailText(dateLabel(expense.date), expense.supplier, expense.category, expensePaymentLabel(expense)),
    amount: expenseTotals(expense).total, action: 'view-project-expense', id: expense.id,
  }));
  const collections = [...payments].sort(byLatestDate).map(payment => ({
    title: documentName(byInvoice.get(payment.documentId), 'Cobro registrado'),
    description: detailText(dateLabel(payment.date), reconciled.receipts.has(payment.id) ? 'Conciliado' : '', payment.reference),
    amount: payment.amount, action: 'view', id: payment.documentId,
  }));
  return `<div class="sales-project-detail">
    <button class="text-button sales-project-back" type="button" data-nav="projects">${icon('arrow')}Proyectos</button>
    <header class="page-heading sales-project-detail-heading">
      <div><h1 id="sales-project-title" tabindex="-1">${esc(project.name)}</h1>
      <p>${esc(detailText(client?.name || 'Cliente por revisar', dateLabel(project.startDate) + (project.endDate ? ` – ${dateLabel(project.endDate)}` : '')))}</p></div>
      <div class="sales-project-detail-actions">
        <button class="button secondary" type="button" data-action="edit-project" data-id="${esc(project.id)}">${icon('edit')}Editar</button>
        <button class="button secondary" type="button" data-action="new-project-quote" data-id="${esc(project.id)}">${icon('plus')}Nuevo presupuesto</button>
        <button class="button secondary" type="button" data-action="new-project-forecast" data-id="${esc(project.id)}">${icon('plus')}Prever gasto</button>
        <button class="button primary" type="button" data-action="link-project-records" data-id="${esc(project.id)}">Vincular registros</button>
      </div>
    </header>
    <dl class="card sales-project-metrics" aria-label="Resumen del proyecto">
      ${metric('Facturado sin IVA', totals.invoiced, { note: `${amountLabel(totals.billedTotal)} total en facturas` })}
      ${metric('Cobrado', totals.collected, { accent: true })}
      ${metric('Pendiente de cobro', totals.receivable, { note: totals.unconfirmedInvoices
        ? `${totals.unconfirmedInvoices} ${totals.unconfirmedInvoices === 1 ? 'factura por revisar' : 'facturas por revisar'}` : '' })}
      ${metric('Gastos registrados', totals.costRecorded)}
    </dl>
    ${projectSupplierOffersMarkup(state, project, { dateLabel })}
    <div class="sales-project-detail-grid">
      <section class="card sales-project-activity" aria-labelledby="sales-project-activity-title">
        <div class="card-header"><h2 id="sales-project-activity-title">Actividad</h2></div>
        ${activity(events, dateLabel)}
      </section>
      <div class="sales-project-detail-side">
        <section class="card sales-project-linked" aria-labelledby="sales-project-linked-title">
          <div class="card-header"><h2 id="sales-project-linked-title">Registros vinculados</h2></div>
          ${recordGroup('Presupuestos', documents(quotes, false), 'Sin presupuestos vinculados.')}
          ${recordGroup('Facturas', documents(invoices, true), 'Sin facturas vinculadas.')}
          ${recordGroup('Gastos previstos', plannedCosts(state, project.id, dateLabel), 'Sin gastos previstos.')}
          ${recordGroup('Gastos', costs, 'Sin gastos vinculados.')}
          ${recordGroup('Cobros', collections, 'Sin cobros registrados.')}
        </section>
        <section class="card sales-project-balance" aria-labelledby="sales-project-balance-title">
          <div class="card-header"><h2 id="sales-project-balance-title">Caja y margen</h2></div>
          <dl class="sales-project-metrics">
            ${metric('Pagado', totals.costPaid, { note: totals.pendingCosts ? `${amountLabel(totals.pendingCosts)} pendientes` : '' })}
            ${metric('Caja neta', totals.cash, { accent: true })}
            ${metric('Margen registrado', totals.margin, { accent: true, note: totals.margin === null
      ? invoices.some(invoice => invoice.status !== 'draft') ? 'Coste por revisar' : 'Pendiente de facturar'
      : expenses.length ? '' : 'Sin gastos vinculados' })}
          </dl>
        </section>
      </div>
    </div>
  </div>`;
}
