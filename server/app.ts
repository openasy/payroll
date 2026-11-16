import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { atLeast, AuthError, identityOrigin, mergeOpenApi, sendProblem, type Auth, type Role } from "@openasy/auth";
import type { Exports } from "./exports.ts";
import type { Payroll } from "./payroll.ts";
import { log } from "./log.ts";
import { countRequest, renderMetrics } from "./metrics.ts";
import type { ProductLink } from "./products.ts";
import { PayrollError, type Actor, type ProblemCode } from "./store.ts";

export interface AppOptions {
  db: DatabaseSync;
  payroll: Payroll;
  exports: Exports;
  version: string;
  /** Sign-in, sessions, members and API tokens (ADR 0002, 0003). */
  auth: Auth;
  /** For tests and local scripts: one shared token with the admin role. main.ts never sets it. */
  adminToken?: string;
  /** For tests only: bearer tokens that act as these members, with their email. main.ts never sets it. */
  testTokens?: Record<string, Actor>;
  /** Built web UI; omit to run headless (ADR 0018). */
  webDir?: string;
  /** Built API reference (Swagger UI), served at /api/docs. */
  docsDir?: string;
  /** The OpenAPI description, served at /api/openapi.json with this release's version. */
  openapi?: Record<string, unknown>;
  /** false when /metrics is served on its own port instead (ADR 0026). */
  serveMetrics?: boolean;
  /** The install's OpenAsy products and their addresses, from OPENASY_PRODUCTS, for the product switcher. */
  products?: ProductLink[];
}

function metricsText(x: Payroll, version: string) {
  return renderMetrics(version, { ...x.gauges(), fileError: !!x.settings().file?.error });
}

/** Serves only /metrics, for a port that is not exposed with the rest (PAYROLL_METRICS_PORT). */
export function createMetricsHandler(x: Payroll, version: string) {
  return (req: IncomingMessage, res: ServerResponse) => {
    if (new URL(req.url ?? "/", "http://localhost").pathname !== "/metrics") return problem(res, 404, "not-found");
    send(res, 200, metricsText(x, version), "text/plain; version=0.0.4");
  };
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".json": "application/json",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

// Identity keeps people's theme and language when they sign in through it; the pages read them there (ADR 0033).
const IDENTITY = identityOrigin(process.env);

/** The pages run nothing from elsewhere. Nothing with pay in it is kept by a browser's cache. */
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy": `default-src 'self'; connect-src 'self'${IDENTITY ? ` ${IDENTITY}` : ""}; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; form-action 'self'; frame-ancestors 'none'`,
};
const NO_STORE = { "cache-control": "no-store" };

function send(res: ServerResponse, status: number, body: string | Buffer, type = "application/json", headers: Record<string, string> = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers, "content-type": type, "content-length": Buffer.byteLength(body) });
  res.end(body);
}

const json = (res: ServerResponse, status: number, data: unknown, headers?: Record<string, string>) =>
  send(res, status, JSON.stringify(data), "application/json", { ...NO_STORE, ...headers });

const TITLES: Record<ProblemCode, string> = {
  "invalid-token": "Invalid token",
  "invalid-json": "Invalid JSON",
  "invalid-body": "Invalid request body",
  forbidden: "Forbidden",
  "not-found": "Not found",
  conflict: "Conflict",
  "not-available": "Not available",
  "link-failed": "Another service failed",
  "rate-limited": "Too many requests",
  "payload-too-large": "Payload too large",
  "unsupported-media-type": "Unsupported media type",
  "internal-error": "Internal error",
};

/** RFC 9457 Problem Details (ADR 0024). `code` is the stable part clients match on. */
function problem(res: ServerResponse, status: number, code: ProblemCode, detail?: string, headers: Record<string, string> = {}) {
  const body = { type: `https://openasy.github.io/problems/${code}`, title: TITLES[code], status, code, ...(detail && { detail }) };
  send(res, status, JSON.stringify(body), "application/problem+json", headers);
}

