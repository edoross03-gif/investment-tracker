// Storage and prices. Runs only on the server, which is this computer.
// Everything lives in one file, data/portfolio.json, which git ignores. The only thing that leaves
// the machine is the list of symbols to price (no quantities, no amounts).
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { detectSource, mergeStatements, type FxLookup, type Row } from "./parsers";
import {
  buildDashboard,
  priceKey,
  readUploads,
  type Dashboard,
  type Price,
  type Upload,
} from "./portfolio";

type Store = {
  version: 1;
  uploads: Upload[];
  prices: Record<string, Price>;
  pricesAt: string | null;
  manualPrices: Record<string, { eur: number; at: string }>;
  /** Coins whose extra arrivals from outside are trading profit. Missing in older files. */
  tradedOutside?: string[];
  /** Coin → time up to which what was sent outside was spent in trades. Missing in older files. */
  spentOutside?: Record<string, string>;
  /** Latest rates: units of a currency for 1 EUR. */
  fx: Record<string, number>;
  /** USD → EUR by day, for the days the statements cover. */
  usdEur: Record<string, number>;
};

const PRICES_FRESH_MS = 5 * 60_000;
const FALLBACK_USD_EUR = 0.92;

const dataDir = () => process.env.PORTFOLIO_DATA_DIR || path.resolve(process.cwd(), "..", "data");
const storeFile = () => path.join(dataDir(), "portfolio.json");

