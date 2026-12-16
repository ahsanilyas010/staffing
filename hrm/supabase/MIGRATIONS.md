# Database changes: what is applied and what is not

This file is the record of which SQL files have been run on the production
database. Update the table every time a file is applied. If this file and the
database disagree, the database is right: check it, then correct this file.

## Status

Production state as reported from read-only checks on 2026-12-05. It was not
re-checked from this repository, so confirm before relying on it.

| File | Production | Notes |
|---|---|---|
| `migrations/001_hrm_schema.sql` | Applied | Core tables. |
| `migrations/002_import_candidates.sql` | Applied | One-off import. **Never run it again**: it would duplicate every candidate. |
| `migrations/003_website_intake_and_security.sql` | Applied | Defines `is_hr_user()`, `hr_can_write()`, `is_hr_admin()`. Later files rely on them and must not redefine them. |
| `migrations/004_storage_cvs.sql` | Applied | Private `cvs` bucket. |
| `migrations/005_client_requirements.sql` | Applied | |
| `migrations/006_client_requirement_notes.sql` | Applied | |
| `migrations/007_candidate_department_source_site.sql` | Applied | |
| `migrations/008_signup_no_auto_hr_user.sql` | **Not applied. Apply next.** | A new login no longer becomes an HR viewer automatically. |
| `migrations/009_phase1_hiring_foundation.sql` | **Not applied. Do not apply yet.** | Hiring module tables. Apply as part of build plan Step 2, after the steps under "Before 009" below. |
| `migrations/010_phone_e164_and_stage_moves.sql` | **Not applied. Apply before 009.** | Build plan Step 2. Adds `candidates.phone_e164` (filled by Postgres), `move_candidate_stage()` and a trigger that keeps a candidate's stage equal to their application's. Needs only 001 to 007. Changes no existing data. |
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

## Applying 008

1. Back up (rule 1).
2. Run `checks/001_inspect_auth_triggers.sql` and keep the output. It shows the
   current body of `handle_new_user()` and every HR user.
3. Run `migrations/008_signup_no_auto_hr_user.sql`.
4. Run the check again. The function body must now contain only `return new`.
5. From now on, HR access is given by adding the `hr_users` row yourself. See
   "Managing HR users and roles" in `SETUP.md`.

008 changes nothing for people who already have access.

## Applying 010

010 does not depend on 009. Apply it first, because the app's stage moves and
phone handling use it, while 009 still needs a rehearsal on a copy.

1. Back up (rule 1).
2. Run `oneoff/2026-12_reconcile_stage_drift.sql` first if it has not been run,
   so the 7 drifted rows are fixed before the trigger starts keeping the two
   stage columns equal.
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

## Before 009

1. Run `oneoff/2026-12_reconcile_stage_drift.sql`. It copies the pipeline
   stage from the candidate onto the application for rows that drifted (7 on
   2026-12-05) and lists any row it left for HR to decide. It refuses to run
   once 009 is in place, because 009 logs every stage change and the clean-up
   would be logged as 7 moves made today.
2. Rehearse 009 on a copy of production.
3. Know what 009 changes for staff: three stages are added and all stages are
   renumbered into one order of 12. The 13 job templates it seeds are created
   paused, so nothing appears on the public apply pages until HR opens a job.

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
