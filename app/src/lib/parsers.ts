// Statement parsers: Revolut trading account, Crypto.com app, Bitpanda, Young Platform.
// Pure functions, no I/O: tested in tests/parsers.test.ts.

export type Source = "revolut" | "crypto.com" | "bitpanda" | "young";
/** Metals are held and priced in grams. */
export type AssetType = "crypto" | "stock" | "etf" | "bond" | "metal";
export type Row = Record<string, string>;

export type ParsedPosition = {
  ticker: string;
  platform: Source;
  asset_type: AssetType;
  quantity: number;
  /** Total cost of what is still held, in EUR. */
  cost_eur: number;
};

export type RealizedKind = "sale" | "outside" | "dividend" | "coupon" | "fee";

export type RealizedEvent = {
  date: string;
  ticker: string;
  platform: Source;
  kind: RealizedKind;
  eur: number;
};

export type ParseResult = {
  positions: ParsedPosition[];
  realized: RealizedEvent[];
  /** Coins withdrawn to a wallet outside the platform and not (yet) sent back. `spent`: used up in
   *  trades out there, so their cost is booked against the profit. */
  movedOut: { ticker: string; quantity: number; cost_eur: number; spent: boolean }[];
  /** Coins that arrived from an outside wallet beyond what had been sent there, valued on arrival. */
  arrived: { ticker: string; quantity: number; value_eur: number }[];
  /** Uninvested cash on the platform, per currency. */
  cash: { platform: Source; currency: string; amount: number }[];
  /** Things the user should know about this parse (gaps in the history, approximations). */
  notes: string[];
};

/** USD → EUR rate for a date (ISO string, the first 10 characters are used). */
export type FxLookup = (isoDate: string) => number;

const EPS = 1e-9;
const num = (s: unknown) => parseFloat(String(s ?? "").replace(/,/g, ""));

const SYMBOLS: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP" };

/** "USD 1,234.50", "EUR -14.63", "-$5.20" → currency and signed value. */
export function parseAmount(s: unknown): { currency: string | null; value: number } | null {
  const text = String(s ?? "").replace(/,/g, "");
  const digits = text.match(/\d+(\.\d+)?|\.\d+/);
  if (!digits) return null;
  const code = text.match(/[A-Z]{3}/)?.[0] ?? SYMBOLS[text.match(/[$€£]/)?.[0] ?? ""] ?? null;
  const negative = text.slice(0, digits.index).includes("-");
  return { currency: code, value: parseFloat(digits[0]) * (negative ? -1 : 1) };
}

export function isISIN(t: string): boolean {
  return /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(t);
}

/** Oldest first. Rows of the same instant: what comes in before what goes out. */
function chronological(rows: Row[], dateCol: string, isOutflow: (r: Row) => boolean): Row[] {
  return rows
    .map((r) => ({ r, t: new Date(r[dateCol]).getTime(), out: isOutflow(r) ? 1 : 0 }))
    .sort((a, b) => a.t - b.t || a.out - b.out)
    .map((x) => x.r);
}

type Lot = { qty: number; cost: number };

/** Takes `out` units from a lot at average cost. `missing` is what the history cannot explain. */
function takeOut(p: Lot, out: number): { cost: number; missing: number } {
  const avg = p.qty > EPS ? p.cost / p.qty : 0;
  const known = Math.min(out, Math.max(p.qty, 0));
  p.qty -= known;
  p.cost = p.qty > EPS ? avg * p.qty : 0;
  if (p.qty <= EPS) p.qty = 0;
  return { cost: avg * known, missing: out - known };
}

function incompleteNote(platform: string, tickers: string[]): string {
  return (
    `${platform}: more ${tickers.join(", ")} went out than the statements show coming in, so its ` +
    `figures are not reliable. Add the older statements, back to the first one.`
  );
}

// ─── Revolut ────────────────────────────────────────────────────────────────

