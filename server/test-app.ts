// Starts the app on a random port for tests, with fakes of HR, Time and Expenses, and a token for each member so a test
// calls the API as that person.
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createAuth } from "@openasy/auth";
import { createApp, type AppOptions } from "./app.ts";
import { parseConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { createExports } from "./exports.ts";
import { EXPENSES_TOKEN, HR_TOKEN, hrEmployee, hrPay, startFakes, TIME_TOKEN } from "./fakes.ts";
import { createPayroll } from "./payroll.ts";
import { createKeyring } from "./seal.ts";
import type { Actor } from "./store.ts";

export const ADMIN_TOKEN = "test-admin-token";
export const KEK = Buffer.alloc(32, 7);

/**
 * Members of the test install. Fatma runs pay (editor); Selin approves it (admin); Hakan reads it (viewer); Ali, Emily
 * and Deniz are paid and read their own payslips (user).
 */
export const ALI: Actor = { id: "user-ali", name: "Ali Demir", role: "user", email: "ali@example.com" };
export const EMILY: Actor = { id: "user-emily", name: "Emily Clark", role: "user", email: "emily@example.com" };
export const DENIZ: Actor = { id: "user-deniz", name: "Deniz Kaya", role: "user", email: "deniz@example.com" };
export const HAKAN: Actor = { id: "user-hakan", name: "Hakan Yıldız", role: "viewer", email: "hakan@example.com" };
export const FATMA: Actor = { id: "user-fatma", name: "Fatma Şen", role: "editor", email: "fatma@example.com" };
export const SELIN: Actor = { id: "user-selin", name: "Selin Aydın", role: "admin", email: "selin@example.com" };
export const MEMBERS = [ALI, EMILY, DENIZ, HAKAN, FATMA, SELIN];
export const tokenOf = (a: Actor) => `test-token-${a.id}`;

export const IBANS = [
  "TR060006100519786457841327",
  "TR420001000000000000000001",
  "TR130006200000000000000002",
  "TR700001200000000000000003",
  "TR790004600000000000000004",
] as const;
export const TCKNS = ["12345678950", "23456789138", "34567891238", "45678912316", "56789123416"] as const;

/** The rules the tests use: 2026's sample, checked. */
export const RULES_2026 = `
  2026:
    checked: true
    minimum_wage: 33030.00
    sgk: { employee: 14%, unemployment_employee: 1%, employer: 21.75%, unemployment_employer: 2%, employer_discount: 5%, ceiling: 7.5x }
    income_tax:
      brackets: [{ upto: 190000, rate: 15% }, { upto: 400000, rate: 20% }, { upto: 1500000, rate: 27% }, { upto: 5300000, rate: 35% }, { rate: 40% }]
    stamp_tax: { rate: 0.759% }`;

/** The settings file the tests start with: HR, Time and Expenses linked. FAKES is replaced with the fakes' address. */
export const SETTINGS = `
time_zone: Europe/Istanbul
language: en
company: { name: Example Teknoloji A.Ş., tax_number: "1234567890", sgk_number: "4 6201 01 01 1234567 034 12 34 000", iban: ${IBANS[4]} }
pay:
  day: 25
  net: [deniz@example.com]
items:
  bonus: { name: Bonus }
  severance: { name: Severance pay, sgk: false, income_tax: false }
  advance: { name: Advance, kind: deduction, account: "196" }
departments:
  sales: Sales
  engineering: Engineering
accounts: { expense: "770.01", departments: { engineering: "760.01" } }
rules:${RULES_2026}
hr: { url: FAKES/hr, token: HR_TOKEN }
time: { url: FAKES/time, token: TIME_TOKEN }
expenses: { url: FAKES/expenses, token: EXPENSES_TOKEN }
`;

/** The settings without HR, Time or Expenses: people from the file. */
export const FILE_ONLY = `
language: tr
company: { name: Example A.Ş. }
departments: { sales: Sales }
people:
  ali@example.com: { name: Ali Demir, employee_id: "1042", national_id: "${TCKNS[0]}", department: sales, start: 2021-02-01, salary: 85000, iban: ${IBANS[0]} }
  emily@example.com: { name: Emily Clark, employee_id: "1007", start: 2019-05-01, salary: 120000 }
rules:${RULES_2026}
`;

/** HR's month: Ali and Emily all month, Deniz joins on the 10th, Can leaves on the 20th, Merve is paid by the hour. */
export function hrMonth() {
  return [
    hrEmployee({
      id: "e-ali",
      number: "1042",
      name: "Ali Demir",
      workEmail: "ali@example.com",
      startDate: "2021-02-01",
      departmentId: "d-sales",
      nationalId: TCKNS[0],
      pay: hrPay(85000),
      iban: IBANS[0],
      annualBalance: 12,
    }),
    hrEmployee({
      id: "e-emily",
      number: "1007",
      name: "Emily Clark",
      workEmail: "emily@example.com",
      startDate: "2019-05-01",
      departmentId: "d-sales",
      nationalId: TCKNS[1],
      pay: hrPay(120000),
      iban: IBANS[1],
      leave: [
        { type: "annual", paid: true, days: 2 },
        { type: "unpaid", paid: false, days: 3 },
      ],
    }),
    hrEmployee({
      id: "e-deniz",
      number: "1100",
      name: "Deniz Kaya",
      workEmail: "deniz@example.com",
      startDate: "2026-11-10",
      departmentId: "d-engineering",
      nationalId: TCKNS[2],
      pay: hrPay(50000),
    }),
    hrEmployee({
      id: "e-can",
      number: "0950",
      name: "Can Öz",
      workEmail: "can@example.com",
      startDate: "2022-03-01",
      endDate: "2026-11-20",
      departmentId: "d-engineering",
      nationalId: TCKNS[3],
      pay: hrPay(60000),
      iban: IBANS[2],
      annualBalance: 5,
    }),
    hrEmployee({
      id: "e-merve",
      number: "1201",
      name: "Merve Çelik",
      workEmail: "merve@example.com",
      startDate: "2025-06-01",
      departmentId: "d-engineering",
      nationalId: TCKNS[4],
      pay: hrPay(400, "hour"),
      iban: IBANS[3],
    }),
  ];
}

/** One person's month as Time answers it, in minutes. */
export const timePerson = (email: string, employeeId: string, m: { minutes: number; overtime?: number; holiday?: number; pending?: number }) => ({
  email,
  name: email.split("@")[0]!,
  employeeId,
  department: null,
  minutes: m.minutes,
  overtime: m.overtime ?? 0,
  holiday: m.holiday ?? 0,
  pending: m.pending ?? 0,
  pendingOvertime: 0,
  approved: !m.pending,
  leave: [],
  weeks: [],
});

/** Time's month: Ali's overtime, Merve's hours and holiday work. */
export const timeMonth = () => [
  timePerson("ali@example.com", "1042", { minutes: 180 * 60, overtime: 390 }),
  timePerson("merve@example.com", "1201", { minutes: 7215, holiday: 480, pending: 240 }),
];

/** Expenses' payroll batch of the month: what Ali and Emily are paid back. */
export const expensesBatch = () => ({
  id: "batch-1",
  number: "PAY-2026-003",
  state: "sent",
  payDate: "2026-11-25",
  total: 215000,
  people: [
    {
      email: "ali@example.com",
      name: "Ali Demir",
      employeeId: "1042",
      amount: 64000,
      claims: [{ id: "c1", number: "EXP-2026-0142", title: "Customer visit", amount: 64000 }],
      lines: [{ category: "travel", name: "Travel", account: "770.01", project: null, amount: 64000 }],
    },
    {
      email: "emily@example.com",
      name: "Emily Clark",
      employeeId: "1007",
      amount: 151000,
      claims: [{ id: "c2", number: "EXP-2026-0135", title: "Client dinners", amount: 151000 }],
      lines: [{ category: "meals", name: "Meals", account: "770.02", project: "acme", amount: 151000 }],
    },
  ],
});

/** A clock the test moves by hand: Monday 16 November 2026, 09:00 in Istanbul. */
export function fakeClock(start = Date.parse("2026-11-16T06:00:00Z")) {
  let t = start;
  return Object.assign(() => t, { advance: (ms: number) => void (t += ms), set: (ms: number) => void (t = ms) });
}

export async function startApp(opts: Partial<AppOptions> & { version?: string; settings?: string } = {}) {
  const fakes = await startFakes();
  fakes.state.hr.employees = hrMonth();
  fakes.state.time.people = timeMonth();
  fakes.state.expenses.batches = [expensesBatch()];
  const db = openDb(":memory:");
  const { settings = SETTINGS, version = "0.1.0", ...rest } = opts;
  const clock = fakeClock();
  let handler: RequestListener = (_req, res) => res.writeHead(503).end();
  const server: Server = createServer((req, res) => handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const auth = createAuth({ db, product: "payroll", productName: "OpenAsy Payroll", origin: base, users: true, access: false });
  for (const m of MEMBERS)
    db.prepare("INSERT INTO auth_users (id, email, name, role, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)").run(
      m.id,
      m.email,
      m.name,
      m.role,
      new Date().toISOString(),
    );
  const env = { HR_TOKEN, TIME_TOKEN, EXPENSES_TOKEN };
  const keyring = createKeyring(KEK);
  const x = createPayroll(db, { publicUrl: base, env, clock, keyring });
  const text = settings.replaceAll("FAKES", fakes.base);
  x.setConfig(parseConfig(text), text);
  const exports = createExports(x);
  const testTokens = Object.fromEntries(MEMBERS.map((m) => [tokenOf(m), m]));
  handler = createApp({ db, payroll: x, exports, auth, adminToken: ADMIN_TOKEN, testTokens, version, ...rest });

  /** Calls the API as a member (or the admin token), with a JSON body. */
  const as = (who: Actor | "admin" | null) => async (method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (who) headers.authorization = `Bearer ${who === "admin" ? ADMIN_TOKEN : tokenOf(who)}`;
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const type = res.headers.get("content-type") ?? "";
    const data = type.includes("json")
      ? await res.json()
      : type.startsWith("text/") || type.includes("xml")
        ? await res.text()
        : Buffer.from(await res.arrayBuffer());
    return { status: res.status, body: data as any, headers: res.headers };
  };
  const close = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fakes.close();
  };
  return { db, x, exports, auth, base, as, clock, fakes, keyring, close };
}

export type TestApp = Awaited<ReturnType<typeof startApp>>;
