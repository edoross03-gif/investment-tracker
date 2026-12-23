import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, RefreshCw, TriangleAlert } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { ExportHelp, StatementDrop } from "@/components/statement-drop";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  getDashboard,
  savePrice,
  saveSpentOutside,
  saveTradedOutside,
} from "@/lib/api/portfolio.functions";
import { day, eur, pct, PLATFORM, qty, signedEur, time, tone, unitPrice } from "@/lib/format";
import type { RealizedEvent, RealizedKind, Source } from "@/lib/parsers";
import { byAsset, totals, type Dashboard, type Holding } from "@/lib/portfolio";
import { useDashboard } from "@/lib/use-dashboard";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/dashboard")({
  head: () => ({ meta: [{ title: "Dashboard · Portfolio" }] }),
  component: DashboardPage,
});

function DashboardPage() {
  const { data, error, isPending } = useDashboard();
  if (error && !data) {
    return (
      <p className="rounded-xl border border-border bg-card p-6 text-sm text-rose-400">
        {error.message}
      </p>
    );
  }
  if (isPending || !data)
    return <p className="text-sm text-muted-foreground">Loading your portfolio…</p>;
  if (data.uploads.length === 0) return <Welcome />;
  return <Portfolio data={data} />;
}

function Welcome() {
  return (
    <div className="mx-auto max-w-2xl space-y-8 py-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Add your statements to start</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          They stay in a file on this computer. Only the symbols you hold go out, to look up their
          prices.
        </p>
      </div>
      <StatementDrop />
      <ExportHelp />
    </div>
  );
}

