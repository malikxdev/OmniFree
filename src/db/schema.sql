-- ============================================================================
-- OmniFree Gateway — full database schema (Supabase-compatible)
-- ----------------------------------------------------------------------------
-- Target: Supabase Postgres (or any Postgres 15+).
--
-- The app's identity tables live in a dedicated `omni` schema (omni.users /
-- omni.sessions) so they never touch Supabase's managed `auth` schema, which
-- is owned by supabase_auth_admin and used by GoTrue. Application tables in
-- `public` carry a user_id FK to omni.users, and Row-Level Security is enabled
-- on every tenant table so one user can never read another user's rows when
-- accessed through the Data API (anon / authenticated roles).
--
-- Apply with:  psql "$DATABASE_URL" -f src/db/schema.sql
-- or paste into the Supabase SQL Editor.
-- NOTE: this is a rebuild script for the app's own objects only. It drops
-- `omni` and the five app tables in `public`; Supabase-managed schemas
-- (auth, storage, realtime, ...) are left untouched.
-- Passwords are hashed by the application (scrypt).
-- ============================================================================

begin;

-- full rebuild of app-owned objects only
drop table if exists public.idempotency_keys cascade;
drop table if exists public.sticky_sessions cascade;
drop table if exists public.fallback_profiles cascade;
drop table if exists public.usage_counters cascade;
drop table if exists public.app_settings cascade;
drop table if exists public.model_metrics cascade;
drop table if exists public.routing_settings cascade;
drop table if exists public.response_cache cascade;
drop table if exists public.request_logs cascade;
drop table if exists public.routing_rules cascade;
drop table if exists public.gateway_keys cascade;
drop table if exists public.provider_keys cascade;
drop schema if exists omni cascade;

drop type if exists public.provider_key_status cascade;
drop type if exists public.routing_strategy cascade;

create schema omni;

-- Same contract as Supabase's auth.uid(), but lives in our own schema so this
-- script never needs ownership of the managed `auth` schema.
create or replace function omni.uid()
returns uuid
language sql
stable
as $$
  select nullif(coalesce(
    current_setting('request.jwt.claim.sub', true),
    current_setting('request.jwt.claims', true)::jsonb ->> 'sub'
  ), '')::uuid;
$$;

comment on function omni.uid() is 'Signed-in user id from the request JWT, used by RLS policies.';

-- ---------------------------------------------------------------------------
-- 1. omni.users — one row per account (GoTrue-shaped identity record)
-- ---------------------------------------------------------------------------
create table omni.users (
  id                  uuid primary key default gen_random_uuid(),
  instance_id         uuid not null default '00000000-0000-0000-0000-000000000000',
  aud                 varchar(255) not null default 'authenticated',
  role                varchar(255) not null default 'authenticated',
  email               varchar(255) not null,
  encrypted_password  text not null,
  email_confirmed_at  timestamptz,
  raw_app_meta_data   jsonb not null default '{}'::jsonb,
  raw_user_meta_data  jsonb not null default '{}'::jsonb,
  sign_in_count       integer not null default 0,
  last_sign_in_at     timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create unique index users_email_key on omni.users (email);

-- ---------------------------------------------------------------------------
-- 2. omni.sessions — opaque cookie token, only the SHA-256 hash is persisted
-- ---------------------------------------------------------------------------
create table omni.sessions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references omni.users(id) on delete cascade,
  token_hash  text not null,
  user_agent  text,
  created_at  timestamptz not null default now(),
  last_used_at timestamptz,
  expires_at  timestamptz not null
);

create unique index sessions_token_hash_key on omni.sessions (token_hash);
create index sessions_user_id_idx on omni.sessions (user_id);

create or replace function omni.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger users_touch_updated_at
  before update on omni.users
  for each row execute function omni.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 3. enums
-- ---------------------------------------------------------------------------
create type public.provider_key_status as enum ('healthy', 'cooldown', 'invalid', 'exhausted');
create type public.routing_strategy as enum ('priority', 'round_robin', 'least_used', 'lowest_latency');

-- ---------------------------------------------------------------------------
-- 4. provider_keys — pooled upstream credentials (unlimited per provider)
-- ---------------------------------------------------------------------------
create table public.provider_keys (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references omni.users(id) on delete cascade,
  provider_id         text not null,
  label               text not null,
  encrypted_api_key   text not null,          -- AES-256-GCM
  key_hint            text not null,          -- last 4 chars, e.g. "...9xA2"
  custom_base_url     text,
  is_active           boolean not null default true,
  enabled_models      text[],                  -- null = all models from provider
  priority            integer not null default 1,
  status              public.provider_key_status not null default 'healthy',
  cooldown_until      timestamptz,
  daily_requests_used integer not null default 0,
  monthly_tokens_used bigint not null default 0,
  avg_latency_ms      integer not null default 0,
  last_used_at        timestamptz,
  daily_request_limit integer not null default 1000,
  rpm_limit           integer not null default 0,
  rpd_limit           integer not null default 0,
  tpm_limit           bigint not null default 0,
  tpd_limit           bigint not null default 0,
  failure_count       integer not null default 0,
  last_failure_at     timestamptz,
  created_at          timestamptz not null default now()
);

