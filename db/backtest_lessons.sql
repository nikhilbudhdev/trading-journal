-- Running list of what backtesting has taught, and whether it is part of the strategy yet.
create table if not exists public.options_backtest_lessons (
  id uuid primary key default gen_random_uuid(),
  lesson text not null check (btrim(lesson) <> ''),
  implemented_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.options_backtest_lessons enable row level security;
revoke all on public.options_backtest_lessons from anon;
grant select, insert, update, delete on public.options_backtest_lessons to authenticated;
create policy "authenticated full access" on public.options_backtest_lessons
  for all to authenticated using (true) with check (true);
