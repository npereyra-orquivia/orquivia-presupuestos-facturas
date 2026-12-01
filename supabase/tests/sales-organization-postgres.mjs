import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = await PGlite.create();
const owner = 'e1000000-0000-4000-8000-000000000001';
const editor = 'e1000000-0000-4000-8000-000000000002';
const organization = 'e2000000-0000-4000-8000-000000000001';
const migrations = new URL('../migrations/', import.meta.url);
const upgrade = '202612010024_sales_organization.sql';
const loadSql = 'select public.load_orquivia_workspace() as result';
const saveSql = 'select public.save_orquivia_team_state($1,$2,$3) as result';
const importSql = 'select public.import_orquivia_state($1,$2,$3) as result';

const result = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
const load = () => result(loadSql);
const save = (state, version) => result(saveSql, [organization, state, version]);
const denied = (sql, params, code) => assert.rejects(db.query(sql, params), error => error.code === code);

async function as(role, id = owner, aal = 'aal2') {
  await db.exec(`reset role; set role ${role}`);
  await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: id, role, aal })]);
}

async function migrate(name) {
  const sql = await readFile(new URL(name, migrations), 'utf8');
  await db.exec(sql.replace('create extension if not exists supabase_vault with schema vault;', ''));
}

const draft = (id, kind, clientId) => ({ id, kind, clientId, number: '', status: 'draft', date: '2025-03-01',
  items: [{ description: 'Servicio', quantity: 1, price: 250 }], vat: 21, discount: 0, withholding: 0 });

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
  await db.query('select public.bootstrap_orquivia_team($1,$2,$3,$4)', [owner, editor, 'Fixture business', organization]);
  await db.query('update public.orquivia_organizations set require_mfa=true where id=$1', [organization]);
  await as('authenticated', editor);
  let workspace = await load();
  workspace = await save({ ...workspace.state, clients: [{ id: 'one', name: 'Cliente existente' }, { id: 'two', name: 'Otro' }],
    documents: [draft('quote', 'quote', 'one'), draft('invoice', 'invoice', 'one'), draft('other-client', 'quote', 'two'), draft('independent', 'quote', 'two')] }, workspace.version);
  const before = await load();
  await db.exec('reset role');
  await migrate(upgrade);
  await as('authenticated', editor);
  assert.deepEqual(await load(), before, 'Migration is additive and conserves legacy data and the workspace version');

  const sales = { version: 1, projects: [{ id: 'project', name: 'Proyecto', clientId: 'one', startDate: '2025-03-01', endDate: '2025-09-01' }],
    incomeCategories: [{ id: 'services', name: 'Servicios' }], quoteLinks: [
      { quoteId: 'quote', projectId: 'project', incomeCategoryId: 'services' },
      { quoteId: 'independent', incomeCategoryId: 'services' },
    ] };
  workspace = await save({ ...before.state, salesOrganization: sales }, before.version);
  assert.deepEqual(workspace.state.salesOrganization, sales);
  assert.deepEqual(workspace.state.documents, before.state.documents);
  const savedVersion = workspace.version;
  const invalidUpdates = [
    state => state.salesOrganization = null,
    state => state.salesOrganization.projects[0].clientId = 'absent',
    state => state.salesOrganization.projects[0].endDate = '2025-02-28',
    state => state.salesOrganization.projects[0].startDate = '2025-02-30',
    state => state.salesOrganization.incomeCategories[0].kind = 'expense',
    state => state.salesOrganization.incomeCategories.push({ ...state.salesOrganization.incomeCategories[0] }),
    state => state.salesOrganization.incomeCategories.push({ id: 'other', name: 'sERVICIOS' }),
    state => state.salesOrganization.quoteLinks[0].incomeCategoryId = 'missing',
    state => state.salesOrganization.quoteLinks[0].projectId = null,
    state => state.salesOrganization.quoteLinks[0].quoteId = 'invoice',
    state => state.salesOrganization.quoteLinks[0].quoteId = 'other-client',
    state => state.salesOrganization.quoteLinks[0] = { quoteId: 'quote' },
    state => state.salesOrganization.quoteLinks.push({ ...state.salesOrganization.quoteLinks[0] }),
  ];
  for (const update of invalidUpdates) {
    const invalid = structuredClone(workspace.state);
    update(invalid);
    await denied(saveSql, [organization, invalid, savedVersion], '22023');
  }
  assert.equal((await load()).version, savedVersion);
  await denied(saveSql, [organization, workspace.state, before.version], 'PT409');
  await denied(importSql, [organization, workspace.state, savedVersion], '42501');
  await as('authenticated', editor, 'aal1');
  await denied(saveSql, [organization, workspace.state, savedVersion], '42501');
  await as('authenticated', editor);

  const oldClient = structuredClone(workspace.state);
  delete oldClient.salesOrganization;
  oldClient.clients[0].name = 'Renombrado desde v1.12';
  workspace = await save(oldClient, workspace.version);
  assert.deepEqual(workspace.state.salesOrganization, sales);
  const mismatchedLegacyDraft = structuredClone(workspace.state);
  delete mismatchedLegacyDraft.salesOrganization;
  mismatchedLegacyDraft.documents.find(document => document.id === 'quote').clientId = 'two';
  await denied(saveSql, [organization, mismatchedLegacyDraft, workspace.version], '22023');
  const issued = await result('select public.issue_orquivia_document($1,$2,$3) as result', [organization, 'quote', workspace.version]);
  assert.equal(issued.state.documents.find(document => document.id === 'quote').status, 'ready');
  assert.deepEqual(issued.state.salesOrganization, sales);
  workspace = await load();

  const editedProject = structuredClone(workspace.state);
  editedProject.salesOrganization.projects[0].name = 'Proyecto actualizado';
  workspace = await save(editedProject, workspace.version);
  const latestSales = structuredClone(workspace.state.salesOrganization);
  const legacyAfterProjectEdit = structuredClone(workspace.state);
  delete legacyAfterProjectEdit.salesOrganization;
  legacyAfterProjectEdit.clients[0].name = 'Cliente actualizado';
  workspace = await save(legacyAfterProjectEdit, workspace.version);
  assert.deepEqual(workspace.state.salesOrganization, latestSales, 'A legacy save keeps recent project edits when client IDs still match');

  const prune = structuredClone(workspace.state);
  delete prune.salesOrganization;
  prune.documents = prune.documents.filter(document => document.id !== 'independent');
  workspace = await save(prune, workspace.version);
  assert.deepEqual(workspace.state.salesOrganization.quoteLinks, sales.quoteLinks.slice(0, 1));
  assert.deepEqual(workspace.state.salesOrganization.projects, latestSales.projects);

  const exported = JSON.parse(JSON.stringify(workspace.state));
  await as('service_role');
  await denied('update public.orquivia_team_workspaces set state=$1 where organization_id=$2',
    [{ ...exported, salesOrganization: { ...exported.salesOrganization, projects: [] } }, organization], '23514');
  await result(importSql, [organization, exported, workspace.version]);
  const restored = await result('select state as result from public.orquivia_team_workspaces where organization_id=$1', [organization]);
  assert.deepEqual(restored.salesOrganization, exported.salesOrganization);
  assert.deepEqual(restored.documents, exported.documents);
  const legacyExport = structuredClone(exported);
  delete legacyExport.salesOrganization;
  await result(importSql, [organization, legacyExport, workspace.version + 1]);
  const restoredLegacy = await result('select state as result from public.orquivia_team_workspaces where organization_id=$1', [organization]);
  assert.deepEqual(restoredLegacy.salesOrganization, exported.salesOrganization);
  const isolated = 'e2000000-0000-4000-8000-000000000002';
  const isolatedOwner = 'e1000000-0000-4000-8000-000000000003';
  const isolatedEditor = 'e1000000-0000-4000-8000-000000000004';
  await db.exec(`reset role; insert into auth.users values('${isolatedOwner}','isolated-owner@example.test'),('${isolatedEditor}','isolated-editor@example.test');`);
  await as('service_role');
  await db.query('select public.bootstrap_orquivia_team($1,$2,$3,$4)', [isolatedOwner, isolatedEditor, 'Isolated recovery test', isolated]);
  await result(importSql, [isolated, exported, 1]);
  const recovered = await result('select state as result from public.orquivia_team_workspaces where organization_id=$1', [isolated]);
  assert.deepEqual(recovered, exported, 'A complete backup restores the original records and sidecar into an empty workspace');
  console.log('Sales organization PostgreSQL: migration, links, legacy, authorization, issue and import verified.');
} finally {
  await db.close();
}
