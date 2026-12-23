// The portfolio model: statements + prices → everything the dashboard shows. Pure, no I/O.
import {
  DATE_COLUMN,
  mergeStatements,
  parseBitpanda,
  parseCryptoCom,
  parseRevolut,
  parseYoung,
  type AssetType,
  type FxLookup,
  type ParseResult,
  type RealizedEvent,
  type Row,
  type Source,
} from "./parsers.ts";

export type Upload = {
  id: string;
  source: Source;
  fileName: string;
  uploadedAt: string;
  rows: Row[];
};

export type Price = {
  eur: number;
  /** Price at the previous close (shares) or 24 hours ago (crypto), in EUR. */
  previousEur: number | null;
  name: string | null;
  at: string;
};

export type Holding = {
  id: string;
  ticker: string;
  name: string | null;
  platform: Source;
  type: AssetType | "cash";
  quantity: number;
  cost: number;
  price: number | null;
  priceAt: string | null;
  priceKind: "live" | "manual" | "none";
  value: number | null;
  gain: number | null;
  dayChange: number | null;
};

export type UploadInfo = {
  id: string;
  source: Source;
  fileName: string;
  uploadedAt: string;
  rows: number;
  from: string;
  to: string;
};

export type Dashboard = {
  holdings: Holding[];
  realized: RealizedEvent[];
  movedOut: {
    ticker: string;
    quantity: number;
    cost: number;
    value: number | null;
    spent: boolean;
  }[];
  /** Coins that came from outside beyond what was sent there. `traded`: counted as profit. */
  arrived: { ticker: string; quantity: number; value: number; traded: boolean }[];
  uploads: UploadInfo[];
  notes: string[];
  pricesAt: string | null;
};

export const priceKey = (type: string, ticker: string) => `${type}:${ticker}`;

export function readUploads(
  uploads: Upload[],
  usdToEur: FxLookup,
  tradedOutside: string[] = [],
  spentOutside: Record<string, string> = {},
): ParseResult[] {
  const rowsOf = (s: Source) =>
    mergeStatements(
      s,
      uploads.filter((u) => u.source === s).map((u) => u.rows),
    );
  const revolut = rowsOf("revolut");
  const crypto = rowsOf("crypto.com");
  const bitpanda = rowsOf("bitpanda");
  const young = rowsOf("young");
  return [
    ...(revolut.length ? [parseRevolut(revolut)] : []),
    ...(crypto.length ? [parseCryptoCom(crypto, usdToEur, tradedOutside, spentOutside)] : []),
    ...(bitpanda.length ? [parseBitpanda(bitpanda)] : []),
    ...(young.length ? [parseYoung(young)] : []),
  ];
}

export function uploadInfo(u: Upload): UploadInfo {
  const days = u.rows.map((r) => r[DATE_COLUMN[u.source]].slice(0, 10)).sort();
  const { rows, ...rest } = u;
  return { ...rest, rows: rows.length, from: days[0], to: days[days.length - 1] };
}

export type Coverage = {
  source: Source;
  from: string;
  to: string;
  /** Stretches between two files in which neither has a transaction. */
  gaps: { from: string; to: string }[];
};

/**
 * What the files of each platform cover together. Exports are limited in length (Crypto.com: 3 years),
 * so a history comes in pieces, and a piece forgotten in the middle would otherwise go unnoticed.
 */
export function coverage(uploads: UploadInfo[]): Coverage[] {
  const sources = [...new Set(uploads.map((u) => u.source))];
  return sources.map((source) => {
    const files = uploads
      .filter((u) => u.source === source)
      .sort((a, b) => a.from.localeCompare(b.from));
    const gaps: Coverage["gaps"] = [];
    let to = files[0].to;
    for (const f of files.slice(1)) {
      if (Date.parse(f.from) - Date.parse(to) > 7 * 86_400_000) gaps.push({ from: to, to: f.from });
      if (f.to > to) to = f.to;
    }
    return { source, from: files[0].from, to, gaps };
  });
}

