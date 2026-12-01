import { escapeHTML as esc, money, todayISO } from './domain.js';
import { icon } from './icons.js';
import { projectSupplierOffers, projectSupplierTags, supplierOfferForecast } from './project-supplier-offers.js';

const fulfillmentLabels = {
  pickup: 'Recogida',
  delivery: 'Entrega',
  either: 'Entrega o recogida',
};
const statusLabels = {
  requested: 'Solicitada',
  received: 'Recibida',
  selected: 'Elegida',
  discarded: 'Descartada',
};
const defaultDateLabel = value => value.split('-').reverse().join('/');

function offerNotes(offer) {
  if (!offer.summary && !offer.requirements) return '';
  return `<details class="project-supplier-offer-notes">
    <summary>Conversación y condiciones</summary>
    <dl>
      ${offer.summary ? `<div><dt>Lo que ofrece</dt><dd>${esc(offer.summary)}</dd></div>` : ''}
      ${offer.requirements ? `<div><dt>Lo que pide</dt><dd>${esc(offer.requirements)}</dd></div>` : ''}
    </dl>
  </details>`;
}

function offerRow(state, offer, dateLabel) {
  const supplier = esc(offer.supplier);
  const id = esc(offer.id);
  const forecast = supplierOfferForecast(state, offer);
  const canStartForecast = offer.amount > 0 && offer.status !== 'discarded';
  const action = forecast ? 'Ver previsión' : 'Usar en previsión';
  return `<li class="project-supplier-offer">
    <div class="project-supplier-offer-columns">
      <div class="project-supplier-offer-person">
        <strong>${supplier}</strong>
        <small>${offer.contact ? `${esc(offer.contact)} · ` : ''}<time datetime="${esc(offer.date)}">${esc(dateLabel(offer.date))}</time></small>
      </div>
      <div class="project-supplier-offer-price">
        <span class="visually-hidden">Importe total</span>
        ${offer.amount === null ? '<small>Por confirmar</small>' : `<strong>${esc(money(offer.amount))}</strong>`}
      </div>
      <div class="project-supplier-offer-logistics">${fulfillmentLabels[offer.fulfillment] || 'Por acordar'}
        ${offer.expectedDate ? `<time datetime="${esc(offer.expectedDate)}">${esc(dateLabel(offer.expectedDate))}</time>` : ''}
      </div>
      <div class="project-supplier-offer-status"><span${offer.status === 'selected' ? ' class="is-selected"' : ''}>${statusLabels[offer.status]}</span></div>
      <div class="project-supplier-offer-actions">
        <button type="button" class="text-button" data-action="edit-supplier-offer" data-id="${id}" aria-label="Editar oferta de ${supplier}">Editar</button>
        ${forecast || canStartForecast ? `<button type="button" class="text-button" data-action="forecast-supplier-offer" data-id="${id}" aria-label="${action} de ${supplier}">${action}</button>` : ''}
      </div>
    </div>
    ${offerNotes(offer)}
  </li>`;
}

function offerList(state, offers, dateLabel) {
  return `<div class="project-supplier-offer-columns project-supplier-offer-head" aria-hidden="true">
    <span>Proveedor y contacto</span><span>Importe total</span><span>Entrega o recogida</span><span>Estado</span><span></span>
  </div>
  <ul class="project-supplier-offer-list">${offers.map(offer => offerRow(state, offer, dateLabel)).join('')}</ul>`;
}

function offerGroups(state, offers, tags, dateLabel) {
  const groupedOffers = new Map(tags.map(tag => [tag.id, []]));
  const untagged = [];
  for (const offer of offers) {
    const groups = (offer.tagIds || []).filter(id => groupedOffers.has(id));
    if (!groups.length) untagged.push(offer);
    for (const id of groups) groupedOffers.get(id).push(offer);
  }
  const groups = tags.map(tag => ({ name: tag.name, offers: groupedOffers.get(tag.id) }));
  if (untagged.length) groups.push({ name: 'Sin etiqueta', offers: untagged });
  const firstPopulated = groups.findIndex(group => group.offers.length);

  return groups.map((group, index) => {
    const count = group.offers.length;
    return `<details class="project-supplier-offer-group"${index === firstPopulated ? ' open' : ''}>
      <summary><span>${esc(group.name)}</span><small>${count} ${count === 1 ? 'oferta' : 'ofertas'}</small></summary>
      ${count ? offerList(state, group.offers, dateLabel) : '<p class="project-supplier-offer-empty">Aún no hay ofertas con esta etiqueta.</p>'}
    </details>`;
  }).join('');
}

