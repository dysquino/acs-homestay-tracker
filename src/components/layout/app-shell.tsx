"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef, useState, type ComponentType, type ReactNode, type SVGProps } from "react";

import { Modal } from "@/components/ui/modal";
import { cn } from "@/lib/cn";
import { ACCOUNTS, useIdentity } from "@/lib/identity";
import { useStore } from "@/lib/store";
import { useActionItems } from "@/lib/use-action-items";
import {
  BankIcon,
  CalendarIcon,
  ChevronLeftIcon,
  DotsIcon,
  DownloadIcon,
  HomeIcon,
  KeyIcon,
  ReceiptIcon,
  SettingsIcon,
  SparklesIcon,
} from "@/components/ui/icons";
import packageJson from "../../../package.json";

const APP_VERSION = packageJson.version;

type NavItem = {
  href: string;
  label: string;
  short: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
};

/**
 * The nav destinations, in order.
 *
 * Settings is held separately rather than sitting at the end of this list,
 * because "last" is a rule rather than a position here: Reconciliation only
 * joins the desktop sidebar when the feature is switched on, and appending it
 * to `NAV` used to push it below Settings — the one item that should never
 * move. Assembling both bars through `buildNav` keeps Settings last no matter
 * what gets added to the middle later.
 */
const NAV: NavItem[] = [
  { href: "/", label: "Dashboard", short: "Home", icon: HomeIcon },
  { href: "/bookings", label: "Bookings", short: "Bookings", icon: CalendarIcon },
  { href: "/expenses", label: "Expenses", short: "Expenses", icon: ReceiptIcon },
  { href: "/cleaning", label: "Cleaning", short: "Cleaning", icon: SparklesIcon },
];

const DOOR_NAV: NavItem = { href: "/door-access", label: "Door Access", short: "Door Access", icon: KeyIcon };

const SETTINGS_NAV: NavItem = {
  href: "/payment-settings",
  label: "Settings",
  short: "Settings",
  icon: SettingsIcon,
};

/**
 * Reconciliation is separate from NAV because it only appears when the
 * feature is switched on (RECONCILIATION_ENABLED / the Payment Settings
 * toggle), and because the mobile tab bar is already at five entries —
 * §6.2 rules out squeezing a sixth full-width tab in without a usability
 * review. It gets a desktop sidebar item and a Dashboard link instead.
 *
 * Sits just above Settings, so it joins the sidebar as the last thing before
 * the one item that always stays put.
 */
const RECONCILIATION_NAV: NavItem = {
  href: "/reconciliation",
  label: "Reconciliation",
  short: "Reconcile",
  icon: BankIcon,
};

/**
 * Mobile's fifth cell. Stands in for the destinations that don't earn a
 * full-width tab on a phone — it opens a sheet rather than navigating.
 */
const MORE_NAV: NavItem = {
  href: "__more",
  label: "More",
  short: "More",
  icon: DotsIcon,
};

/** Both bars, Settings pinned last. Reconciliation is desktop-only. */
function buildNav(withReconciliation: boolean): NavItem[] {
  const middle = withReconciliation ? [...NAV, RECONCILIATION_NAV] : NAV;
  return [...middle, DOOR_NAV, SETTINGS_NAV];
}

