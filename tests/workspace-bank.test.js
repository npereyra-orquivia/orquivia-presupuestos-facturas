import assert from 'node:assert/strict';
import test from 'node:test';
import { utils, write } from 'xlsx';
import { status, validateWorkspace } from '../src/domain.js';
import { cashSummary, expenseOutstanding } from '../src/expenses.js';
import { forecastLedger } from '../src/forecast-ledger.js';
import { defaultPlanning } from '../src/planning.js';
import { saveSalesProject, setForecastExpenseAllocation } from '../src/sales-organization.js';
import { salesProjectRecords } from '../src/sales-project-records.js';
import {
  addManualBankMovement, applyBankMatch, bankImportColumns, bankMovements, bankTargets, importBankFile, NEW_BANK_EXPENSE_TARGET,
  readBankStatementFile, targetMatchesBankMovement,
} from '../src/workspace-bank.js';
import { bankForecastActuals, bankReconciliationErrors, pruneBankMatches } from '../src/workspace-bank-state.js';

const today = '2026-12-01', options = { today };
const expenseId = 'cce34701-63da-4706-a2b9-7ab90e050ee5';
const invoice = { kind: 'invoice', id: 'invoice', number: '2026-001', clientId: 'client', status: 'issued',
  date: '2026-11-03', dueDate: '2026-12-15', items: [{ description: 'Felpudos', quantity: 1, price: 100 }] };
const supplierExpense = { kind: 'expense', id: expenseId, date: '2026-11-05', description: 'Proveedor felpudos',
  base: 100, vatAmount: 21, total: 121, paymentStatus: 'pending', dueDate: '2026-11-30' };
const state = () => ({ company: { name: 'Orquivia' }, clients: [{ id: 'client', name: 'Cliente' }],
  documents: [invoice], payments: [], expenses: [] });
const emptySession = () => ({ version: 1, movements: [] });
const manual = (amount, { label = 'Felpudos', date = '2026-11-20', session = emptySession() } = {}) =>
  addManualBankMovement(session, { date, label, amount }, options);
const projectFor = workspace => saveSalesProject(workspace, null, { name: 'Felpudos', clientId: 'client', startDate: '2026-11-01' });

test('CSV import retains the multiplicity of identical rows and rejects invalid imports atomically', () => {
  const csv = '\uFEFFFecha de operación;Concepto;Importe;Moneda\r\n20/11/2026;"Abono; factura 1";"1.200,50";EUR\r\n20/11/2026;"Abono; factura 1";"1.200,50";EUR';
  const first = importBankFile(emptySession(), csv, options);
  assert.equal(first.added, 2);
  assert.equal(first.duplicates, 0);
  assert.equal(bankMovements(first.session)[0].amount, 1200.50);
  assert.notEqual(bankMovements(first.session)[0].id, bankMovements(first.session)[1].id);
  const repeat = importBankFile(emptySession(), csv, { ...options, persisted: first.session });
  assert.equal(repeat.added, 0);
  assert.equal(repeat.duplicates, 2);
  const bad = importBankFile(first.session, 'Fecha,Concepto,Importe\n2026-11-01,Proveedor,-42\n2026-12-02,Otro,5', options);
  assert.match(bad.error, /fechas futuras/);
  assert.equal(bad.session, first.session);
});

function excelFile(rows, extension) {
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, utils.aoa_to_sheet(rows), 'Movimientos');
  return new File([write(workbook, { type: 'array', bookType: extension === 'xls' ? 'biff8' : 'xlsx' })], 'extracto.' + extension);
}

