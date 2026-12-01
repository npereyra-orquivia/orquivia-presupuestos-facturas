import { escapeHTML as esc, money, todayISO } from './domain.js';
import { expenseCategories } from './expense-allocation.js';
import { icon } from './icons.js';
import { salesOrganization } from './sales-organization.js';
import {
  addManualBankMovement, applyBankMatch, bankImportColumns, bankMovements, bankTargets, importBankFile, MAX_BANK_STATEMENT_BYTES,
  NEW_BANK_EXPENSE_TARGET, targetMatchesBankMovement,
} from './workspace-bank.js';

const targetNames = {
  invoice: 'Factura de cliente', expense: 'Gasto registrado', forecast: 'Gasto previsto',
  receipt: 'Cobro registrado', 'expense-payment': 'Pago registrado', 'expense-history': 'Pago histórico',
};
const defaultDateLabel = value => value ? value.split('-').reverse().join('/') : 'Sin fecha';
const cents = amount => Math.round(Math.abs(Number(amount)) * 100);
const byLatest = (first, second) => second.date.localeCompare(first.date);
const fold = value => String(value).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es');

function amountLabel(amount) {
  if (!Number.isFinite(amount)) return '—';
  return `${amount > 0 ? '+' : ''}${esc(money(amount))}`;
}

function dateLabelHTML(date, dateLabel) {
  return date ? `<time datetime="${esc(date)}">${esc(dateLabel(date))}</time>` : 'Sin fecha';
}

function recordLink(movement) {
  const { link } = movement;
  if (!link?.recordId) return '';
  const type = link.kind === 'receipt' ? 'invoice' : 'expense';
  return `<button type="button" class="text-button" data-bank-record="${type}" data-id="${esc(link.recordId)}">Ver ${type === 'invoice' ? 'factura' : 'gasto'}</button>`;
}

function movementTable(movements, { dateLabel, linked }) {
  if (!movements.length) return `<p class="workspace-bank-empty">${linked ? 'Los movimientos confirmados aparecerán aquí.' : 'Importa un extracto o añade un movimiento a mano para empezar.'}</p>`;
  return `<div class="workspace-bank-scroll" role="region" aria-label="${linked ? 'Movimientos conciliados' : 'Movimientos pendientes'}" tabindex="0">
    <table class="workspace-bank-table"><thead><tr><th scope="col">Concepto</th><th scope="col">Fecha banco</th><th scope="col">Importe</th><th scope="col"><span class="workspace-bank-visually-hidden">Acción</span></th></tr></thead>
    <tbody>${[...movements].sort(byLatest).map(movement => `<tr><th scope="row">${esc(movement.label)}</th><td>${dateLabelHTML(movement.date, dateLabel)}</td>
      <td class="workspace-bank-amount${movement.amount > 0 ? ' is-receipt' : ''}">${amountLabel(movement.amount)}</td>
      <td>${linked ? recordLink(movement) : `<button type="button" class="button secondary" data-bank-match="${esc(movement.id)}">Conciliar</button>`}</td></tr>`).join('')}</tbody></table>
  </div>`;
}

function pendingMovements(state, session) {
  const saved = bankMovements(state.bankReconciliation);
  const known = new Set(saved.map(movement => movement.id));
  return [...saved.filter(movement => !movement.link), ...bankMovements(session).filter(movement => !known.has(movement.id))];
}

