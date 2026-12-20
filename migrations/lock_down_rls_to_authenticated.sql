-- Migration: replace every "anon can do anything" policy with
-- "signed-in users can do anything".
--
-- !! ORDER MATTERS !!  Run this ONLY AFTER:
--   1. the login-enabled journal is deployed to Vercel, and
--   2. you have created your user (Supabase -> Authentication -> Users)
--      and confirmed you can sign in to the journal.
-- If you run it earlier, the currently deployed (no-login) app stops working.
-- To undo: re-run the original enable_rls_*.sql policy statements.
--
-- The Telegram bot is unaffected: it connects with the direct Postgres URL,
-- which bypasses RLS.

DO $$
DECLARE
  p RECORD;
BEGIN
  FOR p IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public' AND 'anon' = ANY (roles)
  LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', p.policyname, p.schemaname, p.tablename);
    EXECUTE format(
      'CREATE POLICY %I ON %I.%I FOR ALL TO authenticated USING (true) WITH CHECK (true)',
      regexp_replace(p.policyname, '^anon_', 'auth_'), p.schemaname, p.tablename
    );
  END LOOP;
END $$;

-- Verify: tables in public with RLS OFF (these are still open to the anon key).
-- Expect none you care about; enable RLS + add an authenticated policy for any listed.
SELECT c.relname AS table_without_rls
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity
ORDER BY 1;
