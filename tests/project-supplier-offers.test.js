import assert from 'node:assert/strict';
import test from 'node:test';
import { demoState, emptyState } from '../src/demo.js';
import { defaultPlanning } from '../src/planning.js';
import {
  linkSupplierOfferForecast, projectSupplierOffers, projectSupplierTags, saveProjectSupplierOffer, saveProjectSupplierTag,
  supplierOfferForecast, supplierOffersErrors,
} from '../src/project-supplier-offers.js';
import { saveSalesProject, setForecastExpenseAllocation } from '../src/sales-organization.js';
import { prepareRestore } from '../src/security.js';

const today = '2026-12-01';
const context = { today };
const values = {
  supplier: ' Suministros Norte ',
  contact: ' Carmen ',
  date: '2026-11-29',
  amount: '1250,50',
  fulfillment: 'pickup',
  expectedDate: '2026-12-04',
  status: 'received',
  summary: ' Felpudos a medida con entrega en dos días. ',
  requirements: 'Confirmar medidas.\r\nRecogida antes de las 17:00.',
};

function fixture() {
  const state = demoState();
  const clientId = state.clients[0].id;
  const felpudos = saveSalesProject(state, undefined, { name: 'Felpudos', clientId, startDate: '2026-11-01' });
  const elaboration = saveSalesProject(state, undefined, { name: 'Proyecto B', clientId, startDate: '2026-11-01' });
  return { state, felpudos, elaboration };
}

test('stores dated supplier alternatives independently per project without posting a cost', () => {
  const { state, felpudos, elaboration } = fixture();
  const previous = structuredClone(state);
  assert.deepEqual(supplierOffersErrors(state, today), []);
  const offer = saveProjectSupplierOffer(state, felpudos.id, '', values, context);
  const later = saveProjectSupplierOffer(state, felpudos.id, '', {
    supplier: 'Otra tienda', status: 'selected', date: today, amount: 0,
  }, context);
  saveProjectSupplierOffer(state, elaboration.id, '', { supplier: 'Proveedor por confirmar' }, context);

  assert.deepEqual(projectSupplierOffers(state, felpudos.id).map(row => row.id), [later.id, offer.id]);
  assert.deepEqual(projectSupplierOffers(state, elaboration.id).map(row => row.amount), [null]);
  assert.deepEqual(projectSupplierOffers(state, 'no existe'), []);
  assert.equal(offer.supplier, 'Suministros Norte');
  assert.equal(offer.contact, 'Carmen');
  assert.equal(offer.amount, 1250.50);
  assert.equal(offer.requirements, 'Confirmar medidas.\nRecogida antes de las 17:00.');
  assert.equal(later.amount, 0);
  assert.deepEqual(supplierOffersErrors(state, today), []);
  const { supplierOffers, ...otherState } = state;
  assert.equal(supplierOffers.version, 1);
  assert.deepEqual(otherState, previous);
});

test('rejects invalid or cross-project changes atomically and invalid portable records', () => {
  const { state, felpudos, elaboration } = fixture();
  const saved = saveProjectSupplierOffer(state, felpudos.id, '', values, context);
  const previous = structuredClone(state);
  assert.throws(() => saveProjectSupplierOffer(state, elaboration.id, saved.id, values, context), /ya no está disponible/);
  assert.throws(() => saveProjectSupplierOffer(state, 'no existe', '', values, context), /proyecto existente/);
  assert.throws(() => saveProjectSupplierOffer(state, felpudos.id, saved.id, { ...values, amount: '1,234' }, context), /importe/);
  assert.throws(() => saveProjectSupplierOffer(state, felpudos.id, saved.id, { ...values, supplier: '   ' }, context), /proveedor/);
  assert.throws(() => saveProjectSupplierOffer(state, felpudos.id, saved.id, { ...values, date: '2026-12-02' }, context), /fecha/);
  assert.throws(() => saveProjectSupplierOffer(state, felpudos.id, saved.id, { ...values, date: '2026-11-31' }, context), /fecha/);
  assert.throws(() => saveProjectSupplierOffer(state, felpudos.id, saved.id, { ...values, requirements: '📎'.repeat(2001) }, context), /2.000/);
  assert.deepEqual(state, previous);

  const duplicate = { ...state, supplierOffers: { version: 1, offers: [saved, saved] } };
  assert.match(supplierOffersErrors(duplicate, today)[0], /duplicada/);
  const unknownField = { ...state, supplierOffers: { version: 1, offers: [{ ...saved, attachment: 'no se admite' }] } };
  assert.match(supplierOffersErrors(unknownField, today)[0], /incompatible/);
});

