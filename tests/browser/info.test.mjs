// Browser test for the URL label links and the container info card (app/static/info.js).
// Self-contained: the real page with a fake API. SHOTS=<dir> = screenshots.
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const STATIC = process.env.STATIC_DIR || "/work/app/static";
const TYPES = { ".css": "text/css", ".js": "text/javascript", ".html": "text/html", ".svg": "image/svg+xml" };
const URLS = [{ name: "public", url: "https://one.example.com/" }, { name: "<b>lan</b>", url: "http://two.example.com:8080/a?b=1&c=2" }];
const svc = (service, urls) => ({ service, name: `demo-${service}-1`, state: "running", status: "Up", health: "", image: "busybox", ports: [], urls });
const INSPECT = { Id: "a".repeat(64), Name: "/demo-web-1", Created: "2026-01-01T10:00:00Z", Image: "sha256:" + "b".repeat(64), RestartCount: 0,
  State: { Status: "running", Running: true, StartedAt: "2026-01-02T10:00:00Z" },
  Config: { Image: "busybox:latest", Cmd: ["sleep", "3600"], Env: ["DB_PASSWORD=s3cret-value", "EMPTY="], Labels: { "compose.manager.url.public": URLS[0].url } },
  HostConfig: { Memory: 134217728, NanoCpus: 500000000, RestartPolicy: { Name: "unless-stopped" } },
  Mounts: [{ Type: "bind", Source: "/srv/data", Destination: "/data", RW: false }],
  NetworkSettings: { Networks: { demo_default: { IPAddress: "172.20.0.2", Gateway: "172.20.0.1" } }, Ports: { "80/tcp": [{ HostIp: "0.0.0.0", HostPort: "8080" }] } } };

const server = http.createServer((req, res) => {
  const url = req.url.split("?")[0];
  const json = (o, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (url === "/api/projects") return json([{ name: "demo", state: "running", status: "running(2)", configFiles: ["/x/c.yaml"], filesAvailable: true, stack: null }]);
  if (url === "/api/stats") return json({ ncpu: 4, memTotal: 1e9, projects: { demo: { running: 2, total: 2, cpu: 0, mem: 0, netRx: 0, netTx: 0, blkRead: 0, blkWrite: 0, pids: 1, containers: {} } } });
  if (url === "/api/node") return json({ cpu: 1, ncpu: 4 });
  if (url.endsWith("/services")) return json([svc("web", URLS), svc("worker", [URLS[0]])]);
  if (url.endsWith("/demo-web-1/inspect")) return json(INSPECT);
  if (url.endsWith("/inspect")) return json({ detail: "No such container in this project" }, 404);
  const f = path.join(STATIC, url === "/" ? "index.html" : url);
  if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
  res.setHeader("content-type", TYPES[path.extname(f)] || "application/octet-stream");
  res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

let failed = 0;
const check = (name, ok, info = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info !== "" ? "  (" + JSON.stringify(info) + ")" : ""}`); if (!ok) failed++; };

const browser = await chromium.launch();
for (const [label, opts] of [["desktop", { viewport: { width: 1400, height: 900 } }],
  ["phone", { viewport: { width: 360, height: 700 }, hasTouch: true, isMobile: true }]]) {
  const ctx = await browser.newContext({ ...opts, serviceWorkers: "block" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => { console.log("pageerror", e.message); failed++; });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.click('.pitem[data-name="demo"]');
  await page.waitForSelector(".url");
  const shot = async (n) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${label}-${n}.png` }); };
  const links = await page.$$eval("a.url", (els) => els.map((e) => [e.querySelector("strong").textContent, e.href, e.target, e.rel]));
  check(`${label}: each URL once, opening in a new tab`, links.length === 2 && links.every((l) => l[2] === "_blank" && l[3].includes("noopener"))
    && links.some((l) => l[0] === "<b>lan</b>" && l[1] === URLS[1].url), links);
  check(`${label}: a 🔗 on the containers`, (await page.$$(".svc-link")).length === 3);
  check(`${label}: fits`, await page.evaluate(() => { const e = document.querySelector("#projects"); return e.scrollWidth <= e.clientWidth; }));
  await shot("urls");

  const isOpen = () => page.evaluate(() => document.querySelector("#info").open);
  const body = () => page.textContent("#info-body");
  await page.click('.svc-name[data-ctr="demo-web-1"]');
  await page.waitForSelector(".info-raw");
  let t = await body();
  check(`${label}: the card shows inspect data`, ["busybox:latest", "sleep 3600", "172.20.0.2", "/srv/data (read-only)", "128 MiB", "0.5 CPU", "0.0.0.0:8080", "unless-stopped"].every((x) => t.includes(x)), t.slice(0, 200));
  check(`${label}: environment values are hidden, also in the raw JSON`, t.includes("DB_PASSWORD") && !t.includes("s3cret-value"));
  check(`${label}: the card fits`, await page.evaluate(() => { const d = document.querySelector("#info"), r = d.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && d.scrollWidth <= d.clientWidth; }));
  await shot("info");
  const titles = await page.$$eval("#info-body h3", (els) => els.map((e) => e.childNodes[0].textContent.trim()));
  check(`${label}: section icons`, ["🐋 Container", "ℹ️ State", "🌐 Networks", "🔗 Ports", "💾 Mounts", "🛠️ Resources", "⚙️ Environment", "🏷️ Labels"].every((x) => titles.includes(x)), titles);
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.click("[data-info=copy]");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  check(`${label}: copy puts the raw JSON on the clipboard, values masked`, JSON.parse(copied).Name === "/demo-web-1" && !copied.includes("s3cret-value"), copied.slice(0, 80));
  check(`${label}: copy does not open the block`, await page.evaluate(() => !document.querySelector(".info-raw").open) && (await body()).includes("✓ Copied"));
  await page.click("[data-info=reveal]");
  check(`${label}: Show values`, (await body()).includes("s3cret-value"));
  await page.goBack(); await page.waitForTimeout(200);
  check(`${label}: back closes the card only, nothing secret stays`, !(await isOpen()) && await page.isVisible(".card") && !(await page.content()).includes("s3cret-value"));
  await page.click('.svc-name[data-ctr="demo-worker-1"]');
  await page.waitForFunction(() => document.querySelector("#info-body").textContent.includes("Error:"));
  check(`${label}: an error is shown`, (await body()).includes("No such container"));
  await page.keyboard.press("Escape"); await page.waitForTimeout(200);
  check(`${label}: Esc closes it, the page stays`, !(await isOpen()) && await page.isVisible(".card"));
  if (label === "phone") {
    await page.goBack(); await page.waitForTimeout(200);
    check(`${label}: back then returns to the list`, await page.isVisible("#plist"));
  }
  await ctx.close();
}
await browser.close();
server.close();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
