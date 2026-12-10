#!/usr/bin/env python3
"""Everything the other checks do not press (v59). Needs no seed. Run: python3 test/misc_test.py
  A quick add: the word rules (day names, board sizes, high / low)      G week / day / bills navigation
  B Inbox: give a task a day                                             H accounts, bill edit / remove / undo, phone alerts
  C card buttons: Working · Set a time · ? · Make it real · chip ‹      I failures: load error, save error, offline, new version
  D Trash: Empty trash                                                   J typing guard, drag onto a day off, mini window, "/" key
  E Assistant: send, error + Retry, queue, Undo last                     K phone: Add, Assistant, month, bills
  F voice: mic → Assistant, mic → Add list, silence sends, no mic"""
import json, sys
from _kit import Site, Checks, fake, row, shot, task
from synth_seed import make_seed

NOW = "2026-11-17T09:00:00-08:00"
def world():
    s = make_seed()
    for t in s["tasks"]:
        if t["id"] in (59, 63, 64): t.update(status="done", done_at="2026-11-13T22:00:00+00:00")
    return s
def toast(page): return page.locator("#toast").inner_text() if page.locator("#toast").is_visible() else ""
def tasks(page): return page.evaluate("window.__FAKE.tables.fm_tasks")
SR_STUB = """window.__SR = [];
class FakeSR { constructor() { window.__SR.push(this); this.started = false; } start() { this.started = true; } stop() { this.started = false; setTimeout(() => this.onend && this.onend(), 30); } abort() { this.stop(); } }
window.SpeechRecognition = FakeSR; window.webkitSpeechRecognition = FakeSR;
window.__say = (text, final = true) => { const r = window.__SR[window.__SR.length - 1]; const res = [{ transcript: text }]; res.isFinal = final; r.onresult({ resultIndex: 0, results: [res] }); };"""

QUICK = [   # typed → what must come out (today = Tue Nov 17, 2026)
    ["Send James layout fri !! @miner", {"title": "Send James layout", "priority": "urgent", "date": "2026-11-20", "job": "Miner"}],
    ["Monthly safety report", {"title": "Monthly safety report", "date": None, "priority": "normal"}],
    ["Wedge anchors for level 2", {"title": "Wedge anchors for level 2", "date": None}],
    ["Monitor the pour thursday", {"title": "Monitor the pour", "date": "2026-11-19"}],
    ["Satellite office layout thurs", {"title": "Satellite office layout", "date": "2026-11-19"}],
    ["Order 5/8 drywall", {"title": "Order 5/8 drywall", "date": None}],
    ["Order 5/8 drywall fri", {"title": "Order 5/8 drywall", "date": "2026-11-20"}],
    ["Order 5/8\" type X on 12/9", {"title": "Order 5/8\" type X", "date": "2026-12-09"}],
    ["Deliver board on 5/8", {"title": "Deliver board", "date": "2027-05-08"}],
    ["Half day 1/2", {"title": "Half day 1/2", "date": None}],
    ["Send layout 10/30", {"title": "Send layout", "date": "2027-10-30"}],
    ["Shops due 12/11 !", {"title": "Shops due", "date": "2026-12-11", "priority": "high"}],
    ["Frame the low wall at grid 4", {"title": "Frame the low wall at grid 4", "priority": "normal"}],
    ["High bay lighting clash", {"title": "High bay lighting clash", "priority": "normal"}],
    ["call James high", {"title": "call James", "priority": "high"}],
    ["call James high fri", {"title": "call James", "priority": "high", "date": "2026-11-20"}],
    ["clean the garage low priority #home", {"title": "clean the garage", "priority": "low", "bucket": "home"}],
    ["urgent call the GC", {"title": "call the GC", "priority": "urgent"}],
    ["high", {"title": "high", "priority": "normal"}],
    ["tomorrow", {"title": "", "date": "2026-11-18"}],
    ["Pick up 3/4 ply today", {"title": "Pick up 3/4 ply", "date": "2026-11-17"}],
    ["RFI 13/45 answer", {"title": "RFI 13/45 answer", "date": None}],
    ["Review rev 11/16/2026 set", {"title": "Review rev 11/16/2026 set", "date": None}],
    ["Call mon", {"title": "Call", "date": "2026-11-23"}],
    ["Tuesday walk with James", {"title": "walk with James", "date": "2026-11-24"}],
]