test('links a saved one-off forecast to its offer and preserves notes if the forecast disappears', () => {
  const { state, felpudos, elaboration } = fixture();
  const offer = saveProjectSupplierOffer(state, felpudos.id, '', values, context);
  const alternative = saveProjectSupplierOffer(state, felpudos.id, '', { supplier: 'Otro proveedor' }, context);
  state.planning = defaultPlanning({ today });
  const template = {
    label: 'Compra de felpudos', amountGross: 1250.50, kind: 'expense', treatment: 'operating',
    vatRate: null, vatDeductible: false, recurrence: 'once', startDate: '2026-12-04',
    endDate: null, active: true, linkedRecordIds: [],
  };
  const forecast = { ...template, id: 'foreseen' };
  const second = { ...template, id: 'second' };
  const other = { ...template, id: 'other' };
  state.planning.items = [forecast, second, other];
  setForecastExpenseAllocation(state, forecast.id, { projectId: felpudos.id });
  setForecastExpenseAllocation(state, second.id, { projectId: felpudos.id });
  setForecastExpenseAllocation(state, other.id, { projectId: elaboration.id });

  assert.throws(() => linkSupplierOfferForecast(state, offer.id, other.id), /mismo proyecto/);
  const linked = linkSupplierOfferForecast(state, offer.id, forecast.id);
  assert.equal(supplierOfferForecast(state, linked), forecast);
  assert.equal(linkSupplierOfferForecast(state, offer.id, forecast.id), linked);
  assert.throws(() => linkSupplierOfferForecast(state, offer.id, second.id), /Ya hay/);
  assert.throws(() => linkSupplierOfferForecast(state, alternative.id, forecast.id), /Ya hay/);
  assert.equal(linked.status, offer.status);
  const edited = saveProjectSupplierOffer(state, felpudos.id, offer.id, { ...values, summary: 'Medidas confirmadas.' }, context);
  assert.equal(edited.forecastId, forecast.id);

  state.planning.items = [second, other];
  assert.deepEqual(supplierOffersErrors(state, today), []);
  assert.equal(supplierOfferForecast(state, edited), undefined);
  assert.equal(linkSupplierOfferForecast(state, offer.id, second.id).forecastId, second.id);
});

test('portable copies retain multiline supplier notes and accept legacy workspaces without offers', () => {
  const state = emptyState();
  state.clients.push({ id: 'client', name: 'Cliente' });
  const project = saveSalesProject(state, undefined, { name: 'Felpudos', clientId: 'client', startDate: '2026-11-01' });
  assert.equal(Object.hasOwn(prepareRestore(state, context), 'supplierOffers'), false);
  const offer = saveProjectSupplierOffer(state, project.id, '', values, context);

  const copy = prepareRestore(JSON.stringify({ version: 1, state }), context);
  assert.deepEqual(projectSupplierOffers(copy, project.id), [offer]);
  copy.supplierOffers.offers[0].projectId = 'otro';
  assert.throws(() => prepareRestore(copy, context), /proyecto existente/);
});

