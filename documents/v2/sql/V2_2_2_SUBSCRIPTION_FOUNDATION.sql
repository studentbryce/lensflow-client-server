-- V2.2.2: private subscription catalogue and assignment foundation.
-- No existing photographer assignments or business records are changed.
begin;
create schema subscriptions;
revoke all on schema subscriptions from public, anon, authenticated, service_role;

create table subscriptions.subscription_plans (
  plan_code text primary key check (plan_code in ('free','starter','professional','studio')),
  display_name text not null check (length(trim(display_name)) > 0),
  is_available boolean not null default true,
  created_at timestamptz not null default now()
);
create table subscriptions.subscription_plan_versions (
  plan_version_id uuid primary key default gen_random_uuid(),
  plan_code text not null references subscriptions.subscription_plans(plan_code),
  version_number integer not null check (version_number > 0),
  published_at timestamptz,
  created_at timestamptz not null default now(),
  unique (plan_code, version_number),
  unique (plan_version_id, plan_code)
);
create table subscriptions.plan_entitlements (
  plan_version_id uuid not null references subscriptions.subscription_plan_versions(plan_version_id),
  entitlement_key text not null,
  quota_value bigint,
  feature_enabled boolean,
  primary key (plan_version_id, entitlement_key),
  check (
    (entitlement_key in ('storage_bytes','active_clients','active_services','active_galleries','monthly_bookings','portfolio_items')
      and quota_value is not null and quota_value >= 0 and feature_enabled is null)
    or
    (entitlement_key in ('booking_management','invoice_management','manual_payments','partial_payments','messaging','basic_website','online_card_payments','video_galleries','advanced_website_customisation','custom_domains','branding_removal','advanced_reporting','automated_reminders','calendar_integration')
      and feature_enabled is not null and quota_value is null)
  )
);
create table subscriptions.photographer_subscriptions (
  subscription_id uuid primary key default gen_random_uuid(),
  photographer_id uuid not null unique references public.photographer_profiles(photographer_id),
  plan_version_id uuid not null,
  plan_code text not null,
  assignment_source text not null check (assignment_source in ('free','paid','complimentary','grandfathered','uat','synthetic')),
  status text not null default 'active' check (status in ('active','revoked','expired')),
  effective_from timestamptz not null default now(),
  expires_at timestamptz,
  granted_by text,
  grant_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (plan_version_id,plan_code) references subscriptions.subscription_plan_versions(plan_version_id,plan_code),
  check (expires_at is null or expires_at > effective_from),
  check ((assignment_source='free' and plan_code='free' and expires_at is null) or
         (assignment_source<>'free' and plan_code<>'free')),
  check (assignment_source not in ('complimentary','grandfathered','uat','synthetic') or
         (granted_by is not null and length(trim(granted_by))>0 and grant_reason is not null and length(trim(grant_reason))>0)),
  constraint v2_2_paid_activation_deferred check (assignment_source <> 'paid')
);
create table subscriptions.subscription_events (
  event_id uuid primary key default gen_random_uuid(),
  photographer_id uuid not null references public.photographer_profiles(photographer_id),
  subscription_id uuid not null references subscriptions.photographer_subscriptions(subscription_id),
  operation_key text not null unique check (length(trim(operation_key))>0),
  event_type text not null check (event_type in ('assigned','changed','revoked','expired')),
  previous_assignment jsonb,
  new_assignment jsonb not null check (jsonb_typeof(new_assignment)='object'),
  actor text not null check (length(trim(actor))>0),
  reason text not null check (length(trim(reason))>0),
  created_at timestamptz not null default now()
);
create index subscription_events_photographer_created_idx on subscriptions.subscription_events(photographer_id,created_at);
alter table subscriptions.subscription_plans enable row level security;
alter table subscriptions.subscription_plan_versions enable row level security;
alter table subscriptions.plan_entitlements enable row level security;
alter table subscriptions.photographer_subscriptions enable row level security;
alter table subscriptions.subscription_events enable row level security;
revoke all on all tables in schema subscriptions from public, anon, authenticated, service_role;

