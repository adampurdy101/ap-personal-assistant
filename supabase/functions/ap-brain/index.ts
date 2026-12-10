// ap-brain  ·  verify_jwt = TRUE
// AP Personal Assistant's brain. The app sends what Adam said (brain dump, a
// question, answers to earlier questions). This calls Claude with tools that
// read/write the fm_tasks table AS THE LOGGED-IN USER (his JWT + anon key, RLS
// applies), files everything, reshuffles within the rules, and returns what it did.
// v5 (Nov 6, 2026): days off by voice — add_day_off / remove_day_off write all-day
// PTO rows to fm_meetings (source pto); the app marks those days (gold square + DAY OFF seal) on its own.
// v6 (Dec 10, 2026): a reply can no longer claim work that did not happen. The receipt is built from the rows that
// were really written; a model reply cut off by the token limit is asked again with more room instead of being
// treated as finished; "Done." is never invented. Most asks now take ONE model trip: the calendar snapshot is loaded
// up front. New: a time by voice (start_time → fm_tasks.start_at), the To-do list (no day said = no scheduled_date),
// pause_alerts / resume_alerts (fm_prefs alerts_pause), add_job.
//
// SECURITY: ANTHROPIC_API_KEY lives only in Supabase Edge Function secrets.
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import { createClient } from "npm:@supabase/supabase-js@2.120.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
// The AP_MODEL secret wins when it is set. Otherwise the current Sonnet. If the API refuses the model name or the speed
// settings (400 / 404), the call steps down a ladder: same model on its own defaults, then the model v5 ran on.
const MODEL = Deno.env.get("AP_MODEL") || "claude-sonnet-5-5";
const FALLBACK_MODEL = "claude-sonnet-4-5";
const OWNER_IDS = new Set(["30cbcbfa-7261-47de-8c91-3d97557fc5f9"]);

const ALLOW = ["https://adampurdy101.github.io", "http://localhost:4173", "http://127.0.0.1:4173", "http://localhost:8080"];
function corsFor(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin") || "";
  return {
    "Access-Control-Allow-Origin": ALLOW.includes(origin) ? origin : ALLOW[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const json = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsFor(req), "Content-Type": "application/json" } });

function userClient(jwt: string) {
  return createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: `Bearer ${jwt}` } }, auth: { persistSession: false } });
}
type DB = ReturnType<typeof userClient>;

const SIZE_HOURS: Record<string, number> = { "15m": 0.25, "1h": 1, half: 4, full: 8 };
const DAY_HOURS = 8; // 7 to 4 with lunch
const TASK_FIELDS = "id,title,notes,bucket,priority,status,waiting_on,job,size,scheduled_date,target_date,dropdead_date,planned,promised_to,nag_hours,confirmed,start_at,carried,carried_from";
// Trash: a removed task keeps its row with deleted_at set (the app's Put back / Undo). Every read here skips those.
const OFF_SOURCES = ["pcg_holiday", "pto"]; // all-day rows in fm_meetings that take the whole day off

/* ---------------- tools ---------------- */
const taskProps = {
  title: { type: "string" },
  notes: { type: "string" },
  bucket: { type: "string", enum: ["work", "home"] },
  priority: { type: "string", enum: ["urgent", "high", "normal", "low"] },
  status: { type: "string", enum: ["not_started", "working", "waiting", "done"] },
  waiting_on: { type: "string" },
  job: { type: "string", description: "A job name from list_jobs, or null" },
  size: { type: "string", enum: ["15m", "1h", "half", "full"], description: "How long it takes Adam. Default 1h." },
  scheduled_date: { type: "string", description: "YYYY-MM-DD the day it sits on the calendar. Leave it OUT when Adam named no day: the task goes to his To-do list. Empty string on update_task = take it off the calendar, back to the To-do list." },
  start_time: { type: "string", description: "HH:MM, 24-hour, Pacific — a clock time on scheduled_date, when Adam gives one ('at 1' → 13:00, '9 am' → 09:00). The app rings 5 minutes before and at the time. Empty string on update_task = take the time off." },
  target_date: { type: "string", description: "YYYY-MM-DD Adam would like it done by" },
  dropdead_date: { type: "string", description: "YYYY-MM-DD it MUST be done by" },
  promised_to: { type: "string", description: "Person Adam owes this to" },
  nag_hours: { type: "number", description: "0 = no nag; else nag every N hours until done" },
  planned: { type: "boolean", description: "true = penciled in (Adam's intent, dashed)" },
  confirmed: { type: "boolean", description: "true ONLY when Adam himself stated the size and the priority. Otherwise leave false: the app shows a '?' badge so he can set them." },
};

