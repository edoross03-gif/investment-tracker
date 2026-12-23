// Run with: npm test   (all figures are made up)
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  detectSource,
  excelTimestamp,
  mergeStatements,
  parseAmount,
  parseBitpanda,
  parseCryptoCom,
  parseRevolut,
  parseYoung,
  skipPreamble,
  type Row,
} from "../src/lib/parsers.ts";
import { buildDashboard, byAsset, coverage, totals } from "../src/lib/portfolio.ts";

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

const rv = (
  Date: string,
  Type: string,
  Ticker = "",
  Quantity = "",
  total = "",
  Currency = "USD",
  fx = "1.25",
): Row => ({
  Date,
  Type,
  Ticker,
  Quantity,
  "Price per share": "",
  "Total Amount": total,
  Currency,
  "FX Rate": fx,
});
const cc = (
  ts: string,
  kind: string,
  cur: string,
  amt: string,
  eur: string,
  to = "",
  toAmt = "",
  nat = "EUR",
): Row => ({
  "Timestamp (UTC)": ts,
  "Transaction Description": "",
  Currency: cur,
  Amount: amt,
  "To Currency": to,
  "To Amount": toAmt,
  "Native Currency": nat,
  "Native Amount": eur,
  "Native Amount (in USD)": eur,
  "Transaction Kind": kind,
  "Transaction Hash": "",
});
const one = () => 1;

test("amounts in every notation", () => {
  assert.deepEqual(parseAmount("USD 1,234.50"), { currency: "USD", value: 1234.5 });
  assert.deepEqual(parseAmount("EUR -14.63"), { currency: "EUR", value: -14.63 });
  assert.deepEqual(parseAmount("-$5.20"), { currency: "USD", value: -5.2 });
  assert.equal(parseAmount(""), null);
});

test("Revolut: average cost, sale, split, dividend and cash", () => {
  const r = parseRevolut([
    rv("2024-01-01T10:00:00Z", "CASH TOP-UP", "", "", "USD 300"),
    rv("2024-01-02T10:00:00Z", "BUY - MARKET", "AAA", "2", "USD 100"),
    rv("2024-01-03T10:00:00Z", "BUY - LIMIT", "AAA", "2", "USD 150"),
    rv("2024-02-01T10:00:00Z", "SELL - LIMIT", "AAA", "1", "USD 75"),
    rv("2024-03-01T10:00:00Z", "STOCK SPLIT", "AAA", "3", "USD 0"),
    rv("2024-04-01T10:00:00Z", "DIVIDEND", "AAA", "", "USD 5"),
  ]);
  near(r.positions[0].quantity, 6);
  near(r.positions[0].cost_eur, 150); // 200 EUR for 4, one sold at an average cost of 50
  near(r.realized.find((x) => x.kind === "sale")!.eur, 10);
  near(r.realized.find((x) => x.kind === "dividend")!.eur, 4);
  near(r.cash[0].amount, 130);
  assert.deepEqual(r.notes, []);
});

test("Revolut: shares traded in EUR get the Xetra suffix, US ones do not", () => {
  const r = parseRevolut([
    rv("2024-01-01T10:00:00Z", "BUY - MARKET", "DHL", "1", "EUR 40", "EUR", "1"),
    rv("2024-01-01T10:00:00Z", "BUY - MARKET", "AMD", "1", "USD 100"),
  ]);
  assert.deepEqual(r.positions.map((p) => p.ticker).sort(), ["AMD", "DHL.DE"]);
});

test("Revolut: a sale without its purchase is flagged and not counted as profit", () => {
  const r = parseRevolut([rv("2024-01-01T10:00:00Z", "SELL - MARKET", "AAA", "1", "USD 100")]);
  near(r.realized[0].eur, 0);
  assert.match(r.notes[0], /AAA/);
});

test("Revolut: an unknown row type is reported", () => {
  assert.match(
    parseRevolut([rv("2024-01-01T10:00:00Z", "SPINOFF", "AAA", "1", "USD 0")]).notes[0],
    /SPINOFF/,
  );
});

test("Crypto.com: an exchange books both legs", () => {
  const r = parseCryptoCom(
    [
      cc("2024-01-01 10:00:00", "crypto_purchase", "USDT", "100", "90"),
      cc("2024-01-02 10:00:00", "crypto_exchange", "USDT", "-50", "50", "BTC", "0.001"),
    ],
    one,
  );
  const by = Object.fromEntries(r.positions.map((p) => [p.ticker, p]));
  near(by.USDT.cost_eur, 45);
  near(by.BTC.cost_eur, 50);
  near(r.realized[0].eur, 5);
});

