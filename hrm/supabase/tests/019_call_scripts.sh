#!/usr/bin/env bash
# Tests the versions, locks and access rules of migration 019 with made-up data.
#
# ONLY for a throwaway LOCAL database that has the migrations up to 017 and 019
# (009 and 018 are not needed) and no candidates in it. It writes rows. It
# refuses any other database.
#
#   PGHOST=/tmp/pg PGPORT=5432 PGUSER=postgres PGDATABASE=test bash supabase/tests/019_call_scripts.sh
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
id() { printf '00000000-0000-4000-9000-%012d' "$1"; }
rid() { printf '00000000-0000-4000-a000-%012d' "$1"; }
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

Q='[{"key":"q1","question":"Do you have a bike?","good_answer":"Yes, their own","follow_up":true},{"key":"q2","question":"Do you know the city?","good_answer":"Names areas","follow_up":false}]'
Q2=${Q/their own/a newer one}
A=+923000000001; B=+923000000002
ANY="(select id from call_scripts limit 1)"
DRAFT="(select id from call_script_versions where status = 'draft')"
LIVE="(select id from call_script_versions where status = 'approved')"
seen="(select updated_at from call_script_versions where status = 'draft')"

reset() {
  q "delete from phone_calls; delete from screening_sessions; delete from auto_call_requests; delete from candidates;
     delete from call_script_versions; delete from call_scripts;
     update companies set auto_calls_enabled = false;
     update companies set auto_calls_enabled = true, auto_calls_daily_cap = 10,
       channel_settings = jsonb_set(channel_settings, '{dailyCallCap}', '30');" >/dev/null
}
save() { # user, script id or null, seen, name, questions
  echo "select coalesce(r ->> 'reason', 'saved') from save_call_script_draft('$(u "$1")', $2, $3, '$4', 'ur $4', null, 'Delivers parcels', '${5:-$Q}', true, false) r"
}
approve() { echo "select approve_call_script_version($DRAFT, '$(u "$1")', ${2:-$seen})"; }
versions() { q "select string_agg(version_number || ' ' || status, ', ' order by version_number) from call_script_versions"; }
live() { reset; q "$(save 2 null null Rider)" >/dev/null; q "$(approve 1)" >/dev/null; }
person() { q "insert into candidates (id, first_name, last_name, email, phone) values ('$(id "$1")', 'Test', 'Person', 'p$1@example.com', '$2')"; }
ready() { # n, version
  q "insert into auto_call_requests (id, candidate_id, phone_e164, token_hash, expires_at, status, role_track,
       script_version_id, call_consent_at, call_consent_version, next_attempt_at, claimed_at)
     select '$(rid "$1")', id, phone_e164, 'h$1', now() + interval '1 day', 'confirmed', 'general', $2, now(), 'v1', now(), now()
       from candidates where id = '$(id "$1")'"; }
hr() { echo "select coalesce(r ->> 'reason', 'started') from reserve_phone_call('$(id "$1")', null, '${4:-general}', '$2', 'hr', p_script_version_id => $3) r"; }
auto() { echo "select coalesce(r ->> 'reason', 'started') from reserve_phone_call('$(id "$1")', null, 'general', '$2', 'auto', null, '$(rid "$1")', p_script_version_id => $3) r"; }

echo "# Drafts and versions"
reset
is "a recruiter makes a script" "saved 1 draft" "$(q "$(save 2 null null Rider)") $(versions)"
is "a hiring manager cannot" not_allowed "$(q "$(save 4 null null Other)")"
is "a viewer cannot" not_allowed "$(q "$(save 3 null null Other)")"
is "a client login cannot" not_allowed "$(q "$(save 5 null null Other)")"
is "a second script with the same name" name_taken "$(q "$(save 2 null null ' rIDER ')")"
is "and nothing is left of it" 1 "$(q 'select count(*) from call_scripts')"
is "the draft is edited in place" "saved 1 draft" "$(q "$(save 2 "$ANY" "$seen" Rider "$Q2")") $(versions)"
is "not over a change that the editor has not seen" changed "$(q "$(save 2 "$ANY" "$seen - interval '1 second'" Rider)")"
is "nor when a draft appeared meanwhile" changed "$(q "$(save 2 "$ANY" null Rider)")"
for bad in '[]' '{}' "${Q/\"q2\"/\"q1\"}" "${Q/true/\"yes\"}" "${Q/Do you have a bike?/}" "${Q/Do you have a bike?/$(printf 'x%.0s' $(seq 201))}"; do
  has "bad questions are refused: ${bad:0:22}" "versions_questions" "$(q "$(save 2 "$ANY" "$seen" Rider "$bad")")"