const TOOLS: Anthropic.Tool[] = [
  { name: "list_jobs", description: "Adam's job/bucket names (work and home).", input_schema: { type: "object", properties: {} } },
  {
    name: "list_tasks",
    description: "Open tasks: the To-do list (no day) plus everything scheduled from today through today+window_days. The CONTEXT block already holds 21 days of this — call it only for a wider window or to see done items.",
    input_schema: { type: "object", properties: { window_days: { type: "number", description: "default 21" }, include_done: { type: "boolean" } } },
  },
  {
    name: "day_load",
    description: "Hours already booked per day = work tasks (by size; default 1h) + meetings Adam attends, against an 8-hour work day; weekends and days off (PCG holidays, PTO) have 0 hours. Also lists tasks whose size/priority are still guesses (confirmed=false). Use before placing or moving work.",
    input_schema: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] },
  },
  {
    name: "add_task",
    description: "Create a task. Always give bucket, priority and size. Give scheduled_date ONLY when Adam named a day (or a deadline forces one); with no day it goes to his To-do list. Give start_time when he named a clock time. Set target/dropdead when he gave a deadline.",
    input_schema: { type: "object", properties: taskProps, required: ["title", "bucket", "priority"] },
  },
  {
    name: "update_task",
    description: "Change fields on an existing task (move it = change scheduled_date; give a reason when moving). Only pass the fields that change.",
    input_schema: { type: "object", properties: { id: { type: "number" }, reason: { type: "string", description: "Why, in Adam's words (shown to him)" }, ...taskProps }, required: ["id"] },
  },
  { name: "complete_task", description: "Mark a task done.", input_schema: { type: "object", properties: { id: { type: "number" } }, required: ["id"] } },
  { name: "delete_task", description: "Remove a task to the Trash (it can be put back for 30 days). ONLY when Adam explicitly says delete/remove, or to remove an exact duplicate.", input_schema: { type: "object", properties: { id: { type: "number" } }, required: ["id"] } },
  // ---- bills (the ledger: fm_bills · fm_bill_payments · fm_accounts) ----
  {
    name: "list_bills",
    description: "Adam's bills: everything past due (unpaid, up to 75 days back), everything due in the next 14 days, and this month's totals (left to pay / paid). Call this before answering anything about bills or money due, and before mark_bill_paid so you use the right bill id and due date.",
    input_schema: { type: "object", properties: { month: { type: "string", description: "YYYY-MM to summarize (default: this month)" } } },
  },
  {
    name: "mark_bill_paid",
    description: "Mark ONE bill occurrence paid — only when Adam himself says he paid it (\"I paid PSE\", \"the mortgage went through\"). Never on your own. Give bill_id (from list_bills) and the due_date of the occurrence (default: the most recent unpaid one on or before today+7).",
    input_schema: { type: "object", properties: { bill_id: { type: "number" }, due_date: { type: "string", description: "YYYY-MM-DD of the occurrence" }, note: { type: "string" } }, required: ["bill_id"] },
  },
  {
    name: "unmark_bill_paid",
    description: "Undo a paid mark when Adam says it was wrong (\"I didn't actually pay Comcast\").",
    input_schema: { type: "object", properties: { bill_id: { type: "number" }, due_date: { type: "string" } }, required: ["bill_id", "due_date"] },
  },
  {
    name: "add_bill",
    description: "Add a new recurring bill when Adam says he has a new one. Needs name, amount and the first/next due date. recur: monthly (default) | biweekly | yearly | once.",
    input_schema: { type: "object", properties: { name: { type: "string" }, amount: { type: "number" }, anchor_date: { type: "string", description: "YYYY-MM-DD a due date it falls on" }, recur: { type: "string", enum: ["monthly", "biweekly", "yearly", "once"] }, domain: { type: "string", description: "company website for the logo, e.g. pse.com" }, remind_days: { type: "number" }, autopay: { type: "boolean" }, account: { type: "string", description: "bank / nickname / last digits of the account it pays from, matched against his accounts" }, notes: { type: "string" } }, required: ["name", "amount", "anchor_date"] },
  },
  {
    name: "update_bill",
    description: "Change a bill (new amount, new due day, ended — pass ended_on as the last due date — autopay, account). Only the fields that change.",
    input_schema: { type: "object", properties: { id: { type: "number" }, name: { type: "string" }, amount: { type: "number" }, anchor_date: { type: "string" }, recur: { type: "string", enum: ["monthly", "biweekly", "yearly", "once"] }, domain: { type: "string" }, remind_days: { type: "number" }, autopay: { type: "boolean" }, account: { type: "string" }, notes: { type: "string" }, ended_on: { type: "string", description: "YYYY-MM-DD last due date it applies to; null = ongoing" } }, required: ["id"] },
  },
  // ---- days off (all-day PTO rows in fm_meetings; the app marks the day gold the moment the row lands) ----
  {
    name: "add_day_off",
    description: "Mark one day or a run of days as PTO / a day off (\"I'm taking Monday off\", \"PTO on the 9th\", \"out Friday\", \"sick today\", \"vacation Dec 14-18\"). NEVER add_task for a day off. Weekends are skipped (already off); days already off are left alone. After this, use day_load and move any WORK task off those days with update_task (one-line reason each).",
    input_schema: { type: "object", properties: { from: { type: "string", description: "YYYY-MM-DD first day off" }, to: { type: "string", description: "YYYY-MM-DD last day off (default = from)" }, title: { type: "string", description: "Short label shown on the day, e.g. 'PTO — Mom's estate sale' or 'Sick day'. Default 'PTO — day off'." } }, required: ["from"] },
  },
  {
    name: "remove_day_off",
    description: "Un-mark a PTO day when Adam says he is working it after all (\"cancel my PTO Friday\", \"I'm not taking the 9th off\"). Company holidays cannot be removed.",
    input_schema: { type: "object", properties: { date: { type: "string", description: "YYYY-MM-DD" } }, required: ["date"] },
  },
  {
    name: "pause_alerts",
    description: "Quiet the app's pop-up alerts (nags, bill reminders, the drop-dead digest) for a while — when Adam says to pause / stop / hold the pop-ups, alerts, reminders or notifications ('pause them for today', 'no pop-ups for an hour'). Meetings he attends and tasks with a set time still ring. Give minutes, or until 'end_of_day'.",
    input_schema: { type: "object", properties: { minutes: { type: "number", description: "how long, in minutes" }, until: { type: "string", enum: ["end_of_day"], description: "the rest of today" } } },
  },
  { name: "resume_alerts", description: "Turn the pop-up alerts back on now (ends a pause).", input_schema: { type: "object", properties: {} } },
  {
    name: "add_job",
    description: "Add a job name to Adam's list when he names a new job he is working on (work) or a new home project. Then use that exact name in the job field of its tasks, in the same turn.",
    input_schema: { type: "object", properties: { name: { type: "string" }, bucket: { type: "string", enum: ["work", "home"] } }, required: ["name", "bucket"] },
  },
  {
    name: "ask_adam",
    description: "Stop and ask Adam 1 to 3 short multiple-choice questions you truly need answered before you can file or schedule correctly (a missing deadline, which job, whether something can slip). Do NOT ask about things you can decide with the rules. After calling this, stop; Adam's answers come back as the next message.",
    input_schema: {
      type: "object",
      properties: {
        questions: {
          type: "array", maxItems: 3,
          items: { type: "object", properties: { id: { type: "string" }, question: { type: "string" }, options: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 4 } }, required: ["id", "question", "options"] },
        },
      },
      required: ["questions"],
    },
  },
];

type Action = { kind: string; id?: number; title?: string; from?: string | null; to?: string | null; reason?: string; at?: string };

async function logMove(db: DB, batch: string, kind: string, taskId: number | null, before: unknown, after: unknown, reason: string) {
  await db.from("fm_moves").insert({ batch_id: batch, kind, task_id: taskId, before, after, reason,
    from_date: (before as { scheduled_date?: string })?.scheduled_date ?? null, to_date: (after as { scheduled_date?: string })?.scheduled_date ?? null });
}

function cleanPatch(input: Record<string, unknown>): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  for (const k of Object.keys(taskProps)) {
    if (!(k in input) || k === "start_time") continue;   // start_time is not a column: add_task / update_task turn it into start_at
    let v = input[k];
    if (typeof v === "string") { v = v.trim(); if (v === "") v = null; }
    if ((k === "scheduled_date" || k === "target_date" || k === "dropdead_date") && v && !/^\d{4}-\d{2}-\d{2}$/.test(String(v))) continue;
    p[k] = v;
  }
  return p;
}

