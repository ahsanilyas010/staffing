-- ============================================================
-- 008: A new login no longer becomes an HR user automatically
-- ============================================================
-- Before: the trigger on_auth_user_created ran handle_new_user(), which
-- inserted every new auth user into public.hr_users as 'viewer'. A viewer can
-- read every candidate and every CV, so any login created for another purpose
-- (a client portal user, or a self-registration if public sign-up was ever
-- switched on) became HR staff.
--
-- After: handle_new_user() does nothing. HR access is given on purpose, by
-- adding the hr_users row (see "Managing HR users and roles" in SETUP.md).
--
-- The function body is replaced rather than the trigger on auth.users being
-- dropped, so this file needs no rights on the auth schema.
--
-- Existing hr_users rows are not touched.
-- Idempotent: safe to re-run.
-- ============================================================

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Intentionally empty. Do not insert into public.hr_users here.
  return new;
end;
$$;

revoke execute on function public.handle_new_user() from public, anon, authenticated;

comment on function public.handle_new_user() is
  'Does nothing since migration 008. HR access is granted by inserting into public.hr_users.';

-- Verify after running. The body shown must contain only "return new":
--   select pg_get_functiondef('public.handle_new_user'::regproc);
-- (checks/001_inspect_auth_triggers.sql prints the same.)
