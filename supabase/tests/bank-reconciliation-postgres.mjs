import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = await PGlite.create();
const owner = 'e3100000-0000-4000-8000-000000000001';
const editor = 'e3100000-0000-4000-8000-000000000002';
const organization = 'e3200000-0000-4000-8000-000000000001';
const expenseId = 'e3300000-0000-4000-8000-000000000001';
const anotherExpenseId = 'e3300000-0000-4000-8000-000000000002';
const migrations = new URL('../migrations/', import.meta.url);
const upgrade = '202612010026_bank_reconciliation.sql';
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

const uuid = number => 'e3400000-0000-4000-8000-' + String(number).padStart(12, '0');
const row = (number, date, amount, link) => ({
  id: uuid(number), date, amount, label: 'Extracto ' + number, source: 'csv', ...(link && { link }),
});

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
  const paidExpense = expense(anotherExpenseId);
  paidExpense.paymentStatus = 'paid';
  paidExpense.paidDate = '2025-03-14';
  await save({
    ...latest.state,
    clients: [{ id: 'one', name: 'Cliente existente', taxId: 'FIXTURE-CLIENT', address: 'Dirección de prueba' }],
    documents: [draft('invoice', 'invoice', 'one')],
    expenses: [expense(expenseId), paidExpense],
  }, latest.version);
  latest = await load();
  await result('select public.issue_orquivia_document($1,$2,$3) as result', [organization, 'invoice', latest.version]);
  const before = await load();
  await db.exec('reset role');
  await migrate(upgrade);
  await as('authenticated', editor);
  assert.deepEqual(await load(), before, 'Migration preserves the existing workspace and its version');

  const withBank = structuredClone(before.state);
  withBank.payments = [{ id: 'partial-receipt', documentId: 'invoice', date: '2025-03-07', amount: 150, reference: 'Transferencia' }];
  const firstPartial = { id: uuid(101), date: '2025-03-12', amount: 40 };
  Object.assign(withBank.expenses[0], {
    cashMovements: [firstPartial],
    originalDueDate: '2025-03-31',
    dueDate: '2025-04-30',
  });
  const forecastExpense = {
    ...expense(uuid(102)), description: 'Pago contra previsión', date: '2025-03-22',
    base: 30, vatAmount: 0, vatReviewNeeded: true, total: 30,
    paymentStatus: 'paid', paidDate: '2025-03-22',
    cashMovements: [{ id: uuid(103), date: '2025-03-22', amount: 30 }],
  };
  withBank.expenses.push(forecastExpense);
  withBank.bankReconciliation = {
    version: 1,
    movements: [
      row(1, '2025-03-07', 150, { kind: 'receipt', recordId: 'invoice', paymentId: 'partial-receipt' }),
      row(2, firstPartial.date, -firstPartial.amount, { kind: 'expense-payment', recordId: expenseId, paymentId: firstPartial.id }),
      row(3, '2025-03-14', -121, { kind: 'expense-history', recordId: anotherExpenseId }),
      row(4, '2025-03-22', -30, {
        kind: 'expense-payment', recordId: forecastExpense.id, paymentId: uuid(103), forecastId: 'material', forecastDate: '2025-03-31',
      }),
      row(5, '2025-03-24', -15),
    ],
  };
  await as('service_role');
  await as('authenticated', editor);
  latest = await save(withBank, before.version);
  assert.deepEqual(latest.state, withBank, 'Save retains signed bank rows, canonical payments, and original and moved due dates');
  assert.equal(latest.state.expenses[0].paymentStatus, 'pending');

  const invalidUpdates = [
    state => state.bankReconciliation = null,
    state => state.bankReconciliation.movements[0].id = 'bad-bank-id',
    state => state.bankReconciliation.movements[4].label = '  ',
    state => state.bankReconciliation.movements[4].date = '2025-02-29',
    state => state.bankReconciliation.movements[4].amount = 0,
    state => state.bankReconciliation.movements[4].amount = 1.001,
    state => state.bankReconciliation.movements[4].source = 'unknown',
    state => state.bankReconciliation.movements.push({ ...state.bankReconciliation.movements[4] }),
    state => state.bankReconciliation.movements.push({ ...state.bankReconciliation.movements[0], id: uuid(6) }),
    state => state.bankReconciliation.movements[0].link.recordId = 'another-invoice',
    state => state.bankReconciliation.movements[0].amount = -150,
    state => state.bankReconciliation.movements[0].date = '2025-03-06',
    state => state.bankReconciliation.movements[1].link.paymentId = uuid(999),
    state => state.bankReconciliation.movements[2].link.paymentId = uuid(999),
    state => { delete state.bankReconciliation.movements[3].link.forecastDate; },
    state => state.bankReconciliation.movements[3].link.forecastDate = '2025-06-31',
    state => state.expenses[0].paidDate = '2025-03-12',
    state => state.expenses[0].originalDueDate = '2025-02-31',
    state => state.expenses[0].cashMovements[0].amount = 121,
    state => state.expenses[0].cashMovements[0].date = '9999-04-12',
  ];
  for (const [index, edit] of invalidUpdates.entries()) {
    const invalid = structuredClone(withBank);
    edit(invalid);
    await assert.rejects(save(invalid, latest.version), error => error.code === '22023', 'Invalid save case ' + (index + 1));
  }
  assert.equal((await load()).version, latest.version);
  await deny(saveSql, [organization, withBank, before.version], 'PT409');
  await deny(importSql, [organization, withBank, latest.version], '42501');

  const completed = structuredClone(latest.state);
  const finalPartial = { id: uuid(104), date: '2025-04-20', amount: 81 };
  completed.expenses[0].cashMovements.push(finalPartial);
  completed.expenses[0].paymentStatus = 'paid';
  completed.expenses[0].paidDate = finalPartial.date;
  completed.bankReconciliation.movements.push(row(6, finalPartial.date, -finalPartial.amount,
    { kind: 'expense-payment', recordId: expenseId, paymentId: finalPartial.id }));
  latest = await save(completed, latest.version);
  assert.deepEqual(latest.state, completed, 'Later payment closes exactly the unpaid balance and retains both bank links');

  const legacy = structuredClone(latest.state);
  delete legacy.bankReconciliation;
  legacy.payments = [];
  latest = await save(legacy, latest.version);
  assert.equal(latest.state.bankReconciliation.movements.length, completed.bankReconciliation.movements.length);
  assert.deepEqual(latest.state.bankReconciliation.movements[0], row(1, '2025-03-07', 150));
  assert.deepEqual(latest.state.bankReconciliation.movements[1], completed.bankReconciliation.movements[1]);

  const editWithSidecar = structuredClone(latest.state);
  editWithSidecar.expenses.find(item => item.id === anotherExpenseId).paidDate = '2025-03-13';
  latest = await save(editWithSidecar, latest.version);
  assert.deepEqual(latest.state.bankReconciliation.movements[2], row(3, '2025-03-14', -121));

  const backup = JSON.parse(JSON.stringify(latest.state));
  const explicitlyEmpty = { ...latest.state, bankReconciliation: { version: 1, movements: [] } };
  latest = await save(explicitlyEmpty, latest.version);
  assert.deepEqual(latest.state, explicitlyEmpty, 'Explicitly clearing bank rows leaves recorded cash intact');

  await as('service_role');
  const { version: importedVersion } = await result(importSql, [organization, backup, latest.version]);
  await as('authenticated', editor);
  const recovered = await load();
  assert.equal(recovered.version, importedVersion);
  assert.deepEqual(recovered.state, backup, 'Backup restoration restores the cleared bank evidence and retains canonical cash records');

  console.log('Bank reconciliation and partial expenses PostgreSQL checks passed.');
} finally {
  await db.close();
}
