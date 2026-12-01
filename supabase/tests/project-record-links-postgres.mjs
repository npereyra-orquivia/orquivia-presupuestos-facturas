import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { planningFixture } from './planning-fixture.mjs';

const db = await PGlite.create();
const owner = 'e3100000-0000-4000-8000-000000000001';
const editor = 'e3100000-0000-4000-8000-000000000002';
const organization = 'e3200000-0000-4000-8000-000000000001';
const expenseId = 'e3300000-0000-4000-8000-000000000001';
const anotherExpenseId = 'e3300000-0000-4000-8000-000000000002';
const migrations = new URL('../migrations/', import.meta.url);
const upgrade = '202612010025_project_record_links.sql';
const saveSql = 'select public.save_orquivia_team_state($1,$2,$3) as result';
const importSql = 'select public.import_orquivia_state($1,$2,$3) as result';
const result = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
const load = () => result('select public.load_orquivia_workspace() as result');
const save = (state, version) => result(saveSql, [organization, state, version]);
const deny = (sql, params, code) => assert.rejects(db.query(sql, params), error => error.code === code);
const draft = (id, kind, clientId, extra = {}) => ({ id, kind, clientId, number: '', status: 'draft', date: '2025-03-01',
  items: [{ description: 'Servicio', quantity: 1, price: 250 }], vat: 21, discount: 0, withholding: 0, ...extra });
const expense = id => ({ id, date: '2025-03-01', supplier: 'Proveedor', description: 'Material', base: 100, vatAmount: 21,
  vatDeductibleAmount: 0, total: 121, paymentStatus: 'pending', attachments: [] });

async function as(role, id = owner, aal = 'aal2') {
  await db.exec(`reset role; set role ${role}`);
  await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: id, role, aal })]);
}

async function migrate(name) {
  const sql = await readFile(new URL(name, migrations), 'utf8');
  await db.exec(sql.replace('create extension if not exists supabase_vault with schema vault;', ''));
}

