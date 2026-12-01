import { documentAmounts, todayISO } from './domain.js';
import { cashSummary, expenseCashMovements, expenseTotals } from './expenses.js';
import { profitLossReport, statementCents as cents, statementEuros as euros, statementRecords, statementValidDate } from './profit-loss.js';
import { salesOrganization } from './sales-organization.js';
import { bankMovements } from './workspace-bank-state.js';

const issuedInvoice = document => ['issued', 'overdue', 'partial', 'paid'].includes(document.status);
const newestFirst = (left, right) => right.date.localeCompare(left.date) || String(left.id).localeCompare(String(right.id));
const sum = (records, amount) => euros(records.reduce((total, record) => total + cents(amount(record)), 0n));
const documentLabel = document => [document.number, document.title || document.items?.[0]?.description].filter(Boolean).join(' · ');
const expenseLabel = expense => expense.description || expense.supplier || expense.category || '';

function linkedIds(links, key, projectId) {
  return new Set(links.filter(link => link.projectId === projectId).map(link => link[key]));
}

function activityFor(quotes, invoices, expenses, payments, expensePayments, reconciled) {
  const invoicesById = new Map(invoices.map(invoice => [invoice.id, invoice]));
  const expensesById = new Map(expenses.map(expense => [expense.id, expense]));
  const documentEvents = (documents, recordType, label) => documents.map(document => ({
    date: document.date, label: document.status === 'draft' ? `${label} en borrador` : label,
    description: documentLabel(document), amount: documentAmounts(document).total, recordType, recordId: document.id,
  }));
  return [
    ...documentEvents(quotes, 'quote', 'Presupuesto'),
    ...documentEvents(invoices, 'invoice', 'Factura'),
    ...expenses.map(expense => ({
      date: expense.date, label: expense.kind === 'credit' ? 'Abono de proveedor' : 'Gasto registrado',
      description: expenseLabel(expense), amount: -expenseTotals(expense).total, recordType: 'expense', recordId: expense.id,
    })),
    ...payments.map(payment => ({
      date: payment.date, label: reconciled.receipts.has(payment.id) ? 'Cobro conciliado' : 'Cobro registrado',
      description: documentLabel(invoicesById.get(payment.documentId)),
      amount: payment.amount, recordType: 'invoice', recordId: payment.documentId,
    })),
    ...expensePayments.map(payment => ({
      date: payment.date, label: (payment.id ? reconciled.expensePayments.has(payment.id) : reconciled.historicalExpenses.has(payment.expenseId))
        ? (payment.amount < 0 ? 'Reembolso conciliado' : 'Pago conciliado') : (payment.amount < 0 ? 'Reembolso de proveedor' : 'Pago de proveedor'),
      description: expenseLabel(expensesById.get(payment.expenseId)), amount: -payment.amount,
      recordType: 'expense', recordId: payment.expenseId,
    })),
  ].filter(event => statementValidDate(event.date)).sort((left, right) => right.date.localeCompare(left.date));
}

export function salesProjectRecords(state, projectId, { today = todayISO() } = {}) {
  if (!statementValidDate(today)) throw new Error('Indica una fecha de referencia válida para el proyecto.');
  const organization = salesOrganization(state);
  const project = organization.projects.find(item => item.id === projectId);
  // Use only recorded links. A client can have more than one project.
  const quoteIds = linkedIds(organization.quoteLinks, 'quoteId', project?.id);
  const invoiceIds = linkedIds(organization.invoiceLinks || [], 'invoiceId', project?.id);
  const expenseIds = linkedIds(organization.expenseLinks || [], 'expenseId', project?.id);
  const documents = project ? (state.documents || []).filter(document => document.clientId === project.clientId) : [];
  const quotes = statementRecords(documents.filter(doc => doc.kind === 'quote' && quoteIds.has(doc.id)), 'presupuestos del proyecto').sort(newestFirst);
  const knownQuoteIds = new Set(quotes.map(quote => quote.id));
  const invoices = statementRecords(documents.filter(doc => doc.kind === 'invoice'
    && (doc.quoteId ? knownQuoteIds.has(doc.quoteId) : invoiceIds.has(doc.id))), 'facturas del proyecto').sort(newestFirst);
  const expenses = statementRecords(project ? (state.expenses || []).filter(expense => expenseIds.has(expense.id)) : [], 'gastos del proyecto').sort(newestFirst);
  const bankLinks = bankMovements(state.bankReconciliation).filter(row => row.date <= today && row.link).map(row => row.link);
  const reconciled = {
    receipts: new Set(bankLinks.filter(link => link.kind === 'receipt').map(link => link.paymentId)),
    expensePayments: new Set(bankLinks.filter(link => link.kind === 'expense-payment').map(link => link.paymentId)),
    historicalExpenses: new Set(bankLinks.filter(link => link.kind === 'expense-history').map(link => link.recordId)),
  };
  const issued = invoices.filter(issuedInvoice);
  const issuedIds = new Set(issued.map(invoice => invoice.id));
  const payments = statementRecords((state.payments || []).filter(payment => issuedIds.has(payment.documentId)
    && statementValidDate(payment.date) && payment.date <= today), 'cobros del proyecto').sort(newestFirst);
  const expensePayments = expenses.flatMap(expenseCashMovements).filter(payment => payment.date <= today);
  const postedExpenses = expenses.filter(expense => statementValidDate(expense.date) && expense.date <= today);
  const billedInvoices = issued.filter(invoice => statementValidDate(invoice.date) && invoice.date <= today);
  const cash = cashSummary({ documents: issued, expenses, payments }, today);
  const postedExpenseIds = new Set(postedExpenses.map(expense => expense.id));
  const taxesIncludedInExpenses = (state.taxRecords || []).filter(tax => postedExpenseIds.has(tax.linkedExpenseId));
  const profit = billedInvoices.length
    ? profitLossReport({ documents: billedInvoices, expenses: postedExpenses, taxRecords: taxesIncludedInExpenses }, { from: '0001-01-01', to: today })
    : null;
  const categoryNames = new Map(organization.incomeCategories.map(item => [item.id, item.name]));
  const incomeCategories = new Map(organization.quoteLinks.filter(link => knownQuoteIds.has(link.quoteId) && categoryNames.has(link.incomeCategoryId))
    .map(link => [link.quoteId, categoryNames.get(link.incomeCategoryId)]));
  return {
    quotes, invoices, expenses, payments, incomeCategories, reconciled,
    totals: {
      invoiced: sum(billedInvoices, invoice => documentAmounts(invoice).base),
      billedTotal: sum(billedInvoices, invoice => documentAmounts(invoice).total),
      collected: cash.received, receivable: cash.pendingReceivables, unconfirmedInvoices: cash.unconfirmedInvoices,
      costRecorded: sum(postedExpenses, expense => expenseTotals(expense).total),
      costPaid: cash.paidExpenses, pendingCosts: cash.pendingExpenses,
      expensesWithVATReview: postedExpenses.filter(expense => expense.vatReviewNeeded === true).length,
      margin: profit && !profit.pending.length ? profit.summary.resultBeforePending : null,
      cash: cash.netMovement,
    },
    events: activityFor(quotes, invoices, expenses, payments, expensePayments, reconciled),
  };
}
