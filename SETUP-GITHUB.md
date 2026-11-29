# Leverage Radar: a real site with Telegram alerts (GitHub only)

Every US trading day, after the close, GitHub Actions pulls market data, checks it, computes volatility, targets and signals, sends you Telegram alerts and updates the site. This works even when your computer and phone are off. It's free and needs no server or database.

Setup takes about 10 minutes and is done once.

## 1. Telegram bot (2 min)
1. In Telegram, open **@BotFather** → `/newbot` → pick a name. Copy the **token** you get back.
2. Open your new bot and press **Start**. The bot can't message you until you do this.

## 2. GitHub repository (3 min)
1. On github.com, create a new **Public** repository named `leverage-radar`, empty, without a README.
2. Unzip the archive and run, from inside the folder:
   ```bash
   git init && git add . && git commit -m "Leverage Radar"
   git branch -M main
   git remote add origin https://github.com/<your-username>/leverage-radar.git
   git push -u origin main
   ```
   (Or use GitHub Desktop: Add existing repository → Publish.)

## 3. Secrets (2 min)
In the repository: **Settings → Secrets and variables → Actions → New repository secret**

| Name | Value | Required |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | The token from BotFather | ✅ |
| `TELEGRAM_CHAT_ID` | See below | ✅ |
| `TIINGO_API_KEY` | A free key from tiingo.com (the most reliable data). Without it: Yahoo, then Stooq | Recommended |
| `HOLDINGS` | e.g. `QLD:300,TQQQ:400`. Sends an alert when your actual portfolio is outside the band on rebalance day | Optional |

**Getting the Chat ID:** Actions → **Daily update** → Run workflow → choose `find-chat-id` → open the log. Copy the number after `CHAT ID:` into the `TELEGRAM_CHAT_ID` secret.

Optional: under the **Variables** tab, set `ALERT_STRATEGIES` = `rv15_adaptive,rv20_conservative` to get alerts for both strategies. The default is RV15 only.

## 4. Turn on the site (1 min)
**Settings → Pages → Build and deployment → Source: GitHub Actions**

## 5. First run (2 min)
1. Actions → **Daily update** → Run workflow → `test-telegram`. A test message should arrive in Telegram.
2. Actions → **Daily update** → Run workflow → `update`. This loads the full history (QQQ from 1999) and records historical signals.
3. **Deploy site** runs on its own when that finishes. The site is at:
   `https://<your-username>.github.io/leverage-radar/`
4. On iPhone: Safari → Share → **Add to Home Screen**.

That's it. From now on it runs automatically every trading day.

## When alerts arrive
- **Every month-end rebalance day:** an official signal (`Monthly Rebalance Signal`) or a `HOLD` confirmation. Execute at the next open.
- **During the month (Early Warning):** RV15 crossing 25% or 30%, a target change of 20pp or more, or a volatility spike.
- **Data stale or invalid:** an alert, and no new signal is produced.
- Each event is sent only once.

## Good to know
- Times (UTC): 22:20 main run, 23:50 and 02:35 retries. GitHub sometimes delays scheduled runs by a few minutes. The job works out the correct New York session itself, accounting for daylight saving time, holidays and half days, and is idempotent.
- If the data commit fails with a permissions error: Settings → Actions → General → Workflow permissions → **Read and write**.
- GitHub disables scheduled runs in a repository with no activity for 60 days. The daily data commit counts as activity.
- The site is public, but it only contains market data and signals. Your personal portfolio is stored only in your browser, and the `HOLDINGS` secret is never exposed.
- Signals are append-only: they're never rewritten, and history doesn't change.