test("Crypto.com: a withdrawal is no gain, and the coins come back at their own cost", () => {
  const buyAndSend = [
    cc("2024-01-01 10:00:00", "crypto_purchase", "SOL", "2", "100"),
    cc("2024-02-01 10:00:00", "crypto_withdrawal", "SOL", "-2", "300"),
  ];
  const away = parseCryptoCom(buyAndSend, one);
  assert.equal(away.realized.length, 0);
  assert.equal(away.positions.length, 0);
  near(away.movedOut[0].cost_eur, 100);

  const back = parseCryptoCom(
    [...buyAndSend, cc("2024-03-01 10:00:00", "crypto_deposit", "SOL", "3", "600")],
    one,
  );
  assert.equal(back.movedOut.length, 0);
  near(back.positions[0].quantity, 3);
  near(back.positions[0].cost_eur, 300); // 2 at their cost of 100, the extra one at its value of 200
});

test("Crypto.com: staking changes nothing, USD rows use the rate of the day", () => {
  const r = parseCryptoCom(
    [
      cc("2024-01-01 10:00:00", "crypto_purchase", "CRO", "100", "10", "", "", "USD"),
      cc("2024-01-02 10:00:00", "finance.lockup.dpos_lock.crypto_wallet", "CRO", "-100", "20"),
    ],
    () => 0.9,
  );
  near(r.positions[0].quantity, 100);
  near(r.positions[0].cost_eur, 9);
});

test("overlapping exports: repeats are dropped, real twins inside a file are kept", () => {
  const a = cc("2024-01-01 10:00:00", "crypto_purchase", "CRO", "1", "1");
  const b = cc("2024-01-02 10:00:00", "crypto_purchase", "CRO", "2", "2");
  assert.equal(
    mergeStatements("crypto.com", [
      [a, a],
      [a, b],
    ]).length,
    3,
  );
  assert.equal(mergeStatements("crypto.com", [[a], [a, a, b]]).length, 3);
  // The same number written differently is still the same transaction.
  assert.equal(mergeStatements("crypto.com", [[a], [{ ...a, Amount: "1.0" }]]).length, 1);
});

test("files are recognised, and the wrong ones say what to export", () => {
  assert.equal(
    detectSource("x.csv", [cc("2024-01-01 10:00:00", "a", "CRO", "1", "1")]),
    "crypto.com",
  );
  assert.equal(detectSource("x.xlsx", [rv("2024-01-01T10:00:00Z", "BUY - MARKET")]), "revolut");
  assert.throws(
    () => detectSource("x.csv", [{ "Started Date": "", Amount: "" }]),
    /trading account/,
  );
  assert.throws(
    () =>
      detectSource("fiat_transactions_record.csv", [
        cc("2024-01-01 10:00:00", "a", "EUR", "1", "1"),
      ]),
    /already counted/,
  );
  assert.throws(() => detectSource("x.xlsx", [rv("45292.5", "BUY - MARKET")]), /re-saving/);
});

test("totals leave out what has no price, and cash is not a gain", () => {
  const parsed = [
    parseRevolut([
      rv("2024-01-01T10:00:00Z", "CASH TOP-UP", "", "", "USD 375"),
      rv("2024-01-02T10:00:00Z", "BUY - MARKET", "AAA", "1", "USD 125"),
      rv("2024-01-02T10:00:00Z", "BUY - MARKET", "BBB", "1", "USD 125"),
    ]),
  ];
  const d = buildDashboard({
    uploads: [],
    parsed,
    manualPrices: {},
    fx: { USD: 1.25 },
    notes: [],
    pricesAt: null,
    prices: { "stock:AAA": { eur: 120, previousEur: 110, name: null, at: "2024-01-03" } },
  });
  const t = totals(d.holdings, d.realized);
  near(t.value, 220);
  near(t.cash, 100);
  near(t.gain, 20);
  near(t.gainPct, 20);
  near(t.dayChange, 10);
  assert.deepEqual(
    t.unpriced.map((h) => h.ticker),
    ["BBB"],
  );
});

test("Crypto.com Excel dates read exactly like the CSV ones", () => {
  assert.equal(excelTimestamp("45000.52103009259"), "2023-03-15 12:30:17");
  assert.equal(excelTimestamp("2023-03-15 12:30:17"), "2023-03-15 12:30:17");
  const csv = cc("2023-03-15 12:30:17", "card_top_up", "AAA", "-1.0", "5");
  const excel = { ...csv, "Timestamp (UTC)": excelTimestamp("45000.52103009259"), Amount: "-1" };
  assert.equal(mergeStatements("crypto.com", [[csv], [excel]]).length, 1);
  // Excel keeps 15 digits of an amount, the CSV all of them.
  const long = { ...csv, Amount: "0.001234567890123456" };
  const cut = { ...csv, Amount: "0.00123456789012346" };
  assert.equal(mergeStatements("crypto.com", [[long], [cut]]).length, 1);
});

