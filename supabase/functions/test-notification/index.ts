// Called from Settings by a signed-in user to verify their channels. Uses the caller's JWT.
import { createClient } from "npm:@supabase/supabase-js@2";
import { cors, json, serviceClient } from "../_shared/db.ts";
import { deliver, type Prefs } from "../_shared/notify/index.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const jwt = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!jwt) return json({ error: "unauthorized" }, 401);
  const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: `Bearer ${jwt}` } } });
  const { data: { user } } = await userClient.auth.getUser(jwt);
  if (!user) return json({ error: "unauthorized" }, 401);
  const db = serviceClient();
  const { data: prefs } = await db.from("notification_preferences").select("*").eq("user_id", user.id).single();
  if (!prefs) return json({ error: "no preferences" }, 400);
  const key = `test:${user.id}:${Date.now()}`;
  const res = await deliver(db, { ...(prefs as Prefs), events: ["test"] }, {
    type: "test", eventKey: key, early: false, title: "Test notification",
    body: "LEVERAGE RADAR\n\nהערוץ הוגדר בהצלחה ✅",
  });
  return json({ result: res });
});
