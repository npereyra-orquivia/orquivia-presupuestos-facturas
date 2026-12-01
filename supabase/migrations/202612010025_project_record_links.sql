-- Add direct invoice and expense links within the versioned project sidecar.
-- Invoices that originate in a quote use that quote's project association.
begin;

alter function orquivia_private.valid_sales_organization(jsonb,jsonb) rename to valid_sales_organization_base;

create function orquivia_private.valid_sales_organization(p jsonb, workspace jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare invoices jsonb; expenses jsonb;
begin
  if not orquivia_private.valid_sales_organization_base(p - array['invoiceLinks','expenseLinks'],workspace)
    then return false; end if;
  invoices:=coalesce(p->'invoiceLinks','[]'::jsonb);
  expenses:=coalesce(p->'expenseLinks','[]'::jsonb);
  if jsonb_typeof(invoices) is distinct from 'array' or jsonb_array_length(invoices)>10000
    or jsonb_typeof(expenses) is distinct from 'array' or jsonb_array_length(expenses)>10000 then return false; end if;

  if exists (
    select 1 from jsonb_array_elements(invoices) link
    where not orquivia_private.planning_shape(link,array['invoiceId','projectId'])
      or not orquivia_private.planning_id(link->'invoiceId',160)
      or not orquivia_private.planning_id(link->'projectId')
  ) or (select count(*)<>count(distinct link->>'invoiceId') from jsonb_array_elements(invoices) link)
    then return false; end if;

  if exists (
    select 1 from jsonb_array_elements(expenses) link
    where not orquivia_private.planning_shape(link,array['expenseId','projectId'])
      or not orquivia_private.planning_id(link->'expenseId',160)
      or not orquivia_private.planning_id(link->'projectId')
  ) or (select count(*)<>count(distinct link->>'expenseId') from jsonb_array_elements(expenses) link)
    then return false; end if;

  return not exists (
    select 1
    from jsonb_array_elements(invoices) link
    left join jsonb_array_elements(workspace->'documents') invoice on invoice->>'id'=link->>'invoiceId'
    left join jsonb_array_elements(p->'projects') project on project->>'id'=link->>'projectId'
    where project is null or invoice is null or invoice->>'kind' is distinct from 'invoice'
      or coalesce(invoice->>'quoteId','')<>''
      or project->>'clientId' is distinct from invoice->>'clientId'
  ) and not exists (
    select 1
    from jsonb_array_elements(expenses) link
    left join jsonb_array_elements(coalesce(workspace->'expenses','[]'::jsonb)) expense on expense->>'id'=link->>'expenseId'
    left join jsonb_array_elements(p->'projects') project on project->>'id'=link->>'projectId'
    where project is null or expense is null
  );
exception when others then return false;
end; $$;

-- Repoint the constraint to the new validator instead of its pre-upgrade OID.
alter table public.orquivia_team_workspaces
  drop constraint orquivia_workspace_sales_organization_valid,
  add constraint orquivia_workspace_sales_organization_valid
  check(not(state ? 'salesOrganization') or orquivia_private.valid_sales_organization(state->'salesOrganization',state));

-- The existing save and restore wrappers already call this function under the
-- workspace CAS lock. Omitted arrays are a legacy payload; [] means unlink.
create or replace function orquivia_private.preserve_sales_organization(previous jsonb, next_state jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare old_sales jsonb; sales jsonb;
begin
  if not(previous ? 'salesOrganization') then return next_state; end if;
  old_sales:=previous->'salesOrganization';
  sales:=next_state->'salesOrganization';
  if jsonb_typeof(next_state->'documents') is distinct from 'array' then return next_state; end if;
  if sales is null then
    sales:=jsonb_set(old_sales,'{quoteLinks}',coalesce((
      select jsonb_agg(link.value order by link.position)
      from jsonb_array_elements(old_sales->'quoteLinks') with ordinality as link(value,position)
      where exists(select 1 from jsonb_array_elements(next_state->'documents') doc
        where doc->>'kind'='quote' and doc->>'id'=link.value->>'quoteId')
    ),'[]'::jsonb)) - array['invoiceLinks','expenseLinks'];
  end if;
  if jsonb_typeof(sales) is distinct from 'object' then return next_state; end if;

  if old_sales ? 'invoiceLinks' and not(sales ? 'invoiceLinks') then
    sales:=jsonb_set(sales,'{invoiceLinks}',coalesce((
      select jsonb_agg(link.value order by link.position)
      from jsonb_array_elements(old_sales->'invoiceLinks') with ordinality as link(value,position)
      where exists(select 1 from jsonb_array_elements(next_state->'documents') invoice
        where invoice->>'kind'='invoice' and invoice->>'id'=link.value->>'invoiceId' and coalesce(invoice->>'quoteId','')='')
    ),'[]'::jsonb));
  end if;
  if old_sales ? 'expenseLinks' and not(sales ? 'expenseLinks')
    and (not(next_state ? 'expenses') or jsonb_typeof(next_state->'expenses')='array') then
    sales:=jsonb_set(sales,'{expenseLinks}',coalesce((
      select jsonb_agg(link.value order by link.position)
      from jsonb_array_elements(old_sales->'expenseLinks') with ordinality as link(value,position)
      where exists(select 1 from jsonb_array_elements(coalesce(next_state->'expenses','[]'::jsonb)) expense
        where expense->>'id'=link.value->>'expenseId')
    ),'[]'::jsonb));
  end if;
  return jsonb_set(next_state,'{salesOrganization}',sales);
end; $$;

revoke all on function orquivia_private.valid_sales_organization_base(jsonb,jsonb),
  orquivia_private.valid_sales_organization(jsonb,jsonb),orquivia_private.preserve_sales_organization(jsonb,jsonb)
  from public,anon,authenticated;
grant execute on function orquivia_private.valid_sales_organization_base(jsonb,jsonb),
  orquivia_private.valid_sales_organization(jsonb,jsonb),orquivia_private.preserve_sales_organization(jsonb,jsonb) to service_role;

commit;