insert into subscriptions.subscription_plans(plan_code,display_name) values
 ('free','Free'),('starter','Starter'),('professional','Professional'),('studio','Studio');
insert into subscriptions.subscription_plan_versions(plan_code,version_number)
 select plan_code,1 from subscriptions.subscription_plans;
with limits(plan_code,storage_bytes,active_clients,active_services,active_galleries,monthly_bookings,portfolio_items) as (
 values ('free',1000000000::bigint,5,3,3,10,10),
 ('starter',50000000000::bigint,50,15,25,100,50),
 ('professional',250000000000::bigint,250,50,100,500,250),
 ('studio',1000000000000::bigint,1000,100,500,2000,1000)
)
insert into subscriptions.plan_entitlements(plan_version_id,entitlement_key,quota_value)
select v.plan_version_id,e.key,e.amount from limits l
join subscriptions.subscription_plan_versions v on v.plan_code=l.plan_code and v.version_number=1
cross join lateral (values ('storage_bytes',l.storage_bytes),('active_clients',l.active_clients),('active_services',l.active_services),('active_galleries',l.active_galleries),('monthly_bookings',l.monthly_bookings),('portfolio_items',l.portfolio_items)) e(key,amount);

with features(entitlement_key,min_tier) as (values
 ('booking_management',0),('invoice_management',0),('manual_payments',0),('partial_payments',0),('messaging',0),('basic_website',0),
 ('online_card_payments',1),('video_galleries',1),('advanced_website_customisation',1),
 ('custom_domains',2),('branding_removal',2),('advanced_reporting',2),('automated_reminders',2),('calendar_integration',2)
), tiers(plan_code,tier) as (values ('free',0),('starter',1),('professional',2),('studio',3))
insert into subscriptions.plan_entitlements(plan_version_id,entitlement_key,feature_enabled)
select v.plan_version_id,f.entitlement_key,t.tier>=f.min_tier
from tiers t join subscriptions.subscription_plan_versions v on v.plan_code=t.plan_code and v.version_number=1 cross join features f;
update subscriptions.subscription_plan_versions set published_at=now() where version_number=1;

-- Enforce append-only catalogue revisions for published versions.
create function subscriptions.guard_published_version() returns trigger
language plpgsql set search_path = '' as $$
begin
 if old.published_at is not null then raise exception 'Published plan versions are immutable'; end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end;
$$;
create trigger guard_published_version before update or delete on subscriptions.subscription_plan_versions
for each row execute function subscriptions.guard_published_version();
create function subscriptions.guard_published_entitlement() returns trigger
language plpgsql set search_path = '' as $$
begin
 if tg_op <> 'INSERT' then
   if exists(select 1 from subscriptions.subscription_plan_versions where plan_version_id=old.plan_version_id and published_at is not null) then
     raise exception 'Published plan entitlements are immutable';
   end if;
 end if;
 if tg_op <> 'DELETE' then
   if exists(select 1 from subscriptions.subscription_plan_versions where plan_version_id=new.plan_version_id and published_at is not null) then
     raise exception 'Published plan entitlements are immutable';
   end if;
   return new;
 end if;
 return old;
end;
$$;
create trigger guard_published_entitlement before insert or update or delete on subscriptions.plan_entitlements
for each row execute function subscriptions.guard_published_entitlement();
create function subscriptions.guard_subscription_event() returns trigger
language plpgsql set search_path = '' as $$
begin
 raise exception 'Subscription events are append-only';
end;
$$;
create trigger guard_subscription_event before update or delete on subscriptions.subscription_events
for each row execute function subscriptions.guard_subscription_event();
revoke all on all functions in schema subscriptions from public, anon, authenticated, service_role;
commit;