def main():
    t = Checks()
    with Site(4179) as site:
        # ---------- A. quick add ----------
        t.name = "quick-add"
        page, errors = site.open(world(), now=NOW)
        for text, want in QUICK:
            got = page.evaluate("(s) => window.AP.parse(s)", text)
            miss = {k: got.get(k) for k, v in want.items() if got.get(k) != v}
            t.ok(not miss, f"{text!r} → {got} (wanted {want})")
        page.keyboard.press("/"); page.wait_for_timeout(150)
        t.eq(page.evaluate("document.activeElement.id"), "quick-input", "the / key puts the cursor in Quick add")
        page.keyboard.type("Order 5/8 drywall"); page.keyboard.press("Enter"); page.wait_for_timeout(700)
        new = [r for r in tasks(page) if r["title"] == "Order 5/8 drywall"]
        t.ok(len(new) == 1 and new[0]["scheduled_date"] is None and new[0]["bucket"] == "work", f"typed in the box with no day: it lands in the To-do list, the size left in the title: {new}")
        t.ok("To-do list" in toast(page), f"the toast says where it went: {toast(page)!r}")
        t.eq(page.locator("#todo-btn .tn").inner_text(), "3", "the To-do button counts it")
        t.eq(page.locator("#rail-body form.form").count(), 0, "and nothing opens over what he was doing")
        page.fill("#quick-input", "Order 5/8 drywall fri"); page.keyboard.press("Enter"); page.wait_for_timeout(700)
        new = [r for r in tasks(page) if r["title"] == "Order 5/8 drywall" and r["scheduled_date"]]
        t.ok(len(new) == 1 and new[0]["scheduled_date"] == "2026-11-20", f"with a day typed it goes on that day: {new}")
        t.eq(page.locator("#rail-body .item.picked form.form").count(), 1, "it opens in edit mode, framed, in the day's list")
        page.locator("#rail-body form.form button", has_text="Cancel").click(); page.wait_for_timeout(400)
        page.fill("#quick-input", "tomorrow"); page.keyboard.press("Enter"); page.wait_for_timeout(500)
        t.eq(len([r for r in tasks(page) if not r["title"]]), 0, "a line that is only a date word files nothing")
        t.eq(errors, [], f"no page errors: {errors}")
        page.context.close()

        # ---------- B. To-do list (the old Inbox) ----------
        t.name = "todo"
        page, errors = site.open(world(), now=NOW)
        inbox = page.locator("#rail-body .row.link", has_text="To-do:")
        t.ok("2 waiting" in inbox.inner_text(), f"Status card counts the To-do list: {inbox.inner_text()!r}")
        t.eq(page.locator("#todo-btn .tn").inner_text(), "2", "so does the To-do button in the top bar")
        t.ok("To-do · 2" in page.locator("#rail-body .sec .lab", has_text="To-do").first.inner_text().replace("\n", " ") or "TO-DO · 2" in page.locator("#rail-body .sec .lab", has_text="To-do").first.inner_text().upper(), "and the To-do card under Next up")
        page.click("#todo-btn"); page.wait_for_timeout(500)
        t.ok("to-do" in page.locator("#rail-body .sec.head .lab").inner_text().lower(), "the To-do panel opens from the top bar")
        t.eq(page.locator("#rail-body .todo[data-id]").count(), 2, "with both unscheduled tasks, buttons out")
        page.locator("#rail-body .todo[data-id='127'] button", has_text="▦ Day").click(); page.wait_for_timeout(400)
        t.eq(page.locator(".datepop .dp-day.off").count() >= 8, True, "the date picker marks the days off")
        page.locator(".datepop .dp-day", has_text="17").first.click(); page.wait_for_timeout(600)
        t.eq(row(page, "fm_tasks", 127)["scheduled_date"], "2026-11-17", "▦ Day gives it a day")
        t.eq(page.locator("#rail-body .todo[data-id]").count(), 1, "and it leaves the To-do list")
        page.fill("#rail-body .dropbox input", "Call the yard about scissor lifts"); page.keyboard.press("Enter"); page.wait_for_timeout(600)
        drop = [r for r in tasks(page) if r["title"] == "Call the yard about scissor lifts"]
        t.ok(len(drop) == 1 and drop[0]["scheduled_date"] is None, f"the drop box adds one with no day: {drop}")
        t.eq(page.evaluate("document.activeElement && document.activeElement.closest('.dropbox') ? 1 : 0"), 1, "and the cursor is back in the drop box for the next one")
        did = drop[0]["id"]
        page.locator(f"#rail-body .todo[data-id='{did}'] button", has_text="→ Home").click(); page.wait_for_timeout(500)
        t.eq(row(page, "fm_tasks", did)["bucket"], "home", "→ Home switches the calendar")
        page.locator(f"#rail-body .todo[data-id='{did}'] button", has_text="Tomorrow").click(); page.wait_for_timeout(500)
        t.eq(row(page, "fm_tasks", did)["scheduled_date"], "2026-11-18", "Tomorrow puts it on tomorrow")
        page.locator("#rail-body .todo[data-id='128'] .th").click(); page.wait_for_timeout(400)
        page.locator("#rail-body .item[data-id='128'] button", has_text="Edit").click(); page.wait_for_timeout(400)
        page.fill("#rail-body form.form input[name='scheduled_date']", "2026-12-10")
        page.locator("#rail-body form.form button", has_text="Save").click(); page.wait_for_timeout(600)
        r = row(page, "fm_tasks", 128)
        t.ok(r["scheduled_date"] == "2026-12-10" and r["confirmed"] is True, f"the edit form sets the day and clears the ? ({r['scheduled_date']}, {r['confirmed']})")
        t.ok(any(m["kind"] == "move" and m["task_id"] == 128 for m in page.evaluate("window.__FAKE.tables.fm_moves")), "logged as a move")
        t.ok("Nothing waiting" in page.locator("#rail-body").inner_text(), "the To-do list says it is empty")
        t.eq(errors, [], f"no page errors: {errors}")
        page.context.close()

        # ---------- B3. v62: alert pause · one nag card · home nags wait for lunch · the light 30 s check ----------
        t.name = "v62"
        ALERTS_ON = ("Object.defineProperty(Notification, 'permission', { get: () => 'granted' }); window.__POPS = []; "
                     "(() => { const P = ServiceWorkerRegistration.prototype; P.showNotification = function (t, o) { window.__POPS.push({ t, o }); return Promise.resolve(); }; P.getNotifications = () => Promise.resolve([]); })();")
        w = world()
        w["tasks"] += [task(911, "Nag one", "2026-11-17", nag_hours=2), task(912, "Nag two", "2026-11-17", nag_hours=2), task(913, "Nag three", "2026-11-17", nag_hours=2, priority="high"),
                       task(914, "Home errand after work", "2026-11-17", bucket="home", nag_hours=2)]
        page, errors = site.open(w, now=NOW, storage={"fm.alerts": "on"}, init=ALERTS_ON)
        page.clock.run_for(6000); page.wait_for_timeout(400)
        titles = lambda: page.locator("#alert-stack .apal-card:not(.apal-zz) .apal-title").all_inner_texts()
        t.ok("3 things still open" in titles(), f"three work nags due in the same minute are ONE card: {titles()}")
        t.ok(not any("Home errand" in x for x in titles()), "a home item does not nag at 9 on a work day")
        nag_cards = len(titles())
        page.locator("#alert-stack .apal-bar button", has_text="1 hour").click(); page.wait_for_timeout(500)
        pz = [r for r in page.evaluate("window.__FAKE.tables.fm_prefs") if r["key"] == "alerts_pause"]
        t.ok(len(pz) == 1 and pz[0]["value"]["until"], f"Pause writes the pause to fm_prefs: {pz}")
        t.ok("paused" in page.inner_text("#alerts-btn").lower(), f"the Alerts button says paused: {page.inner_text('#alerts-btn')!r}")
        t.ok(not any("still open" in x for x in titles()), f"paused: the nag card is out of the way: {titles()}")
        pops = page.evaluate("window.__POPS.length")
        page.clock.run_for(5 * 60 * 1000); page.wait_for_timeout(300)
        t.ok(not any("still open" in x for x in page.evaluate("window.__POPS.slice(%d).map(p => p.t)" % pops)), "and nothing nags again while paused")
        page.clock.run_for(58 * 60 * 1000); page.wait_for_timeout(500)
        t.ok(any("still open" in x or "Nag" in x for x in titles()) and "paused" not in page.inner_text("#alerts-btn").lower(), f"when the hour is up the alerts come back: {titles()} / {page.inner_text('#alerts-btn')!r}")
        page.clock.run_for(2 * 3600 * 1000 + 60000); page.wait_for_timeout(500)   # 12:06 — lunch
        t.ok(any("Home errand" in x for x in titles() + page.evaluate("window.__POPS.map(p => p.t + ' ' + (p.o && p.o.body || ''))")), f"the home item nags at lunch: {titles()}")
        t.eq(errors, [], f"no page errors: {errors}")
        page.context.close()
        # bills: ONE card; autopay bills are not "past due" in it
        page, errors = site.open(world(), now=NOW, storage={"fm.alerts": "on"}, init=ALERTS_ON)
        page.clock.run_for(6000); page.wait_for_timeout(400)
        cards = page.locator("#alert-stack .apal-card:not(.apal-zz)")
        bill_cards = [c for c in cards.all() if "bill" in c.locator(".apal-title").inner_text().lower()]
        t.eq(len(bill_cards), 1, f"all bill reminders are one card: {titles()}")
        txt = bill_cards[0].inner_text() if bill_cards else ""
        t.ok("past due" in txt and "Mortgage" not in txt and "Internet" not in txt, f"and the autopay bills are not called past due: {txt!r}")
        t.eq(errors, [], f"no page errors: {errors}")
        page.context.close()
        # the 30 s safety check: one small question, a full pull only when something changed
        page, errors = site.open(world(), now=NOW)
        page.evaluate("window.__FAKE.stamp = true")
        page.clock.run_for(35000); page.wait_for_timeout(400)   # first ask sets the baseline (and pulls once)
        r0, s0 = fake(page, "reads.fm_tasks"), page.evaluate("window.__FAKE.stamps || 0")
        page.clock.run_for(5 * 60 * 1000); page.wait_for_timeout(400)
        r1, s1 = fake(page, "reads.fm_tasks"), page.evaluate("window.__FAKE.stamps || 0")
        t.ok(r1 == r0 and s1 - s0 >= 8, f"five idle minutes: no table pulled ({r0} → {r1}), just the small question asked {s1 - s0} times")
        page.evaluate("window.__FAKE.tables.fm_tasks.find(r => r.scheduled_date === '2026-11-17' && r.status !== 'done').title = 'Changed on the server'")
        page.clock.run_for(35000); page.wait_for_timeout(600)
        t.ok(fake(page, "reads.fm_tasks") == r1 + 1 and "Changed on the server" in page.locator("#cal-body").inner_text() + page.locator("#rail-body").inner_text(), "a change on the server is pulled on the next check and drawn")
        t.eq(errors, [], f"no page errors: {errors}")
        page.context.close()

        # ---------- B2. third slip → back to the To-do list · big work view ----------
        t.name = "slip"
        w = world()
        w["tasks"] += [task(901, "Slipped twice already", "2026-11-16", carried=2, carried_from="2026-11-12"),
                       task(902, "Slipped twice, has a drop-dead", "2026-11-16", carried=2, carried_from="2026-11-12", dropdead_date="2026-11-20"),
                       task(903, "Slipped once", "2026-11-16", carried=1, carried_from="2026-11-13")]
        page, errors = site.open(w, now=NOW)
        r1, r2, r3 = row(page, "fm_tasks", 901), row(page, "fm_tasks", 902), row(page, "fm_tasks", 903)
        t.ok(r1["scheduled_date"] is None and r1["carried"] == 3, f"the third slip goes back to the To-do list ({r1['scheduled_date']}, ×{r1['carried']})")
        t.ok(r2["scheduled_date"] == "2026-11-17" and r2["carried"] == 3, f"but a drop-dead item keeps riding on today ({r2['scheduled_date']}, ×{r2['carried']})")
        t.ok(r3["scheduled_date"] == "2026-11-17" and r3["carried"] == 2, f"a second slip is still carried forward ({r3['scheduled_date']}, ×{r3['carried']})")
        t.ok("To-do" in toast(page) and "Carried" in toast(page), f"the toast says both: {toast(page)!r}")
        t.ok("slipped" in page.locator("#todo-btn .tn").inner_text(), f"the To-do button flags the slip: {page.locator('#todo-btn .tn').inner_text()!r}")
        page.click("#todo-btn"); page.wait_for_timeout(500)
        t.eq(page.locator("#rail-body .todo.slipped[data-id='901'] .slip").inner_text(), "SLIPPED ×3", "it is marked SLIPPED in the list")
        page.locator("#rail-body .todo[data-id='901'] button", has_text="Today").first.click(); page.wait_for_timeout(600)
        r1 = row(page, "fm_tasks", 901)
        t.ok(r1["scheduled_date"] == "2026-11-17" and r1["carried"] == 0, f"putting it on a day himself starts the count over ({r1['scheduled_date']}, ×{r1['carried']})")
        page.keyboard.press("Escape"); page.wait_for_timeout(300)
        for word, ttl in (("Tasks", "TASKS"), ("Status", "STATUS"), ("Today", "TODAY"), ("To-do", "TO-DO LIST")):
            page.locator("#rail-body .sec .lab.zoom", has_text=word).first.click(position={"x": 30, "y": 10}); page.wait_for_timeout(500)
            t.ok(page.locator("#big-root .bigbox").count() == 1 and page.locator("#big-root .bigttl").inner_text().upper() == ttl, f"clicking the {word} label opens it big")
            box = page.locator("#big-root .bigbox").bounding_box()
            t.ok(box["width"] >= 1920 * 0.6 and box["height"] >= 1080 * 0.7, f"about two thirds of the screen ({box['width']:.0f} × {box['height']:.0f})")
            if word == "Tasks":
                t.ok(page.locator("#big-root .biggrid .item .actions button").count() >= 4, "every open task shows its buttons without a click")
                page.fill("#big-root .bigcol .dropbox input >> nth=0", "Typed in the big view"); page.keyboard.press("Enter"); page.wait_for_timeout(600)
                big = [r for r in tasks(page) if r["title"] == "Typed in the big view"]
                t.ok(len(big) == 1 and big[0]["scheduled_date"] == "2026-11-17", f"its drop box adds to that day: {big}")
                t.eq(page.locator("#big-root .bigbox").count(), 1, "and the big view stays open")
            if word == "To-do": page.locator("#big-root .bighead .close").click()
            else: page.keyboard.press("Escape")
            page.wait_for_timeout(300)
            t.eq(page.locator("#big-root.hidden").count(), 1, f"{'✕ Close' if word == 'To-do' else 'Esc'} closes it")
        t.eq(errors, [], f"no page errors: {errors}")
        page.context.close()

        # ---------- C. card buttons ----------
        t.name = "card"
        page, errors = site.open(world(), now=NOW)
        page.locator(".mscroll .chip[data-id='122']").click(); page.wait_for_timeout(500)
        card = page.locator("#rail-body .item[data-id='122']")
        card.locator("button", has_text="Working").click(); page.wait_for_timeout(500)
        t.eq(row(page, "fm_tasks", 122)["status"], "working", "Working sets the status")
        t.ok("Working" in page.locator("#rail-body .item[data-id='122'] .status-pill").first.inner_text() or "Working" in page.locator("#rail-body .item[data-id='122']").inner_text(), "and the card says so")
        page.locator("#rail-body .item[data-id='122'] button", has_text="Set est. time").click(); page.wait_for_timeout(400)
        page.locator(".pop .sz .o", has_text="15 m").click(); page.locator(".pop .pr .o[title='Low']").click(); page.locator(".pop .save").click(); page.wait_for_timeout(600)
        r = row(page, "fm_tasks", 122)
        t.ok(r["size"] == "15m" and r["priority"] == "low" and r["confirmed"] is True, f"the ? popover from the card saves ({r['size']}, {r['priority']}, {r['confirmed']})")
        page.locator("#rail-body .item[data-id='122'] button", has_text="Set a time").click(); page.wait_for_timeout(400)
        first = page.locator(".pop.timepop .r .o").first.inner_text()
        page.locator(".pop.timepop .r .o").first.click(); page.wait_for_timeout(600)
        t.ok(row(page, "fm_tasks", 122)["start_at"] is not None, f"Set a time from the card saves the first open slot ({first})")
        t.eq(page.locator(".mscroll .chip[data-id='122'] .tm").count(), 1, "the chip shows the time")
        page.keyboard.press("Escape"); page.wait_for_timeout(300)
        # planned → real
        page.locator(".mscroll .chip[data-id='125']").click(); page.wait_for_timeout(500)
        t.ok("planned" in page.locator(".mscroll .chip[data-id='125']").get_attribute("class"), "a planned task is dashed on the calendar")
        page.locator("#rail-body .item[data-id='125'] button", has_text="Make it real").click(); page.wait_for_timeout(500)
        t.eq(row(page, "fm_tasks", 125)["planned"], False, "Make it real clears planned")
        # waiting → shows under Promises as owed to him
        page.locator(".mscroll .chip[data-id='124']").click(); page.wait_for_timeout(500)
        page.locator("#rail-body .item[data-id='124'] button", has_text="Edit").click(); page.wait_for_timeout(400)
        page.select_option("#rail-body form.form select[name='status']", "waiting")
        page.fill("#rail-body form.form input[name='waiting_on']", "the inspector")
        page.locator("#rail-body form.form button", has_text="Save").click(); page.wait_for_timeout(600)
        page.keyboard.press("Escape"); page.wait_for_timeout(400)
        t.ok(page.locator("#rail-body .row.pr.in", has_text="the inspector owes you").count() == 1, "a Waiting task shows under Promises as owed to him")
        # chip ‹ skips the trip, the holidays and the weekends
        chip = page.locator(".mscroll .chip[data-id='123']"); chip.scroll_into_view_if_needed(); chip.hover(); page.wait_for_timeout(200)
        chip.locator(".mv.l").click(); page.wait_for_timeout(700)
        t.eq(row(page, "fm_tasks", 123)["scheduled_date"], "2026-11-17", "chip ‹ from Mon Dec 7 lands on the last work day before the trip (Tue Nov 17)")
        t.ok(all(m.get("reason") for m in page.evaluate("window.__FAKE.tables.fm_moves")), "every change in this run is logged with a reason")
        t.eq(errors, [], f"no page errors: {errors}")
        page.context.close()

        # ---------- D. Empty trash ----------
        t.name = "trash"
        page, errors = site.open(world(), now=NOW)
        for tid in (124, 126):
            page.locator(f".mscroll .chip[data-id='{tid}']").click(); page.wait_for_timeout(500)
            page.locator(f"#rail-body .item[data-id='{tid}'] button", has_text="Remove").click(); page.wait_for_timeout(500)
        page.keyboard.press("Escape"); page.wait_for_timeout(300)
        tr = page.locator("#rail-body .row.link", has_text="Trash")
        t.ok("2 items" in tr.inner_text(), f"Trash counts both: {tr.inner_text()!r}")
        tr.click(); page.wait_for_timeout(500)
        page.once("dialog", lambda d: d.accept())
        page.locator("#rail-body button", has_text="Empty trash").click(); page.wait_for_timeout(700)
        t.ok(row(page, "fm_tasks", 124) is None and row(page, "fm_tasks", 126) is None, "Empty trash deletes them for good")
        t.ok(any(m["kind"] == "purge" for m in page.evaluate("window.__FAKE.tables.fm_moves")), "and logs it")
        t.ok("empty" in page.locator("#rail-body .sec.head .lab").inner_text().lower(), "the Trash says empty")
        t.eq(errors, [], f"no page errors: {errors}")
        page.context.close()

        # ---------- E. Assistant ----------
        t.name = "assistant"
        page, errors = site.open(world(), now=NOW)
        mode = {"v": "ok"}
        def brain(route):
            if mode["v"] == "down": return route.fulfill(status=500, body="boom")
            if mode["v"] == "batch": return route.fulfill(status=200, content_type="application/json", body=json.dumps({"reply": "Moved it a day.", "batch_id": "b-77",
                "actions": [{"kind": "move", "title": "Year-end PTO check", "from": "2026-12-08", "to": "2026-12-09", "reason": "test"}]}))
            route.fulfill(status=200, content_type="application/json", body=json.dumps({"reply": "Got it. Nothing changed.", "actions": [], "batch_id": "b-1"}))
        page.context.unroute("**/functions/v1/ap-brain"); page.context.route("**/functions/v1/ap-brain", brain)
        page.fill("#quick-input", "what is on today"); page.click("#tell-btn"); page.wait_for_timeout(900)
        t.eq(page.evaluate("window.AP.panel"), "brain", "typed text + Assistant opens the Assistant panel")
        t.ok("what is on today" in page.locator("#rail-body .bubble.you").last.inner_text(), "his words are in the panel")
        t.ok("Got it" in page.locator("#rail-body .bubble.fm").last.inner_text(), "the reply shows")
        t.eq(page.input_value("#quick-input"), "", "the box is cleared")
        mode["v"] = "down"
        page.fill("#rail-body .brain-input", "move the PTO check a day"); page.keyboard.press("Enter"); page.wait_for_timeout(900)
        t.ok("Didn't get through" in page.locator("#rail-body .bubble.fm").last.inner_text(), "a server error says so in plain words")
        t.eq(page.locator("#rail-body .bubble button", has_text="Retry").count(), 1, "and offers Retry")
        # the server did the move this time (the edge function writes the row and the log itself)
        page.evaluate("""(() => { const T = window.__FAKE.tables; T.fm_tasks.find(r => r.id === 124).scheduled_date = '2026-12-09';
          T.fm_moves.push({ id: 9001, batch_id: 'b-77', kind: 'move', task_id: 124, before: { scheduled_date: '2026-12-08' }, after: { scheduled_date: '2026-12-09' }, reason: 'test' }); })()""")
        mode["v"] = "batch"
        page.locator("#rail-body .bubble button", has_text="Retry").click(); page.wait_for_timeout(1000)
        t.ok("Moved it a day" in page.locator("#rail-body .bubble.fm").last.inner_text(), "Retry gets through")
        t.ok("Year-end PTO check" in page.locator("#rail-body .bubble.fm .acts").last.inner_text(), "what it changed is listed")
        t.eq(page.locator(".mscroll .day[data-iso='2026-12-09'] .chip[data-id='124']").count(), 1, "and the calendar shows the move")
        page.locator("#rail-body button", has_text="Undo last").click(); page.wait_for_timeout(900)
        t.eq(row(page, "fm_tasks", 124)["scheduled_date"], "2026-12-08", "Undo last puts the Assistant's change back")
        t.ok("Undid 1 change" in page.locator("#rail-body .bubble.fm").last.inner_text(), "and says so")
        t.eq(page.locator(".mscroll .day[data-iso='2026-12-08'] .chip[data-id='124']").count(), 1, "the chip is back on its day")
        # two messages in a row: the second waits its turn, neither is lost
        mode["v"] = "ok"
        page.context.unroute("**/functions/v1/ap-brain")
        def slow(route): page.wait_for_timeout(700); route.fulfill(status=200, content_type="application/json", body=json.dumps({"reply": "Done with that one.", "actions": [], "batch_id": "b-2"}))
        page.context.route("**/functions/v1/ap-brain", slow)
        n0 = page.locator("#rail-body .bubble.fm").count()
        page.fill("#rail-body .brain-input", "first thing"); page.keyboard.press("Enter"); page.wait_for_timeout(150)
        page.fill("#rail-body .brain-input", "second thing"); page.keyboard.press("Enter"); page.wait_for_timeout(250)
        t.ok(page.locator("#rail-body .bubble.queued").count() == 1, "a message sent while AP is thinking waits in line")
        page.wait_for_timeout(2600)
        t.eq(page.locator("#rail-body .bubble.fm").count() - n0, 2, "both get an answer")
        t.eq(page.evaluate("window.AP.brain.busy"), False, "and AP is idle again")
        real = [e for e in errors if "status of 500" not in e]   # the one 500 is the outage this block staged on purpose
        t.eq(real, [], f"no page errors: {real}")
        page.context.close()

        # ---------- F. voice ----------
        t.name = "voice"
        page, errors = site.open(world(), now=NOW, init=SR_STUB)
        page.click("#tell-btn"); page.wait_for_timeout(400)
        t.ok(page.evaluate("window.AP.voice.on") and page.evaluate("window.AP.panel") == "brain", "the mic button starts listening and opens the Assistant")
        t.ok("listening" in page.locator("#tell-btn").get_attribute("class"), "the button shows it is listening")
        page.evaluate("window.__say('add call the inspector', false)"); page.wait_for_timeout(200)
        t.ok("call the inspector" in page.locator("#live-bubble .txt").inner_text(), "his words show live while he talks")
        page.evaluate("window.__say('add call the inspector tomorrow', true)"); page.wait_for_timeout(200)
        page.evaluate("window.dispatchEvent(new Event('focus'))"); page.wait_for_timeout(300)   # a refresh mid-sentence must not cut him off
        t.ok(page.evaluate("window.AP.voice.on"), "still listening after a background refresh")
        page.click("#tell-btn"); page.wait_for_timeout(900)
        t.eq(page.evaluate("window.AP.voice.on"), False, "pressing again stops")
        t.ok("call the inspector tomorrow" in page.locator("#rail-body .bubble.you").last.inner_text(), "and sends what he said")
        t.ok("balanced" in page.locator("#rail-body .bubble.fm").last.inner_text(), "the Assistant answers")
        # silence sends by itself
        page.locator("#rail-body .mic").click(); page.wait_for_timeout(300)
        page.evaluate("window.__say('one more thing', true)"); page.clock.run_for(6500); page.wait_for_timeout(700)
        t.eq(page.evaluate("window.AP.voice.on"), False, "six seconds of quiet ends the turn")
        t.ok("one more thing" in page.locator("#rail-body .bubble.you").last.inner_text(), "and sends it")
        # mic in the Add task panel → the list
        page.keyboard.press("Escape"); page.wait_for_timeout(300)
        page.click("#add-btn"); page.wait_for_timeout(400)
        page.locator("#rail-body .addp .mic").click(); page.wait_for_timeout(300)
        page.evaluate("window.__say('Export the level 3 DWG', true)"); page.wait_for_timeout(200)
        page.locator("#rail-body .addp .mic").click(); page.wait_for_timeout(600)
        t.ok("Export the level 3 DWG" in page.input_value("#rail-body .addp textarea"), "the Add task mic drops the words into the list")
        t.eq(errors, [], f"no page errors: {errors}")
        page.context.close()
        page, errors = site.open(world(), now=NOW, init="delete window.SpeechRecognition; delete window.webkitSpeechRecognition; window.SpeechRecognition = undefined; window.webkitSpeechRecognition = undefined;")
        page.click("#tell-btn"); page.wait_for_timeout(400)
        t.ok("Voice needs" in toast(page) and not page.evaluate("window.AP.voice.on"), f"no speech engine: it says so and does not hang ({toast(page)!r})")
        page.context.close()

        # ---------- G. navigation ----------
        t.name = "nav"
        page, errors = site.open(world(), now=NOW)
        page.click("#view-seg button[data-view='week']"); page.wait_for_timeout(600)
        t.ok("Nov 15" in page.locator("#cal-title").inner_text(), f"week view shows this week: {page.locator('#cal-title').inner_text()!r}")
        page.click("#next-btn"); page.wait_for_timeout(500)
        t.ok("Nov 22" in page.locator("#cal-title").inner_text(), "› moves a week")
        t.eq(page.locator(".tg-tray.off").count(), 5, "next week's five days off are marked on the week view")
        page.click("#prev-btn"); page.click("#prev-btn"); page.wait_for_timeout(500)
        t.ok("Nov 8" in page.locator("#cal-title").inner_text(), "‹ moves back")
        page.click("#today-btn"); page.wait_for_timeout(500)
        t.eq(page.locator(".tg-col.today").get_attribute("data-iso"), "2026-11-17", "Today returns to this week")
        page.locator(".tg-head .dow", has_text="Monday").click(); page.wait_for_timeout(500)
        t.ok("Monday, Nov 16" in page.locator("#cal-title").inner_text(), "a weekday header opens that day")
        page.click("#next-btn"); page.wait_for_timeout(400)
        t.ok("Tuesday, Nov 17" in page.locator("#cal-title").inner_text(), "› moves a day in Day view")
        t.eq(page.locator(".dv-side .trow").count(), 3, "today's three tasks are listed beside the clock")
        page.click('#bucket-seg button[data-bucket="bills"]'); page.wait_for_timeout(600)
        t.ok(page.locator(".dayview").count() == 1, "Day view in $ Bills mode draws")
        page.click("#view-seg button[data-view='week']"); page.wait_for_timeout(500)
        t.eq(page.locator(".week .day.bills").count(), 7, "Week view in $ Bills mode draws seven day boxes")
        page.click("#view-seg button[data-view='month']"); page.wait_for_timeout(500)
        t.ok(page.locator(".mscroll .bchip").count() >= 10, "back to the bills month")
        page.click('#bucket-seg button[data-bucket="home"]'); page.wait_for_timeout(500)
        t.eq(page.locator(".mscroll .mtg.going, .mscroll .mtg.invited").count(), 0, "the Home calendar leaves work meetings out")
        t.ok(page.locator(".mscroll .chip[data-id='121']").count() == 1 and page.locator(".mscroll .chip[data-id='122']").count() == 0, "and shows home tasks only")
        page.reload(); page.wait_for_selector(".mweek", state="attached"); page.wait_for_timeout(600)
        t.ok("on" in page.locator('#bucket-seg button[data-bucket="home"]').get_attribute("class"), "the calendar he picked sticks after a reload")
        t.eq(errors, [], f"no page errors: {errors}")
        page.context.close()

        # ---------- H. accounts, bill edit ----------
        t.name = "bills"
        page, errors = site.open(world(), now=NOW)
        page.click('#bucket-seg button[data-bucket="bills"]'); page.wait_for_timeout(600)
        page.locator("#rail-body button", has_text="Accounts").click(); page.wait_for_timeout(400)
        page.fill("#rail-body input[name='bank']", "Test Bank"); page.fill("#rail-body input[name='nick']", "Savings"); page.fill("#rail-body input[name='last4']", "9911")
        page.locator("#rail-body button", has_text="Add account").click(); page.wait_for_timeout(500)
        acc = [a for a in page.evaluate("window.__FAKE.tables.fm_accounts") if a["bank"] == "Test Bank"]
        t.ok(len(acc) == 1 and acc[0]["last4"] == "9911", f"an account is added: {acc}")
        r = page.locator("#rail-body .brow", has_text="Test Bank")
        r.locator("button", has_text="Edit").click(); page.wait_for_timeout(300)
        page.fill("#rail-body input[name='nick']", "Rainy day"); page.locator("#rail-body button", has_text="Save changes").click(); page.wait_for_timeout(500)
        t.eq([a for a in page.evaluate("window.__FAKE.tables.fm_accounts") if a["bank"] == "Test Bank"][0]["nick"], "Rainy day", "and edited")
        page.once("dialog", lambda d: d.accept())
        page.locator("#rail-body .brow", has_text="Test Bank").locator("button", has_text="Delete").click(); page.wait_for_timeout(500)
        t.eq(len([a for a in page.evaluate("window.__FAKE.tables.fm_accounts") if a["bank"] == "Test Bank"]), 0, "and deleted")
        page.locator("#rail-body .close").click(); page.wait_for_timeout(400)
        # v62 — autopay bills whose date passed are "auto-charged, confirm": never LATE, never in the past-due count
        auto_rows = page.locator("#rail-body .sec.autoc .brow")
        names = auto_rows.locator(".tt b").all_inner_texts()
        t.ok(sorted(names) == ["Internet", "Mortgage"], f"the two autopay bills with a passed date sit under Auto-charged · confirm: {names}")
        late_names = page.locator("#rail-body .sec.late .brow .tt b").all_inner_texts()
        t.ok(late_names and "Mortgage" not in late_names and "Internet" not in late_names, f"and are not in Past due: {late_names}")
        t.ok("AUTO" in auto_rows.first.locator(".tt small").inner_text(), f"the row says AUTO · confirm: {auto_rows.first.locator('.tt small').inner_text()!r}")
        badge = page.locator('#bucket-seg button[data-bucket="bills"] .bbadge').inner_text()
        t.eq(badge, f"{len(late_names)} LATE", "the LATE badge counts by-hand bills only")
        t.eq(page.locator(".mscroll .bchip.st-auto[data-bill='1'][data-due='2026-11-01'] .tag").inner_text(), "AUTO?", "its chip on the calendar says AUTO?, not LATE")
        t.eq(page.locator(".mscroll .bchip.st-late[data-bill='1']").count(), 0, "no autopay chip is marked LATE")
        n0 = len(page.evaluate("window.__FAKE.tables.fm_bill_payments"))
        page.locator("#rail-body .sec.autoc .brow", has_text="Mortgage").locator("button", has_text="Paid").click(); page.wait_for_timeout(700)
        pays = page.evaluate("window.__FAKE.tables.fm_bill_payments")
        t.ok(len(pays) == n0 + 1 and pays[-1]["bill_id"] == 1 and pays[-1]["due_date"] == "2026-11-01", "Paid ✓ there confirms it — only his click marks it paid")
        t.eq(page.locator("#rail-body .sec.autoc .brow .tt b").all_inner_texts(), ["Internet"], "and it leaves the confirm list")
        page.keyboard.press("Control+z"); page.wait_for_timeout(600)
        t.eq(len(page.evaluate("window.__FAKE.tables.fm_bill_payments")), n0, "Ctrl+Z takes the confirm back")
        # edit a bill from its in-place card
        rowsel = page.locator("#rail-body .brow[data-at]", has_text="Power").first
        rowsel.click(); page.wait_for_timeout(700)
        page.locator("#rail-body .item.bill.picked button", has_text="Edit").click(); page.wait_for_timeout(500)
        t.ok("edit bill" in page.locator("#rail-body .sec.head .lab").inner_text().lower(), "Edit opens the bill form")
        page.fill("#rail-body input[name='amount']", "151.25")
        page.locator("#rail-body button", has_text="Save changes").click(); page.wait_for_timeout(700)
        t.eq(float([b for b in page.evaluate("window.__FAKE.tables.fm_bills") if b["name"] == "Power"][0]["amount"]), 151.25, "the new amount is saved")
        t.ok(any(m["kind"] == "bill_update" for m in page.evaluate("window.__FAKE.tables.fm_moves")), "and logged")
        page.once("dialog", lambda d: d.accept())
        page.locator("#rail-body .item.bill button", has_text="Remove bill").first.click(); page.wait_for_timeout(700)
        t.ok([b for b in page.evaluate("window.__FAKE.tables.fm_bills") if b["name"] == "Power"][0]["deleted_at"], "Remove bill sends it to the Trash")
        t.eq(page.locator(".mscroll .bchip", has_text="Power").count(), 0, "it is off the calendar")
        page.keyboard.press("Control+z"); page.wait_for_timeout(700)
        t.ok(page.locator(".mscroll .bchip", has_text="Power").count() >= 10, "Ctrl+Z brings the bill back")
        page.locator("#rail-body button", has_text="Phone alerts").click(); page.wait_for_timeout(700)
        t.eq(page.locator("#rail-body a.btn.primary[href^='webcal://']").count(), 1, "Phone alerts shows the calendar link")
        t.eq(len(page.evaluate("window.__FAKE.tables.fm_prefs")), 1, "and keeps its private token")
        t.eq(errors, [], f"no page errors: {errors}")
        page.context.close()

        # ---------- I. failures ----------
        t.name = "failures"
        page, errors = site.open(world(), now=NOW, service_workers="block")
        chips0 = page.locator(".mscroll .chip").count()
        page.evaluate("(() => { window.__FAKE.fail = { 'fm_tasks:select': 1 }; window.__FAKE.emit('fm_tasks'); })()"); page.wait_for_timeout(800)
        t.ok("Load failed" in toast(page), f"a failed load says so: {toast(page)!r}")
        t.ok("bad" in page.locator("#refresh-btn").get_attribute("class") and "!!" in page.locator("#refresh-stamp").inner_text(), "the Refresh button shows it is not up to date")
        t.eq(page.locator(".mscroll .chip").count(), chips0, "what was on screen stays on screen")
        page.evaluate("window.__FAKE.emit('fm_tasks')"); page.wait_for_timeout(800)
        t.ok("bad" not in page.locator("#refresh-btn").get_attribute("class"), "the next good load clears the warning")
        page.locator(".mscroll .chip[data-id='121']").click(); page.wait_for_timeout(500)
        page.evaluate("window.__FAKE.fail = { 'fm_tasks:update': 1 }")
        page.locator("#rail-body .item[data-id='121'] button", has_text="✓ Done").click(); page.wait_for_timeout(600)
        t.ok("Save failed" in toast(page), f"a failed save says so: {toast(page)!r}")
        t.eq(row(page, "fm_tasks", 121)["status"], "not_started", "and nothing is changed")
        t.ok("is-done" not in page.locator(".mscroll .chip[data-id='121']").get_attribute("class"), "the chip does not pretend it is done")
        page.keyboard.press("Escape"); page.wait_for_timeout(300)
        page.evaluate("Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })")
        page.click("#refresh-btn"); page.wait_for_timeout(500)
        t.ok("Offline" in toast(page), f"Refresh while offline says so: {toast(page)!r}")
        page.evaluate("Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })")
        page.click("#refresh-btn"); page.wait_for_timeout(1200)
        t.ok("Up to date" in toast(page), f"Refresh when current says so: {toast(page)!r}")
        ver = page.locator(".ver").inner_text()
        page.route("**/index.html?fresh=*", lambda r: r.fulfill(status=200, content_type="text/html", body='<span class="ver" title="x">v999</span>'))
        loads = []
        page.on("load", lambda: loads.append(1))
        page.click("#refresh-btn"); page.wait_for_timeout(900)
        t.ok("New version v999" in toast(page), f"a newer version on the server is announced: {toast(page)!r}")
        page.wait_for_timeout(2500)
        t.eq(len(loads), 1, "and the app reloads itself once")
        page.wait_for_selector(".mweek", state="attached"); page.wait_for_timeout(500)
        t.eq(page.locator(".ver").inner_text(), ver, "it comes back up")
        page.context.close()

        # ---------- J. typing guard, drag onto a day off, mini, keys ----------
        t.name = "guards"
        page, errors = site.open(world(), now=NOW)
        page.click("#quick-input"); page.keyboard.type("half a thought")
        d0 = page.evaluate("window.AP.draws")
        page.evaluate("(() => { window.__FAKE.tables.fm_tasks.find(r => r.id === 123).title = 'Changed while typing'; window.__FAKE.emit('fm_tasks'); })()"); page.wait_for_timeout(900)
        t.eq(page.evaluate("window.AP.draws") - d0, 0, "no redraw under his fingers while he types")
        t.eq(page.input_value("#quick-input"), "half a thought", "what he typed is untouched")
        page.fill("#quick-input", ""); page.clock.run_for(2500); page.wait_for_timeout(700)
        t.ok("Changed while typing" in page.locator(".mscroll .chip[data-id='123']").inner_text(), "the change lands as soon as he is done typing")
        page.once("dialog", lambda d: d.accept())
        page.locator(".mscroll .chip[data-id='122']").drag_to(page.locator(".mscroll .day[data-iso='2026-11-18']")); page.wait_for_timeout(700)
        t.eq(row(page, "fm_tasks", 122)["scheduled_date"], "2026-11-18", "dragging work onto a day off asks first, then does it")
        page.keyboard.press("Control+z"); page.wait_for_timeout(600)
        t.eq(row(page, "fm_tasks", 122)["scheduled_date"], "2026-11-17", "Ctrl+Z takes it back")
        page.once("dialog", lambda d: d.dismiss())
        page.locator(".mscroll .chip[data-id='122']").drag_to(page.locator(".mscroll .day[data-iso='2026-11-19']")); page.wait_for_timeout(600)
        t.eq(row(page, "fm_tasks", 122)["scheduled_date"], "2026-11-17", "saying no to the question leaves it where it was")
        page.once("dialog", lambda d: d.dismiss())
        page.locator(".mscroll .chip[data-id='120']").drag_to(page.locator(".mscroll .day[data-iso='2026-12-08']")); page.wait_for_timeout(600)
        t.eq(row(page, "fm_tasks", 120)["scheduled_date"], "2026-11-17", "a promised task asks before it moves")
        t.eq(errors, [], f"no page errors: {errors}")
        page.context.close()
        page, errors = site.open(world(), now=NOW, query="?mini=1")
        t.ok(page.locator("#mini-root").count() == 1 and errors == [], f"the small window mode still loads clean: {errors}")
        page.context.close()

        # ---------- K. phone ----------
        t.name = "phone"
        page, errors = site.open(world(), now=NOW, viewport=(402, 874), mobile=True)
        page.click("#tabs button[data-tab='add']"); page.wait_for_timeout(500)
        page.fill("#rail-body .addp textarea", "Buy the adapter\nCharge the camera")
        page.locator("#rail-body .picks .o", has_text="Home").click(); page.wait_for_timeout(300)
        page.locator("#rail-body button", has_text="Just add").click(); page.wait_for_timeout(700)
        new = [r for r in tasks(page) if r["title"] in ("Buy the adapter", "Charge the camera")]
        t.ok(len(new) == 2 and all(r["bucket"] == "home" and r["scheduled_date"] == "2026-11-17" for r in new), f"phone Add files both on today, Home: {[(r['title'], r['bucket'], r['scheduled_date']) for r in new]}")
        page.click("#tabs button[data-tab='brain']"); page.wait_for_timeout(500)
        page.fill("#rail-body .brain-input", "how is my day"); page.keyboard.press("Enter"); page.wait_for_timeout(900)
        t.ok("balanced" in page.locator("#rail-body .bubble.fm").last.inner_text(), "phone Assistant answers")
        page.click("#tabs button[data-tab='month']"); page.wait_for_timeout(500)
        t.eq(page.locator(".pm-cell.off").count(), 9, "phone month marks November's nine days off")
        page.locator(".pnav button[aria-label='Next month']").click(); page.wait_for_timeout(400)
        t.ok("December 2026" in page.locator(".pnav .pttl").inner_text(), "phone month › moves a month")
        page.click("#tabs button[data-tab='week']"); page.wait_for_timeout(500)
        page.locator(".pnav button[aria-label='Next week']").click(); page.wait_for_timeout(400)
        t.ok("Nov 22" in page.locator(".pnav .pttl").inner_text(), "phone week › moves a week")
        page.click("#tabs button[data-tab='bills']"); page.wait_for_timeout(600)
        n0 = fake(page, "tables.fm_bill_payments.length")
        page.locator("#rail-body .brow button.pay").first.click(); page.wait_for_timeout(700)
        t.eq(fake(page, "tables.fm_bill_payments.length"), n0 + 1, "phone Bills: Paid ✓ saves")
        t.eq(errors, [], f"no page errors: {errors}")
        page.context.close()

        # ---------- L. phone, v63: To-do tab · today first · set times on the cards · a drop box in the day · alerts stay off the tabs ----------
        t.name = "phone-v63"
        w = world()
        w["tasks"] += [task(931, "Walk the level 3 layout", "2026-11-17", start_at="2026-11-17T13:00:00-08:00"),
                       task(932, "No day yet, work", None), task(933, "Slipped home errand", None, bucket="home", carried=3, carried_from="2026-11-10"),
                       task(934, "Done one", "2026-11-17", status="done", done_at="2026-11-17T16:10:00+00:00"), task(935, "Done two", "2026-11-17", status="done", done_at="2026-11-17T16:20:00+00:00"),
                       task(936, "Done three", "2026-11-17", status="done", done_at="2026-11-17T16:30:00+00:00")]
        page, errors = site.open(w, now=NOW, viewport=(390, 844), mobile=True)
        waiting = lambda: [r for r in tasks(page) if not r["scheduled_date"] and r["status"] != "done" and not r["deleted_at"]]
        t.eq(page.locator("#tabs button").count(), 6, "six tabs on the phone")
        t.eq(page.evaluate("[...document.querySelectorAll('#tabs button')].filter(b => b.querySelector('span').scrollWidth > b.clientWidth).length"), 0, "every tab label fits its button at 390 px")
        n_wait = len(waiting())
        t.eq(page.locator("#tab-todo-n").inner_text(), f"{n_wait}!", "the To-do tab carries the count, with ! because one slipped back")
        # the week opens on today
        t.eq(page.locator(".pearlier").count(), 1, "Tuesday: Sunday and Monday fold into one 'earlier this week' line")
        t.eq(page.locator(".pday.past").count(), 0, "so no past-day card sits above today")
        first_card = page.locator(".pweek .pday").first
        t.ok("today" in first_card.get_attribute("class"), "today is the first day card")
        t.eq(page.locator(".pday.today .pchip .tm").inner_text(), "1p", "a task with a set time shows the time on its line")
        t.ok("3 done" in page.locator(".pday.today .pd-done").inner_text() and page.locator(".pday.today .pchip.is-done").count() == 0, "three done items fold into one line")
        page.evaluate("document.getElementById('rail').scrollTop = 140"); page.wait_for_timeout(150)
        y0 = page.locator(".pday.today .pd-done").bounding_box()["y"]
        page.locator(".pday.today .pd-done").click(); page.wait_for_timeout(400)
        t.eq(page.locator(".pday.today .pchip.is-done").count(), 3, "a tap shows them")
        y1 = page.locator(".pday.today .pd-done").bounding_box()["y"]
        t.ok(abs(y1 - y0) < 3 and page.evaluate("document.getElementById('rail').scrollTop") >= 130, f"and the screen holds still when they open (the line stays put: {y0:.0f} → {y1:.0f})")
        page.locator(".pearlier").click(); page.wait_for_timeout(400)
        t.eq(page.locator(".pday.past").count(), 2, "a tap on the line shows the earlier days")
        # the slipped notice goes to the To-do tab
        t.ok("slipped" in page.locator("#rail-body .pslip").inner_text(), "a slipped item is said once under NOW")
        page.locator("#rail-body .pslip .row").click(); page.wait_for_timeout(500)
        t.eq(page.locator("#tabs button.on").get_attribute("data-tab"), "todo", "and a tap on it opens the To-do tab")
        t.eq(page.locator("#rail-body .close").count(), 0, "the To-do tab is a screen of its own (no Back)")
        t.eq(page.locator("#rail-body .todo").count(), n_wait, "every waiting item is listed")
        t.ok(page.locator("#rail-body .todo.slipped .slip").inner_text().startswith("SLIPPED"), "the slipped one is marked")
        fs = page.evaluate("parseFloat(getComputedStyle(document.querySelector('#rail-body .dropbox input')).fontSize)")
        t.ok(fs >= 16, f"the drop box types at 16 px or more, so the iPhone does not zoom the page ({fs})")
        hb = page.evaluate("Math.min(...[...document.querySelectorAll('#rail-body .todo .tb .btn')].map(b => b.getBoundingClientRect().height))")
        t.ok(hb >= 40, f"its buttons are thumb size ({hb:.0f} px)")
        page.fill("#rail-body .dropbox input", "Typed on the phone"); page.keyboard.press("Enter"); page.wait_for_timeout(700)
        got = [r for r in tasks(page) if r["title"] == "Typed on the phone"]
        t.ok(len(got) == 1 and got[0]["scheduled_date"] is None, f"the drop box files it with no day: {got}")
        t.eq(page.locator("#tab-todo-n").inner_text(), f"{n_wait + 1}!", "the count on the tab goes up")
        tb = page.locator("#toast").bounding_box(); tabs_box = page.locator("#tabs").bounding_box()
        t.ok(tb and tb["width"] >= 300 and tb["y"] + tb["height"] <= tabs_box["y"], f"the toast runs the width of the screen, above the tabs: {tb}")
        page.locator("#rail-body .todo", has_text="Typed on the phone").locator("button", has_text="Today").click(); page.wait_for_timeout(700)
        t.eq([r for r in tasks(page) if r["title"] == "Typed on the phone"][0]["scheduled_date"], "2026-11-17", "Today puts it on today")
        box = page.locator(".pop")
        page.locator("#rail-body .todo", has_text="No day yet, work").locator("button", has_text="▦ Day").click(); page.wait_for_timeout(500)
        bb = box.first.bounding_box()
        t.ok(bb and bb["x"] >= 0 and bb["x"] + bb["width"] <= 390, f"the day picker fits the phone screen: {bb}")
        page.mouse.click(8, 120); page.wait_for_timeout(300)
        # a drop box inside a day
        page.click("#tabs button[data-tab='week']"); page.wait_for_timeout(500)
        page.locator(".pday.today .pd-head").click(); page.wait_for_timeout(600)
        page.fill("#rail-body .dropbox input", "Added from inside the day"); page.keyboard.press("Enter"); page.wait_for_timeout(700)
        got = [r for r in tasks(page) if r["title"] == "Added from inside the day"]
        t.ok(len(got) == 1 and got[0]["scheduled_date"] == "2026-11-17" and page.evaluate("window.AP.panel") == "day", f"a day's own drop box adds to that day and stays there: {got}")
        t.ok("done" in page.locator("#rail-body .pd-done").inner_text(), "the day's done items are folded there too")
        page.locator("#rail-body .close").click(); page.wait_for_timeout(400)
        page.click("#tabs button[data-tab='add']"); page.wait_for_timeout(400)
        t.eq(page.locator("#rail-body .picks .o", has_text="No day → To-do").count(), 1, "Add task names the no-day choice for what it is")
        page.click("#tabs button[data-tab='brain']"); page.wait_for_timeout(400)
        t.ok("To-do list" in page.locator("#rail-body .brain-empty").inner_text(), "an empty Assistant screen says how it files things")
        t.eq(errors, [], f"no page errors: {errors}")
        page.context.close()
        # alerts on a phone-size window: a short framed stack under the top bar, never on top of the tabs
        w = world()
        w["tasks"] += [task(941, "Nag one", "2026-11-17", nag_hours=2), task(942, "Nag two", "2026-11-17", nag_hours=2)]
        page, errors = site.open(w, now=NOW, viewport=(375, 667), mobile=True, storage={"fm.alerts": "on"},
                                 init="Object.defineProperty(Notification, 'permission', { get: () => 'granted' }); (() => { const P = ServiceWorkerRegistration.prototype; P.showNotification = () => Promise.resolve(); P.getNotifications = () => Promise.resolve([]); })();")
        page.clock.run_for(6000); page.wait_for_timeout(500)
        st, tabs_box = page.locator("#alert-stack").bounding_box(), page.locator("#tabs").bounding_box()
        t.ok(page.locator("#alert-stack .apal-card").count() >= 2, f"alerts are up: {page.locator('#alert-stack .apal-title').all_inner_texts()}")
        t.ok(st and st["y"] + st["height"] < tabs_box["y"] - 100, f"the alert stack ends well above the tab bar ({st['y'] + st['height']:.0f} vs {tabs_box['y']:.0f})")
        page.click("#tabs button[data-tab='todo']", timeout=4000); page.wait_for_timeout(400)
        t.eq(page.locator("#tabs button.on").get_attribute("data-tab"), "todo", "and a tab still takes a tap while alerts are showing")
        t.eq(errors, [], f"no page errors: {errors}")
        page.context.close()
    return t.done()

if __name__ == "__main__":
    sys.exit(main())
