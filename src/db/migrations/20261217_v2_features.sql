-- v2.0.0 features: quotas, profiles, sticky sessions, idempotency, app settings.
-- Non-destructive; safe to apply on an existing OmniFree database.

alter table public.provider_keys add column if not exists rpm_limit integer not null default 0;
alter table public.provider_keys add column if not exists rpd_limit integer not null default 0;
alter table public.provider_keys add column if not exists tpm_limit bigint not null default 0;
alter table public.provider_keys add column if not exists tpd_limit bigint not null default 0;
alter table public.provider_keys add column if not exists failure_count integer not null default 0;
alter table public.provider_keys add column if not exists last_failure_at timestamptz;

alter table public.gateway_keys add column if not exists rpd_limit integer not null default 0;
alter table public.gateway_keys add column if not exists tpm_limit bigint not null default 0;
alter table public.gateway_keys add column if not exists tpd_limit bigint not null default 0;

create table if not exists public.app_settings (
  user_id    uuid not null references omni.users(id) on delete cascade,
  key        text not null,
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

create table if not exists public.usage_counters (
  user_id      uuid not null references omni.users(id) on delete cascade,
  scope        text not null,
  entity_id    text not null,
  window_kind text not null,
  window_start timestamptz not null,
  requests     integer not null default 0,
  tokens       bigint not null default 0,
  primary key (user_id, scope, entity_id, window_kind, window_start)
);

create index if not exists usage_counters_window_idx
  on public.usage_counters (user_id, scope, entity_id, window_start desc);

create table if not exists public.fallback_profiles (
  user_id    uuid not null references omni.users(id) on delete cascade,
  name       text not null,
  chain      jsonb not null default '[]'::jsonb,
  strategy   text not null default 'priority',
  updated_at timestamptz not null default now(),
  primary key (user_id, name)
);

create table if not exists public.sticky_sessions (
  user_id     uuid not null references omni.users(id) on delete cascade,
  session_key text not null,
  provider_id text,
  model_id    text,
  context     jsonb not null default '[]'::jsonb,
  updated_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  primary key (user_id, session_key)
);

create index if not exists sticky_sessions_expiry_idx on public.sticky_sessions (expires_at);

create table if not exists public.idempotency_keys (
  user_id     uuid not null references omni.users(id) on delete cascade,
  key         text not null,
  fingerprint text not null,
  status      integer not null default 200,
  headers     jsonb not null default '{}'::jsonb,
  payload     jsonb not null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  primary key (user_id, key)
);

create index if not exists idempotency_keys_expiry_idx on public.idempotency_keys (expires_at);

alter table public.app_settings enable row level security;
alter table public.usage_counters enable row level security;
alter table public.fallback_profiles enable row level security;
alter table public.sticky_sessions enable row level security;
alter table public.idempotency_keys enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'app_settings' and policyname = 'app_settings own rows') then
    create policy "app_settings own rows" on public.app_settings for all
      using (omni.uid() = user_id) with check (omni.uid() = user_id);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'usage_counters' and policyname = 'usage_counters own rows') then
    create policy "usage_counters own rows" on public.usage_counters for all
      using (omni.uid() = user_id) with check (omni.uid() = user_id);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fallback_profiles' and policyname = 'fallback_profiles own rows') then
    create policy "fallback_profiles own rows" on public.fallback_profiles for all
      using (omni.uid() = user_id) with check (omni.uid() = user_id);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'sticky_sessions' and policyname = 'sticky_sessions own rows') then
    create policy "sticky_sessions own rows" on public.sticky_sessions for all
      using (omni.uid() = user_id) with check (omni.uid() = user_id);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'idempotency_keys' and policyname = 'idempotency_keys own rows') then
    create policy "idempotency_keys own rows" on public.idempotency_keys for all
      using (omni.uid() = user_id) with check (omni.uid() = user_id);
  end if;
end $$;

grant select, insert, update, delete on public.app_settings, public.usage_counters, public.fallback_profiles, public.sticky_sessions, public.idempotency_keys to authenticated, service_role;
