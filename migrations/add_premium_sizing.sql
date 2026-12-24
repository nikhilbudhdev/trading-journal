-- Premium-at-risk sizing for long options.
-- risk_at_entry holds the full premium (the trade's 1R); these keep the rest.
ALTER TABLE options_trades ADD COLUMN IF NOT EXISTS planned_stop_loss numeric;
ALTER TABLE options_trades ADD COLUMN IF NOT EXISTS sizing_rule text;
ALTER TABLE options_trades ADD COLUMN IF NOT EXISTS over_cap_reason text;