test('reads Caixa Excel headers, operation dates and signed amounts and reuses CSV transaction identities', async () => {
  const rows = [
    [],
    ['Importes expresados en euros'],
    ['Fecha', 'Fecha valor', 'Movimiento', 'Más datos', 'Importe', 'Saldo'],
    [new Date(2026, 10, 20), new Date(2026, 10, 21), 'Felpudos', 'Detalle', 20, 200],
    [],
    ['21/11/2026', '22/11/2026', 'Material', '', -35.50, 164.50],
    ['21/11/2026', '22/11/2026', 'Material', '', -35.50, 129],
  ];
  const expected = importBankFile(emptySession(), 'Fecha;Concepto;Importe\n20/11/2026;Felpudos;20\n21/11/2026;Material;-35,50\n21/11/2026;Material;-35,50', options);
  const settled = applyBankMatch(state(), expected.session, expected.session.movements[0].id, 'invoice:invoice', options);
  assert.ifError(settled.error);
  for (const extension of ['xls', 'xlsx']) {
    const contents = await readBankStatementFile(excelFile(rows, extension));
    const { mapping } = bankImportColumns(contents);
    assert.deepEqual([mapping.date, mapping.label, mapping.amount], [0, 2, 4]);
    const first = importBankFile(emptySession(), contents, options);
    assert.deepEqual(first, expected);
    const repeat = importBankFile(emptySession(), contents, { ...options, persisted: first.session });
    assert.deepEqual([repeat.added, repeat.duplicates, repeat.rejected], [0, 3, 0]);
    const afterMatch = importBankFile(emptySession(), contents, { ...options, persisted: settled.state.bankReconciliation });
    assert.equal(afterMatch.duplicates, 1);
    assert.deepEqual(afterMatch.session.movements, first.session.movements.slice(1));
  }
});

test('rejects invalid Excel files and sheets with more rows than can be imported', async () => {
  await assert.rejects(readBankStatementFile(new File(['Fecha;Concepto;Importe'], 'fake.xls')), /formato Excel válido/);
  const headers = ['Fecha', 'Concepto', 'Importe'];
  const rows = Array.from({ length: 2051 }, () => ['20/11/2026', 'Concepto de prueba', -10]);
  for (const extension of ['xls', 'xlsx']) {
    await assert.rejects(readBankStatementFile(excelFile([headers, ...rows], extension)), /2.000 movimientos/);
  }
});

test('independent uploads cannot replay the same bank row after another session reconciles it', () => {
  const csv = 'Fecha;Concepto;Importe\n20/11/2026;Felpudos;20\n20/11/2026;Felpudos;20';
  const first = importBankFile(emptySession(), csv, options);
  const concurrent = importBankFile(emptySession(), csv, options);
  const [firstRow, secondRow] = bankMovements(first.session);
  assert.deepEqual(bankMovements(first.session), bankMovements(concurrent.session));
  assert.equal(manual(20).movement.id, firstRow.id);

  const settledSecond = applyBankMatch(state(), first.session, secondRow.id, 'invoice:invoice', options);
  assert.equal(settledSecond.error, undefined);
  const repeated = applyBankMatch(settledSecond.state, concurrent.session, secondRow.id, 'invoice:invoice', options);
  assert.match(repeated.error, /disponible/);
  assert.equal(repeated.state, settledSecond.state);
  const reimported = importBankFile(emptySession(), csv, { ...options, persisted: settledSecond.state.bankReconciliation });
  assert.deepEqual(bankMovements(reimported.session), [firstRow]);
  const settledFirst = applyBankMatch(settledSecond.state, reimported.session, firstRow.id, 'invoice:invoice', options);
  assert.equal(settledFirst.error, undefined);
  assert.equal(settledFirst.state.payments.length, 2);
});

test('mapped extracts deduplicate movements already linked in another CSV format', () => {
  const first = importBankFile(emptySession(), 'Fecha;Concepto;Importe\n20/11/2026;Felpudos;20', options);
  const [receipt] = bankMovements(first.session);
  const settled = applyBankMatch(state(), first.session, receipt.id, 'invoice:invoice', options);
  assert.equal(settled.error, undefined);
  const csv = 'DATE POSTED,MEMO,OUT,IN,DIVISA\r\n11/20/2026,  FELPUDOS ,,20,EUR\r\n11/21/2026,"Compra, tienda",35.50,,EUR';
  const { columns, mapping: inferred } = bankImportColumns(csv);
  assert.deepEqual(columns, ['DATE POSTED', 'MEMO', 'OUT', 'IN', 'DIVISA']);
  assert.equal(inferred.label, 1);
  assert.equal(inferred.currency, 4);
  const mapping = { ...inferred, date: 0, debit: 2, credit: 3, dateOrder: 'mdy' };
  const persisted = settled.state.bankReconciliation;
  const result = importBankFile(emptySession(), csv, { ...options, persisted, mapping });
  assert.equal(result.duplicates, 1);
  assert.deepEqual(bankMovements(result.session).map(({ date, label, amount }) => ({ date, label, amount })),
    [{ date: '2026-11-21', label: 'Compra, tienda', amount: -35.50 }]);
  const repeat = importBankFile(emptySession(), csv, { ...options, persisted: { movements: [...persisted.movements, ...result.session.movements] }, mapping });
  assert.equal(repeat.duplicates, 2);
  assert.equal(repeat.added, 0);
  assert.equal(persisted.movements[0].link.paymentId, settled.state.payments[0].id);
});

