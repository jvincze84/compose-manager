// End-to-end test of the real shell view against a running Compose Manager instance:
// opens `>_` on a container, runs commands with long output and checks the terminal follows.
// Needs BASE_URL (default http://127.0.0.1:18099), a project CM_PROJECT (default cmtest) with a
// running container, see tests/browser/run.sh and CLAUDE.md ("Browser tests").
import { chromium } from "playwright";

const BASE = process.env.BASE_URL || "http://127.0.0.1:18099";
const PROJECT = process.env.CM_PROJECT || "cmtest";
let failed = 0;
const check = (name, ok, info = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? "  (" + info + ")" : ""}`); if (!ok) failed++; };

const browser = await chromium.launch();
for (const [label, opts] of [
  ["desktop 1000x700", { viewport: { width: 1000, height: 700 } }],
  ["phone 390x640", { viewport: { width: 390, height: 640 }, hasTouch: true, isMobile: true }],
]) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check(`${label}: no page error`, false, e.message));
  await page.goto(BASE);
  await page.click(`.pitem[data-name="${PROJECT}"]`);
  await page.click(`[data-act="exec"][data-name="${PROJECT}"]`);
  await page.waitForFunction(() => /connected|running|open/i.test(document.querySelector("#term-state")?.textContent || "") || document.querySelector("#term .term-screen")?.textContent.trim().length > 0, null, { timeout: 15000 });
  const gap = () => page.evaluate(() => { const r = document.getElementById("term"); return r.scrollHeight - r.scrollTop - r.clientHeight; });
  const type = async (cmd) => { await page.click("#term"); await page.keyboard.type(cmd); await page.keyboard.press("Enter"); };

  for (const cmd of ["ls -la /bin", "seq 1 300", "ls -la /bin /usr/bin /etc"]) {
    await type(cmd);
    await page.waitForTimeout(1500);
    const g = await gap();
    const scrolled = await page.evaluate(() => document.getElementById("term").scrollTop);
    check(`${label}: "${cmd}" follows`, g < 40 && scrolled > 0, `gap=${g}`);
  }
  // output that arrives while no key is pressed (delayed)
  await type("sleep 1; seq 1 200");
  await page.waitForTimeout(2500);
  check(`${label}: delayed output follows`, (await gap()) < 40, `gap=${await gap()}`);
  // the shell stays alive while another view is shown; ">_" goes back to it, another container asks first
  await type("echo keep-$((40+2))");
  await page.waitForTimeout(500);
  const size = () => page.evaluate(() => `${ex.term.cols}x${ex.term.rows}`);
  const before = await size();
  await page.click('#viewbar [data-view=""]');
  await page.waitForTimeout(400);
  check(`${label}: the hidden shell is not resized`, (await size()) === before, `${before} -> ${await size()}`);
  check(`${label}: project page shown next to the open shell`, await page.isVisible(".card") && !(await page.isVisible("#term")));
  await page.click(`[data-act="exec"][data-name="${PROJECT}"] >> nth=0`);
  const text = () => page.textContent("#term");
  await page.waitForTimeout(300);
  check(`${label}: ">_" returns to the same shell`, await page.isVisible("#term") && (await text()).includes("keep-42"));
  await type("echo still-$((1+1))");
  await page.waitForTimeout(800);
  check(`${label}: it still takes input`, (await text()).includes("still-2"));
  await page.click('#viewbar [data-view=""]');
  let asked = "";
  page.once("dialog", (d) => { asked = d.message(); d.dismiss(); });
  await page.click(`[data-act="exec"][data-name="${PROJECT}"] >> nth=1`);
  await page.click('#viewbar [data-view="term"]');
  await page.waitForTimeout(300);
  check(`${label}: a shell in another container asks first, Cancel keeps the old one`, asked.includes("start a new one") && (await text()).includes("still-2"), asked);
  await ctx.close();
}
await browser.close();
console.log(failed ? `\n${failed} check(s) FAILED` : "\nall checks passed");
process.exit(failed ? 1 : 0);
