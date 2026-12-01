-- Existing expense records keep their document totals and original receipts.
-- Partial payments use dated cash movements and preserve a separate due date.
begin;

create function orquivia_private.valid_state_expenses_with_partial_payments(p_state jsonb) returns boolean
language plpgsql stable set search_path='' as $$
declare
  expense jsonb;
  checked_expenses jsonb:='[]'::jsonb;
  date_field text;
  expected_cash numeric;
  paid_cash numeric;
  last_payment text;
begin
  if not (p_state ? 'expenses') then
    return orquivia_private.valid_state_expenses_quick_v2(p_state);
  end if;
  if jsonb_typeof(p_state->'expenses') is distinct from 'array' or jsonb_array_length(p_state->'expenses')>10000 then return false; end if;
  for expense in select item from jsonb_array_elements(p_state->'expenses') item loop
    foreach date_field in array array['dueDate','originalDueDate'] loop
      if expense ? date_field and expense->date_field <> 'null'::jsonb
        and (jsonb_typeof(expense->date_field) is distinct from 'string'
          or (expense->>date_field<>'' and not orquivia_private.valid_date(expense->>date_field))) then return false; end if;
    end loop;

    if expense->>'paymentStatus'='pending' and expense ? 'cashMovements' then
      if coalesce(expense->>'kind','expense')<>'expense' or coalesce(expense->>'paidDate','')<>''
        or jsonb_typeof(expense->'cashMovements') is distinct from 'array'
        or jsonb_array_length(expense->'cashMovements') not between 1 and 100 then return false; end if;

      if jsonb_typeof(coalesce(expense->'cashAmount',expense->'total')) is distinct from 'number' then return false; end if;
      expected_cash:=coalesce(expense->>'cashAmount',expense->>'total')::numeric;
      if expected_cash>90071992547409.91 or expected_cash<>round(expected_cash,2) then return false; end if;
      if exists(select 1 from jsonb_array_elements(expense->'cashMovements') movement
        where jsonb_typeof(movement->'amount') is distinct from 'number' or (movement->>'amount')::numeric<=0
      ) then return false; end if;
      select sum((movement->>'amount')::numeric),max(movement->>'date') into paid_cash,last_payment
        from jsonb_array_elements(expense->'cashMovements') movement;
      if paid_cash<=0 or paid_cash>=expected_cash then return false; end if;

      -- Only the validation copy is adapted to the old paid-only checker.
      expense:=expense||jsonb_build_object('paymentStatus','paid','paidDate',last_payment,'cashAmount',paid_cash);
    end if;
    checked_expenses:=checked_expenses||jsonb_build_array(expense);
  end loop;
  return orquivia_private.valid_state_expenses_quick_v2(jsonb_set(p_state,'{expenses}',checked_expenses));
exception when others then return false;
end; $$;

-- Update the existing validator in place so every later wrapper retains its checks.
create or replace function orquivia_private.valid_state_vat_documents_v3(p_state jsonb) returns boolean
language plpgsql stable set search_path='' as $$
declare expense jsonb;
begin
  if not orquivia_private.valid_state_expenses_with_partial_payments(p_state) then return false; end if;
  if p_state ? 'expenses' then
    for expense in select item from jsonb_array_elements(p_state->'expenses') item loop
      if expense ? 'vatDocumentStatus' and (
        jsonb_typeof(expense->'vatDocumentStatus') is distinct from 'string'
        or expense->>'vatDocumentStatus' not in ('included-unitemized','not-stated')
        or expense->'vatReviewNeeded' is distinct from 'true'::jsonb) then return false; end if;
    end loop;
  end if;
  return true;
exception when others then return false;
end; $$;

alter function orquivia_private.record_change_fields(text,jsonb,jsonb) rename to record_change_fields_before_supplier_payments;
create function orquivia_private.record_change_fields(p_type text,p_old jsonb,p_new jsonb) returns text[]
language plpgsql immutable set search_path='' as $$
declare fields text[]; date_field text;
begin
  fields:=orquivia_private.record_change_fields_before_supplier_payments(p_type,p_old,p_new);
  if p_type='expense' then
    foreach date_field in array array['dueDate','originalDueDate'] loop
      if p_old->date_field is distinct from p_new->date_field then fields:=array_append(fields,date_field); end if;
    end loop;
  end if;
  return fields;
end; $$;

