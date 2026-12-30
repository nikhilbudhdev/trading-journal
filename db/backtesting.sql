-- Backtesting log, kept apart from live trades so it never reaches balances, live analytics or posts.
create table if not exists public.options_backtest_trades (
  id uuid primary key default gen_random_uuid(),
  ticker text not null,
  position_side text,
  option_type text,
  play_type text,
  setup text,
  entry_date date not null,
  exit_date date,
  planned_r numeric,
  result_r numeric,
  status text not null default 'open' check (status in ('open', 'closed')),
  forecast_url text,
  entry_url text,
  exit_url text,
  notes text,
  checklist jsonb,
  journal_notes text,
  journal_reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'closed') = (result_r is not null and exit_date is not null)),
  check (exit_date is null or exit_date >= entry_date)
);

alter table public.options_backtest_trades enable row level security;
revoke all on public.options_backtest_trades from anon;
grant select, insert, update, delete on public.options_backtest_trades to authenticated;
create policy "authenticated full access" on public.options_backtest_trades
  for all to authenticated using (true) with check (true);
