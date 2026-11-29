# Leverage Radar

A quantitative system for managing a QLD (2×) / TQQQ (3×) allocation based on QQQ realized volatility.
**Research, tracking and signals only. It never places trades.**

```
supabase/
  migrations/                 schema, RLS, immutability triggers, Cron jobs
  functions/
    _shared/core/             the quant engine (pure TS, used by both the Edge Functions and the browser)
      volatility.ts           RV(N) = sqrt(252/N · Σr²) — RMS, no mean subtraction
      strategy.ts             adaptive rule, no-trade band, effective leverage
      calendar.ts             NYSE calendar: holidays, half days, special closures, DST
      signals.ts              HOLD / INCREASE / REDUCE / MONTHLY REBALANCE + explanations + alert events
      tracker.ts              daily model portfolio (incremental, same logic as the backtest)
      backtest.ts             backtest, benchmarks, Grid Search, Walk-Forward, overfitting warnings
      drag.ts / portfolio.ts / validate.ts
    _shared/providers/        swappable data layer: Tiingo (primary) → Yahoo (fallback), retries
    _shared/notify/           Telegram / Resend email / Web Push + per-event deduplication
    daily-update/             8-step daily pipeline
    backfill/                 full history load
    test-notification/        channel test from the Settings screen
web/                          React + TS + Tailwind + Lightweight Charts, PWA, Hebrew RTL, dark/light
tests/                        59 tests (vitest) — engine + real migration in embedded Postgres
```

## Three ways to run it

| Version | Alerts | Setup |
|---|---|---|
| **GitHub only (recommended)** — Actions + Pages | Telegram | ~10 minutes, see [SETUP-GITHUB.md](SETUP-GITHUB.md) |
| Supabase + Vercel — full | Telegram / email / Push | ~30 minutes, below |
| Claude Artifact | None (displayed on the page) | Already published |

## Supabase deployment (~20 minutes)

1. **Supabase**: create a project. Then:
   ```bash
   npm i -g supabase && supabase login && supabase link --project-ref <ref>
   supabase db push            # runs both migrations
   ```
   Before `20261129000002_cron.sql`, store the secrets in Vault (SQL Editor):
   ```sql
   select vault.create_secret('https://<ref>.supabase.co', 'project_url');
   select vault.create_secret('<long-random-string>', 'cron_secret');
   ```
2. **Function secrets** (stored server-side only, never sent to the client):
   ```bash
   npx web-push generate-vapid-keys
   supabase secrets set CRON_SECRET=<same string> TIINGO_API_KEY=<key> DATA_PROVIDER=tiingo \
     TELEGRAM_BOT_TOKEN=<from @BotFather> RESEND_API_KEY=<key> EMAIL_FROM="Leverage Radar <alerts@your-domain>" \
     VAPID_PUBLIC_KEY=<pub> VAPID_PRIVATE_KEY=<priv> VAPID_SUBJECT=mailto:you@example.com
   supabase functions deploy daily-update backfill test-notification
   ```
3. **Load history** (one time):
   ```bash
   curl -X POST https://<ref>.supabase.co/functions/v1/backfill -H "Authorization: Bearer <CRON_SECRET>" -d '{}'
   ```
4. **Frontend**: Vercel/Netlify/Cloudflare Pages with root directory `web`, build command `npm run build`, output `dist`.
   Environment variables: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_VAPID_PUBLIC_KEY`. Add an SPA rewrite to `/index.html`.
5. In Supabase Auth → URL Configuration, set the site URL to your domain. Sign up, then go to Settings → enter your Telegram chat ID → "Test".

Schedule (UTC): 22:15 main run, 23:45 and 02:30 retries, 14:00 watchdog. The function works out the correct New York session itself (DST, holidays, 13:00 half days) and is idempotent.

## Status — what works and what needs setup

| Component | Status |
|---|---|
| Quant engine (RV, strategies, band, calendar, signals, drag, tax, backtest, Grid/WF) | ✅ Working, 53 unit tests, look-ahead test included |
| DB schema, RLS, signal/version immutability, notification dedupe | ✅ Tested on a real migration (embedded Postgres) |
| Edge Functions (daily, backfill, test) | ✅ Pass `deno check` · ⚠️ not yet run against a live Supabase project |
| Market data | ⚠️ Needs `TIINGO_API_KEY` (free tier is enough). Yahoo serves as a fallback on an unofficial API, subject to its terms of use |
| Telegram / email / Push | ⚠️ Need Bot Token / Resend key / VAPID keys. iOS Push only works once the app is added to the Home Screen (iOS 16.4+) |
| Frontend (6 screens, mobile/desktop, dark/light) | ✅ Builds; all screens checked in a headless browser against mocked data |
| Cron | ⚠️ Requires the Vault secrets before the second migration |

### Design decisions worth knowing
- **Prices**: RV and performance use adjusted closes (splits + dividends). Personal portfolio valuation and theoretical fills use actual prices (raw close / next open).
- **Rebalance days** come from the exchange calendar, not by peeking at the next bar. A decision at close t executes at open t+1.
- **Actual weight**: if you enter a personal portfolio, status is computed from it; otherwise from the strategy's model portfolio, which drifts daily between rebalances.
- **Early Warning** fires mid-month only when the deviation exceeds max(band, 5pp), so a zero-band strategy doesn't warn on every daily drift. The official check uses the exact band.
- **Tax in the backtest**: 25% (configurable) on realized gains at each rebalance, with loss carry-forward. Pre-tax and after-tax results are shown separately.
- **Signals** are append-only: a DB trigger blocks updates and deletes. Changing parameters creates a new version.
- Backtests start at TQQQ inception (2010-02). Pre-inception data is never synthesized.

## Development
```bash
npm i && npm test && npm run typecheck
cp web/.env.example web/.env.local && npm run dev
```
