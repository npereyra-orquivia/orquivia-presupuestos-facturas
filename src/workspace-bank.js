import { outstanding, status, todayISO } from './domain.js';
import { expenseCategories, forecastExpenseAllocation } from './expense-allocation.js';
import { applySupplierPayment, expenseCashMovements, expenseOutstanding } from './expenses.js';
import { expandForecast } from './planning.js';
import { statementCents as cents, statementEuros as euros } from './profit-loss.js';
import { setExpenseProject } from './sales-organization.js';
import {
  bankEvidenceKey, bankForecastActuals, bankForecastAmount, bankMovements, bankReconciliationErrors, isBankDate as validDate,
  MAX_BANK_MOVEMENTS, pruneBankMatches,
} from './workspace-bank-state.js';

export { bankMovements };
export const MAX_BANK_STATEMENT_BYTES = 1024 * 1024;
export const NEW_BANK_EXPENSE_TARGET = 'new-expense';
const MAX_FILE_ROWS = 2000;
const MAX_EXCEL_HEADER_ROWS = 50;
const MAX_EXCEL_COLUMNS = 64;
const MAX_CENTS = BigInt(Number.MAX_SAFE_INTEGER);
const HEADER_ALIASES = {
  date: ['fecha operacion', 'fecha de operacion', 'fecha movimiento', 'fecha de movimiento', 'fecha', 'date', 'booking date', 'transaction date', 'fecha valor'],
  label: ['concepto', 'descripcion', 'detalle', 'movimiento', 'description', 'memo', 'details', 'transaction description'],
  amount: ['importe', 'importe eur', 'importe en euros', 'cantidad', 'amount', 'transaction amount'],
  debit: ['cargo', 'cargos', 'debe', 'debito', 'salida', 'salidas', 'importe cargo', 'debit', 'debit amount', 'withdrawal'],
  credit: ['abono', 'abonos', 'haber', 'credito', 'entrada', 'entradas', 'importe abono', 'credit', 'credit amount', 'deposit'],
  currency: ['moneda', 'divisa', 'currency'],
};

const headerName = value => value.trim().toLowerCase().normalize('NFD')
  .replace(/\p{M}/gu, '').replace(/[^a-z]+/g, ' ').trim();
const movementLabel = value => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
const movementKey = row => JSON.stringify([row.date, row.amount, movementLabel(row.label).normalize('NFC').toLowerCase()]);
const targetId = (kind, ...recordIds) => [kind, ...recordIds].join(':');

// A 128-bit FNV-1a hash gives identical statement rows a stable UUID across
// browsers. The ordinal distinguishes genuine repeated transactions in one file.
function statementMovementId(key, ordinal) {
  const bytes = new TextEncoder().encode('orquivia-bank:' + ordinal + ':' + key);
  let hash = 0x6c62272e07bb014262b821756295c58dn;
  for (const byte of bytes) hash = BigInt.asUintN(128, (hash ^ BigInt(byte)) * 0x1000000000000000000013bn);
  const hex = hash.toString(16).padStart(32, '0');
  const variant = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  return [hex.slice(0, 8), hex.slice(8, 12), '8' + hex.slice(13, 16), variant + hex.slice(17, 20), hex.slice(20)].join('-');
}

function parseRows(source, separator) {
  const rows = [], fields = [];
  let field = '', quoted = false, closedQuote = false;
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (quoted) {
      if (character !== '"') field += character;
      else if (source[index + 1] === '"') { field += '"'; index++; }
      else { quoted = false; closedQuote = true; }
      continue;
    }
    if (character === separator) {
      fields.push(field);
      field = '';
      closedQuote = false;
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && source[index + 1] === '\n') index++;
      fields.push(field);
      if (fields.some(value => value.trim())) rows.push(fields.slice());
      fields.length = 0;
      field = '';
      closedQuote = false;
      if (rows.length > MAX_FILE_ROWS + 1) throw new Error('El extracto admite hasta 2.000 movimientos.');
    } else if (character === '"' && !field && !closedQuote) quoted = true;
    else {
      if (closedQuote && character.trim()) throw new Error('Revisa las comillas del CSV.');
      field += character;
    }
  }
  if (quoted) throw new Error('Revisa las comillas del CSV.');
  fields.push(field);
  if (fields.some(value => value.trim())) rows.push(fields);
  if (rows.length > MAX_FILE_ROWS + 1) throw new Error('El extracto admite hasta 2.000 movimientos.');
  return rows;
}