test("a hole between two exports is found, touching or overlapping ones are fine", () => {
  const u = (from: string, to: string) => ({
    id: from,
    source: "crypto.com" as const,
    fileName: "",
    uploadedAt: "",
    rows: 1,
    from,
    to,
  });
  const holed = coverage([u("2024-01-01", "2026-12-01"), u("2020-01-01", "2023-01-01")])[0];
  assert.deepEqual(holed.gaps, [{ from: "2023-01-01", to: "2024-01-01" }]);
  assert.equal(holed.from, "2020-01-01");
  assert.equal(holed.to, "2026-12-01");
  assert.deepEqual(
    coverage([u("2020-01-01", "2023-01-01"), u("2022-06-01", "2025-01-01")])[0].gaps,
    [],
  );
});

test("extra coins from an outside wallet are profit only when they were earned by trading", () => {
  const rows = [
    cc("2024-01-01 10:00:00", "crypto_purchase", "SOL", "2", "100"),
    cc("2024-01-02 10:00:00", "crypto_withdrawal", "SOL", "-2", "110"),
    cc("2024-02-01 10:00:00", "crypto_deposit", "SOL", "5", "400"),
    cc("2024-02-02 10:00:00", "card_top_up", "SOL", "-5", "450"),
  ];
  const sum = (r: ReturnType<typeof parseCryptoCom>, kind: string) =>
    r.realized.filter((x) => x.kind === kind).reduce((s, x) => s + x.eur, 0);

  // 3 of the 5 are extra, worth 240. The other 2 come back at the 100 they cost.
  const bought = parseCryptoCom(rows, () => 1);
  assert.deepEqual(bought.arrived, [{ ticker: "SOL", quantity: 3, value_eur: 240 }]);
  assert.equal(sum(bought, "outside"), 0);
  assert.equal(sum(bought, "sale"), 110);

  const traded = parseCryptoCom(rows, () => 1, ["SOL"]);
  assert.equal(sum(traded, "outside"), 240);
  assert.equal(sum(traded, "sale"), 110);
  // All that came in (450) minus all that was paid (100).
  assert.equal(sum(traded, "outside") + sum(traded, "sale"), 350);
});

test("coins spent in outside trades count as a cost, later withdrawals do not", () => {
  const rows = [
    cc("2024-01-01 10:00:00", "crypto_purchase", "USDT", "300", "270"),
    cc("2024-01-02 10:00:00", "crypto_withdrawal", "USDT", "-100", "91"),
    cc("2024-03-01 10:00:00", "crypto_withdrawal", "USDT", "-50", "46"),
  ];
  const open = parseCryptoCom(rows, () => 1);
  assert.equal(open.realized.length, 0);
  assert.deepEqual(open.movedOut, [{ ticker: "USDT", quantity: 150, cost_eur: 135, spent: false }]);

  const marked = parseCryptoCom(rows, () => 1, [], { USDT: "2024-02-01 00:00:00" });
  assert.deepEqual(marked.realized, [
    { date: "2024-01-02", ticker: "USDT", platform: "crypto.com", kind: "outside", eur: -90 },
  ]);
  assert.deepEqual(marked.movedOut, [
    { ticker: "USDT", quantity: 50, cost_eur: 45, spent: false },
    { ticker: "USDT", quantity: 100, cost_eur: 90, spent: true },
  ]);

  const all = parseCryptoCom(rows, () => 1, [], { USDT: "2024-03-01 10:00:00" });
  assert.equal(all.realized[0].eur, -135);
  assert.equal(all.movedOut.length, 1);
});

const bp = (
  id: string,
  day: string,
  type: string,
  way: string,
  eur: string,
  qty: string,
  asset: string,
  cls: string,
): Row => ({
  "Transaction ID": id,
  Timestamp: `${day}T10:00:00+01:00`,
  "Transaction Type": type,
  "In/Out": way,
  "Amount Fiat": eur,
  Fiat: "EUR",
  "Amount Asset": qty,
  Asset: asset,
  "Asset class": cls,
});

