-- Migration: weekly forecasts (next-week trade ideas)
-- Run in Supabase SQL Editor. Safe to re-run.
--
-- One row per idea (typically 5-6 per week). The journal app writes these
-- while signed in. The Telegram/X publisher reads rows with status
-- 'approved' that haven't been published yet, using the direct DB
-- connection (which bypasses RLS).

CREATE TABLE IF NOT EXISTS weekly_forecasts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  week_start DATE NOT NULL,                 -- Monday of the trading week being forecast
  sort_order INT NOT NULL DEFAULT 0,
  ticker TEXT NOT NULL,
  bias TEXT NOT NULL DEFAULT 'bullish' CHECK (bias IN ('bullish', 'bearish', 'neutral')),
  option_idea TEXT,                         -- optional, e.g. "QQQ 640P Dec 24"
  tradingview_url TEXT,
  entry_price NUMERIC,                      -- underlying (stock) prices
  tp_price NUMERIC,
  sl_price NUMERIC,
  commentary TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  published_telegram_at TIMESTAMPTZ,
  published_x_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS weekly_forecasts_week_idx ON weekly_forecasts (week_start, sort_order);

-- Link a taken trade back to the forecast it came from (used for
-- "forecasted vs taken" in recaps and the weekly review).
ALTER TABLE options_trades ADD COLUMN IF NOT EXISTS forecast_id UUID REFERENCES weekly_forecasts(id);

ALTER TABLE weekly_forecasts ENABLE ROW LEVEL SECURITY;

-- Signed-in users only. NOT readable by the public anon key.
DROP POLICY IF EXISTS "auth_all_weekly_forecasts" ON weekly_forecasts;
CREATE POLICY "auth_all_weekly_forecasts" ON weekly_forecasts
  FOR ALL TO authenticated USING (true) WITH CHECK (true);
