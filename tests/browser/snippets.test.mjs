// End-to-end test of the snippets (⚡) against a running Compose Manager instance (BASE_URL, default
// http://127.0.0.1:18099). Needs the project `cmtest` with the services web (busybox) and zdeb (bash)
// and COMPOSE_DIR/snippets.yaml from tests/browser/snippets.example.yaml, see CLAUDE.md.
import { chromium } from "playwright";

const BASE = process.env.BASE_URL || "http://127.0.0.1:18099";
let failed = 0;
const check = (name, ok, info = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info !== "" ? "  (" + JSON.stringify(info) + ")" : ""}`); if (!ok) failed++; };

const browser = await chromium.launch();
for (const [label, opts] of [["desktop", { viewport: { width: 1000, height: 800 } }],
  ["phone", { viewport: { width: 360, height: 700 }, hasTouch: true, isMobile: true }]]) {
  const ctx = await browser.newContext({ ...opts, serviceWorkers: "block" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check(`${label}: no page error`, false, e.message));
  let accept = true; const dialogs = [];
  page.on("dialog", (d) => { dialogs.push(d.message()); accept ? d.accept() : d.dismiss(); });
  await page.goto(BASE);
  await page.click('[data-act="toggle"][data-name="cmtest"]');
  const open = async (ctr) => { await page.click(`[data-act="snippets"][data-ctr="cmtest-${ctr}-1"]:not(:disabled)`); await page.waitForSelector("#snippets[open]"); };
  const names = () => page.$$eval("#snip-list .snip strong", (els) => els.map((e) => e.textContent.trim()));
  const press = (name, what) => page.locator(".snip", { hasText: name }).locator(`[data-snip="${what}"]`).click();
  const result = async () => { await page.waitForSelector(".outbox.ok, .outbox.err"); return page.evaluate(() => ({
    title: document.querySelector(".outbox-title").textContent, text: document.querySelector(".outbox-body").textContent })); };
  const isOpen = () => page.evaluate(() => document.querySelector("#snippets").open);

  await open("web");
  const web = await names();
  check(`${label}: snippets are matched by service and image`, web.includes("multi") && web.includes("only web") && !web.includes("only deb"), web);
  check(`${label}: an invalid entry is reported`, (await page.textContent("#snip-error")).includes("unknown key in match: projekt"));
  check(`${label}: the dialog fits`, await page.evaluate(() => { const d = document.querySelector("#snippets"), r = d.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && d.scrollWidth <= d.clientWidth; }));
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/snippets-${label}.png` });
  await page.goBack(); await page.waitForTimeout(200);
  check(`${label}: the back button closes the dialog only`, !(await isOpen()) && await page.isVisible(".card"));
  await open("web"); await page.keyboard.press("Escape"); await page.waitForTimeout(200);
  check(`${label}: Esc closes it`, !(await isOpen()) && await page.evaluate(() => !history.state?.snippets));

  await open("web"); await press("multi", "run");
  const ok = await result();
  check(`${label}: run shows the output`, ok.title.includes("multi: done") && ok.text === "it's one\n<b>two</b>", ok);
  await open("web"); await press("fails", "run");
  await page.waitForSelector(".outbox.err");
  const bad = await result();
  check(`${label}: a failure shows the exit code and stderr`, bad.title.includes("exit code 3") && bad.text.includes("oops"), bad);
  accept = false;
  await open("web"); await press("asks", "run"); await page.waitForTimeout(300);
  check(`${label}: confirm: true asks, Cancel does not run it`, dialogs.at(-1)?.includes("asks") && (await result()).title.includes("fails"));
  accept = true;

  // insert: the text is at the prompt, nothing has run
  for (const [ctr, marker] of [["web", "eval '"], ["zdeb", "echo \"it's one\""]]) {
    await open(ctr); await press("multi", "insert");
    await page.waitForFunction((m) => document.querySelector("#term").textContent.includes(m), marker, { timeout: 15000 });
    await page.waitForTimeout(500);
    const lines = () => page.$$eval("#term .term-sb > div, #term .term-screen > div", (els) => els.map((e) => e.textContent.trim()));
    const before = await lines();
    check(`${label}/${ctr}: inserted, not started`, !before.includes("<b>two</b>"), before.filter(Boolean));
    await page.click("#term"); await page.keyboard.press("Enter"); await page.waitForTimeout(700);
    const after = await lines();
    check(`${label}/${ctr}: Enter runs it`, after.includes("it's one") && after.includes("<b>two</b>"), after.filter(Boolean));
    await page.click("#term-close"); await page.waitForTimeout(300);
    check(`${label}/${ctr}: back on the list`, await page.evaluate(() => !history.state?.exec && document.querySelector("#termview").classList.contains("hidden")));
  }
  await open("web"); await press("as nobody", "insert");
  await page.waitForFunction(() => document.querySelector("#term-title").textContent.includes("(nobody)"));
  await page.waitForFunction(() => document.querySelector("#term").textContent.includes("id -un"));
  await page.click("#term"); await page.keyboard.press("Enter");
  await page.waitForFunction(() => [...document.querySelectorAll("#term .term-screen > div")].some((e) => e.textContent.trim() === "nobody"));
  check(`${label}: the shell runs as the snippet's user`, true);
  await page.click("#term-close"); await page.waitForTimeout(300);

  await open("web"); await page.click("#snip-edit");
  await page.waitForFunction(() => document.querySelector("#ed-text").value.includes("only web"));
  check(`${label}: Edit opens snippets.yaml`, true);
  await page.click("#ed-check");
  await page.waitForFunction(() => document.querySelector("#ed-output .outbox-body").textContent.includes("projekt"));
  check(`${label}: Check in the editor reports the invalid entry`, true);
  await page.goBack(); await page.waitForTimeout(300);
  if (label === "phone" && await page.isVisible("#editor")) { await page.goBack(); await page.waitForTimeout(300); }
  check(`${label}: back leaves the editor`, !(await page.isVisible("#editor")) && await page.isVisible(".card"));
  await ctx.close();
}
await browser.close();
console.log(failed ? `\n${failed} check(s) FAILED` : "\nall checks passed");
process.exit(failed ? 1 : 0);
