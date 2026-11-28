// Notification channels + dedupe. Secrets live only in Edge Function env (never in the client).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

export interface Message { eventKey: string; title: string; body: string; early: boolean; type: string }
export interface Prefs {
  user_id: string; telegram_enabled: boolean; telegram_chat_id: string | null; email_enabled: boolean; email: string | null;
  push_enabled: boolean; push_subscriptions: PushSubscriptionJSON[]; events: string[];
}
interface PushSubscriptionJSON { endpoint: string; keys: { p256dh: string; auth: string } }

const header = (m: Message) => `LEVERAGE RADAR${m.early ? " · Early Warning" : ""}`;

export async function sendTelegram(chatId: string, text: string) {
  const token = Deno.env.get("TELEGRAM_BOT_TOKEN");
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN not configured");
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  });
  if (!res.ok) throw new Error(`telegram HTTP ${res.status}: ${await res.text()}`);
}

export async function sendEmail(to: string, subject: string, text: string) {
  const key = Deno.env.get("RESEND_API_KEY"), from = Deno.env.get("EMAIL_FROM") ?? "Leverage Radar <alerts@resend.dev>";
  if (!key) throw new Error("RESEND_API_KEY not configured");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [to], subject, text }),
  });
  if (!res.ok) throw new Error(`email HTTP ${res.status}: ${await res.text()}`);
}

let vapidReady = false;
export async function sendPush(sub: PushSubscriptionJSON, payload: Record<string, unknown>) {
  if (!vapidReady) {
    const pub = Deno.env.get("VAPID_PUBLIC_KEY"), priv = Deno.env.get("VAPID_PRIVATE_KEY");
    if (!pub || !priv) throw new Error("VAPID keys not configured");
    webpush.setVapidDetails(Deno.env.get("VAPID_SUBJECT") ?? "mailto:admin@example.com", pub, priv);
    vapidReady = true;
  }
  await webpush.sendNotification(sub as never, JSON.stringify(payload));
}

/**
 * Deliver to every enabled channel exactly once per (user, eventKey, channel):
 * a log row is inserted first under a UNIQUE constraint — only the inserter sends.
 */
export async function deliver(db: SupabaseClient, prefs: Prefs, m: Message): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  if (!prefs.events.includes(m.type)) return result;
  const channels: Array<["telegram" | "email" | "push", () => Promise<void>]> = [];
  const text = `${header(m)}\n\n${m.title}\n\n${m.body}`;
  if (prefs.telegram_enabled && prefs.telegram_chat_id) channels.push(["telegram", () => sendTelegram(prefs.telegram_chat_id!, text)]);
  if (prefs.email_enabled && prefs.email) channels.push(["email", () => sendEmail(prefs.email!, `[Leverage Radar]${m.early ? " Early Warning:" : ""} ${m.title}`, text)]);
  if (prefs.push_enabled && prefs.push_subscriptions?.length) channels.push(["push", async () => {
    let okCount = 0; const errs: string[] = [];
    for (const s of prefs.push_subscriptions) { try { await sendPush(s, { title: m.title, body: m.body.slice(0, 240), tag: m.eventKey, early: m.early }); okCount++; } catch (e) { errs.push((e as Error).message); } }
    if (!okCount) throw new Error(errs.join("; ") || "no subscriptions");
  }]);
  for (const [ch, send] of channels) {
    const { data, error } = await db.from("notification_logs")
      .insert({ user_id: prefs.user_id, event_key: m.eventKey, channel: ch, title: m.title, body: m.body })
      .select("id").maybeSingle();
    let id = data?.id as string | undefined;
    if (error?.code === "23505") {
      // already logged: retry only a previously FAILED delivery (cron retries), never resend a sent one
      const { data: prev } = await db.from("notification_logs").update({ status: "pending", error: null })
        .eq("user_id", prefs.user_id).eq("event_key", m.eventKey).eq("channel", ch).eq("status", "failed").select("id").maybeSingle();
      if (!prev) { result[ch] = "duplicate"; continue; }
      id = prev.id;
    } else if (error || !id) { result[ch] = `log error: ${error?.message}`; continue; }
    try {
      await send();
      await db.from("notification_logs").update({ status: "sent", sent_at: new Date().toISOString() }).eq("id", id);
      result[ch] = "sent";
    } catch (e) {
      await db.from("notification_logs").update({ status: "failed", error: (e as Error).message }).eq("id", id);
      result[ch] = "failed";
    }
  }
  return result;
}