async function load(): Promise<Store> {
  let text: string;
  try {
    text = await readFile(storeFile(), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return {
      version: 1,
      uploads: [],
      prices: {},
      pricesAt: null,
      manualPrices: {},
      fx: {},
      usdEur: {},
    };
  }
  // A damaged file must stop here: carrying on with an empty portfolio would overwrite it.
  try {
    return JSON.parse(text) as Store;
  } catch {
    throw new Error(`${storeFile()} is damaged and cannot be read. Nothing was changed.`);
  }
}

// One change at a time, each on the latest version of the file, written whole or not at all.
let queue: Promise<unknown> = Promise.resolve();
function update(change: (s: Store) => void): Promise<Store> {
  const next = queue.then(async () => {
    const store = await load();
    change(store);
    await mkdir(dataDir(), { recursive: true });
    const tmp = `${storeFile()}.tmp`;
    await writeFile(tmp, JSON.stringify(store));
    await rename(tmp, storeFile());
    return store;
  });
  queue = next.catch(() => {});
  return next;
}

// ─── Statements ─────────────────────────────────────────────────────────────

export async function addStatement(fileName: string, rows: Row[]) {
  const source = detectSource(fileName, rows);
  let added = 0;
  await update((s) => {
    const before = s.uploads.filter((u) => u.source === source).map((u) => u.rows);
    added =
      mergeStatements(source, [...before, rows]).length - mergeStatements(source, before).length;
    if (added === 0) return;
    s.pricesAt = null; // it may bring holdings never priced before: look them up right away
    s.uploads.push({
      id: randomUUID(),
      source,
      fileName,
      uploadedAt: new Date().toISOString(),
      rows,
    });
  });
  return { source, added, skipped: rows.length - added };
}

export async function removeStatement(id: string) {
  await update((s) => {
    s.uploads = s.uploads.filter((u) => u.id !== id);
  });
}

export async function setManualPrice(type: string, ticker: string, eur: number | null) {
  await update((s) => {
    const key = priceKey(type, ticker);
    if (eur == null) delete s.manualPrices[key];
    else s.manualPrices[key] = { eur, at: new Date().toISOString() };
  });
}

export async function setTradedOutside(ticker: string, traded: boolean) {
  await update((s) => {
    const others = (s.tradedOutside ?? []).filter((t) => t !== ticker);
    s.tradedOutside = traded ? [...others, ticker] : others;
  });
}

/** Covers what the statements show so far: a later withdrawal has to be marked again. */
export async function setSpentOutside(ticker: string, spent: boolean) {
  await update((s) => {
    const marks = { ...s.spentOutside };
    delete marks[ticker];
    if (spent) {
      marks[ticker] = s.uploads
        .filter((u) => u.source === "crypto.com")
        .flatMap((u) => u.rows)
        .reduce((last, r) => (r["Timestamp (UTC)"] > last ? r["Timestamp (UTC)"] : last), "");
    }
    s.spentOutside = marks;
  });
}

// ─── Prices ─────────────────────────────────────────────────────────────────

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Runs `job` over the items, a few at a time. */
async function pool<T>(items: T[], size: number, job: (item: T) => Promise<void>) {
  const rest = [...items];
  const worker = async () => {
    for (let item = rest.shift(); item !== undefined; item = rest.shift()) await job(item);
  };
  await Promise.all(Array.from({ length: size }, worker));
}

// Symbols that are ambiguous on CoinGecko. Any other symbol resolves to its largest coin.
const COIN_IDS: Record<string, string> = {
  BTC: "bitcoin",
  ETH: "ethereum",
  CRO: "crypto-com-chain",
  SOL: "solana",
  ADA: "cardano",
  DOGE: "dogecoin",
  USDT: "tether",
  USDC: "usd-coin",
  LUNC: "terra-luna",
  LUNA2: "terra-luna-2",
  XRP: "ripple",
  DOT: "polkadot",
  LTC: "litecoin",
  UNI: "uniswap",
  MANA: "decentraland",
};

type Coin = {
  id: string;
  symbol: string;
  name: string;
  current_price: number | null;
  price_change_24h: number | null;
  market_cap_rank: number | null;
};

async function coinPrices(tickers: string[], at: string): Promise<Record<string, Price>> {
  const out: Record<string, Price> = {};
  const base = "https://api.coingecko.com/api/v3/coins/markets?vs_currency=eur&per_page=250";
  const put = (ticker: string, c: Coin | undefined) => {
    if (c?.current_price == null) return;
    out[priceKey("crypto", ticker)] = {
      eur: c.current_price,
      previousEur: c.price_change_24h == null ? null : c.current_price - c.price_change_24h,
      name: c.name,
      at,
    };
  };
  const known = tickers.filter((t) => COIN_IDS[t]);
  const others = tickers.filter((t) => !COIN_IDS[t]);
  if (known.length) {
    const coins = await getJson<Coin[]>(`${base}&ids=${known.map((t) => COIN_IDS[t]).join(",")}`);
    for (const t of known)
      put(
        t,
        coins.find((c) => c.id === COIN_IDS[t]),
      );
  }
  if (others.length) {
    const symbols = others.map((t) => encodeURIComponent(t.toLowerCase())).join(",");
    const coins = await getJson<Coin[]>(`${base}&symbols=${symbols}&include_tokens=top`);
    const rank = (c: Coin) => c.market_cap_rank ?? Infinity;
    for (const t of others) {
      put(
        t,
        coins.filter((c) => c.symbol === t.toLowerCase()).sort((a, b) => rank(a) - rank(b))[0],
      );
    }
  }
  return out;
}

async function sharePrice(
  ticker: string,
  fx: Record<string, number>,
  at: string,
): Promise<Price | null> {
  const json = await getJson<{
    chart: {
      result?: {
        meta: {
          regularMarketPrice?: number;
          chartPreviousClose?: number;
          currency?: string;
          longName?: string;
          shortName?: string;
        };
      }[];
    };
  }>(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=1d&interval=1d`,
  );
  const meta = json.chart.result?.[0]?.meta;
  if (meta?.regularMarketPrice == null || !meta.currency) return null;
  // London quotes in pence ("GBp").
  const pence = meta.currency === "GBp";
  const currency = pence ? "GBP" : meta.currency;
  const rate = currency === "EUR" ? 1 : fx[currency];
  if (!rate) return null;
  const eur = (v: number) => v / (pence ? 100 : 1) / rate;
  return {
    eur: eur(meta.regularMarketPrice),
    previousEur: meta.chartPreviousClose == null ? null : eur(meta.chartPreviousClose),
    name: meta.longName ?? meta.shortName ?? null,
    at,
  };
}

const GRAMS_PER_OUNCE = 31.1034768;
// Yahoo has metals as futures only, which run a little above the spot price. For gold a token backed
// by one ounce each (PAX Gold) stays closer to it.
const METAL_FUTURES: Record<string, string> = {
  Silver: "SI=F",
  Platinum: "PL=F",
  Palladium: "PA=F",
};

/** Price of one gram. */
async function metalPrice(
  metal: string,
  fx: Record<string, number>,
  at: string,
): Promise<Price | null> {
  let ounce: Price | null = null;
  if (metal === "Gold") {
    const [c] = await getJson<Coin[]>(
      "https://api.coingecko.com/api/v3/coins/markets?vs_currency=eur&ids=pax-gold",
    );
    if (c?.current_price != null) {
      const previous = c.price_change_24h == null ? null : c.current_price - c.price_change_24h;
      ounce = { eur: c.current_price, previousEur: previous, name: null, at };
    }
  } else if (METAL_FUTURES[metal]) {
    ounce = await sharePrice(METAL_FUTURES[metal], fx, at);
  }
  return (
    ounce && {
      eur: ounce.eur / GRAMS_PER_OUNCE,
      previousEur: ounce.previousEur == null ? null : ounce.previousEur / GRAMS_PER_OUNCE,
      name: "Priced per gram",
      at,
    }
  );
}

/** Fetches what it can. Anything that fails keeps its last known price, which carries its own date. */
async function refreshPrices(
  store: Store,
  wanted: { type: string; ticker: string }[],
): Promise<Store> {
  const at = new Date().toISOString();
  const found: Record<string, Price> = {};
  let fx = store.fx;
  try {
    fx = (
      await getJson<{ rates: Record<string, number> }>(
        "https://api.frankfurter.dev/v1/latest?base=EUR",
      )
    ).rates;
  } catch (e) {
    console.error("[prices] exchange rates:", (e as Error).message);
  }
  const coins = [...new Set(wanted.filter((w) => w.type === "crypto").map((w) => w.ticker))];
  const shares = wanted.filter((w) => ["stock", "etf", "metal"].includes(w.type));
  await Promise.all([
    coinPrices(coins, at)
      .then((p) => Object.assign(found, p))
      .catch((e: Error) => console.error("[prices] crypto:", e.message)),
    pool(shares, 6, async (w) => {
      try {
        const p = await (w.type === "metal" ? metalPrice : sharePrice)(w.ticker, fx, at);
        if (p) found[priceKey(w.type, w.ticker)] = p;
      } catch (e) {
        console.error(`[prices] ${w.ticker}:`, (e as Error).message);
      }
    }),
  ]);
  return update((s) => {
    Object.assign(s.prices, found);
    s.fx = fx;
    s.pricesAt = at;
  });
}

// ─── USD → EUR history (Crypto.com rows valued in USD) ──────────────────────

async function usdRates(store: Store): Promise<{ lookup: FxLookup; exact: boolean }> {
  const days = store.uploads
    .filter((u) => u.source === "crypto.com")
    .flatMap((u) => u.rows)
    .filter((r) => r["Native Currency"] !== "EUR")
    .map((r) => r["Timestamp (UTC)"].slice(0, 10))
    .sort();
  if (days.length === 0) return { lookup: () => FALLBACK_USD_EUR, exact: true };

  const first = days[0];
  const last = days[days.length - 1];
  let rates = store.usdEur;
  // Rates exist for business days only, so allow a few days' slack at both ends.
  const shift = (day: string, n: number) =>
    new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
  const have = Object.keys(rates).sort();
  if (!have.length || have[0] > first || have[have.length - 1] < shift(last, -5)) {
    try {
      const json = await getJson<{ rates: Record<string, { EUR: number }> }>(
        `https://api.frankfurter.dev/v1/${shift(first, -7)}..${last}?base=USD&symbols=EUR`,
      );
      const fresh = Object.fromEntries(Object.entries(json.rates).map(([d, r]) => [d, r.EUR]));
      rates = (await update((s) => void Object.assign(s.usdEur, fresh))).usdEur;
    } catch (e) {
      console.error("[rates] history:", (e as Error).message);
    }
  }
  const series = Object.entries(rates).sort(([a], [b]) => a.localeCompare(b));
  if (!series.length) return { lookup: () => FALLBACK_USD_EUR, exact: false };
  const covered = series[0][0] <= first && series[series.length - 1][0] >= shift(last, -5);
  return {
    exact: covered,
    lookup: (iso) => {
      // The last rate on or before the date.
      let rate = series[0][1];
      for (const [d, v] of series) {
        if (d > iso.slice(0, 10)) break;
        rate = v;
      }
      return rate;
    },
  };
}

// ─── Dashboard ──────────────────────────────────────────────────────────────

export async function loadDashboard(force: boolean): Promise<Dashboard> {
  let store = await load();
  const usd = await usdRates(store);
  const parsed = readUploads(store.uploads, usd.lookup, store.tradedOutside, store.spentOutside);
  const notes = usd.exact
    ? []
    : [
        "Crypto.com: past USD/EUR rates could not be loaded, so older amounts in USD are approximate.",
      ];

  const wanted = [
    ...parsed
      .flatMap((p) => p.positions)
      .map((p) => ({ type: p.asset_type as string, ticker: p.ticker })),
    ...parsed.flatMap((p) => p.movedOut).map((m) => ({ type: "crypto", ticker: m.ticker })),
  ];
  const age = store.pricesAt ? Date.now() - Date.parse(store.pricesAt) : Infinity;
  const missing = wanted.some(
    (w) => w.type !== "bond" && !store.prices[priceKey(w.type, w.ticker)],
  );
  // A coin or share nobody quotes stays missing: retry it at most once a minute.
  if (wanted.length && (force || age > PRICES_FRESH_MS || (missing && age > 60_000))) {
    store = await refreshPrices(store, wanted);
  }
  return buildDashboard({ ...store, parsed, notes });
}