function bankDate(value, dateOrder) {
  const raw = String(value ?? '').trim(), parts = raw.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (!parts || dateOrder === 'iso') return raw;
  const [day, month] = dateOrder === 'mdy' ? [parts[2], parts[1]] : [parts[1], parts[2]];
  return [parts[3], month.padStart(2, '0'), day.padStart(2, '0')].join('-');
}

function bankAmount(value) {
  const raw = String(value ?? '').trim().replace(/\s*(EUR|€)$/i, '').replace(/^−/, '-')
    .replace(/^\((.+)\)$/, '-$1').replace(/^(?:EUR|€)\s*/i, '').replace(/(?<=\d)[\u00a0\u202f ](?=\d{3}(?:\D|$))/g, '');
  const decimal = /^[+-]?\d+(?:[.,]\d{1,2})?$/.test(raw);
  const europeanGrouped = /^[+-]?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(raw);
  const englishGrouped = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(raw);
  if (!decimal && !europeanGrouped && !englishGrouped) return null;
  const normalized = europeanGrouped ? raw.replaceAll('.', '') : englishGrouped ? raw.replaceAll(',', '') : raw;
  const amount = cents(normalized.replace(',', '.'));
  return -MAX_CENTS <= amount && amount <= MAX_CENTS ? amount : null;
}

function readMovement({ date: dateInput, label: labelInput, amount: amountInput }, today, dateOrder = 'dmy') {
  const date = bankDate(dateInput, dateOrder), label = movementLabel(labelInput);
  const amount = typeof amountInput === 'bigint' ? amountInput : bankAmount(amountInput);
  if (!validDate(date) || date > today) throw new Error('Indica la fecha real del movimiento, sin fechas futuras.');
  if (!label || Array.from(label).length > 240) throw new Error('Indica un concepto de hasta 240 caracteres.');
  if (amount === null || amount === 0n) throw new Error('Indica un importe con signo, distinto de cero y de hasta dos decimales.');
  const cash = euros(amount);
  if (cents(cash) !== amount) throw new Error('El importe supera la precisión permitida.');
  return { date, label, amount: cash };
}

function statementRows(text) {
  if (Array.isArray(text?.columns) && Array.isArray(text?.rows)) return text;
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > MAX_BANK_STATEMENT_BYTES) throw new Error('El extracto admite archivos de hasta 1 MB.');
  const source = text.trimStart();
  const declaration = source.match(/^sep=([;,\t])\r?\n/i);
  const content = declaration ? source.slice(declaration[0].length) : source;
  const header = content.split(/[\r\n]/, 1)[0].replace(/"(?:[^"]|"")*"/g, '');
  const separators = [';', '\t', ','];
  const separator = declaration?.[1] || separators.reduce((best, candidate) =>
    header.split(candidate).length > header.split(best).length ? candidate : best);
  const rows = parseRows(content, separator);
  const columns = rows.shift()?.map(value => value.trim()) ?? [];
  if (columns.length < 2) throw new Error('El archivo debe ser un CSV con encabezados en la primera fila.');
  if (!rows.length) throw new Error('El extracto no contiene movimientos.');
  return { columns, rows };
}

function detectedMapping(columns) {
  const names = columns.map(headerName);
  const mapping = Object.fromEntries(Object.entries(HEADER_ALIASES).map(([field, aliases]) =>
    [field, aliases.map(name => names.indexOf(name)).find(index => index !== -1) ?? -1]));
  return { ...mapping, dateOrder: 'dmy' };
}