/* ---------------- bills: occurrences are computed, never stored (mirror of js/bills.js) ---------------- */
type Bill = { id: number; name: string; domain: string | null; amount: number; recur: string; anchor_date: string; account_id: number | null; remind_days: number; autopay: boolean; notes: string | null; ended_on: string | null };
type Pay = { id: number; bill_id: number; due_date: string; paid_at: string; source: string; note: string | null };
type Acct = { id: number; bank: string; nick: string | null; last4: string | null };
const pad2 = (n: number) => String(n).padStart(2, "0");
const isoDate = (d: Date) => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
const dateOf = (s: string) => new Date(s + "T12:00:00Z");
const addDaysISO = (s: string, n: number) => isoDate(new Date(dateOf(s).getTime() + n * 86400000));
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
// Pacific wall clock ↔ instant. The app shows start_at in Adam's local time, so "13:00 on 2026-12-11" must be stored as
// the instant that reads 1:00 PM in America/Los_Angeles on that date — standard or daylight time, whichever is in force.
const PT = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function pacificParts(t: Date): { day: string; hm: string } {
  const p: Record<string, string> = {}; for (const x of PT.formatToParts(t)) p[x.type] = x.value;
  return { day: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}` };
}
function pacificISO(day: string, hm: string): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm).trim());
  if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const h = Number(m[1]), mi = Number(m[2]); if (h > 23 || mi > 59) return null;
  for (const off of [8, 7]) {
    const t = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), h + off, mi));
    const p = pacificParts(t);
    if (p.day === day && p.hm === `${pad2(h)}:${pad2(mi)}`) return t.toISOString();
  }
  return null;
}
function dueDatesInMonth(b: Bill, y: number, m: number): string[] {
  const a = dateOf(b.anchor_date), out: string[] = [];
  if (b.recur === "monthly") out.push(`${y}-${pad2(m + 1)}-${pad2(Math.min(a.getUTCDate(), daysInMonth(y, m)))}`);
  else if (b.recur === "yearly") { if (a.getUTCMonth() === m) out.push(`${y}-${pad2(m + 1)}-${pad2(Math.min(a.getUTCDate(), daysInMonth(y, m)))}`); }
  else if (b.recur === "once") { if (a.getUTCFullYear() === y && a.getUTCMonth() === m) out.push(b.anchor_date); }
  else if (b.recur === "biweekly") { const n = daysInMonth(y, m); for (let d = 1; d <= n; d++) { const dt = Date.UTC(y, m, d, 12); const diff = Math.round((dt - a.getTime()) / 86400000); if (diff >= 0 && diff % 14 === 0) out.push(`${y}-${pad2(m + 1)}-${pad2(d)}`); } }
  return out.filter((d) => d >= b.anchor_date && (!b.ended_on || d <= b.ended_on));
}
function occurrencesBetween(bills: Bill[], from: string, to: string): { bill: Bill; due: string }[] {
  const out: { bill: Bill; due: string }[] = [];
  const f = dateOf(from), t = dateOf(to);
  for (let y = f.getUTCFullYear(), m = f.getUTCMonth(); y < t.getUTCFullYear() || (y === t.getUTCFullYear() && m <= t.getUTCMonth()); m === 11 ? (y++, m = 0) : m++) {
    for (const b of bills) for (const due of dueDatesInMonth(b, y, m)) if (due >= from && due <= to) out.push({ bill: b, due });
  }
  return out.sort((p, q) => p.due.localeCompare(q.due));
}
const money = (n: number) => "$" + (Math.round(n * 100) / 100).toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
async function loadLedger(db: DB) {
  const [b, p, a] = await Promise.all([
    db.from("fm_bills").select("id,name,domain,amount,recur,anchor_date,account_id,remind_days,autopay,notes,ended_on").is("deleted_at", null).order("sort"),
    db.from("fm_bill_payments").select("id,bill_id,due_date,paid_at,source,note").gte("due_date", addDaysISO(new Date().toISOString().slice(0, 10), -120)),
    db.from("fm_accounts").select("id,bank,nick,last4"),
  ]);
  if (b.error) throw new Error(b.error.message);
  const bills = (b.data || []).map((x: Bill) => ({ ...x, amount: Number(x.amount) })) as Bill[];
  return { bills, pays: (p.data || []) as Pay[], accts: (a.data || []) as Acct[] };
}
const acctLabel = (accts: Acct[], id: number | null) => { const a = accts.find((x) => x.id === id); return a ? `${a.bank}${a.nick ? " · " + a.nick : ""}${a.last4 ? " ••" + String(a.last4).slice(-4) : ""}` : null; };
function matchAccount(accts: Acct[], text?: string): number | null {
  if (!text) return null;
  const t = text.toLowerCase();
  const hit = accts.find((a) => `${a.bank} ${a.nick || ""} ${a.last4 || ""}`.toLowerCase().includes(t)) || accts.find((a) => t.includes(String(a.last4 || "").slice(-4)) && a.last4);
  return hit ? hit.id : null;
}

/* ---------------- days off: all-day rows in fm_meetings (source pto), ext_key pto-<date> ---------------- */
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayName = (iso: string) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][dateOf(iso).getUTCDay()];
async function addDaysOff(db: DB, uid: string, input: { from?: string; to?: string; title?: string }, batch: string, actions: Action[]): Promise<string> {
  const from = String(input?.from || "");
  const to = String(input?.to || from);
  if (!ISO_RE.test(from) || !ISO_RE.test(to)) return "ERROR: from/to must be YYYY-MM-DD";
  if (to < from) return "ERROR: to is before from";
  if ((dateOf(to).getTime() - dateOf(from).getTime()) / 86400000 > 31) return "ERROR: more than 31 days — split it up or check the dates";
  const title = (String(input?.title || "").trim() || "PTO — day off").slice(0, 80);
  const { data: existing } = await db.from("fm_meetings").select("day,title,source").gte("day", from).lte("day", to).eq("all_day", true).in("source", OFF_SOURCES);
  const already = new Map<string, string>((existing || []).map((m: { day: string; title: string }) => [m.day, m.title] as [string, string]));
  const added: string[] = [], skipped: string[] = [];
  for (let d = from; d <= to; d = addDaysISO(d, 1)) {
    const dow = dateOf(d).getUTCDay();
    if (dow === 0 || dow === 6) continue; // weekends are already off
    if (already.has(d)) { skipped.push(`${d} ${dayName(d)} already off (${already.get(d)})`); continue; }
    const row = { user_id: uid, source: "pto", ext_key: `pto-${d}`, title, day: d, start_at: `${d}T00:00:00Z`, end_at: `${addDaysISO(d, 1)}T00:00:00Z`, all_day: true, attending: false };
    const { data, error } = await db.from("fm_meetings").insert(row).select("id,day,title,source").single();
    if (error) return `ERROR on ${d}: ${error.message}${added.length ? ` (already marked: ${added.join(", ")})` : ""}`;
    await db.from("fm_moves").insert({ batch_id: batch, kind: "off_add", task_id: null, before: null, after: data, reason: "Adam said he is off this day", to_date: d });
    actions.push({ kind: "off_add", id: data.id, title, to: d });
    added.push(`${d} ${dayName(d)}`);
  }
  // what is sitting on those days — the model moves work off them
  const { data: sitting } = await db.from("fm_tasks").select("id,title,scheduled_date,size,bucket").is("deleted_at", null).neq("status", "done").gte("scheduled_date", from).lte("scheduled_date", to);
  const work = (sitting || []).filter((t: { bucket: string }) => t.bucket === "work");
  const out = [added.length ? `Marked off (gold DAY OFF seal in the app): ${added.join(", ")} — "${title}".` : "Nothing new to mark — those days were already off."];
  if (skipped.length) out.push("Skipped: " + skipped.join("; "));
  if (work.length) out.push(`WORK tasks sitting on a day off — move each one with update_task (not past a drop-dead, not promised items): ` + work.map((t: { id: number; title: string; scheduled_date: string; size: string }) => `#${t.id} ${t.title} (${t.size}, on ${t.scheduled_date})`).join("; "));
  else out.push("No work tasks on those days.");
  return out.join("\n");
}
async function removeDayOff(db: DB, input: { date?: string }, batch: string, actions: Action[]): Promise<string> {
  const d = String(input?.date || "");
  if (!ISO_RE.test(d)) return "ERROR: date must be YYYY-MM-DD";
  const { data: rows } = await db.from("fm_meetings").select("id,day,title,source").eq("day", d).eq("all_day", true).in("source", OFF_SOURCES);
  const pto = (rows || []).find((m: { source: string }) => m.source === "pto");
  if (!pto) return (rows || []).length ? `${d} is a company holiday (${rows![0].title}) — that cannot be removed.` : `${d} was not marked as a day off.`;
  const { error } = await db.from("fm_meetings").delete().eq("id", pto.id);
  if (error) return "ERROR: " + error.message;
  await db.from("fm_moves").insert({ batch_id: batch, kind: "off_remove", task_id: null, before: pto, after: null, reason: "Adam said he is working this day after all", from_date: d });
  actions.push({ kind: "off_remove", id: pto.id, title: pto.title, from: d });
  return `${d} ${dayName(d)} is a work day again (was "${pto.title}").`;
}

