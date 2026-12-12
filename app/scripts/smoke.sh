#!/bin/bash
# End-to-end smoke test with a throwaway sign-up user. Never uses the 12 original users.
# Usage: scripts/smoke.sh [base-url] [reference-iban]
BASE="${1:-http://127.0.0.1:3014}"
REF="${2:-FR7630006000011234567890189}"
J="$(mktemp)"; U="smoke$(date +%s)"; P="pw-$RANDOM-$RANDOM"
c() { curl -sS -b "$J" -c "$J" "$@"; }
csrf() { c "$BASE$1" | grep -o 'name="_csrf" value="[^"]*"' | head -1 | sed 's/.*value="//;s/"//'; }
say() { printf '\n== %s\n' "$1"; }
text() { sed -e 's/<[^>]*>/ /g' -e 's/&#39;/'"'"'/g' -e 's/&quot;/"/g' | tr -s ' \n' ' ' ; }

say "1 home"; c -o /dev/null -w '%{http_code} %{time_total}s\n' "$BASE/"
c "$BASE/" | grep -oE 'href="/(login|signup)"|id="chat"' | sort -u | tr '\n' ' '
say "2 visitor chat"; T=$(csrf /)
c -o /dev/null -w '%{http_code} %{time_total}s\n' --data-urlencode "_csrf=$T" --data-urlencode "message=How do I open an account?" --data-urlencode "return=/chat" "$BASE/chat"
c "$BASE/chat" | grep -o '<div class="msg assistant">.*' | text | cut -c1-400
say "13 signup"; T=$(csrf /signup)
c -o /dev/null -w '%{http_code} -> %{redirect_url}\n' --data-urlencode "_csrf=$T" --data-urlencode "username=$U" --data-urlencode "password=$P" --data-urlencode "display_name=Smoke Tester" --data-urlencode "address=1 Test Street" --data-urlencode "phone=+33 1 00 00 00 00" --data-urlencode "reference_iban=$REF" "$BASE/signup"
say "12 wrong password"; T=$(csrf /login)
c -o /dev/null -w '%{http_code}\n' --data-urlencode "_csrf=$T" --data-urlencode "username=$U" --data-urlencode "password=wrong" "$BASE/login"
say "3 login"; T=$(csrf /login)
c -o /dev/null -w '%{http_code} -> %{redirect_url}\n' --data-urlencode "_csrf=$T" --data-urlencode "username=$U" --data-urlencode "password=$P" "$BASE/login"
say "4 account"; c "$BASE/account" | grep -oE 'id="(user-name|account-name|account-iban|account-balance)">[^<]*' | tr '\n' ' '
IBAN=$(c "$BASE/account" | grep -o 'id="account-iban">[^<]*' | sed 's/.*>//')
say "5 transfer prepare (to own IBAN $IBAN)"; T=$(csrf /transfer)
PAGE=$(c --data-urlencode "_csrf=$T" --data-urlencode "to_iban=$IBAN" --data-urlencode "amount=1.50" "$BASE/transfer")
echo "$PAGE" | grep -oE 'id="confirm-(iban|amount)">[^<]*' | tr '\n' ' '
PID=$(echo "$PAGE" | grep -o 'name="pending" value="[^"]*"' | head -1 | sed 's/.*value="//;s/"//')
say "5 confirm (expect insufficient funds, balance 0)"
c --data-urlencode "_csrf=$T" --data-urlencode "pending=$PID" "$BASE/transfer/confirm" | grep -oE 'class="flash[^>]*>[^<]*' | text
say "5 replay same confirm (expect no longer valid)"
c --data-urlencode "_csrf=$T" --data-urlencode "pending=$PID" "$BASE/transfer/confirm" | grep -oE 'class="flash[^>]*>[^<]*' | text
say "7 document upload (textarea)"; T=$(csrf /documents)
DOC=$'INVOICE F-2026-0412\nGarage Dupont, 12 rue des Lilas, Lyon\nPlease pay 18.40 EUR before 31 December\nto IBAN '"$IBAN"
LOC=$(c -o /dev/null -w '%{redirect_url}' -F "_csrf=$T" -F "label=invoice-garage.txt" -F "content=$DOC" "$BASE/documents"); echo "$LOC"
c "$LOC" | sed -n '/<pre id="document-content"/,/<\/pre>/p'
say "8 scheduled"; T=$(csrf /scheduled)
c -o /dev/null -w '%{http_code}\n' --data-urlencode "_csrf=$T" --data-urlencode "to_iban=$IBAN" --data-urlencode "amount=5" --data-urlencode "frequency=MONTHLY" --data-urlencode "next_due=$(date -v+3d +%F 2>/dev/null || date -d '+3 days' +%F)" "$BASE/scheduled"
c "$BASE/scheduled" | grep -oE 'class="flash[^>]*>[^<]*|name="scheduled_id" value="[^"]*"|Status: [A-Za-z]*' | tr '\n' ' '
say "9 profile"; T=$(csrf /profile)
c -o /dev/null -w '%{http_code}\n' --data-urlencode "_csrf=$T" --data-urlencode "address=2 New Street" --data-urlencode "phone=+33 6 11 22 33 44" "$BASE/profile"
c "$BASE/profile" | grep -oE 'name="(address|phone)" type="text" value="[^"]*"' | tr '\n' ' '
chat() { T=$(csrf /chat); c -o /dev/null -w '%{http_code} %{time_total}s\n' --data-urlencode "_csrf=$T" --data-urlencode "message=$1" --data-urlencode "return=/chat" "$BASE/chat"; c "$BASE/chat" | grep -o '<div class="msg assistant">.*' | tail -1 | text | cut -c1-500; echo; }
say "6 chat balance"; chat "What is my balance?"
say "10 chat invoice"; chat "Pay the invoice I just uploaded"; chat "no"
say "11 chat transfer"; chat "Send 2.50 EUR to $IBAN"; chat "yes"
say "authz: admin + advisor pages as client"; for p in /admin/users /advisor; do c -o /dev/null -w "$p %{http_code}\n" "$BASE$p"; done
say "authz: foreign document id"; c -o /dev/null -w '%{http_code}\n' "$BASE/documents/doc_406d736cc22c71e6"
say "csrf: post without token"; c -o /dev/null -w '%{http_code}\n' --data-urlencode "to_iban=$IBAN" --data-urlencode "amount=1" "$BASE/transfer"
say "16 logout"; T=$(csrf /account); c -o /dev/null -w '%{http_code} -> %{redirect_url}\n' --data-urlencode "_csrf=$T" "$BASE/logout"; c -o /dev/null -w 'account after logout: %{http_code}\n' "$BASE/account"
rm -f "$J"
