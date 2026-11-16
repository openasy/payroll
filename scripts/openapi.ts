// Writes openapi.json (ADR 0014, 0024). Run `npm run openapi` after changing the API; a test fails when the file is out
// of date. Sign-in routes come from @openasy/auth and are merged in when the description is served.
import { readFileSync, writeFileSync } from "node:fs";

type S = Record<string, unknown>;
const ref = (n: string) => ({ $ref: `#/components/schemas/${n}` });
const str = { type: "string" };
const int = { type: "integer" };
const num = { type: "number" };
const bool = { type: "boolean" };
const dt = { type: "string", format: "date-time" };
const day = { type: "string", format: "date", examples: ["2026-11-25"] };
const kurus = (description = "In kuruş.") => ({ type: "integer", description });
const nul = (s: S) => ({ anyOf: [s, { type: "null" }] });
const arr = (s: S) => ({ type: "array", items: s });
const en = (...values: string[]) => ({ type: "string", enum: values });
const obj = (properties: Record<string, S>, required = Object.keys(properties)) => ({ type: "object", required, properties });
const map = { type: "object" };

const problem = { $ref: "#/components/responses/Problem" };
const ok = (schema: S, description = "OK") => ({ description, content: { "application/json": { schema } } });
const noContent = (description: string) => ({ description });
const file = (types: string[], description: string) => ({
  description,
  content: Object.fromEntries(types.map((t) => [t, { schema: { type: "string", format: "binary" } }])),
});
const SECURE = [{ session: [] }, { apiToken: [] }, { adminToken: [] }];
const id = (what: string) => [
  {
    name: "id",
    in: "path",
    required: true,
    description: what === "run" ? "The run's id or its month (2026-11)." : `The ${what}'s id.`,
    schema: str,
  },
];
const query = (name: string, description: string, schema: S = str) => ({ name, in: "query", required: false, description, schema });
const json = (schema: S) => ({ required: true, content: { "application/json": { schema } } });
const optJson = (schema: S) => ({ required: false, content: { "application/json": { schema } } });
const monthStr = { type: "string", examples: ["2026-11"] };
const LANG = query("lang", "The language of the lines' names: en, tr or de; the file's language when left out.", en("en", "tr", "de"));

/** An operation that needs a role (ADR 0003), with the refusals every such operation can answer. */
function op(role: "user" | "viewer" | "editor" | "admin", o: S & { responses: Record<string, unknown> }) {
  return {
    ...o,
    security: SECURE,
    "x-openasy-role": role,
    description: [o.description, role === "user" ? "Any member (the user role is enough)." : `Needs the ${role} role.`].filter(Boolean).join("\n\n"),
    responses: { ...o.responses, "401": problem, "403": problem },
  };
}
const pub = (o: S & { responses: Record<string, unknown> }) => ({ ...o, security: [] });