test('accepts split charges and receipts and refuses ambiguous columns or amounts', () => {
  const csv = 'sep=;\r\nFecha;Concepto;Cargos;Abonos;Moneda\r\n20/11/2026;Proveedor;25,70;0;EUR\r\n19/11/2026;Cliente;;20;EUR';
  assert.deepEqual(bankMovements(importBankFile(emptySession(), csv, options).session).map(row => row.amount), [-25.70, 20]);
  const ambiguous = importBankFile(emptySession(), csv, { ...options, mapping: { debit: 3 } });
  assert.match(ambiguous.error, /distinta/);
  const invalid = importBankFile(emptySession(), csv.replace('25,70;0', '25,70;30'), options);
  assert.match(invalid.error, /abono o un cargo/);
  const currencies = importBankFile(emptySession(), csv.replace('EUR', 'GBP'), options);
  assert.match(currencies.error, /euros/);
});

test('receipt reuses exact historical evidence once and a later partial reduces the open invoice', () => {
  const before = state();
  before.payments = [{ id: 'recorded', documentId: invoice.id, date: '2026-11-20', amount: 40 }];
  const recorded = manual(40);
  const duplicate = applyBankMatch(before, recorded.session, recorded.movement.id, 'invoice:invoice', options);
  assert.equal(duplicate.error, undefined);
  assert.equal(duplicate.state.payments.length, 1);
  assert.equal(duplicate.state.bankReconciliation.movements[0].link.paymentId, 'recorded');
  assert.deepEqual(bankReconciliationErrors(duplicate.state), []);
  assert.equal(bankTargets(duplicate.state, duplicate.session, options).some(target => target.id === 'receipt:recorded'), false);

  const later = manual(20, { label: 'Transferencia adicional', date: '2026-11-29' });
  const partial = applyBankMatch(duplicate.state, later.session, later.movement.id, 'invoice:invoice', options);
  assert.equal(partial.error, undefined);
  assert.equal(partial.state.payments.length, 2);
  assert.equal(status(partial.state.documents[0], partial.state.payments, today), 'partial');
  assert.equal(bankTargets(partial.state, emptySession(), options).find(target => target.id === 'invoice:invoice').amount, 40);
  assert.deepEqual(validateWorkspace(partial.state, today), []);
});

test('supplier partial preserves the original schedule, records only paid cash and rejects overpayment', () => {
  const before = { ...state(), expenses: [supplierExpense] };
  const first = manual(-45);
  const settled = applyBankMatch(before, first.session, first.movement.id, 'expense:' + expenseId, { ...options, nextDueDate: '2027-01-05' });
  assert.equal(settled.error, undefined);
  const expense = settled.state.expenses[0];
  assert.equal(expense.paymentStatus, 'pending');
  assert.equal(expense.originalDueDate, '2026-11-30');
  assert.equal(expense.dueDate, '2027-01-05');
  assert.equal(expenseOutstanding(expense, today), 76);
  assert.equal(expense.cashMovements[0].amount, 45);
  assert.deepEqual(validateWorkspace(settled.state, today), []);

  const tooMuch = manual(-77, { date: '2026-11-27' });
  const invalid = applyBankMatch(settled.state, tooMuch.session, tooMuch.movement.id, 'expense:' + expenseId, options);
  assert.match(invalid.error, /saldo pendiente/);
  assert.equal(invalid.state, settled.state);
  const rest = manual(-76, { date: '2026-11-27' });
  const paid = applyBankMatch(settled.state, rest.session, rest.movement.id, 'expense:' + expenseId, options);
  assert.equal(paid.error, undefined);
  assert.equal(paid.state.expenses[0].paymentStatus, 'paid');
  assert.equal(paid.state.expenses[0].paidDate, '2026-11-27');
  assert.equal(cashSummary(paid.state, today).paidExpenses, 121);
  assert.deepEqual(validateWorkspace(paid.state, today), []);
});

