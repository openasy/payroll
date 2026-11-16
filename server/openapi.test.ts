import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OPENAPI_TEXT } from "../scripts/openapi.ts";
import type { Actor } from "./store.ts";
import { CALLS, extract, read } from "../scripts/siblings.ts";
import { ADMIN_TOKEN, ALI, FATMA, HAKAN, SELIN, startApp, tokenOf, type TestApp } from "./test-app.ts";

// Contract tests (ADR 0024): every response the API sends must match openapi.json, and every operation is called.

type Spec = {
  info: { version: string };
  paths: Record<string, Record<string, { responses: Record<string, { $ref?: string; content?: Record<string, { schema: object }> }> }>>;
  components: { responses: Record<string, { content: Record<string, { schema: object }> }> };
};

const spec = JSON.parse(readFileSync(new URL("../openapi.json", import.meta.url), "utf8")) as Spec;
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const ajv = new Ajv2020({ strict: false, validateFormats: false });
ajv.addSchema(spec, "openapi");

const docsDir = mkdtempSync(join(tmpdir(), "payroll-docs-"));
writeFileSync(join(docsDir, "index.html"), "<!doctype html><title>API</title>");

let app: TestApp;
let base: string;
const covered = new Set<string>();

beforeAll(async () => {
  app = await startApp({ version, openapi: spec, docsDir });
  base = app.base;
});
afterAll(() => app.close());

const BINARY = ["application/pdf"];

async function call(method: string, path: string, init: RequestInit = {}, concrete = path) {
  const res = await fetch(base + concrete, { ...init, method, redirect: "manual" });
  const operation = spec.paths[path]?.[method.toLowerCase()];
  expect(operation, `${method} ${path} is not in openapi.json`).toBeDefined();
  covered.add(`${method} ${path}`);
  const declared = operation!.responses[String(res.status)];
  expect(declared, `${method} ${concrete} answered ${res.status}, which openapi.json does not list`).toBeDefined();
  const shared = declared!.$ref?.split("/").pop();
  const response = shared ? spec.components.responses[shared]! : declared!;
  const at = shared
    ? `openapi#/components/responses/${shared}`
    : `openapi#/paths/${path.replaceAll("/", "~1").replaceAll("{", "%7B").replaceAll("}", "%7D")}/${method.toLowerCase()}/responses/${res.status}`;
  if (!response.content) {
    await res.arrayBuffer();
    expect(res.headers.get("content-length") ?? "0", `${method} ${path} ${res.status} should have no body`).toBe("0");
    return { res, body: undefined as any };
  }
  const type = res.headers.get("content-type")!.split(";")[0]!;
  expect(response.content?.[type], `${method} ${path} ${res.status} sent ${type}, which openapi.json does not list`).toBeDefined();
  if (BINARY.includes(type)) return { res, body: Buffer.from(await res.arrayBuffer()) as any };
  const body = type.endsWith("json") ? await res.json() : await res.text();
  const validate = ajv.getSchema(`${at}/content/${type.replace("/", "~1")}/schema`)!;
  expect(validate(body), `${method} ${concrete}: ${JSON.stringify(validate.errors)}`).toBe(true);
  return { res, body: body as any };
}

const as = (who: Actor | "admin", b?: unknown) => ({
  headers: { authorization: `Bearer ${who === "admin" ? ADMIN_TOKEN : tokenOf(who)}`, "content-type": "application/json" },
  ...(b !== undefined && { body: typeof b === "string" ? b : JSON.stringify(b) }),
});
describe("openapi.json", () => {
  it("is what scripts/openapi.ts writes, with the version of this release", () => {
    expect(readFileSync(new URL("../openapi.json", import.meta.url), "utf8")).toBe(OPENAPI_TEXT);
    expect(spec.info.version).toBe(version);
  });

  it("is served with the running version and the sign-in routes", async () => {
    const served = (await (await fetch(`${base}/api/openapi.json`)).json()) as Spec;
    expect(served.info.version).toBe(version);
    expect(Object.keys(served.paths).filter((p) => !p.startsWith("/api/v1/auth/"))).toEqual(Object.keys(spec.paths));
    expect(served.paths["/api/v1/auth/login"]).toBeDefined();
  });

  it("serves the API reference at /api/docs/", async () => {
    expect((await fetch(`${base}/api/docs`, { redirect: "manual" })).headers.get("location")).toBe("/api/docs/");
    expect((await fetch(`${base}/api/docs/`)).headers.get("content-type")).toContain("text/html");
  });
});

describe("the other products' contracts", () => {
  // siblings.json is what the fakes check Payroll's calls with. Where HR and Expenses are checked out next to this
  // one, it must be what their openapi.json says now.
  const here = existsSync(new URL("../../hr/openapi.json", import.meta.url)) && existsSync(new URL("../../expenses/openapi.json", import.meta.url));
  it.skipIf(!here)("siblings.json is what HR's and Expenses' openapi.json say", () => {
    const copy = JSON.parse(readFileSync(new URL("./siblings.json", import.meta.url), "utf8")) as Record<string, unknown>;
    for (const [product, calls] of Object.entries(CALLS)) expect(copy[product], `${product}: run npm run siblings`).toEqual(extract(read(product), calls));
  });
});

