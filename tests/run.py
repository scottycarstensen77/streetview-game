import asyncio, json, re, sys
from playwright.async_api import async_playwright
OUT = "/workspace/streetview-game/screenshots"
URL = "file:///workspace/streetview-game/index.html"
STUB = open("/workspace/streetview-game/tests/maps-stub.js").read()
results = []
def check(name, ok, extra=""):
    results.append((name, bool(ok), extra)); print(("PASS " if ok else "FAIL ") + name + (" — " + str(extra) if extra else ""), flush=True)

async def new_page(browser, label, touch, w, h, stub=True, errs=None):
    ctx = await browser.new_context(viewport={"width": w, "height": h}, has_touch=touch, is_mobile=touch, device_scale_factor=2 if touch else 1)
    async def fonts(route): await route.fulfill(status=200, content_type="text/css", body="/* fonts stubbed */")
    await ctx.route("**/fonts.googleapis.com/**", fonts)
    page = await ctx.new_page()
    errs = errs if errs is not None else []
    page.on("console", lambda m: errs.append(f"[{label}] console.{m.type}: {m.text}") if m.type in ("error", "warning") else None)
    page.on("pageerror", lambda e: errs.append(f"[{label}] pageerror: {e}"))
    page.on("requestfailed", lambda r: errs.append(f"[{label}] requestfailed: {r.url}"))
    if stub: await page.add_init_script(STUB)
    await page.goto(URL)
    return ctx, page, errs

async def score(page): return int((await page.inner_text("[data-testid=score]")).strip())
async def wait_sign(page, timeout=15000): await page.wait_for_selector("[data-sign]", timeout=timeout)
async def wait_idx(page, n):  # wait until HUD shows STOP n
    await page.wait_for_function(f"document.querySelector('.game-hud').innerText.includes('{n}/')", timeout=20000)

