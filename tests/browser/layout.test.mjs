// Browser test for the two-pane layout (app/static/nav.js): grouped project list, the editor / log
// shown next to it, switching between them without losing state, the back button.
// Self-contained: the real page with a fake API. Run via tests/browser/run.sh; SHOTS=<dir> = screenshots.
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const STATIC = process.env.STATIC_DIR || "/work/app/static";
const TYPES = { ".css": "text/css", ".js": "text/javascript", ".html": "text/html", ".svg": "image/svg+xml" };
const FILE = "docker-compose-demo.yaml";
const CONTENT = "services:\n" + Array.from({ length: 80 }, (_, i) => `  s${i}:\n    image: busybox\n`).join("");
const project = (name, stack, state = "running") => ({
  name, state, status: state === "running" ? "running(5)" : "exited(5)", configFiles: [`/x/${name}.yaml`], filesAvailable: true,
  stack: stack ? { command: `compose -p ${name}`, editable: [FILE], runFile: null } : null,
});
const LONG = "docker-compose-a-very-long-project-name-for-the-tree.override.yaml";
const PROJECTS = [project("alpha", false), project("demo", true), project("stack2", true, "stopped"), project("zeta", false)];
const svc = (n) => ({ service: n, name: `demo-${n}-1`, state: "running", status: "Up 2 hours", health: "",
  image: `registry.example.com/path/${n}:latest`, ports: [], haproxyConfig: "", reloadSignal: "" });

