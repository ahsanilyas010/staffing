# Step 6 Multi-Tenant SaaS Architecture Blueprint

> **Timing:** Deferred until after Assorted Staffing completes one full end-to-end hiring campaign on Steps 3–5, as decided. Step 5 (`015_companies_and_outreach.sql`) already establishes `public.companies` (seeded with Assorted Staffing) and puts `company_id` on every new Step 5 table plus the split-currency `usage_events` ledger.

---

## 6a. Separate Companies & Strict Isolation

### Database Migration (`016_multi_tenant_isolation.sql`)
1. **`public.company_memberships`**:
   - `(company_id uuid references public.companies(id), auth_user_id uuid references auth.users(id), role text check (role in ('owner','admin','recruiter','hiring_manager','viewer')), created_at, primary key (company_id, auth_user_id))`.
   - Backfill all existing `hr_users` into `company_memberships` for Assorted Staffing (`00000000-0000-4000-8000-000000000001`).
   - Add `is_platform_admin()` helper for Assorted internal operators.
2. **Add `company_id` to all pre-015 tables in one single migration**:
   - `candidates`, `applications`, `pipeline_stages`, `jobs`, `interviews`, `interview_transcripts`, `notes`, `tags`, `candidate_tags`, `email_templates`, `client_requirements`, `client_requirement_notes`, `cv_evaluations` (011), `clients`, `requisitions`, `requisition_candidates`, `placements` (012), `client_users` (013), `screening_sessions`, `screening_answers`, `call_evaluations` (014).
   - Default all existing rows to Assorted Staffing (`00000000-0000-4000-8000-000000000001`), then enforce `not null` + composite indexes `(company_id, created_at desc)`.
3. **Rewrite RLS helper functions & policies**:
   - `is_company_member(p_company_id uuid)`
   - `company_can_write(p_company_id uuid)`
   - `is_company_admin(p_company_id uuid)`
   - Replace every `public.is_hr_user()` policy with `public.is_company_member(company_id)`.
4. **Per-company Storage folders**:
   - New uploads move to `<company_id>/cvs/...` and `<company_id>/sessions/<session_id>/...`.
   - Update storage RLS policies to match `(storage.foldername(name))[1]::uuid` against `is_company_member(...)`.
   - Keep existing Assorted paths readable during transition by continuing to read `storage_path` directly from DB rows.

### Highest Risk: Service-Role Code Isolation Matrix
Every server route using `createServiceClient()` bypasses RLS and **must** derive `company_id` from verified DB state (never from request body/query params) and pass `.eq('company_id', companyId)` on every read/write:

| Surface | How `company_id` is derived | Mandatory Automated Isolation Test |
|---|---|---|
| `/api/screen/[token]/*` | From `screening_sessions.company_id` via `token_hash` | Token from Company A cannot read/upload/submit Company B's session or trigger Company B peer transcript comparison |
| `/api/opt-out/[token]` | From `outreach_messages.company_id` via `opt_out_token_hash` | Opting out via Company A link opts out ONLY in Company A (Company B unaffected) |
| `/api/webhooks/twilio/{status,sms,whatsapp}` | From `outreach_messages.company_id` (by `MessageSid`) or dedicated Twilio sender number → `companies` mapping | Webhook for Company A's `MessageSid` never updates or bills Company B |
| `/api/cron/voice-retention` | Loops per company using each company's own `channel_settings.retentionDays` | Company A's 30-day retention purge never deletes Company B's 180-day recordings |
| `/api/apply` | From the job/apply slug's `company_id` | Public apply for Company A never reads or deduplicates against Company B's candidates |
| `/api/client/*` | From `client_users.company_id` | Company A client portal login never sees Company B's requisitions or candidates |

---

## 6b. Per-Company Settings & Branding
Extend `public.companies` (`channel_settings`, `branding_settings`, `screening_settings`):
- **Channels & Numbers:** Enabled channels, fallback order, own Twilio/WhatsApp sender numbers (or Assorted shared pool), approved WhatsApp `ContentSid` templates, custom Resend `from` address.
- **Templates & Consent:** Company-specific EN/Urdu outreach copy and consent wording versions.
- **Rubric Weights:** Per-company CV and voice scoring weights (computed on read — zero model re-runs).
- **Guardrails:** Calling hours in company timezone, daily caps, recording retention days.
- **Branding:** Logo URL, brand primary color, company display name on `/apply`, `/screen/[token]`, `/opt-out/[token]`, and `/client`.

---

## 6c. Plans, Feature Flags & Monthly Invoicing
- Add `plan_settings jsonb` on `public.companies`: feature gates (`cv_ranking`, `voice_screening`, `client_portal`, `automated_outreach`), monthly base fee, included unit allowances.
- Add `public.invoices` + `public.invoice_lines` generated directly from `public.usage_events` (using the snapshotted `unit_cost_usd`, `unit_price`, `price_currency`, and `fx_rate_usd_to_price`).
- Phase 1 billing: export/generate monthly PDF/CSV invoice by hand and reconcile bank transfers.
- Phase 2 billing: add Stripe / local Pakistani payment gateway webhooks once recurring customer count justifies it.

---

## 6d. Company Onboarding (Internal Admin First)
- Build `/admin/companies` gated strictly on `is_platform_admin()`:
  - Create company (slug, name, billing currency, FX rate, initial rate card, feature flags).
  - Seed default pipeline stages and tags for the new company in one atomic SQL function `provision_company()`.
  - Invite the company's first `owner` login via Supabase Auth.
- Defer self-serve public signup until pricing and onboarding are proven manually with the first 5–10 customers.

---

## 6e. Per-Company Data Rights
- **Data export:** Admin job producing a zipped JSON/CSV archive of a company's candidates, evaluations, outreach logs, and usage records (scoped strictly by `company_id`).
- **Company deletion / offboarding:** Two-step confirmed purge deleting all `storage.objects` under `<company_id>/*` first (with fail-closed lookup checks), then cascading DB rows.
- **Privacy terms:** Per-company privacy policy URL & retention notice rendered on `/apply`, `/screen/[token]`, and `/opt-out/[token]`.