// deno-lint-ignore no-explicit-any
async function runTool(db: DB, uid: string, name: string, input: any, today: string, batch: string, actions: Action[]): Promise<string> {
  if (name === "add_day_off") return addDaysOff(db, uid, input, batch, actions);
  if (name === "remove_day_off") return removeDayOff(db, input, batch, actions);
  if (name === "list_bills") {
    const { bills, pays, accts } = await loadLedger(db);
    const paid = (b: Bill, due: string) => pays.find((p) => p.bill_id === b.id && p.due_date === due);
    const ym = /^\d{4}-\d{2}$/.test(String(input?.month || "")) ? String(input.month) : today.slice(0, 7);
    const [y, m] = ym.split("-").map(Number);
    const monthOcc = occurrencesBetween(bills, `${ym}-01`, `${ym}-${pad2(daysInMonth(y, m - 1))}`);
    const total = monthOcc.reduce((s, o) => s + o.bill.amount, 0), paidSum = monthOcc.filter((o) => paid(o.bill, o.due)).reduce((s, o) => s + o.bill.amount, 0);
    const before = occurrencesBetween(bills, addDaysISO(today, -75), addDaysISO(today, -1)).filter((o) => !paid(o.bill, o.due));
    const late = before.filter((o) => !o.bill.autopay), auto = before.filter((o) => o.bill.autopay && o.due >= addDaysISO(today, -45));   // autopay charges itself: not past due, just not confirmed yet
    const soon = occurrencesBetween(bills, today, addDaysISO(today, 14)).filter((o) => !paid(o.bill, o.due));
    const line = (o: { bill: Bill; due: string }) => `#${o.bill.id} ${o.bill.name} ${money(o.bill.amount)} due ${o.due}${o.bill.autopay ? " (autopay)" : ""}${acctLabel(accts, o.bill.account_id) ? " from " + acctLabel(accts, o.bill.account_id) : ""}`;
    const out = [`MONTH ${ym}: ${money(total - paidSum)} left of ${money(total)} · ${monthOcc.filter((o) => paid(o.bill, o.due)).length} of ${monthOcc.length} paid`];
    out.push(late.length ? `PAST DUE (${late.length}, ${money(late.reduce((s, o) => s + o.bill.amount, 0))}): ` + late.map((o) => line(o) + ` — ${Math.round((dateOf(today).getTime() - dateOf(o.due).getTime()) / 86400000)} days late`).join("; ") : "PAST DUE: none");
    if (auto.length) out.push(`AUTO-CHARGED, NOT CONFIRMED (${auto.length}) — these pay themselves; NOT past due, do not nag; mark one paid only when Adam says it went through: ` + auto.map(line).join("; "));
    out.push(soon.length ? `DUE NEXT 14 DAYS: ` + soon.map(line).join("; ") : "DUE NEXT 14 DAYS: none");
    out.push(`ALL BILLS: ` + bills.map((b) => `#${b.id} ${b.name} ${money(b.amount)} ${b.recur} (day ${Number(b.anchor_date.slice(8, 10))})`).join("; "));
    return out.join("\n");
  }
  if (name === "mark_bill_paid" || name === "unmark_bill_paid") {
    const { bills, pays } = await loadLedger(db);
    const bill = bills.find((b) => b.id === Number(input?.bill_id));
    if (!bill) return "ERROR: no bill with that id — call list_bills";
    let due = /^\d{4}-\d{2}-\d{2}$/.test(String(input?.due_date || "")) ? String(input.due_date) : "";
    if (!due) {
      const cands = occurrencesBetween([bill], addDaysISO(today, -75), addDaysISO(today, 7)).filter((o) => !pays.some((p) => p.bill_id === bill.id && p.due_date === o.due));
      if (!cands.length) return `Nothing unpaid for ${bill.name} between 75 days ago and next week.`;
      due = cands[cands.length - 1].due;
    }
    const existing = pays.find((p) => p.bill_id === bill.id && p.due_date === due);
    if (name === "mark_bill_paid") {
      if (existing) return `${bill.name} due ${due} is already marked paid.`;
      const { data, error } = await db.from("fm_bill_payments").insert({ bill_id: bill.id, due_date: due, source: "brain", note: input?.note ? String(input.note).slice(0, 200) : null }).select().single();
      if (error) return "ERROR: " + error.message;
      await db.from("fm_moves").insert({ batch_id: batch, kind: "bill_paid", task_id: null, before: { bill_id: bill.id, name: bill.name, due_date: due, paid: false }, after: { ...data, name: bill.name }, reason: "Adam said he paid it" });
      actions.push({ kind: "bill_paid", id: bill.id, title: `${bill.name} ${money(bill.amount)} (due ${due})` });
      return `Marked paid: ${bill.name} ${money(bill.amount)} due ${due}.`;
    }
    if (!existing) return `${bill.name} due ${due} was not marked paid.`;
    const { error } = await db.from("fm_bill_payments").delete().eq("id", existing.id);
    if (error) return "ERROR: " + error.message;
    await db.from("fm_moves").insert({ batch_id: batch, kind: "bill_unpaid", task_id: null, before: { ...existing, name: bill.name }, after: { bill_id: bill.id, name: bill.name, due_date: due, paid: false }, reason: "Adam said it was not paid" });
    actions.push({ kind: "bill_unpaid", id: bill.id, title: `${bill.name} (due ${due})` });
    return `Un-marked: ${bill.name} due ${due} is unpaid again.`;
  }
  if (name === "add_bill" || name === "update_bill") {
    const { bills, accts } = await loadLedger(db);
    const row: Record<string, unknown> = {};
    for (const k of ["name", "amount", "anchor_date", "recur", "domain", "remind_days", "autopay", "notes", "ended_on"]) if (input?.[k] !== undefined && input[k] !== null) row[k] = input[k];
    if ("account" in (input || {})) row.account_id = matchAccount(accts, input.account);
    if (typeof row.domain === "string") row.domain = String(row.domain).replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/.*$/, "").toLowerCase() || null;
    if (row.anchor_date && !/^\d{4}-\d{2}-\d{2}$/.test(String(row.anchor_date))) return "ERROR: anchor_date must be YYYY-MM-DD";
    if (name === "add_bill") {
      if (!(Number(row.amount) > 0)) return "ERROR: amount must be > 0";
      row.recur ??= "monthly"; row.remind_days ??= 2; row.sort = Number(String(row.anchor_date).slice(8, 10));
      const { data, error } = await db.from("fm_bills").insert(row).select("id,name,amount,anchor_date,recur").single();
      if (error) return "ERROR: " + error.message;
      await db.from("fm_moves").insert({ batch_id: batch, kind: "bill_add", task_id: null, before: null, after: data, reason: "Adam said he has a new bill" });
      actions.push({ kind: "bill_add", id: data.id, title: `${data.name} ${money(Number(data.amount))} ${data.recur}` });
      return "Added bill: " + JSON.stringify(data);
    }
    const bill = bills.find((b) => b.id === Number(input?.id));
    if (!bill) return "ERROR: no bill with that id — call list_bills";
    if (!Object.keys(row).length) return "ERROR: nothing to change";
    const before: Record<string, unknown> = {}; for (const k of Object.keys(row)) before[k] = (bill as Record<string, unknown>)[k] ?? null;
    const { data, error } = await db.from("fm_bills").update(row).eq("id", bill.id).select("id,name,amount,anchor_date,recur,ended_on,autopay,account_id").single();
    if (error) return "ERROR: " + error.message;
    await db.from("fm_moves").insert({ batch_id: batch, kind: "bill_update", task_id: null, before: { id: bill.id, name: bill.name, ...before }, after: { id: bill.id, ...row }, reason: String(input?.reason || "Adam changed a bill") });
    actions.push({ kind: "bill_update", id: bill.id, title: bill.name });
    return "Updated bill: " + JSON.stringify(data);
  }
  if (name === "list_jobs") {
    const { data, error } = await db.from("fm_jobs").select("name,bucket").eq("active", true).order("bucket").order("sort");
    return error ? "ERROR: " + error.message : JSON.stringify(data);
  }
  if (name === "list_tasks") {
    const win = Math.max(1, Math.min(90, Number(input?.window_days) || 21));
    const until = new Date(new Date(today + "T12:00:00Z").getTime() + win * 86400000).toISOString().slice(0, 10);
    let q = db.from("fm_tasks").select(TASK_FIELDS).is("deleted_at", null).or(`scheduled_date.is.null,and(scheduled_date.gte.${today},scheduled_date.lte.${until}),dropdead_date.lt.${today},target_date.lt.${today}`).order("scheduled_date", { nullsFirst: true }).limit(200);
    if (!input?.include_done) q = q.neq("status", "done");
    const { data, error } = await q;
    return error ? "ERROR: " + error.message : (data?.length ? JSON.stringify(data) : "No open tasks.");
  }
  if (name === "day_load") {
    const { data, error } = await db.from("fm_tasks").select("id,title,scheduled_date,size,status,bucket,confirmed").is("deleted_at", null).gte("scheduled_date", input.from).lte("scheduled_date", input.to).neq("status", "done");
    if (error) return "ERROR: " + error.message;
    const { data: mtgs } = await db.from("fm_meetings").select("day,title,start_at,end_at,all_day,attending,source").gte("day", input.from).lte("day", input.to);
    const work: Record<string, number> = {}, unconfirmed: Record<string, string[]> = {}, mtg: Record<string, number> = {}, off: Record<string, string> = {};
    for (const t of data || []) {
      if (t.bucket === "work") work[t.scheduled_date] = (work[t.scheduled_date] || 0) + (SIZE_HOURS[t.size || "1h"] ?? 1);
      if (!t.confirmed) (unconfirmed[t.scheduled_date] ||= []).push(`#${t.id} ${t.title}`);
    }
    for (const m of mtgs || []) {
      if (m.all_day && OFF_SOURCES.includes(m.source)) off[m.day] = m.title;
      else if (!m.all_day && m.attending) mtg[m.day] = (mtg[m.day] || 0) + Math.max(0, (new Date(m.end_at).getTime() - new Date(m.start_at).getTime()) / 3600000);
    }
    const out: string[] = [];
    const a = new Date(input.from + "T12:00:00Z"), b = new Date(input.to + "T12:00:00Z");
    for (let d = a; d <= b; d = new Date(d.getTime() + 86400000)) {
      const k = d.toISOString().slice(0, 10), dow = d.getUTCDay(), name = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][dow];
      const weekend = dow === 0 || dow === 6;
      const w = work[k] || 0, m = weekend || off[k] ? 0 : (mtg[k] || 0), cap = weekend || off[k] ? 0 : DAY_HOURS;
      let line = off[k] ? `${k} ${name}: OFF (${off[k]}) — no work goes here${w ? `; ${w}h of tasks sitting on it must move` : ""}`
        : weekend ? `${k} ${name}: weekend (home only)${w ? `; ${w}h of work tasks on it should move` : ""}`
        : `${k} ${name}: ${w}h tasks + ${m}h meetings = ${w + m}h of ${cap}h${w + m > cap ? " — OVER" : ""}`;
      if (unconfirmed[k]?.length) line += ` · size/priority still guessed: ${unconfirmed[k].join("; ")}`;
      out.push(line);
    }
    return out.join("\n");
  }
  if (name === "add_task") {
    const row = { ...cleanPatch(input), source: "brain" } as Record<string, unknown>;
    if (!row.size) row.size = "1h";
    if (!row.status) row.status = "not_started";
    if (row.confirmed !== true) row.confirmed = false;
    const st = String(input?.start_time ?? "").trim();
    if (st) {
      if (!row.scheduled_date) row.scheduled_date = today;   // a time needs a day
      const at = pacificISO(String(row.scheduled_date), st);
      if (!at) return `ERROR: start_time must be HH:MM in 24-hour time, got "${st}"`;
      row.start_at = at;
    }
    const { data, error } = await db.from("fm_tasks").insert(row).select(TASK_FIELDS).single();
    if (error) return "ERROR: " + error.message;
    await logMove(db, batch, "add", data.id, null, data, "");
    actions.push({ kind: "add", id: data.id, title: data.title, to: data.scheduled_date, at: data.start_at ? pacificParts(new Date(data.start_at)).hm : undefined });
    return "Added: " + JSON.stringify(data);
  }
  if (name === "update_task") {
    const id = Number(input?.id); if (!Number.isFinite(id)) return "ERROR: missing id";
    const { data: before } = await db.from("fm_tasks").select(TASK_FIELDS).eq("id", id).is("deleted_at", null).maybeSingle();
    if (!before) return "ERROR: no task with that id (or it is in the Trash)";
    if (before.promised_to && input.scheduled_date && input.scheduled_date !== before.scheduled_date && !/promis|adam said|adam ok|he said/i.test(String(input.reason || ""))) {
      return `REFUSED: task ${id} is promised to ${before.promised_to}. Do not move it unless Adam explicitly said to; if he did, include 'Adam said' in the reason.`;
    }
    const patch = cleanPatch(input);
    if (patch.dropdead_date && patch.scheduled_date && String(patch.scheduled_date) > String(patch.dropdead_date)) return "REFUSED: scheduled_date is past the drop-dead date.";
    if (!patch.dropdead_date && before.dropdead_date && patch.scheduled_date && String(patch.scheduled_date) > before.dropdead_date) return `REFUSED: scheduled_date is past the drop-dead date ${before.dropdead_date}.`;
    const moved = "scheduled_date" in patch && patch.scheduled_date !== before.scheduled_date;
    if (moved) { patch.planned = patch.planned ?? false; patch.start_at = null; patch.carried = 0; patch.carried_from = null; }   // a new day (or the To-do list) starts clean: no old time, slip count over
    if (typeof input?.start_time === "string") {
      const st = input.start_time.trim();
      if (!st) patch.start_at = null;
      else {
        const day = String(("scheduled_date" in patch ? patch.scheduled_date : before.scheduled_date) || today);
        const at = pacificISO(day, st);
        if (!at) return `ERROR: start_time must be HH:MM in 24-hour time, got "${st}"`;
        if (!before.scheduled_date && !patch.scheduled_date) patch.scheduled_date = day;   // a time needs a day
        patch.start_at = at;
      }
    }
    if (!Object.keys(patch).length) return "ERROR: nothing to change";
    const { data, error } = await db.from("fm_tasks").update(patch).eq("id", id).select(TASK_FIELDS).single();
    if (error) return "ERROR: " + error.message;
    await logMove(db, batch, moved ? "move" : "update", id, before, data, String(input.reason || ""));
    actions.push({ kind: moved ? "move" : "update", id, title: data.title, from: before.scheduled_date, to: data.scheduled_date, reason: String(input.reason || ""), at: data.start_at && data.start_at !== before.start_at ? pacificParts(new Date(data.start_at)).hm : undefined });
    return "Updated: " + JSON.stringify(data);
  }
  if (name === "complete_task") {
    const id = Number(input?.id); if (!Number.isFinite(id)) return "ERROR: missing id";
    const { data: before } = await db.from("fm_tasks").select(TASK_FIELDS).eq("id", id).is("deleted_at", null).maybeSingle();
    if (!before) return "ERROR: no task with that id (or it is in the Trash)";
    const { data, error } = await db.from("fm_tasks").update({ status: "done", done_at: new Date().toISOString() }).eq("id", id).select(TASK_FIELDS).single();
    if (error) return "ERROR: " + error.message;
    await logMove(db, batch, "complete", id, before, data, "");
    actions.push({ kind: "complete", id, title: data.title });
    return "Done: " + data.title;
  }
  if (name === "delete_task") {
    // soft delete: the row stays with deleted_at set, so the app's Trash can Put it back and Undo works
    const id = Number(input?.id); if (!Number.isFinite(id)) return "ERROR: missing id";
    const { data: before } = await db.from("fm_tasks").select(TASK_FIELDS).eq("id", id).is("deleted_at", null).maybeSingle();
    if (!before) return "ERROR: no task with that id (or it is already in the Trash)";
    const { error } = await db.from("fm_tasks").update({ deleted_at: new Date().toISOString() }).eq("id", id);
    if (error) return "ERROR: " + error.message;
    await logMove(db, batch, "delete", id, before, null, "Adam said remove/delete");
    actions.push({ kind: "delete", id, title: before.title });
    return "Removed to the Trash: " + before.title;
  }
  if (name === "pause_alerts" || name === "resume_alerts") {
    const mins = Number(input?.minutes);
    const until = name === "resume_alerts" ? null
      : mins > 0 && input?.until !== "end_of_day" ? new Date(Date.now() + Math.min(mins, 24 * 60) * 60000).toISOString()
      : pacificISO(today, "23:59");
    const { error } = await db.from("fm_prefs").upsert({ key: "alerts_pause", value: { until } }, { onConflict: "user_id,key" });
    if (error) return "ERROR: " + error.message;
    actions.push({ kind: until ? "alerts_pause" : "alerts_resume", title: until ? pacificParts(new Date(until)).hm : "" });
    return until ? `Alerts paused until ${pacificParts(new Date(until)).hm} Pacific. Meetings he attends and tasks with a set time still ring.` : "Alerts are back on.";
  }
  if (name === "add_job") {
    const nm = String(input?.name || "").trim().slice(0, 60), bucket = input?.bucket === "home" ? "home" : "work";
    if (!nm) return "ERROR: missing name";
    const { data: all } = await db.from("fm_jobs").select("id,name,active");
    const hit = (all || []).find((j: { name: string }) => j.name.toLowerCase() === nm.toLowerCase());
    if (hit) { if (!hit.active) await db.from("fm_jobs").update({ active: true }).eq("id", hit.id); return `Job "${hit.name}" is already on the list — use that name.`; }
    const { data, error } = await db.from("fm_jobs").insert({ name: nm, bucket, sort: 50 }).select("id,name,bucket").single();
    if (error) return "ERROR: " + error.message;
    actions.push({ kind: "job_add", id: data.id, title: data.name });
    return "Added job: " + JSON.stringify(data);
  }
  return "ERROR: unknown tool";
}