done

echo "# Approval"
is "a recruiter cannot approve" not_allowed "$(q "$(approve 2)")"
is "not a text that changed after the preview" changed "$(q "$(approve 1 "$seen - interval '1 second'")")"
is "an admin approves" "approved 1 approved" "$(q "$(approve 1)") $(versions)"
is "with name and time" t "$(q "select approved_by = '$(u 1)' and approved_at is not null from call_script_versions")"
is "an edit makes version 2, version 1 stays live" "saved 1 approved, 2 draft" "$(q "$(save 2 "$ANY" null Rider "$Q2")") $(versions)"
is "a recruiter cannot rename an approved script" name_locked "$(q "$(save 2 "$ANY" "$seen" Racer)")"
is "an admin can" saved "$(q "$(save 1 "$ANY" "$seen" Racer)")"
is "approving version 2 twice at once" "approved not_draft" "$(both "$(approve 1 | sed "s/$DRAFT/(select id from call_script_versions where version_number = 2)/")" "$(approve 1 | sed "s/$DRAFT/(select id from call_script_versions where version_number = 2)/")")"
is "leaves one approved version" "1 retired, 2 approved" "$(versions)"
for change in "questions = '${Q/their own/something else}'" "job_description = 'Other text'" "english_matters = false" "ask_night_shift = true" "status = 'draft', approved_at = null" "version_number = 9" "approved_by = '$(u 2)'"; do
  has "an approved version refuses: ${change%% =*}" "never changes" "$(q "update call_script_versions set $change where status = 'approved'")"
  has "a retired version refuses: ${change%% =*}" "never changes" "$(q "update call_script_versions set $change where status = 'retired'")"
done
has "a retired version cannot come back" "never changes" "$(q "update call_script_versions set status = 'approved' where status = 'retired'")"
has "nobody inserts an approved version" "starts as a draft" "$(q "insert into call_script_versions (script_id, version_number, job_description, questions, status, approved_at) values ($ANY, 9, 'Some job', '$Q', 'approved', now())")"
has "a second approved version is impossible" "one_approved" "$(q "alter table call_script_versions disable trigger trg_call_script_versions_guard; update call_script_versions set status = 'approved'")"
q "alter table call_script_versions enable trigger trg_call_script_versions_guard"
is "the approver's login can still be deleted" "" "$(q "begin; delete from auth.users where id = '$(u 1)'; rollback")"

echo "# Calls by HR"
live; person 1 $A
is "an approved script" started "$(q "$(hr 1 $A "$LIVE")")"
is "is saved with the call" t "$(q "select script_version_id = $LIVE and role_track = 'general' from phone_calls")"
has "a used version cannot be deleted" "violates" "$(q "delete from call_script_versions")"
q "delete from candidates" >/dev/null
live; person 1 $A; q "$(save 2 "$ANY" null Rider)" >/dev/null
is "a draft" script_unavailable "$(q "$(hr 1 $A "$DRAFT")")"
q "$(approve 1)" >/dev/null
is "a retired version" script_unavailable "$(q "$(hr 1 $A "(select id from call_script_versions where status = 'retired')")")"
q "update call_scripts set is_active = false"
is "a script that is switched off" script_unavailable "$(q "$(hr 1 $A "$LIVE")")"
is "an unknown version" script_unavailable "$(q "$(hr 1 $A "'$(id 77)'")")"
is "none of these saved a call" 0 "$(q 'select count(*) from phone_calls')"
has "a job call without a script" "Invalid call request" "$(q "$(hr 1 $A null)")"
has "a sales call with a script" "Invalid call request" "$(q "$(hr 1 $A "$LIVE" bpo_sales)")"
is "sales without a script, as before" started "$(q "$(hr 1 $A null bpo_sales)")"
has "a job call row needs a script" "script_when_general" "$(q "update phone_calls set role_track = 'general'")"
live; person 1 $A; q "$(save 2 "$ANY" null Rider)" >/dev/null
old=$(q "select $LIVE")
is "a call while a new version is being approved" "approved script_unavailable" "$(both "$(approve 1)" "$(hr 1 $A "'$old'")")"
live; person 1 $A; person 2 $B; q "update companies set channel_settings = jsonb_set(channel_settings, '{dailyCallCap}', '1')"
is "the daily limit counts job calls, two at once" "daily_limit started" "$(both "$(hr 1 $A "$LIVE")" "$(hr 2 $B "$LIVE")")"

