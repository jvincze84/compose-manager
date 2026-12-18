// Browser test for the label-driven container buttons (app/static/app.js): Check (`haproxy -c`)
// and Reload (signal) are shown only for containers with the label, and show their result.
// Self-contained: the real index.html / app.js with a fake API. Run via tests/browser/run.sh.
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const STATIC = process.env.STATIC_DIR || "/work/app/static";
const TYPES = { ".css": "text/css", ".js": "text/javascript", ".html": "text/html", ".svg": "image/svg+xml" };
const svc = (name, extra = {}) => ({ service: name, name: `demo-${name}-1`, state: "running", status: "Up 2 hours",
  health: "", image: `registry.example.com/some/long/path/${name}:latest`, ports: [], haproxyConfig: "", reloadSignal: "", ...extra });
const services = [
  svc("haproxy", { haproxyConfig: "/etc/haproxy/haproxy.cfg", reloadSignal: "SIGUSR2" }),
  svc("plain"),
  svc("sigonly", { reloadSignal: "HUP" }),
  svc("down", { state: "exited", haproxyConfig: "/x.cfg", reloadSignal: "HUP" }),
];
const ALERT = "[ALERT] config : parsing [/etc/haproxy/haproxy.cfg:2] : unknown proxy mode '<b>httpx</b>'.";
let checkResult, reloadFails = false, posts = [];

const server = http.createServer((req, res) => {
  const url = req.url.split("?")[0];
  const json = (o, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (req.method === "POST") posts.push(url);
  if (url === "/api/projects") return json([{ name: "demo", status: "running(3), exited(1)", state: "running", configFiles: ["/x/c.yaml"], filesAvailable: true, stack: null }]);
  if (url === "/api/stats") return json({ ncpu: 4, memTotal: 1e9, projects: {} });
  if (url === "/api/node") return json({ cpu: 1, ncpu: 4 });
  if (url.endsWith("/services")) return json(services);
  if (url.endsWith("/haproxy-check")) return json({ command: "haproxy -c -f /etc/haproxy/haproxy.cfg", ...checkResult });
  if (url.endsWith("/reload")) return reloadFails ? json({ ok: false, output: "Invalid signal: FOO" }, 500) : json({ ok: true, output: "" });
  const f = path.join(STATIC, url === "/" ? "index.html" : url);
  if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
  res.setHeader("content-type", TYPES[path.extname(f)] || "application/octet-stream");
  res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

let failed = 0;
const check = (name, ok, info = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info !== "" ? "  (" + JSON.stringify(info) + ")" : ""}`); if (!ok) failed++; };

const browser = await chromium.launch();
for (const [label, opts] of [["desktop", { viewport: { width: 1200, height: 900 } }],
  ["phone", { viewport: { width: 360, height: 700 }, hasTouch: true, isMobile: true }]]) {
  posts = []; reloadFails = false;
  const ctx = await browser.newContext({ ...opts, serviceWorkers: "block" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => { console.log("pageerror", e.message); failed++; });
  let accept = true; const dialogs = [];
  page.on("dialog", (d) => { dialogs.push(d.message()); accept ? d.accept() : d.dismiss(); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.click('.pitem[data-name="demo"]');
  await page.waitForSelector(".svc");

  const buttons = await page.evaluate(() => [...document.querySelectorAll(".svc")].map((r) =>
    [...r.querySelectorAll(".c-check, .c-reload")].map((b) => b.textContent + (b.disabled ? " off" : "")).join()));
  check(`${label}: buttons only with labels, disabled when not running`,
    JSON.stringify(buttons) === JSON.stringify(["Check,Reload", "", "Reload", "Check off,Reload off"]), buttons);
  const layout = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth,
    name: Math.min(...[...document.querySelectorAll(".svc-main")].map((e) => Math.round(e.getBoundingClientRect().width))) }));
  check(`${label}: rows fit, the name keeps its space`, layout.over <= 0 && layout.name >= 100, layout);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${label}.png`, fullPage: true });

  const runCheck = async (r) => {
    checkResult = r;
    await page.click(".c-check:not(:disabled)");
    await page.waitForSelector(`.outbox.${r.ok ? "ok" : "err"}`);
    return page.evaluate(() => ({ title: document.querySelector(".outbox-title").textContent, text: document.querySelector(".outbox-body").textContent,
      seen: (() => { const b = document.querySelector(".outbox").getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; })() }));
  };
  const bad = await runCheck({ ok: false, output: ALERT });
  check(`${label}: a bad config shows the error`, bad.title.includes("config error") && bad.text.includes(ALERT) && bad.seen, bad);
  const good = await runCheck({ ok: true, output: "" });
  check(`${label}: a good config is confirmed`, good.title.includes("config OK") && good.text.includes("is valid") && good.seen, good);
  await page.click('[data-act="clear-output"]');
  const warn = await runCheck({ ok: true, output: "[WARNING] missing timeouts" });
  check(`${label}: warnings are shown`, warn.title.includes("with warnings") && warn.text.includes("missing timeouts"), warn);

  accept = false;
  await page.click(".c-reload:not(:disabled)");
  check(`${label}: reload asks first, naming the signal`, dialogs.at(-1)?.includes("SIGUSR2") && !posts.some((p) => p.endsWith("/reload")), dialogs);
  accept = true;
  await page.click(".c-reload:not(:disabled)");
  await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("SIGUSR2 sent"));
  check(`${label}: reload posts to the container`, posts.at(-1) === "/api/projects/demo/containers/demo-haproxy-1/reload", posts.at(-1));
  reloadFails = true;
  await page.click(".c-reload:not(:disabled)");
  await page.waitForSelector(".outbox.err");
  check(`${label}: a failed reload shows the error`, (await page.textContent(".outbox-body")).includes("Invalid signal"));
  await ctx.close();
}
await browser.close();
server.close();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
