const limits = { projects: 500, incomeCategories: 200, quoteLinks: 10000 };
const directLinks = [
  { key: 'invoiceLinks', idField: 'invoiceId', recordField: 'invoices' },
  { key: 'expenseLinks', idField: 'expenseId', recordField: 'expenses' },
];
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
  if (!shape(value, ['version', ...Object.keys(limits), ...directLinks.map(({ key }) => key), 'forecastExpenseLinks']) || value.version !== 1 ||
      Object.entries(limits).some(([key, max]) => !Array.isArray(value[key]) || value[key].length > max) ||
      directLinks.some(({ key }) => Object.hasOwn(value, key) && (!Array.isArray(value[key]) || value[key].length > 10000)) ||
      (Object.hasOwn(value, 'forecastExpenseLinks') && (!Array.isArray(value.forecastExpenseLinks) || value.forecastExpenseLinks.length > 300))) {
    return ['La organización de ventas no tiene el formato esperado.'];
  }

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
  const invoices = new Map((Array.isArray(state.documents) ? state.documents : []).filter(row => row?.kind === 'invoice').map(row => [row.id, row]));
  const expenses = new Map((Array.isArray(state.expenses) ? state.expenses : []).map(row => [row?.id, row]));
  for (const { key, idField, recordField } of directLinks) {
    const records = recordField === 'invoices' ? invoices : expenses;
    const seen = new Set();
    for (const link of value[key] || []) {
      if (!shape(link, [idField, 'projectId']) || !text(link[idField], 160) || !text(link.projectId, 140) || seen.has(link[idField])) {
        return ['Hay un vínculo de factura o gasto duplicado o no válido.'];
      }
      const owner = projects.get(link.projectId), record = records.get(link[idField]);
      if (!owner || !record || (recordField === 'invoices' && (record.quoteId || record.clientId !== owner.clientId))) {
        return ['Hay una factura o un gasto con un proyecto que no le corresponde.'];
      }
      seen.add(link[idField]);
    }
  }
  const forecastIds = new Set((Array.isArray(state.planning?.items) ? state.planning.items : [])
    .filter(row => row?.kind === 'expense').map(row => row.id));
  const forecastLinks = new Set();
  for (const link of value.forecastExpenseLinks || []) {
    if (!shape(link, ['forecastId', 'category', 'projectId']) || !text(link.forecastId, 140) ||
      !forecastIds.has(link.forecastId) || forecastLinks.has(link.forecastId) ||
      (!Object.hasOwn(link, 'category') && !Object.hasOwn(link, 'projectId')) ||
      (Object.hasOwn(link, 'category') && !text(link.category, 100)) ||
      (Object.hasOwn(link, 'projectId') && (!text(link.projectId, 140) || !projects.has(link.projectId)))) {
      return ['Hay una previsión de gasto con un proyecto o epígrafe no válido.'];
    }
    forecastLinks.add(link.forecastId);
  }
  return [];
}

function saveOrganization(state, next) {
  const errors = salesOrganizationErrors({ ...state, salesOrganization: next });
  if (errors.length) throw new Error(errors[0]);
  state.salesOrganization = next;
}

export function setExpenseProject(state, expenseId, projectId) {
  const current = salesOrganization(state);
  if (!projectId && !(current.expenseLinks || []).some(row => row.expenseId === expenseId)) return;
  const expenseLinks = (current.expenseLinks || []).filter(row => row.expenseId !== expenseId);
  if (projectId) expenseLinks.push({ expenseId, projectId });
  saveOrganization(state, { ...current, expenseLinks });
}

export function setForecastExpenseAllocation(state, forecastId, { projectId, category } = {}) {
  const current = salesOrganization(state);
  if (!projectId && !category && !(current.forecastExpenseLinks || []).some(row => row.forecastId === forecastId)) return;
  const forecastExpenseLinks = (current.forecastExpenseLinks || []).filter(row => row.forecastId !== forecastId);
  if (projectId || category) forecastExpenseLinks.push({ forecastId, ...(category ? { category } : {}), ...(projectId ? { projectId } : {}) });
  saveOrganization(state, { ...current, forecastExpenseLinks });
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
  if (original && original.clientId !== values.clientId &&
      [...current.quoteLinks, ...(current.invoiceLinks || [])].some(link => link.projectId === original.id)) {
    throw new Error('El proyecto conserva el cliente de sus presupuestos y facturas vinculados.');
  }
  const project = { id: original?.id || crypto.randomUUID(), name, clientId: values.clientId, startDate: values.startDate,
    ...(values.endDate ? { endDate: values.endDate } : {}) };
  const projects = original ? current.projects.map(row => row === original ? project : row) : [...current.projects, project];
  saveOrganization(state, { ...current, projects });
  return project;
}

const linkGroups = [{ key: 'quoteLinks', idField: 'quoteId', recordField: 'quotes' }, ...directLinks];

export function projectRecordChoices(state, projectId) {
  const organization = salesOrganization(state);
  const project = organization.projects.find(row => row.id === projectId);
  if (!project) throw new Error('El proyecto ya no está disponible.');
  const documents = state.documents.filter(doc => doc.clientId === project.clientId);
  const sources = {
    quotes: documents.filter(doc => doc.kind === 'quote'),
    invoices: documents.filter(doc => doc.kind === 'invoice' && !doc.quoteId),
    expenses: state.expenses || [],
  };
  return Object.fromEntries(linkGroups.map(({ key, idField, recordField }) => {
    const owners = new Map((organization[key] || []).map(link => [link[idField], link.projectId]));
    return [recordField, sources[recordField].filter(record => !owners.get(record.id) || owners.get(record.id) === projectId)
      .map(record => ({ record, linked: owners.get(record.id) === projectId }))];
  }));
}

export function saveProjectRecordLinks(state, projectId, selection) {
  const current = salesOrganization(state);
  const available = projectRecordChoices(state, projectId);
  const next = { ...current };
  for (const { key, idField, recordField } of linkGroups) {
    const ids = new Set(selection[recordField] || []);
    const eligible = new Set(available[recordField].map(({ record }) => record.id));
    if ([...ids].some(id => !eligible.has(id))) {
      throw new Error('Algún registro ha cambiado de proyecto o ya no está disponible. Abre de nuevo la ficha.');
    }
    const links = current[key] || [];
    if (!ids.size && !links.some(link => link.projectId === projectId)) continue;
    const retained = [];
    for (const link of links) {
      if (ids.delete(link[idField])) retained.push({ ...link, projectId });
      else if (link.projectId !== projectId) retained.push(link);
      else if (key === 'quoteLinks' && link.incomeCategoryId) retained.push({ quoteId: link.quoteId, incomeCategoryId: link.incomeCategoryId });
    }
    next[key] = [...retained, ...[...ids].map(id => ({ [idField]: id, projectId }))];
  }
  saveOrganization(state, next);
}

export function removeProjectRecordLink(state, recordType, recordId) {
  if (recordType === 'quote') return setQuoteOrganization(state, recordId, null);
  const group = directLinks.find(({ recordField }) => recordField === `${recordType}s`);
  const current = salesOrganization(state);
  if (!group || !current[group.key]?.some(link => link[group.idField] === recordId)) return;
  const links = current[group.key].filter(link => link[group.idField] !== recordId);
  saveOrganization(state, { ...current, [group.key]: links });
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
