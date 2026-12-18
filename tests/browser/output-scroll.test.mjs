// Browser test for the action output box on the project cards (app/static/app.js, `.outbox`):
// list refreshes must not move it, a running Pull follows its output, a user scroll-up wins.
// Self-contained: the real index.html / app.js with a fake API. Run via tests/browser/run.sh.
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const STATIC = process.env.STATIC_DIR || "/work/app/static";
const TYPES = { ".css": "text/css", ".js": "text/javascript", ".html": "text/html", ".svg": "image/svg+xml" };
const project = (name) => ({
  name, status: "running(1)", state: "running", configFiles: [`/x/docker-compose-${name}.yaml`], filesAvailable: true,
  stack: { command: `compose -p ${name}`, editable: [], runFile: null },
});
let names = ["aaa", "demo", "zzz"], pull = null, cpu = 1;
const ERR = Array.from({ length: 80 }, (_, i) => `line ${i}`).join("\n") + "\nAddress already in use";

const server = http.createServer((req, res) => {
  const url = req.url.split("?")[0];
  const json = (o, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (url === "/api/projects") return json(names.map(project));
  if (url === "/api/stats") {
    cpu++;   // every refresh changes something on the card
    return json({ ncpu: 4, memTotal: 1e9, projects: Object.fromEntries(names.map((n) => [n,
      { running: 1, total: 1, cpu, mem: 1e6, netRx: 0, netTx: 0, blkRead: 0, blkWrite: 0, pids: 1, containers: {} }])) });
  }
  if (url === "/api/node") return json({ cpu: 1, ncpu: 4 });
  if (url.endsWith("/services")) return json([]);
  if (url.endsWith("/up")) return json({ output: ERR }, 500);
  if (url.endsWith("/pull")) { res.writeHead(200, { "content-type": "application/x-ndjson" }); pull = res; res.flushHeaders(); return; }
  const f = path.join(STATIC, url === "/" ? "index.html" : url);
  if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
  res.setHeader("content-type", TYPES[path.extname(f)] || "application/octet-stream");
  res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/`;

let failed = 0;
const check = (name, ok, info = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info !== "" ? "  (" + JSON.stringify(info) + ")" : ""}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BODY = '.outbox-body[data-name="demo"]';
let lineNo = 0;
const feed = async (n, gap = 4) => { for (let i = 0; i < n; i++) { pull.write(JSON.stringify({ line: `layer ${lineNo++} Downloading` }) + "\n"); if (gap) await sleep(gap); } };

const browser = await chromium.launch();
for (const [label, opts] of [["desktop", { viewport: { width: 1200, height: 900 } }],
  ["phone", { viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true }]]) {
  names = ["aaa", "demo", "zzz"]; lineNo = 0;
  const ctx = await browser.newContext({ ...opts, serviceWorkers: "block" });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  page.on("pageerror", (e) => { console.log("pageerror", e.message); failed++; });
  page.on("dialog", (d) => d.accept());
  await page.goto(base);
  await page.click('.pitem[data-name="demo"]');
  await page.waitForSelector('[data-act="up"][data-name="demo"]');
  const pos = () => page.evaluate((s) => { const e = document.querySelector(s); return { top: Math.round(e.scrollTop), gap: Math.round(e.scrollHeight - e.scrollTop - e.clientHeight) }; }, BODY);
  const refresh = () => page.evaluate(async () => { await loadProjects(); await loadStats(); });
  const scrollBy = async (dy, speed = 800) => {   // real gesture: wheel / finger
    // centred: the fixed node bar / sticky header must not cover the touched point
    const b = await page.evaluate((s) => { const e = document.querySelector(s); e.scrollIntoView({ block: "center" });
      const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, hit: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.className }; }, BODY);
    if (b.hit !== "outbox-body") check("gesture hits the output box", false, b);
    const x = b.x + b.width / 2, y0 = b.y + b.height / 2;
    if (!opts.hasTouch) {
      await cdp.send("Input.synthesizeScrollGesture", { x, y: y0, yDistance: -dy, speed, gestureSourceType: "mouse", preventFling: true });
    } else {                                       // synthesizeScrollGesture does nothing with touch here
      const touch = (type, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: y === null ? [] : [{ x, y }] });
      for (let left = Math.abs(dy); left > 0; left -= 200) {       // strokes of max 200 px, in small moves
        const len = Math.min(left, 200), dir = -Math.sign(dy), start = y0 - dir * len / 2, step = speed > 1000 ? 40 : 5;
        await touch("touchStart", start);
        for (let d = step; d <= len; d += step) { await touch("touchMove", start + dir * d); await sleep(8); }
        await sleep(60);                           // no fling
        await touch("touchEnd", null);
      }
    }
    await sleep(100);
  };

  // --- finished output (error)
  await page.click('[data-act="up"][data-name="demo"]');
  await page.waitForSelector(".outbox.err");
  await sleep(300);
  await scrollBy(300);
  const mid = await pos();
  await refresh(); await sleep(100);
  check(`${label}: error output keeps its position on refresh`, mid.top > 0 && (await pos()).top === mid.top, [mid, await pos()]);
  await scrollBy(2000, 4000);
  await refresh(); await sleep(100);
  check(`${label}: error output stays at the bottom on refresh`, (await pos()).gap <= 1, await pos());
  await page.evaluate((s) => { window.el0 = document.querySelector(s); }, BODY);
  names = ["bbb", "demo", "zzz"];
  await refresh(); await sleep(100);
  check(`${label}: the box is not recreated when other projects change`, await page.evaluate((s) => el0 === document.querySelector(s), BODY));
  check(`${label}: the list follows the project list`, (await page.evaluate(() => [...document.querySelectorAll(".pname")].map((e) => e.textContent).join())).startsWith("bbb,demo"));
  await page.click('.outbox-btn[data-act="out-toggle"]'); await refresh();
  await page.click('.outbox-btn[data-act="out-toggle"]'); await sleep(100);
  check(`${label}: position survives collapse / expand`, (await pos()).gap <= 1, await pos());

  // --- running output (Pull), started over the old output
  await scrollBy(-200);
  await page.click('[data-act="pull"][data-name="demo"]');
  while (!pull) await sleep(10);
  await feed(150);
  await sleep(100);
  check(`${label}: pull follows the output`, (await pos()).gap <= 1, await pos());
  const gaps = page.evaluate((s) => new Promise((res) => {   // position at every frame
    let worst = 0, n = 0;
    const f = () => { const e = document.querySelector(s); worst = Math.max(worst, e.scrollHeight - e.scrollTop - e.clientHeight); ++n < 40 ? setTimeout(() => requestAnimationFrame(f)) : res(Math.round(worst)); };
    f();
  }), BODY);
  for (let i = 0; i < 8; i++) { await feed(8); await page.evaluate(() => { render(); render(); }); }
  check(`${label}: pull does not flicker with parallel renders`, (await gaps) <= 40, await gaps);
  // slow scroll up WHILE the output is pouring in
  const pouring = feed(400, 5);
  await scrollBy(-250, 250);
  await sleep(400);              // let the last touch event settle
  const up = await pos();
  await pouring; await feed(300, 0); await sleep(150);
  check(`${label}: user scroll-up during pull is left alone`, up.gap > 100 && (await pos()).top === up.top, [up, await pos()]);
  await scrollBy(opts.hasTouch ? 16000 : 30000, 20000);
  await feed(30); await sleep(100);
  check(`${label}: following resumes at the bottom`, (await pos()).gap <= 1, await pos());
  pull.end(JSON.stringify({ done: true, ok: true }) + "\n"); pull = null;
  await page.waitForSelector(".outbox.ok"); await sleep(200);
  check(`${label}: still at the bottom when the pull is done`, (await pos()).gap <= 1, await pos());
  await ctx.close();
}
await browser.close();
server.close();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