create unique index provider_keys_owner_label_key
  on public.provider_keys (user_id, provider_id, label);
create index provider_keys_user_id_idx on public.provider_keys (user_id);
create index provider_keys_pool_idx
  on public.provider_keys (user_id, provider_id, is_active, status, priority);

-- ---------------------------------------------------------------------------
-- 5. gateway_keys — client-facing sk-omni-... tokens
-- ---------------------------------------------------------------------------
create table public.gateway_keys (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references omni.users(id) on delete cascade,
  name              text not null,
  key_hash          text not null,            -- sha256(sk-omni-...)
  key_prefix        text not null,            -- sk-omni-7f3a...
  encrypted_secret  text,                     -- AES-256-GCM vault copy (owner only)
  allowed_models    text[],
  rpm_limit         integer not null default 60,
  rpd_limit         integer not null default 0,
  tpm_limit         bigint not null default 0,
  tpd_limit         bigint not null default 0,
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  last_used_at      timestamptz
);

create unique index gateway_keys_hash_key on public.gateway_keys (key_hash);
create index gateway_keys_user_id_idx on public.gateway_keys (user_id);

-- ---------------------------------------------------------------------------
-- 6. routing_rules — virtual alias -> ordered fallback chain
-- ---------------------------------------------------------------------------
create table public.routing_rules (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references omni.users(id) on delete cascade,
  alias_name        text not null,
  strategy          public.routing_strategy not null default 'priority',
  fallback_chain    jsonb not null default '[]'::jsonb,
  enable_cache      boolean not null default false,
  cache_ttl_seconds integer not null default 3600,
  cooldown_seconds  integer not null default 60,
  description       text
);

create unique index routing_rules_owner_alias_key
  on public.routing_rules (user_id, alias_name);

-- ---------------------------------------------------------------------------
-- 6b. routing_settings — per-user dynamic routing strategy configuration
-- ---------------------------------------------------------------------------
create table public.routing_settings (
  user_id          uuid primary key references omni.users(id) on delete cascade,
  active_strategy  text not null default 'balanced',
  weights          jsonb not null default '{"reliability":50,"speed":25,"intelligence":25}'::jsonb,
  manual_order     jsonb not null default '[]'::jsonb,
  decision_rules   jsonb not null default '{"simple_model_id":"","complex_model_id":"","token_threshold":200}'::jsonb,
  updated_at       timestamptz not null default now()
);

create index routing_settings_strategy_idx on public.routing_settings (active_strategy);

-- ---------------------------------------------------------------------------
-- 6c. model_metrics — live per-model scores and routing order state
-- ---------------------------------------------------------------------------
create table public.model_metrics (
  user_id            uuid not null references omni.users(id) on delete cascade,
  id                 text not null,
  name               text not null,
  provider           text not null,
  is_enabled         boolean not null default true,
  reliability_score  integer not null default 100,
  speed_score        integer not null default 50,
  intelligence_score integer not null default 50,
  manual_rank        integer not null default 0,
  avg_latency_ms     integer not null default 0,
  samples            integer not null default 0,
  success_count      integer not null default 0,
  failure_count      integer not null default 0,
  updated_at         timestamptz not null default now(),
  primary key (user_id, provider, id)
);

create index model_metrics_enabled_idx on public.model_metrics (user_id, is_enabled, manual_rank);

-- ---------------------------------------------------------------------------
-- 7. request_logs — async telemetry
-- ---------------------------------------------------------------------------
create table public.request_logs (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references omni.users(id) on delete cascade,
  gateway_key_id    uuid,
  requested_model   text not null,
  routed_provider   text not null,
  routed_model      text not null,
  key_label         text,
  status_code       integer not null,
  latency_ms        integer not null,
  ttft_ms           integer,
  prompt_tokens     integer not null default 0,
  completion_tokens integer not null default 0,
  failover_attempts integer not null default 0,
  cache_hit         boolean not null default false,
  error_message     text,
  trace             text,
  created_at        timestamptz not null default now()
);

create index request_logs_owner_created_idx on public.request_logs (user_id, created_at desc);
create index request_logs_gateway_key_idx on public.request_logs (gateway_key_id);

