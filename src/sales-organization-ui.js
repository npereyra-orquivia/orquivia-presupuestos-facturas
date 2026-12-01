import { escapeHTML as esc, todayISO } from './domain.js';
import { icon } from './icons.js';
import { salesOrganization } from './sales-organization.js';

const newCategoryValue = '__pending_income_category__';
const displayDate = value => value ? value.split('-').reverse().join('/') : '—';
const compareNames = (first, second) => first.name.localeCompare(second.name, 'es');
const normalizedName = name => name.trim().toLocaleLowerCase('es');

function option(value, label) {
  return `<option value="${esc(value)}">${esc(label)}</option>`;
}

function selectField(label, attributes, options) {
  return `<label class="field"><span>${label}</span><select ${attributes}>${options.join('')}</select></label>`;
}

function inputField(label, name, value, type, attributes = '') {
  return `<label class="field"><span>${label}</span><input name="${name}" type="${type}" value="${esc(value || '')}" ${attributes}></label>`;
}

function workButton(label, action, id, type = 'secondary') {
  return `<button type="button" class="button ${type}" data-action="${action}"${id ? ` data-id="${esc(id)}"` : ''}>${label}</button>`;
}

export function salesProjectsPage(state, { dateLabel = displayDate } = {}) {
  const { projects, quoteLinks, invoiceLinks = [], expenseLinks = [] } = salesOrganization(state);
  const clients = new Map(state.clients.map(client => [client.id, client.name]));
  const quoteOwners = new Map(quoteLinks.map(link => [link.quoteId, link.projectId]));
  const invoiceOwners = new Map(invoiceLinks.map(link => [link.invoiceId, link.projectId]));
  const expenseOwners = new Map(expenseLinks.map(link => [link.expenseId, link.projectId]));
  const records = new Map(projects.map(project => [project.id, { quotes: 0, invoices: 0, expenses: 0 }]));
  for (const document of state.documents) {
    const projectId = document.kind === 'quote' ? quoteOwners.get(document.id)
      : document.quoteId ? quoteOwners.get(document.quoteId) : invoiceOwners.get(document.id);
    const counts = records.get(projectId);
    if (counts) counts[document.kind === 'quote' ? 'quotes' : 'invoices']++;
  }
  for (const expense of state.expenses || []) {
    const counts = records.get(expenseOwners.get(expense.id));
    if (counts) counts.expenses++;
  }
  return `<div class="page-heading"><div><h1>Proyectos</h1></div>${workButton(`${icon('plus')}Nuevo proyecto`, 'new-project', null, 'primary')}</div>
    ${projects.length ? `<div class="sales-projects">${[...projects].sort(compareNames).map(project => {
      const { quotes, invoices, expenses } = records.get(project.id);
      return `<article class="card sales-project">
        <div class="sales-project-header"><span class="sales-project-marker">${icon('folder')}</span>
          <button type="button" class="icon-btn" data-action="edit-project" data-id="${esc(project.id)}" aria-label="Editar proyecto ${esc(project.name)}" title="Editar proyecto">${icon('edit')}</button></div>
        <div class="sales-project-identity"><h2><button class="sales-project-open" type="button" data-action="open-project" data-id="${esc(project.id)}" aria-label="Abrir proyecto ${esc(project.name)}"><span>${esc(project.name)}</span>${icon('chevron')}</button></h2>
          <p>${esc(clients.get(project.clientId) || 'Cliente por revisar')}</p></div>
        <p class="sales-project-dates">${icon('clock')}<span>${esc(dateLabel(project.startDate))}${project.endDate ? ` – ${esc(dateLabel(project.endDate))}` : ''}</span></p>
        <dl class="sales-project-counts"><div><dt>Presupuestos</dt><dd>${quotes}</dd></div><div><dt>Facturas</dt><dd>${invoices}</dd></div><div><dt>Gastos</dt><dd>${expenses}</dd></div></dl>
        <div class="sales-project-actions"><button type="button" class="text-button" data-action="new-project-quote" data-id="${esc(project.id)}">${icon('plus')}Nuevo presupuesto</button></div></article>`;
    }).join('')}</div>` : '<section class="card calm-state"><p>Los proyectos aparecerán aquí cuando crees el primero.</p></section>'}`;
}

