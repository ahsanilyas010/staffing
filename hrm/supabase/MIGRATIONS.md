# Database changes: what is applied and what is not

This file is the record of which SQL files have been run on the production
database. Update the table every time a file is applied. If this file and the
database disagree, the database is right: check it, then correct this file.

## Status

Production state: 001 to 007 as reported from read-only checks on 2026-12-05;
008, the reconcile script and 010 as run on 2026-12-16 from the owner's
computer with the Supabase CLI, after a backup. Confirmed again on 2026-12-17
with `checks/003_preflight_hiring_and_clients.sql`: PostgreSQL 17.12, 262
candidates, 6 client requirements, 5 HR logins, 9 stages, none of the 009,
011, 012 or draft tables present.

| File | Production | Notes |
|---|---|---|
| `migrations/001_hrm_schema.sql` | Applied | Core tables. |
| `migrations/002_import_candidates.sql` | Applied | One-off import. **Never run it again**: it would duplicate every candidate. |
| `migrations/003_website_intake_and_security.sql` | Applied | Defines `is_hr_user()`, `hr_can_write()`, `is_hr_admin()`. Later files rely on them and must not redefine them. |
| `migrations/004_storage_cvs.sql` | Applied | Private `cvs` bucket. |
| `migrations/005_client_requirements.sql` | Applied | |
| `migrations/006_client_requirement_notes.sql` | Applied | |
| `migrations/007_candidate_department_source_site.sql` | Applied | |
| `migrations/008_signup_no_auto_hr_user.sql` | Applied 2026-12-16 | A new login no longer becomes an HR viewer automatically. Checked after: the function body is only `return new`, the 4 HR users are unchanged. |
| `oneoff/2026-12_reconcile_stage_drift.sql` | Run 2026-12-16 | Fixed 8 applications (7 on 2026-12-05, one more card was moved since), left 0 for HR. Drift count after: 0. |
| `migrations/009_phase1_hiring_foundation.sql` | **Not applied. Do not apply yet.** | Hiring module tables. Needs a rehearsal on a copy first. See "Before 009" below. |
| `migrations/010_phone_e164_and_stage_moves.sql` | Applied 2026-12-16 | Build plan Step 2. Adds `candidates.phone_e164` (filled by Postgres), `move_candidate_stage()` and a trigger that keeps a candidate's stage equal to their application's. Applied before 009 on purpose. Changed no existing data. Checked after: of 262 candidates 253 have a usable number, 3 have one that cannot be read and 6 have none; signed-in users can no longer run the old `advance_candidate_stage()`; drift 0. |
| `migrations/011_cv_evaluations.sql` | **Not applied.** | Build plan Step 3. Append-only `cv_evaluations` table for structured CV ranking. Depends only on 001–007 (can be applied before 009). |
| `migrations/012_clients.sql` | **Not applied.** | Clients module, HR side only: `clients`, `requisitions`, `requisition_candidates`, `placements`, a `converted_client_id` column on `client_requirements`, and the functions `convert_requirement()` and `place_candidate()`. Depends only on 001 to 008 (does **not** need 009 or 011). Changes no existing row. See "Applying 012". |
| `migrations/014_voice_screening.sql` | **Not applied.** | Build plan Step 4. Adds `screening_sessions`, `screening_answers`, and append-only `call_evaluations` for browser voice screening. Numbered `014` because PR 13 uses `013_client_logins.sql`. Depends only on 001–007 + 010 (does not depend on 009, 011, 012, or 013). |
| `migrations/014b_storage_screening_audio.sql` | **Not applied.** | Build plan Step 4. Private `screening-audio` bucket (5 MB limit, audio MIME types only, zero anon policies). |
| `drafts/*.sql` | Not applied | Not migrations. See `drafts/README.md`. |

When you apply a file, change its row to `Applied YYYY-MM-DD` and commit that.

## Rules

1. **Back up first.** Take a database backup and a copy of the `cvs` bucket
   before any file is applied. Keep backups outside this repository.
2. **One file at a time, in number order,** in the Supabase SQL Editor. Read
   the output before running the next one. The one exception to number order:
   010 is applied before 009 (see "Applying 010").
3. **Do not run `supabase db push` on production.** Files 001 to 007 were
   applied by hand, so production has no migration history table and the CLI
   has no record that they ran. `db push` runs every file it has no record
   of, and running 002 again duplicates every candidate. If the CLI is ever
   adopted, start with `supabase db push --dry-run` and read the list it
   prints. How the CLI treats these `001_`-style file names has not been
   tested here.
4. **Rehearse on a copy** before applying anything from 009 onwards.
5. **New policies:** name the role with `to authenticated` (a policy with no
   `to` also applies to visitors who are not signed in), and never use
   `for all using (is_hr_user())` for a table viewers should only read, because
   that also lets a viewer delete. The service role needs no policy.

