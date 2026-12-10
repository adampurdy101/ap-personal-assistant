# AP Personal Assistant — technical notes

AP Personal Assistant ("AP") is a personal organizer: a month-first calendar with a Claude
"brain" that files, schedules and reshuffles tasks. This file is the technical reference for
the repo. The owner's operating rulebook (how the assistant manages him) is private and lives
in the Supabase table `fm_rules`, not here. (The `fm_` table prefix is historical and stays.)

## Where
- App: https://adampurdy101.github.io/ap-personal-assistant/ · Code: github.com/adampurdy101/ap-personal-assistant (renamed Nov 2, 2026; GitHub redirects the old links)

## Pieces
| Piece | Does | Lives |
|---|---|---|
| App | Panel left (Quick look · Next up · To-do · Status · Today · Meetings · Promises · Tasks), calendar right (Month/Week/Day · Work/Home/Both/$ Bills), Quick add, Tell Assistant, Add task, Balance week, Done log, Trash, Undo | `index.html`, `css/app.css`, `js/app.js`, `js/bills.js` → GitHub Pages |
| Bills | The bill ledger: `$ Bills` view, hover summary, Paid ✓, add/edit, accounts, alerts; a private iCalendar feed for Apple/Google Calendar | `js/bills.js` (data), `js/app.js` (UI), edge function `bills-ics` |
| Brain | Instant filing and reshuffle from the mic / Tell Assistant / Balance week | Supabase edge function `ap-brain` (`supabase/functions/ap-brain`) |
| Scheduled runs | "AP · morning plan" 5:30 a.m., "AP · end of day" 2:30 p.m., Mon–Fri | Claude scheduled tasks (read `fm_rules` for the rulebook) |
| Meetings | Reads the owner's published work calendar (ICS) every 15 min; writes titles + times only | Supabase edge function `ap-meetings` + pg_cron job `ap-meetings-sync` |
| Days off | Company holidays and PTO as all-day rows (`source` = `pcg_holiday` / `pto`) | `fm_meetings`; the sync never touches rows from other sources |
| Data | Tasks, jobs, moves, brain log, rules, meetings, bills | Supabase tables `fm_tasks`, `fm_jobs`, `fm_moves`, `fm_brain_log`, `fm_rules`, `fm_meetings`, `fm_meeting_rules`, `fm_bills`, `fm_bill_payments`, `fm_accounts`, `fm_prefs` (RLS, owner only); `fm_settings` (service role only: calendar link, cron key) |

The Supabase URL and publishable key in `js/config.js` are public by design; Row Level
Security plus the owner-only login protect the data. No secrets live in this repo.

## Look v2 (Nov 2, 2026)
Spec in `design/LOOK-v2.md`, reference render `design/look-v2-mock.html`. Panel LEFT, calendar
RIGHT, each in a rounded charcoal frame; white paper, charcoal hairlines, tan + olive fills,
red only where it matters (today, urgent, drop-deads). The previous look (v31, "Sage & Stone")
is kept on the branch `look-v31` as the fallback.

Calendar cells: week-number gutter down the left (current week red) · load bar at the bottom of
every future workday (hours booked of 8, red when over) · `DD` corner tag on drop-dead days ·
past days olive + dashed + faint red X + DONE · days off = gold square + round red DAY OFF seal, OFF label (v53, Adam's pick: mock 49 on 48's background) · 7 px charcoal
bar where a month starts. Chips: hover shows ‹ › push-a-day arrows; drag and drop between days;
a maroon "?" badge when size/priority are still guesses (click → 2-question popover).

## Bills (v49, Nov 6 2026)
The old stand-alone bill calendar (repo `adampurdy101.github.io`, one JSON blob in `billdata`) was folded into AP so
there is one calendar. Its rows were migrated into real tables; occurrences are computed, never stored.

