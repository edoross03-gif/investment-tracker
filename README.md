# Investment Tracker

> **Work in progress.** Two halves that do the same job in two ways, not yet joined: a Python engine that works today
> on an Excel tracker, and a web app that will replace the spreadsheet.

Tracks a multi-broker portfolio (stocks, ETFs, bonds, crypto) in one currency: positions, unrealized and realized P&L,
sector allocation and time-weighted return.

## Platforms

Drop in the files each platform lets you export, and the app joins them into one portfolio.

**Working today**

<table>
  <tr>
    <td align="center" width="25%"><img src="docs/platforms/revolut.png" width="150" alt="Revolut logo"><br><b>Revolut</b><br><sub>Shares, bonds and cash</sub></td>
    <td align="center" width="25%"><img src="docs/platforms/crypto-com.png" width="150" alt="Crypto.com logo"><br><b>Crypto.com</b><br><sub>Crypto Wallet</sub></td>
    <td align="center" width="25%"><img src="docs/platforms/bitpanda.png" width="150" alt="Bitpanda logo"><br><b>Bitpanda</b><br><sub>Coins and metals</sub></td>
    <td align="center" width="25%"><img src="docs/platforms/young-platform.png" width="150" alt="Young Platform logo"><br><b>Young Platform</b><br><sub>Buy and sell orders</sub></td>
  </tr>
</table>

**Coming next**

<table>
  <tr>
    <td align="center" width="20%"><img src="docs/platforms/phantom.png" width="150" alt="Phantom logo"><br><b>Phantom</b><br><sub>With Jupiter swaps</sub></td>
    <td align="center" width="20%"><img src="docs/platforms/bybit-eu.png" width="150" alt="Bybit EU logo"><br><b>Bybit EU</b><br><sub>Planned</sub></td>
    <td align="center" width="20%"><img src="docs/platforms/bitget.png" width="150" alt="Bitget logo"><br><b>Bitget</b><br><sub>Planned</sub></td>
    <td align="center" width="20%"><img src="docs/platforms/backpack.png" width="150" alt="Backpack logo"><br><b>Backpack</b><br><sub>Planned</sub></td>
    <td align="center" width="20%"><img src="docs/platforms/blockchain-com.png" width="150" alt="Blockchain.com logo"><br><b>Blockchain.com</b><br><sub>Planned</sub></td>
  </tr>
</table>

<sub>Logos belong to their owners and only show which platforms the app reads. This project is not affiliated with them.</sub>

## Status

| Part | What it does today | State |
|---|---|---|
| `engine/` | Reads the Excel tracker, prices every position (stored or live from Yahoo Finance), converts to EUR / USD / CHF / GBP / JPY, computes P&L per position and sector and a return table from price history, exports to Excel. Streamlit dashboard on top: metric cards, allocation and P&L charts, side-by-side comparison of two portfolios | Works locally |
| `app/` | Web app: drop in Revolut, Crypto.com, Bitpanda and Young Platform statements and see the portfolio: value, gains, cash, sales and income by year, coins moved out. Statements add up over time and overlaps are skipped | Works locally |

**The app runs on one computer only.** It has no sign-in, so it listens on `127.0.0.1` and refuses requests from other
machines and other websites (`app/src/start.ts`, `app/vite.config.ts`). Statements and settings are kept in
`data/portfolio.json`, which git ignores. The only thing sent out is the list of symbols to price. The Supabase code
(`app/supabase/`, `app/drizzle/`, `app/src/integrations/`) is left from the prototype and no longer used.
The version with Supabase sign-in and per-user access is kept on the `sign-in-version` branch, for when the app goes online.

## Folders

| Folder | What is in it |
|---|---|
| `engine/` | `pnl_engine.py` (P&L, FX, TWR, CLI), `dashboard.py` (Streamlit), `requirements.txt` |
| `app/` | TanStack Start + React 19 + Tailwind 4 + shadcn/ui. Started on Lovable. Parsers in `src/lib/parsers.ts`, portfolio model in `src/lib/portfolio.ts`, storage and prices in `src/lib/portfolio.server.ts`, pages in `src/routes/`, tests in `tests/` |
| `data/` | The tracker spreadsheet and broker statements. **Never in git**: only `.gitkeep` is tracked |

## Run the engine

```bash
pip install -r engine/requirements.txt
```

```bash
python engine/pnl_engine.py --live --twr
```

```bash
streamlit run engine/dashboard.py
```

