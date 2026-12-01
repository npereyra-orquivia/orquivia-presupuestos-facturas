const MAX_AMOUNT = Number.MAX_SAFE_INTEGER / 100;
export const MAX_BANK_MOVEMENTS = 10_000;

const MOVEMENT_KEYS = new Set(['id', 'date', 'label', 'amount', 'source', 'link']);
const LINK_KEYS = new Set(['kind', 'recordId', 'paymentId', 'forecastId', 'forecastDate']);
const LINK_KINDS = new Set(['receipt', 'expense-payment', 'expense-history']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const records = array => Array.isArray(array) ? array : [];
const shape = (value, keys) => object(value) && Object.keys(value).every(key => keys.has(key));
const id = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 160 && !/\p{Cc}/u.test(value);
export const isBankDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith('0000')
  && new Date(`${value}T00:00:00Z`).toJSON()?.slice(0, 10) === value;
const validAmount = value => typeof value === 'number' && value !== 0 && Math.abs(value) <= MAX_AMOUNT
  && /^-?\d+(?:\.\d{1,2})?$/.test(String(value));

export function bankMovements(bank) {
  return records(bank?.movements);
}

function evidenceFor(state) {
  const invoices = new Map(records(state.documents).filter(doc => doc?.kind === 'invoice' && doc.status !== 'draft').map(doc => [doc.id, doc]));
  const payments = new Map(records(state.payments).filter(Boolean).map(payment => [payment.id, payment]));
  const expenses = new Map(records(state.expenses).filter(Boolean).map(expense => [expense.id, expense]));
  const expenseMovements = new Map([...expenses.values()].flatMap(expense => records(expense.cashMovements)
    .filter(Boolean).map(payment => [payment.id, { expense, payment }])));
  return { invoices, payments, expenses, expenseMovements };
}

function evidenceMatches(movement, evidence) {
  const { kind, recordId, paymentId } = movement.link;
  if (kind === 'receipt') {
    const payment = evidence.payments.get(paymentId);
    return evidence.invoices.has(recordId) && payment?.documentId === recordId
      && payment.date === movement.date && payment.amount > 0 && payment.amount === movement.amount;
  }
  if (kind === 'expense-payment') {
    const { expense, payment } = evidence.expenseMovements.get(paymentId) || {};
    return expense?.id === recordId && payment?.date === movement.date && -payment.amount === movement.amount;
  }
  if (kind === 'expense-history') {
    const expense = evidence.expenses.get(recordId);
    return expense?.paymentStatus === 'paid' && expense.cashMovements === undefined && expense.paidDate === movement.date
      && -(expense.cashAmount ?? expense.total) === movement.amount;
  }
  return false;
}

export function bankEvidenceKey(link) {
  return JSON.stringify([link.kind, link.recordId, link.paymentId ?? null]);
}

export function bankReconciliationErrors(state, today) {
  const bank = state.bankReconciliation;
  if (bank === undefined) return [];
  if (!object(bank) || bank.version !== 1 || !Array.isArray(bank.movements) || bank.movements.length > MAX_BANK_MOVEMENTS
    || Object.keys(bank).some(key => !['version', 'movements'].includes(key))) return ['La conciliación bancaria tiene un formato incompatible.'];
  const evidence = evidenceFor(state);
  const ids = new Set(), linked = new Set();
  for (const movement of bank.movements) {
    if (!shape(movement, MOVEMENT_KEYS) || typeof movement.id !== 'string' || !UUID.test(movement.id) || ids.has(movement.id)
      || !isBankDate(movement.date) || (isBankDate(today) && movement.date > today)
      || !validAmount(movement.amount) || !['csv', 'manual'].includes(movement.source)
      || typeof movement.label !== 'string' || !movement.label.trim() || Array.from(movement.label).length > 240) {
      return ['Hay un movimiento bancario incompatible o repetido.'];
    }
    ids.add(movement.id);
    const { link } = movement;
    if (link == null) continue;
    if (!shape(link, LINK_KEYS) || !LINK_KINDS.has(link.kind) || !id(link.recordId)
      || (link.kind === 'expense-history' ? 'paymentId' in link : !id(link.paymentId))
      || (('forecastId' in link || 'forecastDate' in link) && (link.kind !== 'expense-payment' || !id(link.forecastId)
        || !isBankDate(link.forecastDate))) || !evidenceMatches(movement, evidence)) {
      return ['El vínculo bancario ya no coincide con el cobro o pago registrado.'];
    }
    const key = bankEvidenceKey(link);
    if (linked.has(key)) return ['El mismo cobro o pago está vinculado a más de un movimiento bancario.'];
    linked.add(key);
  }
  return [];
}

export function pruneBankMatches(state) {
  const rows = bankMovements(state.bankReconciliation);
  if (!rows.some(row => row?.link)) return state;
  const evidence = evidenceFor(state);
  const movements = rows.map(row => {
    if (!row?.link || evidenceMatches(row, evidence)) return row;
    const { link, ...unmatched } = row;
    return unmatched;
  });
  if (movements.every((row, index) => row === rows[index])) return state;
  return { ...state, bankReconciliation: { ...state.bankReconciliation, movements } };
}

export function bankForecastActuals(state) {
  const rows = bankMovements(state.bankReconciliation)
    .filter(row => row?.link?.kind === 'expense-payment' && row.link.forecastId && row.link.forecastDate && row.amount < 0);
  const result = new Map();
  if (!rows.length) return result;
  const evidence = evidenceFor(state);
  const seen = new Set();
  for (const row of rows) {
    const evidenceKey = bankEvidenceKey(row.link);
    if (seen.has(evidenceKey) || !evidenceMatches(row, evidence)) continue;
    seen.add(evidenceKey);
    const { forecastId, forecastDate, recordId } = row.link;
    const key = `${forecastId}:${forecastDate}`, actual = result.get(key) || { amount: 0, expenseIds: new Set() };
    actual.amount = Math.round((actual.amount - row.amount) * 100) / 100;
    actual.expenseIds.add(recordId);
    result.set(key, actual);
  }
  return result;
}

export function bankForecastAmount(actuals, item) {
  if (item.recurrence !== 'once') return actuals.get(item.id)?.amount || 0;
  // Keep the paid portion attached when a one-off forecast moves to a new date.
  const forecastId = item.itemId || item.id;
  let paidCents = 0;
  for (const [occurrenceId, actual] of actuals) {
    if (occurrenceId.slice(0, -11) === forecastId) paidCents += Math.round(actual.amount * 100);
  }
  return paidCents / 100;
}
