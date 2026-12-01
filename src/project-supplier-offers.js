import { forecastExpenseAllocation } from './expense-allocation.js';

const MAX_OFFERS = 1000;
const MAX_AMOUNT = 100_000_000;
const REQUIRED_KEYS = [
  'id', 'projectId', 'supplier', 'contact', 'date', 'amount', 'fulfillment', 'expectedDate', 'status', 'summary', 'requirements',
];
const OFFER_KEYS = new Set([...REQUIRED_KEYS, 'forecastId']);
const STATUS = new Set(['requested', 'received', 'selected', 'discarded']);
const FULFILLMENT = new Set(['', 'pickup', 'delivery', 'either']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DECIMAL = /^\d+(?:[.,]\d{1,2})?$/;
const rows = value => Array.isArray(value) ? value : [];
const plain = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const date = value => typeof value === 'string' && /^(19\d{2}|20\d{2}|21\d{2}|2200)-\d{2}-\d{2}$/.test(value)
  && new Date(`${value}T00:00:00Z`).toJSON()?.slice(0, 10) === value;
const text = (value, max, multiline = false) => typeof value === 'string' && [...value].length <= max
  && !/[\p{Cc}\p{Cs}]/u.test(multiline ? value.replace(/[\n\t\r]/g, '') : value);
const singleLine = (value, max) => text(value, max) && value === value.trim();
const id = value => singleLine(value, 140) && value.length > 0;
const amount = value => value === null || typeof value === 'number' && value >= 0 && value <= MAX_AMOUNT && DECIMAL.test(String(value));

function offerError(offer, projectIds, today) {
  if (!plain(offer) || !REQUIRED_KEYS.every(key => Object.hasOwn(offer, key))
      || Object.keys(offer).some(key => !OFFER_KEYS.has(key)) || typeof offer.id !== 'string' || !UUID.test(offer.id)) {
    return 'La oferta de proveedor tiene un formato incompatible.';
  }
  if (!id(offer.projectId) || !projectIds.has(offer.projectId)) return 'Selecciona un proyecto existente para la oferta.';
  if (!singleLine(offer.supplier, 160) || !offer.supplier || !singleLine(offer.contact, 160)) {
    return 'Indica el proveedor y revisa que el nombre y el contacto tengan como máximo 160 caracteres.';
  }
  if (!date(offer.date) || (date(today) && offer.date > today) || (offer.expectedDate !== '' && !date(offer.expectedDate))) {
    return 'Revisa la fecha de contacto y la fecha prevista. La fecha de contacto debe ser de hoy o anterior.';
  }
  if (!amount(offer.amount)) return 'Indica un importe entre 0 y 100.000.000 €, con un máximo de dos decimales.';
  if (!STATUS.has(offer.status) || !FULFILLMENT.has(offer.fulfillment)) return 'Revisa el estado de la oferta y la forma de entrega.';
  if (!text(offer.summary, 2000, true) || !text(offer.requirements, 2000, true)) {
    return 'Cada nota de la oferta admite hasta 2.000 caracteres.';
  }
  if (Object.hasOwn(offer, 'forecastId') && !id(offer.forecastId)) return 'El identificador de la previsión no es válido.';
  return '';
}

export function projectSupplierOffers(state, projectId) {
  if (!projectId) return [];
  return rows(state?.supplierOffers?.offers).filter(offer => offer?.projectId === projectId)
    .sort((first, second) => second.date.localeCompare(first.date));
}

export function supplierOffersErrors(state, today) {
  if (!state || !Object.hasOwn(state, 'supplierOffers')) return [];
  const sidecar = state.supplierOffers;
  if (!plain(sidecar) || !Object.hasOwn(sidecar, 'version') || sidecar.version !== 1
      || !Object.hasOwn(sidecar, 'offers') || Object.keys(sidecar).length !== 2
      || !Array.isArray(sidecar.offers) || sidecar.offers.length > MAX_OFFERS) {
    return ['El listado de proveedores admite hasta 1.000 ofertas y debe tener un formato válido.'];
  }
  const projectIds = new Set(rows(state.salesOrganization?.projects).map(project => project?.id));
  const seen = new Set();
  for (const offer of sidecar.offers) {
    const error = offerError(offer, projectIds, today);
    if (error) return [error];
    if (seen.has(offer.id)) return ['Hay una oferta de proveedor duplicada.'];
    seen.add(offer.id);
  }
  return [];
}

const field = value => typeof value === 'string' ? value.trim() : value ?? '';
const note = value => typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : value ?? '';

function offerAmount(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') return value;
  const normalized = value.trim();
  if (!normalized) return null;
  return DECIMAL.test(normalized) ? Number(normalized.replace(',', '.')) : value;
}

export function saveProjectSupplierOffer(state, projectId, offerId, values, { today } = {}) {
  const offers = state.supplierOffers?.offers || [];
  const current = offerId ? offers.find(offer => offer.id === offerId && offer.projectId === projectId) : undefined;
  if (offerId && !current) throw new Error('La oferta de proveedor ya no está disponible en este proyecto.');
  const offer = {
    id: current?.id ?? crypto.randomUUID(),
    projectId,
    supplier: field(values.supplier),
    contact: field(values.contact),
    date: values.date ?? today,
    amount: offerAmount(values.amount),
    fulfillment: values.fulfillment ?? '',
    expectedDate: values.expectedDate ?? '',
    status: values.status ?? 'requested',
    summary: note(values.summary),
    requirements: note(values.requirements),
    ...(current?.forecastId ? { forecastId: current.forecastId } : {}),
  };
  const next = { version: 1, offers: current ? offers.map(row => row === current ? offer : row) : [offer, ...offers] };
  const [error] = supplierOffersErrors({ ...state, supplierOffers: next }, today);
  if (error) throw new Error(error);
  state.supplierOffers = next;
  return offer;
}

export function supplierOfferForecast(state, offer) {
  if (!offer?.forecastId) return undefined;
  const forecast = rows(state.planning?.items).find(item => item?.id === offer.forecastId);
  if (forecast?.kind !== 'expense' || forecast.recurrence !== 'once'
      || forecastExpenseAllocation(state, forecast.id).projectId !== offer.projectId) return undefined;
  return forecast;
}

export function linkSupplierOfferForecast(state, offerId, forecastId) {
  const sidecar = state.supplierOffers;
  const offer = rows(sidecar?.offers).find(row => row.id === offerId);
  if (!offer) throw new Error('La oferta de proveedor ya no está disponible.');
  const candidate = { ...offer, forecastId };
  if (!id(forecastId) || !supplierOfferForecast(state, candidate)) {
    throw new Error('Selecciona una previsión de gasto puntual del mismo proyecto.');
  }
  if (offer.forecastId === forecastId) return offer;
  if (supplierOfferForecast(state, offer) || sidecar.offers.some(row => row.id !== offerId && row.forecastId === forecastId
      && supplierOfferForecast(state, row))) {
    throw new Error('Ya hay una previsión vinculada a esta oferta o a este gasto.');
  }
  state.supplierOffers = { ...sidecar, offers: sidecar.offers.map(row => row === offer ? candidate : row) };
  return candidate;
}