async def play(browser, label, touch, w, h, plan):
    ctx, page, errs = await new_page(browser, label, touch, w, h)
    await page.screenshot(path=f"{OUT}/{label}-0-splash.png")
    await page.fill("#pname", "Scotty")
    await page.keyboard.press("Enter")
    await page.wait_for_selector("text=MISSION SETUP")
    await page.click("button.pill:has-text('Rome')")
    await page.click("button.scale-btn:has-text('Block')")
    await page.wait_for_function("document.querySelector('.btn.primary') && !document.querySelector('.btn.primary').disabled")
    await page.screenshot(path=f"{OUT}/{label}-1-setup.png", full_page=True)
    # keyboard must not do anything while typing in an input (setup)
    await page.fill("#locq", "a b")
    await page.click("text=LAUNCH")
    await page.wait_for_selector("[role=dialog][aria-label='Zooming to your location']")
    await page.screenshot(path=f"{OUT}/{label}-2-zoom.png")
    await page.wait_for_selector(".game-layout", timeout=15000)
    await wait_sign(page)
    await page.wait_for_timeout(500)
    await page.screenshot(path=f"{OUT}/{label}-3-game-sign.png")
    pts = []
    for i, how in enumerate(plan):
        await wait_idx(page, i + 1)
        await wait_sign(page)
        before = await score(page)
        if how == "space": await page.keyboard.press("Space")
        elif how == "enter": await page.keyboard.press("Enter")
        elif how == "click":
            b = await page.locator("[data-sign]").bounding_box(); await page.mouse.click(b["x"] + b["width"] / 2, b["y"] + b["height"] / 2)
        elif how == "scrim": await page.mouse.click(8, 140 if w < 860 else 120)  # darkened overlay, outside the button
        elif how == "touch": 
            b = await page.locator("[data-sign]").bounding_box(); await page.touchscreen.tap(b["x"] + b["width"] / 2, b["y"] + b["height"] / 2)
        elif how == "touch-scrim": await page.touchscreen.tap(8, 140)
        elif how == "miss":
            # focus END and press Space: must NOT tap the sign (it should arm the END confirmation)
            await page.focus(".game-hud button")
            await page.keyboard.press("Space")
            await page.wait_for_selector("text=SURE?")
            check(f"{label}: Space on focused END doesn't tap the sign", await page.locator("[data-sign]").count() == 1 and await score(page) == before)
            await page.wait_for_selector("text=Missed", timeout=8000)
            await page.screenshot(path=f"{OUT}/{label}-4-game-missed.png")
            pts.append(0); continue
        await page.wait_for_timeout(250)
        after = await score(page)
        gained = after - before
        check(f"{label}: stop {i+1} scored via {how}", 100 <= gained <= 250, f"+{gained}")
        check(f"{label}: stop {i+1} scored exactly once (no touch+click double fire)", await page.locator("[data-sign]").count() == 0)
        pts.append(gained)
        if i == 0: await page.screenshot(path=f"{OUT}/{label}-4-game-scored.png")
    await page.wait_for_selector("text=MISSION COMPLETE", timeout=20000)
    final = int(await page.inner_text("[data-testid=final-score]"))
    await page.wait_for_timeout(500)
    await page.screenshot(path=f"{OUT}/{label}-5-results.png", full_page=True)
    check(f"{label}: final score = sign points + bonus", final >= sum(pts), f"final {final}, sign pts {sum(pts)}")
    summary = await page.inner_text("section[aria-labelledby=sum-h]")
    check(f"{label}: summary lists all stops with a miss", summary.count("missed") == plan.count("miss") and summary.count("+") >= len(plan) - plan.count("miss"))
    # leaderboard
    await page.click("text=LEADERBOARD")
    await page.wait_for_selector("[role=dialog][aria-label=Leaderboard]")
    await page.wait_for_selector("text=YOUR RANK")
    await page.screenshot(path=f"{OUT}/{label}-6-leaderboard.png")
    check(f"{label}: leaderboard shows this run", "Scotty" in await page.inner_text("[role=dialog]"))
    await page.keyboard.press("Escape")
    await page.wait_for_selector("[role=dialog][aria-label=Leaderboard]", state="detached")
    check(f"{label}: Esc closes leaderboard", True)
    ls = await page.evaluate("Object.keys(localStorage).filter(k=>k.startsWith('svsign:lb:')).length")
    check(f"{label}: score persisted to localStorage", ls == 1, ls)
    # play again flow works (second game, then end early with END x2)
    await page.click("text=PLAY AGAIN HERE")
    await page.wait_for_selector(".game-layout", timeout=15000)
    await wait_sign(page)
    await page.click(".game-hud button"); await page.wait_for_selector("text=SURE?")
    await page.click(".game-hud button")
    await page.wait_for_selector("text=MISSION COMPLETE")
    check(f"{label}: play-again + END early works", True)
    n_scripts = await page.evaluate("document.querySelectorAll('script[src*=maps]').length")
    check(f"{label}: no Maps script injected when google.maps already present", n_scripts == 0)
    await ctx.close()
    return errs

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        all_errs = []
        all_errs += await play(browser, "desktop-1440x900", False, 1440, 900, ["space", "click", "scrim", "miss"])
        all_errs += await play(browser, "mobile-390x844", True, 390, 844, ["touch", "touch-scrim", "enter", "miss"])

        # ── no key: friendly prompt, validation, saved key ──
        errs = []
        ctx, page, errs = await new_page(browser, "nokey", False, 1440, 900, stub=False, errs=errs)
        await page.fill("#pname", "Scotty"); await page.keyboard.press("Enter")
        await page.wait_for_selector("text=GOOGLE MAPS KEY")
        check("nokey: key prompt shown", await page.locator("#gkey").count() == 1)
        check("nokey: LAUNCH disabled & friendly hint", await page.locator("text=LAUNCH").is_disabled() and await page.locator("text=Add your Google Maps key to start.").count() == 1)
        await page.screenshot(path=f"{OUT}/nokey-setup.png", full_page=True)
        await page.fill("#gkey", "not-a-key"); await page.click("text=SAVE KEY")
        check("nokey: malformed key rejected with message", await page.locator("text=doesn't look like a Google API key").count() == 1)
        # invalid key → Google calls gm_authFailure
        await ctx.route("https://maps.googleapis.com/**", lambda r: r.fulfill(status=200, content_type="text/javascript", body="setTimeout(function(){window.gm_authFailure&&window.gm_authFailure()},50)"))
        await page.fill("#gkey", "AIza" + "x" * 35); await page.click("text=SAVE KEY")
        await page.wait_for_selector("text=Google rejected this API key")
        check("badkey: friendly auth-failure message", True)
        await page.screenshot(path=f"{OUT}/badkey-setup.png", full_page=True)
        check("badkey: key persisted in localStorage", await page.evaluate("localStorage.getItem('svsign:gmaps_key')") == "AIza" + "x" * 35)
        check("badkey: script injected exactly once", await page.evaluate("document.querySelectorAll('#svsign-gmaps').length") == 1)
        await ctx.close()
        # key saved + page reloaded + script blocked → connectivity message
        ctx, page, errs2 = await new_page(browser, "offline", False, 1440, 900, stub=False, errs=[])
        await ctx.route("https://maps.googleapis.com/**", lambda r: r.abort())
        await page.evaluate("localStorage.setItem('svsign:gmaps_key','AIza'+'y'.repeat(35))"); await page.reload()
        await page.fill("#pname", "Scotty"); await page.keyboard.press("Enter")
        await page.wait_for_selector("text=Couldn't reach Google Maps")
        check("offline: friendly network message", True)
        await ctx.close()

        # ── error paths with stub: no results, API disabled, no Street View, huge radius ──
        ctx, page, errs3 = await new_page(browser, "paths", False, 1440, 900, errs=[])
        await page.fill("#pname", "Scotty"); await page.keyboard.press("Enter")
        await page.click("button.pill:has-text('Rome')")
        await page.evaluate("window.__stubEmpty=true"); await page.click("text=LAUNCH")
        await page.wait_for_selector("text=Not enough places found")
        check("paths: no results → friendly message, UI recovers", await page.locator("text=LAUNCH").is_enabled())
        await page.evaluate("window.__stubEmpty=false; window.__stubDenied=true"); await page.click("text=LAUNCH")
        await page.wait_for_selector("text=enable “Places API (New)”")
        check("paths: API-not-enabled → friendly message", True)
        await page.evaluate("window.__stubDenied=false; window.__nearbyReqs=[]")
        await page.click("button.scale-btn:has-text('Region')"); await page.click("text=LAUNCH")
        await page.wait_for_selector(".game-layout", timeout=15000)
        radii = await page.evaluate("window.__nearbyReqs.map(r=>r.r)")
        check("paths: Region search radius clamped to 50 km (5 circles per category)", max(radii) == 50000 and len(radii) == 15, f"{len(radii)} calls, max {max(radii)}")
        await page.click(".game-hud button"); await page.click(".game-hud button")
        await page.wait_for_selector("text=MISSION COMPLETE")
        await page.click("text=NEW SETUP")
        # search box + keyboard-in-input
        await page.fill("#locq", "Eiffel Tower"); await page.press("#locq", "Enter")
        await page.wait_for_selector("text=Eiffel Tower (stub)")
        check("paths: text search sets location", True)
        await page.fill("#locq", "nowhere"); await page.press("#locq", "Enter")
        await page.wait_for_selector("text=Couldn't find")
        check("paths: unknown place → friendly message", True)
        # no Street View: only 'library' category, all flagged
        await page.click("button.pill:has-text('Rome')")
        await page.click("button.scale-btn:has-text('Block')")
        for c in ["Restaurant", "Post Office"]: await page.click(f"button.chip:has-text('{c}')")
        await page.evaluate("window.__noSVLats = Array.from({length:60},(_,i)=>0); window.__flagAll = true")
        # flag every library place: coordinates derive from Rome centre
        lats = [round(41.9028 + 0.001 * (i + 1) * (1 if i % 2 else -1), 6) for i in range(6)]
        await page.evaluate(f"window.__noSVLats = {json.dumps(lats)}")
        await page.click("text=LAUNCH")
        await page.wait_for_selector(".game-layout", timeout=15000)
        await page.wait_for_selector("text=MISSION COMPLETE", timeout=30000)
        check("paths: all stops without Street View are skipped (no hang, no sign)", await page.locator("text=no Street View").count() >= 2)
        await page.screenshot(path=f"{OUT}/paths-noSV-results.png", full_page=True)
        await ctx.close()
        all_errs += errs3

        await browser.close()
        print("\n=== CONSOLE / PAGE ERRORS in main flows (stub, desktop+mobile+paths) ===")
        real = [e for e in all_errs]
        print("\n".join(real) if real else "none")
        fails = [r for r in results if not r[1]]
        print(f"\n{len(results)-len(fails)}/{len(results)} checks passed; {len(real)} console errors/warnings")
        sys.exit(1 if fails or real else 0)
asyncio.run(main())
