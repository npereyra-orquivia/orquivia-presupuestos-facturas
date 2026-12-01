-- Supplier offers are project notes. They never create accounting records.
begin;

create function orquivia_private.valid_supplier_offers(offers jsonb, workspace jsonb) returns boolean
language plpgsql stable set search_path='' as $$
declare cutoff text:=(current_timestamp at time zone 'Europe/Madrid')::date::text;
begin
  if not orquivia_private.planning_shape(offers,array['version','offers'])
    or offers->'version' is distinct from '1'::jsonb
    or jsonb_typeof(offers->'offers') is distinct from 'array' or jsonb_array_length(offers->'offers')>1000
    then return false; end if;

  if exists (
    select 1 from jsonb_array_elements(offers->'offers') as offer
    where not orquivia_private.planning_shape(offer-'forecastId',array[
      'id','projectId','supplier','contact','date','amount','fulfillment','expectedDate','status','summary','requirements'
    ])
      or jsonb_typeof(offer->'id') is distinct from 'string'
      or offer->>'id' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or not orquivia_private.planning_id(offer->'projectId')
      or not orquivia_private.planning_id(offer->'supplier',160)
      or (offer->'contact'<>'""'::jsonb and not orquivia_private.planning_id(offer->'contact',160))
      or not orquivia_private.planning_date(offer->'date') or offer->>'date'>cutoff
      or (offer->'amount'<>'null'::jsonb and not orquivia_private.planning_number(offer->'amount',0,100000000))
      or jsonb_typeof(offer->'fulfillment') is distinct from 'string'
      or offer->>'fulfillment' not in ('','pickup','delivery','either')
      or (offer->'expectedDate'<>'""'::jsonb and not orquivia_private.planning_date(offer->'expectedDate'))
      or jsonb_typeof(offer->'status') is distinct from 'string'
      or offer->>'status' not in ('requested','received','selected','discarded')
      or not orquivia_private.planning_text(offer->'summary',2000)
      or not orquivia_private.planning_text(offer->'requirements',2000)
      or (offer ? 'forecastId' and not orquivia_private.planning_id(offer->'forecastId'))
      or not exists (
        select 1 from jsonb_array_elements(coalesce(workspace->'salesOrganization'->'projects','[]'::jsonb)) as project
        where project->>'id'=offer->>'projectId'
      )
  ) or (select count(*)<>count(distinct offer->>'id') from jsonb_array_elements(offers->'offers') as offer)
    then return false; end if;

  return true;
exception when others then return false;
end; $$;

alter function orquivia_private.valid_state(jsonb) rename to valid_state_before_supplier_offers;
create function orquivia_private.valid_state(p_state jsonb) returns boolean
language sql stable set search_path='' as $$
  select orquivia_private.valid_state_before_supplier_offers(p_state)
    and (not(p_state ? 'supplierOffers') or orquivia_private.valid_supplier_offers(p_state->'supplierOffers',p_state));
$$;

alter table public.orquivia_team_workspaces add constraint orquivia_workspace_supplier_offers_valid
  check(not(state ? 'supplierOffers') or orquivia_private.valid_supplier_offers(state->'supplierOffers',state));

-- A payload from an earlier client can omit the collection. An explicit
-- collection (including an empty one) is instead validated as submitted.
create function orquivia_private.preserve_supplier_offers(previous jsonb, next_state jsonb) returns jsonb
language sql immutable set search_path='' as $$
  select case when previous ? 'supplierOffers' and not(next_state ? 'supplierOffers')
    then jsonb_set(next_state,'{supplierOffers}',previous->'supplierOffers') else next_state end;
$$;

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
    orquivia_private.preserve_supplier_offers(previous,orquivia_private.preserve_sales_organization(previous,
      orquivia_private.preserve_bank_reconciliation(previous,p_state))),p_expected_version);
end; $$;

create or replace function public.import_orquivia_state(p_organization_id uuid,p_state jsonb,p_expected_version bigint) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare previous jsonb; previous_version bigint;
begin
  select state,version into previous,previous_version from public.orquivia_team_workspaces
    where organization_id=p_organization_id for update;
  if previous_version is distinct from p_expected_version then raise exception 'VERSION_CONFLICT' using errcode='PT409'; end if;
  return public.import_orquivia_state_before_sales_organization(p_organization_id,
    orquivia_private.preserve_supplier_offers(previous,orquivia_private.preserve_sales_organization(previous,
      orquivia_private.preserve_bank_reconciliation(previous,p_state))),p_expected_version);
end; $$;

revoke all on function orquivia_private.valid_supplier_offers(jsonb,jsonb),
  orquivia_private.valid_state_before_supplier_offers(jsonb),orquivia_private.valid_state(jsonb),
  orquivia_private.preserve_supplier_offers(jsonb,jsonb) from public,anon,authenticated;
grant execute on function orquivia_private.valid_supplier_offers(jsonb,jsonb),
  orquivia_private.valid_state_before_supplier_offers(jsonb),orquivia_private.valid_state(jsonb),
  orquivia_private.preserve_supplier_offers(jsonb,jsonb) to service_role;

commit;