function isActive(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname.startsWith(href);
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { bookingRequests, reconciliationEnabled } = useStore();
  const [moreOpen, setMoreOpen] = useState(false);
  // Guests' booking requests waiting for a reply — shown on the Bookings tab;
  // overdue action items — shown on the Dashboard / Home tab.
  const requests = bookingRequests.length;
  const overdue = useActionItems().filter((i) => i.urgency === "overdue").length;
  const counts: Record<string, { n: number; label: string }> = {
    "/": { n: overdue, label: `${overdue} overdue action item${overdue === 1 ? "" : "s"}` },
    "/bookings": { n: requests, label: `${requests} new booking request${requests === 1 ? "" : "s"}` },
  };
  const badge = (href: string) =>
    counts[href]?.n ? (
      <span
        aria-label={counts[href].label}
        className="ml-auto min-w-5 rounded-full bg-red-600 px-1.5 text-center text-[11px] leading-5 font-semibold text-white"
      >
        {counts[href].n}
      </span>
    ) : null;

  const desktopNav = buildNav(reconciliationEnabled);

  /**
   * Destinations behind the mobile "More" cell.
   *
   * A phone's tab bar can't grow to six without the cells getting narrow
   * enough that the longest label wraps, so rather than cramming every
   * destination in, Cleaning, optional Reconciliation and Settings live
   * behind one tap. Door Access has a permanent tab for frequent guest use.
   */
  const overflowItems = [
    ...NAV.filter(item => item.href === "/cleaning"),
    ...(reconciliationEnabled ? [RECONCILIATION_NAV] : []),
    SETTINGS_NAV,
  ];
  const mobileNav = [...NAV.filter(item => item.href !== "/cleaning"), DOOR_NAV, MORE_NAV];

  // Reconciliation is a focused workspace, not another tab: §10.1 asks for the
  // standard bottom navigation to be hidden while it's active, because the
  // control sheet sits where that bar would be and the two would collide. The
  // route carries its own back action and header instead.
  const focused = pathname.startsWith("/reconciliation");

  return (
    <div className="flex min-h-full flex-col lg:flex-row">
      {/* Desktop sidebar — sticky so navigation stays reachable while a
          long list (e.g. bookings) scrolls, instead of scrolling away
          with the page. */}
      <aside className="no-print hidden w-56 shrink-0 self-start rounded-3xl bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_rgba(15,23,42,0.06)] lg:sticky lg:top-4 lg:m-4 lg:mr-0 lg:flex lg:h-[calc(100vh-2rem)] lg:flex-col">
        <div className="px-5 py-5">
          <Brand />
        </div>
        <nav className="flex-1 space-y-1 px-3">
          {desktopNav.map((item) => {
            const active = isActive(pathname, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-2.5 rounded-full px-3.5 py-2.5 text-sm font-medium transition-colors",
                  active
                    ? "bg-brand-700 text-white shadow-sm"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900",
                )}
              >
                <item.icon className="h-4.5 w-4.5" />
                {item.label}
                {badge(item.href)}
              </Link>
            );
          })}
        </nav>
        <div className="px-3">
          <ExportMenu />
        </div>
        <div className="flex items-center justify-between gap-2 px-5 py-3">
          <IdentityPicker />
          <p className="text-xs text-slate-400">v{APP_VERSION}</p>
        </div>
      </aside>

      {/* Mobile top bar — sticky, like the bottom tabs, so the brand, export
          and who's-recording stay in reach while a long page scrolls. Its
          height is reserved as scroll padding in globals.css, so jumps to a
          spot on the page (e.g. pagination) don't land underneath it.
          On the focused reconciliation route the bottom tabs are gone, so a
          back action replaces the brand — §10.2 asks for an explicit way
          out of a route that is otherwise a dead end on a phone. */}
      <header className="no-print sticky top-0 z-30 flex items-center justify-between gap-3 bg-white px-4 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.06)] lg:hidden">
        {focused ? (
          <Link
            href="/"
            className="-ml-1 inline-flex items-center gap-1 rounded-md px-1 py-1.5 text-sm font-medium text-slate-700 hover:text-slate-900"
          >
            <ChevronLeftIcon className="h-5 w-5" />
            Back
          </Link>
        ) : (
          <Brand />
        )}
        <div className="flex items-center gap-1">
          <ExportMenu compact />
          <IdentityPicker />
        </div>
      </header>

      <main className={cn("min-w-0 flex-1", focused ? "pb-0" : "pb-20 lg:pb-0")}>
        <div className="mx-auto w-full max-w-[88rem] px-4 py-5 sm:px-6 sm:py-7">
          {children}
        </div>
      </main>

      {/* Mobile bottom tabs. Sized generously so tappability matches app nav
          expectations — bumped from 11px text + 20px icons to 12px + 24px
          after the home-screen icon felt undersized next to the rest of an
          app-style layout. Stays five cells wide; Door Access uses a slightly
          smaller non-wrapping label to fit a 320px phone. Suppressed on the focused reconciliation
          route, where the control sheet occupies the same space. */}
      {focused ? null : (
        <nav className="no-print fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 rounded-t-3xl bg-white pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_20px_rgba(15,23,42,0.08)] lg:hidden">
          {mobileNav.map((item) => {
            const isMore = item.href === "__more";
            const active = !isMore && isActive(pathname, item.href);

            // The overflow cell highlights whenever one of the destinations it
            // holds is the current page — otherwise Settings would look
            // unselected while you were standing on it.
            const holdsCurrent = isMore && overflowItems.some((o) => isActive(pathname, o.href));
            const selected = active || (holdsCurrent && !moreOpen);

            // One colour class, never both. `cn` is a plain join with no
            // tailwind-merge, so emitting `text-slate-500` alongside
            // `text-brand-700` would leave the winner up to the order Tailwind
            // happens to emit them in.
            const className = cn(
              "flex min-w-0 flex-col items-center gap-1 py-2.5 whitespace-nowrap font-medium",
              item.href === "/door-access" ? "text-[10px] min-[360px]:text-[11px] tracking-tight" : "text-xs",
              selected ? "text-brand-700" : "text-slate-500",
            );

            if (isMore) {
              return (
                <button
                  key={item.href}
                  type="button"
                  onClick={() => setMoreOpen(true)}
                  aria-haspopup="dialog"
                  aria-expanded={moreOpen}
                  className={className}
                >
                  <span className="relative">
                    <item.icon className="h-6 w-6" />
                  </span>
                  {item.short}
                </button>
              );
            }

            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={className}
              >
                <span className="relative">
                  <item.icon className="h-6 w-6" />
                  {badge(item.href) ? (
                    <span className="absolute -top-1.5 -right-2.5">{badge(item.href)}</span>
                  ) : null}
                </span>
                {item.short}
              </Link>
            );
          })}
        </nav>
      )}

      {/*
        The mobile overflow sheet. Rendered outside the `focused` guard above
        on purpose — it can only be opened from the tab bar, so it's never
        reachable on the reconciliation route anyway.
      */}
      <Modal open={moreOpen} onClose={() => setMoreOpen(false)} title="More">
        <ul className="space-y-1">
          {overflowItems.map((item) => (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={isActive(pathname, item.href) ? "page" : undefined}
                onClick={() => setMoreOpen(false)}
                className={cn(
                  "flex items-center gap-3 rounded-xl px-3 py-3 text-sm font-medium",
                  isActive(pathname, item.href)
                    ? "bg-brand-50 text-brand-700"
                    : "text-slate-700 hover:bg-slate-50",
                )}
              >
                <item.icon className="h-5 w-5 text-slate-400" />
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
      </Modal>
    </div>
  );
}

const EXPORTS: { table: string; label: string; needsReconciliation?: boolean }[] = [
  { table: "bookings", label: "Bookings" },
  { table: "expenses", label: "Expenses" },
  { table: "cleaning", label: "Cleaning" },
  { table: "blocked-dates", label: "Blocked dates" },
  // Only offered when the feature is on — otherwise it's a header-only file
  // that looks like data loss rather than an empty ledger.
  { table: "reconciliation", label: "Reconciliation", needsReconciliation: true },
];

/**
 * CSV backups of each table — a standalone copy, independent of this app
 * still running (the lesson from the database going unreachable for 11
 * days). Tucked into the sidebar / mobile top bar rather than a dashboard
 * panel, since it's an occasional chore. A native <details> keeps it
 * keyboard-accessible without custom menu logic. `compact` is the mobile
 * top bar's icon-only version, opening as a dropdown.
 */
function ExportMenu({ compact }: { compact?: boolean }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const { reconciliationEnabled } = useStore();
  const close = () => ref.current?.removeAttribute("open");
  const items = EXPORTS.filter(
    (e) => !("needsReconciliation" in e) || e.needsReconciliation !== true || reconciliationEnabled,
  );

  return (
    <details ref={ref} className={cn("group", compact && "relative")}>
      <summary
        aria-label={compact ? "Export data" : undefined}
        className={cn(
          "flex cursor-pointer list-none items-center gap-2.5 rounded-full text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 [&::-webkit-details-marker]:hidden",
          compact ? "h-10 w-10 justify-center" : "px-3.5 py-2.5",
        )}
      >
        <DownloadIcon className={compact ? "h-5 w-5" : "h-4.5 w-4.5"} />
        {compact ? null : "Export data"}
      </summary>
      <div
        className={cn(
          compact
            ? "absolute right-0 z-50 mt-1 w-56 rounded-2xl bg-white p-2 shadow-[0_8px_24px_rgba(15,23,42,0.16)]"
            : "pb-1 pl-9",
        )}
      >
        {compact ? (
          <p className="px-2 pt-1 pb-1.5 text-xs text-slate-500">Download a CSV backup</p>
        ) : null}
        {items.map((e) => (
          <a
            key={e.table}
            href={`/api/export/${e.table}`}
            download
            onClick={close}
            className="block rounded-lg px-2 py-1.5 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900 pointer-coarse:py-2.5"
          >
            {e.label} (.csv)
          </a>
        ))}
      </div>
    </details>
  );
}

/**
 * Who's using this browser — attribution only (see identity.tsx), not
 * access control. A plain <select> so it's keyboard- and screen-reader-
 * accessible without menu/click-outside logic, styled to sit quietly next
 * to the version tag rather than look like a form field.
 */
function IdentityPicker() {
  const { user, ready, setUser } = useIdentity();
  if (!ready) return null;

  return (
    <label className="flex min-w-0 items-center gap-1.5">
      <span className="sr-only">Recording changes as</span>
      <span
        aria-hidden="true"
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-100 text-[11px] font-semibold text-brand-800"
      >
        {user.name.charAt(0).toUpperCase()}
      </span>
      <select
        value={user.id}
        onChange={(e) => {
          const next = ACCOUNTS.find((a) => a.id === e.target.value);
          if (next) setUser(next);
        }}
        className="min-w-0 max-w-24 truncate rounded-md border-0 bg-transparent py-0.5 text-xs font-medium pointer-coarse:py-2 pointer-coarse:text-base text-slate-600 focus-visible:outline-2 focus-visible:outline-slate-400"
      >
        {ACCOUNTS.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function Brand() {
  return (
    <Link href="/" className="flex items-center gap-2">
      <Image
        src="/acshomestay_logo.jpg"
        alt="ACs Homestay"
        width={36}
        height={36}
        className="h-9 w-9 shrink-0 rounded-full"
      />
      <span className="text-sm leading-tight font-semibold text-slate-900">
        ACs Homestay
        <span className="block text-xs font-normal text-slate-500">
          Tracker
        </span>
      </span>
    </Link>
  );
}

/** Standard page heading used by every module page. */
export function PageHeader({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">{title}</h1>
        {description ? (
          <p className="mt-1 text-sm text-slate-500">{description}</p>
        ) : null}
      </div>
      {/* Allowed to shrink so its buttons wrap onto a new line on a phone —
          `shrink-0` kept a row of three buttons wider than the screen, which
          made the whole page scroll sideways. */}
      {/* Full width on a phone, so a set of HeaderActions can share the row. */}
      {action ? <div className="no-print w-full min-w-0 max-w-full sm:w-auto">{action}</div> : null}
    </div>
  );
}
