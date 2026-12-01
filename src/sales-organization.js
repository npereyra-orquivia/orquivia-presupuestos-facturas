const limits = { projects: 500, incomeCategories: 200, quoteLinks: 10000 };
const fields = {
  projects: ['id', 'name', 'clientId', 'startDate', 'endDate'],
  incomeCategories: ['id', 'name'],
  quoteLinks: ['quoteId', 'incomeCategoryId', 'projectId'],
};
const shape = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).every(key => keys.includes(key));
const text = (value, max) => typeof value === 'string' && value === value.trim() && value.length > 0
  && [...value].length <= max && !/\p{Cc}/u.test(value);
const date = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value) || value < '1900-01-01' || value > '2200-12-31') return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
};
const normalizedName = name => name.toLocaleLowerCase('es');

export function salesOrganization(state) {
  return state.salesOrganization || { version: 1, projects: [], incomeCategories: [], quoteLinks: [] };
}

export function salesOrganizationErrors(state) {
  if (!Object.hasOwn(state, 'salesOrganization')) return [];
  const value = state.salesOrganization;
  if (!shape(value, ['version', ...Object.keys(limits)]) || value.version !== 1 || Object.entries(limits).some(([key, max]) =>
    !Array.isArray(value[key]) || value[key].length > max)) return ['La organización de ventas no tiene el formato esperado.'];

  const clients = new Set((Array.isArray(state.clients) ? state.clients : []).map(row => row?.id));
  const quotes = new Map((Array.isArray(state.documents) ? state.documents : []).filter(row => row?.kind === 'quote').map(row => [row.id, row]));
  const projects = new Map(), categories = new Set(), names = new Set(), linked = new Set();
  for (const project of value.projects) {
    if (!shape(project, fields.projects) || !text(project.id, 140) || !text(project.name, 160) ||
        !text(project.clientId, 160) || !clients.has(project.clientId) || !date(project.startDate) ||
        (Object.hasOwn(project, 'endDate') && (!date(project.endDate) || project.endDate < project.startDate)) || projects.has(project.id)) {
      return ['Hay un proyecto duplicado o con un cliente, nombre o fecha no válido.'];
    }
    projects.set(project.id, project);
  }
  for (const category of value.incomeCategories) {
    if (!shape(category, fields.incomeCategories) || !text(category.id, 140) || !text(category.name, 160) ||
        categories.has(category.id) || names.has(normalizedName(category.name))) return ['Hay un epígrafe de ingresos duplicado o no válido.'];
    categories.add(category.id);
    names.add(normalizedName(category.name));
  }
  for (const link of value.quoteLinks) {
    if (!shape(link, fields.quoteLinks) || !text(link.quoteId, 160) || linked.has(link.quoteId) || !quotes.has(link.quoteId) ||
        (!Object.hasOwn(link, 'incomeCategoryId') && !Object.hasOwn(link, 'projectId')) ||
        (Object.hasOwn(link, 'incomeCategoryId') && (!text(link.incomeCategoryId, 140) || !categories.has(link.incomeCategoryId))) ||
        (Object.hasOwn(link, 'projectId') && (!text(link.projectId, 140) || projects.get(link.projectId)?.clientId !== quotes.get(link.quoteId).clientId))) {
      return ['Hay un presupuesto con un epígrafe o proyecto que no le corresponde.'];
    }
    linked.add(link.quoteId);
  }
  return [];
}

function saveOrganization(state, next) {
  const errors = salesOrganizationErrors({ ...state, salesOrganization: next });
  if (errors.length) throw new Error(errors[0]);
  state.salesOrganization = next;
}

export function saveSalesProject(state, projectId, values) {
  const current = salesOrganization(state);
  const original = current.projects.find(project => project.id === projectId);
  if (projectId && !original) throw new Error('El proyecto ya no está disponible.');
  const name = values.name?.trim();
  if (!text(name, 160)) throw new Error('Indica el nombre del proyecto.');
  if (!state.clients.some(client => client.id === values.clientId)) throw new Error('Selecciona un cliente existente.');
  if (!date(values.startDate) || (values.endDate && (!date(values.endDate) || values.endDate < values.startDate))) {
    throw new Error('Revisa las fechas del proyecto. El fin debe ser igual o posterior al inicio.');
  }
  if (original && original.clientId !== values.clientId && current.quoteLinks.some(link => link.projectId === original.id)) {
    throw new Error('El proyecto conserva el cliente de sus presupuestos vinculados.');
  }
  const project = { id: original?.id || crypto.randomUUID(), name, clientId: values.clientId, startDate: values.startDate,
    ...(values.endDate ? { endDate: values.endDate } : {}) };
  const projects = original ? current.projects.map(row => row === original ? project : row) : [...current.projects, project];
  saveOrganization(state, { ...current, projects });
  return project;
}

export function setQuoteOrganization(state, quoteId, selection) {
  const current = salesOrganization(state);
  const quoteLinks = current.quoteLinks.filter(link => link.quoteId !== quoteId);
  if (!selection || !state.documents.some(doc => doc.id === quoteId && doc.kind === 'quote')) {
    if (quoteLinks.length !== current.quoteLinks.length) saveOrganization(state, { ...current, quoteLinks });
    return;
  }
  let { projectId, incomeCategoryId } = selection;
  const newName = String(selection.newIncomeCategoryName || '').trim();
  let incomeCategories = current.incomeCategories;
  if (newName) {
    if (!text(newName, 160)) throw new Error('Indica el nombre del epígrafe de ingresos.');
    const existing = incomeCategories.find(category => normalizedName(category.name) === normalizedName(newName));
    incomeCategoryId = existing?.id || crypto.randomUUID();
    if (!existing) incomeCategories = [...incomeCategories, { id: incomeCategoryId, name: newName }];
  }
  if (projectId || incomeCategoryId) quoteLinks.push({ quoteId, ...(projectId ? { projectId } : {}), ...(incomeCategoryId ? { incomeCategoryId } : {}) });
  if (quoteLinks.length || current.quoteLinks.length) saveOrganization(state, { ...current, quoteLinks, incomeCategories });
}