async function excelStatementRows(buffer, extension) {
  const signature = new Uint8Array(buffer);
  const expected = extension === 'xls' ? [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] : [0x50, 0x4b, 0x03, 0x04];
  if (!expected.every((byte, index) => signature[index] === byte)) {
    throw new Error('El archivo no tiene un formato Excel válido.');
  }
  const { read, utils, SSF } = await import('xlsx');
  const sheetRows = MAX_FILE_ROWS + MAX_EXCEL_HEADER_ROWS;
  let workbook;
  try {
    workbook = read(buffer, {
      sheets: 0, sheetRows, cellNF: true, cellFormula: false, cellHTML: false, cellText: false,
    });
  } catch {
    throw new Error('No se pudo leer el Excel. Comprueba que se abre en Excel y que no está protegido con contraseña.');
  }
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet?.['!ref']) throw new Error('La primera hoja del Excel está vacía.');
  const range = utils.decode_range(sheet['!fullref'] || sheet['!ref']);
  if (range.e.r >= sheetRows) throw new Error('El extracto admite hasta 2.000 movimientos.');
  if (range.e.c - range.s.c >= MAX_EXCEL_COLUMNS) throw new Error('El Excel admite hasta 64 columnas.');
  const date1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
  const rows = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const values = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      const cell = sheet[utils.encode_cell({ r, c })];
      // Excel calendar dates have no time zone. Decode the serial directly.
      const date = cell?.t === 'n' && cell.z && SSF.is_date(cell.z) && SSF.parse_date_code(cell.v, { date1904 });
      values.push(date ? [date.y, date.m, date.d].map((part, index) => String(part).padStart(index === 0 ? 4 : 2, '0')).join('-')
        : String(cell?.v ?? '').trim());
    }
    if (values.some(Boolean)) rows.push(values);
  }
  const candidates = rows.slice(0, MAX_EXCEL_HEADER_ROWS).map((columns, index) => ({
    columns, index, mapping: detectedMapping(columns),
  }));
  const header = candidates.find(({ mapping }) =>
    mapping.date >= 0 && mapping.label >= 0 && Math.max(mapping.amount, mapping.debit, mapping.credit) >= 0)
    ?? candidates.find(({ columns }) => columns.filter(Boolean).length >= 2);
  if (!header) throw new Error('No se encontró una fila de encabezados en el Excel.');
  const movements = rows.slice(header.index + 1);
  if (!movements.length) throw new Error('El extracto no contiene movimientos.');
  if (movements.length > MAX_FILE_ROWS) throw new Error('El extracto admite hasta 2.000 movimientos.');
  return { columns: header.columns, rows: movements };
}

export async function readBankStatementFile(file) {
  if (file.size > MAX_BANK_STATEMENT_BYTES) throw new Error('El extracto supera 1 MB. Divide el archivo en extractos más pequeños.');
  const extension = file.name.split('.').at(-1).toLowerCase();
  if (!['csv', 'txt', 'xls', 'xlsx'].includes(extension) && file.type !== 'text/plain') {
    throw new Error('Selecciona un extracto Excel (.xls o .xlsx) o CSV.');
  }
  const buffer = await file.arrayBuffer();
  if (extension === 'xls' || extension === 'xlsx') return excelStatementRows(buffer, extension);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { return new TextDecoder('windows-1252').decode(buffer); }
}

export function bankImportColumns(contents) {
  const { columns } = statementRows(contents);
  return { columns, mapping: detectedMapping(columns) };
}

function splitMovementAmount(row, { debit, credit }) {
  const debitValue = row[debit]?.trim(), creditValue = row[credit]?.trim();
  const outgoing = debitValue ? bankAmount(debitValue) : 0n;
  const incoming = creditValue ? bankAmount(creditValue) : 0n;
  if (outgoing === null || incoming === null || incoming < 0n || (outgoing !== 0n && incoming !== 0n)) {
    throw new Error('Indica un abono o un cargo válido por fila.');
  }
  return outgoing > 0n ? -outgoing : outgoing + incoming;
}