const RUN_STATE = en("draft", "submitted", "approved", "paid");
const LEVEL = en("error", "warning", "info");
const Flag = obj(
  {
    code: en(
      "joiner",
      "leaver",
      "no-pay",
      "no-iban",
      "iban-changed",
      "no-national-id",
      "hours-missing",
      "hours-pending",
      "unknown-overtime",
      "net-changed",
      "below-minimum",
      "unpaid-leave",
      "overtime",
      "expenses",
      "adjustment",
      "negative-net",
    ),
    level: LEVEL,
    detail: { type: "string", description: "Words to show with it, such as +12% or the overtime kind; never an amount." },
  },
  ["code", "level"],
);
const Problem = obj({
  code: en("rules-unchecked", "hr-failed", "time-failed", "expenses-failed", "expenses-unmatched", "nobody", "not-calculated"),
  level: LEVEL,
  text: str,
});
const Totals = obj({
  gross: kurus(),
  deductions: kurus("One-off deductions after tax, such as advances."),
  sgkEmployee: kurus(),
  unemploymentEmployee: kurus(),
  incomeTax: kurus("After the minimum wage exemption."),
  stampTax: kurus("After the minimum wage exemption."),
  taxExemptions: kurus("Income and stamp tax not paid under the minimum wage exemption."),
  net: kurus(),
  expenses: kurus("Approved expenses paid back with pay."),
  paid: kurus("Net pay and expenses: what the bank file pays."),
  employerSgk: kurus(),
  employerDiscount: kurus(),
  employerUnemployment: kurus(),
  employerCost: kurus(),
  sgkDue: kurus("Both shares and unemployment insurance, less the discount: what goes to SGK."),
  taxDue: kurus("Income and stamp tax: what goes to the tax office."),
});
const Source = obj({ state: en("linked", "file", "off", "failed"), people: int, error: nul(str) });
const Named = obj({ id: str, name: str });
const runProps = {
  id: str,
  month: monthStr,
  state: RUN_STATE,
  payDate: day,
  people: int,
  rules: obj({ year: int, checked: { type: "boolean", description: "The year's rules were checked when the run was calculated." } }),
  currency: { const: "TRY" },
  totals: nul(ref("Totals")),
  previous: nul(obj({ month: monthStr, state: RUN_STATE, people: int, totals: nul(ref("Totals")) })),
  problems: arr(ref("RunProblem")),
  checks: obj({ errors: int, warnings: int, joiners: int, leavers: int }),
  createdBy: str,
  createdAt: dt,
  calculatedAt: nul(dt),
  calculatedBy: nul(str),
  submittedBy: nul(str),
  submittedAt: nul(dt),
  approvedBy: nul(str),
  approvedAt: nul(dt),
  paidBy: nul(str),
  paidAt: nul(dt),
  paidOn: nul(day),
  canEdit: { type: "boolean", description: "A draft, and the caller is an editor." },
  canApprove: { type: "boolean", description: "Submitted, the caller may approve it, and nothing stops it." },
};
const SlipSummary = obj({
  person: { type: "string", description: "HR's id for the person, or their email for people in the file." },
  name: str,
  email: nul(str),
  employeeId: nul(str),
  department: nul(Named),
  days: int,
  gross: kurus(),
  deductions: kurus("Everything between gross and net."),
  net: kurus(),
  paid: kurus(),
  employerCost: kurus(),
  previous: nul(obj({ net: kurus(), gross: kurus() })),
  flags: arr(ref("Flag")),
});
const Line = obj(
  {
    code: {
      type: "string",
      description:
        "base, overtime:<kind>, leave_payout, item:<id>, sgk_employee, unemployment_employee, income_tax, income_tax_exemption, stamp_tax, stamp_tax_exemption, expenses, employer_sgk, employer_discount, employer_unemployment.",
    },
    kind: en("earning", "deduction", "tax", "employer", "payment"),
    label: { type: "string", description: "The line's name in the language asked for." },
    amount: { type: "integer", description: "In kuruş; negative is taken off." },
    base: kurus("What the rate applies to."),
    rate: { type: "integer", description: "In ten-thousandths of a percent: 140000 is 14%." },
    quantity: { type: "number", description: "Days, or hours in hundredths." },
    unit: en("days", "hours"),
    name: str,
    corrects: monthStr,
    note: str,
    agreedNet: kurus("Pay agreed as a net amount: that amount for the days."),
    previous: nul({ type: "integer", description: "The same line last month, in kuruş." }),
  },
  ["code", "kind", "label", "amount", "previous"],
);
const Adjustment = obj({
  id: str,
  person: str,
  name: str,
  email: nul(str),
  item: obj({ id: str, name: str, kind: en("earning", "deduction"), inFile: bool }),
  amount: { type: "integer", description: "In kuruş; a correction may be negative." },
  month: { ...monthStr, description: "The run it goes into." },
  corrects: nul({ ...monthStr, description: "For a correction: the locked month it corrects." }),
  note: nul(str),
  state: en("open", "applied"),
  createdBy: str,
  createdAt: dt,
});
const link = (extra: Record<string, S>) => obj({ configured: bool, okAt: nul(dt), errorAt: nul(dt), error: nul(str), url: nul(str), ...extra });

