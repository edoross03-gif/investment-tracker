-- Restore per-user RLS. Undoes app/drizzle/migrations/0000_open_access_no_auth.sql
-- (deleted on this branch) and restores the per-user policies from the
-- original 2026-06 Supabase migrations.
--
-- DO NOT APPLY BLINDLY. Precondition (see README / auth plan §3): decide
-- what happens to rows with user_id IS NULL first.
--   * Real holdings -> sign in once (magic link), then UPDATE those rows
--     to your auth.users id BEFORE running step 2 below. Back up first.
--   * Sample / unknown -> DELETE the NULL rows first (after an export).
-- Step 2 fails loudly if NULL rows remain. That is intentional.
--
-- Apply to a local / staging Supabase project first, never straight to
-- the live project.

-- ── Step 1: drop the open-access policies and anon grants ──────────────
DO $$
DECLARE p record;
BEGIN
  FOR p IN
    SELECT schemaname, tablename, policyname FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('positions', 'realized_pnl', 'upload_history')
      AND policyname = 'Open access'
  LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', p.policyname, p.schemaname, p.tablename);
  END LOOP;
END $$;

REVOKE SELECT, INSERT, UPDATE, DELETE ON public.positions FROM anon;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.realized_pnl FROM anon;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.upload_history FROM anon;

-- authenticated keeps its table grants; the policies below decide what
-- an authenticated user can actually touch. RLS must stay enabled:
-- (it was enabled by the original migrations; re-assert it here.)
ALTER TABLE public.positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.realized_pnl ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.upload_history ENABLE ROW LEVEL SECURITY;

-- ── Step 2: restore NOT NULL on user_id (positions, realized_pnl) ─────
-- ONLY run this after the §3 data decision. If any NULL user_id rows
-- remain, this fails — fix the data, do not drop this step.
ALTER TABLE public.positions ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.realized_pnl ALTER COLUMN user_id SET NOT NULL;
-- upload_history.user_id stays nullable (it was nullable originally).

-- ── Step 3: restore the original per-user policies ────────────────────
-- Verbatim from the 2026-06 migrations. One policy per table, FOR ALL,
-- so SELECT / INSERT / UPDATE / DELETE are all scoped the same way.
CREATE POLICY "own positions" ON public.positions FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "own realized pnl" ON public.realized_pnl FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "own upload history" ON public.upload_history FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.positions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.realized_pnl TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.upload_history TO authenticated;
GRANT ALL ON public.positions TO service_role;
GRANT ALL ON public.realized_pnl TO service_role;
GRANT ALL ON public.upload_history TO service_role;

-- ── Verify after applying ─────────────────────────────────────────────
-- select schemaname, tablename, policyname, roles, cmd
--   from pg_policies where schemaname='public';
-- Expected: "own positions" / "own realized pnl" / "own upload history"
-- only. No "Open access". As anon, `select * from positions` must
-- return 0 rows (RLS), not an error about missing policies.
