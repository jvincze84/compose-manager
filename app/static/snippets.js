"use strict";
// Snippets: commands of COMPOSE_DIR/snippets.yaml offered on the matching containers (⚡).
// Run = `sh -c` in the container, live output in a window (#run); >_ = typed into a shell, not started.
// Uses the globals of app.js, files.js (jsonPost, openFileEditor, edOpen) and exec.js (openExec).

const snip = { project: null, container: null, list: [], runs: [] };  // runs = latest runs, newest first

function openSnippets(project, container) {
  const services = state.services[project];
  const s = Array.isArray(services) && services.find((x) => x.name === container);
  if (!s) return;
  const runs = s.snippetRuns || [];
  const active = runs.find((r) => r.running);
  if (active) return openRun(active.id, active.name, container);
  Object.assign(snip, { project, container, list: s.snippets || [], runs });
  const verdict = (r) => `<span class="${r.ok ? "run-ok" : "run-err"}">${r.ok ? "✓" : "✗"} ${esc(runVerdict(r))}</span>`;
  $("#snip-last").open = false;
  $("#snip-last").classList.toggle("hidden", !runs.length);
  $("#snip-last").innerHTML = runs.length ? `<summary>Last runs (${runs.length}) <span class="muted">· ${esc(runs[0].name)}</span> ${verdict(runs[0])}</summary>
    ${runs.map((r, i) => `<button class="snip-past" data-i="${i}" title="Show the output">
      <strong>${esc(r.name)}</strong>${verdict(r)}
      <span class="muted">${esc(runStarted(r.startedAt))} · ${runTime(r.seconds)}</span></button>`).join("")}` : "";
  $("#snip-ctr").textContent = container;
  $("#snip-error").textContent = s.snippetsError ? `snippets.yaml:\n${s.snippetsError}` : "";
  $("#snip-error").classList.toggle("hidden", !s.snippetsError);
  $("#snip-list").innerHTML = snip.list.map((x, i) => `<div class="snip">
      <div class="snip-row">
        <strong>${esc(x.name)}${x.user ? ` <span class="muted">(${esc(x.user)})</span>` : ""}</strong>
        <button class="small-btn snip-run" data-snip="run" data-i="${i}" title="Run it and show the live output">▶ Run</button>
        <button class="small-btn snip-insert" data-snip="insert" data-i="${i}" title="Open a shell with the command typed in (not started)" aria-label="Insert into a shell">&gt;_</button>
      </div>
      <pre>${esc(x.run)}</pre>
    </div>`).join("") || `<p class="muted center">No usable snippet for this container</p>`;
  $("#snippets").showModal();
  history.pushState({ snippets: true }, "");
}

// keepHistory: the history entry is already gone (back button) or is taken over by the next view
function closeSnippets(keepHistory = false) {
  $("#snippets").close();
  if (!keepHistory && history.state?.snippets) history.back();
}

// ----- live output (#run). The command belongs to the server: closing the window or losing
// the connection does not stop it, ⚡ / ⏳ opens the output again.
const run = {
  id: null, es: null,
  t0: 0, timer: 0,
  carry: "",      // end of the last chunk: \r or a started escape sequence
  line: "",       // last, unfinished line
  size: 0,        // characters in the finished blocks
  queue: "", raf: 0, follow: true, top: 0,
};
const RUN_MAX = 1024 * 1024;  // characters kept on the page

function runState(text, cls) {
  $("#run-state").textContent = text;
  $("#run").classList.remove("running", "ok", "err");
  $("#run").classList.add(cls);
  $("#run-stop").classList.toggle("hidden", cls !== "running");
}

function runTime(sec) {
  const s = Math.floor(sec), p = (n) => String(n).padStart(2, "0");
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)}:${p(s % 60)}` : `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}
const runVerdict = (r) => r.reason === "timeout" ? "timed out" : r.reason || (r.ok ? "done" : `exit code ${r.code}`);
// today: time only
function runStarted(sec) {
  const d = new Date(sec * 1000), time = { hour: "2-digit", minute: "2-digit", second: "2-digit" };
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(undefined, time)
    : d.toLocaleString(undefined, { month: "short", day: "numeric", ...time });
}
const runTick = () => runState(`running… ${runTime((Date.now() - run.t0) / 1000)}`, "running");

// the output is one block per batch of finished lines + one for the unfinished line
function runClear() {
  cancelAnimationFrame(run.raf);
  Object.assign(run, { carry: "", line: "", size: 0, queue: "", raf: 0, follow: true, top: 0 });
  $("#run-out").innerHTML = "<div></div>";
}

function runAppend(text) {
  run.queue += text;
  if (!run.raf) run.raf = requestAnimationFrame(runFlush);
}