const server = http.createServer((req, res) => {
  const url = req.url.split("?")[0];
  const json = (o) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (url === "/api/projects") return json(PROJECTS);
  if (url === "/api/stats") return json({ ncpu: 4, memTotal: 1e9, projects: Object.fromEntries(PROJECTS.map((p) => [p.name,
    { running: 5, total: 5, cpu: 3, mem: 1e8, netRx: 1, netTx: 1, blkRead: 1, blkWrite: 1, pids: 9, containers: {} }])) });
  if (url === "/api/node") return json({ cpu: 1, ncpu: 4 });
  if (url.endsWith("/services")) return json(["web", "db", "cache", "worker", "proxy"].map(svc));
  if (url.endsWith("/logs")) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (let i = 0; i < 300; i++) res.write(`data: ${JSON.stringify(`web-1  | log line ${i}`)}\n\n`);
    return;
  }
  if (url === "/api/fs/list") return json({ path: "", root: "/docker-compose", truncated: false,
    entries: [{ name: FILE, type: "file", size: CONTENT.length, editable: true },
      { name: LONG, type: "file", size: 10, editable: true }] });
  if (url === "/api/fs/file") return json({ path: FILE, abs: `/docker-compose/${FILE}`, content: CONTENT, hash: "h", eol: "lf", editable: true, stacks: ["demo"] });
  const f = path.join(STATIC, url === "/" ? "index.html" : url);
  if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
  res.setHeader("content-type", TYPES[path.extname(f)] || "application/octet-stream");
  res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

let failed = 0;
const check = (name, ok, info = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info !== "" ? "  (" + JSON.stringify(info) + ")" : ""}`); if (!ok) failed++; };

const browser = await chromium.launch();
for (const [label, opts] of [["ultrawide", { viewport: { width: 2560, height: 1200 } }],
  ["laptop", { viewport: { width: 1000, height: 700 } }],
  ["phone", { viewport: { width: 360, height: 700 }, hasTouch: true, isMobile: true }]]) {
  const phone = label === "phone";
  const ctx = await browser.newContext({ ...opts, serviceWorkers: "block" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => { console.log("pageerror", e.message); failed++; });
  let accept = false; const dialogs = [];
  page.on("dialog", (d) => { dialogs.push(d.message()); accept ? d.accept() : d.dismiss(); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForSelector(".pitem");
  const shot = async (n) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${label}-${n}.png` }); };
  const wait = () => page.waitForTimeout(150);
  const back = async () => { await page.goBack(); await wait(); };
  const list = () => page.$$eval("#plist > *", (els) => els.map((e) => e.querySelector(".pname, span:nth-child(2)").textContent.trim()));
  const fits = () => page.evaluate(() => [document.documentElement.scrollWidth - innerWidth,
    ...[...document.querySelectorAll("#projects, #plist, .stage")].map((e) => e.scrollWidth - e.clientWidth)].every((v) => v <= 0));
  const vis = (s) => page.isVisible(s);
  const tab = (view) => page.click(`#viewbar [data-view="${view}"]`);

  if (!phone) {
    const width = () => page.evaluate(() => document.querySelector(".main").clientWidth);
    const before = await width();
    await page.click("#side-toggle");
    check(`${label}: the project list can be hidden`, !(await vis("#plist")) && (await width()) > before && await fits());
    await page.reload(); await page.waitForSelector(".pitem", { state: "attached" });
    check(`${label}: it stays hidden after a reload`, !(await vis("#plist")));
    await page.click("#side-toggle");
    check(`${label}: and can be shown again`, await vis("#plist") && (await width()) === before);
    await page.click("#open-editor"); await page.waitForSelector("#ed-tree .tr");
    await page.click("#tree-close");
    check(`${label}: the file list can be closed`, !(await vis("#ed-tree")) && !(await vis("#ed-split")) && await vis("#ed-tree-btn"));
    await page.click("#ed-close"); await page.click("#open-editor"); await wait();
    check(`${label}: it stays closed when the editor is reopened`, !(await vis("#ed-tree")));
    await page.click("#ed-tree-btn");
    check(`${label}: 📁 shows it again`, await vis("#ed-tree"));
    await page.click("#ed-close"); await wait();
  } else check(`${label}: no list toggle`, !(await vis("#side-toggle")));
  check(`${label}: compose file projects first, then the others`,
    JSON.stringify(await list()) === JSON.stringify(["Compose file", "demo", "stack2", "No compose file", "alpha", "zeta"]), await list());
  await page.click('[data-group="nostack"]');
  check(`${label}: a group collapses`, (await list()).join() === "Compose file,demo,stack2,No compose file", await list());
  await page.fill("#search", "alph");
  check(`${label}: a search shows hits of a collapsed group`, (await list()).includes("alpha"), await list());
  await page.fill("#search", ""); await page.click('[data-group="nostack"]');
  await page.click('[data-filter="stopped"]');
  check(`${label}: state filter`, (await list()).join() === "Compose file,stack2", await list());
  await page.click('[data-filter="all"]');
  await shot("list");

  await page.click('.pitem[data-name="demo"]');
  await page.waitForSelector(".svc");
  check(`${label}: project page with its containers`, await vis(".card") && (await page.textContent(".card-title strong")) === "demo");
  check(`${label}: list next to the page only on wide screens`, (await vis("#plist")) === !phone);
  check(`${label}: no horizontal overflow`, await fits());
  if (!phone) {
    const w = await page.evaluate(() => ({ right: innerWidth - document.querySelector(".card").getBoundingClientRect().right,
      cols: new Set([...document.querySelectorAll(".svc")].map((e) => Math.round(e.getBoundingClientRect().x))).size }));
    check(`${label}: uses the full width`, w.right < 40 && (label !== "ultrawide" || w.cols >= 4), w);
  }
  await shot("project");

  // edit, then look at a log without losing anything
  await page.click('.btn.edit');
  await page.waitForFunction(() => document.querySelector("#ed-text").value.length > 100);
  await page.click("#ed-text");
  await page.keyboard.press("Control+Home"); await page.keyboard.type("# mine\n");
  await page.evaluate(() => { document.querySelector("#ed-text").scrollTop = 400; });
  check(`${label}: editor next to the list`, (await vis("#plist")) === !phone && await vis("#ed-text"));
  check(`${label}: editor fits`, await fits());
  await shot("editor");

  // the file list: width adjustable on wide screens, long names wrap on phones
  const long = () => page.evaluate(() => { const n = [...document.querySelectorAll("#tree-list .nm")].at(-1); return n.scrollWidth <= n.clientWidth; });
  const treeW = () => page.evaluate(() => document.querySelector("#ed-tree").offsetWidth);
  if (phone) {
    await page.click("#ed-tree-btn");
    check(`${label}: a long file name is readable`, await long());
    await page.click("#ed-tree-btn");
  } else {
    const w0 = await treeW();
    const drag = async (dx) => {
      const b = await page.locator("#ed-split").boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + 100); await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2 + dx, b.y + 100, { steps: 5 }); await page.mouse.up();
    };
    await drag(120);
    check(`${label}: dragging widens the file list`, Math.abs((await treeW()) - w0 - 120) <= 3 && await fits(), [w0, await treeW()]);
    await drag(3000);
    const room = await page.evaluate(() => document.querySelector(".ed-pane").offsetWidth);
    check(`${label}: the editor keeps some room`, room >= 235, room);
    if (label === "ultrawide") {
      await drag(-3000);
      check(`${label}: minimum width`, (await treeW()) === 180, await treeW());
      await drag(360);
      check(`${label}: a long file name fits after widening`, await long(), await treeW());
    }
    const set = await treeW();
    check(`${label}: the width is remembered`, (await page.evaluate(() => +localStorage.getItem("edTreeWidth"))) > 0);
    await page.focus("#ed-split"); await page.keyboard.press("ArrowLeft");
    check(`${label}: arrow keys resize`, (await treeW()) === set - 20, [set, await treeW()]);
    await page.dblclick("#ed-split");
    check(`${label}: double click restores the default`, (await treeW()) === w0, [w0, await treeW()]);
  }

  await tab(""); await wait();
  check(`${label}: project page while the editor stays open`, await vis(".card") && !(await vis("#ed-text")));
  await page.click('.btn.logs');
  await page.waitForFunction(() => document.querySelector("#log-output").textContent.includes("log line 299"));
  check(`${label}: log view is shown`, await vis("#log-output") && !(await vis("#ed-text")));
  await shot("log");
  // hidden views keep their size, so the log goes on following
  const logBox = () => page.evaluate(() => { const e = document.querySelector("#log-output"); return [e.clientHeight, Math.round(e.scrollHeight - e.scrollTop - e.clientHeight)]; });
  const shown = await logBox();
  await tab(""); await wait();
  const behind = await logBox();
  check(`${label}: a hidden log keeps its size and stays at the bottom`, shown.join() === behind.join() && behind[1] < 40, [shown, behind]);
  await tab("log"); await wait();
  const editorState = () => page.evaluate(() => ({ top: document.querySelector("#ed-text").scrollTop, mine: document.querySelector("#ed-text").value.startsWith("# mine\n") }));
  await tab("editor"); await wait();
  const s = await editorState();
  check(`${label}: back in the editor: text and position kept, no question asked`, await vis("#ed-text") && s.mine && s.top === 400 && !dialogs.length, [s, dialogs]);
  await page.evaluate(() => { document.querySelector("#log-output").scrollTop = 0; });
  await tab("log"); await wait();
  check(`${label}: the log stays open too`, await vis("#log-output") && (await page.evaluate(() => document.querySelector("#log-output").scrollTop)) === 0);

  // back button: closes the shown view and returns to the one before
  await back();
  check(`${label}: back closes the log and returns to the editor`, await vis("#ed-text") && !(await page.$('#viewbar [data-view="log"]')));
  await back();
  check(`${label}: back asks before dropping changes; Cancel stays`, await vis("#ed-text") && dialogs.length === 1, dialogs);
  if (!phone) {
    await page.click('.pitem[data-name="alpha"]'); await wait();
    check(`${label}: picking a project keeps the editor open`, await vis(".card") && !!(await page.$('#viewbar [data-view="editor"]')) && dialogs.length === 1);
    await tab("editor");
  }
  accept = true;
  await back(); await wait();
  check(`${label}: back leaves the editor after OK`, !(await vis("#ed-text")) && await vis(".card") && !(await vis("#viewbar")));
  if (phone) {
    await back();
    check(`${label}: back returns to the list`, await vis("#plist") && !(await vis(".card")));
    await page.click('.pitem[data-name="zeta"]'); await wait();
    await page.click(".to-list"); await wait();
    check(`${label}: ← returns to the list`, await vis("#plist") && !(await vis(".card")));
    check(`${label}: no history entry left`, await page.evaluate(() => !history.state));
  }
  await ctx.close();
}
await browser.close();
server.close();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
