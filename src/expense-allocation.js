import { salesOrganization } from './sales-organization.js';

const defaultCategories = [
  ['Servicios', 'Servicios profesionales'], ['Material', 'Material y equipos'], ['Transporte', 'Transporte y combustible'],
  ['Suministros', 'Suministros'], ['Comidas', 'Comidas y dietas'], ['Otros', 'Otros gastos'],
];

export function expenseCategories(state) {
  const categories = new Map(defaultCategories);
  for (const { category } of [...(state.expenses || []), ...(salesOrganization(state).forecastExpenseLinks || [])]) {
    if (category && !categories.has(category)) categories.set(category, category);
  }
  return [...categories];
}

export function forecastExpenseAllocation(state, forecastId) {
  const link = (salesOrganization(state).forecastExpenseLinks || []).find(row => row.forecastId === forecastId);
  return link ? { projectId: link.projectId, category: link.category } : {};
}
