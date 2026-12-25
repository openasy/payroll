import {
  AppShell,
  BrandProvider,
  Button,
  Callout,
  EmptyState,
  navigate,
  PageHeader,
  PRODUCT_IDS,
  toLocale,
  usePath,
  useLocalePreference,
  useThemePreference,
  type ProductId,
} from "@openasy/ui";
import {
  AccountSettings,
  AuditLog,
  AuthGate,
  BackupsSettings,
  MembersSettings,
  SignInSettings,
  TokensSettings,
  useAccountMenu,
  useAuth,
  useInstallBrand,
} from "@openasy/auth/react";
import colophon from "virtual:openasy-colophon";
import {
  Banknote,
  ChartColumn,
  DatabaseBackup,
  FileText,
  KeyRound,
  ListPlus,
  LogIn,
  LogOut,
  Plug,
  ScrollText,
  Settings as SettingsIcon,
  UserRound,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Me, ProductLink, Run, Settings, Summary } from "./api.ts";
import { monthName, useApi, type Call } from "./common.tsx";
import { useT, setViewerLocale } from "./i18n.ts";
import { LinesPage } from "./lines.tsx";
import { IntegrationsPage, SettingsFilePage } from "./pages.tsx";
import { MinePage, PayslipPage } from "./payslip.tsx";
import { ReportsPage } from "./reports.tsx";
import { RunPage, RunsPage } from "./runs.tsx";

const PAGES = ["runs", "mine", "lines", "reports", "integrations", "settings", "account", "members", "signin", "tokens", "audit-log", "backups"] as const;
type Page = (typeof PAGES)[number];
type Route = { page: Page } | { page: "run"; month: string } | { page: "slip"; month: string; person: string } | { page: "my"; month: string };
/** The first path segments that are pages of this UI, for followLinks. */
export const PATHS = [...PAGES];
/** Pages for viewers and above: finance, and whoever checks pay. */
const FINANCE: readonly Page[] = ["runs", "lines", "reports", "integrations", "settings"];