export function openProjectEditor(ctx, project) {
  const { clients } = ctx.getState();
  if (!clients.length) {
    if (ctx.openNewClient) return ctx.openNewClient(() => openProjectEditor(ctx, project));
    ctx.openModal(ctx.modalHeader('Nuevo proyecto') + '<p class="confirm-copy">Añade un cliente desde Clientes para poder crear el proyecto.</p><div class="modal-actions"><button type="button" class="button secondary" data-close>Cerrar</button></div>');
    return;
  }
  const clientOptions = [option('', 'Selecciona un cliente'), ...[...clients].sort(compareNames).map(client => option(client.id, client.name))];
  ctx.openModal(ctx.modalHeader(project ? 'Editar proyecto' : 'Nuevo proyecto') + `<form id="sales-project-form">
    <div class="form-grid">${inputField('Nombre del proyecto', 'name', project?.name, 'text', 'required maxlength="120"')}
      ${selectField('Cliente', 'name="clientId" required', clientOptions)}
      ${inputField('Inicio', 'startDate', project?.startDate || todayISO(), 'date', 'required')}
      ${inputField('Fin previsto (opcional)', 'endDate', project?.endDate, 'date')}
    </div><div class="modal-actions"><button type="button" class="button secondary" data-close>Cancelar</button>
      <button type="submit" class="button primary">${icon('check')}Guardar proyecto</button></div></form>`);
  const form = ctx.modalRoot.querySelector('#sales-project-form');
  form.elements.clientId.value = project?.clientId || '';
  ctx.enhanceModal();
  form.onsubmit = async event => {
    event.preventDefault();
    const submit = event.submitter || form.querySelector('[type="submit"]');
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      if (await ctx.saveProject(Object.fromEntries(new FormData(form)), project?.id)) ctx.closeModal();
    } catch (error) {
      ctx.toast(error.message, true);
    } finally {
      submit.disabled = false;
    }
  };
}

function renderProjectOptions(projects, clientId) {
  return [option('', 'Sin proyecto'), ...projects.filter(project => project.clientId === clientId)
    .sort(compareNames).map(project => option(project.id, project.name))];
}

export function quoteOrganizationFields(state, { quoteId, clientId, kind = 'quote', values } = {}) {
  const { projects, incomeCategories, quoteLinks } = salesOrganization(state);
  const current = values || quoteLinks.find(link => link.quoteId === quoteId) || {};
  const isQuote = kind === 'quote';
  return `<section class="sales-organization-fields" data-quote-organization${isQuote ? '' : ' hidden'}
      data-project="${esc(current.projectId || '')}" data-category="${esc(current.incomeCategoryId || '')}" data-new-category="${esc(current.newIncomeCategoryName || '')}">
    <div class="form-grid">
      ${selectField('Proyecto (opcional)', `data-quote-project${isQuote ? '' : ' disabled'}`, renderProjectOptions(projects, clientId))}
      <div class="sales-category-field">${selectField('Epígrafe de ingresos (opcional)', `data-quote-category data-searchable="true"${isQuote ? '' : ' disabled'}`,
        [option('', 'Sin epígrafe'), ...[...incomeCategories].sort(compareNames).map(category => option(category.id, category.name))])}
        <button type="button" class="text-button" data-new-income-category aria-expanded="false"${isQuote ? '' : ' disabled'}>${icon('plus')}Nuevo epígrafe de ingresos</button>
      </div>
    </div>
    <div class="sales-new-category" data-new-income-fields hidden>
      <label class="field"><span>Nombre del epígrafe</span><input data-new-income-name maxlength="100"></label>
      <button type="button" class="button secondary" data-use-income-category>Usar epígrafe</button>
      <button type="button" class="text-button" data-cancel-income-category>Cancelar</button>
      <p class="field-hint" data-new-income-message role="status">Se guardará junto con el presupuesto.</p>
    </div>
  </section>`;
}