echo "# Automatic calls"
live; person 1 $A; ready 1 "$LIVE"
is "the script that the applicant chose" started "$(q "$(auto 1 $A "$LIVE")")"
live; person 1 $A; ready 1 "$LIVE"; q "$(save 2 "$ANY" null Rider)" >/dev/null; q "$(approve 1)" >/dev/null
is "another version than they chose" request_not_ready "$(q "$(auto 1 $A "$LIVE")")"
is "retired after they agreed: no call" "script_unavailable 0" "$(q "$(auto 1 $A "(select script_version_id from auto_call_requests)")") $(q 'select count(*) from phone_calls')"
live; person 1 $A; ready 1 "$LIVE"; q "update call_scripts set is_active = false"
is "switched off after they agreed: no call" script_unavailable "$(q "$(auto 1 $A "$LIVE")")"
q "update auto_call_requests set claimed_at = null"
is "a handed-out request carries its version" t "$(q "select script_version_id = $LIVE from claim_auto_call_requests(1)")"
has "a request for a job needs a script" "script_when_general" "$(q "update auto_call_requests set script_version_id = null")"

echo "# Screenings and scores"
live; person 1 $A
session() { q "insert into screening_sessions (id, candidate_id, role_track, question_set_version, token_hash, expires_at, script_version_id) values ('$(id 50)', '$(id 1)', '$1', '$2', 't', now(), $3)"; }
has "a browser screening cannot use a script" "script_when_general" "$(session general v1-set-a "$LIVE")"
has "a job screening needs its script" "script_when_general" "$(session general phone-v1 null)"
is "a phone screening with its script" "" "$(session general phone-v1 "$LIVE")"
score() { q "insert into call_evaluations (session_id, candidate_id, criteria_version, prompt_version, model_id, outcome, question_results) values ('$(id 50)', '$(id 1)', 'c', 'p', 'm', 'scored', $1)"; }
is "question results are enough for a score" "" "$(score "'[]'")"
has "a score with nothing in it is refused" "scored_has_scores" "$(score null)"

echo "# Access"
live
for t in call_scripts call_script_versions; do
  for r in "1 admin" "2 recruiter" "3 viewer" "4 hiring_manager"; do set -- $r
    is "$2 reads $t" 1 "$(as authenticated "$(u "$1")" "select count(*) from $t")"
  done
  is "a client login sees nothing in $t" 0 "$(as authenticated "$(u 5)" "select count(*) from $t")"
  has "a visitor is refused $t" "permission denied" "$(as anon "" "select count(*) from $t")"
  has "an admin's login cannot write $t" "permission denied" "$(as authenticated "$(u 1)" "update $t set created_by = null")"
  has "an admin's login cannot delete from $t" "permission denied" "$(as authenticated "$(u 1)" "delete from $t")"
done
for who in "anon -" "authenticated $(u 5)" "authenticated $(u 1)"; do set -- $who
  has "$1 ${2: -1} cannot approve" "permission denied" "$(as "$1" "${2#-}" "select approve_call_script_version('$(id 1)', '$(u 1)', now())")"
  has "$1 ${2: -1} cannot save" "permission denied" "$(as "$1" "${2#-}" "$(save 1 null null Other)")"
  has "$1 ${2: -1} cannot start a call" "permission denied" "$(as "$1" "${2#-}" "$(hr 1 $A null bpo_sales)")"
done
is "the server can save" saved "$(as service_role "" "$(save 2 null null Other)")"
is "one way to start a call" 1 "$(q "select count(*) from pg_proc where proname = 'reserve_phone_call'")"

reset
echo; echo "$((n - fails)) of $n passed"; [ $fails = 0 ]