test('stores reusable, distinct tags in each project and includes them in portable copies', () => {
  const { state, felpudos, elaboration } = fixture();
  const material = saveProjectSupplierTag(state, felpudos.id, ' Material ');
  const transports = saveProjectSupplierTag(state, felpudos.id, 'Transpórte');
  const lamps = saveProjectSupplierTag(state, felpudos.id, 'Lámparas');
  const otherMaterial = saveProjectSupplierTag(state, elaboration.id, 'MATERIAL');
  assert.notEqual(material.id, otherMaterial.id);
  assert.deepEqual(state.supplierOffers.offers, []);
  assert.deepEqual(projectSupplierTags(state, felpudos.id), [lamps, material, transports]);
  assert.deepEqual(projectSupplierTags(state, elaboration.id), [otherMaterial]);
  assert.throws(() => saveProjectSupplierTag(state, felpudos.id, ' transPorte '), /ese nombre/);
  assert.throws(() => saveProjectSupplierTag(state, felpudos.id, ' '), /1 a 48/);
  assert.throws(() => saveProjectSupplierTag(state, felpudos.id, 'x'.repeat(49)), /1 a 48/);
  assert.throws(() => saveProjectSupplierTag(state, 'otro', 'Otros'), /no válida/);
  const copy = prepareRestore(JSON.stringify({ version: 1, state }), context);
  assert.deepEqual(copy.supplierOffers, state.supplierOffers);
});

test('can assign existing tags and create one inline without changing the saved forecast', () => {
  const { state, felpudos } = fixture();
  const material = saveProjectSupplierTag(state, felpudos.id, 'Material');
  const offer = saveProjectSupplierOffer(state, felpudos.id, '', { ...values, tagIds: [material.id], newTag: 'Recogida' }, context);
  const pickup = projectSupplierTags(state, felpudos.id).find(tag => tag.name === 'Recogida');
  assert.deepEqual(offer.tagIds, [material.id, pickup.id]);
  const forecast = {
    id: 'presupuesto-previsto', label: 'Compra de felpudos', amountGross: 1250.50, kind: 'expense', treatment: 'operating',
    vatRate: null, vatDeductible: false, recurrence: 'once', startDate: '2026-12-04',
    endDate: null, active: true, linkedRecordIds: [],
  };
  state.planning = { ...defaultPlanning({ today }), items: [forecast] };
  setForecastExpenseAllocation(state, forecast.id, { projectId: felpudos.id });
  linkSupplierOfferForecast(state, offer.id, forecast.id);
  const edited = saveProjectSupplierOffer(state, felpudos.id, offer.id, { ...values, newTag: ' recogída ' }, context);
  assert.equal(edited.forecastId, forecast.id);
  assert.deepEqual(edited.tagIds, [material.id, pickup.id]);
  assert.equal(projectSupplierTags(state, felpudos.id).length, 2);
  const cleared = saveProjectSupplierOffer(state, felpudos.id, offer.id, { ...values, tagIds: [] }, context);
  assert.deepEqual(cleared.tagIds, []);
  assert.equal(cleared.forecastId, forecast.id);
  assert.equal(projectSupplierTags(state, felpudos.id).length, 2);
});

test('rejects duplicate and cross-project references and rolls back an invalid inline offer', () => {
  const { state, felpudos, elaboration } = fixture();
  const material = saveProjectSupplierTag(state, felpudos.id, 'Material');
  const other = saveProjectSupplierTag(state, elaboration.id, 'Otro');
  const before = structuredClone(state);
  assert.throws(() => saveProjectSupplierOffer(state, felpudos.id, '', { ...values, tagIds: [material.id, material.id] }, context), /etiquetas/);
  assert.throws(() => saveProjectSupplierOffer(state, felpudos.id, '', { ...values, tagIds: [other.id] }, context), /etiquetas/);
  assert.throws(() => saveProjectSupplierOffer(state, felpudos.id, '', { ...values, supplier: '', newTag: 'Recogida' }, context), /proveedor/);
  assert.deepEqual(state, before);
  const offer = saveProjectSupplierOffer(state, felpudos.id, '', values, context);
  assert.equal(Object.hasOwn(offer, 'tagIds'), false);
  const invalid = { ...state, supplierOffers: { ...state.supplierOffers, offers: [{ ...offer, tagIds: [other.id] }] } };
  assert.match(supplierOffersErrors(invalid, today)[0], /mismo proyecto/);
  assert.throws(() => prepareRestore(invalid, context), /mismo proyecto/);
});