export function workspaceBankPage(state, bankSession, { today = todayISO(), dateLabel = defaultDateLabel } = {}) {
  const pending = pendingMovements(state, bankSession);
  const linked = bankMovements(state.bankReconciliation).filter(movement => movement.link);
  return `<div class="workspace-bank" data-workspace-bank data-bank-today="${esc(today)}">
    <div class="page-heading workspace-bank-heading"><div><h1>Conciliación bancaria</h1><p>Vincula los cobros y pagos del banco con tus facturas y gastos.</p></div><button type="button" class="button secondary" data-nav="treasury">Ver tesorería ${icon('arrow')}</button></div>
    <section class="card workspace-bank-import" aria-labelledby="workspace-bank-import-title">
      <div class="card-header"><div><h2 id="workspace-bank-import-title">Añadir movimientos</h2><p>Sube un CSV y revisa cómo se leen sus columnas antes de guardar.</p></div>
        <a class="button secondary" href="./plantilla-extracto.csv" download>${icon('download')} Descargar plantilla</a></div>
      <form class="workspace-bank-form" data-bank-import><label class="field"><span>Extracto bancario (CSV)</span><input type="file" name="statement" accept=".csv,text/csv,text/plain" required></label>
        <button type="submit" class="button primary">${icon('upload')} Revisar CSV</button></form>
      <details class="workspace-bank-manual workspace-bank-format"><summary>Formato del extracto</summary>
        <p>Usa los encabezados <strong>Fecha, Concepto e Importe</strong>. Pon las entradas en positivo y las salidas en negativo. También puedes asignar columnas separadas para cargos y abonos. La moneda es EUR.</p>
        <pre>Fecha;Concepto;Importe;Moneda
2026-01-15;Cobro de cliente;1250,00;EUR
2026-01-16;Pago de proveedor;-35,50;EUR</pre>
        <p>Los movimientos ya importados, incluidos los conciliados, se identifican por fecha, concepto e importe.</p></details>
      <details class="workspace-bank-manual"><summary>Añadir movimiento manual</summary>
        <form class="workspace-bank-form" data-bank-manual><label class="field workspace-bank-concept"><span>Concepto</span><input name="label" maxlength="240" required></label>
          <label class="field"><span>Fecha del banco</span><input name="date" type="date" value="${esc(today)}" max="${esc(today)}" required></label>
          <label class="field"><span>Importe (€)</span><input name="amount" inputmode="decimal" placeholder="−125,00" maxlength="32" required></label>
          <button type="submit" class="button secondary">Añadir movimiento</button></form>
      </details>
    </section>
    <section class="card workspace-bank-movements" aria-labelledby="workspace-bank-pending-title"><div class="card-header"><div><h2 id="workspace-bank-pending-title">Pendientes de conciliar</h2></div><span class="count-chip">${pending.length}</span></div>
      ${movementTable(pending, {dateLabel, linked: false})}
    </section>
    <section class="card workspace-bank-movements" aria-labelledby="workspace-bank-linked-title"><div class="card-header"><div><h2 id="workspace-bank-linked-title">Conciliados</h2></div><span class="count-chip">${linked.length}</span></div>
      ${movementTable(linked, {dateLabel, linked: true})}
    </section>
    <dialog class="workspace-bank-dialog" data-bank-match-dialog aria-labelledby="workspace-bank-match-title"></dialog>
    <dialog class="workspace-bank-dialog workspace-bank-import-dialog" data-bank-import-dialog aria-labelledby="workspace-bank-review-title"></dialog>
  </div>`;
}

function eligibleTargets(targets, movement) {
  const eligible = targets.filter(target => targetMatchesBankMovement(target, movement));
  const recordedReceipts = new Set(eligible.filter(target => target.kind === 'receipt').map(target => target.recordId));
  const recordedPayments = new Set(eligible.filter(target => target.link && target.kind !== 'receipt').map(target => target.recordId));
  return eligible.filter(target => {
    if (target.kind === 'invoice') return !recordedReceipts.has(target.recordId);
    if (target.kind === 'expense') return !recordedPayments.has(target.recordId);
    return true;
  }).sort((first, second) => {
    const firstAmountGap = cents(first.amount) - cents(movement.amount);
    const secondAmountGap = cents(second.amount) - cents(movement.amount);
    return firstAmountGap - secondAmountGap || (first.date || '9999-12-31').localeCompare(second.date || '9999-12-31');
  });
}

