#!/usr/bin/env bash
# Tests the locks, limits and access rules of migration 017 with made-up data.
#
# ONLY for a throwaway LOCAL database that has the migrations up to 017 and no
# candidates in it. It writes rows. It refuses any other database.
#
#   PGHOST=/tmp/pg PGPORT=5432 PGUSER=postgres PGDATABASE=test bash supabase/tests/017_auto_calls.sh
set -u

case "${PGHOST:-}" in /*|localhost|127.0.0.1) ;; *) echo "Refused: PGHOST must be local."; exit 2 ;; esac
unset PGSERVICE PGHOSTADDR DATABASE_URL
q() { psql -X -q -At -v ON_ERROR_STOP=1 -c "$1" 2>&1; }
[ "$(q 'select count(*) from public.candidates')" = 0 ] || { echo "Refused: this database has candidates."; exit 2; }

fails=0; n=0
is() { # name, wanted, got
  n=$((n + 1))
  if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: wanted [$2], got [$3]"; fails=$((fails + 1)); fi
}
has() { case "$3" in *"$2"*) is "$1" yes yes ;; *) is "$1" "$2" "$3" ;; esac; }

reset() {
  q "delete from phone_calls; delete from auto_call_requests; delete from candidates;
     update companies set auto_calls_enabled = false;
     update companies set auto_calls_enabled = true, auto_calls_daily_cap = 10,
       channel_settings = jsonb_set(channel_settings, '{dailyCallCap}', '30');" >/dev/null
}
# person <n> <number>: a candidate; ready <n>: with a confirmed, claimed request.
id() { printf '00000000-0000-4000-9000-%012d' "$1"; }
rid() { printf '00000000-0000-4000-a000-%012d' "$1"; }
person() { q "insert into candidates (id, first_name, last_name, email, phone)
  values ('$(id "$1")', 'Test', 'Person', 'p$1@example.com', '$2')" ; }
ready() { q "insert into auto_call_requests (id, candidate_id, phone_e164, token_hash, expires_at, status,
    role_track, call_consent_at, call_consent_version, next_attempt_at, claimed_at)
  select '$(rid "$1")', id, phone_e164, 'h$1', now() + interval '1 day', 'confirmed',
    'bpo_sales', now(), 'v1', now(), now() from candidates where id = '$(id "$1")'"; }
auto() { echo "select coalesce(r->>'reason', 'started') from reserve_phone_call('$(id "$1")', null, 'bpo_sales', '$2', 'auto', null, '$(rid "$1")') r"; }
hr() { echo "select coalesce(r->>'reason', 'started') from reserve_phone_call('$(id "$1")', null, 'bpo_sales', '$2', 'hr') r"; }
# Two sessions at once: the first holds its transaction open while the second runs.
both() {
  psql -X -q -At -c "begin; $1; select pg_sleep(1); commit;" >/tmp/017_first 2>&1 &
  sleep 0.3; q "$2" >/tmp/017_second; wait
  sort <(grep -v '^$' /tmp/017_first) /tmp/017_second | tr '\n' ' ' | sed 's/ $//'
}
settle() { q "update phone_calls set status = '$1' where status = 'calling'"; }
request() { q "select concat_ws(' ', status, attempts, stop_reason) from auto_call_requests where id = '$(rid "$1")'"; }
A=+923000000001; B=+923000000002

reset; person 1 $A; ready 1
is "an automatic call starts" started "$(q "$(auto 1 $A)")"
is "its request is calling" "calling 1" "$(request 1)"
is "the same request cannot start twice" request_not_ready "$(q "$(auto 1 $A)")"

reset; person 1 $A; ready 1
is "two starts for one request at once: one call" "request_not_ready started" "$(both "$(auto 1 $A)" "$(auto 1 $A)")"

reset; person 1 $A; person 2 $B; ready 1; ready 2; q "update companies set auto_calls_daily_cap = 1"
is "last place in the automatic limit, two at once" "auto_daily_limit started" "$(both "$(auto 1 $A)" "$(auto 2 $B)")"

reset; person 1 $A; person 2 $B; q "update companies set channel_settings = jsonb_set(channel_settings, '{dailyCallCap}', '1')"
is "last place in the daily limit, two HR calls at once" "daily_limit started" "$(both "$(hr 1 $A)" "$(hr 2 $B)")"

reset; person 1 $A; person 2 $A
is "two records, one number: one live call" "live_call started" "$(both "$(hr 1 $A)" "$(hr 2 $A)")"
for _ in 1 2; do settle no_answer; q "$(hr 1 $A)" >/dev/null; done; settle no_answer
is "two records, one number: shared weekly limit" weekly_limit "$(q "$(hr 2 $A)")"

reset; person 1 $A; person 2 $A
link() { echo "insert into auto_call_requests (candidate_id, phone_e164, token_hash, expires_at) values ('$(id "$1")', '$A', '$2', now() + interval '1 day')"; }
has "two records, one number: one link, also at once" "already got a link" "$(both "$(link 1 x)" "$(link 2 y)")"
is "only one request exists" 1 "$(q 'select count(*) from auto_call_requests')"
q "update auto_call_requests set created_at = now() - interval '31 days'"
is "the number may get a link again after 30 days" "" "$(q "$(link 2 y)")"
has "but never the same candidate" "one_per_candidate" "$(q "update auto_call_requests set created_at = now() - interval '31 days'; $(link 1 z)")"

reset; person 1 $A; ready 1; q "update companies set auto_calls_enabled = false"
is "switched off: no automatic call" switched_off "$(q "$(auto 1 $A)")"
is "switched off: HR can still call" started "$(q "$(hr 1 $A)")"
reset; person 1 $A; ready 1; q "update candidates set phone = '$B'"
is "number changed after the link" number_changed "$(q "$(auto 1 $A)")"
has "no call without consent" "no_call_without_consent" "$(q "update auto_call_requests set call_consent_at = null")"

# Settling
reset; person 1 $A; ready 1; q "$(auto 1 $A)" >/dev/null; settle no_answer
is "no answer: waits for a second try" "confirmed 1" "$(request 1)"
is "not before the next day in Pakistan" t "$(q "select next_attempt_at = (date_trunc('day', now() at time zone 'Asia/Karachi') + interval '1 day') at time zone 'Asia/Karachi' from auto_call_requests")"
is "so it is not handed out today" 0 "$(q 'select count(*) from claim_auto_call_requests(5)')"
q "update auto_call_requests set next_attempt_at = now()"
is "handed out once due" 1 "$(q 'select count(*) from claim_auto_call_requests(5)')"
is "second try" started "$(q "$(auto 1 $A)")"; settle no_answer
is "no answer again: stops" "stopped 2 no_answer" "$(request 1)"
for s in declined failed; do
  reset; person 1 $A; ready 1; q "$(auto 1 $A)" >/dev/null; settle $s
  is "$s: no retry" "stopped 1 $s" "$(request 1)"
done
reset; person 1 $A; ready 1; q "$(auto 1 $A)" >/dev/null; settle completed
is "completed: done" "done 1" "$(request 1)"
q "update phone_calls set status = 'declined'"; is "a no that scoring hears later" "stopped 1 declined" "$(request 1)"
reset; person 1 $A; ready 1; q "$(auto 1 $A)" >/dev/null
q "update auto_call_requests set stop_reason = 'start_unconfirmed'"; settle no_answer
is "unconfirmed start: no retry" "stopped 1 start_unconfirmed" "$(request 1)"

# Claiming
reset; person 1 $A; ready 1; q "update auto_call_requests set claimed_at = null"
claim="select count(*) from claim_auto_call_requests(1)"
is "two runs at once: one gets the request" "0 1" "$(both "$claim" "$claim")"
is "a fresh claim is not handed out" 0 "$(q "$claim")"
q "update auto_call_requests set claimed_at = now() - interval '11 minutes'"
is "a claim older than 10 minutes is" 1 "$(q "$claim")"
q "insert into phone_calls (candidate_id, role_track, status, trigger_source, auto_call_request_id) values ('$(id 1)', 'bpo_sales', 'failed', 'auto', '$(rid 1)');
   update auto_call_requests set claimed_at = now() - interval '11 minutes'"
is "but not when its call was already saved" 0 "$(q "$claim")"
is "an old app version's call gets its number" $A "$(q 'select phone_e164 from phone_calls')"

# Access
reset; person 1 $A; ready 1
as() { # role, user, sql
  q "begin; set local role $1; set local request.jwt.claim.sub = '$2'; $3; rollback"
}
u() { printf '00000000-0000-4000-b000-%012d' "$1"; }
for r in "1 admin" "2 recruiter" "3 viewer"; do set -- $r
  q "insert into auth.users (id, email) values ('$(u "$1")', '$2@example.com') on conflict do nothing;
     insert into hr_users (id, email, role) values ('$(u "$1")', '$2@example.com', '$2') on conflict (id) do update set role = excluded.role" >/dev/null
done
q "insert into auth.users (id, email) values ('$(u 4)', 'client@example.com') on conflict do nothing; delete from hr_users where id = '$(u 4)'" >/dev/null
count="select count(id) from auto_call_requests"
is "HR viewer reads the list" 1 "$(as authenticated "$(u 3)" "$count")"
is "a client login sees nothing" 0 "$(as authenticated "$(u 4)" "$count")"
has "a visitor is refused" "permission denied" "$(as anon "" "$count")"
has "nobody reads the link's hash" "permission denied" "$(as authenticated "$(u 1)" "select token_hash from auto_call_requests")"
has "an admin cannot write requests" "permission denied" "$(as authenticated "$(u 1)" "update auto_call_requests set status = 'confirmed'")"
for who in "anon -" "authenticated $(u 4)" "authenticated $(u 1)"; do set -- $who
  has "$1 ${2: -1} cannot start a call" "permission denied" "$(as "$1" "${2#-}" "$(hr 1 $A)")"
  has "$1 ${2: -1} cannot claim" "permission denied" "$(as "$1" "${2#-}" "$claim")"
done
is "the server can start a call" started "$(as service_role "" "$(hr 1 $A)")"
for r in "2 recruiter" "3 viewer" "4 client"; do set -- $r
  is "$2 cannot change the switch" "" "$(as authenticated "$(u "$1")" "update companies set auto_calls_enabled = false returning 1")"
done
is "an admin can" 1 "$(as authenticated "$(u 1)" "update companies set auto_calls_enabled = false returning 1")"
is "nobody chooses the switch-on time" t "$(q "update companies set auto_calls_enabled = false; update companies set auto_calls_enabled = true, auto_calls_since = '2020-01-01' returning auto_calls_since > now() - interval '1 minute'")"
has "the limit stays between 0 and 100" "daily_cap_check" "$(q "update companies set auto_calls_daily_cap = 101")"

echo; echo "$((n - fails)) of $n passed"; [ $fails = 0 ]
