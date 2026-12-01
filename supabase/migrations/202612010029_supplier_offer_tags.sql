-- Supplier offer tags belong to their project and do not affect accounting.
begin;

alter function orquivia_private.valid_supplier_offers(jsonb,jsonb) rename to valid_supplier_offers_before_tags;
create function orquivia_private.valid_supplier_offers(offers jsonb, workspace jsonb) returns boolean
language plpgsql stable set search_path='' as $$
declare
  tags jsonb:=coalesce(offers->'tags','[]'::jsonb);
  legacy_offers jsonb;
  uuid_pattern constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if not orquivia_private.planning_shape(offers-'tags',array['version','offers'])
    or jsonb_typeof(offers->'offers') is distinct from 'array' or jsonb_array_length(offers->'offers')>1000
    or jsonb_typeof(tags) is distinct from 'array' or jsonb_array_length(tags)>1000
    then return false; end if;

  select coalesce(jsonb_agg(offer.value-'tagIds' order by offer.position),'[]'::jsonb)
    into legacy_offers from jsonb_array_elements(offers->'offers') with ordinality offer(value,position);
  if not orquivia_private.valid_supplier_offers_before_tags(
    jsonb_set(offers-'tags','{offers}',legacy_offers),workspace)
    then return false; end if;

  if exists (
    select 1 from jsonb_array_elements(tags) tag
    where not orquivia_private.planning_shape(tag,array['id','projectId','name'])
      or jsonb_typeof(tag->'id') is distinct from 'string' or tag->>'id' !~ uuid_pattern
      or not orquivia_private.planning_id(tag->'projectId')
      or not orquivia_private.planning_id(tag->'name',48)
      or not exists (
        select 1 from jsonb_array_elements(coalesce(workspace->'salesOrganization'->'projects','[]'::jsonb)) project
        where project->>'id'=tag->>'projectId'
      )
  ) or (select count(*)<>count(distinct tag->>'id') from jsonb_array_elements(tags) tag)
    or exists (
      select 1 from jsonb_array_elements(tags) tag
      group by tag->>'projectId'
      having count(*)>100 or count(*)<>count(distinct nullif(lower(regexp_replace(normalize(tag->>'name',NFD),U&'[\0300-\036F]','','g')),''))
    )
    then return false; end if;

  if exists (
    select 1 from jsonb_array_elements(offers->'offers') offer
    where offer ? 'tagIds' and (
      jsonb_typeof(offer->'tagIds') is distinct from 'array' or jsonb_array_length(offer->'tagIds')>20
    )
  ) then return false; end if;

  return not exists (
    select 1 from jsonb_array_elements(offers->'offers') offer
    where (select count(*)<>count(distinct assigned.value) from jsonb_array_elements(offer->'tagIds') assigned(value))
      or exists (
        select 1 from jsonb_array_elements(offer->'tagIds') assigned(value)
        where jsonb_typeof(assigned.value) is distinct from 'string'
          or not exists (
            select 1 from jsonb_array_elements(tags) tag
            where tag->'id'=assigned.value and tag->>'projectId'=offer->>'projectId'
          )
      )
  );
exception when others then return false;
end; $$;

create or replace function orquivia_private.valid_state(p_state jsonb) returns boolean
language sql stable set search_path='' as $$
  select orquivia_private.valid_state_before_supplier_offers(p_state)
    and (not(p_state ? 'supplierOffers') or orquivia_private.valid_supplier_offers(p_state->'supplierOffers',p_state));
$$;

alter table public.orquivia_team_workspaces
  drop constraint orquivia_workspace_supplier_offers_valid,
  add constraint orquivia_workspace_supplier_offers_valid
  check(not(state ? 'supplierOffers') or orquivia_private.valid_supplier_offers(state->'supplierOffers',state));

-- An older editor can save a changed offer without its tags. Keep the tag
-- fields it omitted, while respecting submitted empty arrays and snapshots.
create function orquivia_private.preserve_supplier_offer_tags(previous jsonb, next_state jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare old_offers jsonb:=previous->'supplierOffers'; new_offers jsonb:=next_state->'supplierOffers'; merged jsonb;
begin
  if jsonb_typeof(old_offers->'offers') is distinct from 'array'
    or jsonb_typeof(new_offers->'offers') is distinct from 'array'
    or jsonb_array_length(new_offers->'offers')>1000 then return next_state; end if;

  if old_offers ? 'tags' and not(new_offers ? 'tags') then
    new_offers:=jsonb_set(new_offers,'{tags}',old_offers->'tags');
  end if;

  select coalesce(jsonb_agg(
      case when incoming.value ? 'tagIds' or previous_offer->'tagIds' is null then incoming.value
        else incoming.value||jsonb_build_object('tagIds',previous_offer->'tagIds') end
      order by incoming.position),'[]'::jsonb)
    into merged
    from jsonb_array_elements(new_offers->'offers') with ordinality incoming(value,position)
    left join jsonb_array_elements(old_offers->'offers') previous_offer
      on previous_offer->'id'=incoming.value->'id' and previous_offer->'projectId'=incoming.value->'projectId';

  return jsonb_set(next_state,'{supplierOffers}',jsonb_set(new_offers,'{offers}',merged));
end; $$;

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
  p_state:=orquivia_private.preserve_supplier_offer_tags(previous,p_state);
  return orquivia_private.save_team_before_sales_organization(p_organization_id,
    orquivia_private.preserve_supplier_offers(previous,orquivia_private.preserve_sales_organization(previous,
      orquivia_private.preserve_bank_reconciliation(previous,p_state))),p_expected_version);
end; $$;

revoke all on function orquivia_private.valid_supplier_offers_before_tags(jsonb,jsonb),
  orquivia_private.valid_supplier_offers(jsonb,jsonb),orquivia_private.preserve_supplier_offer_tags(jsonb,jsonb)
  from public,anon,authenticated;
grant execute on function orquivia_private.valid_supplier_offers_before_tags(jsonb,jsonb),
  orquivia_private.valid_supplier_offers(jsonb,jsonb),orquivia_private.preserve_supplier_offer_tags(jsonb,jsonb)
  to service_role;

commit;
