// Entry point for GitHub Actions:  node jobs/daily.ts [--force] [--test] [--find-chat-id]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { chain } from "./providers.ts";
import { parseHoldings, runDaily, type IO } from "./lib.ts";

const env = process.env;
const args = new Set(process.argv.slice(2));
const token = env.TELEGRAM_BOT_TOKEN, chatId = env.TELEGRAM_CHAT_ID;

if (args.has("--find-chat-id")) {
  if (!token) { console.error("Set the TELEGRAM_BOT_TOKEN secret first."); process.exit(1); }
  const r = await (await fetch(`https://api.telegram.org/bot${token}/getUpdates`)).json() as { result?: Array<{ message?: { chat: { id: number; first_name?: string; username?: string } } }> };
  const chats = new Map((r.result ?? []).filter((u) => u.message).map((u) => [u.message!.chat.id, u.message!.chat]));
  if (!chats.size) console.log("No messages found. Open your bot in Telegram, press Start / send any message, then run this again.");
  for (const [id, c] of chats) console.log(`CHAT ID: ${id}   (${c.first_name ?? ""} @${c.username ?? ""})`);
  process.exit(0);
}

const io: IO = {
  readText: async (p) => { try { return await readFile(p, "utf8"); } catch { return null; } },
  writeText: async (p, t) => { await mkdir(dirname(p), { recursive: true }); await writeFile(p, t); },
  send: async (text) => {
    if (!token || !chatId) throw new Error("TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set");
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    });
    if (!res.ok) throw new Error(`telegram HTTP ${res.status}: ${await res.text()}`);
  },
  log: (m) => console.log(m),
};

const run = await runDaily(io, {
  now: new Date(), providers: chain(env), force: args.has("--force"), test: args.has("--test"),
  alertStrategies: (env.ALERT_STRATEGIES || "rv15_adaptive").split(",").map((s) => s.trim()).filter(Boolean),
  holdings: parseHoldings(env.HOLDINGS),
});
console.log(JSON.stringify({ status: run.status, session: run.session_date, error: run.error, telegram: run.details.telegram, today: run.details.today }, null, 2));
if (run.status === "failed") process.exit(1);
