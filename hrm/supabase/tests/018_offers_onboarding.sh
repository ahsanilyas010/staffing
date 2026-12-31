#!/usr/bin/env bash
# Tests the functions, locks and access rules of migration 018 with made-up data.
#
# ONLY for a throwaway LOCAL database that has the migrations up to 018 (009,
# 016 and 017 are not needed) and no candidates in it. It writes rows. It
# refuses any other database.
#
#   PGHOST=/tmp/pg PGPORT=5432 PGUSER=postgres PGDATABASE=test bash supabase/tests/018_offers_onboarding.sh
set -u

case "${PGHOST:-}" in /*|localhost|127.0.0.1) ;; *) echo "Refused: PGHOST must be local."; exit 2 ;; esac
unset PGSERVICE PGHOSTADDR DATABASE_URL
q() { psql -X -q -At -v ON_ERROR_STOP=1 -c "$1" 2>&1; }
[ "$(q 'select count(*) from public.candidates')" = 0 ] || { echo "Refused: this database has candidates."; exit 2; }

tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
fails=0; n=0
is() { # name, wanted, got
  n=$((n + 1))
  if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: wanted [$2], got [$3]"; fails=$((fails + 1)); fi
}
has() { case "$3" in *"$2"*) is "$1" yes yes ;; *) is "$1" "$2" "$3" ;; esac; }
u() { printf '00000000-0000-4000-b000-%012d' "$1"; }
as() { # role, user, sql
  q "begin; set local role $1; set local request.jwt.claim.sub = '$2'; $3; rollback"
}
# Two sessions at once: the first holds its transaction open while the second runs.
both() {
  psql -X -q -At -c "begin; $1; select pg_sleep(1); commit;" >"$tmp/first" 2>&1 &
  sleep 0.3; q "$2" >"$tmp/second"; wait
  sort <(grep -v '^$' "$tmp/first") "$tmp/second" | tr '\n' ' ' | sed 's/ $//'
}

for r in "1 admin" "2 recruiter" "3 viewer" "4 hiring_manager"; do set -- $r
  q "insert into auth.users (id, email) values ('$(u "$1")', '$2@example.com') on conflict do nothing;
     insert into hr_users (id, email, role) values ('$(u "$1")', '$2@example.com', '$2') on conflict (id) do update set role = excluded.role" >/dev/null
done
q "insert into auth.users (id, email) values ('$(u 5)', 'client@example.com') on conflict do nothing" >/dev/null

SHA=$(printf 'a%.0s' $(seq 64)); OTHER=$(printf 'b%.0s' $(seq 64))
CAND=00000000-0000-4000-9000-000000000001
OFFER=00000000-0000-4000-c000-000000000001
ITEMS='[{"key":"cnic_copy","label":"CNIC copy","required":true},{"key":"signed_contract","label":"Signed contract","required":true},{"key":"photo","label":"Photo","required":false}]'
app="(select id from applications where candidate_id = '$CAND' order by applied_at limit 1)"
kase="(select id from onboarding_cases where offer_id = '$OFFER')"
item() { echo "(select id from onboarding_items where item_key = '$1' and case_id = $kase)"; }

offer_row() { # id, status, token hash, expiry, probation
  echo "insert into offers (id, candidate_id, application_id, job_title, employer_name, location, salary_pkr,
    start_date, probation_days, pdf_path, pdf_sha256, status, token_hash, sent_at, expires_at)
    values ('$1', '$CAND', $app, 'Agent', 'Test Employer', 'Islamabad', 1000,
    current_date + 10, ${5:-60}, 'x.pdf', '$SHA', '$2', '$3', now(), now() + interval '$4')"
}
reset() { # probation
  q "delete from employees; delete from offers; delete from candidates;
     insert into candidates (id, first_name, last_name, email) values ('$CAND', 'Test', 'Person', 't@example.com');
     $(offer_row "$OFFER" sent h1 '72 hours' "${1:-60}")"
}
answer() { echo "select respond_to_offer('${2:-h1}', '$1', 'c1', '$ITEMS') ->> 'result'"; }
submit() { echo "select submit_onboarding_item('${3:-c1}', '$1', '$2', ${4:-null}) ->> 'result'"; }
review() { echo "select review_onboarding_item(i.id, '$2', i.submitted_at, '$(u 2)', 'Not readable') from onboarding_items i where i.id = $(item "$1")"; }
hire="select confirm_hire($kase, '$(u 2)')"
state() { q "select concat_ws(' ', (select status from offers where id = '$OFFER'), (select status from onboarding_cases where offer_id = '$OFFER'), (select count(*) from employees))"; }

echo "# The answer"
is "made-up data" "" "$(reset)"
is "an unknown link" invalid "$(q "$(answer accepted nope)")"
is "decline is saved" declined "$(q "$(answer declined)")"
is "a decline changes neither candidate nor application" "applied active" "$(q "select concat_ws(' ', s.stage_type, a.status) from applications a join candidates c on c.id = a.candidate_id join pipeline_stages s on s.id = c.stage_id and s.id = a.stage_id")"
is "a decline starts no onboarding" "declined 0" "$(state)"
is "a second answer" invalid "$(q "$(answer accepted)")"
reset
is "accept is saved" accepted "$(q "$(answer accepted)")"
is "with its case and items, all pending" "accepted open 0 3" "$(state) $(q "select count(*) from onboarding_items where status = 'pending'")"
is "the onboarding link lasts 14 days" t "$(q "select expires_at between now() + interval '14 days' - interval '1 minute' and now() + interval '14 days' from onboarding_cases")"
is "a second answer" invalid "$(q "$(answer declined)")"
reset
is "accept and decline at once: only one is saved" "accepted invalid" "$(both "$(answer accepted)" "$(answer declined)")"
reset
is "decline and accept at once: only one is saved" "declined invalid" "$(both "$(answer declined)" "$(answer accepted)")"
is "and no case was created" "declined 0" "$(state)"
reset
is "accept twice at once: one case" "accepted invalid 1" "$(both "$(answer accepted)" "$(answer accepted)") $(q 'select count(*) from onboarding_cases')"
reset; q "update offers set expires_at = now()"
is "an expired link" "invalid expired 0" "$(q "$(answer accepted)") $(state)"
reset
is "withdrawn by HR" withdrawn "$(q "select withdraw_offer('$OFFER')")"
is "a withdrawn link" "invalid withdrawn 0" "$(q "$(answer accepted)") $(state)"
reset
is "withdraw and accept at once" "invalid withdrawn" "$(both "select withdraw_offer('$OFFER')" "$(answer accepted)")"
reset
has "accepting without items is an error" "Acceptance needs" "$(q "select respond_to_offer('h1', 'accepted', 'c1', '[]')")"
is "and saves nothing" "sent 0" "$(state)"
has "one open offer per application" "offers_one_open_per_application" "$(q "$(offer_row 00000000-0000-4000-c000-000000000002 sent h2 '1 day')")"
q "$(answer declined)" >/dev/null
is "a new offer after a decline" "" "$(q "$(offer_row 00000000-0000-4000-c000-000000000002 sent h2 '1 day')")"
for bad in "salary_pkr = 0" "salary_pkr = 5000001" "probation_days = -1" "probation_days = 181" "job_title = ''"; do
  has "the table refuses $bad" "violates check" "$(q "update offers set $bad")"
done

echo "# Documents"
reset; q "$(answer accepted)" >/dev/null
is "an unknown onboarding link" invalid "$(q "$(submit cnic_copy f1 nope)")"
is "an unknown item" invalid "$(q "$(submit passport f1)")"
is "a file is submitted" submitted "$(q "$(submit cnic_copy f1)")"
is "a new file gives back the old one" f1 "$(q "select submit_onboarding_item('c1', 'cnic_copy', 'f2') ->> 'previous_path'")"
is "HR returns it" saved "$(q "$(review cnic_copy returned)")"
is "with the reason" "returned Not readable" "$(q "select concat_ws(' ', status, return_reason) from onboarding_items where id = $(item cnic_copy)")"
is "a returned file can be replaced" submitted "$(q "$(submit cnic_copy f3)")"
is "HR approves it" saved "$(q "$(review cnic_copy approved)")"
is "an approved file cannot be replaced" "approved f3" "$(q "$(submit cnic_copy f4)") $(q "select file_path from onboarding_items where id = $(item cnic_copy)")"
is "a contract needs the exact offer PDF" wrong_pdf "$(q "$(submit signed_contract s1 c1 "'$OTHER'")")"
is "a contract without a PDF" wrong_pdf "$(q "$(submit signed_contract s1)")"
is "nothing sent yet: nothing to approve" not_possible "$(q "$(review signed_contract approved)")"
is "the contract is signed" submitted "$(q "$(submit signed_contract s1 c1 "'$SHA'")")"
is "its time and PDF are kept" t "$(q "select signed_pdf_sha256 = '$SHA' and submitted_at is not null from onboarding_items where id = $(item signed_contract)")"
is "the last upload hires nobody" "accepted open 0 active" "$(state) $(q "select status from applications")"
is "HR looked at an older file" changed "$(q "select review_onboarding_item($(item signed_contract), 'approved', now() - interval '1 hour', '$(u 2)')")"
is "replace and approve at once" "changed submitted" "$(both "$(submit signed_contract s2 c1 "'$SHA'")" "$(review signed_contract approved)")"
q "update onboarding_cases set expires_at = now()"
is "an expired onboarding link" invalid "$(q "$(submit photo p1)")"
q "update onboarding_cases set expires_at = now() + interval '1 day', token_hash = 'c2'"
is "a new link cancels the old one" "invalid submitted" "$(q "$(submit photo p1)") $(q "$(submit photo p1 c2)")"

echo "# Confirm hire"
is "refused while a required item is not approved" not_ready "$(q "$hire")"
is "and nobody is hired" "accepted open 0" "$(state)"
q "$(review signed_contract approved)" >/dev/null
is "pressed twice at once: one employee" "already_hired hired" "$(both "$hire" "$hire")"
is "a third time" already_hired "$(q "$hire")"
is "one employee, although an optional item is not approved" "accepted hired 1" "$(state)"
is "joining date and probation come from the offer" t "$(q "select e.joining_date = o.start_date and e.probation_end = o.start_date + o.probation_days and e.status = 'on_probation' and e.job_title = o.job_title from employees e join offers o on o.id = e.offer_id")"
is "candidate and application are hired" "hired hired t" "$(q "select concat_ws(' ', s.stage_type, a.status, a.stage_id = c.stage_id and a.hired_at is not null) from candidates c join applications a on a.candidate_id = c.id join pipeline_stages s on s.id = c.stage_id")"
is "who confirmed it is kept" "$(u 2)" "$(q 'select confirmed_by from onboarding_cases')"
is "no uploads after the hire" invalid "$(q "$(submit photo p2 c2)")"
is "no review after the hire" not_possible "$(q "$(review cnic_copy returned)")"
is "no withdrawal after the hire" not_possible "$(q "select withdraw_offer('$OFFER')")"
has "an employee cannot be deleted with the candidate" "violates" "$(q "delete from candidates")"

ready() { reset "${1:-60}"; q "$(answer accepted)"; q "$(submit cnic_copy f)"; q "$(submit signed_contract s c1 "'$SHA'")"; q "$(review cnic_copy approved)"; q "$(review signed_contract approved)"; }
ready 0 >/dev/null
is "no probation: active at once" "hired active t" "$(q "$hire") $(q "select status || ' ' || case when probation_end is null then 't' else 'f' end from employees")"
ready >/dev/null
is "an approval can be taken back" "saved not_ready" "$(q "$(review cnic_copy returned)") $(q "$hire")"
ready >/dev/null
is "taking it back and hiring at once" "not_ready saved" "$(both "$(review cnic_copy returned)" "$hire")"
ready >/dev/null
is "withdraw and hire at once" "not_possible withdrawn" "$(both "select withdraw_offer('$OFFER')" "$hire")"
is "a withdrawn acceptance closes the onboarding" "withdrawn cancelled 0 invalid" "$(state) $(q "$(submit photo p1)")"
ready >/dev/null; q "update applications set status = 'withdrawn'"
is "a closed application cannot be hired" "not_possible accepted open 0" "$(q "$hire") $(state)"

echo "# Deleting files"
wipe="select delete_offer_documents('$OFFER', '$(u 1)')"
queue() { q "select coalesce(string_agg(bucket || '/' || path, ' ' order by bucket, path), 'none') from storage_deletions"; }
clear() { q "delete from storage_deletions"; }
ready >/dev/null; clear
is "a replaced file is queued" "submitted onboarding/p1" "$(q "$(submit photo p1)" >/dev/null; q "$(submit photo p2)") $(queue)"
clear
q "delete from candidates"
is "deleting a candidate queues every file" "offers/x.pdf onboarding/f onboarding/p2 onboarding/s" "$(queue)"
ready >/dev/null; clear
q "begin; set local role authenticated; set local request.jwt.claim.sub = '$(u 1)'; delete from candidates where id = '$CAND'; commit"
is "also when an admin deletes with their login" "offers/x.pdf onboarding/f onboarding/s" "$(queue)"
ready >/dev/null; clear
is "not while the onboarding is open" "not_possible none" "$(q "$wipe") $(queue)"
q "$hire" >/dev/null
is "not while the person works here" "not_possible none" "$(q "$wipe") $(queue)"
has "someone who left needs a date" "employees_left" "$(q "update employees set status = 'left'")"
q "update employees set status = 'left', left_at = now()"
is "after they left" "deleted offers/x.pdf onboarding/f onboarding/s" "$(q "$wipe") $(queue)"
is "the record stays, without files" "accepted hired 1 t $(u 1)" "$(state) $(q "select pdf_path is null and not exists (select 1 from onboarding_items where file_path is not null) from offers") $(q "select documents_deleted_by from offers")"
is "a second time" already_deleted "$(q "$wipe")"
reset; clear
is "not while an offer waits for an answer" "not_possible none" "$(q "$wipe") $(queue)"
q "$(answer declined)" >/dev/null
is "after a decline, twice at once" "already_deleted deleted offers/x.pdf" "$(both "$wipe" "$wipe") $(queue)"
ready >/dev/null; clear; q "select withdraw_offer('$OFFER')" >/dev/null
is "after a withdrawal" "deleted offers/x.pdf onboarding/f onboarding/s" "$(q "$wipe") $(queue)"
has "a letter cannot get lost without a date" "offers_letter" "$(q "update offers set documents_deleted_at = null")"
for r in "anon -" "authenticated $(u 1)"; do set -- $r
  has "$1 cannot read the queue" "permission denied" "$(as "$1" "${2#-}" "select count(*) from storage_deletions")"
done
clear

echo "# Access"
ready >/dev/null; q "$hire; insert into hr_file_opens (offer_id, opened_by) values ('$OFFER', '$(u 1)')" >/dev/null
q "insert into storage.objects (bucket_id, name) values ('offers', 'x.pdf'), ('onboarding', 'y.pdf')"
read_all="select (select count(id) from offers) + (select count(id) from onboarding_cases) + (select count(id) from onboarding_items) + (select count(id) from employees) + (select count(id) from hr_file_opens)"
for r in "1 admin 7" "2 recruiter 7" "3 viewer 0" "4 hiring_manager 0" "5 client 0"; do set -- $r
  is "$2 sees $3 rows" "$3" "$(as authenticated "$(u "$1")" "$read_all")"
  is "$2 cannot open a file without the app" 0 "$(as authenticated "$(u "$1")" "select count(*) from storage.objects where bucket_id in ('offers', 'onboarding')")"
done
for t in offers onboarding_cases onboarding_items employees hr_file_opens; do
  has "a visitor cannot read $t" "permission denied" "$(as anon "" "select count(id) from $t")"
  has "an admin cannot change $t" "permission denied" "$(as authenticated "$(u 1)" "update $t set id = id")"
  has "an admin cannot delete from $t" "permission denied" "$(as authenticated "$(u 1)" "delete from $t")"
done
for t in offers onboarding_cases; do
  has "an admin cannot read the link hash of $t" "permission denied" "$(as authenticated "$(u 1)" "select token_hash from $t")"
done
for who in "anon -" "authenticated $(u 5)" "authenticated $(u 1)"; do set -- $who
  for f in "$(answer accepted)" "select withdraw_offer('$OFFER')" "$(submit photo p)" \
           "select review_onboarding_item('$OFFER', 'approved', now(), '$(u 1)')" "select confirm_hire('$OFFER', '$(u 1)')" "$wipe"; do
    name=${f#select }; has "$1 ${2: -1} cannot run ${name%%(*}" "permission denied" "$(as "$1" "${2#-}" "$f")"
  done
done
is "the server can" invalid "$(as service_role "" "$(answer accepted nope)")"

echo; echo "$((n - fails)) of $n passed"; [ $fails = 0 ]