export function parseRevolut(rows: Row[]): ParseResult {
  // Revolut lists European shares under their local symbol (DHL, NESR) and trades them in EUR.
  // The price feed needs the exchange suffix: without it the bare symbol can be a different
  // company altogether (NESR alone is a US-listed oil-services firm, not Nestlé).
  const eurTickers = new Set(
    rows.filter((r) => r.Ticker && r.Currency === "EUR").map((r) => r.Ticker),
  );
  const symbol = (t: string) =>
    eurTickers.has(t) && !isISIN(t) && !t.includes(".") ? `${t}.DE` : t;

  const lots: Record<string, Lot> = {};
  const cash: Record<string, number> = {};
  const realized: RealizedEvent[] = [];
  const short = new Set<string>();
  const ignored = new Set<string>();

  const isOut = (r: Row) => /^(SELL|BOND REDEMPTION)/.test(r.Type);
  for (const r of chronological(rows, "Date", isOut)) {
    const type = r.Type;
    const total = parseAmount(r["Total Amount"]);
    const value = total?.value ?? 0;
    const currency = total?.currency ?? r.Currency ?? "USD";
    const eur = value / (num(r["FX Rate"]) || 1);
    const qty = num(r.Quantity) || 0;
    const tk = r.Ticker ? symbol(r.Ticker) : "";
    const lot = () => (lots[tk] ??= { qty: 0, cost: 0 });
    const addCash = (v: number) => (cash[currency] = (cash[currency] ?? 0) + v);
    const book = (kind: RealizedKind, amount: number) =>
      realized.push({
        date: r.Date.slice(0, 10),
        ticker: tk || "Account",
        platform: "revolut",
        kind,
        eur: amount,
      });

    if (/^BUY/.test(type) && tk) {
      lot().qty += qty;
      lot().cost += Math.abs(eur);
      addCash(-Math.abs(value));
    } else if (isOut(r) && tk) {
      // A redeemed bond leaves the account like a sale at its redemption value.
      const { cost, missing } = takeOut(lot(), qty);
      if (missing > 1e-6) short.add(tk);
      // Units without a known purchase are left out: counting them as pure profit would be wrong.
      const share = qty > 0 ? (qty - missing) / qty : 0;
      book("sale", Math.abs(eur) * share - cost);
      addCash(Math.abs(value));
    } else if (type === "STOCK SPLIT" && tk) {
      lot().qty += qty;
    } else if (/^DIVIDEND/.test(type)) {
      book("dividend", eur);
      addCash(value);
    } else if (type === "BOND COUPON") {
      book("coupon", eur);
      addCash(value);
    } else if (/FEE/.test(type)) {
      book("fee", eur);
      addCash(value);
    } else if (type === "CASH TOP-UP") {
      addCash(Math.abs(value));
    } else if (type === "CASH WITHDRAWAL") {
      addCash(-Math.abs(value));
    } else if (!/^TRANSFER FROM REVOLUT/.test(type)) {
      ignored.add(type || "(empty)");
    }
  }

  const notes: string[] = [];
  if (short.size) notes.push(incompleteNote("Revolut", [...short]));
  if (ignored.size) {
    notes.push(
      `Revolut: rows of type ${[...ignored].join(", ")} are not supported yet and were left out.`,
    );
  }
  const cashList = Object.entries(cash)
    .map(([currency, amount]) => ({ platform: "revolut" as const, currency, amount }))
    .filter((c) => Math.abs(c.amount) >= 0.01);
  if (cashList.some((c) => c.amount < 0)) {
    notes.push(
      "Revolut: the cash balance comes out negative, so a statement is probably missing. Cash is left out.",
    );
  }

  return {
    positions: Object.entries(lots)
      .filter(([, p]) => p.qty > 1e-6)
      .map(([ticker, p]) => ({
        ticker,
        platform: "revolut" as const,
        asset_type: isISIN(ticker) ? ("bond" as const) : ("stock" as const),
        quantity: p.qty,
        cost_eur: p.cost,
      })),
    realized,
    movedOut: [],
    arrived: [],
    cash: cashList.some((c) => c.amount < 0) ? [] : cashList,
    notes,
  };
}

// ─── Crypto.com ─────────────────────────────────────────────────────────────

