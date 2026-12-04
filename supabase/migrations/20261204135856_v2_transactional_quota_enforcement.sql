-- V2.2.5: transactional resource quota accounting.
begin;
lock table public.photographer_profiles, public.clients, public.services, public.galleries, public.bookings, public.portfolio_items, subscriptions.photographer_subscriptions in share row exclusive mode;

create table subscriptions.resource_usage (
 photographer_id uuid primary key references public.photographer_profiles(photographer_id) on delete cascade,
 active_clients bigint not null default 0 check(active_clients>=0),
 active_services bigint not null default 0 check(active_services>=0),
 active_galleries bigint not null default 0 check(active_galleries>=0),
 portfolio_items bigint not null default 0 check(portfolio_items>=0),
 revision bigint not null default 0
);
create table subscriptions.booking_usage_events (
 booking_id uuid primary key,
 photographer_id uuid not null references public.photographer_profiles(photographer_id),
 consumed_at timestamptz not null,
 usage_month date not null
);
create index booking_usage_events_tenant_month_idx on subscriptions.booking_usage_events(photographer_id,usage_month);
alter table subscriptions.resource_usage enable row level security;
alter table subscriptions.booking_usage_events enable row level security;
revoke all on subscriptions.resource_usage,subscriptions.booking_usage_events from public,anon,authenticated,service_role;
create trigger guard_booking_usage_event before update or delete on subscriptions.booking_usage_events for each row execute function subscriptions.guard_subscription_event();

-- Existing stock and retained booking records form the cutover baseline.
insert into subscriptions.resource_usage(photographer_id,active_clients,active_services,active_galleries,portfolio_items)
select pp.photographer_id,
 (select count(*) from public.clients c where c.photographer_id=pp.photographer_id),
 (select count(*) from public.services s where s.photographer_id=pp.photographer_id and s.is_active),
 (select count(*) from public.galleries g where g.photographer_id=pp.photographer_id),
 (select count(*) from public.portfolio_items i where i.photographer_id=pp.photographer_id)
from public.photographer_profiles pp;
insert into subscriptions.booking_usage_events(booking_id,photographer_id,consumed_at,usage_month)
select booking_id,photographer_id,created_at,date_trunc('month',created_at at time zone 'UTC')::date from public.bookings;

create function subscriptions.init_resource_usage() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 insert into subscriptions.resource_usage(photographer_id) values(new.photographer_id);
 return new;
end;
$$;
revoke all on function subscriptions.init_resource_usage() from public,anon,authenticated,service_role;
create trigger init_subscription_resource_usage after insert on public.photographer_profiles
for each row execute function subscriptions.init_resource_usage();

-- A write, not just a read lock, serializes mutations even at stronger isolation levels.
create function subscriptions.lock_resource_usage(p_photographer_id uuid)
returns subscriptions.resource_usage language plpgsql security invoker set search_path='' as $$
declare v_usage subscriptions.resource_usage%rowtype;
begin
 update subscriptions.resource_usage set revision=revision+1 where photographer_id=p_photographer_id returning * into v_usage;
 if not found then raise exception 'RESOURCE_USAGE_UNAVAILABLE'; end if;
 return v_usage;
end;
$$;
revoke all on function subscriptions.lock_resource_usage(uuid) from public,anon,authenticated,service_role;

-- Subscription transitions share the same tenant serialization boundary.
create function subscriptions.serialize_subscription_change() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if tg_op='DELETE' then
   perform subscriptions.lock_resource_usage(old.photographer_id);
   return old;
 end if;
 if tg_op='UPDATE' and new.photographer_id is distinct from old.photographer_id then
   raise exception 'SUBSCRIPTION_TENANT_IMMUTABLE';
 end if;
 perform subscriptions.lock_resource_usage(new.photographer_id);
 return new;
end;
$$;
revoke all on function subscriptions.serialize_subscription_change() from public,anon,authenticated,service_role;
create trigger serialize_subscription_change before insert or update or delete on subscriptions.photographer_subscriptions
for each row execute function subscriptions.serialize_subscription_change();

-- AFTER triggers account only for actual rows written, including ON CONFLICT outcomes.
-- These functions do not authorize access or write business rows; existing RLS still applies.
create function subscriptions.enforce_stock_quota() returns trigger
language plpgsql security definer set search_path='' as $$
declare
 v_tenant uuid;
 v_key text;
 v_old integer:=0;
 v_new integer:=0;
 v_delta integer;
 v_usage subscriptions.resource_usage%rowtype;
 v_count bigint;