## Backups and how SQL is run

The 2026-12-16 backup is on the owner's computer in `hrm_backups\2026-12-16\`
beside the repository folder: `schema.sql`, `data.sql`, `roles.sql`, the `cvs`
bucket files, the outputs of each step, and the undo files
(`handle_new_user_before.sql`, `applications_stage_before.csv`,
`candidates_stage_before.csv`). It holds personal data. Never commit it.

How it was done there (Supabase CLI 3.6, Docker running for the dumps):

- Three dumps with `supabase db dump`: the schema, the data
  (`--data-only --use-copy`) and the roles (`--role-only`).
- SQL files with `supabase db query`, one file per command:

```
npx supabase db query --remote=<project-ref> --read-only -f <check.sql>
npx supabase db query --remote=<project-ref> --yes -f <one-file.sql>
```

CLI 3.6 did not find the older link file on that machine, so the plain
`--linked` form failed and the project was named explicitly. In read-only mode
the CLI refuses a `do $$ ... $$` block, so a file that contains one has to run
without `--read-only`.

`db query` runs one file and nothing else. It is not `db push`: rule 3 stands.

## Applying 008

Done on 2026-12-16. Kept for the record.

1. Back up (rule 1).
2. Run `checks/001_inspect_auth_triggers.sql` and keep the output. It shows the
   current body of `handle_new_user()` and every HR user.
3. Run `migrations/008_signup_no_auto_hr_user.sql`.
4. Run the check again. The function body must now contain only `return new`.
5. From now on, HR access is given by adding the `hr_users` row yourself. See
   "Managing HR users and roles" in `SETUP.md`.

008 changes nothing for people who already have access.

## Applying 010

Done on 2026-12-16. Kept for the record. The outputs before and after, and
the old definition of `advance_candidate_stage()` for an undo, are in the
backup folder. A test that moved one application's stage inside a transaction
and rolled it back showed the candidate following its application.

010 does not depend on 009. It was applied first, because the app's stage
moves and phone handling use it, while 009 still needs a rehearsal on a copy.

1. Back up (rule 1).
2. The reconcile script must have run first (it did, on 2026-12-16), so no
   drifted rows exist when the trigger starts keeping the two stage columns
   equal. `checks/002_data_quality.sql` section 4 should list no rows.
3. Run `migrations/010_phone_e164_and_stage_moves.sql`.
4. Run the three queries at the bottom of that file. Expect almost every
   candidate with a phone number to be "usable", and `false` for the last one.
5. Open the pipeline board, move one candidate to another stage and back.

The app works before and after this file: `src/lib/stages.ts` falls back to
writing both stage columns itself while `move_candidate_stage()` is missing.
After 010 the move is one transaction and viewers get a clear refusal.

`candidates.phone_e164` is read-only. To correct a number, edit
`candidates.phone` and the column follows. A null `phone_e164` means the
number cannot be dialled or texted. `checks/002_data_quality.sql` lists those
rows and the duplicate candidates, by id only.

On production on 2026-12-16, after 010, that check counted: 9 candidates with
no usable phone (6 empty, 3 unreadable), 9 groups of candidates sharing an
email, 12 groups sharing a phone number, and no stage drift. Duplicates are
listed for HR to review and are never merged automatically.

## Applying 012