function parseBankStatement(contents, today, mapping) {
  const { columns, rows } = statementRows(contents);
  const fields = { ...detectedMapping(columns), ...mapping };
  const signed = fields.amount !== -1;
  const selected = [fields.date, fields.label, ...(signed ? [fields.amount] : [fields.debit, fields.credit]), fields.currency];
  if (selected.some(index => !Number.isInteger(index) || index < -1 || index >= columns.length) ||
      fields.date < 0 || fields.label < 0 || (!signed && fields.debit < 0 && fields.credit < 0)) {
    throw new Error('Selecciona las columnas de fecha, concepto e importe o cargo y abono.');
  }
  const indices = selected.filter(index => index !== -1);
  if (new Set(indices).size !== indices.length) throw new Error('Selecciona una columna distinta para cada dato.');
  if (!['dmy', 'mdy', 'iso'].includes(fields.dateOrder)) throw new Error('Selecciona el formato de fecha del extracto.');
  return rows.map((row, index) => {
    try {
      if (row.length !== columns.length) throw new Error('El número de columnas es incorrecto.');
      const currency = row[fields.currency]?.trim().toUpperCase();
      if (currency && !['EUR', '€'].includes(currency)) throw new Error('Solo se admiten movimientos en euros.');
      return readMovement({ date: row[fields.date], label: row[fields.label],
        amount: signed ? row[fields.amount] : splitMovementAmount(row, fields) }, today, fields.dateOrder);
    } catch (error) {
      throw new Error('Movimiento ' + (index + 1) + '. ' + error.message);
    }
  });
}

function knownRows(session, persisted) {
  return [...new Map([...bankMovements(persisted), ...bankMovements(session)].map(row => [row.id, row])).values()];
}

export function importBankFile(session, contents, { today = todayISO(), persisted, mapping } = {}) {
  try {
    const rows = parseBankStatement(contents, today, mapping), known = knownRows(session, persisted);
    const knownById = new Map(known.map(row => [row.id, movementKey(row)]));
    const occurrences = new Map(), incomingIds = new Set();
    const incoming = rows.map(row => {
      const key = movementKey(row), ordinal = (occurrences.get(key) || 0) + 1;
      const id = statementMovementId(key, ordinal);
      if (incomingIds.has(id) || (knownById.has(id) && knownById.get(id) !== key)) throw new Error('No se pudo identificar un movimiento distinto en el extracto.');
      occurrences.set(key, ordinal);
      incomingIds.add(id);
      return { key, movement: { ...row, id, source: 'csv' } };
    });
    const available = new Map(), movements = [...bankMovements(session)];
    for (const [id, key] of knownById) {
      if (incomingIds.has(id)) continue;
      available.set(key, (available.get(key) || 0) + 1);
    }
    let duplicates = 0;
    for (const { key, movement } of incoming) {
      const remaining = available.get(key) || 0;
      if (knownById.has(movement.id)) duplicates++;
      else if (remaining > 0) {
        available.set(key, remaining - 1);
        duplicates++;
      } else {
        movements.push(movement);
      }
    }
    const added = rows.length - duplicates;
    if (known.length + added > MAX_BANK_MOVEMENTS) throw new Error('Ya se ha alcanzado el límite de movimientos bancarios.');
    return { session: { version: 1, movements }, added, duplicates, rejected: 0 };
  } catch (error) {
    return { session, added: 0, duplicates: 0, rejected: 1, error: error.message };
  }
}

export function addManualBankMovement(session, data, { today = todayISO(), persisted } = {}) {
  try {
    const row = readMovement(data, today), known = knownRows(session, persisted);
    if (known.some(existing => movementKey(existing) === movementKey(row))) throw new Error('Ya hay un movimiento con la misma fecha, concepto e importe.');
    if (known.length >= MAX_BANK_MOVEMENTS) throw new Error('Ya se ha alcanzado el límite de movimientos bancarios.');
    const movement = { ...row, id: statementMovementId(movementKey(row), 1), source: 'manual' };
    if (known.some(existing => existing.id === movement.id)) throw new Error('No se pudo identificar este movimiento bancario.');
    return { session: { version: 1, movements: [...bankMovements(session), movement] }, movement };
  } catch (error) {
    return { session, movement: null, error: error.message };
  }
}

