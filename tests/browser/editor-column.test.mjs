// Browser test for the editor's column (block) selection (app/static/editor.js): Ctrl+Alt+arrows,
// typing / Backspace / Delete on every line, Left / End, paste, copy, undo, Esc / click ends it.
// Self-contained: loads editor.js + style.css into a bare page. Run via tests/browser/run.sh.
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const STATIC = process.env.STATIC_DIR || "/work/app/static";
const PAGE = `<!doctype html><link rel="stylesheet" href="/style.css">
<style>html,body{margin:0;height:100%}#ed-code{height:400px;position:relative}</style>
<div id="ed-code" class="code">
  <div class="code-gutter-wrap"><div class="code-gutter"></div></div>
  <div class="code-body"><pre class="code-marks"></pre><pre class="code-hl"></pre>
  <textarea id="ta" class="code-input" spellcheck="false"></textarea></div>
</div>
<script src="/editor.js"></script>
<script>window.ta = document.getElementById("ta");
window.cm = CodeEditor.create(document.getElementById("ed-code"), ta); cm.setMode("plain");
window.multi = []; cm.onMulti = (on, n, kind) => multi.push([on, n, kind || ""]);
window.load = (t, pos) => { ta.value = t; cm.refresh(); ta.focus(); ta.setSelectionRange(pos, pos); };
window.marks = () => [...document.querySelectorAll(".code-marks mark")].length;
</script>`;

const server = http.createServer((req, res) => {
  const url = req.url.split("?")[0];
  if (url === "/") { res.setHeader("content-type", "text/html"); return res.end(PAGE); }
  const f = path.join(STATIC, url);
  if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
  res.setHeader("content-type", f.endsWith(".css") ? "text/css" : "text/javascript");
  res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/`;

let failed = 0;
const check = (name, ok, info = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? "  (" + JSON.stringify(info) + ")" : ""}`); if (!ok) failed++; };
const frames = (page, n = 3) => page.evaluate((n) => new Promise((res) => { const f = (i) => (i ? requestAnimationFrame(() => f(i - 1)) : res()); f(n); }), n);

const browser = await chromium.launch();
const ctx = await browser.newContext();
await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
const page = await ctx.newPage();
page.on("pageerror", (e) => { console.log("pageerror", e.message); failed++; });
await page.goto(base);
const val = () => page.evaluate(() => ta.value);
const keys = async (...ks) => { for (const k of ks) { await page.keyboard.press(k); await frames(page, 2); } };
const TEXT = "aaa: 1\nbbbb: 2\nc\ndddd: 4\n";

// zero-width column: caret after "aaa" (col 3), extend down 3 lines, type
await page.evaluate((t) => load(t, 3), TEXT);
await keys("Control+Alt+ArrowDown", "Control+Alt+ArrowDown", "Control+Alt+ArrowDown");
check("marks on 4 lines", (await page.evaluate(() => marks())) === 4, await page.evaluate(() => marks()));
await page.keyboard.type("XY");
await frames(page);
check("typing inserts on every line (short line: at its end)", (await val()) === "aaaXY: 1\nbbbXYb: 2\ncXY\ndddXYd: 4\n", await val());
await keys("Backspace");
check("Backspace on every line", (await val()) === "aaaX: 1\nbbbXb: 2\ncX\ndddXd: 4\n", await val());
await keys("Delete");
check("Delete removes the char after each caret (not the line break)", (await val()) === "aaaX 1\nbbbX: 2\ncX\ndddX: 4\n", await val());
check("still in column mode", (await page.evaluate(() => marks())) === 4);
await keys("Control+z");
check("undo ends the mode and undoes one step", (await page.evaluate(() => marks())) === 0 && (await val()) === "aaaX: 1\nbbbXb: 2\ncX\ndddXd: 4\n", await val());

// block: col 0..2 on lines 0..1 (Ctrl+Alt+Right twice), type replaces it; then End + append
await page.evaluate((t) => load(t, 0), TEXT);
await keys("Control+Alt+ArrowDown", "Control+Alt+ArrowRight", "Control+Alt+ArrowRight");
check("block selection", (await page.evaluate(() => [...document.querySelectorAll(".code-marks mark")].map((m) => m.textContent).join("|"))) === "aa|bb");
await page.keyboard.type("Z");
check("typing replaces the block", (await val()) === "Za: 1\nZbb: 2\nc\ndddd: 4\n", await val());
await keys("End");
await page.keyboard.type(";");
check("End + typing appends to every line end", (await val()) === "Za: 1;\nZbb: 2;\nc\ndddd: 4\n", await val());
await keys("Home");
await page.keyboard.type("# ");
check("Home + typing prefixes every line", (await val()) === "# Za: 1;\n# Zbb: 2;\nc\ndddd: 4\n", await val());

// copy a block, paste it as a column elsewhere (2 lines -> 2 rows)
await page.evaluate((t) => load(t, 0), "ab\ncd\nxx\nyy\n");
await keys("Control+Alt+ArrowDown", "Control+Alt+ArrowRight");
await keys("Control+c");
const clip = await page.evaluate(() => navigator.clipboard.readText());
check("copy = block lines", clip === "a\nc", clip);
await keys("Escape");
check("Esc ends the mode", (await page.evaluate(() => marks())) === 0);
await page.evaluate(() => ta.setSelectionRange(8, 8));          // line 2 end ("xx|")
await keys("Control+Alt+ArrowDown");
await keys("Control+v");
check("paste distributes lines to rows", (await val()) === "ab\ncd\nxxa\nyyc\n", await val());

// Alt+Shift alternative, Up direction, click ends the mode
await page.evaluate((t) => load(t, 15), TEXT);                  // line 2 ("c"), col 0
await keys("Alt+Shift+ArrowUp", "Alt+Shift+ArrowUp");
check("Alt+Shift+Up works", (await page.evaluate(() => marks())) === 3);
await page.click("#ta", { position: { x: 200, y: 200 } });
await frames(page, 4);
check("clicking elsewhere ends the mode", (await page.evaluate(() => marks())) === 0);
const m = await page.evaluate(() => multi);
check("onMulti reports column kind", m.some(([on, n, k]) => on && k === "column") && !m[m.length - 1][0], m.slice(-2));

await browser.close();
server.close();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