try {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key,email text);
    create table auth.mfa_factors(id uuid primary key default gen_random_uuid(),user_id uuid references auth.users(id),status text);
    create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
    create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
    grant usage on schema auth to anon,authenticated,service_role;
    grant execute on function auth.uid(),auth.jwt() to anon,authenticated,service_role; grant select on auth.users to service_role;
    insert into auth.users values('${owner}','owner@example.test'),('${editor}','editor@example.test');
    insert into auth.mfa_factors(user_id,status) values('${owner}','verified'),('${editor}','verified');
    create schema storage; create table storage.buckets(id text primary key,name text not null,public boolean not null default false,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets(id),name text not null,metadata jsonb,unique(bucket_id,name));
    alter table storage.objects enable row level security; grant usage on schema storage to anon,authenticated,service_role;
    grant select,insert,update,delete on storage.objects to anon,authenticated; grant all on storage.objects,storage.buckets to service_role;
    create schema vault; create table vault.secrets(id uuid primary key default gen_random_uuid(),secret text);
    create view vault.decrypted_secrets as select id,secret decrypted_secret from vault.secrets;
    create function vault.create_secret(value text) returns uuid language plpgsql as $$declare id_value uuid;begin insert into vault.secrets(secret) values(value) returning id into id_value;return id_value;end$$;
    create function vault.update_secret(secret_id uuid,value text) returns void language sql as $$update vault.secrets set secret=value where id=secret_id$$;`);
  for (const migration of (await readdir(migrations)).sort()) {
    if (/\.sql$/u.test(migration) && migration < upgrade && !/0005_|0017_/u.test(migration)) await migrate(migration);
  }
  await as('service_role');
  await db.query('select public.bootstrap_orquivia_team($1,$2,$3,$4)', [owner, editor, 'Orquivia fixture', organization]);
  await db.query('update public.orquivia_organizations set require_mfa=true where id=$1', [organization]);

  await as('authenticated', editor);
  let latest = await load();
  const newState = {
    ...latest.state,
    clients: [{ id: 'one', name: 'Cliente existente' }, { id: 'two', name: 'Otro' }],
    documents: [draft('quote', 'quote', 'one'), draft('other-quote', 'quote', 'one'), draft('direct', 'invoice', 'one'),
      draft('deleted', 'invoice', 'one'), draft('derived', 'invoice', 'one', { quoteId: 'quote' }), draft('unrelated', 'invoice', 'two')],
    expenses: [expense(expenseId), expense(anotherExpenseId)],
    salesOrganization: {
      version: 1,
      projects: [{ id: 'project', name: 'Proyecto', clientId: 'one', startDate: '2025-03-01' },
        { id: 'different-project', name: 'Otro proyecto', clientId: 'two', startDate: '2025-03-01' }],
      incomeCategories: [], quoteLinks: [{ quoteId: 'quote', projectId: 'project' }],
    },
  };
  await save(newState, latest.version);
  const before = await load();
  await db.exec('reset role');
  await migrate(upgrade);
  await as('authenticated', editor);
  assert.deepEqual(await load(), before, 'Migration retains existing project data, documents and CAS version');

  const linkState = structuredClone(before.state);
  linkState.salesOrganization.invoiceLinks = [{ invoiceId: 'direct', projectId: 'project' }, { invoiceId: 'deleted', projectId: 'project' }];
  linkState.salesOrganization.expenseLinks = [{ expenseId, projectId: 'project' }, { expenseId: anotherExpenseId, projectId: 'different-project' }];
  latest = await save(linkState, before.version);
  assert.deepEqual(latest.state, linkState, 'Associations persist without updating documents or expenses');
  const acceptedVersion = latest.version;

  const invalidUpdates = [
    ({ salesOrganization }) => salesOrganization.invoiceLinks = null,
    ({ salesOrganization }) => salesOrganization.expenseLinks = {},
    ({ salesOrganization }) => salesOrganization.invoiceLinks[0].invoiceId = 'quote',
    ({ salesOrganization }) => salesOrganization.invoiceLinks[0].invoiceId = 'derived',
    ({ salesOrganization }) => salesOrganization.invoiceLinks[0].invoiceId = 'unrelated',
    ({ salesOrganization }) => salesOrganization.invoiceLinks[0].projectId = 'different-project',
    ({ salesOrganization }) => salesOrganization.invoiceLinks.push({ ...salesOrganization.invoiceLinks[0] }),
    ({ salesOrganization }) => salesOrganization.expenseLinks[0].expenseId = 'unrelated',
    ({ salesOrganization }) => salesOrganization.expenseLinks[0].projectId = 'missing',
    ({ salesOrganization }) => salesOrganization.expenseLinks[0].extra = 'unexpected',
    ({ salesOrganization }) => salesOrganization.expenseLinks[1].expenseId = expenseId,
    ({ documents }) => documents.find(doc => doc.id === 'direct').clientId = 'two',
  ];
  for (const update of invalidUpdates) {
    const invalid = structuredClone(linkState);
    update(invalid);
    await deny(saveSql, [organization, invalid, acceptedVersion], '22023');
  }
  assert.equal((await load()).version, acceptedVersion);
  await deny(saveSql, [organization, linkState, before.version], 'PT409');
  await deny(importSql, [organization, linkState, acceptedVersion], '42501');
  await as('authenticated', editor, 'aal1');
  await deny(saveSql, [organization, linkState, acceptedVersion], '42501');
  await as('authenticated', editor);

  const legacy = structuredClone(latest.state);
  delete legacy.salesOrganization.invoiceLinks;
  delete legacy.salesOrganization.expenseLinks;
  legacy.salesOrganization.projects[0].name = 'Proyecto actualizado';
  latest = await save(legacy, acceptedVersion);
  assert.deepEqual(latest.state.salesOrganization.invoiceLinks, linkState.salesOrganization.invoiceLinks);
  assert.deepEqual(latest.state.salesOrganization.expenseLinks, linkState.salesOrganization.expenseLinks);
  assert.equal(latest.state.salesOrganization.projects[0].name, 'Proyecto actualizado');

  const deletion = structuredClone(latest.state);
  delete deletion.salesOrganization;
  deletion.documents = deletion.documents.filter(doc => doc.id !== 'deleted');
  deletion.expenses = deletion.expenses.filter(doc => doc.id !== expenseId);
  latest = await save(deletion, latest.version);
  assert.deepEqual(latest.state.salesOrganization.invoiceLinks, [{ invoiceId: 'direct', projectId: 'project' }]);
  assert.deepEqual(latest.state.salesOrganization.expenseLinks, [{ expenseId: anotherExpenseId, projectId: 'different-project' }]);
  assert.deepEqual(latest.state.salesOrganization.quoteLinks, before.state.salesOrganization.quoteLinks);

  const backup = JSON.parse(JSON.stringify(latest.state));
  await as('service_role');
  const { version: importedVersion } = await result(importSql, [organization, backup, latest.version]);
  await as('authenticated', editor);
  let recovered = await load();
  assert.equal(recovered.version, importedVersion);
  assert.deepEqual(recovered.state, backup);

  const convert = structuredClone(recovered.state);
  delete convert.salesOrganization.invoiceLinks;
  convert.documents.find(doc => doc.id === 'direct').quoteId = 'other-quote';
  recovered = await save(convert, recovered.version);
  assert.deepEqual(recovered.state.salesOrganization.invoiceLinks, [], 'An invoice with a source quote no longer inherits its old direct assignment');
  const unlink = structuredClone(recovered.state);
  unlink.salesOrganization.expenseLinks = [];
  recovered = await save(unlink, recovered.version);
  assert.deepEqual(recovered.state.salesOrganization.expenseLinks, []);
  assert.deepEqual(recovered.state.expenses, backup.expenses);

  await db.exec('reset role');
  await migrate('202612010026_bank_reconciliation.sql');
  await as('authenticated', editor);
  const planned = structuredClone(recovered.state);
  planned.planning = planningFixture();
  const forecast = planned.planning.items[0];
  planned.planning.items.push(
    { ...forecast, id: 'forecast-b' },
    { ...forecast, id: 'forecast-c' },
    { ...forecast, id: 'forecast-d' },
    { ...forecast, id: 'forecast-income', kind: 'income' },
  );
  const beforeForecastUpgrade = await save(planned, recovered.version);
  await db.exec('reset role');
  await migrate('202612010027_forecast_expense_allocations.sql');
  await as('authenticated', editor);
  assert.deepEqual((await load()).state, beforeForecastUpgrade.state, 'Forecast allocation upgrade retains earlier records');

  const withAllocations = structuredClone(beforeForecastUpgrade.state);
  const forecastLinks = [
    { forecastId: 'forecast-a', projectId: 'project', category: 'Materiales' },
    { forecastId: 'forecast-b', category: 'Herramientas' },
    { forecastId: 'forecast-c', projectId: 'different-project' },
  ];
  withAllocations.salesOrganization.forecastExpenseLinks = forecastLinks;
  latest = await save(withAllocations, beforeForecastUpgrade.version);
  assert.deepEqual(latest.state, withAllocations, 'Category-only, project-only, and combined assignments persist without changing the plan');

  const invalidAllocations = [
    state => state.salesOrganization.forecastExpenseLinks = null,
    state => state.salesOrganization.forecastExpenseLinks = {},
    state => state.salesOrganization.forecastExpenseLinks.push({ forecastId: 'forecast-d' }),
    state => state.salesOrganization.forecastExpenseLinks.push({ forecastId: 'forecast-a', category: 'Otro' }),
    state => state.salesOrganization.forecastExpenseLinks[0].forecastId = 'forecast-income',
    state => state.salesOrganization.forecastExpenseLinks[0].forecastId = 'no-forecast',
    state => state.salesOrganization.forecastExpenseLinks[0].projectId = 'missing-project',
    state => state.salesOrganization.forecastExpenseLinks[0].category = ' ',
    state => state.salesOrganization.forecastExpenseLinks[0].category = ' Otros',
    state => state.salesOrganization.forecastExpenseLinks[0].category = 'Material\u0009de empresa',
    state => state.salesOrganization.forecastExpenseLinks[0].category = 'x'.repeat(101),
    state => state.salesOrganization.forecastExpenseLinks[0].category = null,
    state => state.salesOrganization.forecastExpenseLinks[0].extra = 'unexpected',
    state => {
      state.planning.items = state.planning.items.filter(item => item.id !== 'forecast-a');
      state.salesOrganization.forecastExpenseLinks[0].category = 'Otro';
    },
  ];
  for (const invalidAllocation of invalidAllocations) {
    const invalid = structuredClone(latest.state);
    invalidAllocation(invalid);
    await deny(saveSql, [organization, invalid, latest.version], '22023');
  }
  await deny(saveSql, [organization, withAllocations, beforeForecastUpgrade.version], 'PT409');

  const legacyPlanning = structuredClone(latest.state);
  delete legacyPlanning.planning;
  delete legacyPlanning.salesOrganization;
  latest = await save(legacyPlanning, latest.version);
  assert.deepEqual(latest.state.salesOrganization.forecastExpenseLinks, forecastLinks);
  assert.deepEqual(latest.state.planning, withAllocations.planning);

  const changedForecasts = structuredClone(latest.state);
  changedForecasts.planning.items = changedForecasts.planning.items.filter(item => item.id !== 'forecast-b');
  changedForecasts.planning.items.find(item => item.id === 'forecast-c').kind = 'income';
  changedForecasts.salesOrganization.forecastExpenseLinks.push({ forecastId: 'forecast-d', category: 'Operación' });
  latest = await save(changedForecasts, latest.version);
  assert.deepEqual(latest.state.salesOrganization.forecastExpenseLinks, [forecastLinks[0], { forecastId: 'forecast-d', category: 'Operación' }]);

  const removedForecast = structuredClone(latest.state);
  delete removedForecast.salesOrganization.forecastExpenseLinks;
  removedForecast.planning.items = removedForecast.planning.items.filter(item => item.id !== 'forecast-d');
  latest = await save(removedForecast, latest.version);
  assert.deepEqual(latest.state.salesOrganization.forecastExpenseLinks, [forecastLinks[0]]);

  const allocationBackup = JSON.parse(JSON.stringify(latest.state));
  const clearAllocations = structuredClone(latest.state);
  clearAllocations.salesOrganization.forecastExpenseLinks = [];
  latest = await save(clearAllocations, latest.version);
  assert.deepEqual(latest.state.salesOrganization.forecastExpenseLinks, []);
  assert.deepEqual(latest.state.planning, allocationBackup.planning);

  await as('service_role');
  const { version: allocationRestoreVersion } = await result(importSql, [organization, allocationBackup, latest.version]);
  await as('authenticated', editor);
  latest = await load();
  assert.equal(latest.version, allocationRestoreVersion);
  assert.deepEqual(latest.state, allocationBackup, 'Snapshot restoration recovers forecast allocations and prior associations');

  const olderSnapshot = structuredClone(latest.state);
  delete olderSnapshot.planning;
  delete olderSnapshot.salesOrganization;
  await as('service_role');
  await result(importSql, [organization, olderSnapshot, latest.version]);
  await as('authenticated', editor);
  latest = await load();
  assert.equal(latest.state.planning, undefined);
  assert.deepEqual(latest.state.salesOrganization.forecastExpenseLinks, [], 'Importing a snapshot without planning drops stale forecast metadata');

  await save({ ...allocationBackup, bankReconciliation: { version: 1, movements: [] } }, latest.version);
  const beforeOfferUpgrade = await load();
  await db.exec('reset role');
  await migrate('202612010028_supplier_offers.sql');
  await as('authenticated', editor);
  assert.deepEqual(await load(), beforeOfferUpgrade, 'Supplier offers migration does not rewrite existing workspaces');

  const notes = [
    { id: 'e3400000-0000-4000-8000-000000000001', projectId: 'project', supplier: 'Materiales Norte',
      contact: 'Elena', date: '2025-03-03', amount: 350.25, fulfillment: 'pickup', expectedDate: '2025-03-10',
      status: 'received', summary: 'Corte incluido.\nRecogida en el almacén.', requirements: 'Pasar medidas por WhatsApp.',
      forecastId: 'forecast-a' },
    { id: 'e3400000-0000-4000-8000-000000000002', projectId: 'different-project', supplier: 'Materiales Sur',
      contact: '', date: '2025-03-04', amount: null, fulfillment: '', expectedDate: '',
      status: 'requested', summary: '', requirements: '' },
  ];
  const withOffers = { ...beforeOfferUpgrade.state, supplierOffers: { version: 1, offers: notes } };
  latest = await save(withOffers, beforeOfferUpgrade.version);
  assert.deepEqual(latest.state, withOffers, 'Saving offers preserves other workspace records and creates no costs or forecasts');

  const invalidOffers = [
    state => state.supplierOffers = null,
    state => state.supplierOffers.version = 2,
    state => state.supplierOffers.extra = [],
    state => state.supplierOffers.offers = {},
    state => state.supplierOffers.offers.push({ ...notes[0] }),
    state => state.supplierOffers.offers[0].id = 'invalid',
    state => state.supplierOffers.offers[0].projectId = 'absent-project',
    state => state.supplierOffers.offers[0].supplier = 'Sin recortar ',
    state => state.supplierOffers.offers[0].contact = 'Teléfono\u0009interno',
    state => state.supplierOffers.offers[0].date = '2200-01-01',
    state => state.supplierOffers.offers[0].expectedDate = '2025-02-31',
    state => state.supplierOffers.offers[0].amount = 250.001,
    state => state.supplierOffers.offers[0].amount = -50,
    state => state.supplierOffers.offers[0].amount = '350.25',
    state => state.supplierOffers.offers[0].amount = 100000000.01,
    state => state.supplierOffers.offers[0].fulfillment = 'delivery-without-date',
    state => state.supplierOffers.offers[0].status = 'paid',
    state => state.supplierOffers.offers[0].summary = 'a'.repeat(2001),
    state => state.supplierOffers.offers[0].requirements = 'Notas\u0007invalidadas',
    state => state.supplierOffers.offers[0].forecastId = null,
    state => state.supplierOffers.offers[0].unrelated = true,
    state => { delete state.supplierOffers.offers[1].amount; },
  ];
  for (const change of invalidOffers) {
    const invalid = structuredClone(withOffers);
    change(invalid);
    await deny(saveSql, [organization, invalid, latest.version], '22023');
  }
  assert.equal((await load()).version, latest.version, 'Rejected offers do not consume a version');
  await deny(saveSql, [organization, withOffers, beforeOfferUpgrade.version], 'PT409');
  await deny(importSql, [organization, withOffers, latest.version], '42501');
  await as('authenticated', editor, 'aal1');
  await deny(saveSql, [organization, withOffers, latest.version], '42501');
  await as('authenticated', editor);

  const legacyOfferSave = structuredClone(latest.state);
  delete legacyOfferSave.supplierOffers;
  delete legacyOfferSave.planning;
  delete legacyOfferSave.salesOrganization;
  delete legacyOfferSave.bankReconciliation;
  latest = await save(legacyOfferSave, latest.version);
  assert.deepEqual(latest.state, withOffers, 'Old clients preserve offers, saved projections, allocations and bank data');

  const forecastRemoval = structuredClone(latest.state);
  forecastRemoval.planning.items = forecastRemoval.planning.items.filter(item => item.id !== 'forecast-a');
  delete forecastRemoval.supplierOffers;
  latest = await save(forecastRemoval, latest.version);
  assert.deepEqual(latest.state.supplierOffers.offers, notes, 'A deleted forecast does not delete the original offer or conversation');
  assert.equal(latest.state.salesOrganization.forecastExpenseLinks.some(link => link.forecastId === 'forecast-a'), false);

  const offerBackup = structuredClone(latest.state);
  latest = await save({ ...latest.state, supplierOffers: { version: 1, offers: [] } }, latest.version);
  assert.deepEqual(latest.state.supplierOffers.offers, []);
  await as('service_role');
  const { version: restoredOffersVersion } = await result(importSql, [organization, offerBackup, latest.version]);
  await as('authenticated', editor);
  latest = await load();
  assert.equal(latest.version, restoredOffersVersion);
  assert.deepEqual(latest.state, offerBackup, 'Restoring saved offers does not change canonical expenditure records');

  const legacyOfferImport = structuredClone(latest.state);
  delete legacyOfferImport.supplierOffers;
  await as('service_role');
  await result(importSql, [organization, legacyOfferImport, latest.version]);
  await as('authenticated', editor);
  assert.deepEqual((await load()).state, offerBackup, 'Importing an older snapshot without offers preserves existing notes');

  const beforeTagsUpgrade = await load();
  await db.exec('reset role');
  await migrate('202612010029_supplier_offer_tags.sql');
  await as('authenticated', editor);
  assert.deepEqual(await load(), beforeTagsUpgrade, 'Tags migration preserves existing untagged supplier offers');

  const tagId = index => `e3500000-0000-4000-8000-${String(index).padStart(12, '0')}`;
  const tags = [
    { id: tagId(1), projectId: 'project', name: 'Felpudos' },
    { id: tagId(2), projectId: 'project', name: 'Instalación' },
    { id: tagId(3), projectId: 'different-project', name: 'Felpudos' },
  ];
  const withTags = structuredClone(beforeTagsUpgrade.state);
  withTags.supplierOffers.tags = tags;
  withTags.supplierOffers.offers[0].tagIds = [tags[0].id, tags[1].id];
  withTags.supplierOffers.offers[1].tagIds = [tags[2].id];
  latest = await save(withTags, beforeTagsUpgrade.version);
  assert.deepEqual(latest.state, withTags, 'Offers may have multiple tags, and names may repeat across projects');

  const invalidTags = [
    state => state.supplierOffers.tags = null,
    state => state.supplierOffers.tags[0].id = 'bad-id',
    state => state.supplierOffers.tags[0].name = ' Felpudos',
    state => state.supplierOffers.tags[0].name = 'a'.repeat(49),
    state => state.supplierOffers.tags[0].name = '\u0301',
    state => state.supplierOffers.tags[0].name = 'A\tB',
    state => state.supplierOffers.tags[0].extra = false,
    state => state.supplierOffers.tags[0].projectId = 'absent-project',
    state => state.supplierOffers.tags[2].id = tags[0].id,
    state => state.supplierOffers.tags[0].name = 'INSTALACION',
    state => state.supplierOffers.tags.push(...Array.from({ length: 99 }, (_, i) =>
      ({ id: tagId(i + 10), projectId: 'project', name: `Material ${i + 1}` }))),
    state => state.supplierOffers.offers[0].tagIds = null,
    state => state.supplierOffers.offers[0].tagIds = [tags[2].id],
    state => state.supplierOffers.offers[0].tagIds.push(tags[0].id),
    state => state.supplierOffers.offers[0].tagIds.push(tagId(99)),
    state => state.supplierOffers.offers[0].tagIds = Array(21).fill(tags[0].id),
    state => state.supplierOffers.offers[0].tagIds = [13],
  ];
  for (const change of invalidTags) {
    const invalid = structuredClone(withTags);
    change(invalid);
    await deny(saveSql, [organization, invalid, latest.version], '22023');
  }
  assert.equal((await load()).version, latest.version, 'Rejected tags preserve the saved version');
  await deny(saveSql, [organization, withTags, beforeTagsUpgrade.version], 'PT409');
  await deny(importSql, [organization, withTags, latest.version], '42501');

  const olderTagSave = structuredClone(latest.state);
  delete olderTagSave.supplierOffers.tags;
  for (const offer of olderTagSave.supplierOffers.offers) delete offer.tagIds;
  olderTagSave.supplierOffers.offers[0].summary += '\nConfirmar medidas.';
  latest = await save(olderTagSave, latest.version);
  assert.deepEqual(latest.state.supplierOffers.tags, tags, 'Older saves preserve omitted tags');
  assert.deepEqual(latest.state.supplierOffers.offers[0].tagIds, [tags[0].id, tags[1].id]);
  assert.equal(latest.state.supplierOffers.offers[0].summary, olderTagSave.supplierOffers.offers[0].summary);
  const tagsBackup = structuredClone(latest.state);

  const clearTagsOnOffer = structuredClone(latest.state);
  clearTagsOnOffer.supplierOffers.offers[0].tagIds = [];
  latest = await save(clearTagsOnOffer, latest.version);
  assert.deepEqual(latest.state.supplierOffers.offers[0].tagIds, [], 'An explicit empty array clears tags only on the edited offer');
  assert.deepEqual(latest.state.supplierOffers.offers[1].tagIds, [tags[2].id]);
  assert.deepEqual(latest.state.supplierOffers.tags, tags);

  const tagsWithoutOffers = { ...latest.state, supplierOffers: { version: 1, offers: [], tags } };
  latest = await save(tagsWithoutOffers, latest.version);
  assert.deepEqual(latest.state, tagsWithoutOffers, 'A project can define tags before recording any offers');
  await as('service_role');
  await result(importSql, [organization, tagsBackup, latest.version]);
  await as('authenticated', editor);
  latest = await load();
  assert.deepEqual(latest.state, tagsBackup, 'Restoring a tagged snapshot restores its assignments and preserves canonical records');

  await as('service_role');
  await result(importSql, [organization, olderTagSave, latest.version]);
  await as('authenticated', editor);
  assert.deepEqual((await load()).state, olderTagSave, 'A snapshot with untagged offers restores its explicit old sidecar without current tags');

  console.log('Project links, forecast allocations, supplier offers and tags PostgreSQL checks passed.');
} finally {
  await db.close();
}