function Portfolio({ data }: { data: Dashboard }) {
  const queryClient = useQueryClient();
  const [platform, setPlatform] = useState<Source | "all">("all");
  const [refreshing, setRefreshing] = useState(false);

  const holdings = useMemo(
    () => data.holdings.filter((h) => platform === "all" || h.platform === platform),
    [data, platform],
  );
  const realized = useMemo(
    () => data.realized.filter((r) => platform === "all" || r.platform === platform),
    [data, platform],
  );
  const t = useMemo(() => totals(holdings, realized), [holdings, realized]);
  const investments = holdings.filter((h) => h.type !== "cash");
  const platforms = [...new Set(data.uploads.map((u) => u.source))];
  const upTo = platforms.map((p) => ({
    platform: p,
    to: data.uploads
      .filter((u) => u.source === p)
      .map((u) => u.to)
      .sort()
      .at(-1)!,
  }));
  // Prices that the last refresh could not renew keep their old value: say which ones.
  const stale = investments.filter(
    (h) =>
      h.priceKind === "live" &&
      h.priceAt &&
      data.pricesAt &&
      Date.parse(data.pricesAt) - Date.parse(h.priceAt) > 3_600_000,
  );

  async function refresh() {
    setRefreshing(true);
    try {
      queryClient.setQueryData(["dashboard"], await getDashboard({ data: { force: true } }));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <TooltipProvider delayDuration={100}>
      <div className="space-y-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1" role="group" aria-label="Platform">
            {(["all", ...platforms] as const).map((p) => (
              <Button
                key={p}
                size="sm"
                variant={platform === p ? "secondary" : "ghost"}
                aria-pressed={platform === p}
                onClick={() => setPlatform(p)}
              >
                {p === "all" ? "Everything" : PLATFORM[p]}
              </Button>
            ))}
          </div>
          <div className="flex items-center gap-3 text-sm text-muted-foreground">
            {data.pricesAt && <span>Prices at {time(data.pricesAt)}</span>}
            <Button variant="outline" size="sm" onClick={refresh} disabled={refreshing}>
              <RefreshCw className={cn("mr-2 h-4 w-4", refreshing && "animate-spin")} aria-hidden />
              Refresh
            </Button>
          </div>
        </div>

        <section
          aria-label="Summary"
          className="grid gap-x-10 gap-y-6 lg:grid-cols-[auto_1fr] lg:items-end"
        >
          <div>
            <h1 className="text-sm text-muted-foreground">Total value</h1>
            <p className="mt-1 text-5xl font-semibold tracking-tight">{eur(t.value)}</p>
            <p className="mt-2 text-sm text-muted-foreground">
              <span className={tone(t.dayChange)}>
                {signedEur(t.dayChange)} ({pct(t.dayChangePct)})
              </span>{" "}
              over the last day
            </p>
          </div>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4 lg:justify-self-end">
            <Stat label="Paid for what you hold" value={eur(t.cost)} />
            <Stat
              label="Gain on what you hold"
              value={signedEur(t.gain)}
              note={pct(t.gainPct)}
              n={t.gain}
            />
            <Stat
              label="Already cashed in"
              value={signedEur(t.realized)}
              note="sales and income"
              n={t.realized}
            />
            <Stat label="Overall result" value={signedEur(t.totalReturn)} n={t.totalReturn} />
          </dl>
        </section>

        <Notices notes={data.notes} unpriced={t.unpriced} stale={stale} />

        <div className="grid gap-6 lg:grid-cols-2">
          <Panel title="Where the money is" note="Share of total value">
            <ValueBars holdings={byAsset(holdings)} total={t.value} />
          </Panel>
          <Panel title="Gain or loss on each holding" note="Current value minus what you paid">
            <GainBars holdings={byAsset(investments)} />
          </Panel>
        </div>

        <HoldingsTable holdings={holdings} total={t.value} />

        <div className="grid gap-6 lg:grid-cols-2">
          <CashedIn realized={realized} />
          {(platform === "all" || platform === "crypto.com") &&
            (data.movedOut.length > 0 || data.arrived.length > 0) && (
              <div className="min-w-0 space-y-6">
                {data.arrived.length > 0 && <Arrived rows={data.arrived} />}
                {data.movedOut.length > 0 && <MovedOut rows={data.movedOut} />}
              </div>
            )}
        </div>

        <p className="text-sm text-muted-foreground">
          Last transaction: {upTo.map((u) => `${day(u.to)} (${PLATFORM[u.platform]})`).join(", ")}.
          If you traded after your last export,{" "}
          <Link to="/upload" className="text-foreground underline underline-offset-4">
            add a newer one
          </Link>
          .
        </p>
      </div>
    </TooltipProvider>
  );
}

function Stat({
  label,
  value,
  note,
  n = null,
}: {
  label: string;
  value: string;
  note?: string;
  n?: number | null;
}) {
  return (
    <div>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className={cn("mt-1 text-xl font-semibold", tone(n))}>{value}</dd>
      {note && <dd className="text-sm text-muted-foreground">{note}</dd>}
    </div>
  );
}

function Panel({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl border border-border bg-card p-5">
      <h2 className="font-semibold tracking-tight">{title}</h2>
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Notices({
  notes,
  unpriced,
  stale,
}: {
  notes: string[];
  unpriced: Holding[];
  stale: Holding[];
}) {
  const all = [
    ...notes,
    ...(unpriced.length
      ? [
          `No price found for ${unpriced.map((h) => h.ticker).join(", ")}, so the totals leave ${unpriced.length > 1 ? "them" : "it"} out. Type a price in the table below to include ${unpriced.length > 1 ? "them" : "it"}.`,
        ]
      : []),
    ...(stale.length
      ? [
          `The last refresh could not update ${stale.map((h) => `${h.ticker} (price of ${day(h.priceAt!)})`).join(", ")}.`,
        ]
      : []),
  ];
  if (!all.length) return null;
  return (
    <ul className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
      {all.map((n) => (
        <li key={n} className="flex gap-2">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden />
          {n}
        </li>
      ))}
    </ul>
  );
}

// ─── Charts (one row per holding; the table below carries every figure) ─────

const MAX_BARS = 10;
const label = (h: Holding) => (h.type === "cash" ? `${h.ticker} cash` : h.ticker);

function BarRow({
  name,
  value,
  tip,
  children,
}: {
  name: string;
  value: string;
  tip: ReactNode;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          tabIndex={0}
          className="grid grid-cols-[5.5rem_1fr_5rem] items-center gap-3 rounded py-1.5 text-sm hover:bg-accent/40 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span className="truncate">{name}</span>
          {children}
          <span className="text-right tabular-nums text-muted-foreground">{value}</span>
        </div>
      </TooltipTrigger>
      <TooltipContent className="border border-border bg-popover text-popover-foreground">
        {tip}
      </TooltipContent>
    </Tooltip>
  );
}

function ValueBars({ holdings, total }: { holdings: Holding[]; total: number }) {
  const priced = holdings.filter((h) => (h.value ?? 0) > 0);
  // Folding a single leftover into "Other" would only hide its name.
  const cut = priced.length > MAX_BARS + 1 ? MAX_BARS : priced.length;
  const rest = priced.slice(cut);
  const rows = priced
    .slice(0, cut)
    .map((h) => ({ id: h.id, name: label(h), long: h.name ?? h.ticker, value: h.value! }));
  if (rest.length) {
    rows.push({
      id: "other",
      name: `${rest.length} others`,
      long: rest.map(label).join(", "),
      value: rest.reduce((s, h) => s + h.value!, 0),
    });
  }
  const max = Math.max(...rows.map((r) => r.value), 0);
  return (
    <div>
      {rows.map((r) => (
        <BarRow
          key={r.id}
          name={r.name}
          value={`${((r.value / total) * 100).toFixed(1)}%`}
          tip={
            <>
              {r.long}
              <br />
              {eur(r.value)}
            </>
          }
        >
          <span
            className="h-3 rounded-r bg-[#338ced]"
            style={{ width: `${(r.value / max) * 100}%` }}
          />
        </BarRow>
      ))}
    </div>
  );
}

function GainBars({ holdings }: { holdings: Holding[] }) {
  const sorted = holdings.filter((h) => h.gain != null).sort((a, b) => b.gain! - a.gain!);
  const max = Math.max(...sorted.map((h) => Math.abs(h.gain!)), 0.01);
  return (
    <div>
      {sorted.map((h) => {
        const up = h.gain! >= 0;
        const width = `${(Math.abs(h.gain!) / max) * 50}%`;
        return (
          <BarRow
            key={h.id}
            name={h.ticker}
            value={signedEur(h.gain!)}
            tip={
              <>
                {h.name ?? h.ticker}
                <br />
                {signedEur(h.gain!)}
                {h.cost > 0 && ` (${pct((h.gain! / h.cost) * 100)})`}
              </>
            }
          >
            <span className="relative h-3">
              <span className="absolute -inset-y-1.5 left-1/2 w-px bg-border" />
              <span
                className={cn(
                  "absolute inset-y-0",
                  up ? "left-1/2 rounded-r bg-[#338ced]" : "right-1/2 rounded-l bg-[#eb6263]",
                )}
                style={{ width }}
              />
            </span>
          </BarRow>
        );
      })}
    </div>
  );
}

// ─── Tables ─────────────────────────────────────────────────────────────────

const COLUMNS = [
  { key: "ticker", label: "Holding", get: (h: Holding) => h.ticker },
  { key: "quantity", label: "Quantity", get: (h: Holding) => h.quantity },
  {
    key: "avg",
    label: "Average cost",
    get: (h: Holding) => (h.type === "cash" ? null : h.cost / h.quantity),
  },
  { key: "price", label: "Price now", get: (h: Holding) => h.price },
  { key: "value", label: "Value", get: (h: Holding) => h.value },
  { key: "day", label: "Last day", get: (h: Holding) => h.dayChange },
  { key: "gain", label: "Gain", get: (h: Holding) => h.gain },
  {
    key: "gainPct",
    label: "Gain %",
    get: (h: Holding) => (h.gain != null && h.cost > 0 ? (h.gain / h.cost) * 100 : null),
  },
] as const;
type ColumnKey = (typeof COLUMNS)[number]["key"];

function HoldingsTable({ holdings, total }: { holdings: Holding[]; total: number }) {
  const [sort, setSort] = useState<{ key: ColumnKey; desc: boolean }>({ key: "value", desc: true });
  const rows = useMemo(() => {
    const get = COLUMNS.find((c) => c.key === sort.key)!.get;
    const dir = sort.desc ? -1 : 1;
    return [...holdings].sort((a, b) => {
      const x = get(a);
      const y = get(b);
      if (x == null || y == null) return x === y ? 0 : x == null ? 1 : -1; // blanks last either way
      return dir * (typeof x === "string" ? x.localeCompare(y as string) : x - (y as number));
    });
  }, [holdings, sort]);
  const cell = "text-right tabular-nums";
  return (
    <section>
      <h2 className="mb-3 font-semibold tracking-tight">Holdings</h2>
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              {COLUMNS.map((c) => {
                const active = sort.key === c.key;
                const Arrow = sort.desc ? ArrowDown : ArrowUp;
                return (
                  <TableHead
                    key={c.key}
                    className={c.key === "ticker" ? "" : "text-right"}
                    aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}
                  >
                    <button
                      type="button"
                      className={cn(
                        "inline-flex items-center gap-1 whitespace-nowrap hover:text-foreground",
                        active && "text-foreground",
                      )}
                      onClick={() =>
                        setSort({ key: c.key, desc: active ? !sort.desc : c.key !== "ticker" })
                      }
                    >
                      {c.label}
                      {active && <Arrow className="h-3 w-3" aria-hidden />}
                    </button>
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((h) => {
              const cash = h.type === "cash";
              const gainPct = h.gain != null && h.cost > 0 ? (h.gain / h.cost) * 100 : null;
              return (
                <TableRow key={h.id}>
                  <TableCell>
                    <div className="font-medium">{label(h)}</div>
                    <div className="max-w-52 truncate text-xs text-muted-foreground">
                      {[cash ? null : h.name, PLATFORM[h.platform]].filter(Boolean).join(" · ")}
                    </div>
                  </TableCell>
                  <TableCell className={cell}>
                    {cash ? "" : qty(h.quantity) + (h.type === "metal" ? " g" : "")}
                  </TableCell>
                  <TableCell className={cell}>
                    {cash ? "" : unitPrice(h.cost / h.quantity)}
                  </TableCell>
                  <TableCell className={cell}>
                    {cash ? (
                      ""
                    ) : h.priceKind === "live" ? (
                      unitPrice(h.price!)
                    ) : (
                      <ManualPrice holding={h} />
                    )}
                  </TableCell>
                  <TableCell className={cell}>
                    {h.value == null ? "" : eur(h.value)}
                    {h.value != null && total > 0 && (
                      <div className="text-xs text-muted-foreground">
                        {((h.value / total) * 100).toFixed(1)}%
                      </div>
                    )}
                  </TableCell>
                  <TableCell className={cn(cell, tone(h.dayChange))}>
                    {h.dayChange == null ? "" : signedEur(h.dayChange)}
                  </TableCell>
                  <TableCell className={cn(cell, tone(h.gain))}>
                    {h.gain == null ? "" : signedEur(h.gain)}
                  </TableCell>
                  <TableCell className={cn(cell, tone(h.gain))}>
                    {gainPct == null ? "" : pct(gainPct)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}

/** For what no feed quotes, bonds above all: the price is typed by hand. */
function ManualPrice({ holding }: { holding: Holding }) {
  const queryClient = useQueryClient();
  const [text, setText] = useState(holding.price == null ? "" : String(holding.price));
  async function save() {
    const value = text.trim() === "" ? null : Number(text.replace(",", "."));
    if (value === holding.price) return;
    if (value != null && !(value > 0))
      return void toast.error("Type a price above zero, in euros.");
    try {
      await savePrice({ data: { type: holding.type, ticker: holding.ticker, eur: value } });
      await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  return (
    <Input
      value={text}
      inputMode="decimal"
      placeholder="€ each"
      aria-label={`Price of one ${holding.ticker} in euros`}
      className="ml-auto h-8 w-24 text-right"
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
    />
  );
}

const KINDS: { kind: RealizedKind; label: string }[] = [
  { kind: "sale", label: "Sales" },
  { kind: "outside", label: "Traded outside" },
  { kind: "dividend", label: "Dividends" },
  { kind: "coupon", label: "Coupons" },
  { kind: "fee", label: "Fees" },
];
const sum = (rows: RealizedEvent[]) => rows.reduce((s, r) => s + r.eur, 0);

function CashedIn({ realized }: { realized: RealizedEvent[] }) {
  const years = [...new Set(realized.map((r) => r.date.slice(0, 4)))].sort().reverse();
  const kinds = KINDS.filter((k) => realized.some((r) => r.kind === k.kind));
  const [open, setOpen] = useState<string | null>(null);
  const cell = "text-right tabular-nums";
  return (
    <Panel
      title="Already cashed in"
      note="Profit on sales, and income, by year. Click a year for the detail."
    >
      {years.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing sold and no income yet.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Year</TableHead>
              {kinds.map((k) => (
                <TableHead key={k.kind} className="text-right">
                  {k.label}
                </TableHead>
              ))}
              <TableHead className="text-right">Total</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {years.flatMap((y) => {
              const rows = realized.filter((r) => r.date.startsWith(y));
              const tickers = [...new Set(rows.map((r) => r.ticker))]
                .map((name) => ({ name, rows: rows.filter((r) => r.ticker === name) }))
                .sort((a, b) => sum(b.rows) - sum(a.rows));
              const line = (key: string, head: ReactNode, set: RealizedEvent[], sub: boolean) => (
                <TableRow key={key} className={sub ? "text-muted-foreground" : "font-medium"}>
                  <TableCell className={sub ? "pl-6" : ""}>{head}</TableCell>
                  {kinds.map((k) => {
                    const v = set.filter((r) => r.kind === k.kind);
                    return (
                      <TableCell key={k.kind} className={cell}>
                        {v.length ? signedEur(sum(v)) : ""}
                      </TableCell>
                    );
                  })}
                  <TableCell className={cn(cell, tone(sum(set)))}>{signedEur(sum(set))}</TableCell>
                </TableRow>
              );
              return [
                line(
                  y,
                  <button
                    type="button"
                    className="underline decoration-dotted underline-offset-4"
                    aria-expanded={open === y}
                    onClick={() => setOpen(open === y ? null : y)}
                  >
                    {y}
                  </button>,
                  rows,
                  false,
                ),
                ...(open === y
                  ? tickers.map((x) => line(`${y}-${x.name}`, x.name, x.rows, true))
                  : []),
              ];
            })}
          </TableBody>
        </Table>
      )}
    </Panel>
  );
}

/** A yes/no the statements cannot answer. Saved at once, and the dashboard recalculated. */
function Choice({
  label,
  no,
  yes,
  value,
  save,
}: {
  label: string;
  no: string;
  yes: string;
  value: boolean;
  save: (value: boolean) => Promise<unknown>;
}) {
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  async function change(next: boolean) {
    setSaving(true);
    try {
      await save(next);
      await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <select
      aria-label={label}
      className="h-8 rounded-md border border-input bg-card px-2 text-sm"
      value={value ? "yes" : "no"}
      disabled={saving}
      onChange={(e) => change(e.target.value === "yes")}
    >
      <option value="no">{no}</option>
      <option value="yes">{yes}</option>
    </select>
  );
}

function Arrived({ rows }: { rows: Dashboard["arrived"] }) {
  const cell = "text-right tabular-nums";
  return (
    <Panel
      title="Arrived from an outside wallet"
      note="More than you had sent there. Say where the extra came from: trading profit counts in your result, the rest counts as bought at that day's price."
    >
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Coin</TableHead>
            <TableHead className="text-right">Extra</TableHead>
            <TableHead className="text-right">Worth on arrival</TableHead>
            <TableHead>Came from</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((a) => (
            <TableRow key={a.ticker}>
              <TableCell className="font-medium">{a.ticker}</TableCell>
              <TableCell className={cell}>{qty(a.quantity)}</TableCell>
              <TableCell className={cell}>{eur(a.value)}</TableCell>
              <TableCell>
                <Choice
                  label={`Where the extra ${a.ticker} came from`}
                  no="Bought or received"
                  yes="Trading profit"
                  value={a.traded}
                  save={(traded) => saveTradedOutside({ data: { ticker: a.ticker, traded } })}
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  );
}

function MovedOut({ rows }: { rows: Dashboard["movedOut"] }) {
  const cell = "text-right tabular-nums";
  return (
    <Panel
      title="Sent to an outside wallet"
      note="Left Crypto.com and did not come back. What you still have is not in the totals above. What you spent or lost trading counts as a cost."
    >
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Coin</TableHead>
            <TableHead className="text-right">Quantity</TableHead>
            <TableHead className="text-right">Cost</TableHead>
            <TableHead className="text-right">Worth today</TableHead>
            <TableHead>What happened</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((m) => (
            <TableRow key={`${m.ticker}-${m.spent}`}>
              <TableCell className="font-medium">{m.ticker}</TableCell>
              <TableCell className={cell}>{qty(m.quantity)}</TableCell>
              <TableCell className={cell}>{eur(m.cost)}</TableCell>
              <TableCell className={cell}>{m.value == null ? "" : eur(m.value)}</TableCell>
              <TableCell>
                <Choice
                  label={`What happened to the ${m.ticker} sent out`}
                  no="Still have it"
                  yes="Spent trading"
                  value={m.spent}
                  save={(spent) => saveSpentOutside({ data: { ticker: m.ticker, spent } })}
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  );
}
