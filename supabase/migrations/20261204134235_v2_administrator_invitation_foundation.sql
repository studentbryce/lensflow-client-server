begin;
create table subscriptions.platform_administrators (
 user_id uuid primary key references auth.users(id) on delete cascade,
 granted_at timestamptz not null default now(),
 granted_by text not null check(length(trim(granted_by))>0),
 grant_reason text not null check(length(trim(grant_reason))>0),
 revoked_at timestamptz,
 revoked_by text,
 check ((revoked_at is null and revoked_by is null) or (revoked_at >= granted_at and revoked_by is not null and length(trim(revoked_by))>0))
);
create table subscriptions.subscription_invites (
 invite_id uuid primary key default gen_random_uuid(),
 code_digest bytea not null unique check(octet_length(code_digest)=32),
 label text not null check(length(trim(label))>0),
 plan_version_id uuid not null,
 plan_code text not null check(plan_code <> 'free'),
 assignment_source text not null check(assignment_source in ('complimentary','grandfathered','uat','synthetic')),
 recipient_email text check(recipient_email is null or (recipient_email=lower(trim(recipient_email)) and length(recipient_email)>0)),
 max_redemptions integer not null default 1 check(max_redemptions>0),
 grant_duration_days integer check(grant_duration_days>0),
 created_at timestamptz not null default now(),
 redeem_before timestamptz not null,
 created_by uuid not null,
 grant_reason text not null check(length(trim(grant_reason))>0),
 revoked_at timestamptz,
 revoked_by uuid,
 foreign key(plan_version_id,plan_code) references subscriptions.subscription_plan_versions(plan_version_id,plan_code),
 check(redeem_before>created_at),
 check((revoked_at is null and revoked_by is null) or (revoked_at>=created_at and revoked_by is not null))
);
create table subscriptions.subscription_invite_redemptions (
 redemption_id uuid primary key default gen_random_uuid(),
 invite_id uuid not null references subscriptions.subscription_invites(invite_id),
 photographer_id uuid not null references public.photographer_profiles(photographer_id),
 subscription_event_id uuid not null unique references subscriptions.subscription_events(event_id),
 redeemed_at timestamptz not null default now(),
 unique(invite_id,photographer_id)
);
create index subscription_invite_redemptions_photographer_idx on subscriptions.subscription_invite_redemptions(photographer_id);
create table subscriptions.administrator_events (
 event_id uuid primary key default gen_random_uuid(),
 operation_key text not null unique check(length(trim(operation_key))>0),
 actor_user_id uuid,
 actor_kind text not null check(actor_kind in ('administrator','operator','system')),
 event_type text not null check(event_type in ('administrator_granted','administrator_revoked','invite_created','invite_revoked','subscription_assigned','subscription_revoked')),
 target_id uuid not null,
 reason text not null check(length(trim(reason))>0),
 created_at timestamptz not null default now(),
 check(actor_kind<>'administrator' or actor_user_id is not null)
);
create index administrator_events_created_idx on subscriptions.administrator_events(created_at);
create trigger guard_invite_redemption before update or delete on subscriptions.subscription_invite_redemptions for each row execute function subscriptions.guard_subscription_event();
create trigger guard_administrator_event before update or delete on subscriptions.administrator_events for each row execute function subscriptions.guard_subscription_event();
alter table subscriptions.platform_administrators enable row level security;
alter table subscriptions.subscription_invites enable row level security;
alter table subscriptions.subscription_invite_redemptions enable row level security;
alter table subscriptions.administrator_events enable row level security;
revoke all on subscriptions.platform_administrators, subscriptions.subscription_invites, subscriptions.subscription_invite_redemptions, subscriptions.administrator_events from public, anon, authenticated, service_role;
commit;