Tables (RLS owner-only, in the `supabase_realtime` publication, `updated_at` touch triggers):
- `fm_bills` — one row per bill: `name`, `domain` (logo = Google favicon of the domain, initials as the fallback),
  `amount`, `recur` (`monthly` · `biweekly` · `yearly` · `once`), `anchor_date` (a date it falls on: monthly = that day
  every month, clamped on short months; biweekly = every 14 days from it; yearly = that month + day), `account_id`,
  `remind_days` (default 2), `autopay`, `notes`, `photo` (data URL), `ended_on` (last due date — paid-off loan,
  cancelled service), `deleted_at` (Trash, like tasks), `legacy_id` (the old app's id).
- `fm_bill_payments` — one row per PAID occurrence: `bill_id` + `due_date` (unique), `paid_at`, `amount`, `source`
  (`app` · `claude` · `migrated`), `note`. No row = not paid. **A bill is paid only on the owner's word**
  (Paid ✓ in the app, or "I paid X" to the brain / a scheduled run) — autopay never marks anything paid.
- `fm_accounts` — what a bill pays from: `bank`, `nick`, `last4`, `sort`.
- `fm_prefs` — `(user_id, key) → value jsonb`; key `bills_feed_token` holds the private feed token (kept from the old app so the
  existing Apple Calendar subscription keeps working).

Status of an occurrence (`js/bills.js` `statusOf`): `paid` · `late` (due before today, unpaid, paid by hand) · `auto` (v62: due before
today, unpaid, `autopay` = true — see "Alerts, bills and the light check (v62)") · `today` · `soon` (inside
`remind_days`) · `open`. Past due looks back 75 days and never includes an `autopay` bill. Every state is shape + wording, never color alone
(dashed red + LATE tag, red + DUE tag, faded + ✓).

In the app: the `$ Bills` button in the bucket segment carries a red `N LATE` badge; hovering it shows the summary
(month tally, past due, due in 7 days, Paid ✓ on each line); clicking it turns the calendar to bills only (bill chips with
the day's $ total, PAID / N LATE stamps on past days) with the panel showing the month tally (left to pay, bar, past due /
due in 7 days / needed now), !! Past due, Due in the next 7 days, Later this month, Paid this month, Accounts, and the
buttons + Add bill / Accounts / Phone alerts. Clicking a chip opens that day with the bill first (Selected card: Paid ✓ ·
Edit · Add photo · Remove bill). The everyday calendar stays bill-free on purpose: the Status card carries
`!! N bills past due` (every view) or `$ Bills: $X left this month · next …`, and desktop alerts fire `remind_days`
before each due date and daily while anything is past due. Phone: a Bills tab in the bottom bar.

Every change is logged in `fm_moves` with `task_id` null and kind `bill_paid` · `bill_unpaid` · `bill_add` · `bill_update` ·
`bill_remove` · `bill_restore`, so Undo and "why did this change" work the same as for tasks.

Feed: edge function `bills-ics` (`verify_jwt` off — the token in the URL is the credential; it reads with the service
role, scoped to the user whose `fm_prefs` row holds that token). One all-day event per due date for the previous month
through 12 months out, an alarm `remind_days` before at 9 AM, paid ones marked ✓ with no alarm. The app's "Phone alerts"
panel shows the `webcal://` link; it never appears in this repo.

## Data model (fm_tasks)
| field | meaning |
|---|---|
| title, notes | what it is |
| bucket | `work` or `home` |
| priority | `urgent` !! · `high` ▲ · `normal` ● · `low` – |
| status | `not_started` · `working` · `waiting` (+ `waiting_on`) · `done` (+ `done_at`) |
| job | name from `fm_jobs` |
| size | `15m` · `1h` · `half` · `full` (default `1h`) |
| scheduled_date | the day it sits on. NULL = no day yet: it is in the To-do list |
| target_date | would like it done by |
| dropdead_date | must be done by; never schedule past it |
| planned | true = penciled in from Tomorrow (dashed) |
| promised_to | a person this is owed to; never moved without the owner's say-so |
| nag_hours | 0 = none; else nag every N hours until done |
| confirmed | true once the owner himself set size + priority; false = guessed (the app shows "?") |
| deleted_at | set = in the Trash (hidden everywhere, Put back restores it); NULL = live. Rows in the Trash past 30 days are deleted for good on the next app load |
| carried, carried_from | how many times an unfinished task slipped since the owner last placed it (3 = back to the To-do list), and the day it was first due on |
| source | `app` · `quick` · `tomorrow` · `brain` · `claude` · `morning` · `eod` · `imported` · `gmail` |

Every change the brain, the app controls or a scheduled run makes is logged in `fm_moves`
(batch_id, kind add/move/update/complete/delete/restore/purge/undo, before, after, reason) so Undo
and "why did this move" both have an answer. App batches are `app-<date>`.

## Done · Trash · Undo (v46, Nov 3 2026)
- **Done** (✓ Done on a card, Next up, the mini window): status `done` + `done_at`. The chip stays on its
  day, faded, ✓ in front, struck through, sorted last. Reopen puts it back. Done items never hide on their own.
- **Remove** (× on a done chip, or Remove on any card): soft delete — `deleted_at` is set, the row leaves the
  calendar and sits in the **Trash** (Status card → Trash) with Put back and Delete for good. The brain's
  `delete_task` does the same. Nothing is hard-deleted except Delete for good / Empty trash / the 30-day sweep.
- **Done log** (Status card → Done log): everything finished in the last 30 days, grouped by day, Trash included.
- **Undo**: every change the app makes pushes an entry on a per-window undo stack (last 25) — the toast
  carries an ↶ Undo button for 8 s, the Status card shows "↶ Undo: <last change>", and Ctrl+Z works outside
  a text box. Brain batches land on the same stack (they call `undoLastBatch`).
- Past-day stamp tells the truth: `DONE` when nothing is open on that day, else `N OPEN` (solid red).
- Work tasks sent to a weekend / holiday / PTO day by → Tomorrow or → +1 week land on the next work day and the
  toast says why; drag/drop or Pick a day onto such a day asks first.
- Month scroll: the month in focus (white cells, title) only changes with ‹ › and Today. Scrolling peeks; a
  "↕ viewing October" note shows by the title while scrolled away.

## Click → Selected first · carry forward (v47, Nov 3 2026)
- (v47; replaced in v59, see "The side panel" below) Clicking a chip opened the day panel with THAT task as the
  first card and the rest of the day under "Also on this day".
- Carry forward: on every load, every open task sitting on a day before today moves to today (work → the next
  work day), `carried` goes up by one (↻N on the chip, "Carried ×N · was <day>" status) and `carried_from` keeps
  the day it was first due. Logged in `fm_moves` as `carry-<date>` moves. The update is guarded on the old
  `scheduled_date`, so two windows or the morning plan never double-count. Nothing is left behind on a past day.
- The Mini button is gone for good (the owner removed it on purpose); `initMini` stays harmless.

## Scheduling rules (summary)
1. Nothing goes in without bucket, priority, size and a day.
2. A day holds 8 working hours (7–4 with lunch) minus meetings the owner attends. Weekends and days off hold 0.
3. Order: urgent → promises due → drop-deads within 2 days → planned → high → normal → low.
4. Move first, show, undo. Every move carries a one-line reason.
5. Never past a drop-dead. Never move a promised item unless told. Urgent stays on today.
6. Push LOW then NORMAL toward their targets when a day is full.
7. Home calendar: same filing, lighter touch.
8. Done is done; delete only when told or for an exact duplicate.
9. Guessed sizes stay `confirmed=false`; the brain asks before moving real items to make room for a guess.

## Meetings and days off (fm_meetings)
- Source `pci_outlook`: the owner's published Outlook calendar (ICS). The link is stored in `fm_settings`, never in this repo.
  `ap-meetings` expands recurrences (ical.js, the feed's own VTIMEZONEs), keeps 14 days back / 90 ahead,
  upserts by `source + ext_key`, and deletes `pci_outlook` rows in the window that left the feed. Titles and times only.
- Sources `pcg_holiday` and `pto`: one all-day row per day off (`ext_key` = `pcg-YYYY-MM-DD` / `pto-YYYY-MM-DD`). Written by Claude or by the
  brain (v5, Nov 6 2026: `add_day_off` / `remove_day_off` — "I'm taking Monday off" hatches the day the moment the row lands; the app
  subscribes to `fm_meetings` changes). Never by the sync. RLS: the owner may insert/delete only `pto` / `pcg_holiday` all-day rows
  (migration `fm_meetings_owner_days_off`); `pci_outlook` rows stay sync-only. Undo (`off_add` / `off_remove` in `fm_moves`) puts the row back or removes it.
- `attending` comes from `fm_meeting_rules` (title contains). The app's "I go to this" / "I don't go" buttons write that rule for the whole series.
- App: ■ solid = you go (counts against the 8 h day) · ◌ dashed = invited (not counted) · ◇ = all day / holiday / off.

## Brain tools
`list_jobs`, `list_tasks`, `day_load` (tasks + attended meetings per day, OFF days, guessed items),
`add_task`, `update_task` (moves need a reason; refuses promised items and past-drop-dead),
`complete_task`, `delete_task` (soft: sets `deleted_at`), `ask_adam` (max 3 A/B/C questions, then stop),
for bills `list_bills` (past due first), `mark_bill_paid`, `unmark_bill_paid`, `add_bill`, `update_bill` — a bill is
never a task, and the brain marks one paid only when the owner says so — and for days off `add_day_off` (a day or a run; skips weekends
and days already off; lists work tasks sitting on them so the brain moves them) and `remove_day_off` (PTO only; company holidays stay).
A day off is never a task either. Every read skips `deleted_at` rows. Anthropic key in Supabase Edge Function secrets only.

**Brain v6 (Dec 10, 2026).** Why: a long request once came back cut off (`max_tokens` 1500), nothing was written, and the panel
still said "Done." What changed:
- The reply the panel shows is built from **the rows really written** (`finish()` returns `{reply, memo, actions, batch_id, changed,
  model, ms}`); there is no "Done." fallback. The app prints a receipt line under every answer: `✓ N changes made` or `○ No changes made`.
- A reply that hits `max_tokens` is asked again once with more room (8 000 → 32 000). Nothing from a cut-off reply is run.
- Speed: thinking off and low effort for filing (a ladder steps down to the API defaults, then to the fallback model, on a 400 / 404),
  the system prompt is static and cached, today's picture (jobs, open tasks, To-do list, day loads, alert pause) rides in the user turn
  so the model rarely needs a read call, and a reply made only of successful writes returns without a second model trip.
- New: no day said → the task goes to the To-do list (`scheduled_date` NULL); `start_time` ("HH:MM", Pacific, DST-safe) on
  `add_task` / `update_task`; `pause_alerts` / `resume_alerts` (`fm_prefs` key `alerts_pause`); `add_job`; a move resets the slip count;
  `list_bills` lists autopay bills whose date passed as "auto-charged, not confirmed", apart from past due.
- Model: `AP_MODEL` secret, default `claude-sonnet-5-5`, fallback `claude-sonnet-4-5`.
- **Deploying:** the function Supabase holds is a three-line stub that imports this file from GitHub **at a pinned commit**
  (`https://raw.githubusercontent.com/<owner>/<repo>/<commit sha>/supabase/functions/ap-brain/index.ts`). To ship a change: commit,
  push, redeploy the stub with the new sha, then call it without a login — `401 {"error":"unauthorized"}` means it booted and the
  import resolved. To roll back, point the stub at the older sha.
- Check before a deploy: `deno check` on the file, and the stub-driven run (model and database both faked) that covers one trip for
  clean filing, the cut-off retry, the honest receipt, the fallbacks and Pacific time across DST.

## Quick-add grammar
`!!` or "urgent" · `!` or "high" · "low" · `#home` / `#work` · `@<job prefix>` ·
"today" / "tomorrow" / "fri" / "10/30". Example: `Send James layout fri !! @miner`

Word rules (v59, `parseQuick`), so a title is never eaten or mis-dated:
- a day needs its real name or short form (`mon`, `monday`, `thu`, `thurs` …) — "Monthly report", "Wedge anchors" stay titles;
- a board size is not a date: `1/2`, `1/4`, `3/4` and the eighths (`5/8 drywall`) stay in the title unless written
  `on 5/8` / `by 5/8` / `due 5/8`; a number followed by `"` or `in` is never a date; `13/45` and `11/16/2026` are left alone;
- `high` / `low` set the priority only as the last word (`call James high`) or as `high priority` — "low wall", "high bay" stay
  titles; `urgent`, `!!` and `!` work anywhere.

## Shipping a change
Bump `?v=N` on `css/app.css` and `js/app.js` in `index.html` and `VERSION` in `sw.js` together. GitHub Pages caches files for 10 minutes; the query string makes the browser fetch the new copy right away. Installed-app windows check for new code on wake and every 15 min and reload themselves.

Check before push: `python3 test/all.py` runs every suite (about 6 minutes) and prints one line per suite. Each
suite copies the site, swaps `js/supabase.js` for the in-memory double (`test/fake-supabase.js`), pins the browser
clock (Playwright's clock API) and drives headless Chrome. **No dump from the database is needed any more** — the rows
are made up (`test/synth_seed.py`, `test/_kit.py`); nothing personal is in the repo or in a test run.
Needs `pip install playwright` and a Chrome binary (`CHROME=/path/to/chrome`).

| Suite | Covers |
|---|---|
| `run_tests.py` | the main harness: load, month scroll, Done / Trash / Undo, Done log, quick add, moves across weekends and PTO, carry forward, Add panel, ? popover, edit form, drag, views, phone, bills, clock views, meetings, Day view (screenshots in `test/shots/`) |
| `scroll_test.py` | live channel never loops · a redraw keeps the scroll place (inside and far outside the ±12-month window) · version stamps agree · no merge markers |
| `panel_test.py` | the side panel: a task opens where it sits, SELECTED / OPEN tabs, scroll place kept, pinned title bar, bills, Done log, week list, phone · redraw only on change · hidden-window loading · midnight roll-over |
| `misc_test.py` | quick-add word rules, To-do list, slip rule, big work view, alert pause + one-card nags + nag hours, the light check, autopay bills, the phone (To-do tab, today first, set times, day drop box, folded done items, alerts clear of the tabs), card buttons, Empty trash, Assistant (send / error + Retry / queue / Undo last), voice (stubbed SpeechRecognition), navigation, accounts + bill edit, failures (load / save / offline / new version), typing guard, drag onto a day off, phone |
| `daysoff_test.py` | days off draw however far out they are |
| `alerts_test.py` | sticky alerts |

The double behaves like the real client where it matters: `removeChannel` reports `CLOSED` to that channel's own
callback, `window.__FAKE.emit(table)` sends a live change, `.drop(status)` breaks the connection, `.fail = {"fm_tasks:select": 1}`
makes the next read or write fail, `.reads` counts loads. `window.AP` exposes `draws`, `open`, `panel`, `voice`, `brain`, `parse()`.

## Sticky alerts (v55)
- Every alert (`notify()` in js/app.js) goes on one list, `liveAlerts` (localStorage `fm.alerts.live`, today only), and shows in two places: the OS pop-up (`requireInteraction`, actions `snooze5` / `snooze15` — Chrome allows two) and the in-app card stack `#alert-stack` (`.apal-*` classes: Clear + Snooze 5 / 15 / 30).
- `alertPulse()` runs every 15 s: an uncleared alert chimes again every 2 min (Web Audio chime; if the browser has not unlocked audio, the pop-up is re-shown with `renotify` so the OS makes the sound); a snoozed alert comes back when `until` passes.
- sw.js: a pop-up button posts `{type:"ap-alert", do:"snooze", tag, min}` to the window; closing the pop-up posts `do:"clear"`; clicking its body focuses AP, where the card is still waiting.
- Alerts only run while an AP window is open (minimized is fine). Test: `python3 test/alerts_test.py` (builds its own seed).

## Alerts, bills and the light check (v62, Dec 10 2026)
- **Pause.** The Alerts button (when on) and the bar on top of the alert stack offer Pause 1 hour · until 4:00 · rest of today, and
  ✓ Clear all. The pause is `fm_prefs` key `alerts_pause` = `{until}` so every window and the Assistant ("no alerts until 2") share it.
  Meetings and timed tasks still ring through a pause; drop-deads, bills and nags wait and speak once when it ends.
- **Fewer cards.** Everything due to speak in the same minute is one card per kind: one for bills (tag `bills`), one for nags
  (tag `nags`, "N things still open"). It was one card per bill and per task.
- **Nag hours.** Work items nag 7 a.m. – 4 p.m. on a work day. Home items nag at lunch and 4 – 9 p.m. on a work day, 9 – 9 on a day off.
- **Autopay bills.** A bill with `autopay` = true whose date has passed and has no payment row is `auto`, not `late`: dashed olive chip
  with an `AUTO?` tag, its own panel card "Auto-charged · confirm" (`autoOpen()`, 45 days back), `N AUTO?` stamp on the day. It is left
  out of `pastDue()`, so no LATE badge, no past-due alert, no nag. It is still not paid until the owner hits Paid ✓ — nothing marks a
  bill paid by itself. The coming-due alert for an autopay bill reads "Autopay <day>" (make sure the money is there), not "Bill due".
- **Light check.** The 30-second timer and a window focus first call `rpc("fm_stamp")` — one small SQL function (security invoker, so
  RLS applies) that returns row counts + newest `updated_at` per table. Tables are pulled only when the stamp moved. An idle window
  went from 7 requests every 30 s to 1. No function on the server = the full pull, as before. `fm_prefs` got an `updated_at` touch trigger.
- **Assistant receipt** — see Brain v6.

## Phone (v63, Dec 10 2026)
The phone layout (`body.phone`: width ≤ 740 px, or a short touch screen) is one screen at a time behind a tab bar. v63 brings it level
with the desktop changes of v60 – v62:
- **Six tabs**: Week · To-do · Bills · Month · Add · Assistant. The **To-do tab** (`state.tab = "todo"`, drawn by `renderUnscheduledPanel`
  with no Back button) is the drop box: type a thing, it waits with no day; each line has Today · Tomorrow · ▦ Day · ⏱ Time · → Home/Work ·
  ✓ Done at thumb size. The tab's badge (`#tab-todo-n`) is the count, with `!` when something slipped back. `openUnscheduled()` goes to
  the tab on a phone.
- **Week opens on today.** Days of this week that are already behind fold into one "earlier this week" line (`state.pPast`); three or more
  done items on a day fold into "✓ N done — show" (`state.pDone`, in the week card and in the day panel). A task with a set time shows it
  on its line (`.pchip .tm`). A slipped To-do item is said once under NOW (`.pslip`).
- **A drop box inside a day** (`dropBox(dISO)` in `renderDayPanel`, phone only, today or later): the phone has no top-bar quick add.
- **Typing never zooms the page**: every box on the phone is 16 px or more (iOS zooms below that).
- **Toasts** run the width of the screen above the tabs (they were pinned at 50% and wrapped three words to a line).
- **Alerts in a phone-size window** are a short framed stack under the top bar (46% of the height at most, scrolls inside). It can not
  cover the tab bar. The phone has no Alerts button, so on a phone the alerts stay off; a narrow desktop window is where this shows.
- Add task: the no-day choice reads "No day → To-do". An empty Assistant screen says how it files things.
- `bills-ics` (the bills calendar on the phone): an autopay bill's event reads "autopay", not "due", and its alarm is a heads-up
  ("autopay tomorrow from <account>. Make sure the money is there").
- Not on the phone: the big work view and drag and drop (both need a mouse), and alerts when no AP window is open (needs web push).
The phone app is the same site added to the home screen: `sw.js` is network-first, so it picks up a new version the next time it is opened.

## Clock views (v54)
- **Week** is an hour grid (6a–8p, opens on 7a, 56 px/h) with three ways to work it, picked with the `#wk-modes` buttons in the
  calendar header (built from `WK_MODES` in `js/app.js`; hover = when to use it; the pick is kept in `localStorage fm.wkmode`):
  **1 Tray** (default — untimed tasks wait in a strip on top of each day), **2 Task list** (the left panel lists the week's tasks,
  each with Set time), **3 Auto-fit** (`pencilPlan()` fits untimed tasks into open slots around attended meetings and set tasks —
  dashed "PENCILED" blocks, computed on screen, never stored). **Day** = the same grid for one day (64 px/h) + a task list.
- **Task time** = `fm_tasks.start_at` (timestamptz). A task is "timed" only while `start_at` falls on its `scheduled_date`
  (`timedMin()`), so anything that moves it to another day drops the time without touching the column. Length = `size`.
  Set it by dragging onto the clock (snaps to 15 min), the Set time popover (open slots / typed), or locking a penciled block.
  Timed tasks alert 5 min before and at the time (`alertTick`).
- **Meetings**: click one → I go · I don't go · Remove… (just this one / this one and everything after / all). Remove sets
  `fm_meetings.hidden`; a series remove also writes `fm_meeting_rules.hidden` (+ `hide_from`) and the trigger
  `fm_meetings_hidden_bi` hides matching rows the Outlook sync inserts later, plus anything titled "Canceled: …".
  Hidden rows load into `state.hiddenMeetings`; the Hidden meetings panel puts a series back. Logged to `fm_moves` as
  `mtg_hide` / `mtg_show`; Undo works. Outlook itself is never written to.
- Harness: `test/run_tests.py` T15–T17 (week 1/2/3, drag, set time, pencil + lock, remove/undo/put back, day view) run in the
  Nov 12 world (`RAW` seed, `NOW2`); shots 20–30.

## Live data, redraws and the side panel (v57 – v59, Nov 17 2026)
- **Live channel (v57).** `subscribe()` replaces the channel; supabase-js reports `CLOSED` to the OLD channel's callback when
  it is removed. That callback used to schedule another `subscribe()` — an endless reconnect + full reload + redraw every 3 s
  after the first Refresh press or network blip. A replaced channel is now ignored (`ch !== liveChannel`), there is one retry
  timer, and retries back off 3 s → 60 s.
- **Month window (v57).** `renderMonth` builds ±12 months around the focus month and always stretches to the week on screen
  (`state.mTop`), so a redraw never lands back on the focus month. ‹ › glide from the week on screen (`state.mPrev`, v59) —
  the old pixel offset pointed at another week once the window was rebuilt.
- **Scroll bars (v58).** One look: olive channel, charcoal hairline (inset box-shadow), charcoal grab bar kept clear of the
  channel's lines by transparent borders + `background-clip: padding-box`. Do not set `scrollbar-color` / `scrollbar-width`
  (Chrome would drop the custom look).
- **One load at a time, redraw only on change (v59).** `loadAll()` is single-flight (`loadOnce()` + one shared follow-up
  pass). The fetched rows are compared with what the screen was drawn from (`dataSig`); identical data = no redraw, and the
  task / meeting objects on screen stay the same objects. `timeKey()` forces a redraw when the date changes (month view) or
  the minute changes (clock views, phone). `tickClock()` moves the Today card's clock without a redraw.
  `loadAll({ force: true })` is for callers whose change lives outside the data (Assistant reply, Refresh button).
  `patchTask` also patches the live row by id, so a button or popover drawn before a reload never edits a stale copy.
- **Hidden window (v59).** A minimized / background window keeps loading (at most once a minute; the 30 s poll drops to
  5 min) so the alerts know about meetings and tasks added while it was out of sight.
- **The side panel (v59).** `keepRail()` wraps every panel draw: same screen (`railKey()`) → the scroll place is kept and the
  clicked row / card is pinned to its spot (`pinHere`, `data-at`); new screen → top. Cards open by key (`state.open`:
  `card:<id>` in a day / inbox list, `<list>:<id>` for a row that opens in place on the overview, Coming up, Promises, Done log,
  week Task list). Opening one never closes another (a card closing above would move the one just clicked); the last one
  opened is `.picked` (blue frame, `▸ SELECTED` tab), the others `.opened` (`OPEN` tab) — same frame, so nothing shifts.
  `state.openId` is kept as a get/set handle for older code (get = selected task, set = "only this one" / none).
  From the calendar (`openDay(d, id)`) the card is brought into view (`showPicked`, "jump"); in the panel it only glides
  enough to show its buttons ("nudge"). Done, a move, Esc and leaving the screen close cards. Bills follow the same rule
  (`state.billOpenAt`). Panel title bars are `position: sticky`.

## Look v60 (Dec 10, 2026)
- Panel label strips (`.sec .lab`) are 19 px (phone 17 px), were 10 px: the owner had to hunt for "Tasks" / "Meetings". Labels may wrap.
- Today's month cell carries a solid 7 px red ring (4 px border + 3 px `box-shadow`, inside the 5 px grid gap), was a 3 px dashed border.
  The open day's blue line sits inside the ring (`.day.today.selected`). Week / Day / phone "today" outlines are solid too.

## To-do list · slip rule · big work view (v61, Dec 10 2026)
- **To-do list** = every open task with `scheduled_date` NULL, Work and Home together (`unscheduled()`; the old "Inbox", which stayed empty
  because everything was forced onto a day). Ways in: Quick add with no day typed (`quickAdd`: a day typed, an open day panel or Day view =
  that day; otherwise NULL), a drop box (`dropBox(null)`), the Assistant when no day was said, `→ To-do list` on any card.
  Where it shows: the `#todo-btn` count in the top bar, a To-do card under Next up, the To-do panel (`state.panel = "unscheduled"`), the big view.
  Each line (`todoRow`) carries Today · Tomorrow · ▦ Day · ⏱ Time · → Home/Work · ✓ Done and can be dragged onto a day or the clock.
- **Slip rule** (`carryForward`, `SLIP_MAX = 3`): the 1st and 2nd time an open task is found on a past day it is carried to today (↻N).
  The 3rd time it goes back to the To-do list marked `SLIPPED ×N` — unless it is urgent, promised to someone or has a drop-dead; those keep
  riding on today. A move the owner makes himself (buttons, drag, Set time, the Assistant) sets `carried` back to 0. Nothing is carried while
  the window is hidden, so a window left open no longer counts the days he was away.
- **Big work view** (`state.big`, `openBig` / `renderBig` / `drawBig`, `#big-root`): a click on a panel label marked `.lab.zoom`
  (Status · Today · Meetings · Tasks · To-do; Hours · Meetings · Tasks in a day panel) opens that card about two thirds of the screen,
  bigger type. Tasks = every open task of the day with its buttons out + a drop box + the To-do list beside it; Today = the day clock
  (`dayBoard`, shared with Day view); Meetings = 8 days of meeting cards; Status = the card + bills past due / due in 7 days with Paid ✓.
  ✕ Close, Esc or a click outside closes it. Desktop only.
- Next up prefers a work task on a work day between 7 and 4 (Both view).

## Stages
1. Calendar, panel, quick add + mic, Add task, brain, undo — done
2. Scheduled runs (morning, end of day) — done
3. Meetings on the calendar (Outlook feed direct, every 15 min) — done · days off — done
4. Look v2 — done. Done/Trash/Undo + Done log — done (v46). Bills in AP, old bill calendar retired — done (v49). Days off by voice — done (v51). Day-off look — done (v53: gold square + round seal in month, week, date picker and phone views; past days keep the olive X; ap-brain source wording updated, not yet redeployed, so the deployed brain still says "hatched"). Refresh button — done (v52: top bar, reloads every table, reconnects the live channel, compares the server version with the one on screen and reloads if newer; stamp shows the last pull time). Clock views — done (v54: week hour grid with Tray / Task list / Auto-fit, day grid + list, task times, meeting Remove + Hidden meetings). Sticky alerts — done (v55: stay until Clear or Snooze 5 / 15 / 30, chime every 2 min). Days off with no end date — done (v56). Reconnect loop + scroll place — fixed (v57). Scroll bars redrawn — done (v58). Side panel opens tasks in place, redraw only on change, quick-add word rules, seed-free test suites — done (v59). To-do list, slip rule, big work view — done (v61). Alert pause, one card per kind, autopay bills, light check, Assistant receipt, brain v6 (times by voice included) — done (v62). Phone brought level: To-do tab, today first, day drop box — done (v63). Still to do: web push to the phone when no AP window is open; repeating tasks; a single menu for the top bar; dated tasks → Google Calendar alerts; Jobs tab with timeline bars; Gmail asks → unscheduled; hourly nudge; background tint options
5. Phone-first polish