export function buildDashboard(input: {
  uploads: Upload[];
  parsed: ParseResult[];
  prices: Record<string, Price>;
  manualPrices: Record<string, { eur: number; at: string }>;
  tradedOutside?: string[];
  /** Units of a currency for 1 EUR. */
  fx: Record<string, number>;
  notes: string[];
  pricesAt: string | null;
}): Dashboard {
  const { parsed, prices, manualPrices, fx } = input;
  const holdings: Holding[] = [];

  for (const p of parsed.flatMap((x) => x.positions)) {
    const key = priceKey(p.asset_type, p.ticker);
    const live = prices[key];
    const manual = manualPrices[key];
    const price = live?.eur ?? manual?.eur ?? null;
    const value = price == null ? null : price * p.quantity;
    holdings.push({
      id: `${p.platform}:${key}`,
      ticker: p.ticker,
      name: live?.name ?? null,
      platform: p.platform,
      type: p.asset_type,
      quantity: p.quantity,
      cost: p.cost_eur,
      price,
      priceAt: live?.at ?? manual?.at ?? null,
      priceKind: live ? "live" : manual ? "manual" : "none",
      value,
      gain: value == null ? null : value - p.cost_eur,
      dayChange: live?.previousEur != null ? (live.eur - live.previousEur) * p.quantity : null,
    });
  }

  for (const c of parsed.flatMap((x) => x.cash)) {
    const rate = c.currency === "EUR" ? 1 : fx[c.currency];
    const value = rate ? c.amount / rate : null;
    holdings.push({
      id: `${c.platform}:cash:${c.currency}`,
      ticker: c.currency,
      name: "Cash",
      platform: c.platform,
      type: "cash",
      quantity: c.amount,
      cost: value ?? 0,
      price: rate ? 1 / rate : null,
      priceAt: input.pricesAt,
      priceKind: rate ? "live" : "none",
      value,
      gain: null,
      dayChange: null,
    });
  }

  return {
    holdings: holdings.sort((a, b) => (b.value ?? -1) - (a.value ?? -1)),
    realized: parsed.flatMap((x) => x.realized),
    movedOut: parsed
      .flatMap((x) => x.movedOut)
      .map((m) => {
        const price = prices[priceKey("crypto", m.ticker)];
        return {
          ticker: m.ticker,
          quantity: m.quantity,
          cost: m.cost_eur,
          value: price && !m.spent ? price.eur * m.quantity : null,
          spent: m.spent,
        };
      }),
    // Below a euro it is dust: not worth a question.
    arrived: parsed
      .flatMap((x) => x.arrived)
      .filter((a) => a.value_eur >= 1)
      .map((a) => ({
        ticker: a.ticker,
        quantity: a.quantity,
        value: a.value_eur,
        traded: input.tradedOutside?.includes(a.ticker) ?? false,
      }))
      .sort((a, b) => b.value - a.value),
    uploads: input.uploads.map(uploadInfo).sort((a, b) => b.to.localeCompare(a.to)),
    notes: [...parsed.flatMap((x) => x.notes), ...input.notes],
    pricesAt: input.pricesAt,
  };
}

/** One entry per asset, for the charts: the same coin on two platforms is one bar. */
export function byAsset(holdings: Holding[]): Holding[] {
  const plus = (a: number | null, b: number | null) =>
    a == null && b == null ? null : (a ?? 0) + (b ?? 0);
  const merged = new Map<string, Holding>();
  for (const h of holdings) {
    const key = priceKey(h.type, h.ticker);
    const m = merged.get(key);
    merged.set(
      key,
      m
        ? {
            ...m,
            quantity: m.quantity + h.quantity,
            cost: m.cost + h.cost,
            value: plus(m.value, h.value),
            gain: plus(m.gain, h.gain),
            dayChange: plus(m.dayChange, h.dayChange),
          }
        : h,
    );
  }
  return [...merged.values()].sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
}

export type Totals = {
  value: number;
  cost: number;
  cash: number;
  gain: number;
  gainPct: number;
  dayChange: number;
  dayChangePct: number;
  realized: number;
  totalReturn: number;
  unpriced: Holding[];
};

/** Sums for a set of holdings. Those without a price are left out of every sum and listed. */
export function totals(holdings: Holding[], realized: RealizedEvent[]): Totals {
  const t = { value: 0, cost: 0, cash: 0, gain: 0, dayChange: 0 };
  const unpriced: Holding[] = [];
  for (const h of holdings) {
    if (h.value == null) {
      unpriced.push(h);
      continue;
    }
    t.value += h.value;
    if (h.type === "cash") {
      t.cash += h.value;
      continue;
    }
    t.cost += h.cost;
    t.gain += h.gain ?? 0;
    t.dayChange += h.dayChange ?? 0;
  }
  const booked = realized.reduce((s, r) => s + r.eur, 0);
  const before = t.value - t.dayChange;
  return {
    ...t,
    gainPct: t.cost > 0 ? (t.gain / t.cost) * 100 : 0,
    dayChangePct: before > 0 ? (t.dayChange / before) * 100 : 0,
    realized: booked,
    totalReturn: t.gain + booked,
    unpriced,
  };
}
