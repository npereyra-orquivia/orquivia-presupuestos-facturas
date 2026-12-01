import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultPlanning } from '../src/planning.js';
import { treasuryYears, workspaceTreasuryPage, workspaceTreasuryReport } from '../src/workspace-treasury.js';

const today = '2026-11-25';
const fixture = () => ({ company: { openingBalance: 1000, openingBalanceDate: '2026-10-01' }, documents: [],
  expenses: [], payments: [], taxRecords: [], planning: defaultPlanning({ today }) });
const document = (id, fields = {}) => ({ id, kind: 'invoice', number: id, date: '2026-10-20', status: 'issued',
  dueDate: '2026-12-01', items: [{ quantity: 1, price: 100 }], vat: 21, ...fields });
const expense = (id, fields = {}) => ({ id, description: id, date: '2026-10-03', paidDate: '2026-11-05', paymentStatus: 'paid',
  base: 100, vatAmount: 21, total: 121, vatDeductibleAmount: 21, ...fields });
const month = (report, date) => report.months.find(entry => entry.key === date);

test('treasury groups signed movements, retains partial collections and real opening and closing balances', () => {
  const state = fixture();
  state.documents = [document('PV', { kind: 'quote', status: 'accepted' }), document('FV', { quoteId:'PV', status:'partial' })];
  state.payments = [{ id: 'early', documentId: 'FV', date: '2026-09-15', amount: 25 }, { id: 'part', documentId: 'FV', date: '2026-11-15', amount: 60 }];
  state.expenses = [expense('Impresora', { category: 'Inmovilizado' }),
    expense('Comisión', { category: 'Gastos financieros', base: 20, vatAmount: 0, vatDeductibleAmount: 0, total: 20 })];
  state.taxRecords = [{ id: 'tax', amount: 40, date: '2026-10-12', paidDate: '2026-10-12', model: '303', paymentStatus: 'paid' }];
  const report = workspaceTreasuryReport(state, { today, year: 2026 });
  assert.equal(report.months.length, 12);
  assert.deepEqual(report.opening, { amount: 1000, date: '2026-10-01' });
  assert.equal(month(report, '2026-09').actualBalance, null);
  assert.equal(month(report, '2026-10').actualBalance, 960);
  assert.deepEqual(month(report, '2026-11').actual.map(entry => [entry.group, entry.amount]), [['sales', 60], ['assets', -121], ['financing', -20]]);
  assert.equal(month(report, '2026-11').actualBalance, 879);
  assert.deepEqual(month(report, '2026-12').expected.map(entry => [entry.group, entry.amount]), [['sales', 36]]);
  assert.equal(month(report, '2026-12').expectedBalance, 915);
  assert.deepEqual(report.totals, { receipts: 85, payments: -181, movement: -96 });
});

test('a stale saved scenario and an unconfirmed imported invoice cannot inflate Treasury cash', () => {
  const state = fixture();
  state.planning.settings.asOf = '2026-10-02';
  state.planning.settings.cashBalanceOverride = 123456;
  state.documents = [document('confirmar', { paymentReviewNeeded: true, title: '<script>dato</script>' }), document('vencida', { dueDate: '2026-11-20' })];
  const report = workspaceTreasuryReport(state, { today, year: 2026 });
  assert.equal(month(report, '2026-12').expected.length, 0);
  assert.equal(month(report, '2026-12').expectedBalance, 1000);
  assert.deepEqual(report.review.map(entry => entry.id).sort(), ['confirmar', 'vencida']);
  const markup = workspaceTreasuryPage(state, { today });
  assert.match(markup, /&lt;script&gt;dato/);
  assert.doesNotMatch(markup, /<script>dato/);
  assert.match(markup, /aria-current="date">Nov/);
  assert.match(markup, /data-action="opening-balance"/);
  assert.equal(state.planning.settings.cashBalanceOverride, 123456);
});

test('records without an opening balance show their cash activity and no fabricated saldo', () => {
  const state = fixture();
  state.company = {};
  state.expenses = [expense('Historico', { date: '2024-12-26', paidDate: '2025-01-03' })];
  const { totals, months } = workspaceTreasuryReport(state, { today, year: 2025 });
  assert.deepEqual(treasuryYears(state, today), [2026, 2025, 2024]);
  assert.equal(totals.payments, -121);
  assert.ok(months.every(entry => entry.actualBalance === null && entry.expectedBalance === null));
});