test('partial forecast appears as cash on its real date and leaves the rest on its planned month', () => {
  const before = state();
  before.planning = defaultPlanning({ today });
  before.planning.items.push({ id: 'forecast', label: 'Compra de material', kind: 'expense', treatment: 'operating',
    vatRate: 21, vatDeductible: true, amountGross: 121, recurrence: 'once', startDate: '2026-12-12',
    endDate: null, active: true, linkedRecordIds: [] });
  const pending = manual(-50);
  const target = bankTargets(before, pending.session, options).find(row => row.kind === 'forecast');
  const match = applyBankMatch(before, pending.session, pending.movement.id, target.id, options);
  assert.equal(match.error, undefined);
  const expense = match.state.expenses[0];
  assert.equal(expense.date, '2026-11-20');
  assert.equal(expense.total, 50);
  assert.equal(expense.vatAmount, 0);
  assert.equal(expense.vatReviewNeeded, true);
  assert.equal(match.state.planning.items[0].amountGross, 121);
  assert.deepEqual(match.state.planning.items[0].linkedRecordIds, [expense.id]);
  assert.deepEqual(bankForecastActuals(match.state).get('forecast:2026-12-12'), { amount: 50, expenseIds: new Set([expense.id]) });
  assert.equal(bankTargets(match.state, match.session, options).find(row => row.kind === 'forecast').amount, -71);
  const row = forecastLedger(match.state, undefined, options).rows.find(record => record.itemId === 'forecast');
  assert.equal(row.months['2026-11'].actual, -50);
  assert.equal(row.months['2026-12'].expected, -71);
  assert.deepEqual(validateWorkspace(match.state, today), []);
});

test('a one-off forecast moves only its outstanding balance when the payment date changes', () => {
  const before = state();
  before.planning = defaultPlanning({ today });
  before.planning.settings.horizon = '2027-01-31';
  before.planning.items.push({ id: 'forecast', label: 'Compra de material', kind: 'expense', treatment: 'operating',
    vatRate: null, vatDeductible: false, amountGross: 121, recurrence: 'once', startDate: '2026-12-12',
    endDate: null, active: true, linkedRecordIds: [] });
  const first = manual(-50);
  const target = bankTargets(before, first.session, options).find(row => row.kind === 'forecast');
  const match = applyBankMatch(before, first.session, first.movement.id, target.id, { ...options, nextDueDate: '2027-01-12' });
  assert.equal(match.error, undefined);
  assert.equal(match.state.bankReconciliation.movements[0].link.forecastDate, '2026-12-12');
  assert.deepEqual(validateWorkspace(match.state, today), []);

  const original = forecastLedger(match.state, undefined, { ...options, year: 2026 }).rows.find(row => row.itemId === 'forecast');
  const next = forecastLedger(match.state, undefined, { ...options, year: 2027 }).rows.find(row => row.itemId === 'forecast');
  assert.equal(original.months['2026-11'].actual, -50);
  assert.equal(original.months['2026-12'].expected, 0);
  assert.equal(next.months['2027-01'].expected, -71);

  const last = manual(-80, { label: 'Liquidación de material' });
  const reprogrammed = bankTargets(match.state, last.session, options).find(row => row.kind === 'forecast');
  assert.equal(reprogrammed.amount, -71);
  const paid = applyBankMatch(match.state, last.session, last.movement.id, reprogrammed.id, options);
  assert.equal(paid.error, undefined);
  assert.equal(cashSummary(paid.state, today).paidExpenses, 130);
  assert.equal(bankTargets(paid.state, paid.session, options).some(row => row.kind === 'forecast'), false);
  assert.deepEqual(validateWorkspace(paid.state, today), []);
});

