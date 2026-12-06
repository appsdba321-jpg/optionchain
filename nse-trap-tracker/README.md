# Option Chain Pressure Tracker

A static website (GitHub Pages, no server) that reads NSE option-chain CSV snapshots you download manually and estimates:

- which side probably opened today's new open interest (OI) at each strike: buyers or writers
- their estimated entry cost and current P&L, which shows possibly **trapped** sides
- OI flow (long/short buildup, short covering, long unwinding)
- estimated gamma exposure (GEX), max pain, PCR, IV skew and expected range
- an intraday **bias score** with reasons, and upside/downside **pressure levels**
- an **Accuracy** tab that checks whether the bias came before the actual move, 15, 30 and 60 minutes later

> Public data does not show who holds a position. Everything here is an estimate based on stated assumptions (see the "How it works" tab). Treat the bias as **unvalidated** until the Accuracy tab shows a consistent edge over many sessions. Not investment advice.

## Deploy on GitHub (one-time, about 5 minutes)

1. Get the files onto your computer. In VS Code's Explorer, right-click the `nse-trap-tracker` folder and choose **Download...**.
2. Sign in to GitHub, click **+** then **New repository**.
   - Name: e.g. `option-tracker`
   - Visibility: **Public**. GitHub Pages on a free account requires a public repository. Only the website code is public. Your uploaded market data stays in your own browser and is never stored in the repository.
   - Click **Create repository**.
3. On the new repository page, click **uploading an existing file**, or use **Add file → Upload files**.
4. Drag in the **contents** of the `nse-trap-tracker` folder: `index.html`, `README.md`, and the `css`, `js`, `samples` and `tests` folders. `index.html` must be at the top level of the repository, not inside a sub-folder. Click **Commit changes**.
5. Go to **Settings → Pages**. Under **Build and deployment** choose **Source: Deploy from a branch**, **Branch: main**, folder **/ (root)**, then click **Save**.
6. Wait 1–2 minutes and refresh the Pages settings. Your site URL appears there: `https://<your-username>.github.io/option-tracker/`
7. Open the URL and click **Load sample session** to check that it works. The sample is synthetic data. Delete it later from the **Data** tab.

To update the site later, upload the changed files again in the same way. Pages redeploys automatically.

## Daily routine (intraday)

1. On nseindia.com, open **Option Chain**, select the symbol (e.g. NIFTY) and the **nearest expiry**, then click **Download (.csv)**.
   Do this every 15 minutes from about 09:30 to 15:15.
2. In the site, go to **Upload**, select one or more downloaded files, check the symbol, expiry, time and spot, then click **Save snapshots**.
   - Symbol and expiry are read from NSE's file name (`option-chain-ED-NIFTY-11-Dec-2026.csv`).
   - Time defaults to when the file was saved on your device. If you rename files to include `_YYYY-MM-DD_HHMM` (IST), that time is used instead.
   - NSE's CSV has no underlying price, so spot is estimated from put-call parity near the money. You can override it.
3. After market close, download **Participant wise Open Interest** (`fao_participant_oi_DDMMYYYY.csv`) from NSE's derivatives reports and upload it. It is used as background for the **next** trading day.
4. Every few days, use **Data → Export backup**. Browser storage is per browser and per device, and clearing site data deletes it.

## Where your data lives

- All snapshots are stored in your browser's IndexedDB on the device you use. Nothing is sent to any server.
- The site makes no requests to third-party servers. Charts are drawn by the built-in `js/minichart.js`, and all code, styles and samples load from your own GitHub Pages site. Your uploaded data never leaves your browser.
- If your workplace network has policies about market or trading sites, use the site and NSE downloads on a personal device and network.

## Files

| Path | Purpose |
|---|---|
| `index.html` | Page layout |
| `css/style.css` | Dark theme |
| `js/parser.js` | Reads NSE option-chain and participant-OI CSV files |
| `js/analytics.js` | All calculations: positions estimate, flow, GEX, bias, accuracy |
| `js/store.js` | Browser storage (IndexedDB), backup/restore |
| `js/minichart.js` | Built-in chart drawing (no external library) |
| `js/app.js` | UI, charts, upload |
| `samples/` | Synthetic sample session (not real market data) |
| `tests/` | Offline tests (`node tests/run-tests.js`) and sample generator |

## Method summary

| Component | Weight | Idea |
|---|---|---|
| Trapped-side pressure | 35% | New OI tagged to buyers if premium rose, to writers if it fell. Losing call writers and put buyers add upside pressure; losing put writers and call buyers add downside pressure. |
| Session OI flow | 25% | Buildup/covering/unwinding near the money since the first snapshot of the day |
| Last-interval OI flow | 15% | Same, for the last interval only |
| Estimated gamma | 10% | Black-Scholes gamma × OI. The sign depends on the dealer assumption (A/B switch). |
| FII positioning | 15% | Previous day's FII index futures and options tilt |

Score above +0.25 is Bullish and below −0.25 Bearish. Confidence reflects how many components agree, and stays Low until 3 snapshots exist that day. Weights are starting guesses; use the Accuracy tab to decide which components to keep.
