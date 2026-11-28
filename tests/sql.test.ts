// Runs the real migration inside embedded Postgres (PGlite) with minimal Supabase stubs,
// then verifies immutability, append-only signals, dedupe and RLS isolation.
import { describe, expect, it, beforeAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const STUBS = `
create schema auth;
create table auth.users (id uuid primary key, email text);
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create role authenticated; create role anon; create role service_role bypassrls;
grant usage on schema public to authenticated;
`;
const U1 = "11111111-1111-1111-1111-111111111111", U2 = "22222222-2222-2222-2222-222222222222";
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(STUBS);
  await db.exec(readFileSync("supabase/migrations/20261129000001_init.sql", "utf8"));
  await db.exec(`grant select, insert, update, delete on all tables in schema public to authenticated;`);
  await db.exec(`insert into auth.users values ('${U1}','a@x.com'), ('${U2}','b@x.com');`);
}, 60000);

const asUser = async <T>(uid: string, fn: () => Promise<T>) => {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
  try { return await fn(); } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`); }
};

describe("database schema", () => {
  it("seeds both default strategies and auto-creates user rows", async () => {
    const c = await db.query<{ key: string }>(`select key from strategy_configs order by key`);
    expect(c.rows.map((r) => r.key)).toEqual(["rv15_adaptive", "rv20_conservative"]);
    const s = await db.query(`select * from user_settings`);
    expect(s.rows.length).toBe(2);
  });
  it("strategy versions are immutable", async () => {
    await expect(db.exec(`update strategy_configs set params = '{"window":10}' where key='rv15_adaptive'`)).rejects.toThrow(/immutable/);
    await db.exec(`update strategy_configs set tracked = true where key='rv15_adaptive'`); // non-param fields ok
  });
  it("signals are append-only, deduped by event_key, and not deletable", async () => {
    const id = (await db.query<{ id: string }>(`select id from strategy_configs where key='rv15_adaptive'`)).rows[0].id;
    const ins = `insert into strategy_signals (event_key, signal_date, config_id, strategy_key, strategy_version, kind, status, rv, prev_tqqq, new_tqqq, reason)
      values ('official:rv15_adaptive:v1:2026-11-30','2026-11-30','${id}','rv15_adaptive',1,'official','MONTHLY_REBALANCE',0.28,0.7,0.4,'x') on conflict (event_key) do nothing`;
    await db.exec(ins); await db.exec(ins);
    expect((await db.query(`select * from strategy_signals`)).rows.length).toBe(1);
    await expect(db.exec(`update strategy_signals set new_tqqq = 0.9`)).rejects.toThrow(/cannot be modified/);
    await db.exec(`update strategy_signals set exec_price_qld = 100, exec_price_tqqq = 50`); // fill allowed
    await expect(db.exec(`delete from strategy_signals`)).rejects.toThrow(/not allowed/);
  });
  it("notification logs are unique per user/event/channel", async () => {
    const q = `insert into notification_logs (user_id, event_key, channel) values ('${U1}','rebalance_day:x:2026-11-30','telegram')`;
    await db.exec(q);
    await expect(db.exec(q)).rejects.toThrow(/duplicate|unique/);
  });
  it("RLS isolates user data and blocks client writes to market data", async () => {
    await asUser(U1, () => db.exec(`insert into portfolio_holdings (user_id, symbol, units, cost_basis) values ('${U1}','QLD',10,500)`));
    const mine = await asUser(U1, () => db.query(`select * from portfolio_holdings`));
    const theirs = await asUser(U2, () => db.query(`select * from portfolio_holdings`));
    expect(mine.rows.length).toBe(1); expect(theirs.rows.length).toBe(0);
    await expect(asUser(U2, () => db.exec(`insert into portfolio_holdings (user_id, symbol, units) values ('${U1}','TQQQ',1)`))).rejects.toThrow(/row-level security/);
    await expect(asUser(U1, () => db.exec(`insert into market_prices (symbol,date,open,high,low,close,adj_close,source) values ('QQQ','2026-11-27',1,1,1,1,1,'x')`))).rejects.toThrow(/row-level security/);
    const sig = await asUser(U2, () => db.query(`select * from strategy_signals`));
    expect(sig.rows.length).toBe(1); // shared read
    await expect(asUser(U1, () => db.exec(`insert into strategy_configs (key,name,version,params,is_default,created_by) values ('x','x',1,'{}',true,'${U1}')`))).rejects.toThrow(/row-level security/);
    await asUser(U1, () => db.exec(`insert into strategy_configs (key,name,version,params,is_default,created_by) values ('custom','c',1,'{}',false,'${U1}')`));
  });
});