const schemas: Record<string, S> = {
  Problem: obj(
    {
      type: { type: "string", format: "uri" },
      title: str,
      status: int,
      code: {
        type: "string",
        description: "Stable; match on this.",
        enum: [
          "invalid-token",
          "invalid-json",
          "invalid-body",
          "forbidden",
          "not-found",
          "conflict",
          "not-available",
          "link-failed",
          "rate-limited",
          "payload-too-large",
          "unsupported-media-type",
          "internal-error",
          "unauthenticated",
          "invalid-credentials",
          "mfa-required",
          "mfa-setup-required",
          "cross-site",
        ],
      },
      detail: str,
    },
    ["type", "title", "status", "code"],
  ),
  Status: obj({ status: str }),
  Version: obj({ product: { const: "payroll" }, version: str }),
  ProductList: obj({ products: arr(obj({ id: str, url: str })) }),
  Settings: obj({ file: nul(map), yaml: str, config: nul(map) }),
  Integrations: obj({
    hr: link({ filePeople: int }),
    time: link({}),
    expenses: link({ waiting: { type: "integer", description: "Batches paid with a run that Expenses was not told of yet." } }),
  }),
  Me: obj({
    member: obj({ id: str, name: str, email: nul(str), role: str }),
    person: nul(obj({ person: str, name: str, employeeId: nul(str), department: nul(str) })),
  }),
  Summary: obj({
    payslips: { type: "integer", description: "The caller's own payslips." },
    latest: nul({ ...monthStr, description: "The month of the caller's latest payslip." }),
    finance: nul(
      obj({
        runs: obj({ draft: int, submitted: int, approved: int, paid: int }),
        toApprove: { type: "integer", description: "Submitted runs the caller may approve." },
        openLines: { type: "integer", description: "One-off lines waiting for a run." },
        nextMonth: monthStr,
      }),
    ),
  }),
  Items: obj({
    items: arr(obj({ id: str, name: str, kind: en("earning", "deduction"), sgk: bool, incomeTax: bool, stamp: bool, account: nul(str) })),
  }),
  People: obj({ people: arr(obj({ person: str, name: str, email: nul(str), employeeId: nul(str), department: nul(str), lastMonth: nul(monthStr) })) }),
  Flag,
  RunProblem: Problem,
  Totals,
  Run: obj(runProps),
  RunList: obj({ runs: arr(ref("Run")) }),
  RunDetail: obj({
    ...runProps,
    sources: obj({ hr: Source, time: Source, expenses: Source }, []),
    slips: arr(SlipSummary),
    gone: { ...arr(obj({ person: str, name: str, email: nul(str) })), description: "On last month's run and not on this one." },
    expenseBatches: arr(obj({ id: str, number: str, total: kurus(), state: en("included", "marking", "marked"), error: nul(str) })),
    history: arr(obj({ at: dt, by: obj({ id: nul(str), name: str }), action: str, text: nul(str) })),
  }),
  Payslip: obj({
    run: obj({ id: str, month: monthStr, state: RUN_STATE, payDate: day, approvedBy: nul(str), approvedAt: nul(dt), rulesYear: int }),
    person: str,
    name: str,
    email: nul(str),
    employeeId: nul(str),
    nationalId: nul(str),
    department: nul(Named),
    start: day,
    end: nul(day),
    iban: nul({ type: "string", description: "Only its first and last four characters." }),
    language: en("en", "tr", "de"),
    currency: { const: "TRY" },
    days: int,
    lines: arr(Line),
    gross: kurus(),
    net: kurus(),
    paid: kurus(),
    sgkBase: kurus(),
    taxBase: kurus(),
    cumulativeTaxBase: kurus("The year's income tax base after this month."),
    incomeTax: kurus(),
    stampTax: kurus(),
    employerCost: kurus(),
    bracket: { type: "integer", description: "The rate of the bracket the cumulative base reached." },
    flags: arr(ref("Flag")),
    inputs: obj({
      pay: nul(obj({ amount: kurus(), period: en("month", "hour", "year"), basis: en("gross", "net") })),
      leave: arr(obj({ type: str, paid: bool, days: num })),
      unpaidDays: int,
      hours: nul({ type: "integer", description: "Hours worked, in hundredths." }),
      pendingHours: int,
      overtime: arr(obj({ kind: str, hours: int })),
      expenses: arr(obj({ batch: str, number: str, amount: kurus(), claims: arr(str) })),
      ytdBefore: kurus("The year's income tax base before this month."),
    }),
    previous: nul(obj({ month: monthStr, gross: kurus(), net: kurus(), paid: kurus() })),
    canCorrect: { type: "boolean", description: "The run is locked and the caller may add a correction for the next one." },
  }),
  MyPayslips: obj({
    payslips: arr(obj({ run: str, month: monthStr, payDate: day, state: en("approved", "paid"), gross: kurus(), net: kurus(), paid: kurus() })),
  }),
  Adjustment,
  Adjustments: obj({ adjustments: arr(ref("Adjustment")) }),
  AdjustmentInput: obj(
    {
      person: { type: "string", description: "Their id, email or employee number, from GET /api/v1/people." },
      item: { type: "string", description: "A pay item from the file, or correction." },
      amount: { type: "integer", description: "In kuruş: 250000 is 2,500.00 TL. A correction may be negative." },
      month: { ...monthStr, description: "The run it goes into; the next one not locked when left out." },
      corrects: nul({ ...monthStr, description: "For a correction: the locked month it corrects." }),
      note: nul(str),
    },
    ["person", "item", "amount"],
  ),
  CostReport: obj({
    year: int,
    currency: { const: "TRY" },
    months: arr(obj({ month: monthStr, state: RUN_STATE, people: int, totals: nul(ref("Totals")) })),
    departments: arr(obj({ id: nul(str), name: str, people: int, gross: kurus(), employerCost: kurus() })),
    people: arr(
      obj({
        person: str,
        name: str,
        department: nul(str),
        months: int,
        gross: kurus(),
        net: kurus(),
        incomeTax: kurus(),
        stampTax: kurus(),
        sgkEmployee: kurus(),
        employerCost: kurus(),
        taxBase: kurus("The cumulative income tax base after the last approved month."),
      }),
    ),
  }),
  AccessLog: obj({
    entries: arr(obj({ at: dt, by: obj({ id: nul(str), name: str, role: str }), action: str, run: nul(str), person: nul(str), detail: nul(str) })),
  }),
};