function renderAllocation(state) {
  const projectOptions = salesOrganization(state).projects.slice().sort((first, second) => first.name.localeCompare(second.name, 'es'));
  return `<fieldset class="workspace-bank-allocation" data-bank-allocation hidden disabled><legend>Datos del gasto</legend>
    <label class="field workspace-bank-allocation-concept"><span>Concepto</span><input name="description" maxlength="2000" required></label>
    <label class="field"><span>Epígrafe de gasto</span><select name="category" required data-native-control><option value="">Selecciona un epígrafe</option>
      ${expenseCategories(state).map(([id, label]) => `<option value="${esc(id)}">${esc(label)}</option>`).join('')}</select></label>
    <label class="field"><span>Proyecto (opcional)</span><select name="projectId" data-native-control><option value="">Gasto general de la empresa</option>
      ${projectOptions.map(project => `<option value="${esc(project.id)}">${esc(project.name)}</option>`).join('')}</select></label>
  </fieldset>`;
}

function matchForm(state, movement, targets, dateLabel) {
  const newExpense = targets.find(target => target.id === NEW_BANK_EXPENSE_TARGET);
  const existing = targets.filter(target => target !== newExpense);
  return `<form class="workspace-bank-match-form" data-bank-confirm>
    <header class="workspace-bank-dialog-header"><h2 id="workspace-bank-match-title">Conciliar movimiento</h2><button class="icon-btn" type="button" data-bank-close aria-label="Cerrar conciliación">${icon('close')}</button></header>
    <div class="workspace-bank-match-movement"><div><strong>${esc(movement.label)}</strong><small>${dateLabelHTML(movement.date, dateLabel)}</small></div><strong class="workspace-bank-amount">${amountLabel(movement.amount)}</strong></div>
    ${existing.length ? `<label class="field workspace-bank-search"><span>Buscar un registro</span><input type="search" data-bank-search placeholder="Factura, proveedor o concepto"></label>
      <fieldset class="workspace-bank-targets"><legend>Selecciona el registro que corresponde a este movimiento</legend>
        <div class="workspace-bank-target-list">${existing.map(target => {
          const type = targetNames[target.kind] || 'Registro';
          const search = [type, target.label, target.date, target.date ? dateLabel(target.date) : ''].filter(Boolean).join(' ');
          return `<label class="workspace-bank-target" data-bank-target="${esc(search)}"><input type="radio" name="target" value="${esc(target.id)}" required>
            <span class="workspace-bank-target-copy"><strong>${esc(target.label)}</strong><small>${esc(type)} · ${dateLabelHTML(target.date, dateLabel)}</small></span><strong class="workspace-bank-amount">${amountLabel(target.amount)}</strong></label>`;
        }).join('')}<p class="workspace-bank-none" data-bank-none hidden>No hay registros que coincidan con la búsqueda.</p></div></fieldset>`
      : '<p class="workspace-bank-none">No hay registros compatibles con este movimiento.</p>'}
    ${newExpense ? `<label class="workspace-bank-target workspace-bank-new-expense"><input type="radio" name="target" value="${esc(newExpense.id)}" required>
      <span class="workspace-bank-target-copy"><strong>Registrar un gasto</strong><small>Crea el gasto a partir de este pago.</small></span></label>` : ''}
    ${targets.length ? `<p class="workspace-bank-match-note" data-bank-match-note role="status">Revisa las fechas y los importes antes de confirmar.</p>
      <label class="field workspace-bank-next-date" data-bank-next-date hidden><span>Nueva fecha prevista del saldo pendiente (opcional)</span><input type="date" name="nextDueDate" min="${esc(movement.date)}" disabled></label>`
      : ''}
    ${newExpense || existing.some(target => target.kind === 'forecast') ? renderAllocation(state) : ''}
    <footer class="workspace-bank-dialog-footer"><button type="button" class="button secondary" data-bank-close>Cancelar</button>
      ${targets.length ? '<button type="submit" class="button primary" disabled>Confirmar conciliación</button>' : ''}</footer>
  </form>`;
}

