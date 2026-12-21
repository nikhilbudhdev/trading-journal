-- Migration (step A of 2): let signed-in users read/write every table that
-- currently has an anon policy. ADDITIVE ONLY: no policy is dropped, so the
-- currently deployed (no-login) app keeps working exactly as it does now.
-- Safe to re-run.
--
-- Step B (later, after the login-enabled journal is deployed):
--   run lock_down_rls_to_authenticated.sql to remove the anon policies.
--
-- Rollback: DROP POLICY "auth_twin_<name>" ON <table>; for each created below.

DO $$
DECLARE
  p RECORD;
BEGIN
  FOR p IN
    SELECT DISTINCT schemaname, tablename
    FROM pg_policies
    WHERE schemaname = 'public' AND 'anon' = ANY (roles)
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', 'auth_twin_' || p.tablename, p.schemaname, p.tablename);
    EXECUTE format(
      'CREATE POLICY %I ON %I.%I FOR ALL TO authenticated USING (true) WITH CHECK (true)',
      'auth_twin_' || p.tablename, p.schemaname, p.tablename
    );
  END LOOP;
END $$;