describe("responses match openapi.json", () => {
  it("product and health", async () => {
    await call("GET", "/api/v1/version");
    for (const p of ["/api/v1/products", "/api/v1/me", "/api/v1/summary", "/api/v1/me/payslips"]) {
      await call("GET", p, as(ALI));
      await call("GET", p, {});
    }
    await call("GET", "/api/v1/summary", as(HAKAN));
    for (const p of [
      "/api/v1/settings",
      "/api/v1/integrations",
      "/api/v1/items",
      "/api/v1/people",
      "/api/v1/adjustments",
      "/api/v1/runs",
      "/api/v1/reports/cost",
    ]) {
      await call("GET", p, as(HAKAN));
      await call("GET", p, as(ALI));
    }
    await call("GET", "/api/v1/runs", as(HAKAN), "/api/v1/runs?year=26");
    await call("GET", "/api/v1/reports/cost", as(HAKAN), "/api/v1/reports/cost?year=x");
    await call("GET", "/api/v1/adjustments", as(HAKAN), "/api/v1/adjustments?state=maybe");
    await call("GET", "/api/v1/access-log", as(SELIN));
    await call("GET", "/api/v1/access-log", as(HAKAN));
    await call("GET", "/healthz");
    await call("GET", "/readyz");
    await call("GET", "/metrics");
  });

  it("runs, payslips and files", async () => {
    await call("POST", "/api/v1/adjustments", as(FATMA, { person: "e-ali", item: "bonus", amount: 100000, month: "2026-11" }));
    await call("POST", "/api/v1/adjustments", as(FATMA, { person: "nobody", item: "bonus", amount: 100 }));
    await call("POST", "/api/v1/adjustments", as(FATMA, "{"));
    await call("POST", "/api/v1/adjustments", as(HAKAN, { person: "e-ali", item: "bonus", amount: 1 }));
    await call("POST", "/api/v1/runs", as(FATMA, { month: "2026-13" }));
    await call("POST", "/api/v1/runs", as(HAKAN, { month: "2026-11" }));
    await call("POST", "/api/v1/runs", as(FATMA, { month: "2027-11" }));
    await call("POST", "/api/v1/runs", as(FATMA, { month: "2026-11" }));
    await call("POST", "/api/v1/runs", as(FATMA, { month: "2026-11" }));
    await call("GET", "/api/v1/runs/{id}", as(HAKAN), "/api/v1/runs/2026-11");
    await call("GET", "/api/v1/runs/{id}", as(HAKAN), "/api/v1/runs/1999-01");
    await call("POST", "/api/v1/runs/{id}/calculate", as(FATMA), "/api/v1/runs/2026-11/calculate");
    await call("POST", "/api/v1/runs/{id}/calculate", as(FATMA), "/api/v1/runs/nope/calculate");
    await call("GET", "/api/v1/runs/{id}/payslips/{person}", as(HAKAN), "/api/v1/runs/2026-11/payslips/e-ali?lang=de");
    await call("GET", "/api/v1/runs/{id}/payslips/{person}", as(ALI), "/api/v1/runs/2026-11/payslips/e-ali");
    await call("GET", "/api/v1/runs/{id}/payslips/{person}/pdf", as(HAKAN), "/api/v1/runs/2026-11/payslips/e-ali/pdf");
    await call("GET", "/api/v1/runs/{id}/payslips/{person}/pdf", as(ALI), "/api/v1/runs/2026-11/payslips/e-emily/pdf");
    await call("GET", "/api/v1/runs/{id}/exports/{kind}", as(HAKAN), "/api/v1/runs/2026-11/exports/summary");
    await call("GET", "/api/v1/runs/{id}/exports/{kind}", as(HAKAN), "/api/v1/runs/2026-11/exports/journal");
    await call("GET", "/api/v1/runs/{id}/exports/{kind}", as(HAKAN), "/api/v1/runs/2026-11/exports/x");
    await call("GET", "/api/v1/runs/{id}/exports/{kind}", as(HAKAN), "/api/v1/runs/1999-01/exports/summary");
    await call("GET", "/api/v1/runs/{id}/bank", as(FATMA), "/api/v1/runs/2026-11/bank");
    await call("POST", "/api/v1/runs/{id}/approve", as(SELIN), "/api/v1/runs/2026-11/approve");
    await call("POST", "/api/v1/runs/{id}/submit", as(FATMA), "/api/v1/runs/2026-11/submit");
    await call("POST", "/api/v1/runs/{id}/submit", as(HAKAN), "/api/v1/runs/2026-11/submit");
    await call("POST", "/api/v1/runs/{id}/return", as(SELIN, {}), "/api/v1/runs/2026-11/return");
    await call("POST", "/api/v1/runs/{id}/return", as(SELIN, { reason: "Check Merve's hours" }), "/api/v1/runs/2026-11/return");
    await call("POST", "/api/v1/runs/{id}/submit", as(FATMA), "/api/v1/runs/2026-11/submit");
    await call("POST", "/api/v1/runs/{id}/approve", as(FATMA), "/api/v1/runs/2026-11/approve");
    await call("POST", "/api/v1/runs/{id}/approve", as(SELIN), "/api/v1/runs/2026-11/approve");
    await call("POST", "/api/v1/runs/{id}/approve", as(SELIN), "/api/v1/runs/nope/approve");
    await call("GET", "/api/v1/runs/{id}/bank", as(FATMA), "/api/v1/runs/2026-11/bank?format=pain.001");
    await call("GET", "/api/v1/runs/{id}/bank", as(FATMA), "/api/v1/runs/2026-11/bank?format=mt940");
    await call("GET", "/api/v1/runs/{id}/bank", as(FATMA), "/api/v1/runs/nope/bank");
    await call("GET", "/api/v1/runs/{id}/bank", as(HAKAN), "/api/v1/runs/2026-11/bank");
    await call("GET", "/api/v1/runs/{id}/exports/{kind}", as(HAKAN), "/api/v1/runs/2026-11/exports/muhsgk");
    await call("GET", "/api/v1/me/payslips/{month}", as(ALI), "/api/v1/me/payslips/2026-11?lang=tr");
    await call("GET", "/api/v1/me/payslips/{month}", as(ALI), "/api/v1/me/payslips/2026-10");
    await call("GET", "/api/v1/me/payslips/{month}", as(ALI), "/api/v1/me/payslips/november");
    await call("GET", "/api/v1/me/payslips/{month}/pdf", as(ALI), "/api/v1/me/payslips/2026-11/pdf");
    await call("GET", "/api/v1/me/payslips/{month}/pdf", as(ALI), "/api/v1/me/payslips/2026-10/pdf");
    await call("GET", "/api/v1/me/payslips/{month}/pdf", as(ALI), "/api/v1/me/payslips/x/pdf");
    await call("POST", "/api/v1/runs/{id}/paid", as(FATMA, { paidOn: "25.11.2026" }), "/api/v1/runs/2026-11/paid");
    await call("POST", "/api/v1/runs/{id}/paid", as(FATMA, { paidOn: "2026-11-25" }), "/api/v1/runs/2026-11/paid");
    await call("POST", "/api/v1/runs/{id}/paid", as(FATMA, {}), "/api/v1/runs/nope/paid");
    await call("POST", "/api/v1/runs/{id}/return", as(SELIN, { reason: "x" }), "/api/v1/runs/2026-11/return");
    await call("POST", "/api/v1/runs/{id}/return", as(SELIN, { reason: "x" }), "/api/v1/runs/nope/return");
    await call("POST", "/api/v1/runs/{id}/submit", as(FATMA), "/api/v1/runs/nope/submit");
    await call("DELETE", "/api/v1/runs/{id}", as(FATMA), "/api/v1/runs/2026-11");
    await call("GET", "/api/v1/runs/{id}/payslips/{person}", as(HAKAN), "/api/v1/runs/2026-11/payslips/nobody");
    await call("GET", "/api/v1/runs/{id}/payslips/{person}/pdf", as(HAKAN), "/api/v1/runs/2026-11/payslips/nobody/pdf");

    const c = await call("POST", "/api/v1/adjustments", as(FATMA, { person: "e-ali", item: "correction", amount: -5000, corrects: "2026-11", note: "Twice" }));
    await call("POST", "/api/v1/adjustments", as(FATMA, { person: "e-ali", item: "bonus", amount: 100, month: "2026-11" }));
    await call("GET", "/api/v1/adjustments", as(HAKAN), "/api/v1/adjustments?month=2026-12&state=open");
    await call("DELETE", "/api/v1/adjustments/{id}", as(FATMA), `/api/v1/adjustments/${c.body.id}`);
    await call("DELETE", "/api/v1/adjustments/{id}", as(FATMA), `/api/v1/adjustments/${c.body.id}`);
    const first = (await call("GET", "/api/v1/adjustments", as(HAKAN))).body.adjustments[0];
    await call("DELETE", "/api/v1/adjustments/{id}", as(FATMA), `/api/v1/adjustments/${first.id}`);
    app.clock.set(Date.parse("2026-12-10T09:00:00Z"));
    await call("POST", "/api/v1/runs", as(FATMA, { month: "2026-12", payDate: "2026-12-24" }));
    await call("DELETE", "/api/v1/runs/{id}", as(FATMA), "/api/v1/runs/2026-12");
    await call("DELETE", "/api/v1/runs/{id}", as(FATMA), "/api/v1/runs/2026-12");
    await call("GET", "/api/v1/reports/cost", as(HAKAN), "/api/v1/reports/cost?year=2026");
    await call("GET", "/api/v1/access-log", as(SELIN), "/api/v1/access-log?limit=5");
    await call("GET", "/api/v1/summary", as(SELIN));
  });

  it("calls every operation in openapi.json", () => {
    const all = Object.entries(spec.paths).flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${p}`));
    expect(all.filter((o) => !covered.has(o))).toEqual([]);
    expect(app.fakes.state.problems).toEqual([]);
  });
});
