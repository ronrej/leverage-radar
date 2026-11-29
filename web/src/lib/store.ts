// Artifact-mode persistence: the viewer's private db subtree (data/users/<id>/...), memory fallback.
import type { Bar, Sym } from "@core";

interface DocSnap { id: string; exists: boolean; data(): Record<string, unknown> | undefined }
interface Coll { doc(id: string): { get(): Promise<DocSnap>; set(d: Record<string, unknown>): Promise<void>; delete(): Promise<void> }; limit(n: number): { get(): Promise<{ docs: DocSnap[] }> } }
interface DB { collection(p: string): Coll }
type ClaudeWin = { claude?: { use(n: string): Promise<unknown> } };

const mem = new Map<string, Record<string, unknown>>();
const STATIC = import.meta.env.VITE_STATIC === "1";
const LS = "lr_doc_";
let connP: Promise<{ coll: Coll } | null> | null = null;

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
}

export function connect() {
  if (!connP) connP = (async () => {
    if (STATIC) return null;
    const c = (window as unknown as ClaudeWin).claude;
    if (!c?.use) return null;
    const [db, user] = await withTimeout(Promise.all([c.use("db") as Promise<DB | null>, c.use("user") as Promise<{ id(): Promise<string | null> } | null>]), 10000, [null, null] as [DB | null, null]);
    if (!db || !user) return null;
    const uid = await user.id();
    if (!uid) return null;
    return { coll: db.collection("data/users/" + uid) };
  })().catch(() => null);
  return connP;
}

export async function persistent() { if (STATIC) { try { localStorage.setItem("lr_probe", "1"); return true; } catch { return false; } } return !!(await connect()); }

let allDocsP: Promise<Map<string, Record<string, unknown>>> | null = null;
async function allDocs() {
  if (!allDocsP) allDocsP = (async () => {
    if (STATIC) {
      try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i)!; if (k.startsWith(LS)) mem.set(k.slice(LS.length), JSON.parse(localStorage.getItem(k)!)); } } catch { /* storage unavailable */ }
      return mem;
    }
    const c = await connect();
    if (!c) return mem;
    const snap = await c.coll.limit(1000).get();
    const m = new Map<string, Record<string, unknown>>();
    for (const d of snap.docs) if (d.exists) m.set(d.id, d.data() ?? {});
    return m;
  })();
  return allDocsP;
}

const queues = new Map<string, Promise<void>>();
async function write(id: string, body: Record<string, unknown> | null) {
  const docs = await allDocs();
  if (body) docs.set(id, body); else docs.delete(id);
  if (STATIC) { try { if (body) localStorage.setItem(LS + id, JSON.stringify(body)); else localStorage.removeItem(LS + id); } catch { /* quota / private mode */ } return; }
  const c = await connect();
  if (!c) return;
  const prev = queues.get(id) ?? Promise.resolve();
  const next = prev.then(() => (body ? c.coll.doc(id).set(body) : c.coll.doc(id).delete()));
  queues.set(id, next.catch(() => undefined));
  await next;
}

export async function getJSON<T>(key: string, fallback: T): Promise<T> {
  const d = (await allDocs()).get("kv_" + key);
  if (!d || typeof d.json !== "string") return fallback;
  try { return JSON.parse(d.json) as T; } catch { return fallback; }
}
export async function setJSON(key: string, value: unknown) { await write("kv_" + key, { json: JSON.stringify(value), updated: new Date().toISOString() }); }

// Prices: one doc per symbol-year, compact CSV string "date,o,h,l,c,adj\n..."
const enc = (b: Bar) => [b.date, b.open, b.high, b.low, b.close, b.adjClose].map((x) => (typeof x === "number" ? +x.toPrecision(10) : x)).join(",");
export async function loadPrices(): Promise<Record<Sym, Bar[]>> {
  const out = { QQQ: [], QLD: [], TQQQ: [], SPY: [] } as Record<Sym, Bar[]>;
  if (STATIC) {
    await Promise.all((Object.keys(out) as Sym[]).map(async (s) => {
      const res = await fetch(`./data/prices/${s}.csv`, { cache: "no-cache" }).catch(() => null);
      if (!res?.ok) return;
      for (const line of (await res.text()).trim().split("\n").slice(1)) {
        const [date, o, h, l, c, a] = line.split(",");
        if (date) out[s].push({ date, open: +o, high: +h, low: +l, close: +c, adjClose: +a });
      }
    }));
    return out;
  }
  for (const [id, d] of await allDocs()) {
    const m = /^px_(QQQ|QLD|TQQQ|SPY)_\d{4}$/.exec(id);
    if (!m || typeof d.csv !== "string") continue;
    for (const line of d.csv.split("\n")) {
      const [date, o, h, l, c, a] = line.split(",");
      if (date) out[m[1] as Sym].push({ date, open: +o, high: +h, low: +l, close: +c, adjClose: +a });
    }
  }
  for (const s of Object.keys(out) as Sym[]) out[s].sort((a, b) => a.date.localeCompare(b.date));
  return out;
}

/** Merge bars into storage (upsert by date). Returns rows written. */
export async function savePrices(sym: Sym, bars: Bar[], replace = false) {
  const existing = replace ? [] : (await loadPrices())[sym];
  const byDate = new Map(existing.map((b) => [b.date, b]));
  for (const b of bars) byDate.set(b.date, b);
  const years = new Map<string, Bar[]>();
  for (const b of [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))) {
    const y = b.date.slice(0, 4); if (!years.has(y)) years.set(y, []); years.get(y)!.push(b);
  }
  if (replace) for (const id of [...(await allDocs()).keys()]) if (id.startsWith(`px_${sym}_`) && !years.has(id.slice(-4))) await write(id, null);
  const touched = new Set(bars.map((b) => b.date.slice(0, 4)));
  for (const [y, list] of years) if (replace || touched.has(y)) await write(`px_${sym}_${y}`, { csv: list.map(enc).join("\n") });
  return byDate.size;
}

export async function clearSymbol(sym: Sym) {
  for (const id of [...(await allDocs()).keys()]) if (id.startsWith(`px_${sym}_`)) await write(id, null);
}
