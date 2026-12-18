// Browser test for the terminal clipboard (app/static/term.js) in headless Chromium:
// mouse selection is copied automatically (row padding trimmed), right click pastes from the
// clipboard (bracketed paste aware), a touch long press / Shift+right click keeps the native menu.
// Self-contained: loads term.js + style.css into a bare page. Run via tests/browser/run.sh.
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
<script>window.notices = []; window.sent = [];
window.t = new Term(document.getElementById("term"), { onData: (d) => sent.push(d), onNotice: (m, e) => notices.push([m, !!e]) });
t.fit();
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
const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
const page = await ctx.newPage();
page.on("pageerror", (e) => check("no page error", false, e.message));
await page.goto(base);
await page.waitForFunction(() => window.t && t.rows > 4);

// 1. drag-select the first two rows (the second one has a coloured, padded tail)
await page.evaluate(() => t.write("hello world\r\n\x1b[41mred\x1b[0m\x1b[44m   \x1b[0m\r\nthird\r\n$ "));
await frames(page);
const box = await page.evaluate(() => {
  const rows = document.querySelectorAll(".term-screen > div");
  const a = rows[0].getBoundingClientRect(), b = rows[1].getBoundingClientRect();
  return { x0: a.left + 1, y0: a.top + a.height / 2, x1: b.left + t.cw * 40, y1: b.top + b.height / 2 };
});
await page.mouse.move(box.x0, box.y0);
await page.mouse.down();
await page.mouse.move(box.x1, box.y1, { steps: 5 });
await page.mouse.up();
const clip = await page.evaluate(() => navigator.clipboard.readText());
check("selection copied, row padding trimmed", clip === "hello world\nred", JSON.stringify(clip));
check("copy notice", (await page.evaluate(() => notices.at(-1)))?.[0] === "Copied to clipboard");
check("no keystrokes sent by selecting", (await page.evaluate(() => sent.length)) === 0);

const focused = () => page.evaluate(() => document.activeElement === t.input);
const marked = () => page.evaluate(() => CSS.highlights.has("term-sel"));
const drag = async (x1 = box.x1, y1 = box.y1) => {
  await page.mouse.move(box.x0, box.y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 5 });
  await page.mouse.up();
};
check("after selecting the input has the focus", await focused());
check("after selecting the highlight stays", await marked());

// 2. Ctrl+C on a selection copies the trimmed text too (copy listener), nothing is sent
await page.evaluate(() => navigator.clipboard.writeText("x"));
await page.keyboard.press("Control+c");
check("Ctrl+C with a selection copies", (await page.evaluate(() => navigator.clipboard.readText())) === "hello world\nred");
check("Ctrl+C with a selection sends nothing", (await page.evaluate(() => sent.length)) === 0);
check("Ctrl+C removes the highlight", !(await marked()));
await page.keyboard.press("Control+c");
check("second Ctrl+C interrupts", (await page.evaluate(() => sent.join(""))) === "\x03");

// typing right after a selection goes to the shell
await drag();
await page.evaluate(() => { sent.length = 0; });
await page.keyboard.type("ls");
await page.keyboard.press("Enter");
check("typing after selecting reaches the shell", (await page.evaluate(() => sent.join(""))) === "ls\r");
check("typing removes the highlight", !(await marked()));

// Ctrl+Insert copies, Shift+Insert pastes
await drag();
await page.evaluate(() => { sent.length = 0; return navigator.clipboard.writeText("x"); });
await page.keyboard.press("Control+Insert");
check("Ctrl+Insert copies", (await page.evaluate(() => navigator.clipboard.readText())) === "hello world\nred");
await page.evaluate(() => navigator.clipboard.writeText("pasted"));
await page.keyboard.press("Shift+Insert");
await page.waitForTimeout(200);
check("Shift+Insert pastes", (await page.evaluate(() => sent.join(""))) === "pasted", JSON.stringify(await page.evaluate(() => sent)));

// a drag released below the terminal keeps the focus too
await page.evaluate(() => { document.querySelector("#wrap").style.height = "60%"; });
await drag(box.x1, 650);
check("released outside: input focused", await focused());
await page.evaluate(() => { document.querySelector("#wrap").style.height = "100%"; sent.length = 0; });

// 3. a plain click: no copy, input focused
const n0 = await page.evaluate(() => notices.length);
await page.mouse.click(box.x0 + 50, box.y0 + 60);
check("plain click does not copy", (await page.evaluate(() => notices.length)) === n0);
check("plain click focuses the input", await page.evaluate(() => document.activeElement === t.input));

// 4. right click pastes (CRLF -> CR), the native menu is suppressed
await page.evaluate(() => navigator.clipboard.writeText("echo a\r\necho b"));
const prevented = page.evaluate(() => new Promise((r) => addEventListener("contextmenu", (e) => r(e.defaultPrevented), { once: true })));
await page.mouse.click(box.x0 + 30, box.y0, { button: "right" });
await page.waitForFunction(() => sent.length > 0, null, { timeout: 2000 }).catch(() => {});
check("right click pastes", (await page.evaluate(() => sent.join(""))) === "echo a\recho b", JSON.stringify(await page.evaluate(() => sent)));
check("right click: native menu suppressed", await prevented);

// 5. bracketed paste mode
await page.evaluate(() => { sent.length = 0; t.write("\x1b[?2004h"); });
await page.mouse.click(box.x0 + 30, box.y0, { button: "right" });
await page.waitForFunction(() => sent.length > 0, null, { timeout: 2000 }).catch(() => {});
check("right click: bracketed paste", (await page.evaluate(() => sent.join(""))) === "\x1b[200~echo a\recho b\x1b[201~");

// 6. Shift+right click and a touch long press keep the native menu, nothing pasted
await page.evaluate(() => { sent.length = 0; });
await page.keyboard.down("Shift");
await page.mouse.click(box.x0 + 30, box.y0, { button: "right" });
await page.keyboard.up("Shift");
const touch = await page.evaluate(() => {
  const el = document.querySelector(".term-screen > div");
  el.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true }));
  const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  el.dispatchEvent(ev);
  return ev.defaultPrevented;
});
await page.waitForTimeout(300);
check("Shift+right click / long press: nothing pasted", (await page.evaluate(() => sent.length)) === 0);
check("touch long press: native menu kept", touch === false);

await browser.close();
server.close();
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