// Moves between the user's own balances on Crypto.com (staking lock-ups, Earn, Supercharger).
// The coins never leave the account, so they change neither the quantity held nor its cost.
const INTERNAL = /lockup|crypto_earn_program_(created|withdrawn)|supercharger_(deposit|withdrawal)/;
// To and from a wallet outside the app: not a sale, not a purchase.
const TO_WALLET = /^(crypto_withdrawal|crypto_to_exchange_transfer)/;
const FROM_WALLET = /^(crypto_deposit|exchange_to_crypto_transfer)/;
// Coins sent to another person: they leave at cost, without a gain or a loss.
const TO_PERSON = /^crypto_transfer|p2p_transfer/;

/**
 * Crypto.com statements → positions at average cost, in EUR.
 *
 * Pass the rows of EVERY statement of the account: one read alone starts from zero and gives wrong
 * quantities and costs for anything bought before it.
 *
 * `tradedOutside`: coins whose extra arrivals are profit made trading in an outside wallet. For any
 * other coin the extra counts as bought at the value of the day, so it brings no profit by itself.
 *
 * `spentOutside`: coin → time up to which what was sent out, and did not return, went into those
 * trades. Its cost is booked as a loss. Anything sent later is a new question.
 */
export function parseCryptoCom(
  rows: Row[],
  usdToEur: FxLookup,
  tradedOutside: string[] = [],
  spentOutside: Record<string, string> = {},
): ParseResult {
  const lots: Record<string, Lot> = {};
  const outside: Record<string, Lot> = {};
  const arrived: Record<string, Lot> = {};
  const realized: RealizedEvent[] = [];
  const short: Record<string, number> = {};

  const add = (book: Record<string, Lot>, cur: string, qty: number, cost: number) => {
    const p = (book[cur] ??= { qty: 0, cost: 0 });
    p.qty += qty;
    p.cost += cost;
  };

  const spent: ParseResult["movedOut"] = [];
  const lastSent: Record<string, string> = {};
  const toWriteOff = new Set(Object.keys(spentOutside));
  const writeOff = (cur: string) => {
    toWriteOff.delete(cur);
    const p = outside[cur];
    if (!p || p.qty <= 1e-8) return;
    spent.push({ ticker: cur, quantity: p.qty, cost_eur: p.cost, spent: true });
    realized.push({
      date: lastSent[cur].slice(0, 10),
      ticker: cur,
      platform: "crypto.com",
      kind: "outside",
      eur: -p.cost,
    });
    delete outside[cur];
  };

  for (const r of chronological(rows, "Timestamp (UTC)", (x) => num(x.Amount) < 0)) {
    const date = r["Timestamp (UTC)"];
    for (const c of toWriteOff) if (date > spentOutside[c]) writeOff(c);

    const kind = r["Transaction Kind"] ?? "";
    if (INTERNAL.test(kind)) continue;

    const cur = r.Currency ?? "";
    const amt = num(r.Amount);
    const toCur = r["To Currency"] ?? "";
    const toAmt = num(r["To Amount"]);

    // Value of the row in EUR. The sign of "Native Amount" is not consistent across kinds.
    const native = Math.abs(num(r["Native Amount"])) || 0;
    const value =
      r["Native Currency"] === "EUR"
        ? native
        : (r["Native Currency"] === "USD"
            ? native
            : Math.abs(num(r["Native Amount (in USD)"])) || 0) * usdToEur(date);

    // 1. The "Currency" leg: a coin received (amount > 0) or given up (amount < 0).
    if (cur && cur !== "EUR" && amt > 0) {
      if (FROM_WALLET.test(kind)) {
        // Coins coming back bring their original cost with them. Any extra enters at the value of
        // the day, and that same value is the profit when it was earned by trading out there.
        const { cost, missing: extra } = takeOut((outside[cur] ??= { qty: 0, cost: 0 }), amt);
        const extraValue = value * (extra / amt);
        add(lots, cur, amt, cost + extraValue);
        if (extra > EPS) {
          add(arrived, cur, extra, extraValue);
          if (tradedOutside.includes(cur)) {
            realized.push({
              date: date.slice(0, 10),
              ticker: cur,
              platform: "crypto.com",
              kind: "outside",
              eur: extraValue,
            });
          }
        }
      } else {
        add(lots, cur, amt, value);
      }
    } else if (cur && cur !== "EUR" && amt < 0) {
      const out = -amt;
      const { cost, missing } = takeOut((lots[cur] ??= { qty: 0, cost: 0 }), out);
      if (missing > EPS) short[cur] = (short[cur] ?? 0) + missing;
      if (TO_WALLET.test(kind)) {
        add(outside, cur, out - missing, cost);
        lastSent[cur] = date;
      } else if (!TO_PERSON.test(kind)) {
        realized.push({
          date: date.slice(0, 10),
          ticker: cur,
          platform: "crypto.com",
          kind: "sale",
          eur: value * ((out - missing) / out) - cost,
        });
      }
    }

    // 2. The "To Currency" leg: what an exchange or a fiat purchase delivered (USDT > BTC,
    //    EUR > CRO). Its cost is the value of the row. A transfer credit repeats the same
    //    coin with the opposite sign there: that is not a second leg.
    if (toCur && toCur !== "EUR" && toCur !== cur && toAmt > 0) add(lots, toCur, toAmt, value);
  }

  for (const c of toWriteOff) writeOff(c);

  const shortTickers = Object.keys(short).filter((c) => short[c] > 1e-8);
  return {
    positions: Object.entries(lots)
      .filter(([, p]) => p.qty > 1e-8)
      .map(([ticker, p]) => ({
        ticker,
        platform: "crypto.com" as const,
        asset_type: "crypto" as const,
        quantity: p.qty,
        cost_eur: p.cost,
      })),
    realized,
    movedOut: [
      ...Object.entries(outside)
        .filter(([, p]) => p.qty > 1e-8)
        .map(([ticker, p]) => ({ ticker, quantity: p.qty, cost_eur: p.cost, spent: false })),
      ...spent,
    ],
    arrived: Object.entries(arrived).map(([ticker, p]) => ({
      ticker,
      quantity: p.qty,
      value_eur: p.cost,
    })),
    cash: [],
    notes: shortTickers.length ? [incompleteNote("Crypto.com", shortTickers)] : [],
  };
}

