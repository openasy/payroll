// HR, Time and Expenses for the end-to-end test, with node's own modules only, so it runs in a plain node image next to
// Payroll's. Answers in the shapes hr/openapi.json and expenses/openapi.json give, and server/time.ts describes for
// Time. GET /state says what Payroll asked and marked.
import { createServer } from "node:http";

const month = new Date().toISOString().slice(0, 7);
const state = { hits: [] as string[], paid: [] as Array<{ id: string; paidOn: string }> };
const pay = (amount: number) => ({
  id: `pay-${amount}`,
  from: "2024-01-01",
  amount,
  currency: "TRY",
  period: "month",
  createdAt: "2024-01-01T09:00:00.000Z",
  createdBy: "HR",
});
const employee = (o: Record<string, unknown>) => ({
  number: null,
  workEmail: null,
  endDate: null,
  employmentType: "full_time",
  departmentId: "d-sales",
  nationalId: null,
  iban: null,
  leave: [],
  annualBalance: null,
  ...o,
});
const employees = [
  employee({
    id: "e-ali",
    number: "1042",
    name: "Ali Demir",
    workEmail: "ali@example.com",
    startDate: "2021-02-01",
    nationalId: "12345678950",
    pay: pay(85000),
    iban: "TR060006100519786457841327",
  }),
  employee({
    id: "e-emily",
    number: "1007",
    name: "Emily Clark",
    workEmail: "emily@example.com",
    startDate: "2019-05-01",
    nationalId: "23456789138",
    pay: pay(120000),
    iban: "TR420001000000000000000001",
  }),
];
const batch = {
  id: "batch-e2e",
  number: "PAY-E2E-001",
  state: "sent",
  payDate: `${month}-25`,
  total: 64000,
  people: [
    {
      email: "ali@example.com",
      name: "Ali Demir",
      employeeId: "1042",
      amount: 64000,
      claims: [{ id: "c1", number: "EXP-E2E-0001", title: "Customer visit", amount: 64000 }],
      lines: [{ category: "travel", name: "Travel", account: "770.01", project: null, amount: 64000 }],
    },
  ],
};

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://fakes");
  const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  let text = "";
  req.on("data", (c: Buffer) => (text += c.toString("utf8")));
  req.on("end", () => {
    state.hits.push(`${req.method} ${url.pathname}`);
    const token = req.headers.authorization;
    if (url.pathname === "/state") return send(200, state);
    if (url.pathname === "/hr/api/v1/payroll" && token === "Bearer hr-e2e") {
      const m = url.searchParams.get("month")!;
      return send(200, { month: m, from: `${m}-01`, to: `${m}-28`, employees });
    }
    if (url.pathname === "/hr/api/v1/departments" && token === "Bearer hr-e2e") {
      const at = "2024-01-01T09:00:00.000Z";
      return send(200, {
        departments: [{ id: "d-sales", name: "Sales", parentId: null, head: null, identityGroup: "Sales", people: 2, createdAt: at, updatedAt: at }],
      });
    }
    if (url.pathname === "/time/api/v1/payroll" && token === "Bearer time-e2e")
      return send(200, {
        month: url.searchParams.get("month"),
        from: `${url.searchParams.get("month")}-01`,
        to: `${url.searchParams.get("month")}-28`,
        locked: null,
        rates: { overtime: 50, holiday: 100 },
        people: [
          {
            email: "ali@example.com",
            name: "Ali Yılmaz",
            employeeId: "1042",
            department: null,
            minutes: 180 * 60,
            overtime: 240,
            holiday: 0,
            pending: 0,
            pendingOvertime: 0,
            approved: true,
            leave: [],
            weeks: [],
          },
        ],
      });
    if (url.pathname === "/expenses/api/v1/payroll" && token === "Bearer expenses-e2e")
      return send(200, { month: url.searchParams.get("month"), currency: "TRY", batches: url.searchParams.get("month") === month ? [batch] : [] });
    const paid = /^\/expenses\/api\/v1\/batches\/([^/]+)\/paid$/.exec(url.pathname);
    if (paid && req.method === "POST" && token === "Bearer expenses-e2e") {
      batch.state = "paid";
      state.paid.push({ id: paid[1]!, paidOn: (JSON.parse(text || "{}") as { paidOn: string }).paidOn });
      return send(200, {
        ...batch,
        method: "payroll",
        currency: "TRY",
        people: 1,
        claims: 1,
        missingIban: [],
        createdBy: "x",
        createdAt: new Date().toISOString(),
        sentAt: null,
        paidAt: null,
        paidBy: null,
        lines: [],
      });
    }
    send(token ? 404 : 401, { detail: "no such fake" });
  });
}).listen(Number(process.env.PORT ?? 8080));