export function bindQuoteOrganization(form, state, { getClientId = () => form.elements.clientId.value } = {}) {
  const group = form.querySelector('[data-quote-organization]');
  const project = group.querySelector('[data-quote-project]');
  const category = group.querySelector('[data-quote-category]');
  const toggle = group.querySelector('[data-new-income-category]');
  const extra = group.querySelector('[data-new-income-fields]');
  const input = group.querySelector('[data-new-income-name]');
  const message = group.querySelector('[data-new-income-message]');
  const confirm = group.querySelector('[data-use-income-category]');
  let newName = '';
  let clientId = getClientId();

  function showExtra(show, moveFocus = false) {
    extra.hidden = !show;
    toggle.setAttribute('aria-expanded', String(show));
    if (moveFocus) (show ? input : toggle).focus();
  }

  function selectPending(name, categoryId = '') {
    category.querySelector(`[value="${newCategoryValue}"]`)?.remove();
    newName = '';
    if (name) {
      const saved = salesOrganization(state).incomeCategories.find(item => normalizedName(item.name) === normalizedName(name));
      if (saved) categoryId = saved.id;
      else {
        const pending = document.createElement('option');
        pending.value = newCategoryValue;
        pending.textContent = `${name} (nuevo)`;
        category.append(pending);
        categoryId = newCategoryValue;
        newName = name;
      }
    }
    category.value = categoryId;
    if (categoryId && !category.value) category.value = '';
    category.dispatchEvent(new Event('change'));
  }

  function setProjectOptions(preferred = '') {
    const available = renderProjectOptions(salesOrganization(state).projects, clientId);
    project.innerHTML = available.join('');
    project.value = preferred;
    if (preferred && !project.value) project.value = '';
    project.dispatchEvent(new Event('change'));
  }

  function refresh() {
    const isQuote = form.elements.kind.value === 'quote';
    if (clientId !== getClientId()) {
      clientId = getClientId();
      setProjectOptions(project.value);
    }
    group.hidden = !isQuote;
    project.disabled = category.disabled = toggle.disabled = !isQuote;
  }

  function restore({ projectId = '', incomeCategoryId = '', newIncomeCategoryName = '' } = {}) {
    clientId = getClientId();
    setProjectOptions(projectId);
    selectPending(newIncomeCategoryName, incomeCategoryId);
    refresh();
  }

  function stageName(moveFocus = true) {
    const name = input.value.trim();
    if (!name || name.length > 100 || /\p{Cc}/u.test(name)) {
      message.textContent = 'Indica un nombre de hasta 100 caracteres.';
      if (moveFocus) input.focus();
      return false;
    }
    selectPending(name);
    showExtra(false, moveFocus);
    return true;
  }

  toggle.onclick = () => {
    if (!extra.hidden) { showExtra(false, true); return; }
    input.value = newName;
    message.textContent = 'Se guardará junto con el presupuesto.';
    showExtra(true, true);
  };
  confirm.onclick = () => stageName();
  group.querySelector('[data-cancel-income-category]').onclick = () => showExtra(false, true);
  input.onkeydown = event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    stageName();
  };
  form.elements.clientId.addEventListener('change', refresh);
  form.elements.kind.addEventListener('change', refresh);
  restore({ projectId: group.dataset.project, incomeCategoryId: group.dataset.category, newIncomeCategoryName: group.dataset.newCategory });

  return {
    refresh,
    restore,
    read() {
      if (form.elements.kind.value !== 'quote') return null;
      if (!extra.hidden && input.value.trim() && !stageName(false)) {
        input.focus();
        throw new Error(message.textContent);
      }
      return { projectId: project.value, incomeCategoryId: category.value === newCategoryValue ? '' : category.value,
        newIncomeCategoryName: category.value === newCategoryValue ? newName : '' };
    },
  };
}