-- ---------------------------------------------------------------------------
-- 8. response_cache — per-user so tenants cannot read each other's hits
-- ---------------------------------------------------------------------------
create table public.response_cache (
  cache_key       text not null,
  user_id         uuid not null references omni.users(id) on delete cascade,
  response_payload jsonb not null,
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null,
  primary key (cache_key, user_id)
);

create index response_cache_expiry_idx on public.response_cache (expires_at);

-- v2 application settings, quotas, fallback profiles, sticky sessions, idempotency
create table public.app_settings (
  user_id    uuid not null references omni.users(id) on delete cascade,
  key        text not null,
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

create table public.usage_counters (
  user_id      uuid not null references omni.users(id) on delete cascade,
  scope        text not null,
  entity_id    text not null,
  window_kind text not null,
  window_start timestamptz not null,
  requests     integer not null default 0,
  tokens       bigint not null default 0,
  primary key (user_id, scope, entity_id, window_kind, window_start)
);

create index usage_counters_window_idx
  on public.usage_counters (user_id, scope, entity_id, window_start desc);

create table public.fallback_profiles (
  user_id    uuid not null references omni.users(id) on delete cascade,
  name       text not null,
  chain      jsonb not null default '[]'::jsonb,
  strategy   text not null default 'priority',
  match      text,
  updated_at timestamptz not null default now(),
  primary key (user_id, name)
);

create table public.sticky_sessions (
  user_id     uuid not null references omni.users(id) on delete cascade,
  session_key text not null,
  provider_id text,
  model_id    text,
  context     jsonb not null default '[]'::jsonb,
  updated_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  primary key (user_id, session_key)
);

create index sticky_sessions_expiry_idx on public.sticky_sessions (expires_at);

create table public.idempotency_keys (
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

create index idempotency_keys_expiry_idx on public.idempotency_keys (expires_at);

-- ---------------------------------------------------------------------------
-- 9. Row-Level Security — every tenant table is owner-scoped
-- ---------------------------------------------------------------------------
alter table omni.users             enable row level security;
alter table omni.sessions          enable row level security;
alter table public.provider_keys   enable row level security;
alter table public.gateway_keys    enable row level security;
alter table public.routing_rules   enable row level security;
alter table public.routing_settings enable row level security;
alter table public.model_metrics    enable row level security;
alter table public.request_logs    enable row level security;
alter table public.response_cache  enable row level security;

create policy "users read own profile"
  on omni.users for select using (omni.uid() = id);

create policy "sessions are owner visible"
  on omni.sessions for select using (omni.uid() = user_id);

create policy "provider_keys own rows"
  on public.provider_keys for all
  using (omni.uid() = user_id) with check (omni.uid() = user_id);

create policy "gateway_keys own rows"
  on public.gateway_keys for all
  using (omni.uid() = user_id) with check (omni.uid() = user_id);

create policy "routing_rules own rows"
  on public.routing_rules for all
  using (omni.uid() = user_id) with check (omni.uid() = user_id);

create policy "routing_settings own row"
  on public.routing_settings for all
  using (omni.uid() = user_id) with check (omni.uid() = user_id);

create policy "model_metrics own rows"
  on public.model_metrics for all
  using (omni.uid() = user_id) with check (omni.uid() = user_id);

create policy "request_logs own rows"
  on public.request_logs for all
  using (omni.uid() = user_id) with check (omni.uid() = user_id);

create policy "response_cache own rows"
  on public.response_cache for all
  using (omni.uid() = user_id) with check (omni.uid() = user_id);

alter table public.app_settings enable row level security;
alter table public.usage_counters enable row level security;
alter table public.fallback_profiles enable row level security;
alter table public.sticky_sessions enable row level security;
alter table public.idempotency_keys enable row level security;

create policy "app_settings own rows"
  on public.app_settings for all
  using (omni.uid() = user_id) with check (omni.uid() = user_id);

create policy "usage_counters own rows"
  on public.usage_counters for all
  using (omni.uid() = user_id) with check (omni.uid() = user_id);

create policy "fallback_profiles own rows"
  on public.fallback_profiles for all
  using (omni.uid() = user_id) with check (omni.uid() = user_id);

create policy "sticky_sessions own rows"
  on public.sticky_sessions for all
  using (omni.uid() = user_id) with check (omni.uid() = user_id);

create policy "idempotency_keys own rows"
  on public.idempotency_keys for all
  using (omni.uid() = user_id) with check (omni.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 10. Grants (Supabase role conventions)
-- ---------------------------------------------------------------------------
-- Supabase ships these roles; create them when the schema is applied elsewhere.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin;
  end if;
end $$;

grant usage on schema omni to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
grant select on omni.users to authenticated;
grant select on omni.sessions to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated, service_role;

commit;