function recordedTargets(state, invoices) {
  const byId = new Map(invoices.map(invoice => [invoice.id, invoice]));
  const targets = (state.payments || []).filter(payment => byId.has(payment.documentId) && payment.amount > 0).map(payment => {
    const invoice = byId.get(payment.documentId), link = { kind: 'receipt', recordId: invoice.id, paymentId: payment.id };
    return {
      ...link, link, id: targetId(link.kind, payment.id), amount: payment.amount, date: payment.date,
      label: payment.reference || invoice.number || 'Cobro registrado',
    };
  });
  for (const expense of state.expenses || []) {
    for (const payment of expenseCashMovements(expense)) {
      if (payment.amount === 0) continue;
      const link = payment.id ? { kind: 'expense-payment', recordId: expense.id, paymentId: payment.id }
        : { kind: 'expense-history', recordId: expense.id };
      targets.push({
        ...link, link, id: targetId(link.kind, expense.id, ...(payment.id ? [payment.id] : [])),
        label: expense.description || expense.supplier || 'Pago registrado', date: payment.date, amount: -payment.amount,
      });
    }
  }
  return targets;
}

function forecastTargets(state, session, today) {
  const eligible = (state.planning?.items || []).filter(item => item.active && item.kind === 'expense'
    && ['operating', 'asset'].includes(item.treatment) && item.amountGross > 0);
  if (!eligible.length) return [];
  const bankDates = knownRows(session, state.bankReconciliation).filter(row => !row.link && row.amount < 0).map(row => row.date);
  const earliest = [...bankDates, today, state.planning.settings?.asOf].filter(validDate).sort()[0];
  const recent = new Date(earliest + 'T00:00:00Z');
  recent.setUTCDate(recent.getUTCDate() - 31);
  const from = recent.toISOString().slice(0, 10);
  const to = [today, state.planning.settings?.horizon].filter(validDate).sort().at(-1);
  const once = eligible.filter(item => item.recurrence === 'once').map(item =>
    ({ ...item, id: targetId(item.id, item.startDate), itemId: item.id, date: item.startDate }));
  const repeating = expandForecast(eligible.filter(item => item.recurrence !== 'once'), { from, to });
  const actuals = bankForecastActuals(state);
  const generated = new Set([...actuals.values()].flatMap(actual => [...actual.expenseIds]));
  const expenses = new Map((state.expenses || []).map(expense => [expense.id, expense]));
  const allocations = new Map(eligible.map(item => [item.id, forecastExpenseAllocation(state, item.id)]));
  return [...once, ...repeating].flatMap(item => {
    const hasExistingExpense = (item.linkedRecordIds || []).some(id => {
      const expense = expenses.get(id);
      if (!expense || generated.has(id)) return false;
      if (item.recurrence === 'once') return true;
      if (item.recurrence === 'yearly') return expense.date.slice(0, 4) === item.date.slice(0, 4);
      if (item.recurrence === 'quarterly') return expense.date.slice(0, 4) === item.date.slice(0, 4)
        && Math.floor((Number(expense.date.slice(5, 7)) - 1) / 3) === Math.floor((Number(item.date.slice(5, 7)) - 1) / 3);
      return expense.date.slice(0, 7) === item.date.slice(0, 7);
    });
    const remaining = cents(item.amountGross) - cents(bankForecastAmount(actuals, item));
    if (hasExistingExpense || remaining <= 0n) return [];
    return [{
      id: targetId('forecast', item.id), kind: 'forecast', recordId: item.itemId, label: item.label,
      date: item.date, recurrence: item.recurrence, amount: euros(-remaining),
      ...allocations.get(item.itemId),
    }];
  });
}

