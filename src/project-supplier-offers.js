import { forecastExpenseAllocation } from './expense-allocation.js';

const MAX_OFFERS = 1000;
const MAX_AMOUNT = 100_000_000;
const MAX_TAGS = 1000;
const MAX_PROJECT_TAGS = 100;
const MAX_TAGS_PER_OFFER = 20;
const MAX_TAG_NAME = 48;
const REQUIRED_KEYS = [
  'id', 'projectId', 'supplier', 'contact', 'date', 'amount', 'fulfillment', 'expectedDate', 'status', 'summary', 'requirements',
];
const OFFER_KEYS = new Set([...REQUIRED_KEYS, 'forecastId', 'tagIds']);
const TAG_KEYS = ['id', 'projectId', 'name'];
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
const uuid = value => typeof value === 'string' && UUID.test(value);
const normalizedTagName = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function offerError(offer, projectIds, tagProjects, today) {
  if (!plain(offer) || !REQUIRED_KEYS.every(key => Object.hasOwn(offer, key))
      || Object.keys(offer).some(key => !OFFER_KEYS.has(key)) || !uuid(offer.id)) {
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
  if (Object.hasOwn(offer, 'tagIds') && (!Array.isArray(offer.tagIds) || offer.tagIds.length > MAX_TAGS_PER_OFFER
      || new Set(offer.tagIds).size !== offer.tagIds.length
      || !Array.from(offer.tagIds).every(tagId => tagProjects.get(tagId) === offer.projectId))) {
    return 'Selecciona hasta 20 etiquetas distintas del mismo proyecto.';
  }
  return '';
}

export function projectSupplierOffers(state, projectId) {
  if (!projectId) return [];
  return rows(state?.supplierOffers?.offers).filter(offer => offer?.projectId === projectId)
    .sort((first, second) => second.date.localeCompare(first.date));
}

export function projectSupplierTags(state, projectId) {
  if (!projectId) return [];
  return rows(state?.supplierOffers?.tags).filter(tag => tag?.projectId === projectId)
    .sort((first, second) => first.name.localeCompare(second.name, 'es'));
}

export function supplierOffersErrors(state, today) {
  if (!state || !Object.hasOwn(state, 'supplierOffers')) return [];
  const sidecar = state.supplierOffers;
  if (!plain(sidecar) || !Object.hasOwn(sidecar, 'version') || sidecar.version !== 1
      || !Object.hasOwn(sidecar, 'offers') || Object.keys(sidecar).some(key => !['version', 'offers', 'tags'].includes(key))
      || !Array.isArray(sidecar.offers) || sidecar.offers.length > MAX_OFFERS) {
    return ['El listado de proveedores admite hasta 1.000 ofertas y debe tener un formato válido.'];
  }
  const projectIds = new Set(rows(state.salesOrganization?.projects).map(project => project?.id));
  if (Object.hasOwn(sidecar, 'tags') && (!Array.isArray(sidecar.tags) || sidecar.tags.length > MAX_TAGS)) {
    return ['El listado admite hasta 1.000 etiquetas de proveedores.'];
  }
  const tagProjects = new Map(), projectTagNames = new Map();
  for (const tag of sidecar.tags || []) {
    if (!plain(tag) || Object.keys(tag).length !== TAG_KEYS.length || !TAG_KEYS.every(key => Object.hasOwn(tag, key))
        || !uuid(tag.id) || tagProjects.has(tag.id) || !id(tag.projectId) || !projectIds.has(tag.projectId)
        || !singleLine(tag.name, MAX_TAG_NAME) || !tag.name || !normalizedTagName(tag.name)) {
      return ['Hay una etiqueta de proveedores no válida.'];
    }
    const names = projectTagNames.get(tag.projectId) || new Set();
    const normalizedName = normalizedTagName(tag.name);
    if (names.has(normalizedName)) return ['Ya hay una etiqueta con ese nombre en este proyecto.'];
    if (names.size >= MAX_PROJECT_TAGS) return ['Cada proyecto admite hasta 100 etiquetas de proveedores.'];
    names.add(normalizedName);
    projectTagNames.set(tag.projectId, names);
    tagProjects.set(tag.id, tag.projectId);
  }
  const seen = new Set();
  for (const offer of sidecar.offers) {
    const error = offerError(offer, projectIds, tagProjects, today);
    if (error) return [error];
    if (seen.has(offer.id)) return ['Hay una oferta de proveedor duplicada.'];
    seen.add(offer.id);
  }
  return [];
}

const field = value => typeof value === 'string' ? value.trim() : value ?? '';
const note = value => typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : value ?? '';

function proposedProjectTag(sidecar, projectId, value) {
  const name = field(value);
  if (!singleLine(name, MAX_TAG_NAME) || !name || !normalizedTagName(name)) {
    throw new Error('Indica un nombre de etiqueta de 1 a 48 caracteres.');
  }
  const tags = sidecar.tags || [];
  const comparableName = normalizedTagName(name);
  const existing = tags.find(tag => tag.projectId === projectId && normalizedTagName(tag.name) === comparableName);
  if (existing) return { tag: existing, tags };
  const tag = { id: crypto.randomUUID(), projectId, name };
  return { tag, tags: [...tags, tag] };
}

function saveSupplierOffers(state, next, today) {
  const [error] = supplierOffersErrors({ ...state, supplierOffers: next }, today);
  if (error) throw new Error(error);
  state.supplierOffers = next;
}

export function saveProjectSupplierTag(state, projectId, name) {
  const sidecar = state.supplierOffers || { version: 1, offers: [] };
  const { tag, tags } = proposedProjectTag(sidecar, projectId, name);
  if (tags === sidecar.tags) throw new Error('Ya hay una etiqueta con ese nombre en este proyecto.');
  saveSupplierOffers(state, { ...sidecar, tags });
  return tag;
}

function offerAmount(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') return value;
  const normalized = value.trim();
  if (!normalized) return null;
  return DECIMAL.test(normalized) ? Number(normalized.replace(',', '.')) : value;
}

export function saveProjectSupplierOffer(state, projectId, offerId, values, { today } = {}) {
  const sidecar = state.supplierOffers || { version: 1, offers: [] };
  const { offers } = sidecar;
  const current = offerId ? offers.find(offer => offer.id === offerId && offer.projectId === projectId) : undefined;
  if (offerId && !current) throw new Error('La oferta de proveedor ya no está disponible en este proyecto.');
  let tagIds = Object.hasOwn(values, 'tagIds') ? values.tagIds : current?.tagIds;
  if (tagIds !== undefined && !Array.isArray(tagIds)) throw new Error('Selecciona las etiquetas de este proyecto.');
  let tags = sidecar.tags;
  if (field(values.newTag) !== '') {
    const proposed = proposedProjectTag(sidecar, projectId, values.newTag);
    tags = proposed.tags;
    if (!tagIds?.includes(proposed.tag.id)) tagIds = [...(tagIds || []), proposed.tag.id];
  }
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
    ...(tagIds !== undefined ? { tagIds: [...tagIds] } : {}),
  };
  const next = { ...sidecar, offers: current ? offers.map(row => row === current ? offer : row) : [offer, ...offers] };
  if (tags !== undefined) next.tags = tags;
  saveSupplierOffers(state, next, today);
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
