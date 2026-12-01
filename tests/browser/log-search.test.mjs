// Log view search: highlights, counter, next, invalid regex, close. Needs a RUNNING instance (BASE_URL)
// with at least one compose project that has log output (CM_PROJECT overrides the first one).
import { chromium } from "playwright";
const BASE = process.env.BASE_URL || "http://127.0.0.1:18099";
const b = await chromium.launch();
const p = await b.newPage();
let fail = 0;
const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fail++; };
await p.goto(BASE + "/");
await p.waitForSelector("[data-act=toggle]");
const name = process.env.CM_PROJECT || await p.$eval("[data-act=toggle]", (e) => e.dataset.name);
await p.evaluate((n) => openLogs(n), name);
await p.waitForFunction(() => document.querySelector("#log-output").textContent.length > 20);
await p.click("#log-search-btn");
await p.fill("#log-q", "e");
const n1 = await p.$$eval("#log-output mark.f", (m) => m.length);
ok(n1 > 0, `marks for 'e': ${n1}`);
ok((await p.textContent("#log-count")).includes("/"), "counter " + await p.textContent("#log-count"));
await p.press("#log-q", "Enter");
ok((await p.$$("#log-output mark.f.cur")).length === 1, "exactly one current mark");
await p.fill("#log-q", "(");
await p.click("#log-re");
ok(await p.$eval("#log-q", (e) => e.classList.contains("bad")), "invalid regex flagged");
await p.click("#log-find-close");
ok((await p.$$("#log-output mark")).length === 0, "marks removed on close");
await b.close();
process.exit(fail ? 1 : 0);