test('a debit can create a categorized company or project expense without an existing forecast', () => {
  const before = state(), project = projectFor(before);
  const pending = manual(-75, { label: 'Compra de herramientas' });
  const target = bankTargets(before, pending.session, options).find(row => row.id === NEW_BANK_EXPENSE_TARGET);
  assert.equal(targetMatchesBankMovement(target, pending.movement), true);
  assert.equal(targetMatchesBankMovement(target, { ...pending.movement, amount: 75 }), false);
  const withoutCategory = applyBankMatch(before, pending.session, pending.movement.id, target.id, options);
  assert.match(withoutCategory.error, /epígrafe/);
  const wrongProject = applyBankMatch(before, pending.session, pending.movement.id, target.id,
    { ...options, expenseAllocation: { category: 'Material', projectId: 'missing' } });
  assert.match(wrongProject.error, /proyecto/i);
  assert.equal(wrongProject.state, before);
  assert.deepEqual(before.expenses, []);

  const applied = applyBankMatch(before, pending.session, pending.movement.id, target.id,
    { ...options, expenseAllocation: { category: 'Material', projectId: project.id } });
  assert.equal(applied.error, undefined);
  const expense = applied.state.expenses[0];
  assert.equal(expense.description, 'Compra de herramientas');
  assert.equal(expense.category, 'Material');
  assert.equal(expense.paidDate, '2026-11-20');
  assert.equal(expense.total, 75);
  assert.equal(expense.vatReviewNeeded, true);
  assert.equal(applied.state.bankReconciliation.movements[0].link.recordId, expense.id);
  assert.equal(applied.state.bankReconciliation.movements[0].link.forecastId, undefined);
  assert.equal(salesProjectRecords(applied.state, project.id, options).totals.costPaid, 75);
  assert.equal(cashSummary(applied.state, today).paidExpenses, 75);
  assert.deepEqual(validateWorkspace(applied.state, today), []);

  const generic = manual(-10, { label: 'Estacionamiento' });
  const company = applyBankMatch(applied.state, generic.session, generic.movement.id, target.id,
    { ...options, expenseAllocation: { description: 'Estacionamiento de empresa', category: 'Transporte' } });
  assert.equal(company.error, undefined);
  assert.equal(company.state.expenses.at(-1).description, 'Estacionamiento de empresa');
  assert.equal(company.state.salesOrganization.expenseLinks.length, 1);
});

test('forecast reconciliation inherits the category and project and accepts an explicit allocation change', () => {
  const before = state(), project = projectFor(before);
  before.planning = defaultPlanning({ today });
  before.planning.items.push({ id: 'forecast', label: 'Compra de material', kind: 'expense', treatment: 'operating',
    vatRate: null, vatDeductible: false, amountGross: 121, recurrence: 'once', startDate: '2026-12-12',
    endDate: null, active: true, linkedRecordIds: [] });
  setForecastExpenseAllocation(before, 'forecast', { category: 'Material', projectId: project.id });
  const first = manual(-50);
  const target = bankTargets(before, first.session, options).find(row => row.kind === 'forecast');
  assert.equal(target.category, 'Material');
  assert.equal(target.projectId, project.id);
  const settled = applyBankMatch(before, first.session, first.movement.id, target.id, options);
  assert.equal(settled.error, undefined);
  assert.equal(settled.state.expenses[0].category, 'Material');
  assert.equal(salesProjectRecords(settled.state, project.id, options).totals.costPaid, 50);

  const second = manual(-71);
  const updated = applyBankMatch(settled.state, second.session, second.movement.id, target.id,
    { ...options, expenseAllocation: { category: 'Servicios', projectId: '' } });
  assert.equal(updated.error, undefined);
  assert.equal(updated.state.expenses[1].category, 'Servicios');
  assert.equal(updated.state.salesOrganization.expenseLinks.length, 1);
  assert.equal(updated.state.salesOrganization.forecastExpenseLinks[0].projectId, project.id);
  assert.deepEqual(validateWorkspace(updated.state, today), []);
});

test('when the original expense payment changes the bank line can be matched again without losing its ID', () => {
  const before = { ...state(), expenses: [{ ...supplierExpense, paymentStatus: 'paid', paidDate: '2026-11-20' }] };
  const pending = manual(-121);
  const historical = bankTargets(before, pending.session, options).find(target => target.kind === 'expense-history');
  assert.equal(targetMatchesBankMovement(historical, { ...pending.movement, date: '2026-11-21' }), false);
  const applied = applyBankMatch(before, pending.session, pending.movement.id, historical.id, options);
  assert.equal(applied.error, undefined);
  assert.equal(applied.state.expenses[0], before.expenses[0]);
  const changed = pruneBankMatches({ ...applied.state, expenses: [supplierExpense] });
  assert.deepEqual(changed.bankReconciliation.movements[0], pending.movement);
  const matched = applyBankMatch(changed, emptySession(), pending.movement.id, 'expense:' + expenseId, options);
  assert.equal(matched.error, undefined);
  assert.equal(matched.state.bankReconciliation.movements.length, 1);
  assert.equal(matched.state.bankReconciliation.movements[0].id, pending.movement.id);
});

test('restoring a snapshot rejects impossible and future dates even for unmatched bank rows', () => {
  const pending = manual(20).movement;
  for (const date of ['0000-11-20', '2026-11-31', '2026-12-02']) {
    const workspace = { ...state(), bankReconciliation: { version: 1, movements: [{ ...pending, date }] } };
    assert.match(validateWorkspace(workspace, today)[0], /movimiento bancario/);
  }
});
