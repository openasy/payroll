# payroll

[![CI](https://github.com/openasy/payroll/actions/workflows/ci.yml/badge.svg)](https://github.com/openasy/payroll/actions/workflows/ci.yml)
[![Node.js 26 LTS](https://img.shields.io/badge/node-26%20LTS-339933?logo=nodedotjs&logoColor=white)](./.nvmrc)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](./LICENSE)

The [OpenAsy](https://github.com/openasy) Payroll product: each month's pay from HR (people, salaries, joiners and
leavers, leave), Time (approved hours and overtime) and Expenses (approved claims paid back with pay), calculated by
the rules and rates of the year set in a file, gross to net with every line shown, compared with last month, approved
by someone other than who prepared it and locked, corrected in a later run, with payslips each person reads for
themselves, the bank's payment file and files for your accountant or payroll provider. It does not file with SGK or the
tax office itself.

```
payroll.yaml ──▶ payroll
                   ├──▶ HR: GET /api/v1/payroll?month= (people, pay, leave, IBAN, T.C. kimlik no), GET /api/v1/departments
                   ├──▶ Time: GET /api/v1/payroll?month= (approved hours and overtime), POST /api/v1/payroll/{month}/lock
                   └──▶ Expenses: GET /api/v1/payroll?month=, POST /api/v1/batches/{id}/paid
```

Its pages follow the Payroll screens in the [ui](https://github.com/openasy/ui) Storybook: pay runs, a month's run with
its checks, each person's pay, what changed, the totals against last month, the files and the history; a payslip line by
line; my payslips; one-off lines and corrections; the year's reports; integrations and the settings file. The image
also serves the API and its reference at `/api/docs/`.

## A month's run

1. **Start.** An editor starts a month (`POST /api/v1/runs { month }`). Payroll reads the month from HR (or the file's
   `people`), Time's approved hours and Expenses' payroll batches, and calculates every payslip. A month before a locked
   one cannot be started: it is corrected in the next run.
2. **Check.** Each payslip carries its checks: joined, left, unpaid leave, overtime, expenses, a one-off line, no IBAN,
   a new bank account since last month, no T.C. kimlik number, below the minimum wage, net changed more than
   `compare.threshold` from last month, hours still waiting in Time, an overtime kind the file does not name. Some stop
   the run: no pay in HR, someone paid by the hour with no hours from Time, a net below zero, HR, Time or Expenses not
   answering. A draft is calculated again as often as needed (`POST /runs/{month}/calculate`).
3. **Submit and approve.** A draft with nothing that stops it is submitted, and is frozen. With `approval.four_eyes`
   (the default), someone other than who submitted it approves it; the year's rules must be `checked: true` in the file
   and the run calculated with them. Approving locks the run. A submitted run can be sent back to draft with a reason.
4. **Pay.** The bank file is made from an approved run. Marking it paid tells Expenses each batch paid back with it is
   paid, and asks again every minute until Expenses answers.

**Corrections.** A locked month is never changed. A correction (`item: correction`, `corrects: 2026-11`, a gross amount,
negative to pay less) goes into the next run that is not locked, taxed as pay, and is named on that payslip.

**One-off lines.** A bonus, commission, notice pay, severance, an advance taken back or a garnishment, for a person and
a month (`POST /api/v1/adjustments`). The file's `items` say what each counts toward; deductions are taken after tax.

## Gross to net

Money is whole numbers of kuruş; a rate is kept in ten-thousandths of a percent (14% is 140000, 0.759% is 7590). Each
line is rounded once, half away from zero, and every line is on the payslip with its base and rate.

1. **Earnings.** The month's pay for the days paid: 30 for the whole month, as SGK counts it; a joiner or leaver counts
   calendar days; unpaid leave from HR is taken off. People paid by the hour: Time's hours at the hourly rate. Overtime
   by kind at its rate on the hourly rate (the month's pay over `hours_per_month`, 225): `overtime` 150%, `extra` 125%,
   `holiday` 100% on top of the month's pay. On leaving, HR's annual leave balance is paid by the day (İş Kanunu md. 59).
   Then one-off lines and corrections.
2. **SGK.** The base is the earnings that count toward it, no less than the minimum wage and no more than the ceiling
   (7.5 times the minimum wage by default), both for the days paid. The employee's 14% and unemployment 1% come off.
3. **Income tax.** On the taxable earnings less those shares, by the brackets on the year's cumulative base: the tax on
   the base after this month less the tax on the base before it. The base before is this year's approved and paid runs,
   plus `opening` for someone who joined from another payroll in the year.
4. **Minimum wage exemption.** The income tax the minimum wage for the days would pay at the cumulative minimum wage base
   of the year's months, and the stamp tax on it, are not paid (GVK md. 23/18, DVK).
5. **Stamp tax** on the stamped earnings, 0.759%.
6. **Net,** less deductions after tax, plus expenses paid back, which are not pay: what the bank file pays.
7. **The employer's cost:** earnings plus the employer's SGK share less the Treasury discount, and unemployment 2%.

**Agreed net.** With `pay.basis: net`, or for the people under `pay.net`, HR's salary is the agreed net: the base pay is
grossed up to the smallest gross whose net, without the month's one-off lines, reaches it for the days paid. As the
cumulative base rises through the year, so does the gross.

## The rules are yours

Payroll does not guess rates. `rules` in the file has a section per year: the minimum wage (one amount, or by the month
it changes), SGK shares, the discount and the ceiling, income tax brackets and the minimum wage exemption, stamp tax.
The defaults and `config/payroll.yaml` carry a **sample** of Türkiye's 2025 and 2026 rules marked `checked: false`.
Check every rate against the Resmî Gazete, GİB and SGK announcements of the year, then set `checked: true`. Until then a
run of that year is calculated and shown, and cannot be approved. A run records whether its year was checked when it was
calculated; after checking, calculate it again.

## Payslips and who sees what

Roles are the members' roles under Members (ADR 0003). Everyone who is paid is a member with the **user** role and reads
their own payslips once their run is approved: the signed-in email matches the work email HR gives. **Viewers** are
finance who check: every run and payslip, the one-off lines, reports and the accountant's files. **Editors** run pay:
they start, calculate and submit runs, approve (not their own), add one-off lines and corrections, take the bank file and
mark runs paid. **Admins** also manage members and tokens and read the access log.

A payslip is shown in the reader's language (`?lang=en|tr|de`, the language picked in the top bar) or the file's
`language`, and downloaded as a PDF (`/api/v1/me/payslips/{month}/pdf`): one A4 page with every line, the bases, the
cumulative base and the employer's cost, written by hand with Helvetica and the Turkish letters added to its encoding.

**Every look is logged.** Reading a run or someone else's payslip, a report, the bank file and every export writes who,
when, as which role and what to the access log (`GET /api/v1/access-log`, admins) and to the JSON log.

**Encrypted at rest.** Each payslip, with the inputs it was calculated from (pay, IBAN, T.C. kimlik number, leave, hours,
expenses), and each one-off line's amount and note are encrypted with AES-256-GCM, each with its own data key wrapped by
the install's key, `openasy-kek` (ADR 0021), and bound to its run and person. A backup of `/data` holds only ciphertext.
The IBAN a person was paid to is also kept as a keyed hash, so a new bank account is noticed without decrypting last
month. In clear are names, work emails, departments, the codes of the checks, and the run's totals, which are sums over
everyone. Payroll does not start without the key.

## Files

| | | |
| --- | --- | --- |
| Bank | `GET /api/v1/runs/{month}/bank?format=csv` | Name, IBAN, amount, currency, description, employee number; people with no IBAN are left out and named in `x-payroll-missing-iban` |
| | `?format=pain.001` | ISO 20022 credit transfers (pain.001.001.03, category purpose SALA) from `company.iban` |
| Summary | `GET /api/v1/runs/{month}/exports/summary` | Every line of every payslip (bordro icmali); for a draft too |
| MUHSGK | `.../exports/muhsgk` | What the Muhtasar ve Prim Hizmet Beyannamesi asks of each person: T.C. kimlik no, names, days, missing days and their code (`leave.missing_day_codes`), start and end in the month, SGK base, income tax base, tax, exemption, stamp tax |
| Journal | `.../exports/journal` | Wages and the employer's share on each department's expense account (`accounts`) against 335, 360 and 361 |

All but the summary are made once the run is approved. CSVs are separated by `;` with a decimal comma by default
(`exports`), with a byte order mark so Excel reads them as UTF-8; cells a spreadsheet would run as a formula start with
`'`. Payroll files nothing: your accountant or payroll provider takes these files and files with SGK and GİB.

## What Payroll calls

**HR.** `GET /api/v1/payroll?month=YYYY-MM` with an HR token of the viewer role (and the personal part, for T.C. kimlik
numbers): everyone who worked a day of the month with their number, dates, department, pay, IBAN, leave by type and
whether it is paid, and the annual balance, as `hr/openapi.json` (`PayrollEmployee`) gives them; and `GET /api/v1/departments` for the
names of their departments, matched to the file's `departments` by id or name, so `accounts` applies. HR logs each person's
look. When HR does not answer, a run keeps the payslips it had and shows why.

**Expenses.** `GET /api/v1/payroll?month=YYYY-MM` with an Expenses token: the month's payroll batches. A sent batch whose
every person is paid this month is paid back with the run, each person's amount added to what they are paid; a batch
with someone who is not is left out and shown, to pay by transfer. Once the run is paid, `POST /api/v1/batches/{id}/paid
{ paidOn }`, which needs the editor role.

**What Payroll calls in Time.** As in `time/openapi.json`, in `server/time.ts`:

- `GET /api/v1/payroll?month=2026-11` with a Time token: each person's approved time in whole minutes. `minutes` is
  paid as the hours worked, `overtime` under the kind `overtime` and `holiday` (public-holiday work, also in
  `minutes`) under the kind `holiday`, at the rates of those kinds under `pay.overtime` in Payroll's file. `pending`
  is time in weeks not approved yet: it is not paid, and the payslip shows it to check. Payroll matches people to HR by
  `employeeId` first, then by `email`. When Time does not answer, the run shows it and cannot be submitted.
- `POST /api/v1/payroll/{month}/lock` once a run is approved, so the month's hours no longer change in Time. This needs
  the token to have Time's editor role; with a viewer token the run is still approved, and the integrations page shows
  that Time did not lock it (Time also locks a month by itself after the days its file sets).

The contracts of HR, Time and Expenses are copied from their `openapi.json` into `server/siblings.json`
(`npm run siblings`); the fakes the tests run against check Payroll's calls and their answers with it, and a test
compares the copy with the products' files when they are checked out next to this one.

## The settings file

Everything but the runs is in [config/payroll.yaml](./config/payroll.yaml), read at start and again within a minute of a
change, applied whole or not at all; a file with a mistake leaves the last good version in place.
`GET /api/v1/settings` shows it as applied.

| Key | Default | |
| --- | --- | --- |
| `time_zone` | `Europe/Istanbul` | What today is |
| `language` | `tr` | The payslips' language when the reader's is not known |
| `company` | | `{ name, tax_number, sgk_number, iban, bic }`; on payslips and in the bank file |
| `pay` | 25, gross, 225 hours | `{ day, basis, net, hours_per_month, overtime: { <kind>: <rate> }, leave_payout }` |
| `leave.missing_day_codes` | sick 01, unpaid 05, default 13 | SGK's code for missing days, by HR's leave type |
| `items.<id>` | bonus, commission, notice, severance, advance, garnishment | `{ name, kind: earning \| deduction, sgk, income_tax, stamp, account }` |
| `rules.<year>` | 2025 and 2026, not checked | `{ checked, minimum_wage, sgk, income_tax: { brackets, minimum_wage_exemption }, stamp_tax }` |
| `approval.four_eyes` | `true` | Someone other than who submitted a run approves it |
| `compare.threshold` | `10%` | A change in net from last month over this is shown to check |
| `bank` | `csv`, `Maaş {month}` | `{ format: csv \| pain.001, description }` |
| `accounts` | 770, 335, 360, 361 | `{ expense, departments: { <id>: <account> }, net, tax, sgk }` for the journal |
| `exports` | `;` and `,` | `{ separator, decimal }` for the CSVs |
| `departments` | | `<id>: <name>`; HR's department is matched to one by its id or name, so `accounts.departments` applies to it |
| `people` | | Used until HR is linked: `<email>: { name, employee_id, national_id, department, start, end, salary, period, iban }` |
| `opening` | | `<email or number>: { year, tax_base }`: income tax base used this year before Payroll |
| `hr`, `time`, `expenses` | | `{ url, token }`; `token` names a variable |

## Run

```bash
openssl rand -hex 32 > openasy-kek
$EDITOR config/payroll.yaml
docker compose up -d
docker compose logs payroll | grep 'no owner yet'
```

Open the link from the log once to create the owner account; there is no default password (ADR 0013). Owners and
admins who sign in with a password then add an authenticator app before anything else (ADR 0002). With
`OPENASY_ACCESS`, roles come from the install's access file (ADR 0074).

| Variable | Default | |
| --- | --- | --- |
| `PORT` | `8080` | HTTP port |
| `PAYROLL_PUBLIC_URL` | `http://localhost:8080` | The address people open, with `https://` behind your TLS proxy |
| `PAYROLL_CONFIG` | `/config/payroll.yaml` | The settings file |
| the variables the file names | | HR's, Time's and Expenses' tokens |
| `OPENASY_PRODUCTS` | | The install's other OpenAsy products, for the product switcher |
| `OPENASY_BACKUP_DIR` | `backups/` next to the database | Where the encrypted copies of the database go, one a day and one before each upgrade. Better on another disk; [how to restore one](https://github.com/openasy/auth#backups) |
| `OPENASY_BACKUP_KEEP` | `7,4,12` | How many daily, weekly and monthly copies to keep, or `off` |
| `PAYROLL_SECRETS_KEY_FILE` | `/run/secrets/openasy-kek` | 32-byte key-encryption key: pay and sign-in secrets; required |
| `PAYROLL_DB` | `/data/payroll.db` | SQLite file (WAL) on the `/data` volume |
| `PAYROLL_METRICS_PORT` | | Serve `/metrics` on this port only (ADR 0026) |
| `PAYROLL_HEADLESS` | `false` | `true` serves no pages; the API stays |
| `PAYROLL_PASSWORD_SIGN_IN`, `OPENASY_OIDC_*`, `OPENASY_ACCESS` | | Sign-in, as in every OpenAsy product ([@openasy/auth](https://github.com/openasy/auth)); `OPENASY_OIDC_DEFAULT_ROLE=user` lets everyone in your provider read their own payslips |

The container runs as non-root with a read-only root filesystem, no capabilities and `no-new-privileges`. Metrics
include runs by state, people on the latest run, each link's last result, Expenses batches waiting to be marked paid,
whether this year's rules are checked, and counters of calculations, decisions, exports and payslips read; none carries
pay. The request log has the route, never the path or the query, which can carry a person.

## Limits

- One run a month; there are no off-cycle runs yet. A bonus paid on its own goes into the month's run.
- Türkiye's rules only: SGK, income tax, stamp tax and the minimum wage exemption. Disability and other personal
  deductions, BES, part-time work (kısmi süreli), support schemes and incentives other than the Treasury's 5 points, and
  the severance ceiling are not worked out: add them as one-off lines with the right `items` flags.
- Payroll does not file with SGK or the tax office, and does not make e-Bildirge or e-Beyanname XML.

## Develop

```bash
npm install
npm test           # gross to net (the tariff, SGK base and ceiling, exemptions, overtime, agreed net), the file, a
                   # month's run with HR, Time and Expenses against fakes, checks, four eyes, corrections and the year's
                   # base carried on, payslips and their PDF, encryption at rest, the access log, the bank file and the
                   # accountant's files, and every API response against openapi.json
npm run openapi    # writes openapi.json after an API change; a test fails while it is out of date
npm run siblings   # copies HR's and Expenses' contracts into server/siblings.json
npm run dev        # the pages, with the API on :8080
npm start          # the API on :8080, with PAYROLL_CONFIG=config/payroll.yaml PAYROLL_DB=./data/payroll.db
                   # PAYROLL_SECRETS_KEY_FILE=./data/kek
e2e/run.sh payroll:dev   # the image, a month from fakes of HR, Time and Expenses, signed in as four people (Docker)
```

The tests run against fakes: HR's month, Time's month and Expenses' batches follow `hr/openapi.json`,
`time/openapi.json` and `expenses/openapi.json` as copied in `server/siblings.json`. The rules in the tests are the 2026 sample marked checked; they are not a statement of the law.

## Licence

AGPL-3.0 (ADR 0008).
