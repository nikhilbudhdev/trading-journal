-- One row per weekly post that has been sent, shared by the journal and the bot
-- so the same post is never sent twice. Safe to re-run.
CREATE TABLE IF NOT EXISTS weekly_posts (
  week_start DATE NOT NULL,          -- Monday of the week the post is about
  kind TEXT NOT NULL,                -- 'review'
  source TEXT NOT NULL,              -- 'journal' or 'bot'
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (week_start, kind)
);

ALTER TABLE weekly_posts ENABLE ROW LEVEL SECURITY;

-- Signed-in users only. The bot connects directly and bypasses RLS.
DROP POLICY IF EXISTS "auth_all_weekly_posts" ON weekly_posts;
CREATE POLICY "auth_all_weekly_posts" ON weekly_posts
  FOR ALL TO authenticated USING (true) WITH CHECK (true);
