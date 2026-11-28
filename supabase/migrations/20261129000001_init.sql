-- Leverage Radar — schema, immutability, RLS

-- ============ MARKET DATA (public read, service-role write) ============
create table public.market_prices (
  symbol      text not null check (symbol in ('QQQ','QLD','TQQQ','SPY')),
  date        date not null,
  open        double precision not null,
  high        double precision not null,
  low         double precision not null,
  close       double precision not null,       -- raw (split-adjusted by most providers)
  adj_close   double precision not null,       -- split + dividend adjusted
  volume      bigint,
  dividend    double precision default 0,
  split_ratio double precision default 1,
  source      text not null,
  fetched_at  timestamptz not null default now(),
  primary key (symbol, date)
);
create index market_prices_date_idx on public.market_prices(date);

create table public.volatility_metrics (
  date        date primary key,
  symbol      text not null default 'QQQ',
  close       double precision not null,
  ret         double precision,
  rv5 double precision, rv10 double precision, rv15 double precision,
  rv20 double precision, rv30 double precision, rv60 double precision,
  regime      text check (regime in ('low','medium','high')),
  computed_at timestamptz not null default now()
);

-- ============ STRATEGY VERSIONS (immutable) ============
create table public.strategy_configs (
  id          uuid primary key default gen_random_uuid(),
  key         text not null,
  name        text not null,
  version     int  not null,
  params      jsonb not null,   -- {window, lowVol, highVol, maxTqqq, band, frequency}
  is_default  boolean not null default false,
  tracked     boolean not null default true,   -- evaluated by the daily job
  created_by  uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  unique (key, version)
);

create or replace function public.forbid_param_update() returns trigger language plpgsql as $$
begin
  if new.params is distinct from old.params or new.version is distinct from old.version or new.key is distinct from old.key then
    raise exception 'strategy_configs are immutable — insert a new version instead';
  end if;
  return new;
end $$;
create trigger strategy_configs_immutable before update on public.strategy_configs
  for each row execute function public.forbid_param_update();

insert into public.strategy_configs (key, name, version, params, is_default) values
 ('rv15_adaptive','RV15 Adaptive Leverage',1,'{"window":15,"lowVol":0.25,"highVol":0.30,"maxTqqq":1,"band":0.10,"frequency":"monthly"}',true),
 ('rv20_conservative','RV20 Conservative',1,'{"window":20,"lowVol":0.20,"highVol":0.30,"maxTqqq":0.5,"band":0,"frequency":"monthly"}',true);

-- Daily state of each strategy version's model portfolio (used for charts & resuming)
create table public.strategy_daily (
  date             date not null,
  config_id        uuid not null references public.strategy_configs(id) on delete cascade,
  rv               double precision not null,
  target_w         double precision not null,
  model_w          double precision not null,
  deviation        double precision not null,
  status           text not null,
  kind             text not null check (kind in ('official','early_warning','none')),
  is_rebalance_day boolean not null,
  pending_w        double precision,
  explanation      text not null,
  primary key (config_id, date)
);

-- ============ SIGNALS (append-only) ============
create table public.strategy_signals (
  id                   uuid primary key default gen_random_uuid(),
  event_key            text not null unique,
  created_at           timestamptz not null default now(),
  signal_date          date not null,
  config_id            uuid not null references public.strategy_configs(id),
  strategy_key         text not null,
  strategy_version     int not null,
  kind                 text not null check (kind in ('official','early_warning')),
  status               text not null,
  rv                   double precision not null,
  prev_tqqq            double precision not null,
  new_tqqq             double precision not null,
  reason               text not null,
  source               text not null default 'live' check (source in ('live','backfill')),
  exec_date            date,
  exec_price_qld       double precision,  -- theoretical next-open fill (filled next session)
  exec_price_tqqq      double precision,
  notification_status  jsonb not null default '{}'::jsonb
);
create index strategy_signals_date_idx on public.strategy_signals(signal_date desc);

create or replace function public.signals_append_only() returns trigger language plpgsql as $$
begin
  if (new.signal_date, new.config_id, new.kind, new.status, new.rv, new.prev_tqqq, new.new_tqqq, new.reason, new.event_key)
     is distinct from (old.signal_date, old.config_id, old.kind, old.status, old.rv, old.prev_tqqq, old.new_tqqq, old.reason, old.event_key) then
    raise exception 'historical signals cannot be modified';
  end if;
  return new;
end $$;
create trigger strategy_signals_append_only before update on public.strategy_signals
  for each row execute function public.signals_append_only();
create or replace function public.forbid_delete() returns trigger language plpgsql as $$
begin raise exception 'delete not allowed on %', tg_table_name; end $$;
create trigger strategy_signals_no_delete before delete on public.strategy_signals
  for each row execute function public.forbid_delete();