export function projectSupplierOffersMarkup(state, project, { dateLabel = defaultDateLabel } = {}) {
  const offers = projectSupplierOffers(state, project.id);
  const tags = projectSupplierTags(state, project.id);
  return `<section class="card project-supplier-offers" aria-labelledby="project-supplier-offers-title">
    <div class="card-header">
      <h2 id="project-supplier-offers-title">Ofertas de proveedores</h2>
      <div class="project-supplier-offer-header-actions">
        <button type="button" class="button secondary" data-action="new-supplier-tag" data-id="${esc(project.id)}">Nueva etiqueta</button>
        <button type="button" class="button secondary" data-action="new-supplier-offer" data-id="${esc(project.id)}">
          ${icon('plus')}Añadir oferta
        </button>
      </div>
    </div>
    ${tags.length ? offerGroups(state, offers, tags, dateLabel)
      : offers.length ? offerList(state, offers, dateLabel)
      : '<p class="project-supplier-offer-empty">Guarda el contacto y lo acordado, aunque todavía estés esperando el precio.</p>'}
  </section>`;
}

function input(label, name, value, type = 'text', attributes = '') {
  return `<label class="field"><span>${label}</span><input name="${name}" type="${type}" value="${esc(String(value ?? ''))}" ${attributes}></label>`;
}

function select(label, name, value, options) {
  return `<label class="field"><span>${label}</span><select name="${name}">
    ${options.map(([key, text]) => `<option value="${key}"${key === value ? ' selected' : ''}>${text}</option>`).join('')}
  </select></label>`;
}

function notesInput(label, name, value, placeholder) {
  return `<label class="field"><span>${label}</span>
    <textarea name="${name}" rows="3" maxlength="2000" placeholder="${placeholder}">${esc(value ?? '')}</textarea>
  </label>`;
}

function offerTagFields(tags, offer) {
  const selected = new Set(offer?.tagIds || []);
  return `<fieldset class="project-supplier-offer-tags">
    <legend>Etiquetas</legend>
    ${tags.length ? `<div class="project-supplier-offer-tag-options">
      ${tags.map(tag => `<label class="project-supplier-offer-tag-option">
        <input type="checkbox" name="tagIds" value="${esc(tag.id)}"${selected.has(tag.id) ? ' checked' : ''}>
        <span>${esc(tag.name)}</span>
      </label>`).join('')}
    </div>` : ''}
    ${input('Nueva etiqueta (opcional)', 'newTag', '', 'text', 'maxlength="48" placeholder="P. ej. Felpudos"')}
  </fieldset>`;
}

export function projectSupplierOfferForm(offer, { today = todayISO(), tags = [] } = {}) {
  return `<form id="project-supplier-offer-form" class="project-supplier-offer-form">
    <div class="form-grid">
      ${input('Proveedor', 'supplier', offer?.supplier, 'text', 'required maxlength="160"')}
      ${input('Persona de contacto (opcional)', 'contact', offer?.contact, 'text', 'maxlength="160"')}
      ${input('Fecha de contacto', 'date', offer?.date || today, 'date', `required max="${esc(today)}"`)}
      ${select('Estado', 'status', offer?.status || 'requested', Object.entries(statusLabels))}
      ${input('Importe total (€) (opcional)', 'amount', offer?.amount, 'number', 'step="0.01" min="0" max="100000000" inputmode="decimal"')}
      ${select('Entrega o recogida', 'fulfillment', offer?.fulfillment || '', [['', 'Por acordar'], ...Object.entries(fulfillmentLabels)])}
      ${input('Fecha prevista de entrega o recogida (opcional)', 'expectedDate', offer?.expectedDate, 'date')}
    </div>
    ${offerTagFields(tags, offer)}
    <div class="form-grid project-supplier-offer-notes-fields">
      ${notesInput('Lo que ofrece', 'summary', offer?.summary, 'Material, servicio, plazo o condiciones que te han dado')}
      ${notesInput('Lo que pide', 'requirements', offer?.requirements, 'Medidas, anticipo, documentación u otra información')}
    </div>
    <div class="modal-actions">
      <button type="button" class="button secondary" data-close>Cancelar</button>
      <button type="submit" class="button primary">Guardar oferta</button>
    </div>
  </form>`;
}

export function projectSupplierTagForm() {
  return `<form id="project-supplier-tag-form">
    ${input('Nombre de la etiqueta', 'name', '', 'text', 'required maxlength="48" placeholder="P. ej. Felpudos"')}
    <div class="modal-actions">
      <button type="button" class="button secondary" data-close>Cancelar</button>
      <button type="submit" class="button primary">Crear etiqueta</button>
    </div>
  </form>`;
}

export function readProjectSupplierOfferForm(form) {
  const values = new FormData(form);
  const read = name => String(values.get(name) ?? '').trim();
  return {
    supplier: read('supplier'),
    contact: read('contact'),
    date: read('date'),
    amount: read('amount') === '' ? null : Number(read('amount')),
    fulfillment: read('fulfillment'),
    expectedDate: read('expectedDate'),
    status: read('status'),
    summary: read('summary'),
    requirements: read('requirements'),
    tagIds: values.getAll('tagIds'),
    newTag: read('newTag'),
  };
}
