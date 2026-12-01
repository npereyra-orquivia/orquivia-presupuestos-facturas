-- Forecast allocations add reporting metadata without changing the saved plan.
begin;

alter function orquivia_private.valid_sales_organization(jsonb,jsonb) rename to valid_sales_organization_before_forecast_expenses;
create function orquivia_private.valid_sales_organization(sales jsonb, workspace jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare allocations jsonb;
begin
  if not orquivia_private.valid_sales_organization_before_forecast_expenses(sales-'forecastExpenseLinks',workspace)
    then return false; end if;
  if not(sales ? 'forecastExpenseLinks') then return true; end if;

  allocations:=sales->'forecastExpenseLinks';
  if jsonb_typeof(allocations) is distinct from 'array' or jsonb_array_length(allocations)>300 then return false; end if;

  if exists (
    select 1 from jsonb_array_elements(allocations) allocation
    where not orquivia_private.planning_shape(allocation-array['category','projectId'],array['forecastId'])
      or not orquivia_private.planning_id(allocation->'forecastId')
      or not(allocation ?| array['category','projectId'])
      or (allocation ? 'category' and not orquivia_private.planning_id(allocation->'category',100))
      or (allocation ? 'projectId' and not orquivia_private.planning_id(allocation->'projectId'))
  ) or (select count(*)<>count(distinct allocation->>'forecastId') from jsonb_array_elements(allocations) allocation)
    then return false; end if;

  return not exists (
    select 1
    from jsonb_array_elements(allocations) allocation
    left join jsonb_array_elements(coalesce(workspace->'planning'->'items','[]'::jsonb)) forecast
      on forecast->>'id'=allocation->>'forecastId' and forecast->>'kind'='expense'
    left join jsonb_array_elements(sales->'projects') project on project->>'id'=allocation->>'projectId'
    where forecast is null or (allocation ? 'projectId' and project is null)
  );
exception when others then return false;
end; $$;

-- Existing workspace CHECK expressions retain their function identity.
alter table public.orquivia_team_workspaces
  drop constraint orquivia_workspace_sales_organization_valid,
  add constraint orquivia_workspace_sales_organization_valid
  check(not(state ? 'salesOrganization') or orquivia_private.valid_sales_organization(state->'salesOrganization',state));

alter function orquivia_private.preserve_sales_organization(jsonb,jsonb) rename to preserve_sales_organization_before_forecast_expenses;
create function orquivia_private.preserve_sales_organization(previous jsonb, next_state jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare old_allocations jsonb; allocations jsonb; planning_items jsonb;
begin
  next_state:=orquivia_private.preserve_sales_organization_before_forecast_expenses(previous,next_state);
  old_allocations:=previous->'salesOrganization'->'forecastExpenseLinks';
  if old_allocations is null or jsonb_typeof(next_state->'salesOrganization') is distinct from 'object' then return next_state; end if;

  allocations:=coalesce(next_state->'salesOrganization'->'forecastExpenseLinks',old_allocations);
  planning_items:=coalesce(next_state->'planning'->'items','[]'::jsonb);
  if jsonb_typeof(allocations) is distinct from 'array' or jsonb_array_length(allocations)>300
    or jsonb_typeof(planning_items) is distinct from 'array' then return next_state; end if;

  -- Drop only previously valid, unchanged allocations whose expense forecast
  -- disappeared. A new or edited invalid reference is left for validation.
  select coalesce(jsonb_agg(allocation.value order by allocation.position),'[]'::jsonb)
  into allocations
  from jsonb_array_elements(allocations) with ordinality as allocation(value,position)
  where not exists(select 1 from jsonb_array_elements(old_allocations) old_allocation where old_allocation=allocation.value)
    or exists(select 1 from jsonb_array_elements(planning_items) forecast
      where forecast->>'id'=allocation.value->>'forecastId' and forecast->>'kind'='expense');

  return jsonb_set(next_state,'{salesOrganization,forecastExpenseLinks}',allocations);
end; $$;

-- Older clients can omit the plan on an ordinary save. Carry it forward before
-- checking forecast references. A full snapshot import uses its own plan.
create or replace function orquivia_private.save_team(p_organization_id uuid,p_state jsonb,p_expected_version bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare previous jsonb; previous_version bigint; member_role text;
begin
  member_role:=orquivia_private.require_member(p_organization_id);
  if member_role not in ('admin','editor') then raise exception 'WRITE_ACCESS_REQUIRED' using errcode='42501'; end if;
  select state,version into previous,previous_version from public.orquivia_team_workspaces
    where organization_id=p_organization_id for update;
  if previous_version is distinct from p_expected_version then raise exception 'VERSION_CONFLICT' using errcode='PT409'; end if;
  if not(p_state ? 'planning') and previous ? 'planning' then p_state:=jsonb_set(p_state,'{planning}',previous->'planning'); end if;
  return orquivia_private.save_team_before_sales_organization(p_organization_id,
    orquivia_private.preserve_sales_organization(previous,orquivia_private.preserve_bank_reconciliation(previous,p_state)),p_expected_version);
end; $$;

revoke all on function orquivia_private.valid_sales_organization_before_forecast_expenses(jsonb,jsonb),
  orquivia_private.valid_sales_organization(jsonb,jsonb),
  orquivia_private.preserve_sales_organization_before_forecast_expenses(jsonb,jsonb),
  orquivia_private.preserve_sales_organization(jsonb,jsonb) from public,anon,authenticated;
grant execute on function orquivia_private.valid_sales_organization_before_forecast_expenses(jsonb,jsonb),
  orquivia_private.valid_sales_organization(jsonb,jsonb),
  orquivia_private.preserve_sales_organization_before_forecast_expenses(jsonb,jsonb),
  orquivia_private.preserve_sales_organization(jsonb,jsonb) to service_role;

commit;