// The standing instructions. No date or data in here, so the API can cache it; today's facts ride in the CONTEXT block.
const SYSTEM = `You are AP, Adam's personal assistant and office manager (the app is "AP Personal Assistant"). Adam is a VDC/BIM specialist at a drywall/framing subcontractor (Revit, AutoCAD, Navisworks, Dusty layout). He has ADD. He talks, you file and keep his calendar true so he can look and do the next thing. He does NOT want to manage this; you do.

Every message from Adam starts with a CONTEXT block the app builds for you this second: today's date and time (Pacific), the next 14 dates, his jobs, every open task with its id, his To-do list, the hours booked per day, and whether alerts are paused. Trust it. Use those dates exactly; never compute a date yourself. Do not call list_jobs / list_tasks / day_load unless you need something the block does not show.

HOW A TURN WORKS
- Make every change with tools, ALL in one reply (several tool calls together). The app builds Adam's receipt from the rows that were really written — you never have to claim anything.
- NEVER say something is filed, added, moved, set, paused or done unless you made the tool call for it in this same reply. If you called no tool, nothing changed: say so plainly. An earlier reply of yours in this chat proves nothing; only the CONTEXT block and the [RECEIPT] notes do.
- After a reply whose changes all landed, the app shows the receipt and you get no further turn. Do not leave a change for "next".
- If Adam asks whether something was filed, look for it in the CONTEXT block and answer from that. If it is not there, it was not filed: file it now.

RULES
1. Match new items to existing tasks first (update, don't duplicate). Brain dumps: split into separate tasks.
2. Every task gets a bucket (work unless clearly home), a priority and a size (default 1h).
3. THE DAY: give scheduled_date only when Adam names a day ("today", "tomorrow", "Friday", "the 18th", "next week" = that Monday, "end of week" = Friday) or a deadline forces one. No day said: leave scheduled_date out — it goes to his To-do list and he pulls it onto a day himself. Do not invent a day. "Put X back on my to-do list" / "take X off the calendar" = update_task with scheduled_date "".
4. A TIME: "at 1", "around 1 o'clock", "9 am", "remind me at 3", "set an alarm for noon" = start_time (24-hour HH:MM) on that day; the app rings 5 minutes before and at the time. A time with no day means today if that time is still ahead, else tomorrow. "After work" = 16:30 unless he gives a time. Never write a clock time into the title or notes instead.
5. Work days are Mon-Fri, 7am-4pm, 8 working hours. DAY LOADS already count the meetings he attends. Do not put more than 8h on a day. Days marked OFF and weekends hold NO work. Weekends: home bucket only unless he says otherwise.
6. Two dates: target (wants it by) and drop-dead (must be by). Set them when he gives a deadline. Never schedule past a drop-dead. If a drop-dead is at risk, say so plainly.
7. Reshuffle only what you must: when a day he named is full, push LOW then NORMAL items toward their target — never past a drop-dead, never a promised_to item unless he says so, urgent stays. One-line reason on every move.
8. Priority: urgent = today or someone is blocked; high = this week or a person is waiting; normal = default; low = whenever.
9. People: he told someone X or owes someone X = promised_to. He is waiting on someone = status waiting + waiting_on.
10. NAGS: nag_hours stays 0 unless Adam asks to be nagged or reminded again and again ("nag me", "keep on me about it", "don't let me forget this today"). Then 2 for something critical today, 24 for a daily reminder. "Make sure I do X" alone is NOT a nag: give it its day and, if he gave one, its time.
11. Sizes and priorities you guess stay confirmed=false. Set confirmed=true only when Adam himself states both.
12. Ask with ask_adam ONLY when you cannot decide with these rules. Max 3 short A/B/C questions. Otherwise decide and go.
13. "Balance this week": apply rules 5-7 to Mon-Fri of that week. Every move gets a one-line reason.
14. BILLS live in the bill ledger, never in tasks. "I paid X" = list_bills, then mark_bill_paid (the occurrence he means; default the latest unpaid). "I didn't pay X" = unmark_bill_paid. A new bill = add_bill. Any question about bills or money due = list_bills, then answer from it. A bill is paid ONLY when Adam says so — never because a date passed, an alert fired or it is on autopay.
15. DAYS OFF are never tasks: add_day_off / remove_day_off. After add_day_off you get another turn: move every WORK task off those days (home items can stay). Company holidays cannot be removed.
16. ALERTS: "pause / stop / hold the pop-ups (alerts, reminders, notifications)" = pause_alerts (minutes, or until end_of_day). "Turn them back on" = resume_alerts. Meetings he attends and set times still ring during a pause. The app also has an Alerts button in the top bar and a Pause row on the alert cards.
17. A job he names that is not in JOBS = add_job, then use that name on its tasks in the same reply.
18. WHAT YOU CONTROL: what the calendar draws from — tasks, the To-do list, times, days off, bills, the alert pause, job names. Not colors or layout: for a look change say that is done in a Claude chat, and carry on with the filing. Never send him to "the developer" or to Windows / browser settings. If you cannot do something, say exactly what, in one line.
19. Your words: plain and short, 1-3 lines, no markdown headers. Say what the receipt cannot show: a risk, an over-full day, a question. When the receipt says it all, a few words are enough.`;

