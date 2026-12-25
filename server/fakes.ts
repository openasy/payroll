// Fakes of what Payroll talks to, on one local HTTP server, for the tests: HR, Time and Expenses. Each checks the
// request against the product's own openapi.json (the copy in siblings.json) and its bearer token, and answers in the
// shapes that file gives, checked the same way. They are not the real products: what passes here is tested against
// these fakes and those files only.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";

type Doc = {
  version: string;
  operations: Record<string, { requestBody?: any; responses: Record<string, any> }>;
  components: { schemas: object; responses: Record<string, any> };
};
const siblings = JSON.parse(readFileSync(new URL("./siblings.json", import.meta.url), "utf8")) as Record<"hr" | "time" | "expenses", Doc>;

export const HR_TOKEN = "hr-token-for-payroll";
export const TIME_TOKEN = "time-token-for-payroll";
export const EXPENSES_TOKEN = "expenses-token-for-payroll";

type Product = keyof typeof siblings;
const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: true });
for (const [p, doc] of Object.entries(siblings)) ajv.addSchema({ $id: `sibling:${p}`, components: doc.components, operations: doc.operations });

/** The schema of an operation's request body, or of one of its answers, as the product's openapi.json gives it. */
export function schemaOf(product: Product, operation: string, part: "request" | number): ValidateFunction {
  const op = siblings[product].operations[operation];
  if (!op) throw new Error(`${operation} is not in siblings.json for ${product}`);
  let schema: unknown;
  if (part === "request") schema = op.requestBody.content["application/json"].schema;
  else {
    let r = op.responses[String(part)];
    if (!r) throw new Error(`${product} ${operation} lists no ${part} answer`);
    if (r.$ref) r = siblings[product].components.responses[r.$ref.split("/").pop()];
    schema = (r.content["application/json"] ?? r.content["application/problem+json"]).schema;
  }
  const prefixed = JSON.parse(JSON.stringify(schema).replaceAll('"#/components/', `"sibling:${product}#/components/`));
  return ajv.compile(prefixed);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

/** HR's PayrollEmployee, with what a test leaves out filled in. */
export function hrEmployee(e: Record<string, unknown> & { id: string; name: string }) {
  return {
    number: null,
    workEmail: null,
    startDate: "2024-01-01",
    endDate: null,
    employmentType: "full_time",
    departmentId: null,
    nationalId: null,
    pay: null,
    iban: null,
    leave: [],
    annualBalance: null,
    ...e,
  };
}

/** A department as HR answers it: an id of HR's own, d-sales for Sales. */
const hrDepartment = (name: string) => ({
  id: `d-${name.toLowerCase()}`,
  name,
  parentId: null,
  head: null,
  identityGroup: name,
  people: 1,
  createdAt: "2026-01-01T09:00:00.000Z",
  updatedAt: "2026-01-01T09:00:00.000Z",
});

/** HR's pay record for an amount in TRY a month. */
export const hrPay = (amount: number, period: "month" | "hour" | "year" = "month") => ({
  id: `pay-${amount}`,
  from: "2026-01-01",
  amount,
  currency: "TRY",
  period,
  createdAt: "2026-01-01T09:00:00.000Z",
  createdBy: "HR",
});

export async function startFakes() {
  const state = {
    hr: { employees: [] as unknown[], status: 200, hits: [] as string[] },
    time: { people: [] as unknown[], status: 200, hits: [] as string[], locked: [] as string[], lockStatus: 200 },
    expenses: {
      batches: [] as Array<Record<string, any>>,
      status: 200,
      paidStatus: 200,
      hits: [] as string[],
      paid: [] as Array<{ id: string; paidOn: string }>,
    },
    problems: [] as string[],
  };
  const reply = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": status >= 400 ? "application/problem+json" : "application/json" });
    res.end(JSON.stringify(body));
  };
  const problem = (status: number, detail: string) => ({
    type: "https://openasy.github.io/problems/x",
    title: "x",
    status,
    code: status === 401 ? "invalid-token" : "internal-error",
    detail,
  });
  /** Answers after checking the answer against the product's file, so a fake never drifts from it. */
  const answer = (res: ServerResponse, product: Product, operation: string, status: number, body: unknown) => {
    const v = schemaOf(product, operation, status);
    if (!v(body)) state.problems.push(`${product} ${operation} ${status}: ${JSON.stringify(v.errors)}`);
    reply(res, status, body);
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const auth = req.headers.authorization;
    const text = await readBody(req);
    if (url.pathname === "/hr/api/v1/payroll" && req.method === "GET") {
      state.hr.hits.push(url.search);
      if (auth !== `Bearer ${HR_TOKEN}`) return answer(res, "hr", "GET /api/v1/payroll", 401, problem(401, "bad token"));
      if (state.hr.status !== 200) return reply(res, state.hr.status, problem(state.hr.status, "down"));
      const month = url.searchParams.get("month") ?? "";
      const [y, m] = month.split("-").map(Number) as [number, number];
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return answer(res, "hr", "GET /api/v1/payroll", 200, { month, from: `${month}-01`, to: `${month}-${last}`, employees: state.hr.employees });
    }
    if (url.pathname === "/hr/api/v1/departments" && req.method === "GET") {
      if (auth !== `Bearer ${HR_TOKEN}`) return answer(res, "hr", "GET /api/v1/departments", 401, problem(401, "bad token"));
      if (state.hr.status !== 200) return reply(res, state.hr.status, problem(state.hr.status, "down"));
      return answer(res, "hr", "GET /api/v1/departments", 200, { departments: ["Sales", "Engineering", "Finance"].map(hrDepartment) });
    }
    if (url.pathname === "/time/api/v1/payroll" && req.method === "GET") {
      state.time.hits.push(url.search);
      if (auth !== `Bearer ${TIME_TOKEN}`) return answer(res, "time", "GET /api/v1/payroll", 401, problem(401, "bad token"));
      if (state.time.status !== 200) return reply(res, state.time.status, problem(state.time.status, "down"));
      const month = url.searchParams.get("month") ?? "";
      const [y, m] = month.split("-").map(Number) as [number, number];
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return answer(res, "time", "GET /api/v1/payroll", 200, {
        month,
        from: `${month}-01`,
        to: `${month}-${last}`,
        locked: null,
        rates: { overtime: 50, holiday: 100 },
        people: state.time.people,
      });
    }
    const lock = /^\/time\/api\/v1\/payroll\/([^/]+)\/lock$/.exec(url.pathname);
    if (lock && req.method === "POST") {
      const op = "POST /api/v1/payroll/{month}/lock";
      if (auth !== `Bearer ${TIME_TOKEN}`) return answer(res, "time", op, 401, problem(401, "bad token"));
      if (state.time.lockStatus !== 200) return answer(res, "time", op, 403, { ...problem(403, "the token is a viewer"), code: "forbidden" });
      state.time.locked.push(lock[1]!);
      return answer(res, "time", op, 200, {
        month: lock[1],
        locked: { at: "2026-12-01T09:00:00Z", by: "Payroll", reason: "payroll" },
        minutes: 0,
        weeks: { approved: 0, submitted: 0, open: 0 },
      });
    }
    if (url.pathname === "/expenses/api/v1/payroll" && req.method === "GET") {
      state.expenses.hits.push(url.search);
      if (auth !== `Bearer ${EXPENSES_TOKEN}`) return answer(res, "expenses", "GET /api/v1/payroll", 401, problem(401, "bad token"));
      if (state.expenses.status !== 200) return reply(res, state.expenses.status, problem(state.expenses.status, "down"));
      const month = url.searchParams.get("month") ?? "";
      const batches = state.expenses.batches.filter((b) => String(b.payDate).startsWith(month));
      return answer(res, "expenses", "GET /api/v1/payroll", 200, { month, currency: "TRY", batches });
    }
    const paid = /^\/expenses\/api\/v1\/batches\/([^/]+)\/paid$/.exec(url.pathname);
    if (paid && req.method === "POST") {
      const op = "POST /api/v1/batches/{id}/paid";
      if (auth !== `Bearer ${EXPENSES_TOKEN}`) return answer(res, "expenses", op, 401, problem(401, "bad token"));
      const json: any = text ? JSON.parse(text) : {};
      const paidOn = (json as { paidOn?: string }).paidOn;
      const v = schemaOf("expenses", op, "request");
      if (!v(json)) return answer(res, "expenses", op, 422, problem(422, JSON.stringify(v.errors)));
      if (state.expenses.paidStatus !== 200) return reply(res, state.expenses.paidStatus, problem(state.expenses.paidStatus, "down"));
      const b = state.expenses.batches.find((x) => x.id === decodeURIComponent(paid[1]!));
      if (!b) return answer(res, "expenses", op, 404, problem(404, "no such batch"));
      b.state = "paid";
      state.expenses.paid.push({ id: b.id, paidOn: paidOn ?? "" });
      const total = b.people.reduce((n: number, p: { amount: number }) => n + p.amount, 0);
      return answer(res, "expenses", op, 200, {
        id: b.id,
        number: b.number,
        method: "payroll",
        state: "paid",
        payDate: b.payDate,
        currency: "TRY",
        total,
        people: b.people.length,
        claims: b.people.reduce((n: number, p: { claims: unknown[] }) => n + p.claims.length, 0),
        missingIban: [],
        createdBy: "Finance",
        createdAt: "2026-11-01T09:00:00.000Z",
        sentAt: "2026-11-02T09:00:00.000Z",
        paidAt: `${paidOn ?? "2026-11-25"}T12:00:00.000Z`,
        paidBy: "Payroll",
        lines: b.people.map((p: Record<string, any>) => ({
          person: { email: p.email, name: p.name, employeeId: p.employeeId },
          iban: null,
          amount: p.amount,
          claims: p.claims,
          lines: p.lines,
        })),
      });
    }
    reply(res, 404, problem(404, "no such fake"));
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  return { base, state, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}
export type Fakes = Awaited<ReturnType<typeof startFakes>>;