export function bankTargets(state, session, { today = todayISO() } = {}) {
  const evidenceInUse = new Set(bankMovements(state.bankReconciliation).filter(row => row.link).map(row => bankEvidenceKey(row.link)));
  const invoices = (state.documents || []).filter(record => record.kind === 'invoice' && record.status !== 'draft');
  const historical = recordedTargets(state, invoices).filter(target => !evidenceInUse.has(bankEvidenceKey(target.link)));
  const receivables = invoices.map(invoice => ({
    id: targetId('invoice', invoice.id), kind: 'invoice', recordId: invoice.id,
    label: [invoice.number || 'Factura', invoice.title].filter(Boolean).join(' · '),
    date: invoice.dueDate || invoice.date, issueDate: invoice.date, amount: outstanding(invoice, state.payments),
  })).filter(target => target.amount > 0);
  const payables = (state.expenses || []).filter(expense => expense.paymentStatus === 'pending' && expense.kind !== 'credit').map(expense => ({
    id: targetId('expense', expense.id), kind: 'expense', recordId: expense.id,
    label: expense.description || expense.supplier || 'Gasto pendiente', date: expense.dueDate || expense.date,
    amount: -expenseOutstanding(expense, '9999-12-31'),
  })).filter(target => target.amount < 0);
  const newExpense = { id: NEW_BANK_EXPENSE_TARGET, kind: 'new-expense', label: 'Registrar un gasto', amount: null, date: null };
  return [...historical, ...receivables, ...payables, ...forecastTargets(state, session, today), newExpense];
}

export function targetMatchesBankMovement(target, movement) {
  if (target.kind === 'new-expense') return movement.amount < 0;
  if (Math.sign(target.amount) !== Math.sign(movement.amount)) return false;
  if (target.link) return target.amount === movement.amount && target.date === movement.date;
  if (target.kind === 'forecast') return true;
  return Math.abs(movement.amount) <= Math.abs(target.amount) && (!target.issueDate || movement.date >= target.issueDate);
}

function registerReceipt(state, movement, target, today) {
  const payment = { id: crypto.randomUUID(), documentId: target.recordId, amount: movement.amount, date: movement.date, reference: movement.label };
  const payments = [...(state.payments || []), payment];
  const documents = state.documents.map(document => {
    if (document.id !== target.recordId) return document;
    const invoice = { ...document, paymentReviewNeeded: false };
    return invoice.status === 'issued' ? invoice : { ...invoice, status: status(invoice, payments, today) };
  });
  return { state: { ...state, documents, payments }, link: { kind: 'receipt', recordId: target.recordId, paymentId: payment.id } };
}

function registerSupplierPayment(state, movement, target, today, nextDueDate) {
  const id = crypto.randomUUID();
  const expenses = state.expenses.map(expense => expense.id === target.recordId
    ? applySupplierPayment(expense, { id, date: movement.date, amount: -movement.amount, reference: movement.label, nextDueDate }, today)
    : expense);
  return { state: { ...state, expenses }, link: { kind: 'expense-payment', recordId: target.recordId, paymentId: id } };
}