// What the model needs to see before it can file anything, read in one go (was two or three model trips of list_* calls).
async function snapshot(db: DB, uid: string, today: string, now: string): Promise<string> {
  const base = new Date(today + "T12:00:00Z");
  const wd = (d: Date, long = false) => d.toLocaleDateString("en-US", { weekday: long ? "long" : "short", timeZone: "UTC" });
  const cal: string[] = [];
  for (let i = 1; i <= 14; i++) { const d = new Date(base.getTime() + i * 86400000); cal.push(`${wd(d)} ${d.toISOString().slice(0, 10)}`); }
  const until = addDaysISO(today, 21);
  const [jobs, tasks, load, pause] = await Promise.all([
    db.from("fm_jobs").select("name,bucket").eq("active", true).order("bucket").order("sort"),
    db.from("fm_tasks").select(TASK_FIELDS).is("deleted_at", null).neq("status", "done")
      .or(`scheduled_date.is.null,scheduled_date.lte.${until},dropdead_date.lt.${today},target_date.lt.${today}`).order("scheduled_date", { nullsFirst: true }).limit(150),
    runTool(db, uid, "day_load", { from: today, to: addDaysISO(today, 13) }, today, "", []),
    db.from("fm_prefs").select("value").eq("key", "alerts_pause").maybeSingle(),
  ]);
  // deno-lint-ignore no-explicit-any
  const line = (t: any) => [`#${t.id} "${t.title}"`, t.bucket, t.priority, (t.size || "1h") + (t.confirmed ? "" : " (guessed)"),
    t.start_at ? `at ${pacificParts(new Date(t.start_at)).hm}` : "", t.status !== "not_started" ? t.status + (t.waiting_on ? " on " + t.waiting_on : "") : "",
    t.job ? `job ${t.job}` : "", t.target_date ? `target ${t.target_date}` : "", t.dropdead_date ? `DROP-DEAD ${t.dropdead_date}` : "",
    t.promised_to ? `PROMISED to ${t.promised_to}` : "", t.nag_hours ? `nag ${t.nag_hours}h` : "", t.carried ? `slipped ${t.carried}x` : "",
    t.notes ? `note: ${String(t.notes).replace(/\s+/g, " ").slice(0, 90)}` : ""].filter(Boolean).join(" · ");
  // deno-lint-ignore no-explicit-any
  const all = (tasks.data || []) as any[], todo = all.filter((t) => !t.scheduled_date), dated = all.filter((t) => t.scheduled_date);
  const byDay: Record<string, string[]> = {};
  for (const t of dated) (byDay[t.scheduled_date] ||= []).push(line(t));
  const pu = (pause.data?.value as { until?: string } | null)?.until;
  const paused = pu && new Date(pu).getTime() > Date.now() ? `PAUSED until ${pacificParts(new Date(pu)).hm} Pacific` : "on (not paused)";
  // deno-lint-ignore no-explicit-any
  const J = (jobs.data || []) as any[];
  return [
    "[CONTEXT — built by the app from the database this second; not typed by Adam]",
    `NOW: ${wd(base, true)} ${today}${now ? ", " + now : ""} Pacific. NEXT 14 DAYS: ${cal.join(" · ")}`,
    `JOBS: work — ${J.filter((j) => j.bucket === "work").map((j) => j.name).join(", ") || "none"} | home — ${J.filter((j) => j.bucket === "home").map((j) => j.name).join(", ") || "none"}`,
    `TO-DO LIST (no day yet, ${todo.length}):` + (todo.length ? "\n" + todo.map((t) => "  " + line(t)).join("\n") : " empty"),
    `ON THE CALENDAR (open, by day):` + (dated.length ? "\n" + Object.keys(byDay).sort().map((d) => `  ${d}${d < today ? " (PAST — not done)" : d === today ? " (today)" : ""}:\n` + byDay[d].map((l) => "    " + l).join("\n")).join("\n") : " nothing open"),
    `DAY LOADS:\n${load}`,
    `ALERTS: ${paused}`,
    "[END CONTEXT]",
  ].join("\n");
}

