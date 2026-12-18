// Browser test for the dashboard (app/static/dash.js) and the limit / reservation figures on the
// project page. Self-contained: the real page with a fake API. SHOTS=<dir> = screenshots.
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const STATIC = process.env.STATIC_DIR || "/work/app/static";
const TYPES = { ".css": "text/css", ".js": "text/javascript", ".html": "text/html", ".svg": "image/svg+xml" };
const MiB = 1024 * 1024;
const ctr = (service, cpu, mem, cpuLimit = 0, memLimit = 0, memReserve = 0) =>
  ({ service, cpu, mem: mem * MiB, cpuLimit, memLimit: memLimit * MiB, memReserve: memReserve * MiB });
const proj = (containers) => {
  const l = Object.values(containers);
  return { running: l.length, total: l.length, cpu: l.reduce((t, c) => t + c.cpu, 0), mem: l.reduce((t, c) => t + c.mem, 0),
    netRx: 0, netTx: 0, blkRead: 0, blkWrite: 0, pids: 1, containers };
};
const STATS = { ncpu: 4, memTotal: 8192 * MiB, projects: {
  big: proj({ "big-db-1": ctr("db", 20, 1024, 0.5, 2048, 512), "big-web-1": ctr("web", 10, 256) }),
  small: proj({ "small-app-1": ctr("app", 50, 120, 0, 128) }),
  off: { ...proj({}), total: 1 },
} };

const server = http.createServer((req, res) => {
  const url = req.url.split("?")[0];
  const json = (o) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (url === "/api/projects") return json(["big", "off", "small"].map((name) => ({ name, state: name === "off" ? "stopped" : "running",
    status: "", configFiles: ["/x/c.yaml"], filesAvailable: true, stack: null })));
  if (url === "/api/stats") return json(STATS);
  if (url === "/api/node") return json({ cpu: 1, ncpu: 4 });
  if (url.endsWith("/services")) return json(Object.entries(STATS.projects[url.split("/")[3]].containers).map(([name, c]) =>
    ({ service: c.service, name, state: "running", status: "Up", health: "", image: "busybox", ports: [] })));
  const f = path.join(STATIC, url === "/" ? "index.html" : url);
  if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
  res.setHeader("content-type", TYPES[path.extname(f)] || "application/octet-stream");
  res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

let failed = 0;
const check = (name, ok, info = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info !== "" ? "  (" + JSON.stringify(info) + ")" : ""}`); if (!ok) failed++; };

const browser = await chromium.launch();
for (const [label, opts] of [["desktop", { viewport: { width: 1600, height: 900 } }],
  ["phone", { viewport: { width: 360, height: 700 }, hasTouch: true, isMobile: true }]]) {
  const ctx = await browser.newContext({ ...opts, serviceWorkers: "block" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => { console.log("pageerror", e.message); failed++; });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForSelector(".pitem");
  const shot = async (n) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${label}-${n}.png` }); };
  const text = async (s) => (await page.textContent(s)).replace(/\s+/g, " ");
  const names = () => page.$$eval("#dash-body .drow .dname", (els) => els.map((e) => (e.querySelector(".dopen") || e).textContent.trim()));
  const fits = () => page.evaluate(() => [...document.querySelectorAll("#dash-body, #projects")].every((e) => e.scrollWidth <= e.clientWidth));

  await page.click("#open-dash");
  await page.waitForSelector(".drow");
  const tiles = await text("#dash-body .tiles");
  check(`${label}: totals of all projects`, tiles.includes("2/3") && tiles.includes("20%") && tiles.includes("of host · 0.80 of 4 cores") && tiles.includes("1.4 GiB"), tiles);
  check(`${label}: total against limits, over the containers that have one`,
    tiles.includes("40% of limit 0.5 CPU · 1 of 3 containers") && tiles.includes("2 of 3 containers") && tiles.includes("of reserved 512 MiB"), tiles);
  check(`${label}: projects and containers, by RAM`, (await names()).join() === "big,db,web,small,app", await names());
  await page.click('[data-sort="cpu"]');
  check(`${label}: sorted by CPU`, (await names()).join() === "small,app,big,db,web", await names());
  await page.click('[data-sort="mem"]');
  const db = await text('[data-key="c:big/big-db-1"]');
  check(`${label}: a container against host, limit and reservation`,
    db.includes("5.0%") && db.includes("0.20 of 4 cores") && db.includes("40% of limit 0.5 CPU") && db.includes("50% of limit 2.0 GiB") && db.includes("200% of reserved 512 MiB"), db);
  // the bars show the share of the host, matching the "of host" figure under them
  const widths = await page.$$eval("#dash-body .drow", (els) => els.map((r) => [...r.querySelectorAll(".dcell")].map((c) => {
    const b = c.querySelector(".bar"), drawn = (b.firstElementChild.getBoundingClientRect().width / b.getBoundingClientRect().width) * 100;
    // CPU: the big number is the share of the host; RAM: the "of host" note under the bytes
    const big = c.querySelector("strong").textContent.replace(/^\s*CPU/, "");
    return [drawn, parseFloat(big.includes("%") ? big : c.querySelector(".muted").textContent)];
  })).flat());
  check(`${label}: bar length = share of the host`, widths.length === 10 && widths.every(([drawn, said]) => Math.abs(drawn - said) < 1.5),
    widths.map(([d, s]) => [Math.round(d), s]));
  check(`${label}: near the limit is flagged`, (await text('[data-key="c:small/small-app-1"]')).includes("⚠ 94% of limit 128 MiB"));
  check(`${label}: fits`, await fits());
  await shot("dashboard");
  await page.click('[data-toggle="big"]');
  check(`${label}: a project collapses`, (await names()).join() === "big,small,app", await names());
  await page.click("#dash-all");
  check(`${label}: collapse all`, (await names()).join() === "big,small", await names());
  await page.click("#dash-all");
  check(`${label}: expand all`, (await names()).length === 5);

  await page.click('.dopen[data-project="big"]');
  await page.waitForSelector(".svc");
  check(`${label}: a project opens from the dashboard, which stays as a tab`,
    (await page.isVisible(".card")) && !(await page.isVisible("#dash-body")) && !!(await page.$('#viewbar [data-view="dash"]')));
  const rows = await text(".svc .cstats >> nth=0") + await text("#projects .tiles");
  check(`${label}: the container row and the tiles show limit and reservation`,
    rows.includes("40% of 0.5 CPU") && rows.includes("5.0%") && rows.includes("50% of 2.0 GiB") && rows.includes("200% of 512 MiB") && rows.includes("of host") && rows.includes("of limit"), rows);
  check(`${label}: project page fits`, await fits());
  await shot("limits");
  await page.click('#viewbar [data-view="dash"]');
  await page.click("#dash-close");
  check(`${label}: closing it returns to the project`, (await page.isVisible(".card")) && !(await page.isVisible("#viewbar")));
  await ctx.close();
}
await browser.close();
server.close();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
