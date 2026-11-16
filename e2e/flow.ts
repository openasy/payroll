// The steps of e2e/run.sh that use the API, as people would in a browser: owner, payroll (editor), an approver (admin)
// and an employee (user) sign in with their passwords and a second factor. A month is run from the fakes of HR, Time
// and Expenses, approved by someone other than who submitted it, paid, and read by the employee as a PDF.
import { createHmac } from "node:crypto";

const [setupLink, fakes] = process.argv.slice(2) as [string, string];
const base = new URL(setupLink).origin;
const PASSWORD = "correct horse battery";
const month = new Date().toISOString().slice(0, 7);
let failed = false;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed = true;
};

/** A browser: a cookie jar, the product's own origin. */
function browser() {
  const cookies = new Map<string, string>();
  const call = async (path: string, body?: unknown, method?: string) => {
    const res = await fetch(base + path, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: {
        origin: base,
        "user-agent": "Mozilla/5.0 (X11; Linux) Firefox/140.0",
        cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      cookies.set(pair!.slice(0, pair!.indexOf("=")), pair!.slice(pair!.indexOf("=") + 1));
    }
    const type = res.headers.get("content-type") ?? "";
    const data = type.includes("json") ? await res.json() : type.includes("pdf") ? Buffer.from(await res.arrayBuffer()) : await res.text();
    return { status: res.status, body: data as any, headers: res.headers };
  };
  return { call };
}

const totp = (secret: string) => {
  const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secret.replace(/=+$/, "")) bits += a.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const h = createHmac("sha1", key).update(msg).digest();
  return String((h.readUInt32BE(h[19]! & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
};
const addTotp = async (b: ReturnType<typeof browser>) => {
  const { body } = await b.call("/api/v1/auth/me/totp", {});
  await b.call("/api/v1/auth/me/totp/confirm", { code: totp(body.secret) });
};

const owner = browser();
await owner.call("/api/v1/auth/setup", {
  token: new URL(setupLink).searchParams.get("setup"),
  name: "Olivia Owner",
  email: "owner@example.com",
  password: PASSWORD,
});
await addTotp(owner);
const invite = async (name: string, email: string, role: string) => {
  const { body } = await owner.call("/api/v1/auth/members", { email, name, role });
  const b = browser();
  await b.call(`/api/v1/auth/links/${new URL(body.link).searchParams.get("link")}`, { password: PASSWORD });
  await addTotp(b);
  return b;
};
const fatma = await invite("Fatma Şen", "fatma@example.com", "editor");
const selin = await invite("Selin Aydın", "selin@example.com", "admin");
const ali = await invite("Ali Demir", "ali@example.com", "user");

const started = await fatma.call("/api/v1/runs", { month });
check(started.status === 201, `Fatma starts ${month} and it is calculated`);
check(started.body.people === 2 && started.body.sources?.hr?.state === "linked", "two people come from HR");
const aliSlip = started.body.slips?.find((s: { person: string }) => s.person === "e-ali");
check(!!aliSlip?.flags.some((f: { code: string }) => f.code === "overtime"), "Ali's overtime comes from Time");
check(started.body.totals?.expenses === 64000 && aliSlip?.paid === aliSlip?.net + 64000, "Ali's expenses are paid back with his pay");
check(started.body.checks?.errors === 0, "nothing stops the run");
check((await ali.call(`/api/v1/runs/${month}`)).status === 403, "Ali does not see the run");

check((await fatma.call(`/api/v1/runs/${month}/submit`, {})).body.state === "submitted", "Fatma submits it");
check((await fatma.call(`/api/v1/runs/${month}/approve`, {})).status === 403, "Fatma cannot approve what she submitted");
check((await selin.call(`/api/v1/runs/${month}/approve`, {})).body.state === "approved", "Selin approves it and it is locked");

const mine = await ali.call("/api/v1/me/payslips");
check(mine.body.payslips?.length === 1 && mine.body.payslips[0].month === month, "Ali sees his payslip");
const pdf = await ali.call(`/api/v1/me/payslips/${month}/pdf?lang=tr`);
check(pdf.status === 200 && Buffer.isBuffer(pdf.body) && pdf.body.subarray(0, 5).toString() === "%PDF-", "and downloads it as a PDF");
check((await ali.call(`/api/v1/runs/${month}/payslips/e-emily`)).status === 404, "but not Emily's");

const bank = await fatma.call(`/api/v1/runs/${month}/bank`);
check(bank.status === 200 && bank.body.includes("TR060006100519786457841327"), "Fatma takes the bank file");
const muhsgk = await fatma.call(`/api/v1/runs/${month}/exports/muhsgk`);
check(muhsgk.status === 200 && muhsgk.body.includes("12345678950;Ali;Demir"), "and the MUHSGK data for the accountant");

check((await fatma.call(`/api/v1/runs/${month}/paid`, { paidOn: `${month}-25` })).body.state === "paid", "Fatma marks it paid");
let marked = false;
for (let i = 0; i < 20 && !marked; i++) {
  const s = (await (await fetch(`${fakes}/state`)).json()) as { paid: Array<{ id: string; paidOn: string }> };
  marked = s.paid.some((p) => p.id === "batch-e2e" && p.paidOn === `${month}-25`);
  if (!marked) await new Promise((r) => setTimeout(r, 250));
}
check(marked, "Expenses is told its batch is paid");

const log = (await selin.call("/api/v1/access-log")).body.entries as Array<{ action: string; by: { name: string } }>;
check(
  log.some((e) => e.action === "bank-file" && e.by.name === "Fatma Şen") && log.some((e) => e.action === "run"),
  "the access log has who read the run and took the bank file",
);

process.exit(failed ? 1 : 0);