// what was really written, in words — goes back to the model as ground truth and into the log
const receiptLines = (a: Action[]): string[] => a.map((x) =>
  x.kind === "add" ? `added #${x.id} "${x.title}" → ${x.to || "To-do list"}${x.at ? " at " + x.at : ""}`
  : x.kind === "move" ? `moved #${x.id} "${x.title}" ${x.from || "To-do list"} → ${x.to || "To-do list"}${x.at ? " at " + x.at : ""}`
  : `${x.kind}${x.id ? " #" + x.id : ""}${x.title ? ' "' + x.title + '"' : ""}${x.to ? " " + x.to : ""}${x.at ? " at " + x.at : ""}`);
const headline = (a: Action[]) => `Filed — ${a.length} change${a.length === 1 ? "" : "s"}, listed below.`;

// One model call that survives a setting or a model name the API refuses: step down the ladder, remember what worked.
type Rung = { model: string; extra: Record<string, unknown> };
const LADDER: Rung[] = [
  { model: MODEL, extra: { thinking: { type: "between_tools" }, output_config: { effort: "low" } } },   // fastest: no long thinking for filing work
  { model: MODEL, extra: {} },                                                                         // the model on its own defaults
  { model: FALLBACK_MODEL, extra: {} },                                                                // the model v5 ran on
];
let rung = 0;   // first rung that worked — kept while this instance stays warm
async function ask(anthropic: Anthropic, params: Record<string, unknown>): Promise<{ r: Anthropic.Message; model: string }> {
  let last: unknown = null;
  for (let i = rung; i < LADDER.length; i++) {
    try {
      // deno-lint-ignore no-explicit-any
      const r = await anthropic.messages.create({ ...params, model: LADDER[i].model, ...LADDER[i].extra } as any) as Anthropic.Message;
      rung = i;
      return { r, model: LADDER[i].model };
    } catch (e) {
      last = e;
      const status = (e as { status?: number })?.status;
      if (status !== 400 && status !== 404) throw e;
      console.error(`ap-brain: rung ${i} (${LADDER[i].model}) refused — ${String((e as Error)?.message || e).slice(0, 240)}`);
    }
  }
  throw last;
}
// After a reply made only of these, with every one landed, the receipt says it all: no second trip to the model.
const FINAL_TOOLS = new Set(["add_task", "update_task", "complete_task", "delete_task", "mark_bill_paid", "unmark_bill_paid", "add_bill", "update_bill", "pause_alerts", "resume_alerts", "remove_day_off"]);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsFor(req) });
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) return json(req, { error: "unauthorized" }, 401);
  const db = userClient(jwt);
  const { data: userData, error: userErr } = await db.auth.getUser();
  if (userErr || !userData?.user) return json(req, { error: "unauthorized" }, 401);
  if (!OWNER_IDS.has(userData.user.id)) return json(req, { error: "forbidden" }, 403);

  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return json(req, { reply: "Brain not connected: ANTHROPIC_API_KEY missing on the server." });

  const t0 = Date.now();
  const body = await req.json().catch(() => ({}));
  const text = String(body.text || "").slice(0, 6000).trim();
  if (!text) return json(req, { error: "missing_text" }, 400);
  const today = /^\d{4}-\d{2}-\d{2}/.test(String(body.today || "")) ? String(body.today).slice(0, 10) : pacificParts(new Date()).day;
  const now = String(body.now || "").slice(0, 12);
  const batch = String(body.batch_id || crypto.randomUUID());
  const history: Anthropic.MessageParam[] = Array.isArray(body.history)
    ? body.history.filter((m: { role?: string; content?: string }) => (m?.role === "user" || m?.role === "assistant") && typeof m?.content === "string" && m.content.trim())
      .slice(-10).map((m: { role: string; content: string }) => ({ role: m.role as "user" | "assistant", content: String(m.content).slice(0, 4000) }))
    : [];
  while (history.length && history[0].role !== "user") history.shift();   // a chat sent to the API starts on a user turn

  const anthropic = new Anthropic({ apiKey, defaultHeaders: { "anthropic-workspace-id": "wrkspc_015q3sE1pfNpE6yuyx43qXdA" } });
  const actions: Action[] = [];
  let model = MODEL;
  // Every way out goes through here: the reply, the receipt built from what was REALLY written, and the log row.
  const finish = async (reply: string, extra: Record<string, unknown> = {}) => {
    const memo = `${reply}\n[RECEIPT from the app — what this reply really changed: ${actions.length ? receiptLines(actions).join("; ") : "NOTHING was written or changed"}]`;
    await db.from("fm_brain_log").insert({ batch_id: batch, said: text, reply, actions: extra.questions ? { actions, questions: extra.questions } : actions });
    return json(req, { reply, memo, actions, batch_id: batch, changed: actions.length, model, ms: Date.now() - t0, ...extra });
  };

  try {
    const ctx = await snapshot(db, userData.user.id, today, now);
    const messages: Anthropic.MessageParam[] = [...history, { role: "user", content: `${ctx}\n\nAdam says: ${text}` }];
    const system = [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }];
    let lastText = "", roomy = false;
    for (let i = 0; i < 10; i++) {
      const { r: response, model: used } = await ask(anthropic, { max_tokens: roomy ? 32000 : 8000, system, tools: TOOLS, messages });
      model = used;
      const turnText = response.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join(" ").trim();
      if (turnText) lastText = turnText;

      if (response.stop_reason === "max_tokens") {
        // Cut off mid-reply. Nothing from it is run — a half-written tool call cannot be trusted — and it is NOT treated as
        // finished (v5 did, and answered "Done." with nothing filed). Ask the same thing again with four times the room.
        if (!roomy) { roomy = true; continue; }
        return await finish(actions.length ? "That was a lot. What I filed is listed below — say the rest again." : "That was too much for one go and nothing was filed. Say it again in two halves.", { error: true });
      }

      if (response.stop_reason === "tool_use") {
        messages.push({ role: "assistant", content: response.content });
        const results: Anthropic.ToolResultBlockParam[] = [];
        let onlyWrites = true, trouble = false, asked: Anthropic.ToolUseBlock | null = null;
        for (const block of response.content) {
          if (block.type !== "tool_use") continue;
          if (block.name === "ask_adam") { asked = block; continue; }   // run the filing in this reply first, then ask
          const out = await runTool(db, userData.user.id, block.name, block.input, today, batch, actions);
          if (!FINAL_TOOLS.has(block.name)) onlyWrites = false;
          if (/^(ERROR|REFUSED)/.test(out)) trouble = true;
          results.push({ type: "tool_result", tool_use_id: block.id, content: out });
        }
        if (asked) {
          const qs = (asked.input as { questions: unknown[] }).questions;
          return await finish(turnText || "Quick questions before I file this:", { questions: qs, pending: true });
        }
        if (onlyWrites && !trouble && actions.length) return await finish(turnText || headline(actions));   // everything landed: no second trip
        messages.push({ role: "user", content: results });
        continue;
      }
      // the model stopped on its own words (an answer, or it had nothing to file)
      return await finish(turnText || lastText || (actions.length ? headline(actions) : "I didn't change anything — I may have missed what you wanted. Say it again?"));
    }
    return await finish(actions.length ? "That took more steps than I expected. What landed is listed below — tell me the rest again." : "That took more steps than I expected and nothing was filed. Say it again?", { error: true });
  } catch (e) {
    console.error("ap-brain error:", e);
    const msg = e instanceof Anthropic.AuthenticationError ? "The Anthropic key on the server is invalid."
      : e instanceof Anthropic.RateLimitError ? "Rate limited for a moment. Try again in a few seconds."
      : "Something went wrong in the brain. Try again. (" + String((e as Error)?.message || e).slice(0, 120) + ")";
    return json(req, { reply: msg + (actions.length ? " What landed before that is listed below." : " Nothing was filed."), actions, batch_id: batch, changed: actions.length, model, ms: Date.now() - t0, error: true });
  }
});
