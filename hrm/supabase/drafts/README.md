# Drafts: SQL that has never been applied

These files were written as migrations 009 to 012 but were never run on
production (checked 2026-12-05). They were moved here so that nobody applies
them as a set by working down the `migrations/` folder.

**Nothing in this folder is a migration.** The app pages that depend on these
tables do not work in production until the tables exist.

| File | Creates | App features that need it |
|---|---|---|
| `phase3_scheduling.sql` | `interview_slots`, booking trigger, 14 days of slots | Self-scheduling links, front-desk check-in, Interview Slots page |
| `phase4_offers_onboarding.sql` | `offers`, `onboarding_items`, `employees` | Offer letters, onboarding uploads, employee records |
| `phase5_staff_augmentation.sql` | `timesheets` and its client policies (its `clients`, `requisitions`, `requisition_candidates` and `placements` were replaced by `migrations/012_clients.sql`, its `client_users` by `migrations/013_client_logins.sql`) | Timesheets |
| `phase5_bench_search.sql` | `candidate_embeddings`, `match_candidates()` | Bench search, requisition matching |

All four need `migrations/009_phase1_hiring_foundation.sql` first.

**Do not run `phase5_staff_augmentation.sql` as it stands, before or after
012 or 013.** Its four HR tables have a different shape from the ones 012 creates
(a requisition there needs a job; in 012 it has its own title), and its
`create table if not exists` would skip them silently and then add client
policies on top. Client portal logins are now `migrations/013_client_logins.sql`.
Timesheets need a new file written against the 012 and 013 tables.

## What was fixed while they sat here

- Policies that had no role named were open to visitors who are not signed in.
  They are gone. The service role bypasses row level security and needs none.
- Policies that let a viewer delete (offers, onboarding items, employees,
  clients, requisitions, placements, timesheets) were replaced by read for any
  HR role and write for admin, recruiter and hiring manager.
- `match_candidates()` now returns rows to HR users only and cannot be called
  by visitors who are not signed in.
- `phase3_scheduling.sql` had a syntax error and could never have run. Fixed.
  Its slot seed no longer duplicates slots on a second run.
- Each employee can be created only once per application.
- Every file can be run twice without error.

Each file was run twice on a local test database. See "How 008, 009 and the
drafts were tested" in `../MIGRATIONS.md` for what that test did and did not
cover.

## Known gaps, not fixed

The client portal problems below were found in this draft and are not in
`migrations/013_client_logins.sql`, which gives a client login no table
access at all. They still apply to the draft's timesheet part.

Found on 2026-12-17 by running the client portal and timesheet code against
the phase 5 draft as different logins:

- A client login cannot read its own `clients` row, any job title or any
  candidate name (no policy lets it), so the portal shows nothing and
  `/client` used to bounce between two pages. No code creates `client_users`.
- A client login **can** read `placements.pay_rate_pkr` (what we pay the
  person), can change a timesheet's hours and status directly, and can set a
  submission to `placed`.
- Timesheets are never generated: the cron sends GET to a route that only
  answers POST, at 09:00 UTC, while the code only acts on Monday 04:00 UTC.
  The link is sent with the onboarding WhatsApp template. The public
  timesheet link accepts any number of hours, negative ones too, and reopens
  an approved timesheet. The CSV export assumes a weekly rate.

- `phase5_staff_augmentation.sql`: the two policies that let a client user
  update a submitted candidate or a timesheet limit which rows they can change
  but not which columns. Before the client portal goes live, move those
  updates behind a function or a column-limited grant.
- `phase5_staff_augmentation.sql`: a login that belongs to more than one
  client sees only its first client's data, because the policies use
  `client_id_for_current_user()`. Give each client contact one login per
  client until that is changed.
- `phase4_offers_onboarding.sql` needs two private storage buckets, `offers`
  and `onboarding`, which no file creates.
- `phase3_scheduling.sql` seeds 14 days of slots once. Nothing tops them up.
- The public pages that work by a link (offer, onboarding, timesheet,
  schedule) are reached without a login. Their API routes need their own
  review before these tables go live.

## Turning a draft into a migration

1. Decide which build step needs it. Copy only what that step needs.
2. Give it the next free number in `migrations/`.
3. Rehearse it on a copy of production, then follow the rules in
   `../MIGRATIONS.md`.
