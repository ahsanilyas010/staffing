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
011, 012 or draft tables present. 012 and 013 as run on 2026-12-18 from the
owner's computer, after a backup in `hrm_backups\2026-12-18\`. 011, 014, 014b
and 015 as run on 2026-12-22 from the same computer, after a backup in
`hrm_backups\2026-12-22\`.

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
| `migrations/011_cv_evaluations.sql` | Applied 2026-12-22 | Build plan Step 3. Append-only `cv_evaluations` table for structured CV ranking. Depends only on 001–007 (can be applied before 009). Checked after: table empty, row level security on, no access for visitors who are not signed in. See the note on UPDATE under "Known differences". |
| `migrations/012_clients.sql` | Applied 2026-12-18 | Clients module, HR side only: `clients`, `requisitions`, `requisition_candidates`, `placements`, a `converted_client_id` column on `client_requirements`, and the functions `convert_requirement()` and `place_candidate()`. Depends only on 001 to 008 (does **not** need 009 or 011). Changes no existing row. See "Applying 012". Checked after: four new empty tables, row level security on, three policies each; every existing table had the same row count and content hash as before. |
| `migrations/013_client_logins.sql` | Applied 2026-12-18 | Client portal logins: `client_users`, a `responded_by` column on `requisition_candidates`, and the functions `client_portal_overview()` and `client_respond()`. Needs 012 first. Changes no existing row. See "Applying 013". Checked after: the only new functions a login can run are `client_portal_overview` and `client_respond`; every existing table unchanged by count and content hash. |
| `migrations/014_voice_screening.sql` | Applied 2026-12-22 | Build plan Step 4. Adds `screening_sessions`, `screening_answers`, and append-only `call_evaluations` for browser voice screening. Depends only on 001–007 + 010 (does not depend on 009, 011, 012, or 013). Checked after with `checks/005_verify_014.sql`: three empty tables, row level security on, no access for visitors who are not signed in. See the note on UPDATE under "Known differences". |
| `migrations/014b_storage_screening_audio.sql` | Applied 2026-12-22 | Build plan Step 4. Private `screening-audio` bucket (5 MB limit, audio MIME types only, zero anon policies). Checked after: the bucket is private, with 3 policies, all for signed-in users. |
| `migrations/015_companies_and_outreach.sql` | Applied 2026-12-22 | Build plan Step 5. Creates its own 5 tables only (`companies` seeded with Assorted Staffing, `candidate_opt_outs` backfilled from Do Not Contact tags, `outreach_messages`, `hr_outreach_tasks`, and split-currency idempotent `usage_events`). Does not alter `011` or `014` (Step 6a adds `company_id` to all pre-015 tables together). Depends only on 001–008 + 010. Checked after with `checks/006_verify_015.sql`: 1 company, 0 opt-outs (no candidate had the Do Not Contact tag), the other tables empty, the tag trigger enabled. All 18 tables that existed before are unchanged by row count and content hash. |
| `migrations/016_interviews_and_phone_calls.sql` | **Not applied** | Rest of build plan Step 5. Adds `interview_slots`, `interview_bookings`, `phone_calls` and `book_interview_slot()`, two `reminded_at`/task-key changes on the Step 4 tables, and takes the unused UPDATE privilege away (see "Known differences"). Needs 014 and 015, not 009. Changes no existing row. See "Applying 016". |
| `migrations/017_auto_calls.sql` | **Not applied** | Automatic AI screening calls, off by default. Adds three columns to `companies`, the table `auto_call_requests`, three columns and a unique index to `phone_calls`, and the functions `reserve_phone_call()` and `claim_auto_call_requests()`. Needs 010, 015 and 016, not 009. The only existing rows it changes are in `phone_calls`: it fills in the dialled number. See "Applying 017". |
| `migrations/018_offers_onboarding.sql` | **Not applied** | Offers and onboarding. Adds the tables `offers`, `onboarding_cases`, `onboarding_items`, `employees`, `hr_file_opens` and `storage_deletions`, the private buckets `offers` and `onboarding`, and the functions `can_manage_offers()`, `respond_to_offer()`, `withdraw_offer()`, `submit_onboarding_item()`, `review_onboarding_item()`, `confirm_hire()`, `delete_offer_documents()` and `queue_file_deletion()`. Needs 001 to 008 and 010, not 009, 016 or 017. Changes no existing row. See "Applying 018". |
| `migrations/019_call_scripts.sql` | **Not applied** | Job Call Questions. Adds the tables `call_scripts` and `call_script_versions`, the column `script_version_id` to `phone_calls`, `screening_sessions` and `auto_call_requests`, `question_results` to `call_evaluations`, the role `general`, and the functions `save_call_script_draft()` and `approve_call_script_version()`. Replaces `reserve_phone_call()` with one that also takes a script version, and lets a job call be scored without sales and support scores. Needs 016 and 017, not 009 or 018. Changes no existing row. See "Applying 019". |
| `drafts/*.sql` | Not applied | Not migrations. See `drafts/README.md`. |

When you apply a file, change its row to `Applied YYYY-MM-DD` and commit that.

### Known differences

`checks/005_verify_014.sql` expects signed-in users to have no UPDATE privilege
on `screening_answers` and `call_evaluations`. In production they have it, and
on `cv_evaluations` too: Supabase grants it by default on new tables, and 011
and 014 revoke it only from `anon`. Row level security is on and none of the
three tables has an UPDATE policy, so an update by a signed-in user matches no
rows. 016 revokes the privilege, so both layers agree once it is applied.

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

The 2026-12-18 backup (before 012 and 013) is in `hrm_backups\2026-12-18\`
the same way: `schema.sql`, `data.sql`, `roles.sql`, the four SQL files as run
(SHA-256 checked against `main`), and the output of every check. The `cvs`
files were not copied again; neither file touches storage.

The 2026-12-22 backup (before 011, 014, 014b and 015) is in
`hrm_backups\2026-12-22\`: `schema.sql`, `data.sql`, `roles.sql` and the full
output of checks 005 and 006. The SQL files were SHA-256 checked against
`staging` at `7e0ad63`. The `cvs` files were not copied again, and no restore
was tested.

How it was done there (Supabase CLI 3.6, Docker running for the dumps;
`npx` fetched CLI 3.7.0 on 2026-12-18, same commands):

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

## Applying 013

013 lets a person at a client company sign in at `/client`, see the
candidates put forward to their company and answer about each one (approve,
ask for an interview, pass). Staff create the login from the Clients page and
get a one-time link to send to that person, who chooses their own password.

How it is kept safe: a client login has **no access to any table**. Everything
it sees or does goes through `client_portal_overview()` and
`client_respond()`, which work out the company from the login itself and hand
out a fixed list of fields. Supabase's Security Advisor will list these two
functions as "security definer, executable by signed-in users". That is on
purpose; each one checks the caller first.

1. Back up first (rule 1).
2. 012 must already be applied (see "Applying 012").
3. Merge and deploy the app code that goes with 013 (the same pull request).
   Until step 5 the Clients page simply has no "Portal logins" column, and
   `/client` tells staff what it is and signs any other login out.
4. Run `checks/004_before_client_logins.sql` (read-only, no personal data).
   Expect `signup_trigger_is_empty` true, `tables_without_rls` empty,
   `views` empty, `definer_functions_a_visitor_can_run` empty, the `cvs`
   bucket private, and `logins.not_staff` 0. Any other login that is not
   staff: find out whose it is before going on.
5. Run `migrations/013_client_logins.sql` as one file (one transaction).
6. Run check 004 again: `has_013` true, and the only new entries in
   `definer_functions_a_login_can_run` are `client_portal_overview` and
   `client_respond`.
7. In Supabase, Authentication settings: "Allow new users to sign up" can stay
   off (the app's server makes the logins). The link runs out after the
   "Email OTP Expiration" time, one hour by default; it can be raised to at
   most 24 hours to give clients a day to open it.
8. Try it once: make a login for a test client with a second email address of
   your own, open the link in a private window, set a password, check the
   portal, then remove the login.

To undo before any client login is made: drop `client_respond()`,
`client_portal_overview()`, the trigger `trg_requisition_candidates_stamp_answer`
and its function, the column `requisition_candidates.responded_by` and the
table `client_users`. After real logins exist, remove them in the app first.

Things to know:

- One login belongs to one client company. Someone who works with two of our
  clients needs a login (an email address) for each.
- What a client sees: their company name; for each request the title,
  headcount, how many are placed and its status; for each candidate put
  forward the first name and the first letter of the surname (the full name
  once placed), preferred role, experience, skills, country and status; the
  people placed with them, with dates. Never an email address, phone number,
  CV, salary expectation, pay or bill rate, note, score, or anything of
  another company.
- The link is shown once, on the Clients page. Staff send it themselves
  (email, WhatsApp); Supabase sends no email for it, so its email templates
  and sending limits do not matter here. It works once. Making a new link
  cancels the one before. For a login that already has a password, "New
  sign-in link" is a password reset, and setting a new password signs that
  login out in its other browsers.
- "Remove" deletes the login in Supabase Auth. The person is signed out on
  their next page. Their answers stay, with their email address.
- Who gave each answer is kept in `requisition_candidates.responded_by`, set
  by the database from the login's email, for answers given in the portal and
  answers staff record for the client.
- Clients approving timesheets is not part of this. That old route was
  removed; it comes back with timesheets.

## Applying 016

The app works before and after this file. Until it is applied, the Interviews
page and the "AI phone call" card say which file is missing, and nothing else
changes. So the order of deploy and SQL does not matter.

1. Back up first (rule 1).
2. Run `migrations/016_interviews_and_phone_calls.sql` as one file. It is one
   transaction and safe to run twice.
3. Run `checks/007_verify_016.sql` (read-only). Every row must say `true`.
4. In the app: Interviews, add one time, invite a test candidate with your own
   email, book it from the link, then cancel it.

To undo before anyone was invited or called: drop `book_interview_slot()` and
the three tables. After that, fix forward.

Things to know:

- Logins can only read the three tables. All writes go through the app's
  server, which checks the role first.
- A candidate has at most one open invitation or booking, and at most one
  running call. The database enforces both.
- `/api/cron/reminders` runs once a day at 10 AM Pakistan time. It sends the
  reminders and settles calls whose result never arrived.
- An AI call also needs the three `VAPI_*` settings (see `.env.local.example`).

Tested on 2026-12-22 on a local PostgreSQL 16 database built from 001, 003 to
008, 010 to 015: run twice without an error, check 007 all true, and 20 people
booking one time with 3 places at the same moment gave exactly 3 bookings. Not
tested: a copy of the production data.

## Applying 017

1. 016 must be applied first. Back up, and rehearse on a copy.
2. Run `migrations/017_auto_calls.sql`, then `checks/008_verify_017.sql`. Every
   row of the check must say `true`. The check only reads.
3. The switch stays off. An admin turns it on under Outreach & Billing,
   Automatic Calls, on the live site, once the settings are complete.

The app works with and without 017, so the order of deploy and SQL does not
matter. Without it HR's calls use the old limits per candidate, and automatic
calls do nothing. With it, HR's calls also use the locked limits per number.

If it fails because of the unique index `phone_calls_one_live_per_number`, two
open calls have the same number. Wait until both are settled and run it again.

Good to know:

- Staging and previews use the live database. Automatic calls therefore only
  run where Vercel sets `VERCEL_ENV` to `production`.
- Deleting a candidate also deletes the record that their number got a link. If
  that person applies again within 30 days they can get a second one.
- Only applicants from the website form with consent get a link. CSV imports
  and candidates that HR adds do not.

To undo it, switch automatic calls off first, deploy an app version without
them, then drop the two functions, the five triggers, the table and the columns.

It was tested on a local PostgreSQL 16 database built from the files in this
folder (production is 17), run twice, with made-up rows:
`tests/017_auto_calls.sh` covers the locks, the limits, retries and who can read
or write what. That script writes rows, so it only accepts a local database
without candidates. Not tested on a copy of production.

## Applying 018

1. Back up, and rehearse on a copy.
2. Run `migrations/018_offers_onboarding.sql`, then `checks/009_verify_018.sql`.
   Every row of the check must say `true`. The check only reads.
3. Reload the HRM as an admin. **Offers** and **Onboarding** are now in the
   sidebar, and a candidate's page has an Offer section.

The app works with and without 018, so the order of deploy and SQL does not
matter. Without it those pages say that they are not set up yet.

Do not run `drafts/phase4_offers_onboarding.sql`, before or after. It makes
tables with the same names in another shape.

Good to know:

- Staging and previews use the live database and keys. So offers and onboarding
  can be changed only where Vercel sets `VERCEL_ENV` to `production`. Elsewhere
  the pages show a message and the routes refuse.
- Only admins and recruiters can read offers, onboarding files and employees.
  Hiring managers and viewers cannot. Nobody can write with a login: the app's
  routes check the person and then write on the server.
- Links are never stored or logged, only a hash. An offer link works for 72
  hours, an onboarding link for 14 days.
- `hr_file_opens` records who opened which letter or document.
- Deleting a candidate, in the Supabase dashboard too, notes their offer and
  onboarding files in `storage_deletions`. The daily clean-up at 9 AM Pakistan
  time (`/api/cron/voice-retention`) deletes the files and tries again on the
  next day if storage is down. Their CV and voice recordings are not part of this.
- An employee's candidate record cannot be deleted. Mark them as left on their
  onboarding page, then delete the documents.
- On the Offers page an admin can delete the letter and documents of one person
  who declined, was withdrawn or left. The offer's own row, with the salary,
  stays. Nothing is deleted by age: how long to keep papers is still to be decided.

To undo it, first deploy an app version without offers. Then delete the files
in the two buckets, the buckets, the six tables and the eight functions. After
real use this destroys signed letters, so take a backup first.

It was tested on a local PostgreSQL 16 database built from the files in this
folder (production is 17), run twice, with made-up rows, with and without 016
and 017: `tests/018_offers_onboarding.sh` covers the locks, two answers at the
same moment, hiring, deleting files, and who can read or write what. That script writes rows, so
it only accepts a local database without candidates. Not tested on a copy of
production or with real file storage.

## Applying 019

1. 016 and 017 must be applied first. Back up, and rehearse on a copy.
2. Run `migrations/019_call_scripts.sql`, then `checks/010_verify_019.sql`. Every
   row of the check must say `true`. The check only reads.
3. Reload the HRM. **Call Scripts** is now in the sidebar. A recruiter or admin
   writes a script, and an admin approves it.

**Do not run 017 again after 019.** It would bring back the old
`reserve_phone_call()` next to the new one, and then there are two ways to start
a call. If it happens, run 019 again: it removes the old one.

The app works with and without 019, so the order of deploy and SQL does not
matter. Without it, sales and support calls work as before and the Call Scripts
page says that it is not set up yet.

Good to know:

- Staging and previews use the live database and keys. Once 019 is applied, a
  script approved on staging is live, and a call started there is a real call.
- An approved version never changes, and a version that a call used cannot be
  deleted. An edit makes a new version.
- Applicants see a script only after an admin ticks "Applicants can choose it".
  A person who agreed to a version that is retired before the call gets no call.
- Everyone in HR can read the scripts. Client logins and visitors cannot.

To undo it, switch automatic calls off and deploy an app version without call
scripts. Job calls would lose their questions and ratings, so take a backup
first. Then delete the `general` rows, drop the new columns, the two tables and
the new functions, and run 017 again for the old `reserve_phone_call()`.

It was tested on a local PostgreSQL 16 database built from the files in this
folder (production is 17), run twice, with made-up rows, with and without 018:
`tests/019_call_scripts.sh` covers who can read, write and approve, two approvals
at the same moment, versions that may not change, and which scripts a call may
use. That script writes rows, so it only accepts a local database without
candidates. Not tested on a copy of production.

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

## How 013 was tested

On 2026-12-18, on the same local PostgreSQL 17.12 database with 012 applied,
and then with the real Supabase sign-in server: GoTrue v2.200.0 taken from
Supabase's own `supabase/gotrue` image, which created its own `auth` tables,
with PostgREST and the app in a real browser in front of it.

- 013 was run three times: no error, and a checksum of every existing table
  was the same before and after.
- 17 checks as different logins: a login with no role sees nothing and cannot
  give itself access; a viewer cannot add a login; a staff login cannot be
  made a client login; one login, one client; nobody can edit or delete a
  login through the API; the client sees its own company only, with exactly
  the fields listed above and no email, phone, rate or other company in it;
  a client login reads no table and no file; it can answer about its own
  candidates only, never set `placed`, never change a placed candidate;
  staff answers are recorded with their email; a visitor can run neither
  function; deleting the login ends access at once and keeps the history.
- Each of those protections was also removed on purpose, one at a time, in
  a copy of 013 (11 broken copies): the checks caught every one.
- 31 checks in the browser, from a recruiter making a login to the client
  setting a password, answering, seeing a placement without its rates, a
  second client seeing only its own, a reset link, a viewer being refused,
  removing a login, and signed-out callers getting 401.
- The sign-in steps also work with Supabase's "Secure password change"
  setting on, and the portal fits a phone screen.

Not tested: a copy of the real production data, and the production Supabase
project's own Auth settings (link expiry, password rules). Step 8 of
"Applying 013" covers the second.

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
