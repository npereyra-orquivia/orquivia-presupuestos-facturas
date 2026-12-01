import assert from 'node:assert/strict';
import test from 'node:test';
import { salesProjectRecords } from '../src/sales-project-records.js';

const today = '2026-12-01';
const project = { id: 'principal', clientId: 'cliente', name: 'Felpudos', startDate: '2026-10-01' };
const otherProject = { ...project, id: 'otro', name: 'Planimetría' };
const document = (id, fields = {}) => ({ id, kind: 'invoice', number: id.toUpperCase(), clientId: project.clientId,
  date: '2026-10-09', dueDate: '2026-12-05', status: 'issued', items: [{ description: 'Material', quantity: 1, price: 100 }], vat: 21, ...fields });
const expense = (id, fields = {}) => ({ id, category: 'Material', description: id, date: '2026-10-14', paymentStatus: 'paid',
  base: 20, vatAmount: 4.20, vatDeductibleAmount: 4.20, total: 24.20, paidDate: '2026-10-16', attachments: [{}], ...fields });
const payment = (id, documentId, amount, date = '2026-10-17') => ({ id, documentId, amount, date });
const invoiceLink = id => ({ invoiceId: id, projectId: project.id });
const expenseLink = id => ({ expenseId: id, projectId: project.id });
const fixture = () => ({ company: { openingBalance: 300, openingBalanceDate: '2026-10-01' }, documents: [], payments: [], expenses: [],
  salesOrganization: { version: 1, projects: [project, otherProject], incomeCategories: [{ id: 'service', name: 'Instalaciones' }],
    quoteLinks: [], invoiceLinks: [], expenseLinks: [] } });

test('projects show only exact recorded links, and a converted invoice follows its quote', () => {
  const state = fixture();
  state.documents = [
    document('q1', { kind: 'quote', status: 'accepted' }), document('q2', { kind: 'quote', status: 'ready' }),
    document('f1', { quoteId: 'q1' }), document('f2', { quoteId: 'q2' }),
    document('independent'), document('unlinked'),
    document('wrong-client', { clientId: 'another' }),
  ];
  state.documents.push(state.documents[2]);
  state.salesOrganization.quoteLinks = [
    { quoteId: 'q1', incomeCategoryId: 'service', projectId: project.id }, { quoteId: 'q2', projectId: otherProject.id },
  ];
  state.salesOrganization.invoiceLinks = [invoiceLink('independent'), invoiceLink('f1'), invoiceLink('f2'), invoiceLink('wrong-client')];
  state.expenses = [expense('linked'), expense('unlinked')];
  state.salesOrganization.expenseLinks = [expenseLink('linked')];
  const records = salesProjectRecords(state, project.id, { today });
  assert.deepEqual(records.quotes.map(record => record.id), ['q1']);
  assert.deepEqual(records.invoices.map(record => record.id), ['f1', 'independent']);
  assert.deepEqual(records.expenses.map(record => record.id), ['linked']);
  assert.equal(records.incomeCategories.get('q1'), 'Instalaciones');
  assert.equal(salesProjectRecords(state, otherProject.id, { today }).invoices[0].id, 'f2');
  assert.equal(salesProjectRecords(state, 'inexistente', { today }).events.length, 0);
});

test('computes accrual and cash separately with exact cents, returns and collection review', () => {
  const state = fixture();
  state.documents = [
    document('f1', { withholding: 15 }),
    document('f2', { items: [{ quantity: 1, price: 50 }] }),
    document('review', { paymentReviewNeeded: true, items: [{ quantity: 1, price: 80 }] }),
    document('draft', { status: 'draft' }),
  ];
  state.salesOrganization.invoiceLinks = state.documents.map(doc => invoiceLink(doc.id));
  state.expenses = [
    expense('Felpudos', { cashMovements: [
      { date: '2026-10-15', amount: 30 }, { date: '2026-10-18', amount: -5.80 },
    ] }),
    expense('Abono felpudos', { kind: 'credit', base: -5, vatAmount: -1.05, vatDeductibleAmount: -1.05, total: -6.05 }),
  ];
  state.salesOrganization.expenseLinks = state.expenses.map(record => expenseLink(record.id));
  const received = payment('historical', 'f1', 40);
  state.payments = [received, received, payment('future', 'f2', 10, '2026-12-02'), payment('unrelated', 'draft', 120)];
  const { totals, events, payments } = salesProjectRecords(state, project.id, { today });
  assert.deepEqual(totals, {
    invoiced: 230, billedTotal: 263.3, collected: 40, receivable: 126.5, unconfirmedInvoices: 1,
    costRecorded: 18.15, costPaid: 18.15, pendingCosts: 0, expensesWithVATReview: 0,
    margin: 215, cash: 21.85,
  });
  assert.deepEqual(payments, [received]);
  assert.ok(events.every((event, index) => !index || event.date <= events[index - 1].date));
  const refund = events.find(event => event.date === '2026-10-18');
  assert.deepEqual(refund, { date: '2026-10-18', label: 'Reembolso de proveedor', description: 'Felpudos',
    amount: 5.80, recordType: 'expense', recordId: 'Felpudos' });
  assert.ok(events.some(event => event.label === 'Cobro registrado' && event.recordId === 'f1'));
});

test('shows the recorded margin without expenses and withholds it for costs under VAT review', () => {
  const state = fixture();
  state.documents = [document('f1')];
  state.salesOrganization.invoiceLinks = [invoiceLink('f1')];
  assert.equal(salesProjectRecords(state, project.id, { today }).totals.margin, 100);
  state.expenses = [expense('justificante pendiente', { vatReviewNeeded: true, paidDate: '2026-12-02' })];
  state.salesOrganization.expenseLinks = state.expenses.map(record => expenseLink(record.id));
  const { totals } = salesProjectRecords(state, project.id, { today });
  assert.equal(totals.costRecorded, 24.20);
  assert.equal(totals.expensesWithVATReview, 1);
  assert.equal(totals.pendingCosts, 24.20);
  assert.equal(totals.costPaid, 0);
  assert.equal(totals.margin, null);
});
