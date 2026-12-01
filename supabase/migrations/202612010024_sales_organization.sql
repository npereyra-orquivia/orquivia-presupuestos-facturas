-- Keep project and sales organization metadata in the versioned workspace.
-- Issued documents, numbering, customer snapshots and planning are untouched.
begin;

create function orquivia_private.valid_sales_organization(p jsonb, workspace jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
begin
  if not orquivia_private.planning_shape(p,array['version','projects','incomeCategories','quoteLinks'])
    or p->'version' is distinct from '1'::jsonb then return false; end if;
  if jsonb_typeof(p->'projects') is distinct from 'array' or jsonb_array_length(p->'projects')>500
    or jsonb_typeof(p->'incomeCategories') is distinct from 'array' or jsonb_array_length(p->'incomeCategories')>200
    or jsonb_typeof(p->'quoteLinks') is distinct from 'array' or jsonb_array_length(p->'quoteLinks')>10000
    or jsonb_typeof(workspace->'clients') is distinct from 'array'
    or jsonb_typeof(workspace->'documents') is distinct from 'array' then return false; end if;

  if exists (
    select 1 from jsonb_array_elements(p->'projects') as project
    where not orquivia_private.planning_shape(project - 'endDate',array['id','name','clientId','startDate'])
      or not orquivia_private.planning_id(project->'id')
      or not orquivia_private.planning_id(project->'name',160)
      or not orquivia_private.planning_id(project->'clientId',160)
      or not orquivia_private.planning_date(project->'startDate')
      or (project ? 'endDate' and (not orquivia_private.planning_date(project->'endDate') or project->>'endDate'<project->>'startDate'))
  ) or (select count(*)<>count(distinct project->>'id') from jsonb_array_elements(p->'projects') project)
    or exists (
      select 1 from jsonb_array_elements(p->'projects') as project
      where not exists (select 1 from jsonb_array_elements(workspace->'clients') as client where client->>'id'=project->>'clientId')
    ) then return false; end if;

  if exists (
    select 1 from jsonb_array_elements(p->'incomeCategories') as category
    where not orquivia_private.planning_shape(category,array['id','name'])
      or not orquivia_private.planning_id(category->'id')
      or not orquivia_private.planning_id(category->'name',160)
  ) or (select count(*)<>count(distinct category->>'id') or count(*)<>count(distinct lower(category->>'name'))
    from jsonb_array_elements(p->'incomeCategories') category)
    then return false; end if;

  if exists (
    select 1 from jsonb_array_elements(p->'quoteLinks') as link
    where not orquivia_private.planning_shape(link - array['projectId','incomeCategoryId'],array['quoteId'])
      or not(link ?| array['projectId','incomeCategoryId'])
      or not orquivia_private.planning_id(link->'quoteId',160)
      or (link ? 'projectId' and not orquivia_private.planning_id(link->'projectId'))
      or (link ? 'incomeCategoryId' and not orquivia_private.planning_id(link->'incomeCategoryId'))
  ) or (select count(*)<>count(distinct link->>'quoteId') from jsonb_array_elements(p->'quoteLinks') link)
    then return false; end if;

  return not exists (
    select 1
    from jsonb_array_elements(p->'quoteLinks') as link
    left join jsonb_array_elements(workspace->'documents') as quote on quote->>'id'=link->>'quoteId' and quote->>'kind'='quote'
    left join jsonb_array_elements(p->'projects') as project on project->>'id'=link->>'projectId'
    left join jsonb_array_elements(p->'incomeCategories') as category on category->>'id'=link->>'incomeCategoryId'
    where quote is null
      or (link ? 'projectId' and (project is null or project->>'clientId' is distinct from quote->>'clientId'))
      or (link ? 'incomeCategoryId' and category is null)
  );
exception when others then return false;
end; $$;

alter function orquivia_private.valid_state(jsonb) rename to valid_state_before_sales_organization;
create function orquivia_private.valid_state(p_state jsonb) returns boolean
language sql stable set search_path='' as $$
  select orquivia_private.valid_state_before_sales_organization(p_state)
    and (not(p_state ? 'salesOrganization') or orquivia_private.valid_sales_organization(p_state->'salesOrganization',p_state));
$$;

alter table public.orquivia_team_workspaces add constraint orquivia_workspace_sales_organization_valid
  check(not(state ? 'salesOrganization') or orquivia_private.valid_sales_organization(state->'salesOrganization',state));

-- Legacy saves and imports lacking this optional metadata must keep it.
-- A removed draft (or a draft changed to an invoice) no longer has a quote link.
create function orquivia_private.preserve_sales_organization(previous jsonb, next_state jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare sales jsonb;
begin
  if next_state ? 'salesOrganization' or not(previous ? 'salesOrganization') then return next_state; end if;
  if jsonb_typeof(next_state->'documents') is distinct from 'array' then return next_state; end if;
  sales:=previous->'salesOrganization';
  sales:=jsonb_set(sales,'{quoteLinks}',coalesce((
    select jsonb_agg(link.value order by link.position)
    from jsonb_array_elements(sales->'quoteLinks') with ordinality as link(value,position)
    where exists(select 1 from jsonb_array_elements(next_state->'documents') as doc
      where doc->>'kind'='quote' and doc->>'id'=link.value->>'quoteId')
  ),'[]'::jsonb));
  return jsonb_set(next_state,'{salesOrganization}',sales);
end; $$;

alter function orquivia_private.save_team(uuid,jsonb,bigint) rename to save_team_before_sales_organization;
create function orquivia_private.save_team(p_organization_id uuid,p_state jsonb,p_expected_version bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare previous jsonb; previous_version bigint; member_role text;
begin
  member_role:=orquivia_private.require_member(p_organization_id);
  if member_role not in ('admin','editor') then raise exception 'WRITE_ACCESS_REQUIRED' using errcode='42501'; end if;
  select state,version into previous,previous_version from public.orquivia_team_workspaces
    where organization_id=p_organization_id for update;
  if previous_version is distinct from p_expected_version then raise exception 'VERSION_CONFLICT' using errcode='PT409'; end if;
  return orquivia_private.save_team_before_sales_organization(p_organization_id,
    orquivia_private.preserve_sales_organization(previous,p_state),p_expected_version);
end; $$;

alter function public.import_orquivia_state(uuid,jsonb,bigint) rename to import_orquivia_state_before_sales_organization;
create function public.import_orquivia_state(p_organization_id uuid,p_state jsonb,p_expected_version bigint) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare previous jsonb; previous_version bigint;
begin
  select state,version into previous,previous_version from public.orquivia_team_workspaces
    where organization_id=p_organization_id for update;
  if previous_version is distinct from p_expected_version then raise exception 'VERSION_CONFLICT' using errcode='PT409'; end if;
  return public.import_orquivia_state_before_sales_organization(p_organization_id,
    orquivia_private.preserve_sales_organization(previous,p_state),p_expected_version);
end; $$;

revoke all on function orquivia_private.valid_sales_organization(jsonb,jsonb),
  orquivia_private.valid_state_before_sales_organization(jsonb),orquivia_private.valid_state(jsonb),
  orquivia_private.preserve_sales_organization(jsonb,jsonb),
  orquivia_private.save_team_before_sales_organization(uuid,jsonb,bigint),orquivia_private.save_team(uuid,jsonb,bigint),
  public.import_orquivia_state_before_sales_organization(uuid,jsonb,bigint),public.import_orquivia_state(uuid,jsonb,bigint)
  from public,anon,authenticated;
grant execute on function orquivia_private.valid_sales_organization(jsonb,jsonb),
  orquivia_private.valid_state_before_sales_organization(jsonb),orquivia_private.valid_state(jsonb),
  orquivia_private.preserve_sales_organization(jsonb,jsonb),
  orquivia_private.save_team_before_sales_organization(uuid,jsonb,bigint),orquivia_private.save_team(uuid,jsonb,bigint),
  public.import_orquivia_state_before_sales_organization(uuid,jsonb,bigint),public.import_orquivia_state(uuid,jsonb,bigint) to service_role;
grant execute on function orquivia_private.save_team(uuid,jsonb,bigint) to authenticated;
commit;