begin
 if tg_table_schema<>'public' or tg_table_name not in ('clients','services','galleries','portfolio_items') then raise exception 'INVALID_QUOTA_TRIGGER'; end if;
 if tg_op='UPDATE' and new.photographer_id is distinct from old.photographer_id then raise exception 'RESOURCE_TENANT_IMMUTABLE'; end if;
 if tg_op='DELETE' then v_tenant:=old.photographer_id; else v_tenant:=new.photographer_id; end if;
 v_key:=case tg_table_name when 'clients' then 'active_clients' when 'services' then 'active_services' when 'galleries' then 'active_galleries' else 'portfolio_items' end;
 if tg_table_name='services' then
   if tg_op<>'INSERT' then v_old:=case when old.is_active then 1 else 0 end; end if;
   if tg_op<>'DELETE' then v_new:=case when new.is_active then 1 else 0 end; end if;
 else
   if tg_op<>'INSERT' then v_old:=1; end if;
   if tg_op<>'DELETE' then v_new:=1; end if;
 end if;
 v_delta:=v_new-v_old;
 if v_delta=0 then return null; end if;
 -- Cascading tenant removal does not require a surviving stock counter.
 if tg_op='DELETE' and not exists(select 1 from public.photographer_profiles where photographer_id=v_tenant) then return null; end if;
 v_usage:=subscriptions.lock_resource_usage(v_tenant);
 v_count:=case v_key when 'active_clients' then v_usage.active_clients when 'active_services' then v_usage.active_services when 'active_galleries' then v_usage.active_galleries else v_usage.portfolio_items end;
 if v_delta>0 and v_count+v_delta>subscriptions.quota_limit(v_tenant,v_key) then
   raise exception using errcode='P0001',message='SUBSCRIPTION_QUOTA_EXCEEDED',detail=v_key;
 end if;
 update subscriptions.resource_usage set
  active_clients=active_clients+case when v_key='active_clients' then v_delta else 0 end,
  active_services=active_services+case when v_key='active_services' then v_delta else 0 end,
  active_galleries=active_galleries+case when v_key='active_galleries' then v_delta else 0 end,
  portfolio_items=portfolio_items+case when v_key='portfolio_items' then v_delta else 0 end
 where photographer_id=v_tenant;
 return null;
end;
$$;
revoke all on function subscriptions.enforce_stock_quota() from public,anon,authenticated,service_role;
create trigger enforce_subscription_stock_quota after insert or update or delete on public.clients for each row execute function subscriptions.enforce_stock_quota();
create trigger enforce_subscription_stock_quota after insert or update or delete on public.services for each row execute function subscriptions.enforce_stock_quota();
create trigger enforce_subscription_stock_quota after insert or update or delete on public.galleries for each row execute function subscriptions.enforce_stock_quota();
create trigger enforce_subscription_stock_quota after insert or update or delete on public.portfolio_items for each row execute function subscriptions.enforce_stock_quota();

create function subscriptions.enforce_booking_quota() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_time timestamptz; v_month date; v_count bigint;
begin
 if tg_table_schema<>'public' or tg_table_name<>'bookings' then raise exception 'INVALID_QUOTA_TRIGGER'; end if;
 if tg_op='UPDATE' then
   if new.photographer_id is distinct from old.photographer_id or new.booking_id is distinct from old.booking_id then raise exception 'BOOKING_IDENTITY_IMMUTABLE'; end if;
   return null;
 end if;
 perform subscriptions.lock_resource_usage(new.photographer_id);
 v_time:=clock_timestamp();
 v_month:=date_trunc('month',v_time at time zone 'UTC')::date;
 select count(*) into v_count from subscriptions.booking_usage_events where photographer_id=new.photographer_id and usage_month=v_month;
 if v_count>=subscriptions.quota_limit(new.photographer_id,'monthly_bookings') then
   raise exception using errcode='P0001',message='SUBSCRIPTION_QUOTA_EXCEEDED',detail='monthly_bookings';
 end if;
 insert into subscriptions.booking_usage_events(booking_id,photographer_id,consumed_at,usage_month)
 values(new.booking_id,new.photographer_id,v_time,v_month);
 return null;
end;
$$;
revoke all on function subscriptions.enforce_booking_quota() from public,anon,authenticated,service_role;
create trigger enforce_subscription_booking_quota after insert or update on public.bookings
for each row execute function subscriptions.enforce_booking_quota();
commit;