// ─── Bitpanda ───────────────────────────────────────────────────────────────

const BITPANDA_CLASS: Record<string, AssetType> = { Cryptocurrency: "crypto", Metal: "metal" };

export function parseBitpanda(rows: Row[]): ParseResult {
  const lots: Record<string, Lot & { type: AssetType }> = {};
  const realized: RealizedEvent[] = [];
  const short = new Set<string>();
  const left = new Set<string>();
  const unsupported = new Set<string>();
  let cash = 0;

  // For a buy or a sale "In/Out" is the direction of the money, for the rest that of the asset.
  const givesUp = (r: Row) =>
    r["Transaction Type"] === "sell" ||
    (r["Transaction Type"] !== "buy" && r["In/Out"] === "outgoing");

  for (const r of chronological(rows, "Timestamp", givesUp)) {
    const type = r["Transaction Type"];
    const tk = r.Asset;
    const eur = Math.abs(num(r["Amount Fiat"])) || 0;
    const qty = Math.abs(num(r["Amount Asset"])) || 0;
    if (r.Fiat !== "EUR") {
      unsupported.add(`amounts in ${r.Fiat}`);
      continue;
    }
    if (r["Asset class"] === "Fiat") {
      cash += r["In/Out"] === "outgoing" ? -eur : eur;
      continue;
    }
    // Staked coins stay in the account.
    if (/stak/i.test(type)) continue;
    // What a buy cost includes its fee.
    if (type === "buy") cash -= eur;
    if (type === "sell") cash += eur;
    const assetType = BITPANDA_CLASS[r["Asset class"]];
    if (!assetType) {
      unsupported.add(`${tk} (${r["Asset class"]})`);
      continue;
    }
    const lot = (lots[tk] ??= { qty: 0, cost: 0, type: assetType });
    if (!givesUp(r)) {
      // Bought, or received (a gift, a reward, a transfer): then it enters at the value of the day.
      lot.qty += qty;
      lot.cost += eur;
      continue;
    }
    const { cost, missing } = takeOut(lot, qty);
    if (missing > 1e-8) short.add(tk);
    if (type === "sell") {
      realized.push({
        date: r.Timestamp.slice(0, 10),
        ticker: tk,
        platform: "bitpanda",
        kind: "sale",
        eur: eur * (qty > 0 ? (qty - missing) / qty : 0) - cost,
      });
    } else {
      left.add(tk);
    }
  }

  const notes: string[] = [];
  if (short.size) notes.push(incompleteNote("Bitpanda", [...short]));
  if (left.size) {
    notes.push(
      `Bitpanda: some ${[...left].join(", ")} was sent out. It left at cost, without a gain or a loss, and is not in the totals.`,
    );
  }
  if (unsupported.size) {
    notes.push(
      `Bitpanda: ${[...unsupported].join(", ")} not supported yet, so left out of the figures.`,
    );
  }
  if (cash <= -0.01) {
    notes.push(
      "Bitpanda: the cash balance comes out negative, so part of the history is probably missing. Cash is left out.",
    );
  }
  return {
    positions: Object.entries(lots)
      .filter(([, p]) => p.qty > 1e-8)
      .map(([ticker, p]) => ({
        ticker,
        platform: "bitpanda" as const,
        asset_type: p.type,
        quantity: p.qty,
        cost_eur: p.cost,
      })),
    realized,
    movedOut: [],
    arrived: [],
    cash: cash >= 0.01 ? [{ platform: "bitpanda", currency: "EUR", amount: cash }] : [],
    notes,
  };
}