-- ============ USER DATA ============
create table public.user_settings (
  user_id              uuid primary key references auth.users(id) on delete cascade,
  active_strategy_key  text not null default 'rv15_adaptive',
  conservative_band    double precision not null default 0 check (conservative_band in (0,0.05,0.10,0.15)),
  updated_at           timestamptz not null default now()
);

create table public.portfolio_holdings (
  user_id     uuid not null references auth.users(id) on delete cascade,
  symbol      text not null check (symbol in ('QLD','TQQQ','CASH')),
  units       double precision not null default 0,   -- for CASH: amount in $
  cost_basis  double precision not null default 0,   -- total original cost
  updated_at  timestamptz not null default now(),
  primary key (user_id, symbol)
);

create table public.portfolio_transactions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  trade_date  date not null,
  symbol      text not null check (symbol in ('QLD','TQQQ','CASH')),
  side        text not null check (side in ('BUY','SELL','DEPOSIT','WITHDRAW')),
  units       double precision not null,
  price       double precision not null,
  commission  double precision not null default 0,
  tax         double precision not null default 0,
  note        text,
  created_at  timestamptz not null default now()
);

create table public.portfolio_snapshots (
  user_id     uuid not null references auth.users(id) on delete cascade,
  date        date not null,
  qld_units   double precision not null,
  tqqq_units  double precision not null,
  cash        double precision not null,
  value       double precision not null,
  w_tqqq      double precision not null,
  target_w    double precision,
  primary key (user_id, date)
);

create table public.backtest_results (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  created_at   timestamptz not null default now(),
  name         text not null,
  config       jsonb not null,  -- full params + options (reproducible)
  metrics      jsonb not null,
  benchmarks   jsonb,
  data_start   date, data_end date,
  engine_version text not null
);

create table public.notification_preferences (
  user_id            uuid primary key references auth.users(id) on delete cascade,
  telegram_enabled   boolean not null default false,
  telegram_chat_id   text,
  email_enabled      boolean not null default false,
  email              text,
  push_enabled       boolean not null default false,
  push_subscriptions jsonb not null default '[]'::jsonb,
  events             text[] not null default array['rv15_cross_25','rv15_cross_30','target_shift','vol_spike','rebalance_day','portfolio_out_of_band','data_stale'],
  updated_at         timestamptz not null default now()
);

create table public.notification_logs (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  event_key  text not null,
  channel    text not null check (channel in ('telegram','email','push')),
  status     text not null default 'pending' check (status in ('pending','sent','failed','skipped')),
  title      text, body text, error text,
  created_at timestamptz not null default now(),
  sent_at    timestamptz,
  unique (user_id, event_key, channel)     -- dedupe
);

create table public.job_execution_logs (
  id           uuid primary key default gen_random_uuid(),
  job          text not null,
  session_date date,
  status       text not null check (status in ('running','success','stale','failed','skipped')),
  attempts     int not null default 1,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  details      jsonb not null default '{}'::jsonb,
  error        text
);
create index job_logs_started_idx on public.job_execution_logs(started_at desc);

-- ============ RLS ============
alter table public.market_prices           enable row level security;
alter table public.volatility_metrics      enable row level security;
alter table public.strategy_configs        enable row level security;
alter table public.strategy_daily          enable row level security;
alter table public.strategy_signals        enable row level security;
alter table public.user_settings           enable row level security;
alter table public.portfolio_holdings      enable row level security;
alter table public.portfolio_transactions  enable row level security;
alter table public.portfolio_snapshots     enable row level security;
alter table public.backtest_results        enable row level security;
alter table public.notification_preferences enable row level security;
alter table public.notification_logs       enable row level security;
alter table public.job_execution_logs      enable row level security;

-- shared, read-only for signed-in users (writes only via service role in Edge Functions)
create policy read_auth on public.market_prices      for select to authenticated using (true);
create policy read_auth on public.volatility_metrics for select to authenticated using (true);
create policy read_auth on public.strategy_configs   for select to authenticated using (true);
create policy read_auth on public.strategy_daily     for select to authenticated using (true);
create policy read_auth on public.strategy_signals   for select to authenticated using (true);
create policy read_auth on public.job_execution_logs for select to authenticated using (true);
-- users may add their own strategy versions (immutable once inserted)
create policy insert_own on public.strategy_configs for insert to authenticated
  with check (created_by = auth.uid() and is_default = false);

-- owner-only tables
do $$ declare t text; begin
  foreach t in array array['user_settings','portfolio_holdings','portfolio_transactions','portfolio_snapshots','backtest_results','notification_preferences'] loop
    execute format('create policy own_all on public.%I for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
  end loop;
end $$;
create policy own_read on public.notification_logs for select to authenticated using (user_id = auth.uid());

-- auto-create settings rows for new users
create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.user_settings(user_id) values (new.id) on conflict do nothing;
  insert into public.notification_preferences(user_id, email) values (new.id, new.email) on conflict do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();