function parseRoute(path: string, finance: boolean): Route {
  const [page, a, b] = path
    .replace(/^\//, "")
    .split("/")
    .map((x) => decodeURIComponent(x));
  if (page === "runs" && a && b) return { page: "slip", month: a, person: b };
  if (page === "runs" && a) return { page: "run", month: a };
  if (page === "mine" && a) return { page: "my", month: a };
  if ((PAGES as readonly string[]).includes(page ?? "")) return { page: page as Page };
  return { page: finance ? "runs" : "mine" };
}

export interface Ctx {
  call: Call;
  me: Me;
  summary: Summary | undefined;
  /** The settings file as applied: for viewers and above only. */
  settings: Settings | null;
  /** Counts in the menu may have changed. */
  onChanged: () => void;
}

/** Account, Members, Sign-in and API tokens: the screens come from @openasy/auth. */
function AuthSettingsPage({ page }: { page: "account" | "members" | "signin" | "tokens" | "audit-log" | "backups" }) {
  const t = useT();
  const { signOut, can } = useAuth();
  if (page !== "account" && !can("admin")) return <EmptyState title={t("auth.adminsOnly")}>{t("auth.askAnAdmin")}</EmptyState>;
  return (
    <>
      <PageHeader
        title={t(`auth.${page}`)}
        description={t(`auth.${page}Detail`)}
        actions={
          page === "account" && (
            <Button icon={<LogOut />} onClick={() => void signOut()}>
              {t("auth.signOut")}
            </Button>
          )
        }
      />
      {page === "account" ? (
        <AccountSettings />
      ) : page === "members" ? (
        <MembersSettings />
      ) : page === "signin" ? (
        <SignInSettings />
      ) : page === "tokens" ? (
        <TokensSettings />
      ) : page === "audit-log" ? (
        <AuditLog />
      ) : (
        <BackupsSettings />
      )}
    </>
  );
}

function Product() {
  const msg = useT();
  const [theme, setTheme] = useThemePreference();
  const [, setLocale] = useLocalePreference();
  const { me: auth, can } = useAuth();
  const account = useAccountMenu();
  const finance = can("viewer");
  const route = parseRoute(usePath(), finance);
  const [me, setMe] = useState<Me>();
  const [summary, setSummary] = useState<Summary>();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [products, setProducts] = useState<Array<ProductLink & { id: ProductId }>>([]);
  const call = useApi();

  useEffect(() => {
    void call<{ products: ProductLink[] }>("/api/v1/products").then(
      (r) =>
        setProducts(r.products.filter((p): p is ProductLink & { id: ProductId } => p.id !== "payroll" && (PRODUCT_IDS as readonly string[]).includes(p.id))),
      () => {},
    );
  }, [call]);

  const reload = useCallback(() => {
    void call<Me>("/api/v1/me").then(setMe, () => {});
    void call<Summary>("/api/v1/summary").then(setSummary, () => {});
    if (finance) void call<Settings>("/api/v1/settings").then(setSettings, () => {});
  }, [call, finance]);
  useEffect(() => {
    reload();
    const timer = setInterval(reload, 60_000);
    return () => clearInterval(timer);
  }, [reload]);

  // The search window (Cmd+K) finds runs by month for finance.
  const onSearch = useMemo(
    () =>
      finance
        ? async (q: string, signal: AbortSignal) => {
            const r = await call<{ runs: Run[] }>("/api/v1/runs", { signal });
            const s = q.toLocaleLowerCase();
            return r.runs
              .filter((x) => x.month.includes(s) || monthName(x.month).toLocaleLowerCase().includes(s))
              .slice(0, 8)
              .map((x) => ({
                id: x.id,
                label: monthName(x.month),
                detail: msg(`state.${x.state}`),
                kind: msg("search.run"),
                icon: Banknote,
                href: `/runs/${x.month}`,
              }));
          }
        : undefined,
    [call, msg, finance],
  );

  const f = summary?.finance;
  const nav = [
    ...(finance
      ? [
          { id: "runs", label: msg("nav.runs"), icon: Banknote, count: f?.toApprove || f?.runs.draft || undefined },
          { id: "lines", label: msg("nav.lines"), icon: ListPlus, count: f?.openLines || undefined },
          { id: "reports", label: msg("nav.reports"), icon: ChartColumn },
        ]
      : []),
    { id: "mine", label: msg("nav.mine"), icon: FileText, count: summary?.payslips || undefined },
  ];
  const footerNav = [
    ...(finance
      ? [
          { id: "integrations", label: msg("nav.integrations"), icon: Plug },
          { id: "settings", label: msg("nav.settings"), icon: SettingsIcon },
        ]
      : []),
    ...(can("admin")
      ? [
          { id: "members", label: msg("nav.members"), icon: Users },
          { id: "signin", label: msg("nav.signIn"), icon: LogIn },
          { id: "tokens", label: msg("nav.apiTokens"), icon: KeyRound },
          { id: "audit-log", label: msg("nav.auditLog"), icon: ScrollText },
          { id: "backups", label: msg("nav.backups"), icon: DatabaseBackup },
        ]
      : []),
    { id: "account", label: msg("nav.account"), icon: UserRound },
  ];
  const active = route.page === "run" || route.page === "slip" ? "runs" : route.page === "my" ? "mine" : route.page;
  const roleName = msg(`roles.${(["owner", "admin", "editor", "viewer", "user"].includes(auth.user.role) ? auth.user.role : "user") as "user"}`);
  const ctx = me && { call, me, summary, settings, onChanged: reload };
  const financeOnly = (route.page === "run" || route.page === "slip" || FINANCE.includes(route.page as Page)) && !finance;

  return (
    <AppShell
      product="payroll"
      onSearch={onSearch}
      about={colophon}
      nav={nav}
      activeNav={active}
      onNavigate={(id) => navigate(`/${id}`)}
      connectedProducts={products.map((p) => p.id)}
      onSwitchProduct={(id) => {
        const to = products.find((p) => p.id === id);
        if (to) window.location.assign(to.url);
      }}
      footerNav={account.settings(footerNav)}
      user={{ name: auth.user.name, role: roleName, ...account.user }}
      theme={theme}
      onThemeChange={setTheme}
      onLanguageChange={(code) => setLocale(toLocale(code))}
    >
      {settings?.file?.error && route.page !== "settings" && (
        <Callout tone="danger" title={msg("file.notApplied")} className="mb-2.5">
          {settings.file.error}
        </Callout>
      )}
      {route.page === "account" ||
      route.page === "members" ||
      route.page === "signin" ||
      route.page === "tokens" ||
      route.page === "audit-log" ||
      route.page === "backups" ? (
        <AuthSettingsPage page={route.page} />
      ) : financeOnly ? (
        <EmptyState title={msg("auth.financeOnly")}>{msg("auth.financeOnlyDetail")}</EmptyState>
      ) : !ctx ? (
        <PageHeader title={msg("loading")} />
      ) : route.page === "run" ? (
        <RunPage key={route.month} {...ctx} month={route.month} />
      ) : route.page === "slip" ? (
        <PayslipPage key={`${route.month}/${route.person}`} {...ctx} month={route.month} person={route.person} />
      ) : route.page === "my" ? (
        <PayslipPage key={`mine/${route.month}`} {...ctx} month={route.month} person={null} />
      ) : route.page === "runs" ? (
        <RunsPage {...ctx} />
      ) : route.page === "lines" ? (
        <LinesPage {...ctx} />
      ) : route.page === "reports" ? (
        <ReportsPage {...ctx} />
      ) : route.page === "integrations" ? (
        <IntegrationsPage {...ctx} />
      ) : route.page === "settings" ? (
        ctx.settings ? (
          <SettingsFilePage {...ctx} settings={ctx.settings} />
        ) : (
          <PageHeader title={msg("loading")} />
        )
      ) : (
        <MinePage {...ctx} />
      )}
    </AppShell>
  );
}

export function App() {
  const installBrand = useInstallBrand();
  const [theme] = useThemePreference();
  const [locale] = useLocalePreference();
  setViewerLocale(locale);
  return (
    // The install's brand from config/brand.env (ADR 0053); OpenAsy's own look where it sets none.
    <BrandProvider theme={theme} locale={locale} brand={{ name: "OpenAsy", organization: undefined, ...installBrand }} className="min-h-screen">
      <AuthGate product="OpenAsy Payroll">
        <Product />
      </AuthGate>
    </BrandProvider>
  );
}

export type { Call };