test("Bitpanda: buys, gifts, sales, metals and cash", () => {
  const rows = [
    bp("1", "2025-01-01", "deposit", "incoming", "100.00", "-", "EUR", "Fiat"),
    bp("2", "2025-01-02", "buy", "outgoing", "60.00", "2.0", "Gold", "Metal"),
    bp("3", "2025-01-03", "transfer", "incoming", "10.00", "100", "DOGE", "Cryptocurrency"),
    bp("4", "2025-01-04", "buy", "outgoing", "30.00", "100", "DOGE", "Cryptocurrency"),
    bp("5", "2025-02-01", "sell", "incoming", "45.00", "1.0", "Gold", "Metal"),
  ];
  assert.equal(detectSource("bitpanda-trades.csv", rows), "bitpanda");
  const r = parseBitpanda(rows);
  assert.deepEqual(
    r.positions.map((p) => [p.ticker, p.asset_type, p.quantity, p.cost_eur]),
    [
      ["Gold", "metal", 1, 30],
      ["DOGE", "crypto", 200, 40],
    ],
  );
  assert.deepEqual(
    r.realized.map((x) => [x.ticker, x.eur]),
    [["Gold", 15]],
  );
  assert.deepEqual(r.cash, [{ platform: "bitpanda", currency: "EUR", amount: 55 }]);
  assert.deepEqual(r.notes, []);
  assert.equal(mergeStatements("bitpanda", [rows, rows.slice(2)]).length, 5);
});

test("Bitpanda: what is not supported is said, not guessed", () => {
  const r = parseBitpanda([
    bp("1", "2025-01-01", "deposit", "incoming", "50", "-", "EUR", "Fiat"),
    bp("2", "2025-01-02", "buy", "outgoing", "50", "1", "XYZ", "Stock (derivative)"),
  ]);
  assert.equal(r.positions.length, 0);
  assert.match(r.notes[0], /XYZ/);
});

test("the personal lines above a Bitpanda table are cut off", () => {
  const table = '"Transaction ID",Timestamp,"Transaction Type"\nA,2025-01-01T10:00:00+01:00,buy\n';
  const file = `"Disclaimer: x"\n"Jane Doe, 1990-01-01"\njane@example.com\n"Venue: Bitpanda"\n${table}`;
  assert.equal(skipPreamble(file), table);
  assert.equal(skipPreamble(file.replaceAll("\n", "\r\n")), table.replaceAll("\n", "\r\n"));
  assert.equal(skipPreamble("Date,Ticker\n1,2\n"), "Date,Ticker\n1,2\n");
});

test("the same coin on two platforms is one bar in the charts", () => {
  const parsed = [
    parseBitpanda([bp("1", "2025-01-01", "buy", "outgoing", "10", "1", "BTC", "Cryptocurrency")]),
    parseCryptoCom([cc("2025-01-01 10:00:00", "crypto_purchase", "BTC", "2", "30")], one),
  ];
  const d = buildDashboard({
    uploads: [],
    parsed,
    prices: { "crypto:BTC": { eur: 20, previousEur: null, name: "Bitcoin", at: "" } },
    manualPrices: {},
    fx: {},
    notes: [],
    pricesAt: null,
  });
  assert.equal(d.holdings.length, 2);
  const [btc, ...others] = byAsset(d.holdings);
  assert.equal(others.length, 0);
  assert.deepEqual([btc.quantity, btc.cost, btc.value, btc.gain], [3, 40, 60, 20]);
});

test("Young Platform: fills, fees in coin or euros, sales", () => {
  const yp = (
    id: string,
    day: string,
    side: string,
    amount: string,
    volume: string,
    fee: string,
    feeCurrency: string,
    quote = "EUR",
  ): Row => ({
    id,
    base: "BTC",
    quote,
    amount,
    volume,
    rate: "",
    brokerage: fee,
    brokerage_currency: feeCurrency,
    side,
    date: `${day}T10:00:00.000Z`,
    order_id: "A",
  });
  const rows = [
    yp("1", "2025-01-01", "BUY", "100", "1.0", "0.1", "BTC"),
    yp("2", "2025-01-01", "BUY", "105", "1.1", "3", "EUR"),
    yp("3", "2025-02-01", "SELL", "80", "0.5", "2", "EUR"),
  ];
  assert.equal(detectSource("report.csv", rows), "young");
  const r = parseYoung(rows);
  // 0.9 + 1.1 = 2 coins for 100 + 105 + 3 = 208, so 104 each.
  near(r.positions[0].quantity, 1.5);
  near(r.positions[0].cost_eur, 156);
  near(r.realized[0].eur, 80 - 2 - 52);
  assert.deepEqual(r.notes, []);
  assert.equal(mergeStatements("young", [rows, rows]).length, 3);
  const other = parseYoung([yp("4", "2025-01-01", "BUY", "1", "1", "0", "BTC", "USDT")]);
  assert.equal(other.positions.length, 0);
  assert.match(other.notes[0], /BTC\/USDT/);
});
