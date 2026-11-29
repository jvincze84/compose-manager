// Browser test for the terminal emulator (app/static/term.js) in headless Chromium.
// Loads term.js + style.css into a bare page (no backend needed) and feeds output in bursts.
// Run via tests/browser/run.sh. TERM_JS overrides the term.js under test (to compare versions).
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const STATIC = process.env.STATIC_DIR || "/work/app/static";
const TERM_JS = process.env.TERM_JS || path.join(STATIC, "term.js");

const PAGE = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/style.css">
<style>html,body{margin:0;height:100%}#wrap{height:100%;display:flex;flex-direction:column}</style>
<div id="wrap" class="termview" style="position:static"><div id="term"></div></div>
<script src="/term.js"></script>
<script>window.t = new Term(document.getElementById("term"));
window.sent = []; t.onData = (d) => sent.push(d); t.fit();
// distance of the view from the bottom, in px
window.gap = () => { const r = document.getElementById("term"); return r.scrollHeight - r.scrollTop - r.clientHeight; };
window.lines = (a, b) => { let s = ""; for (let i = a; i < b; i++) s += "line " + i + " -rw-r--r-- 1 root root 1234 Nov 29 file" + i + "\\r\\n"; t.write(s); };
</script>`;

const server = http.createServer((req, res) => {
  const url = req.url.split("?")[0];
  if (url === "/") { res.setHeader("content-type", "text/html"); return res.end(PAGE); }
  const f = url === "/term.js" ? TERM_JS : path.join(STATIC, url);
  if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
  res.setHeader("content-type", f.endsWith(".css") ? "text/css" : "text/javascript");
  res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/`;

let failed = 0;
const check = (name, ok, info = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? "  (" + info + ")" : ""}`); if (!ok) failed++; };
const frames = (page, n = 3) => page.evaluate((n) => new Promise((res) => { const f = (i) => (i ? requestAnimationFrame(() => f(i - 1)) : res()); f(n); }), n);

const browser = await chromium.launch();
// desktop + phone-sized viewport (with touch)
for (const [label, opts] of [
  ["desktop 1000x700", { viewport: { width: 1000, height: 700 } }],
  ["phone 390x500", { viewport: { width: 390, height: 500 }, hasTouch: true, isMobile: true }],
]) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check(`${label}: no page error`, false, e.message));
  await page.goto(base);
  await page.waitForFunction(() => window.t && t.rows > 4);
  const near = (g) => g < 40;

  // 1. one big burst (the `ls -la` case): output taller than the screen
  await page.evaluate(() => lines(0, 120));
  await frames(page);
  check(`${label}: single burst follows`, near(await page.evaluate(() => gap())), `gap=${await page.evaluate(() => gap())}`);

  // 2. many small chunks arriving between frames (SSE-like), plus a scrollback overflow
  for (let i = 0; i < 40; i++) {
    await page.evaluate((i) => lines(200 + i * 3, 203 + i * 3), i);
    if (i % 5 === 0) await frames(page, 1); else await page.waitForTimeout(3);
  }
  await frames(page);
  check(`${label}: streamed chunks follow`, near(await page.evaluate(() => gap())), `gap=${await page.evaluate(() => gap())}`);

  // 3. burst right after a key press (Enter) like a real command
  await page.evaluate(() => { t.send("\r"); lines(400, 500); });
  await frames(page);
  check(`${label}: output after Enter follows`, near(await page.evaluate(() => gap())));

  // 4. user scrolls up -> new output must NOT drag the view down
  await page.mouse.move(200, 200);
  if (opts.hasTouch) await page.evaluate(() => { document.getElementById("term").scrollTop -= 600; document.getElementById("term").dispatchEvent(new Event("touchmove")); document.getElementById("term").scrollTop -= 1; });
  else await page.mouse.wheel(0, -600);
  await frames(page); await page.waitForTimeout(100);
  const g0 = await page.evaluate(() => gap());
  await page.evaluate(() => lines(500, 560));
  await frames(page);
  const g1 = await page.evaluate(() => gap());
  check(`${label}: scrolled-up view is left alone`, g0 > 300 && g1 >= g0, `gap ${g0} -> ${g1}`);

  // 5. user scrolls back to the bottom -> following resumes
  if (opts.hasTouch) await page.evaluate(() => { const r = document.getElementById("term"); r.dispatchEvent(new Event("touchmove")); r.scrollTop = r.scrollHeight; });
  else await page.mouse.wheel(0, 100000);
  await frames(page); await page.waitForTimeout(100);
  await page.evaluate(() => lines(600, 700));
  await frames(page);
  check(`${label}: follows again after scrolling to the bottom`, near(await page.evaluate(() => gap())), `gap=${await page.evaluate(() => gap())}`);

  await ctx.close();
}
await browser.close();
server.close();
console.log(failed ? `\n${failed} check(s) FAILED` : "\nall checks passed");
process.exit(failed ? 1 : 0);
