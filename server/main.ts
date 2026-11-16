import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createAuth, oidcFromEnv, readSecretsKey } from "@openasy/auth";
import { createApp, createMetricsHandler } from "./app.ts";
import { parseConfig, watchConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { createExports } from "./exports.ts";
import { log } from "./log.ts";
import { createPayroll } from "./payroll.ts";
import { parseProducts } from "./products.ts";
import { createKeyring } from "./seal.ts";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
const port = Number(process.env.PORT ?? 8080);
const dbPath = process.env.PAYROLL_DB ?? "/data/payroll.db";
const configPath = process.env.PAYROLL_CONFIG?.trim() || "/config/payroll.yaml";
const webDir = new URL("../dist/web", import.meta.url).pathname;
const docsDir = new URL("../dist/docs", import.meta.url).pathname;
// true to serve the API without the web UI (ADR 0018).
const headless = process.env.PAYROLL_HEADLESS === "true";
const openapi = JSON.parse(readFileSync(new URL("../openapi.json", import.meta.url), "utf8")) as Record<string, unknown>;
// Set it to keep /metrics off the port that is published or behind an ingress (ADR 0026).
const metricsPort = process.env.PAYROLL_METRICS_PORT ? Number(process.env.PAYROLL_METRICS_PORT) : undefined;
// The address people open Payroll at, behind the TLS proxy (ADR 0026). Cookies, passkeys and OIDC redirects use it.
const publicUrl = (process.env.PAYROLL_PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, "");

// Pay is sealed with the install's key (ADR 0021, KVKK md. 12): Payroll does not start without it.
const secretsKeyFile = process.env.PAYROLL_SECRETS_KEY_FILE ?? "/run/secrets/openasy-kek";
let kek: Buffer | undefined;
try {
  kek = readSecretsKey(secretsKeyFile);
} catch (err) {
  log("error", `the key-encryption key cannot be read: ${(err as Error).message}`, { file: secretsKeyFile });
}
if (!kek) {
  log("error", "Payroll needs the install's key to seal pay: mount a 32-byte key (openssl rand -hex 32 > openasy-kek)", { file: secretsKeyFile });
  process.exit(1);
}

const db = openDb(dbPath);
const auth = createAuth({
  db,
  product: "payroll",
  productName: "OpenAsy Payroll",
  origin: publicUrl,
  trustedOrigins: publicUrl.startsWith("http://localhost:") ? [publicUrl.replace("localhost", "127.0.0.1")] : [],
  passwords: process.env.PAYROLL_PASSWORD_SIGN_IN !== "false",
  oidc: oidcFromEnv(process.env),
  secretsKey: kek,
  // Everyone who is paid signs in with the user role to read their own payslips, and nothing else.
  users: true,
  // Audit log (ADR 0013): every sign-in, failure and change to members and tokens.
  onEvent: (event) => log(event.type === "sign-in-failed" ? "warn" : "info", "auth", { event }),
});
let file: ReturnType<typeof watchConfig> | undefined;
const payroll = createPayroll(db, { publicUrl, keyring: createKeyring(kek), fileState: () => file?.state ?? null });
// The settings come from the file and only from it; a file with a mistake keeps the last good one in place.
file = watchConfig(configPath, (config, text) => payroll.setConfig(config, text), {
  onChange: (state) =>
    state.error
      ? log("warn", "settings file not applied: the last good version stays until it is fixed", { file: state.path, error: state.error })
      : log("info", "settings file applied", { file: state.path, warnings: state.warnings }),
});
// Without a file, Payroll starts with the sample rules, not checked, so a first look needs nothing written.
if (!payroll.config()) {
  payroll.setConfig(parseConfig(""), "");
  log("warn", "no settings file applied: using the sample rules, not checked, until it can be read", { file: configPath });
}
const products = parseProducts(process.env.OPENASY_PRODUCTS);
if (products.invalid.length) log("warn", "OPENASY_PRODUCTS: left out entries that are not id=https://address", { entries: products.invalid });
const server = createServer(
  createApp({
    db,
    payroll,
    exports: createExports(payroll),
    version,
    auth,
    webDir: !headless && existsSync(webDir) ? webDir : undefined,
    docsDir: existsSync(docsDir) ? docsDir : undefined,
    openapi,
    serveMetrics: metricsPort === undefined,
    products: products.products,
  }),
);
const metricsServer = metricsPort !== undefined ? createServer(createMetricsHandler(payroll, version)) : undefined;
metricsServer?.listen(metricsPort, () => log("info", "metrics on their own port", { port: metricsPort }));

server.listen(port, () => log("info", "payroll started", { version, port, db: dbPath, config: configPath, headless }));
if (!publicUrl.startsWith("https://") && !/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(publicUrl))
  log("warn", "PAYROLL_PUBLIC_URL is not https: browsers will not keep secure cookies or allow passkeys. Put it behind TLS (ADR 0026)", { url: publicUrl });
const setup = auth.setupLink();
// No default password (ADR 0013): the first person to open this link becomes the owner.
if (setup) log("info", "no owner yet: open this link once to create the owner account", { url: setup });

const timers: NodeJS.Timeout[] = [setInterval(() => auth.purge(), 5 * 60_000), setInterval(() => void payroll.tick(), 60_000)];
void payroll.tick();

function shutdown(signal: string) {
  log("info", "shutting down", { signal });
  for (const t of timers) clearInterval(t);
  file?.stop();
  metricsServer?.close();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