012 is what "Convert to client" on a client requirement needs. It was written
on 2026-12-17 after an audit of `drafts/phase5_staff_augmentation.sql`, and it
replaces the HR side of that draft. It leaves out client portal logins and
timesheets on purpose: both were found unsafe or unable to work (see the
draft's README) and come back as their own files when they are built.

Order matters: **deploy the app code first, then run 012.** The old Convert
button, pressed after 012 exists, would leave a client row with no requisition
behind. The new code pressed before 012 exists writes nothing and only shows
an error.

1. Back up first (rule 1).
2. Merge and deploy the app code that goes with 012 (the same pull request).
   Until step 4 the Clients, Requisitions and Placements pages show a "could
   not load" message, and Convert fails without writing anything.
3. Run `checks/003_preflight_hiring_and_clients.sql` (read-only, prints
   counts and structure, no personal data). `names_that_would_collide` must
   be empty and `server_version` should still be 17.x.
4. Run `migrations/012_clients.sql` as one file. It is one transaction: an
   error leaves nothing behind. It ends by asking the API to reload its list
   of tables, so no restart is needed.
5. Check: the four tables exist with row level security on and three
   policies each (read, insert, update; nobody can delete), and
   `select count(*) from client_requirements` is unchanged. Then convert one
   real requirement in the app.

To undo before any client is entered: drop the two functions, the four tables
and the `converted_client_id` column. After real clients exist, do not drop;
fix forward.

Things to know:

- Converting never creates a public job advert. A requisition carries its own
  title, copied from the requirement's "roles" text.
- Two requirements from the same company become two requisitions under one
  client. The app asks before it reuses an existing client.
- Rates on a placement are PKR per month. The guarantee period is 30 days
  from the start date.
- Nothing can be deleted from these tables through the app. A requisition is
  cancelled, a placement is ended.
- `activity_log` comes with 009, so until 009 is applied the "who did it" for
  these tables is the `created_by` / `submitted_by` column on each row.
- The Step 4 plan also names a file 012. Whichever is merged second takes the
  next free number; the files do not depend on each other.

## Before 009

1. `oneoff/2026-12_reconcile_stage_drift.sql` was run on 2026-12-16 and 010
   now keeps the two stage columns equal, so no new drift is expected. Run
   `checks/002_data_quality.sql` again just before 009 anyway and re-run the
   reconcile script if section 4 lists rows. The script refuses to run once
   009 is in place, because 009 logs every stage change and the clean-up
   would be logged as moves made that day.
2. Rehearse 009 on a copy of production.
3. Know what 009 changes for staff: three stages are added and all stages are
   renumbered into one order of 12. The 13 job templates it seeds are created
   paused, so nothing appears on the public apply pages until HR opens a job.

## How 012 was tested

On 2026-12-17, on a local PostgreSQL 17.12 database (the production version)
built from the repository files in production order (001 to 008, the
reconcile script, 010) and filled with invented rows to the production counts
(262 candidates and applications, 6 client requirements, 5 HR logins).

- 012 was run twice: no error, and a checksum of every existing table was the
  same before and after. Stages stayed at 9 and jobs at 0.
- 17 checks as different logins: a viewer, a login with no HR row and a
  visitor are refused; a recruiter converts; converting twice is harmless; a
  second requirement from the same company is attached only when asked;
  placing needs the client's approval, a start date and an open requisition;
  nobody is placed twice; a requisition turns `filled` at its headcount;
  nothing can be deleted, not even by an admin.
- The app screens were run in a real browser against that database through
  PostgREST (the API server Supabase uses) with a stand-in for sign-in:
  24 checks from "Convert to client" to an ended placement, as a recruiter, a
  viewer and signed out.
- For comparison, 009 followed by the phase 5 draft was also run twice on the
  same database: no error and no change to existing rows other than 3 added
  stages and 13 paused jobs.

Not tested: a copy of the real production data, and real Supabase sign-in.

## How 008, 009 and the drafts were tested

They were run on a local PostgreSQL 16 database built from files 001 to 007,
with stand-ins for the parts Supabase provides (the `auth` and `storage`
schemas, the `anon`, `authenticated` and `service_role` roles, and a copy of
the sign-up trigger as it is on production). Each file was run twice to prove
that a second run changes nothing and raises no error.

Checked after the runs:

- Before 008 a new login becomes an HR viewer. After 008 it does not, and
  existing HR users are unchanged.
- After 009 there are 12 stages at positions 1 to 12 with no duplicates, the
  13 seeded jobs are paused, and no policy is open to visitors who are not
  signed in.
- A visitor who is not signed in reads no rows from the message queue, the job
  queue or offers.
- A viewer cannot delete offers or employees and cannot queue messages. A
  recruiter can.
- A login with no `hr_users` row reads no candidates.
- `match_candidates()` returns rows to HR users only.
- A client login reads and approves only its own client's timesheets and
  candidate submissions, cannot approve the same timesheet twice, and reads no
  candidates and no HR users.
- The reconcile script fixed 7 seeded rows, left 3 ambiguous rows alone, and
  changed nothing on a second run.

010 was tested the same way on 2026-12-16, on top of 001 to 008, run twice,
and again with 009 applied before it and after it:

- The SQL phone rule and the TypeScript one (`src/lib/phone.ts`) gave the same
  answer for 51 test numbers. Of the 206 imported candidates, 199 phone
  numbers were readable; the other 7 were empty or one digit short.
- A recruiter's move changes the candidate and the application together. A
  viewer, a login with no HR row and a visitor are refused, also on the old
  `advance_candidate_stage()`.
- A stage written on an application alone is copied to the candidate. A closed
  application does not override an open one.
- `phone_e164` follows an edit of `phone`, is null for an unreadable number,
  and cannot be written directly.
- The website form still saves a candidate and creates the application.
- With 009 in place a move writes exactly one stage-history row.

Not covered by that test: the real Supabase `auth` and `storage` schemas, the
real production data, and anything that depends on the Supabase platform
version. That is why rule 4 says to rehearse on a copy first.