function selectedNote(movement, target) {
  if (!target) return 'Revisa las fechas y los importes antes de confirmar.';
  if (target.link) return 'Se vinculará el movimiento al cobro o pago ya registrado.';
  if (target.id === NEW_BANK_EXPENSE_TARGET) return 'El gasto quedará pagado y pendiente de justificante.';
  const remaining = cents(target.amount) - cents(movement.amount);
  if (target.kind === 'forecast' && remaining < 0) {
    return `Se registrará ${money(Math.abs(movement.amount))}. Supera la previsión en ${money(-remaining / 100)}.`;
  }
  return remaining > 0 ? `Se registrará ${money(Math.abs(movement.amount))}. Quedarán ${money(remaining / 100)} pendientes.`
    : `Se registrará ${money(Math.abs(movement.amount))} con la fecha del banco.`;
}

function importMessage(result, preview = false) {
  const action = preview ? 'nuevo' : 'añadido';
  const parts = [result.added === 1 ? `1 movimiento ${action}` : `${result.added} movimientos ${action}s`];
  if (result.duplicates) parts.push(result.duplicates === 1 ? '1 duplicado' : `${result.duplicates} duplicados`);
  if (result.rejected) parts.push(result.rejected === 1 ? '1 fila sin importar' : `${result.rejected} filas sin importar`);
  return `${parts.join(' · ')}.`;
}

function columnSelect(columns, name, label, selected) {
  const options = [['-1', 'Sin asignar'], ...columns.map((column, index) => [String(index), column || `Columna ${index + 1}`])];
  return `<label class="field"><span>${label}</span><select name="${name}" data-native-control>
    ${options.map(([value, name]) => `<option value="${value}"${Number(value) === selected ? ' selected' : ''}>${esc(name)}</option>`).join('')}
  </select></label>`;
}

function importReviewForm(fileName, { columns, mapping }) {
  const split = mapping.amount < 0 && (mapping.debit >= 0 || mapping.credit >= 0);
  return `<form data-bank-import-review>
    <header class="workspace-bank-dialog-header"><h2 id="workspace-bank-review-title">Revisar extracto</h2><button class="icon-btn" type="button" data-import-close aria-label="Cerrar revisión">${icon('close')}</button></header>
    <div class="workspace-bank-import-review"><p>${esc(fileName)}</p>
      <div class="workspace-bank-columns">
        ${columnSelect(columns, 'date', 'Fecha', mapping.date)}
        ${columnSelect(columns, 'label', 'Concepto', mapping.label)}
        <label class="field"><span>Cómo vienen los importes</span><select name="amountMode" data-native-control>
          <option value="signed">Una columna con signo</option><option value="split"${split ? ' selected' : ''}>Cargo y abono por separado</option></select></label>
        ${columnSelect(columns, 'amount', 'Importe', mapping.amount)}
        ${columnSelect(columns, 'debit', 'Cargo / salida', mapping.debit)}
        ${columnSelect(columns, 'credit', 'Abono / entrada', mapping.credit)}
        ${columnSelect(columns, 'currency', 'Moneda (opcional)', mapping.currency)}
        <label class="field"><span>Formato de fecha</span><select name="dateOrder" data-native-control>
          <option value="dmy">Día, mes, año o ISO</option><option value="mdy">Mes, día, año o ISO</option><option value="iso">Año-mes-día (ISO)</option></select></label>
      </div>
      <p class="workspace-bank-import-status" data-import-status role="status"></p><ul class="workspace-bank-import-sample" data-import-sample></ul>
    </div>
    <footer class="workspace-bank-dialog-footer"><button type="button" class="button secondary" data-import-close>Cancelar</button>
      <button type="submit" class="button primary" disabled>Importar movimientos</button></footer>
  </form>`;
}

function columnMapping(form) {
  const fields = form.elements, split = fields.amountMode.value === 'split';
  for (const [field, visible] of [['amount', !split], ['debit', split], ['credit', split]]) {
    fields[field].closest('label').hidden = !visible;
  }
  return { date: Number(fields.date.value), label: Number(fields.label.value), currency: Number(fields.currency.value),
    amount: split ? -1 : Number(fields.amount.value), debit: split ? Number(fields.debit.value) : -1,
    credit: split ? Number(fields.credit.value) : -1, dateOrder: fields.dateOrder.value };
}

