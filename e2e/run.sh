#!/bin/bash
# End-to-end: Payroll's image runs a month from fakes of HR, Time and Expenses on the same network: calculated,
# submitted by one person and approved by another, paid, the bank file and the accountant's data taken, Expenses told
# its batch is paid, and the employee reads their own payslip as a PDF. Needs Docker and node, and the image to test
# (default payroll:dev). Exits non-zero on failure.
set -eu
IMAGE=${1:-payroll:dev}
HERE=$(cd "$(dirname "$0")" && pwd)
D=$(mktemp -d)
cleanup() { docker rm -f e2e-payroll fakes >/dev/null 2>&1 || true; docker network rm e2e-payroll >/dev/null 2>&1 || true; }
cleanup
trap cleanup EXIT
docker network create e2e-payroll >/dev/null
openssl rand -hex 32 > "$D/kek"
chmod 644 "$D/kek"
YEAR=$(date -u +%Y)
mkdir -p "$D/config"
cat > "$D/config/payroll.yaml" <<YAML
language: tr
company: { name: Example Teknoloji A.Ş., iban: TR790004600000000000000004 }
departments: { sales: Sales }
rules:
  $YEAR:
    checked: true
    minimum_wage: 33030.00
    sgk: { employee: 14%, unemployment_employee: 1%, employer: 21.75%, unemployment_employer: 2%, employer_discount: 5%, ceiling: 7.5x }
    income_tax:
      brackets: [{ upto: 190000, rate: 15% }, { upto: 400000, rate: 20% }, { upto: 1500000, rate: 27% }, { upto: 5300000, rate: 35% }, { rate: 40% }]
    stamp_tax: { rate: 0.759% }
hr: { url: http://fakes:8080/hr, token: PAYROLL_HR_TOKEN }
time: { url: http://fakes:8080/time, token: PAYROLL_TIME_TOKEN }
expenses: { url: http://fakes:8080/expenses, token: PAYROLL_EXPENSES_TOKEN }
YAML
chmod -R a+rX "$D/config"
# HR, Time and Expenses, in a plain node image.
docker run -d --name fakes --network e2e-payroll -p 127.0.0.1:18089:8080 -v "$HERE:/e2e:ro" node:26.12.0-trixie-slim node /e2e/fakes.ts >/dev/null
docker run -d --name e2e-payroll --network e2e-payroll -p 18088:8080 -e PAYROLL_PUBLIC_URL=http://localhost:18088 \
  -e PAYROLL_HR_TOKEN=hr-e2e -e PAYROLL_TIME_TOKEN=time-e2e -e PAYROLL_EXPENSES_TOKEN=expenses-e2e \
  -v "$D/kek:/run/secrets/openasy-kek:ro" -v "$D/config:/config:ro" "$IMAGE" >/dev/null
for _ in $(seq 1 30); do curl -sf localhost:18088/readyz >/dev/null && curl -sf localhost:18089/state >/dev/null && break; sleep 1; done
SETUP=$(docker logs e2e-payroll 2>&1 | grep -o 'http://localhost:18088/?setup=[A-Za-z0-9_-]*' | tail -1)
node "$HERE/flow.ts" "$SETUP" http://localhost:18089 || { docker logs e2e-payroll | tail -40; exit 1; }