Both read `data/INVESTMENT PORTFOLIO TRACKER (3).xlsx` unless `--file` says otherwise. The workbook needs one sheet per
portfolio with ticker, quantity, average cost, currency and sector. Sheet names are set in `PORTFOLIO_SHEETS` and
column names in `COL_MAP`, both at the top of `pnl_engine.py`.

Two things worth knowing:

- Without `--live` the engine uses the prices stored in the workbook. If a row's quantity times price does not match
  the sheet's own total (a value typed into the price cell, for instance), the engine derives the unit price from the
  total and prints a warning, so one bad cell cannot distort the whole portfolio.
- The return table is the price return of each current holding over 1, 3 and 6 months, year to date and 1 year,
  weighted by today's value. It is not a true time-weighted return yet: that needs the dated history of buys and
  sells, which the workbook does not hold.

## Run the app

On Windows, double-click `start-tracker.cmd`: it starts the app and opens http://localhost:8082/dashboard. Or:

```bash
cd app && npm run dev -- --port 8082
```

First time only, install the packages. The lockfile is Bun's (`bun.lock`) and plain `npm install` stops on a
peer-dependency conflict, so use `bun install`, or `npx bun@1 install` without Bun.

```bash
cd app && npm test
```

Prices: CoinGecko (crypto, and gold through PAX Gold), Yahoo Finance (shares, other metals), Frankfurter/ECB (currencies), refreshed when older than five minutes.
If a price cannot be renewed the last known one stays, and the dashboard says so. What nobody quotes (bonds) takes a
price typed by hand. To back up the app, copy `data/portfolio.json`. `PORTFOLIO_DATA_DIR` points it to another folder.

### How the statements are read

- **Give it the whole history.** Positions are rebuilt from the first transaction. Files can be added in any order, at
  any time: rows that appear in more than one count once. If more went out than ever came in, the dashboard says the
  history is incomplete. Crypto.com exports 3 years at most, so an older account needs one file per stretch: the
  Statements page shows what the files cover together and any empty stretch between two of them.
- **Crypto.com.** An exchange is one row with two legs: the coin given up in `Currency` and the coin received in
  `To Currency`. Both are booked, at the value of the row. Staking lock-ups and other moves between your own wallets
  change nothing. Rows valued in USD are converted to EUR at the ECB rate of their own date.
- **Revolut.** European shares get their exchange suffix (`DHL` becomes `DHL.DE`), because the bare symbol can be a
  different company on the price feed. A redeemed bond closes the position like a sale.
- **Bitpanda.** Coins and metals (in grams). The cost of a buy includes its fee. What was received without buying it
  enters at the value of that day. The lines above the table (name, date of birth, email) are cut off in the browser and
  never stored. Shares and ETFs are not supported yet: the dashboard says so if there are any.
- **Young Platform.** The report of orders, in euros. A fee charged in the coin is taken off the coins received. The report
  has no deposits or withdrawals, so euros left on the account are not counted. The full list of movements is another
  format, not supported yet.
- Average cost is the running weighted average in EUR.
- Coins withdrawn from Crypto.com are neither a gain nor a loss. They leave at cost, take that cost back if they return,
  and are listed apart, outside the totals. Coins sent to another person leave at cost.
- Coins that arrive from outside beyond what was sent there count as bought at the price of that day. If they were earned
  by trading elsewhere, say so on the dashboard (Arrived from an outside wallet) and their value counts as profit.
- Coins sent outside and spent or lost in those trades: mark them "Spent trading" there, and their cost counts against
  the profit. The mark covers what was sent up to that moment, not later withdrawals.
- Not covered: the Crypto.com cash and card accounts, the Revolut bank account and Revolut crypto.

## Next

- [ ] One source of truth: `data/portfolio.json` replaces the spreadsheet, the engine reads from it
- [ ] A true time-weighted return from dated transactions, in both halves
- [ ] Port the sector view from the engine to the app
- [ ] Sample data set, so the project runs without a real portfolio
- [ ] The platforms under [Coming next](#platforms), and maybe Coinbase
- [ ] Young Platform's full list of movements, with deposits and withdrawals
- [ ] Read self-custody wallets (Phantom) from their public address. Match transfers by their
      transaction hash, so they replace the "Trading profit" and "Spent trading" choices instead of counting twice
- [ ] Bitpanda shares and ETFs
- [ ] Import the Excel tracker itself
- [ ] Portfolio value over time
- [ ] Sign-in and per-user data checked end to end before the app is hosted anywhere public