async function serveFile(res: ServerResponse, dir: string, relative: string): Promise<boolean> {
  const file = normalize(join(dir, relative));
  if (!file.startsWith(normalize(dir)) || !extname(file)) return false;
  try {
    send(res, 200, await readFile(file), TYPES[extname(file)] ?? "application/octet-stream");
    return true;
  } catch {
    return false;
  }
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers["content-length"]);
  const tooLarge = () => new PayrollError(413, "payload-too-large", `The body must be at most ${Math.round(limit / 1024)} KiB.`);
  if (Number.isFinite(declared) && declared > limit) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  // A body too large is read to its end and dropped, so the answer reaches a client still sending and the
  // connection stays usable; past four times the limit the connection is cut.
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 4 * limit) {
      req.destroy();
      break;
    }
    if (size <= limit) chunks.push(chunk);
  }
  if (size > limit) throw tooLarge();
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  const text = (await readBody(req, limit)).toString("utf8");
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new PayrollError(400, "invalid-json", "The body must be JSON.");
  }
}

function tokenMatches(header: string | undefined, expected: string | undefined): boolean {
  if (!expected || !header?.startsWith("Bearer ")) return false;
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const download = (filename: string) => ({
  "content-disposition": `attachment; filename="${filename}"`,
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; sandbox",
});

/** The role a route needs (ADR 0003); "none" for the version, which anyone may call. "user" is every member. */
type Access = "none" | Role;
interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: string[];
  who: Actor;
  body: () => Promise<unknown>;
  raw: () => Promise<Buffer>;
}
interface Route {
  method: string;
  path: string;
  auth: Access;
  limit?: number;
  handle: (ctx: Ctx) => unknown;
}

