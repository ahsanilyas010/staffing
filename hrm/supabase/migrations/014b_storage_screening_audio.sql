-- ============================================================
-- Assorted Staffing — Migration 014b (Step 4: Audio Storage)
-- Private "screening-audio" bucket for browser voice screenings
-- and recorded listening/objection prompt clips.
--
-- Kept separate from 014_voice_screening.sql (same convention as
-- 004_storage_cvs.sql): if your project restricts storage.objects
-- policy DDL from the SQL Editor, 014 is unaffected — create the
-- private bucket and policies in Dashboard → Storage instead.
--
-- Security model:
--   • ZERO anon policies. Candidates upload ONLY via one-time
--     signed upload URLs minted by our server with the service role.
--   • HR users read recordings via short-lived signed URLs.
--   • HR writers may upload prompt audio clips under prompts/*.
--   • Admins may delete expired recordings (e.g., 180-day retention).
-- ============================================================

begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'screening-audio',
  'screening-audio',
  false,
  5242880,
  array[
    'audio/webm',
    'audio/mp4',
    'audio/m4a',
    'audio/x-m4a',
    'audio/aac',
    'audio/ogg',
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/x-wav'
  ]
)
on conflict (id) do update
set public             = false,
    file_size_limit    = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "screening_audio_hr_read" on storage.objects;
create policy "screening_audio_hr_read" on storage.objects
  for select to authenticated
  using (bucket_id = 'screening-audio' and public.is_hr_user());

drop policy if exists "screening_audio_hr_upload_prompts" on storage.objects;
create policy "screening_audio_hr_upload_prompts" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'screening-audio'
    and name like 'prompts/%'
    and public.hr_can_write()
  );

drop policy if exists "screening_audio_admin_delete" on storage.objects;
create policy "screening_audio_admin_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'screening-audio' and public.is_hr_admin());

commit;
