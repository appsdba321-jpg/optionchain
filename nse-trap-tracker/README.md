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

## Daily routine

1. On nseindia.com, open **Option Chain**, select the symbol (e.g. NIFTY) and the **nearest expiry**, then click **Download (.csv)**.
   **One file is enough.** The file's "Chng in OI" and "Chng" columns let the tool compare with the previous close. Extra downloads later the same day are optional and add intraday components.
2. In the site, go to **Upload**, select one or more downloaded files, check the symbol, expiry, time and spot, then click **Save snapshots**.
   - Symbol and expiry are read from NSE's file name (`option-chain-ED-NIFTY-11-Dec-2026.csv`).
   - Time defaults to when the file was saved on your device. If you rename files to include `_YYYY-MM-DD_HHMM` (IST), that time is used instead.
   - NSE's CSV has no underlying price, so spot is estimated from put-call parity near the money. You can override it.
3. Optional: after market close, download **Participant wise Open Interest** (`fao_participant_oi_DDMMYYYY.csv`) from NSE's derivatives reports and upload it. It is used as background for the **next** trading day.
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

| Component | Weight | Needs | Idea |
|---|---|---|---|
| OI flow vs previous close | 30% | 1 file | Buildup/covering/unwinding within ±3% of spot, from the file's "Chng in OI" and "Chng" columns |
| Writers caught by today's move | 25% | 1 file | Share of today's new call (or put) writing at strikes spot has crossed since the previous close |
| Trapped positions | 20% | 2+ files same day | New OI between uploads tagged to buyers if premium rose, writers if it fell; losing sides add pressure |
| OI flow since last upload | 10% | 2+ files same day | Same as flow, for the last interval |
| Estimated gamma | 10% | 1 file | Black-Scholes gamma × OI. The sign depends on the dealer assumption (A/B switch). |
| FII positioning | 5% | participant file | Previous day's FII index futures and options tilt |

Weights are re-normalised over the components that apply. Score above +0.25 is Bullish and below −0.25 Bearish. Confidence reflects how many components agree; a single upload is capped at Medium. The Accuracy tab also scores each bias against your **next upload**, so a once-a-day routine still builds a track record. Weights are starting guesses; use the Accuracy tab to decide which components to keep.