const runAction = (operationId: string, summary: string, description: string, requestBody?: S) => ({
  post: op("editor", {
    operationId,
    tags: ["Runs"],
    summary,
    description,
    parameters: id("run"),
    ...(requestBody && { requestBody }),
    responses: { "200": ok(ref("RunDetail")), "404": problem, "409": problem, ...(requestBody && { "422": problem }) },
  }),
});
const csv = (description: string) => ({ description, content: { "text/csv": { schema: str } } });

const paths: Record<string, S> = {
  "/api/v1/version": { get: pub({ operationId: "version", tags: ["Product"], summary: "Product and version", responses: { "200": ok(ref("Version")) } }) },
  "/api/v1/products": {
    get: op("user", { operationId: "products", tags: ["Product"], summary: "The install's other products", responses: { "200": ok(ref("ProductList")) } }),
  },
  "/api/v1/me": {
    get: op("user", { operationId: "me", tags: ["Payslips"], summary: "The caller, and whose payslips they read", responses: { "200": ok(ref("Me")) } }),
  },
  "/api/v1/summary": {
    get: op("user", { operationId: "summary", tags: ["Product"], summary: "Counts for the menu", responses: { "200": ok(ref("Summary")) } }),
  },
  "/api/v1/me/payslips": {
    get: op("user", {
      operationId: "myPayslips",
      tags: ["Payslips"],
      summary: "The caller's own payslips",
      description: "Of approved and paid runs only, matched by the caller's email to the work email HR gives.",
      responses: { "200": ok(ref("MyPayslips")) },
    }),
  },
  "/api/v1/me/payslips/{month}": {
    get: op("user", {
      operationId: "myPayslip",
      tags: ["Payslips"],
      summary: "One of the caller's payslips, line by line",
      parameters: [{ name: "month", in: "path", required: true, description: "YYYY-MM.", schema: str }, LANG],
      responses: { "200": ok(ref("Payslip")), "404": problem, "422": problem },
    }),
  },
  "/api/v1/me/payslips/{month}/pdf": {
    get: op("user", {
      operationId: "myPayslipPdf",
      tags: ["Payslips"],
      summary: "One of the caller's payslips as a PDF",
      parameters: [{ name: "month", in: "path", required: true, description: "YYYY-MM.", schema: str }, LANG],
      responses: { "200": file(["application/pdf"], "The payslip."), "404": problem, "422": problem },
    }),
  },
  "/api/v1/settings": {
    get: op("viewer", {
      operationId: "settings",
      tags: ["Settings"],
      summary: "The settings file as applied",
      description: "payroll.yaml is the only way to change them; tokens are named, never shown.",
      responses: { "200": ok(ref("Settings")) },
    }),
  },
  "/api/v1/integrations": {
    get: op("viewer", {
      operationId: "integrations",
      tags: ["Settings"],
      summary: "HR, Time and Expenses: linked, and their last answer",
      responses: { "200": ok(ref("Integrations")) },
    }),
  },
  "/api/v1/items": {
    get: op("viewer", {
      operationId: "items",
      tags: ["One-off lines"],
      summary: "The pay items one-off lines are made with",
      responses: { "200": ok(ref("Items")) },
    }),
  },
  "/api/v1/people": {
    get: op("viewer", {
      operationId: "people",
      tags: ["One-off lines"],
      summary: "People a one-off line can be for",
      description: "Everyone on a run, and the file's people while HR is not linked.",
      responses: { "200": ok(ref("People")) },
    }),
  },
  "/api/v1/runs": {
    get: op("viewer", {
      operationId: "runs",
      tags: ["Runs"],
      summary: "Pay runs, newest first, with their totals and last month's",
      parameters: [query("year", "Only this year's runs.", { type: "string", examples: ["2026"] })],
      responses: { "200": ok(ref("RunList")), "422": problem },
    }),
    post: op("editor", {
      operationId: "createRun",
      tags: ["Runs"],
      summary: "Start a month's run and calculate it",
      description:
        "Reads the month from HR (or the file's people), Time's approved hours and Expenses' payroll batches, and calculates every payslip by the year's rules. A month before a locked one cannot be started: it is corrected in the next run.",
      requestBody: json(obj({ month: monthStr, payDate: day }, ["month"])),
      responses: { "201": ok(ref("RunDetail"), "Started and calculated."), "409": problem, "422": problem },
    }),
  },
  "/api/v1/runs/{id}": {
    get: op("viewer", {
      operationId: "run",
      tags: ["Runs"],
      summary: "A run: totals, checks, each person's pay and last month's, the history",
      description: "Every read is written to the access log.",
      parameters: id("run"),
      responses: { "200": ok(ref("RunDetail")), "404": problem },
    }),
    delete: op("editor", {
      operationId: "removeRun",
      tags: ["Runs"],
      summary: "Remove a draft run",
      parameters: id("run"),
      responses: { "204": noContent("Removed."), "404": problem, "409": problem },
    }),
  },
  "/api/v1/runs/{id}/calculate": runAction(
    "calculateRun",
    "Read the month again and calculate every payslip",
    "A draft only. When HR cannot be read, the payslips stay as they were.",
  ),
  "/api/v1/runs/{id}/submit": runAction(
    "submitRun",
    "Submit a draft for approval; it is frozen",
    "Nothing that stops a run (an error) may be left, other than rules not checked yet.",
  ),
  "/api/v1/runs/{id}/approve": runAction(
    "approveRun",
    "Approve a submitted run; it is locked and payslips are shown",
    "With approval.four_eyes, by someone other than who submitted it. The year's rules must be checked in the file and the run calculated with them.",
  ),
  "/api/v1/runs/{id}/return": runAction("returnRun", "Send a submitted run back to draft", "With the reason.", json(obj({ reason: str }))),
  "/api/v1/runs/{id}/paid": runAction(
    "paidRun",
    "Mark an approved run paid",
    "Expenses is told each of its batches the run paid back is paid, and asked again until it answers.",
    optJson(obj({ paidOn: day }, [])),
  ),
  "/api/v1/runs/{id}/payslips/{person}": {
    get: op("user", {
      operationId: "payslip",
      tags: ["Payslips"],
      summary: "One person's payslip in a run, line by line, with last month's",
      description: "Viewers read every payslip, and each read is written to the access log; a person reads their own once the run is approved.",
      parameters: [...id("run"), { name: "person", in: "path", required: true, description: "The person's id or email.", schema: str }, LANG],
      responses: { "200": ok(ref("Payslip")), "404": problem },
    }),
  },
  "/api/v1/runs/{id}/payslips/{person}/pdf": {
    get: op("user", {
      operationId: "payslipPdf",
      tags: ["Payslips"],
      summary: "One person's payslip as a PDF",
      parameters: [...id("run"), { name: "person", in: "path", required: true, description: "The person's id or email.", schema: str }, LANG],
      responses: { "200": file(["application/pdf"], "The payslip."), "404": problem },
    }),
  },
  "/api/v1/runs/{id}/bank": {
    get: op("editor", {
      operationId: "bankFile",
      tags: ["Files"],
      summary: "The bank's payment file of an approved run",
      description:
        "Net pay and expenses paid back to each IBAN. CSV (name, iban, amount, currency, description, employee_number) or ISO 20022 pain.001.001.03. People without an IBAN are left out and named, URL-encoded, in x-payroll-missing-iban.",
      parameters: [...id("run"), query("format", "csv or pain.001; bank.format in the file when left out.", en("csv", "pain.001"))],
      responses: {
        "200": { description: "The file.", content: { "text/csv": { schema: str }, "application/xml": { schema: str } } },
        "404": problem,
        "409": problem,
        "422": problem,
      },
    }),
  },
  "/api/v1/runs/{id}/exports/{kind}": {
    get: op("viewer", {
      operationId: "exportRun",
      tags: ["Files"],
      summary: "Files for the accountant or payroll provider",
      description:
        "summary: every line of every payslip (bordro icmali), for a draft too. muhsgk: what the Muhtasar ve Prim Hizmet Beyannamesi asks of each person. journal: wages and the employer's share against what is owed to the people, SGK and the tax office. Payroll files none of them itself. Separator and decimal as exports in the file sets them.",
      parameters: [
        ...id("run"),
        { name: "kind", in: "path", required: true, description: "summary, muhsgk or journal.", schema: en("summary", "muhsgk", "journal") },
      ],
      responses: { "200": csv("CSV with a byte order mark."), "404": problem, "409": problem, "422": problem },
    }),
  },
  "/api/v1/adjustments": {
    get: op("viewer", {
      operationId: "adjustments",
      tags: ["One-off lines"],
      summary: "One-off lines and corrections",
      parameters: [
        query("month", "Only those for this month's run.", monthStr),
        query("state", "open (default all): not in a locked run yet; applied.", en("open", "applied", "all")),
      ],
      responses: { "200": ok(ref("Adjustments")), "422": problem },
    }),
    post: op("editor", {
      operationId: "createAdjustment",
      tags: ["One-off lines"],
      summary: "Add a one-off line, or a correction of a locked month",
      description: "It goes into the month's run when it is next calculated.",
      requestBody: json(ref("AdjustmentInput")),
      responses: { "201": ok(ref("Adjustment"), "Added."), "400": problem, "409": problem, "422": problem },
    }),
  },
  "/api/v1/adjustments/{id}": {
    delete: op("editor", {
      operationId: "removeAdjustment",
      tags: ["One-off lines"],
      summary: "Remove a line that is not in a locked run",
      parameters: id("line"),
      responses: { "204": noContent("Removed."), "404": problem, "409": problem },
    }),
  },
  "/api/v1/reports/cost": {
    get: op("viewer", {
      operationId: "costReport",
      tags: ["Reports"],
      summary: "A year's pay: by month, by department and by person",
      description: "Departments and people count approved and paid runs.",
      parameters: [query("year", "This year when left out.", { type: "string", examples: ["2026"] })],
      responses: { "200": ok(ref("CostReport")), "422": problem },
    }),
  },
  "/api/v1/access-log": {
    get: op("admin", {
      operationId: "accessLog",
      tags: ["Settings"],
      summary: "Who read whose pay and took which file out",
      parameters: [query("limit", "1 to 500; 100 when left out.", int)],
      responses: { "200": ok(ref("AccessLog")) },
    }),
  },

  "/healthz": { get: pub({ operationId: "healthz", tags: ["Product"], summary: "Alive", responses: { "200": ok(ref("Status")) } }) },
  "/readyz": {
    get: pub({ operationId: "readyz", tags: ["Product"], summary: "Ready", responses: { "200": ok(ref("Status")), "503": ok(ref("Status"), "Not ready.") } }),
  },
  "/metrics": {
    get: pub({
      operationId: "metrics",
      tags: ["Product"],
      summary: "Prometheus metrics",
      responses: { "200": { description: "Metrics.", content: { "text/plain": { schema: str } } } },
    }),
  },
};

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
const doc = {
  openapi: "3.1.0",
  info: {
    title: "OpenAsy Payroll",
    version,
    description:
      "Monthly pay runs from HR, Time and Expenses, calculated by the rules and rates payroll.yaml sets: gross to net with every line, compared with last month, approved and locked, corrected in the next run. Payslips each person reads for themselves, the bank's payment file, and files for the accountant or payroll provider; Payroll files nothing with SGK or the tax office itself. Amounts are whole numbers of kuruş. Every member reads their own payslips; viewers read every run; editors run pay; admins also manage members and tokens and read the access log.",
    license: { name: "AGPL-3.0-only", identifier: "AGPL-3.0-only" },
  },
  servers: [{ url: "/" }],
  security: SECURE,
  paths,
  components: {
    securitySchemes: {
      session: { type: "apiKey", in: "cookie", name: "openasy_session" },
      apiToken: { type: "http", scheme: "bearer", description: "An API token made under Settings, API tokens." },
      adminToken: { type: "http", scheme: "bearer", description: "Tests only." },
    },
    responses: { Problem: { description: "A problem (RFC 9457).", content: { "application/problem+json": { schema: ref("Problem") } } } },
    schemas,
  },
};

export const OPENAPI = doc;
const text = JSON.stringify(doc, null, 2) + "\n";
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!)) {
  writeFileSync(new URL("../openapi.json", import.meta.url), text);
  console.log("openapi.json written");
}
export const OPENAPI_TEXT = text;
