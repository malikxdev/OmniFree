-- Add dynamic routing strategy settings + live model metrics (non-destructive).
create table if not exists public.routing_settings (
  user_id          uuid primary key references omni.users(id) on delete cascade,
  active_strategy  text not null default 'balanced',
  weights          jsonb not null default '{"reliability":50,"speed":25,"intelligence":25}'::jsonb,
  manual_order     jsonb not null default '[]'::jsonb,
  decision_rules   jsonb not null default '{"simple_model_id":"","complex_model_id":"","token_threshold":200}'::jsonb,
  updated_at       timestamptz not null default now()
);

create index if not exists routing_settings_strategy_idx
  on public.routing_settings (active_strategy);

create table if not exists public.model_metrics (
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

create index if not exists model_metrics_enabled_idx
  on public.model_metrics (user_id, is_enabled, manual_rank);

alter table public.routing_settings enable row level security;
alter table public.model_metrics enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'routing_settings' and policyname = 'routing_settings own row') then
    create policy "routing_settings own row" on public.routing_settings for all
      using (omni.uid() = user_id) with check (omni.uid() = user_id);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'model_metrics' and policyname = 'model_metrics own rows') then
    create policy "model_metrics own rows" on public.model_metrics for all
      using (omni.uid() = user_id) with check (omni.uid() = user_id);
  end if;
end $$;