function registerCashExpense(state, movement, target, allocation, { nextDueDate, today }) {
  const forecast = target.kind === 'forecast';
  const description = allocation?.description?.trim() || (forecast ? target.label : movement.label);
  const category = (allocation?.category ?? target.category ?? '').trim();
  const projectId = allocation?.projectId === undefined ? target.projectId : allocation.projectId;
  if (!description || description.length > 2000) throw new Error('Indica una descripción de hasta 2.000 caracteres.');
  if ((!forecast && !category) || category.length > 100 || (category && !expenseCategories(state).some(([value]) => value === category))) {
    throw new Error('Selecciona un epígrafe de gasto.');
  }
  const expenseId = crypto.randomUUID(), id = crypto.randomUUID(), amount = -movement.amount;
  const expense = {
    id: expenseId, kind: 'expense', date: movement.date, description, reference: movement.label,
    ...(category ? { category } : {}),
    base: amount, vatAmount: 0, total: amount, vatReviewNeeded: true, reviewNeeded: true,
    missingReceiptReason: 'Salida confirmada con extracto bancario. Pendiente de justificante del proveedor.',
    paymentStatus: 'paid', paidDate: movement.date, attachments: [],
    cashMovements: [{ id, date: movement.date, amount, reference: movement.label }],
  };
  const next = { ...state, expenses: [...(state.expenses || []), expense] };
  if (projectId) setExpenseProject(next, expenseId, projectId);
  const link = { kind: 'expense-payment', recordId: expenseId, paymentId: id };
  if (!forecast) return { state: next, link };
  const items = state.planning.items.map(item => {
    if (item.id !== target.recordId) return item;
    const linkedRecordIds = [...(item.linkedRecordIds || []), expenseId];
    if (linkedRecordIds.length > 500) throw new Error('La previsión ya tiene el máximo de gastos vinculados.');
    const partial = cents(movement.amount) > cents(target.amount);
    if (!partial || item.recurrence !== 'once' || !nextDueDate) return { ...item, linkedRecordIds };
    if (!validDate(nextDueDate) || nextDueDate <= today || nextDueDate > '2200-12-31') {
      throw new Error('Elige una fecha futura para el importe pendiente.');
    }
    return { ...item, startDate: nextDueDate, endDate: null, linkedRecordIds };
  });
  return {
    state: { ...next, planning: { ...state.planning, items } },
    link: { ...link, forecastId: target.recordId, forecastDate: target.date },
  };
}

export function applyBankMatch(input, session, movementId, selectedTargetId, { today = todayISO(), nextDueDate, expenseAllocation } = {}) {
  try {
    const state = pruneBankMatches(input);
    const persisted = bankMovements(state.bankReconciliation);
    const fromBank = persisted.find(row => row.id === movementId), pending = bankMovements(session).find(row => row.id === movementId);
    if (fromBank && pending && movementKey(fromBank) !== movementKey(pending)) throw new Error('Hay dos movimientos distintos con el mismo identificador.');
    const movement = fromBank || pending;
    if (!movement || movement.link) throw new Error('El movimiento ya no está disponible para conciliar.');
    if (!validDate(movement.date) || movement.date > today) throw new Error('Indica la fecha real del movimiento, sin fechas futuras.');
    const targets = bankTargets(state, session, { today });
    const target = targets.find(candidate => candidate.id === selectedTargetId);
    if (!target || !targetMatchesBankMovement(target, movement)) throw new Error('El movimiento no coincide con la fecha, el signo o el saldo pendiente del registro.');

    // A user picking an invoice or supplier expense can reuse its recorded,
    // still-unmatched exact payment before creating another cash movement.
    const recorded = !target.link && ['invoice', 'expense'].includes(target.kind)
      ? targets.find(candidate => candidate.link && candidate.recordId === target.recordId
        && (target.kind === 'invoice' ? candidate.kind === 'receipt' : candidate.kind !== 'receipt')
        && targetMatchesBankMovement(candidate, movement))
      : null;
    const existing = target.link || recorded?.link;
    const result = existing ? { state, link: existing }
      : target.kind === 'invoice' ? registerReceipt(state, movement, target, today)
      : target.kind === 'expense' ? registerSupplierPayment(state, movement, target, today, nextDueDate)
      : registerCashExpense(state, movement, target, expenseAllocation, { nextDueDate, today });
    const linked = { ...movement, link: result.link };
    const movements = fromBank ? persisted.map(row => row.id === movementId ? linked : row) : [...persisted, linked];
    const next = { ...result.state, bankReconciliation: { version: 1, movements } };
    const errors = bankReconciliationErrors(next, today);
    if (errors.length) throw new Error(errors[0]);
    return { state: next, session: { version: 1, movements: bankMovements(session).filter(row => row.id !== movementId) } };
  } catch (error) {
    return { state: input, session, error: error.message };
  }
}
