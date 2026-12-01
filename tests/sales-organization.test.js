import assert from 'node:assert/strict';
import test from 'node:test';
import { validateCloudState } from '../src/backend.js';
import { demoState } from '../src/demo.js';
import { compareWorkspaceEdits } from '../src/history-ui.js';
import { salesOrganization, saveSalesProject, setQuoteOrganization } from '../src/sales-organization.js';
import { prepareRestore } from '../src/security.js';
import { parseViewRoute, viewRouteHash } from '../src/view-state.js';

const dates = { startDate: '2026-10-01', endDate: '2026-11-30' };
const findQuote = state => state.documents.find(document => document.kind === 'quote');

test('links a budget to a saved client project and creates an income heading in the same workspace save', () => {
  const state = demoState();
  const quote = findQuote(state);
  const original = structuredClone(quote);
  const project = saveSalesProject(state, undefined, { ...dates, name: 'Felpudos', clientId: quote.clientId });
  setQuoteOrganization(state, quote.id, { projectId: project.id, newIncomeCategoryName: 'Instalaciones' });
  const { incomeCategories, quoteLinks } = salesOrganization(state);
  assert.deepEqual(quoteLinks, [{ quoteId: quote.id, projectId: project.id, incomeCategoryId: incomeCategories[0].id }]);
  assert.deepEqual(quote, original);
  assert.deepEqual(validateCloudState(state).salesOrganization, state.salesOrganization);
  const restored = prepareRestore(JSON.stringify({ version: 1, state }));
  assert.deepEqual(restored.salesOrganization, state.salesOrganization);
  assert.deepEqual(restored.documents, state.documents);
});

test('legacy copies load and only unlinking the deleted quote preserves projects and income headings', () => {
  const state = demoState();
  assert.equal(Object.hasOwn(prepareRestore(state), 'salesOrganization'), false);
  const quote = findQuote(state);
  const project = saveSalesProject(state, undefined, { ...dates, name: 'Felpudos', clientId: quote.clientId });
  setQuoteOrganization(state, quote.id, { projectId: project.id, newIncomeCategoryName: 'Instalaciones' });
  state.documents = state.documents.filter(doc => doc.id !== quote.id);
  setQuoteOrganization(state, quote.id, null);
  const sidecar = prepareRestore(state).salesOrganization;
  assert.equal(sidecar.projects[0].id, project.id);
  assert.equal(sidecar.incomeCategories.length, 1);
  assert.deepEqual(sidecar.quoteLinks, []);
});

test('blocks mismatched client/project and nonexistent epigraphs without changing existing organization', () => {
  const state = demoState();
  const quote = findQuote(state);
  const client = state.clients.find(item => item.id !== quote.clientId);
  const project = saveSalesProject(state, undefined, { ...dates, name: 'Proyecto de otro cliente', clientId: client.id });
  const before = structuredClone(state.salesOrganization);
  assert.throws(() => setQuoteOrganization(state, quote.id, { projectId: project.id }), /no le corresponde/);
  assert.throws(() => setQuoteOrganization(state, quote.id, { incomeCategoryId: 'missing' }), /no le corresponde/);
  assert.throws(() => saveSalesProject(state, undefined, { ...dates, name: 'Sin cliente', clientId: 'missing' }), /cliente existente/);
  assert.deepEqual(state.salesOrganization, before);
});

test('includes sales organization in conflicts and restores the projects route', () => {
  const base = demoState();
  const draft = structuredClone(base);
  const quote = findQuote(draft);
  const project = saveSalesProject(draft, undefined, { ...dates, name: 'Felpudos', clientId: quote.clientId });
  setQuoteOrganization(draft, quote.id, { projectId: project.id, newIncomeCategoryName: 'Instalaciones' });
  const rows = compareWorkspaceEdits(base, draft, base);
  assert.equal(rows.filter(row => row.entityType === 'salesOrganization').length, 3);
  assert.deepEqual(parseViewRoute({ hash: viewRouteHash({ page: 'projects' }) }), { page: 'projects' });
});
