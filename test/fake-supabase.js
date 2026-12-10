// Test double for js/supabase.js: an in-memory Supabase that speaks the subset of the
// supabase-js query builder app.js uses. Seeded from window.__SEED (injected by the
// harness before the page scripts run). Every mutation is appended to window.__FAKE.log.
const OWNER = "30cbcbfa-7261-47de-8c91-3d97557fc5f9";
const seed = window.__SEED || { tasks: [], jobs: [], meetings: [], bills: [], accounts: [], payments: [], prefs: [] };
const tables = {
  fm_tasks: seed.tasks.map((r) => ({ ...r })),
  fm_jobs: seed.jobs.map((r) => ({ ...r })),
  fm_meetings: seed.meetings.map((r) => ({ ...r })),
  fm_moves: [],
  fm_meeting_rules: [],
  fm_bills: (seed.bills || []).map((r) => ({ ...r })),
  fm_accounts: (seed.accounts || []).map((r) => ({ ...r })),
  fm_bill_payments: (seed.payments || []).map((r) => ({ ...r })),
  fm_prefs: (seed.prefs || []).map((r) => ({ ...r })),
};
const log = [];
const reads = {};   // how many SELECTs each table has answered — the checks use it to catch reload storms
// Live channels behave like the real client where it matters: taking a channel down reports CLOSED to its own
// callback (supabase-js does exactly that — it is what fed the 3-second reconnect loop fixed in v57).
const live = { made: 0, removed: 0, open: [] };
const maxId = (t) => Math.max(0, ...tables[t].map((r) => Number(r.id) || 0)) + 1;
let nextId = { fm_tasks: maxId("fm_tasks"), fm_moves: 1, fm_meeting_rules: 1, fm_bills: maxId("fm_bills"), fm_accounts: maxId("fm_accounts"), fm_bill_payments: maxId("fm_bill_payments") };
window.__FAKE = { tables, log, nextId, reads, live,
  // a row changed on the server: tell every open channel that listens to that table
  emit: (table) => live.open.slice().forEach((ch) => ch.hooks.filter((h) => h.table === table).forEach((h) => h.fn({ table }))),
  // drop the connection: every open channel reports the status (CLOSED · CHANNEL_ERROR · TIMED_OUT)
  drop: (status = "CHANNEL_ERROR") => live.open.slice().forEach((ch) => ch.cb && ch.cb(status)),
};

const cmp = (a, b) => (a == null && b == null ? 0 : a == null ? -1 : b == null ? 1 : a < b ? -1 : a > b ? 1 : 0);