function runFlush(final = false) {
  cancelAnimationFrame(run.raf);
  run.raf = 0;
  let t = run.carry + run.queue;
  run.queue = run.carry = "";
  if (final !== true) {
    const m = /(\r|\x1b(\[[\d;?]*)?)$/.exec(t);
    if (m) { run.carry = m[0]; t = t.slice(0, m.index); }
  }
  t = t.replace(/\x1b\[[\d;?]*[@-~]/g, "").replace(/\r+\n/g, "\n");  // no colours
  const lines = (run.line + t).split("\n")
    .map((l) => l.includes("\r") ? l.replace(/\r+$/, "").replace(/^.*\r/s, "") : l);  // \r = progress: the line is rewritten
  run.line = lines.pop();
  const el = $("#run-out"), live = el.lastElementChild;
  if (lines.length) {
    const block = document.createElement("div");
    block.textContent = lines.join("\n") + "\n";
    run.size += block.textContent.length;
    el.insertBefore(block, live);
    while (run.size > RUN_MAX && el.firstElementChild !== block) {
      run.size -= el.firstElementChild.textContent.length;
      el.firstElementChild.remove();
    }
  }
  live.textContent = run.line;
  if (run.follow) el.scrollTop = el.scrollHeight;
}

function showRun(title, container) {
  $("#run-title").textContent = title;
  $("#run-ctr").textContent = container;
  if (!$("#run").open) $("#run").showModal();
  if (!history.state?.run) history.pushState({ run: true }, "");
  if (run.follow) $("#run-out").scrollTop = $("#run-out").scrollHeight;
}

function closeRun(keepHistory = false) {
  $("#run").close();
  if (!keepHistory && history.state?.run) history.back();
}

function runDisconnect() {
  run.es?.close();
  run.es = null;
  run.id = null;
  clearInterval(run.timer);
}

// show the output of a run (from its beginning), also after a page reload
function openRun(id, title, container) {
  if (run.id === id && run.es) return showRun(title, container);  // still connected in the background
  runDisconnect();
  runClear();
  showRun(title, container);
  run.id = id;
  run.t0 = Date.now();
  runTick();
  const es = run.es = new EventSource(`api/snippet-runs/${id}/stream`);
  es.addEventListener("info", (e) => {
    const info = JSON.parse(e.data);
    $("#run-ctr").textContent = `${container} · ${runStarted(info.startedAt)}`;
    clearInterval(run.timer);
    if (!info.running) return;  // `end` follows
    run.t0 = Date.now() - info.seconds * 1000;
    run.timer = setInterval(runTick, 1000);
    runTick();
  });
  es.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.skipped) runAppend(`\n… ${m.skipped} characters skipped …\n`);
    runAppend(m.text);
  };
  es.addEventListener("end", (e) => {
    const r = JSON.parse(e.data);
    runDisconnect();
    runFlush(true);
    const verdict = runVerdict(r);
    runState(`${r.ok ? "✓" : "✗"} ${verdict} · ${runTime(r.seconds)}`, r.ok ? "ok" : "err");
    if (!$("#run").open) toast(`${container}: ${title}: ${verdict}`, !r.ok);
    loadProjects();
  });
  es.onerror = () => {
    if (run.es !== es) return;
    clearInterval(run.timer);
    if (es.readyState !== EventSource.CLOSED) return runState("reconnecting…", "running");
    runDisconnect();
    runState("✗ connection lost or the run is no longer available", "err");
  };
}

async function runSnippet(project, container, s) {
  runDisconnect();
  runClear();
  showRun(s.name, container);
  runState("starting…", "running");
  try {
    const r = await api(`api/projects/${encodeURIComponent(project)}/containers/${encodeURIComponent(container)}/snippet`,
      jsonPost({ id: s.id }));
    if ($("#run").open) openRun(r.id, s.name, container);
  } catch (e) {
    runAppend(e.message);
    runState("✗ not started", "err");
  }
  loadProjects();  // ⏳ on the container (or the changed list of snippets)
}

$("#run-out").addEventListener("scroll", (e) => {
  const el = e.target;
  if (!el.clientHeight) return;  // closed
  const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
  if (gap <= 1) run.follow = true;
  else if (el.scrollTop < run.top) run.follow = false;
  run.top = el.scrollTop;
});
$("#run-stop").addEventListener("click", async () => {
  if (!run.id) return;
  try { await api(`api/snippet-runs/${run.id}/stop`, { method: "POST" }); } catch (e) { runAppend(`\n${e.message}\n`); }
});
$("#run-close").addEventListener("click", () => closeRun());
$("#run").addEventListener("cancel", (e) => { e.preventDefault(); closeRun(); });  // Esc
$("#run").addEventListener("click", (e) => { if (e.target === e.currentTarget) closeRun(); });  // backdrop
$("#snip-last").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const r = snip.runs[+b.dataset.i];
  closeSnippets(true);
  history.replaceState({ run: true }, "");
  openRun(r.id, r.name, snip.container);
});

$("#snip-list").addEventListener("click", (e) => {
  const b = e.target.closest("[data-snip]");
  if (!b) return;
  const { project, container } = snip;
  const s = snip.list[+b.dataset.i];
  if (b.dataset.snip === "run") {
    if (s.confirm && !confirm(`Run "${s.name}" in ${container}?`)) return;
    closeSnippets(true);
    history.replaceState({ run: true }, "");
    runSnippet(project, container, s);
  } else {
    closeSnippets(true);
    history.replaceState({ exec: true }, "");
    openExec(project, container, { insert: s.run, user: s.user });
  }
});
$("#snip-edit").addEventListener("click", async () => {
  closeSnippets(true);
  history.replaceState({ editor: true }, "");
  await openFileEditor();
  await edOpen("snippets.yaml");
});
$("#snip-close").addEventListener("click", () => closeSnippets());
$("#snippets").addEventListener("cancel", (e) => { e.preventDefault(); closeSnippets(); });  // Esc
$("#snippets").addEventListener("click", (e) => { if (e.target === e.currentTarget) closeSnippets(); });  // backdrop