revoke all on function orquivia_private.valid_state_expenses_with_partial_payments(jsonb),
  orquivia_private.record_change_fields(text,jsonb,jsonb),
  orquivia_private.record_change_fields_before_supplier_payments(text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function orquivia_private.valid_state_expenses_with_partial_payments(jsonb),
  orquivia_private.record_change_fields(text,jsonb,jsonb),
  orquivia_private.record_change_fields_before_supplier_payments(text,jsonb,jsonb) to service_role;
-- A reconciled bank movement points to exactly one recorded cash event.
-- The sidecar itself only describes the extract, so it never adds cash to the ledger.
create function orquivia_private.bank_reconciliation_matches(reconciliation jsonb, workspace jsonb) returns setof text
language sql stable set search_path='' as $$
  with movements as (
    select movement->>'id' as id,movement->>'date' as cash_date,(movement->>'amount')::numeric as cash_amount,
      movement->'link'->>'kind' as kind,movement->'link'->>'recordId' as record_id,movement->'link'->>'paymentId' as payment_id
    from jsonb_array_elements(reconciliation->'movements') movement where jsonb_typeof(movement->'link')='object'
  )
  select m.id from movements m
  join jsonb_array_elements(workspace->'payments') p on p->>'id'=m.payment_id and p->>'documentId'=m.record_id
    and p->>'date'=m.cash_date and (p->>'amount')::numeric=m.cash_amount
  where m.kind='receipt'
  union all
  select m.id from movements m
  join jsonb_array_elements(coalesce(workspace->'expenses','[]'::jsonb)) e on e->>'id'=m.record_id
  join lateral jsonb_array_elements(coalesce(e->'cashMovements','[]'::jsonb)) p on p->>'id'=m.payment_id
    and p->>'date'=m.cash_date and -(p->>'amount')::numeric=m.cash_amount
  where m.kind='expense-payment'
  union all
  select m.id from movements m
  join jsonb_array_elements(coalesce(workspace->'expenses','[]'::jsonb)) e on e->>'id'=m.record_id
    and e->>'paidDate'=m.cash_date and -coalesce(e->>'cashAmount',e->>'total')::numeric=m.cash_amount
  where m.kind='expense-history' and e->>'paymentStatus'='paid' and not(e ? 'cashMovements');
$$;

create function orquivia_private.valid_bank_reconciliation(reconciliation jsonb, workspace jsonb) returns boolean
language plpgsql stable set search_path='' as $$
declare bank_row jsonb; link jsonb;
begin
  if not orquivia_private.planning_shape(reconciliation,array['version','movements'])
    or reconciliation->'version' is distinct from '1'::jsonb
    or jsonb_typeof(reconciliation->'movements') is distinct from 'array'
    or jsonb_array_length(reconciliation->'movements')>10000 then return false; end if;
  for bank_row in select item from jsonb_array_elements(reconciliation->'movements') item loop
    if not orquivia_private.planning_shape(bank_row-'link',array['id','date','label','amount','source'])
      or jsonb_typeof(bank_row->'id') is distinct from 'string'
      or bank_row->>'id' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or jsonb_typeof(bank_row->'date') is distinct from 'string' or not orquivia_private.valid_date(bank_row->>'date')
      or not orquivia_private.planning_text(bank_row->'label',240,true)
      or not orquivia_private.planning_number(bank_row->'amount',-90071992547409.91,90071992547409.91)
      or bank_row->'amount'='0'::jsonb
      or jsonb_typeof(bank_row->'source') is distinct from 'string'
      or bank_row->>'source' not in ('csv','manual') then return false; end if;

    link:=bank_row->'link';
    if link is null or link='null'::jsonb then continue; end if;
    if not orquivia_private.planning_shape(link-array['paymentId','forecastId','forecastDate'],array['kind','recordId'])
      or jsonb_typeof(link->'kind') is distinct from 'string'
      or link->>'kind' not in ('receipt','expense-payment','expense-history')
      or not orquivia_private.planning_id(link->'recordId',160) then return false; end if;
    if link->>'kind'='expense-history' then
      if link ? 'paymentId' then return false; end if;
    elsif not orquivia_private.planning_id(link->'paymentId',160) then return false;
    end if;
    if link ?| array['forecastId','forecastDate'] then
      if link->>'kind'<>'expense-payment' or not orquivia_private.planning_id(link->'forecastId',160)
        or jsonb_typeof(link->'forecastDate') is distinct from 'string' or not orquivia_private.valid_date(link->>'forecastDate') then return false; end if;
    end if;
  end loop;

  if (select count(*)<>count(distinct movement->>'id') from jsonb_array_elements(reconciliation->'movements') movement)
    or exists (
      select 1 from jsonb_array_elements(reconciliation->'movements') movement
      where jsonb_typeof(movement->'link')='object'
      group by movement->'link'->>'kind',movement->'link'->>'recordId',movement->'link'->>'paymentId'
      having count(*)>1
    ) then return false; end if;

  return not exists (
    select 1 from jsonb_array_elements(reconciliation->'movements') movement
    left join orquivia_private.bank_reconciliation_matches(reconciliation,workspace) as evidence(id) on evidence.id=movement->>'id'
    where jsonb_typeof(movement->'link')='object' and evidence.id is null
  );
exception when others then return false;
end; $$;

alter function orquivia_private.valid_state(jsonb) rename to valid_state_before_bank_reconciliation;
create function orquivia_private.valid_state(p_state jsonb) returns boolean
language sql stable set search_path='' as $$
  select orquivia_private.valid_state_before_bank_reconciliation(p_state)
    and (not(p_state ? 'bankReconciliation') or orquivia_private.valid_bank_reconciliation(p_state->'bankReconciliation',p_state));
$$;

alter table public.orquivia_team_workspaces add constraint orquivia_workspace_bank_reconciliation_valid
  check(not(state ? 'bankReconciliation') or orquivia_private.valid_bank_reconciliation(state->'bankReconciliation',state));

-- Legacy payloads omit this sidecar. Retain the imported rows and reopen a
-- previously matched row if its recorded cash evidence has since changed.
create function orquivia_private.preserve_bank_reconciliation(previous jsonb, next_state jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare old_reconciliation jsonb; reconciliation jsonb; movements jsonb;
begin
  old_reconciliation:=previous->'bankReconciliation';
  if old_reconciliation is null then return next_state; end if;
  reconciliation:=coalesce(next_state->'bankReconciliation',old_reconciliation);
  if jsonb_typeof(reconciliation->'movements') is distinct from 'array'
    or jsonb_array_length(reconciliation->'movements')>10000 then return next_state; end if;

  select coalesce(jsonb_agg(case
    when old_movement.value is not null and jsonb_typeof(movement.value->'link')='object' and evidence.id is null
      then movement.value-'link'
    else movement.value end order by movement.position),'[]'::jsonb)
  into movements
  from jsonb_array_elements(reconciliation->'movements') with ordinality as movement(value,position)
  left join jsonb_array_elements(old_reconciliation->'movements') old_movement(value) on old_movement.value=movement.value
  left join (select distinct id from orquivia_private.bank_reconciliation_matches(reconciliation,next_state) as matches(id)) evidence
    on evidence.id=movement.value->>'id';

  return jsonb_set(next_state,'{bankReconciliation}',jsonb_set(reconciliation,'{movements}',movements));
exception when others then return next_state;
end; $$;

-- Existing workspace CAS wrappers also protect the bank sidecar and its
-- canonical records; each reconciliation is committed as one workspace write.
create or replace function orquivia_private.save_team(p_organization_id uuid,p_state jsonb,p_expected_version bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare previous jsonb; previous_version bigint; member_role text;
begin
  member_role:=orquivia_private.require_member(p_organization_id);
  if member_role not in ('admin','editor') then raise exception 'WRITE_ACCESS_REQUIRED' using errcode='42501'; end if;
  select state,version into previous,previous_version from public.orquivia_team_workspaces
    where organization_id=p_organization_id for update;
  if previous_version is distinct from p_expected_version then raise exception 'VERSION_CONFLICT' using errcode='PT409'; end if;
  return orquivia_private.save_team_before_sales_organization(p_organization_id,
    orquivia_private.preserve_sales_organization(previous,orquivia_private.preserve_bank_reconciliation(previous,p_state)),p_expected_version);
end; $$;

create or replace function public.import_orquivia_state(p_organization_id uuid,p_state jsonb,p_expected_version bigint) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare previous jsonb; previous_version bigint;
begin
  select state,version into previous,previous_version from public.orquivia_team_workspaces
    where organization_id=p_organization_id for update;
  if previous_version is distinct from p_expected_version then raise exception 'VERSION_CONFLICT' using errcode='PT409'; end if;
  return public.import_orquivia_state_before_sales_organization(p_organization_id,
    orquivia_private.preserve_sales_organization(previous,orquivia_private.preserve_bank_reconciliation(previous,p_state)),p_expected_version);
end; $$;

revoke all on function orquivia_private.bank_reconciliation_matches(jsonb,jsonb),
  orquivia_private.valid_bank_reconciliation(jsonb,jsonb),orquivia_private.valid_state(jsonb),
  orquivia_private.valid_state_before_bank_reconciliation(jsonb),orquivia_private.preserve_bank_reconciliation(jsonb,jsonb)
  from public,anon,authenticated;
grant execute on function orquivia_private.bank_reconciliation_matches(jsonb,jsonb),
  orquivia_private.valid_bank_reconciliation(jsonb,jsonb),orquivia_private.valid_state(jsonb),
  orquivia_private.valid_state_before_bank_reconciliation(jsonb),orquivia_private.preserve_bank_reconciliation(jsonb,jsonb) to service_role;

commit;
