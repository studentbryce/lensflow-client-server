-- V2.3.4: provider-verified object registry and conservative usage snapshot.
-- Internal database state only. No browser-facing write RPC or grants.
create table subscriptions.storage_objects (
  object_id uuid primary key default gen_random_uuid(),
  photographer_id uuid not null references public.photographer_profiles(photographer_id) on delete restrict,
  provider text not null check (provider in ('r2','supabase')),
  bucket_name text not null,
  object_key text not null check (length(object_key) between 1 and 900 and object_key !~ '[[:cntrl:]]'),
  purpose text not null check (purpose in ('original','preview','preview_backup','website','portfolio','service','staging')),
  entity_id uuid,
  byte_size bigint not null check (byte_size >= 0),
  content_type text check (content_type is null or length(content_type) between 1 and 255),
  provider_etag text check (provider_etag is null or length(provider_etag) between 1 and 255),
  state text not null default 'retained' check (state in ('retained','pending_delete','deleted')),
  verified_at timestamptz not null,
  created_at timestamptz not null default statement_timestamp(),
  deleted_at timestamptz,
  unique(provider,bucket_name,object_key),
  check ((state='deleted')=(deleted_at is not null)),
  check (deleted_at is null or deleted_at>=verified_at),
  check (
    (provider='r2' and (
      (bucket_name='lensflow-v2-private-media' and purpose in ('original','preview','preview_backup','staging'))
      or (bucket_name='lensflow-v2-public-media' and purpose in ('website','portfolio','service'))
    )) or (provider='supabase' and (
      (bucket_name='client-media' and purpose in ('original','preview','preview_backup'))
      or (bucket_name='photographer-website-media' and purpose='website')
      or (bucket_name='portfolio-media' and purpose='portfolio')
      or (bucket_name='service-media' and purpose='service')
    ))
  )
);
create index storage_objects_tenant_state_idx on subscriptions.storage_objects(photographer_id,state);
create table subscriptions.storage_inventory_state (
  photographer_id uuid primary key references public.photographer_profiles(photographer_id) on delete restrict,
  verified_at timestamptz not null,
  provider text not null check (provider in ('r2','supabase','mixed')),
  verification_note text not null check (length(btrim(verification_note)) between 1 and 500)
);
comment on table subscriptions.storage_inventory_state is 'An operator-attested complete inventory after reconciliation and controlled write cutover. Absence means unmeasured. Do not set during legacy direct writes. V2.3.5 must integrate reservation accounting before activation.';
comment on column subscriptions.storage_objects.entity_id is 'Optional business entity link; ownership and entity validation must be enforced by the trusted writer before registration. Not an authorization reference.';
comment on column subscriptions.storage_objects.verified_at is 'Provider metadata observation timestamp, not browser-declared size.';
alter table subscriptions.storage_objects enable row level security;
alter table subscriptions.storage_inventory_state enable row level security;
revoke all on subscriptions.storage_objects,subscriptions.storage_inventory_state from public,anon,authenticated,service_role;

create function subscriptions.registered_storage_bytes(p_photographer_id uuid)
returns bigint language sql stable set search_path='' as $$
 select coalesce(sum(o.byte_size),0)::bigint from subscriptions.storage_objects o
 where o.photographer_id=p_photographer_id and o.state in ('retained','pending_delete');
$$;
revoke all on function subscriptions.registered_storage_bytes(uuid) from public,anon,authenticated,service_role;

-- Preserve the existing public usage contract; registry coverage and reservation
-- accounting are not yet enabled. Report registered bytes separately, never as
-- verified total usage while the existing upload pathways bypass the registry.
create or replace function subscriptions.storage_usage_snapshot(p_photographer_id uuid)
returns jsonb language plpgsql stable set search_path='' as $$
declare
 v_registered bigint;
 v_inventory subscriptions.storage_inventory_state%rowtype;
begin
 if p_photographer_id is null or not exists(select 1 from public.photographer_profiles where photographer_id=p_photographer_id) then
   raise exception using errcode='42501',message='PHOTOGRAPHER_REQUIRED';
 end if;
 v_registered:=subscriptions.registered_storage_bytes(p_photographer_id);
 select * into v_inventory from subscriptions.storage_inventory_state where photographer_id=p_photographer_id;
 return jsonb_build_object(
   'measurement_status','unmeasured',
   'committed_bytes',null,'reserved_bytes',null,'measured_at',null,'provider',null,
   'registered_bytes',v_registered,'inventory_verified_at',v_inventory.verified_at
 );
end;
$$;
revoke all on function subscriptions.storage_usage_snapshot(uuid) from public,anon,authenticated,service_role;
comment on function subscriptions.storage_usage_snapshot(uuid) is 'V2.3.4 registry subtotal only; returns unmeasured until V2.3.5 reservation accounting and V2.3.8 inventory cutover. Never converts unverified storage to zero.';