export function createApp({
  db,
  payroll: x,
  exports,
  version,
  auth,
  adminToken,
  testTokens = {},
  webDir,
  docsDir,
  openapi,
  serveMetrics = true,
  products = [],
}: AppOptions) {
  const spec = openapi && JSON.stringify({ ...mergeOpenApi(openapi), info: { ...(openapi.info as object), version } });
  const noContent = (res: ServerResponse) => {
    res.writeHead(204, SECURITY_HEADERS).end();
  };
  const created = (res: ServerResponse, data: unknown) => json(res, 201, data);
  const P = "/api/v1";

  const pdf = (res: ServerResponse, slip: Parameters<Exports["payslipFile"]>[0]) =>
    send(res, 200, exports.payslipFile(slip), "application/pdf", { ...download(exports.payslipName(slip)), "cross-origin-resource-policy": "same-origin" });
  const file = (res: ServerResponse, f: { filename: string; type: string; body: string; headers?: Record<string, string> }) =>
    send(res, 200, f.body, f.type, { ...download(f.filename), ...f.headers });

  const routes: Route[] = [
    { method: "GET", path: `${P}/version`, auth: "none", handle: () => ({ product: "payroll", version }) },
    { method: "GET", path: `${P}/products`, auth: "user", handle: () => ({ products }) },
    { method: "GET", path: `${P}/me`, auth: "user", handle: ({ who }) => x.me(who) },
    { method: "GET", path: `${P}/summary`, auth: "user", handle: ({ who }) => x.summary(who) },
    // Everyone's own payslips, once their run is approved.
    { method: "GET", path: `${P}/me/payslips`, auth: "user", handle: ({ who }) => x.myPayslips(who) },
    { method: "GET", path: `${P}/me/payslips/:month`, auth: "user", handle: ({ who, params, url }) => x.myPayslip(who, params[0]!, url.searchParams) },
    {
      method: "GET",
      path: `${P}/me/payslips/:month/pdf`,
      auth: "user",
      handle: ({ res, who, params, url }) => pdf(res, x.myPayslip(who, params[0]!, url.searchParams)),
    },
    // The settings, as the file sets them. There is no route that changes them.
    { method: "GET", path: `${P}/settings`, auth: "viewer", handle: () => x.settings() },
    { method: "GET", path: `${P}/integrations`, auth: "viewer", handle: () => x.integrations() },
    { method: "GET", path: `${P}/items`, auth: "viewer", handle: () => x.items() },
    { method: "GET", path: `${P}/people`, auth: "viewer", handle: ({ who }) => x.peopleList(who) },

    // Runs.
    { method: "GET", path: `${P}/runs`, auth: "viewer", handle: ({ who, url }) => x.listRuns(who, url.searchParams) },
    { method: "POST", path: `${P}/runs`, auth: "editor", handle: async ({ res, who, body }) => json(res, 201, await x.createRun(who, await body())) },
    { method: "GET", path: `${P}/runs/:id`, auth: "viewer", handle: ({ who, params }) => x.getRun(who, params[0]!) },
    { method: "DELETE", path: `${P}/runs/:id`, auth: "editor", handle: ({ res, who, params }) => (x.removeRun(who, params[0]!), noContent(res)) },
    { method: "POST", path: `${P}/runs/:id/calculate`, auth: "editor", handle: ({ who, params }) => x.calculateRun(who, params[0]!) },
    { method: "POST", path: `${P}/runs/:id/submit`, auth: "editor", handle: ({ who, params }) => x.submit(who, params[0]!) },
    { method: "POST", path: `${P}/runs/:id/approve`, auth: "editor", handle: ({ who, params }) => x.approve(who, params[0]!) },
    { method: "POST", path: `${P}/runs/:id/return`, auth: "editor", handle: async ({ who, params, body }) => x.sendBack(who, params[0]!, await body()) },
    { method: "POST", path: `${P}/runs/:id/paid`, auth: "editor", handle: async ({ who, params, body }) => x.markPaid(who, params[0]!, await body()) },
    {
      method: "GET",
      path: `${P}/runs/:id/payslips/:person`,
      auth: "user",
      handle: ({ who, params, url }) => x.getSlip(who, params[0]!, params[1]!, url.searchParams),
    },
    {
      method: "GET",
      path: `${P}/runs/:id/payslips/:person/pdf`,
      auth: "user",
      handle: ({ res, who, params, url }) => pdf(res, x.getSlip(who, params[0]!, params[1]!, url.searchParams)),
    },
    {
      method: "GET",
      path: `${P}/runs/:id/bank`,
      auth: "editor",
      handle: ({ res, who, params, url }) => file(res, exports.bankFile(who, params[0]!, url.searchParams)),
    },
    {
      method: "GET",
      path: `${P}/runs/:id/exports/:kind`,
      auth: "viewer",
      handle: ({ res, who, params }) => file(res, exports.exportFile(who, params[0]!, params[1]!)),
    },

    // One-off lines and corrections for a run.
    { method: "GET", path: `${P}/adjustments`, auth: "viewer", handle: ({ who, url }) => x.listAdjustments(who, url.searchParams) },
    {
      method: "POST",
      path: `${P}/adjustments`,
      auth: "editor",
      handle: async ({ res, who, body }) => created(res, await x.createAdjustment(who, await body())),
    },
    { method: "DELETE", path: `${P}/adjustments/:id`, auth: "editor", handle: ({ res, who, params }) => (x.removeAdjustment(who, params[0]!), noContent(res)) },

    // Reports and the access log.
    { method: "GET", path: `${P}/reports/cost`, auth: "viewer", handle: ({ who, url }) => x.costReport(who, url.searchParams) },
    { method: "GET", path: `${P}/access-log`, auth: "admin", handle: ({ who, url }) => x.accessLog(who, url.searchParams) },
  ];

  const compiled = routes.map((r) => ({ ...r, re: new RegExp(`^${r.path.replace(/:[a-z]+/g, "([^/]+)")}$`) }));

  function authorize(req: IncomingMessage, access: Access): Actor {
    if (access === "none") return { id: "anonymous", name: "Anonymous", role: "viewer", email: null };
    if (tokenMatches(req.headers.authorization, adminToken)) return { id: "admin-token", name: "Admin token", role: "admin", email: null };
    for (const [token, actor] of Object.entries(testTokens)) {
      if (!tokenMatches(req.headers.authorization, token)) continue;
      if (!atLeast(actor.role, access)) throw new PayrollError(403, "forbidden", `This needs the ${access} role or higher.`);
      return actor;
    }
    const p = auth.authorize(req, access);
    return p.kind === "session"
      ? { id: p.user.id, name: p.user.name, role: p.role, email: p.user.email.toLowerCase() }
      : { id: `token:${p.tokenId}`, name: p.name, role: p.role, email: null };
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<string> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;

    if (path === "/healthz") return (json(res, 200, { status: "ok" }), "/healthz");
    if (path === "/readyz") {
      try {
        db.prepare("SELECT 1").get();
        if (!x.config()) throw new Error("no settings");
        json(res, 200, { status: "ready" });
      } catch {
        json(res, 503, { status: "not ready" });
      }
      return "/readyz";
    }
    if (path === "/metrics") {
      if (serveMetrics) send(res, 200, metricsText(x, version), "text/plain; version=0.0.4");
      else problem(res, 404, "not-found");
      return "/metrics";
    }
    if (path === "/api/openapi.json" && spec) return (send(res, 200, spec), "/api/openapi.json");
    if (docsDir && (path === "/api/docs" || path.startsWith("/api/docs/"))) {
      if (path === "/api/docs") {
        res.writeHead(301, { ...SECURITY_HEADERS, location: "/api/docs/" }).end();
        return "/api/docs";
      }
      if (!(await serveFile(res, docsDir, path.slice("/api/docs/".length) || "index.html"))) problem(res, 404, "not-found");
      return "/api/docs";
    }

    if (await auth.handle(req, res)) return auth.routeName(req) ?? "/api/v1/auth/*";

    for (const r of compiled) {
      const m = path.match(r.re);
      if (!m || r.method !== req.method) continue;
      try {
        const who = authorize(req, r.auth);
        const params = m.slice(1).map(decodeURIComponent);
        const limit = r.limit ?? 1024 * 1024;
        const result = await r.handle({
          req,
          res,
          url,
          params,
          who,
          body: () => readJson(req, limit),
          raw: () => readBody(req, limit),
        });
        if (!res.headersSent && result !== undefined) json(res, 200, result);
      } catch (err) {
        if (err instanceof AuthError) {
          sendProblem(res, err);
          if (!req.complete) req.resume();
          return r.path;
        }
        if (!(err instanceof PayrollError)) throw err;
        problem(res, err.status, err.code, err.message, err.retryAfter ? { "retry-after": String(err.retryAfter) } : {});
        if (!req.complete) req.resume();
      }
      return r.path;
    }

    if (path.startsWith("/api/")) return (problem(res, 404, "not-found"), "/api/*");

    if (webDir && (req.method === "GET" || req.method === "HEAD")) {
      if (!(await serveFile(res, webDir, path === "/" ? "index.html" : path))) send(res, 200, await readFile(join(webDir, "index.html")), TYPES[".html"]);
      return "/web";
    }
    problem(res, 404, "not-found");
    return "unmatched";
  }

  return async (req: IncomingMessage, res: ServerResponse) => {
    const started = performance.now();
    let routeName = "error";
    try {
      routeName = await route(req, res);
    } catch (err) {
      log("error", "request failed", { error: String(err), path: req.url?.split("?")[0] });
      if (!res.headersSent) problem(res, 500, "internal-error");
    }
    countRequest(req.method ?? "GET", routeName, res.statusCode);
    // Paths and queries can carry a person's id or email; only the route is logged.
    if (!["/healthz", "/metrics"].includes(routeName)) {
      log("info", "request", { method: req.method, route: routeName, status: res.statusCode, ms: Math.round(performance.now() - started) });
    }
  };
}