// ─── Young Platform ─────────────────────────────────────────────────────────

/**
 * The report of orders: one row per fill, `volume` of the coin for `amount` euros, fee apart in its
 * own currency. It has no deposits or withdrawals, so the euros left on the account are unknown.
 */
export function parseYoung(rows: Row[]): ParseResult {
  const lots: Record<string, Lot> = {};
  const realized: RealizedEvent[] = [];
  const short = new Set<string>();
  const unsupported = new Set<string>();

  for (const r of chronological(rows, "date", (x) => x.side === "SELL")) {
    const coin = r.base;
    const fee = num(r.brokerage) || 0;
    const feeIn = (currency: string) => (r.brokerage_currency === currency ? fee : 0);
    const known = !fee || [coin, "EUR"].includes(r.brokerage_currency);
    if (r.quote !== "EUR" || !known || !["BUY", "SELL"].includes(r.side)) {
      unsupported.add(`${r.side} ${coin}/${r.quote}`);
      continue;
    }
    const lot = (lots[coin] ??= { qty: 0, cost: 0 });
    if (r.side === "BUY") {
      lot.qty += num(r.volume) - feeIn(coin);
      lot.cost += num(r.amount) + feeIn("EUR");
      continue;
    }
    const qty = num(r.volume) + feeIn(coin);
    const { cost, missing } = takeOut(lot, qty);
    if (missing > 1e-8) short.add(coin);
    realized.push({
      date: r.date.slice(0, 10),
      ticker: coin,
      platform: "young",
      kind: "sale",
      eur: (num(r.amount) - feeIn("EUR")) * (qty > 0 ? (qty - missing) / qty : 0) - cost,
    });
  }

  const notes: string[] = [];
  if (short.size) notes.push(incompleteNote("Young Platform", [...short]));
  if (unsupported.size) {
    notes.push(
      `Young Platform: orders of type ${[...unsupported].join(", ")} are not supported yet and were left out.`,
    );
  }
  return {
    positions: Object.entries(lots)
      .filter(([, p]) => p.qty > 1e-8)
      .map(([ticker, p]) => ({
        ticker,
        platform: "young" as const,
        asset_type: "crypto" as const,
        quantity: p.qty,
        cost_eur: p.cost,
      })),
    realized,
    movedOut: [],
    arrived: [],
    cash: [],
    notes,
  };
}

// ─── Recognising and merging files ──────────────────────────────────────────

export const DATE_COLUMN: Record<Source, string> = {
  revolut: "Date",
  "crypto.com": "Timestamp (UTC)",
  bitpanda: "Timestamp",
  young: "date",
};

/**
 * Bitpanda puts a few lines above the table: a disclaimer, then the holder's name, date of birth and
 * email. They are cut off here, before anything is parsed, sent or stored.
 */