export function bindWorkspaceBank(root, { getState, commit, refresh, notify, session, openRecord, dateLabel = defaultDateLabel }) {
  const host = root.matches?.('[data-workspace-bank]') ? root : root.querySelector('[data-workspace-bank]');
  if (!host) return;
  const today = host.dataset.bankToday;
  const dialog = host.querySelector('[data-bank-match-dialog]');
  const importDialog = host.querySelector('[data-bank-import-dialog]');
  let selectedMovement, candidateTargets, saving = false;
  let importContents = '';
  const setSession = next => { session.movements = next.movements; };

  async function saveNewMovements(read, messageFor) {
    const readFrom = state => read({today, persisted: state.bankReconciliation});
    let result = readFrom(getState());
    if (result.error) { notify(result.error, true); return false; }
    if (!bankMovements(result.session).length) { notify(messageFor(result)); return true; }
    const saved = await commit(next => {
      result = readFrom(next);
      if (result.error) throw new Error(result.error);
      const movements = bankMovements(result.session);
      if (movements.length) next.bankReconciliation = {
        version: 1,
        movements: [...bankMovements(next.bankReconciliation), ...movements],
      };
    });
    if (saved) notify(messageFor(result));
    return saved;
  }

  host.querySelector('[data-bank-import]').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.target;
    const file = form.elements.statement.files[0];
    if (!file) return;
    if (file.size > MAX_BANK_STATEMENT_BYTES) return notify('El CSV supera 1 MB. Divide el extracto en archivos más pequeños.', true);
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const buffer = await file.arrayBuffer();
      if (!host.isConnected) return;
      try { importContents = new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
      catch { importContents = new TextDecoder('windows-1252').decode(buffer); }
      importDialog.innerHTML = importReviewForm(file.name, bankImportColumns(importContents));
      updateImportReview();
      importDialog.showModal();
    } catch (error) {
      if (host.isConnected) notify(error.message || 'No se pudo leer el extracto bancario.', true);
    } finally {
      button.disabled = false;
    }
  });

  function updateImportReview() {
    const form = importDialog.querySelector('[data-bank-import-review]');
    const result = importBankFile(undefined, importContents, {
      today, persisted: getState().bankReconciliation, mapping: columnMapping(form),
    });
    const status = form.querySelector('[data-import-status]');
    status.textContent = result.error || importMessage(result, true);
    status.classList.toggle('is-error', Boolean(result.error));
    form.querySelector('[data-import-sample]').innerHTML = bankMovements(result.session).slice(0, 3).map(row =>
      `<li><span>${dateLabelHTML(row.date, dateLabel)} · ${esc(row.label)}</span><strong>${amountLabel(row.amount)}</strong></li>`).join('');
    form.querySelector('button[type="submit"]').disabled = !result.added;
  }

  importDialog.addEventListener('change', updateImportReview);
  importDialog.addEventListener('click', event => { if (event.target.closest('[data-import-close]')) importDialog.close(); });
  importDialog.addEventListener('close', () => { importContents = ''; });
  importDialog.addEventListener('submit', async event => {
    event.preventDefault();
    const mapping = columnMapping(event.target);
    const contents = importContents;
    event.submitter?.setAttribute('disabled', '');
    if (await saveNewMovements(options => importBankFile(undefined, contents, { ...options, mapping }), importMessage)) {
      if (importDialog.open) importDialog.close();
    } else if (importDialog.isConnected && importDialog.open) updateImportReview();
  });

  host.querySelector('[data-bank-manual]').addEventListener('submit', async event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.target));
    const button = event.target.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await saveNewMovements(options => addManualBankMovement(undefined, values, options), () => 'Movimiento guardado y pendiente de conciliar.');
    } finally {
      button.disabled = false;
    }
  });

  host.addEventListener('click', event => {
    const trigger = event.target.closest('[data-bank-match], [data-bank-record], [data-bank-close]');
    if (!trigger) return;
    if (trigger.hasAttribute('data-bank-close')) {
      if (!saving) dialog.close();
      return;
    }
    if (trigger.hasAttribute('data-bank-record')) {
      openRecord?.(trigger.dataset.bankRecord, trigger.dataset.id);
      return;
    }
    const state = getState();
    selectedMovement = pendingMovements(state, session).find(row => row.id === trigger.dataset.bankMatch);
    if (!selectedMovement) return;
    candidateTargets = eligibleTargets(bankTargets(state, session, {today}), selectedMovement);
    dialog.innerHTML = matchForm(state, selectedMovement, candidateTargets, dateLabel);
    dialog.showModal();
    (dialog.querySelector('[data-bank-search], input[name="target"]') || dialog.querySelector('[data-bank-close]'))?.focus();
  });

  function updateSelection() {
    const checked = dialog.querySelector('input[name="target"]:checked');
    const target = candidateTargets.find(row => row.id === checked?.value);
    const nextDueDateField = dialog.querySelector('[data-bank-next-date]');
    if (!nextDueDateField) return;
    const nextDueDate = nextDueDateField.querySelector('input');
    const canReschedule = (target?.kind === 'expense' || target?.kind === 'forecast' && target.recurrence === 'once')
      && cents(target.amount) > cents(selectedMovement.amount);
    if (nextDueDate.dataset.target !== checked?.value) nextDueDate.value = '';
    nextDueDate.dataset.target = checked?.value || '';
    nextDueDateField.hidden = nextDueDate.disabled = !canReschedule;
    const allocation = dialog.querySelector('[data-bank-allocation]');
    const needsAllocation = target?.kind === 'forecast' || target?.id === NEW_BANK_EXPENSE_TARGET;
    if (allocation) {
      allocation.hidden = allocation.disabled = !needsAllocation;
      if (allocation.dataset.target !== checked?.value) {
        allocation.dataset.target = checked?.value || '';
        allocation.querySelector('[name="description"]').value = target?.kind === 'forecast' ? target.label : selectedMovement.label;
        allocation.querySelector('[name="category"]').value = target?.category || '';
        allocation.querySelector('[name="projectId"]').value = target?.projectId || '';
      }
    }
    dialog.querySelector('button[type="submit"]').disabled = !target || saving;
    dialog.querySelector('[data-bank-match-note]').textContent = selectedNote(selectedMovement, target);
  }

  dialog.addEventListener('change', updateSelection);
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target.matches('[data-bank-search]')) event.preventDefault();
  });
  dialog.addEventListener('input', event => {
    if (!event.target.matches('[data-bank-search]')) return;
    const query = fold(event.target.value.trim());
    let visible = 0;
    for (const row of dialog.querySelectorAll('[data-bank-target]')) {
      row.hidden = !fold(row.dataset.bankTarget).includes(query);
      if (row.hidden) row.querySelector('input').checked = false;
      else visible++;
    }
    dialog.querySelector('[data-bank-none]').hidden = visible !== 0;
    updateSelection();
  });

  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  dialog.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving) return;
    const values = new FormData(event.target);
    const targetId = values.get('target');
    if (!targetId || !selectedMovement) return;
    const nextDueDate = values.get('nextDueDate') || undefined;
    const expenseAllocation = values.has('category') ? {
      category: values.get('category'), projectId: values.get('projectId'), description: values.get('description'),
    } : undefined;
    saving = true;
    event.submitter?.setAttribute('disabled', '');
    let matchedSession;
    try {
      const saved = await commit(next => {
        const result = applyBankMatch(next, session, selectedMovement.id, targetId, {today, nextDueDate, expenseAllocation});
        if (result.error) throw new Error(result.error);
        matchedSession = result.session;
        Object.assign(next, result.state);
      }, 'Movimiento conciliado.');
      if (!saved) return;
      setSession(matchedSession);
      if (dialog.open) dialog.close();
      refresh();
    } finally {
      saving = false;
      if (dialog.isConnected) updateSelection();
    }
  });
}