class Builder {
  constructor(table) { this.table = table; this.filters = []; this.orders = []; this.op = "select"; this.payload = null; this.cols = "*"; this.wantSingle = false; this.maybe = false; this.lim = null; this.returning = false; }
  select(cols) { if (this.op === "select") this.cols = cols || "*"; else this.returning = true; return this; }
  insert(row) { this.op = "insert"; this.payload = row; return this; }
  upsert(row) { this.op = "upsert"; this.payload = row; return this; }
  update(patch) { this.op = "update"; this.payload = patch; return this; }
  delete() { this.op = "delete"; return this; }
  eq(k, v) { this.filters.push((r) => r[k] === v); return this; }
  neq(k, v) { this.filters.push((r) => r[k] !== v); return this; }
  gte(k, v) { this.filters.push((r) => cmp(r[k], v) >= 0); return this; }
  lte(k, v) { this.filters.push((r) => cmp(r[k], v) <= 0); return this; }
  lt(k, v) { this.filters.push((r) => cmp(r[k], v) < 0); return this; }
  gt(k, v) { this.filters.push((r) => cmp(r[k], v) > 0); return this; }
  in(k, arr) { this.filters.push((r) => arr.includes(r[k])); return this; }
  is(k, v) { this.filters.push((r) => (v === null ? r[k] == null : r[k] === v)); return this; }
  or() { return this; }
  order(k, opts = {}) { this.orders.push([k, opts.ascending === false ? -1 : 1, opts.nullsFirst]); return this; }
  limit(n) { this.lim = n; return this; }
  single() { this.wantSingle = true; return this; }
  maybeSingle() { this.wantSingle = true; this.maybe = true; return this; }
  _rows() { let rows = tables[this.table].filter((r) => this.filters.every((f) => f(r))); for (const [k, dir, nf] of this.orders.slice().reverse()) rows = rows.slice().sort((a, b) => { if (a[k] == null && b[k] != null) return nf ? -1 : 1; if (b[k] == null && a[k] != null) return nf ? 1 : -1; return cmp(a[k], b[k]) * dir; }); if (this.lim) rows = rows.slice(0, this.lim); return rows; }
  async _run() {
    const t = this.table;
    if (!tables[t]) return { data: null, error: { message: "no such table " + t } };
    // a check can make the next N reads / writes of a table fail: window.__FAKE.fail = { "fm_tasks:select": 1 }
    const fk = t + ":" + this.op, fail = window.__FAKE.fail || {};
    if (fail[fk] > 0) { fail[fk]--; return { data: null, error: { message: "simulated outage" } }; }
    if (this.op === "select") {
      reads[t] = (reads[t] || 0) + 1;
      const rows = this._rows().map((r) => ({ ...r }));
      if (this.wantSingle) return { data: rows[0] ?? null, error: rows.length || this.maybe ? null : { message: "no rows" } };
      return { data: rows, error: null };
    }
    if (this.op === "insert") {
      const rowsIn = Array.isArray(this.payload) ? this.payload : [this.payload];
      const out = rowsIn.map((r) => {
        const now = new Date().toISOString();
        const row = { user_id: OWNER, created_at: now, updated_at: now, ...r };
        if (t === "fm_prefs") { delete row.id; }
        else if (nextId[t] != null) row.id = row.id ?? nextId[t]++;
        else row.id = row.id ?? nextId.fm_meeting_rules++;
        if (t === "fm_bills") { row.deleted_at ??= null; row.recur ??= "monthly"; row.remind_days ??= 2; row.autopay ??= false; row.sort ??= 0; row.photo ??= null; row.notes ??= null; row.ended_on ??= null; row.account_id ??= null; row.domain ??= null; }
        if (t === "fm_bill_payments") { row.paid_at ??= now; row.source ??= "app"; row.amount ??= null; row.note ??= null; if (tables[t].some((x) => x.bill_id === row.bill_id && x.due_date === row.due_date)) return null; }
        if (t === "fm_meeting_rules") { row.hidden ??= false; row.hide_from ??= null; row.attending ??= true; }
        if (t === "fm_tasks") { row.start_at ??= null; row.status ??= "not_started"; row.priority ??= "normal"; row.bucket ??= "work"; row.planned ??= false; row.confirmed ??= false; row.nag_hours ??= 0; row.sort ??= 0; row.deleted_at ??= null; row.done_at ??= null; row.scheduled_date ??= null; row.size ??= null; }
        tables[t].push(row); return row;
      });
      if (out.some((r) => r === null)) return { data: null, error: { message: "duplicate key value violates unique constraint" } };
      log.push({ table: t, op: "insert", rows: out.map((r) => ({ ...r })) });
      return { data: this.wantSingle ? { ...out[0] } : out.map((r) => ({ ...r })), error: null };
    }
    if (this.op === "upsert") {
      const rowsIn = Array.isArray(this.payload) ? this.payload : [this.payload];
      for (const r of rowsIn) {
        const hit = t === "fm_prefs" ? tables[t].find((x) => x.key === r.key) : tables[t].find((x) => x.id === r.id);
        if (hit) Object.assign(hit, r); else tables[t].push({ user_id: OWNER, updated_at: new Date().toISOString(), ...r });
      }
      log.push({ table: t, op: "upsert", rows: rowsIn });
      return { data: null, error: null };
    }
    if (this.op === "update") {
      const rows = this._rows();
      rows.forEach((r) => Object.assign(r, this.payload, { updated_at: new Date().toISOString() }));
      log.push({ table: t, op: "update", patch: { ...this.payload }, ids: rows.map((r) => r.id) });
      if (this.returning && this.wantSingle) return { data: rows[0] ? { ...rows[0] } : null, error: rows[0] ? null : { message: "no rows" } };
      return { data: this.returning ? rows.map((r) => ({ ...r })) : null, error: null };
    }
    if (this.op === "delete") {
      const rows = this._rows(); const ids = new Set(rows.map((r) => r.id));
      tables[t] = tables[t].filter((r) => !ids.has(r.id));
      log.push({ table: t, op: "delete", ids: [...ids] });
      return { data: null, error: null };
    }
    return { data: null, error: { message: "unsupported" } };
  }
  then(res, rej) { return this._run().then(res, rej); }
  catch(rej) { return this._run().catch(rej); }
}

const session = { access_token: "fake-jwt", user: { id: OWNER, email: "adam@example.test" } };
export const db = {
  from: (table) => new Builder(table),
  // fm_stamp: "has anything changed?" in one small answer. Off unless a check turns it on (window.__FAKE.stamp = true) — then it
  // answers like the real function would: the same text until any row in any table changes. window.__FAKE.stamps counts the asks.
  rpc: async (name) => {
    if (name !== "fm_stamp" || !window.__FAKE.stamp) return { data: null, error: { message: "function not found" } };
    window.__FAKE.stamps = (window.__FAKE.stamps || 0) + 1;
    return { data: JSON.stringify(tables).length + ":" + JSON.stringify(tables).split("").reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7), error: null };
  },
  auth: {
    getSession: async () => ({ data: { session }, error: null }),
    onAuthStateChange: (cb) => { setTimeout(() => cb("SIGNED_IN", session), 0); return { data: { subscription: { unsubscribe() {} } } }; },
    signInWithPassword: async () => ({ data: { session }, error: null }),
    signOut: async () => ({ error: null }),
  },
  channel: (name) => {
    live.made++;
    return { name, cb: null, hooks: [],
      on(_type, filter, fn) { this.hooks.push({ table: filter && filter.table, fn }); return this; },
      subscribe(cb) { this.cb = cb; live.open.push(this); if (cb) setTimeout(() => cb("SUBSCRIBED"), 0); return this; } };
  },
  removeChannel: (ch) => { live.removed++; live.open = live.open.filter((x) => x !== ch); if (ch && ch.cb) setTimeout(() => ch.cb("CLOSED"), 0); return Promise.resolve("ok"); },
};