export function skipPreamble(csv: string): string {
  const table = csv.search(/^"?Transaction ID"?,/m);
  return table > 0 ? csv.slice(table) : csv;
}

/**
 * Crypto.com's Excel exports store the time as a day count (45000.521…), its CSV exports as text.
 * Both must read the same, or a transaction present in one of each would count twice.
 */
export function excelTimestamp(cell: string): string {
  if (!/^\d+(\.\d+)?$/.test(cell)) return cell;
  const seconds = Math.round((Number(cell) - 25_569) * 86_400); // 25569 = 1 Jan 1970
  return new Date(seconds * 1000).toISOString().slice(0, 19).replace("T", " ");
}

/** Tells which platform a file comes from. Throws a message the user can act on if it is neither. */
export function detectSource(fileName: string, rows: Row[]): Source {
  if (rows.length === 0) throw new Error("The file has no transactions.");
  const has = (...cols: string[]) => cols.every((c) => c in rows[0]);
  let source: Source;
  if (has("Timestamp (UTC)", "Transaction Kind", "Currency", "Amount", "Native Amount")) {
    if (/^(fiat|card)_transactions/i.test(fileName)) {
      // Its "SOL -> EUR" lines are the same sales the Crypto Wallet export lists as "Sold SOL".
      throw new Error(
        "Not needed: coins sold to your card or cash balance are already counted from the Crypto Wallet export. The rest of this file is spending, not investing.",
      );
    }
    source = "crypto.com";
  } else if (has("Date", "Ticker", "Type", "Quantity", "Total Amount", "FX Rate")) {
    source = "revolut";
  } else if (has("Transaction ID", "Timestamp", "Transaction Type", "In/Out", "Asset class")) {
    source = "bitpanda";
  } else if (has("id", "base", "quote", "volume", "brokerage", "side", "date")) {
    source = "young";
  } else if (has("Started Date") || has("Completed Date")) {
    throw new Error(
      "This is the Revolut bank account statement. Export the one from Invest (trading account) instead.",
    );
  } else {
    throw new Error(
      "Not a statement I recognise. Use the Revolut trading account statement (Excel), the Crypto.com Crypto Wallet export (Excel or CSV), the Bitpanda transaction history (CSV) or the Young Platform report of orders (CSV).",
    );
  }
  const bad = rows.find((r) => !/^\d{4}-\d{2}-\d{2}/.test(r[DATE_COLUMN[source]]));
  if (bad) {
    throw new Error(
      `Date "${bad[DATE_COLUMN[source]]}" is not in the original format. Upload the file as exported, without re-saving it in Excel.`,
    );
  }
  return source;
}

/** What makes a transaction the same one in two overlapping exports. */
function rowKey(source: Source, r: Row): string {
  if (source === "bitpanda") return r["Transaction ID"];
  if (source === "young") return r.id;
  // Excel files cut amounts at 15 digits and CSV files do not: compare 12.
  const n = (s: string) => (Number.isNaN(num(s)) ? "" : Number(num(s).toPrecision(12)));
  return source === "revolut"
    ? [r.Date, r.Ticker, r.Type, n(r.Quantity), parseAmount(r["Total Amount"])?.value ?? ""].join(
        "|",
      )
    : [
        r["Timestamp (UTC)"],
        r["Transaction Kind"],
        r.Currency,
        n(r.Amount),
        r["To Currency"],
        n(r["To Amount"]),
      ].join("|");
}

/**
 * Joins the statements of one platform and drops the rows that overlapping exports repeat.
 * Two identical rows inside ONE statement are two real transactions, so both are kept.
 */
export function mergeStatements(source: Source, files: Row[][]): Row[] {
  const kept: Record<string, number> = {};
  const all: Row[] = [];
  for (const rows of files) {
    const inThisFile: Record<string, number> = {};
    for (const r of rows) {
      const key = rowKey(source, r);
      inThisFile[key] = (inThisFile[key] ?? 0) + 1;
      if (inThisFile[key] <= (kept[key] ?? 0)) continue;
      kept[key] = inThisFile[key];
      all.push(r);
    }
  }
  return all;
}
