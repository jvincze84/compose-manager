"use strict";

const $ = (s) => document.querySelector(s);
const REFRESH_MS = 10000;

const state = {
  projects: [],
  selected: localStorage.getItem("selected") || "",  // project shown on the right
  groupsClosed: new Set(JSON.parse(localStorage.getItem("groupsClosed") || "[]")),
  loaded: false,  // the first /api/projects has arrived
  services: {},   // name -> [service]
  busy: {},       // name -> action
  busyCtr: {},    // container name -> "restart" | "check" | "reload" (running)
  output: {},     // name -> {ok, text, title, running, collapsed; follow, top = scroll state}
  filter: "",
  stateFilter: localStorage.getItem("stateFilter") || "all",
  stats: null,    // /api/stats response
};

const STATE_LABEL = {
  running: "running", starting: "starting…", unhealthy: "unhealthy", partial: "partial", stopped: "stopped",
  absent: "no containers",
};
const FAST_REFRESH_MS = 2000; // while something is starting

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function toast(msg, isErr = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "toast" + (isErr ? " err" : "");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add("hidden"), 3500);
}

async function api(path, opts = {}) {
  const r = await fetch(path, opts);
  let body = null;
  try { body = await r.json(); } catch { /* no json */ }
  if (!r.ok) {
    const msg = body?.detail || body?.output || `HTTP ${r.status}`;
    const e = new Error(msg); e.body = body; e.status = r.status; throw e;
  }
  return body;
}

function fmtBytes(n) {
  if (!n) return "0 B";
  const u = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n >= 100 || i === 0 ? n.toFixed(0) : n.toFixed(1)} ${u[i]}`;
}
const fmtPct = (n) => `${(n || 0).toFixed(n >= 10 ? 0 : 1)}%`;

function bar(pct, cls = "") {
  const w = Math.max(0, Math.min(100, pct || 0));
  const lvl = w > 85 ? "hi" : w > 60 ? "mid" : "";
  return `<span class="bar ${cls} ${lvl}"><span style="width:${w}%"></span></span>`;
}

// ------------------------------------------------------------------ loading
let statsLoading = false;
async function loadStats() {
  if (statsLoading) return;
  statsLoading = true;
  try {
    state.stats = await api("api/stats");
    render();
  } catch { /* stats are not critical */ }
  finally { statsLoading = false; }
}

// Host CPU / RAM / disk "/" in the bottom bar (/api/node, cheap: no docker call)
let nodeLoading = false;
function nodeStat(id, pct, text, title) {
  const el = $(id), ok = Number.isFinite(pct);
  const w = ok ? Math.max(0, Math.min(100, pct)) : 0;
  const b = el.querySelector(".bar");
  b.className = "bar" + (w > 85 ? " hi" : w > 60 ? " mid" : "");
  b.firstElementChild.style.width = `${w}%`;
  el.querySelector(".nval").textContent = ok ? text : "n/a";
  el.title = ok ? title : "";
}
async function loadNode() {
  if (nodeLoading) return;
  nodeLoading = true;
  const nb = $("#nodebar");
  try {
    const n = await api("api/node");
    const load = n.load ? `, load ${n.load.join(" / ")}` : "";
    nodeStat("#node-cpu", n.cpu ?? NaN, fmtPct(n.cpu), `CPU ${fmtPct(n.cpu)} of ${n.ncpu} cores${load}`);
    nodeStat("#node-mem", n.mem ? n.mem.pct : NaN, n.mem ? fmtPct(n.mem.pct) : "",
      n.mem ? `RAM ${fmtBytes(n.mem.used)} / ${fmtBytes(n.mem.total)}` : "");
    nodeStat("#node-disk", n.disk ? n.disk.pct : NaN, n.disk ? fmtPct(n.disk.pct) : "",
      n.disk ? `Disk ${fmtBytes(n.disk.used)} / ${fmtBytes(n.disk.total)}`
        + (n.disk.host ? " (host /)" : " (container /, host / not mounted)") : "");
    nb.classList.remove("stale");
  } catch { nb.classList.add("stale"); }
  finally { nodeLoading = false; }
}

// While a project is "starting", refresh more often so that the green
// status shows up as soon as it has really started.
let fastTimer = null;
function scheduleFastRefresh() {
  clearTimeout(fastTimer);
  if (state.projects.some((p) => p.state === "starting") && !Object.keys(state.busy).length) {
    fastTimer = setTimeout(() => {
      if (document.visibilityState === "visible") loadProjects();
      else scheduleFastRefresh();
    }, FAST_REFRESH_MS);
  }
}

async function loadProjects() {
  const btn = $("#refresh");
  btn.classList.add("spin");
  try {
    loadStats(); // in parallel, not awaited (~2 s)
    loadNode();
    state.projects = await api("api/projects");
    state.loaded = true;
    ensureSelected();
    if (state.selected) await loadServices(state.selected);
    $("#updated").textContent = new Date().toLocaleTimeString();
    render();
  } catch (e) {
    $("#plist").innerHTML = $("#projects").innerHTML = `<p class="muted center">Error: ${esc(e.message)}</p>`;
  } finally {
    btn.classList.remove("spin");
    scheduleFastRefresh();
  }
}

async function loadServices(name) {
  if (!state.projects.some((p) => p.name === name)) return;
  try {
    state.services[name] = await api(`api/projects/${encodeURIComponent(name)}/services`);
  } catch (e) {
    state.services[name] = { error: e.message };
  }
}

// ------------------------------------------------------------------ render
// links from the compose.manager.url.<name> labels (the server lets only http(s) through)
const linkAttrs = (u) => `href="${esc(u.url)}" target="_blank" rel="noopener noreferrer" title="${esc(`${u.name}: ${u.url}`)}"`;

function urlsHtml(svcs) {
  const urls = [...new Map(svcs.flatMap((s) => s.urls || []).map((u) => [`${u.name}\n${u.url}`, u])).values()];
  return urls.length ? `<div class="kv urls"><span class="lbl">URLs</span> ${urls.map((u) =>
    `<a class="url" ${linkAttrs(u)}>🔗 <strong>${esc(u.name)}</strong> <span>${esc(u.url.replace(/^https?:\/\//, "").replace(/\/$/, ""))}</span></a>`).join(" ")}</div>` : "";
}

function serviceHtml(p) {
  const svcs = state.services[p.name];
  if (!svcs) return `<div class="services muted">Loading…</div>`;
  if (svcs.error) return `<div class="services muted">Error: ${esc(svcs.error)}</div>`;
  if (!svcs.length) return `<div class="services muted">No containers</div>`;
  return `<div class="services"><div class="svc-head">🐋 Containers:</div>${svcs.map((s) => {
    const st = s.state === "running"
      ? (s.health === "starting" ? "starting" : s.health === "unhealthy" ? "unhealthy" : "running")
      : s.state === "created" ? "starting"
      : s.state === "restarting" ? "partial" : "stopped";
    const ports = [...new Set((s.ports || []).filter((x) => x.PublishedPort)
      .map((x) => `${x.PublishedPort}→${x.TargetPort}`))].join(", ");
    return `<div class="svc">
      <span class="dot ${st}"></span>
      <div class="svc-main">
        <div class="svc-title"><button class="svc-name" data-act="info" data-name="${esc(p.name)}" data-ctr="${esc(s.name)}"
          title="Container details (docker inspect)"><strong>${esc(s.service)}</strong></button>${(s.urls || []).map((u) =>
          `<a class="svc-link" ${linkAttrs(u)} aria-label="${esc(u.name)}">🔗</a>`).join("")}</div>
        <span class="muted">${esc(s.status)}${s.health ? " · " + esc(s.health) : ""}</span>
        <span class="muted">${esc(s.image)}${ports ? " · " + esc(ports) : ""}</span>
      </div>
      <div class="svc-btns">${containerButtonsHtml(p, s)}</div>
      ${containerStatsHtml(p.name, s.name)}
    </div>`;
  }).join("")}</div>`;
}

// Check / Reload are shown only if the container has the label for it
function containerButtonsHtml(p, s) {
  const busy = state.busyCtr[s.name];
  const locked = busy || state.busy[p.name];
  const off = locked || s.state !== "running" ? "disabled" : "";
  const data = `data-name="${esc(p.name)}" data-ctr="${esc(s.name)}"`;
  const run = s.snippetRuns?.find((r) => r.running);
  return `${s.haproxyConfig ? `<button class="small-btn c-check" data-act="ccheck" ${data}
      title="${esc(`Check the config: haproxy -c -f ${s.haproxyConfig}`)}" ${off}>${busy === "check" ? "…" : "Check"}</button>` : ""}
    ${s.reloadSignal ? `<button class="small-btn c-reload" data-act="creload" ${data} data-signal="${esc(s.reloadSignal)}"
      title="${esc(`Reload: docker kill -s ${s.reloadSignal}`)}" ${off}>${busy === "reload" ? "…" : "Reload"}</button>` : ""}
    ${run ? `<button class="small-btn c-snip" data-act="snippets" ${data}
      title="${esc(`Running: ${run.name} – show the output`)}" aria-label="Running snippet">⏳</button>`
    : s.snippets?.length || s.snippetsError || s.snippetRuns?.length ? `<button class="small-btn c-snip" data-act="snippets" ${data}
      title="Snippets (snippets.yaml)" aria-label="Snippets" ${off}>⚡</button>` : ""}
    <button class="small-btn c-restart" data-act="crestart" ${data}
      title="Restart this container" aria-label="Restart container" ${locked ? "disabled" : ""}>${busy === "restart" ? "…" : "↻"}</button>
    <button class="small-btn c-exec" data-act="exec" ${data}
      title="Open a shell in this container" aria-label="Shell" ${s.state === "running" ? "" : "disabled"}>&gt;_</button>
    <button class="small-btn" data-act="logs" data-name="${esc(p.name)}" data-svc="${esc(s.service)}">Log</button>`;
}

const pctOf = (used, max) => (max > 0 ? (used / max) * 100 : 0);
const fmtCpus = (n) => `${+n.toFixed(2)} CPU`;

// docker reports CPU % per core (100 = one core); shown is the share of the whole host, like the bars
const cpuOfHost = (cpu) => cpu / (state.stats?.ncpu || 1);
const coresText = (cpu) => `${(cpu / 100).toFixed(2)} of ${state.stats?.ncpu || 1} cores`;
// a CPU limit is in cores
function containerStatsHtml(project, cname) {
  const c = state.stats?.projects?.[project]?.containers?.[cname];
  if (!c) return "";
  const cpuHost = cpuOfHost(c.cpu), memHost = pctOf(c.mem, state.stats.memTotal);
  const row = (label, pct, val, title = "", cls = "") =>
    `<div title="${esc(title)}"><span class="lbl">${label}</span>${bar(pct, cls)}<span class="val">${val}</span></div>`;
  return `<div class="cstats">
    <div class="ccol">
      ${row("CPU", cpuHost, fmtPct(cpuHost), `${fmtPct(cpuHost)} of the host = ${coresText(c.cpu)}`)}
      ${c.cpuLimit ? row("Limit", c.cpu / c.cpuLimit, `${fmtPct(c.cpu / c.cpuLimit)} of ${fmtCpus(c.cpuLimit)}`) : ""}
    </div>
    <div class="ccol">
      ${row("RAM", memHost, fmtBytes(c.mem), `${fmtPct(memHost)} of the host`)}
      ${c.memLimit ? row("Limit", pctOf(c.mem, c.memLimit), `${fmtPct(pctOf(c.mem, c.memLimit))} of ${fmtBytes(c.memLimit)}`) : ""}
      ${c.memReserve ? row("Resv.", pctOf(c.mem, c.memReserve), `${fmtPct(pctOf(c.mem, c.memReserve))} of ${fmtBytes(c.memReserve)}`,
        "Memory reservation (a soft limit: going over it is allowed)", "soft") : ""}
    </div>
  </div>`;
}

// Usage against the configured limits / reservations, over the containers that have one
function resourceUse(containers) {
  const sum = (key, used) => {
    const has = containers.filter((c) => c[key] > 0);
    return has.length ? { n: has.length, of: containers.length,
      used: has.reduce((t, c) => t + c[used], 0), max: has.reduce((t, c) => t + c[key], 0) } : null;
  };
  return { cpu: sum("cpuLimit", "cpu"), mem: sum("memLimit", "mem"), reserve: sum("memReserve", "mem") };
}

// "45% of limit 512 MiB · 2 of 3 containers"; kind: cpu | mem | reserve
function useText(u, kind) {
  const pct = kind === "cpu" ? u.used / u.max : pctOf(u.used, u.max);
  const max = kind === "cpu" ? fmtCpus(u.max) : fmtBytes(u.max);
  return `${fmtPct(pct)} of ${kind === "reserve" ? "reserved" : "limit"} ${max}${u.n < u.of ? ` · ${u.n} of ${u.of} containers` : ""}`;
}

function stackInfoHtml(p) {
  const s = p.stack;
  const files = s.editable.map((f) =>
    `<button class="file-link" data-act="edit" data-name="${esc(p.name)}" data-file="${esc(f)}">✎ ${esc(f)}</button>`).join(" ");
  return `<div class="kv"><span class="lbl">Command</span> <code>docker ${esc(s.command)}</code></div>
    <div class="kv"><span class="lbl">Files</span> ${files}</div>
    <div class="kv"><span class="lbl">Source</span> ${s.runFile
      ? `<code>${esc(s.runFile)}</code>`
      : '<span class="muted">no run-*.cmd – default settings</span>'}</div>`;
}

function summaryHtml(p) {
  if (p.state === "absent") {
    return `<div class="summary"><p class="muted">The project has no containers (after down, or never started). Start it with ⬆ Up.</p>${stackInfoHtml(p)}</div>`;
  }
  const st = state.stats?.projects?.[p.name];
  const svcs = Array.isArray(state.services[p.name]) ? state.services[p.name] : [];
  const ports = [...new Set(svcs.flatMap((s) => (s.ports || [])
    .filter((x) => x.PublishedPort).map((x) => `${x.PublishedPort}→${x.TargetPort}/${x.Protocol || "tcp"}`)))];
  const unhealthy = svcs.filter((s) => s.health && s.health !== "healthy").length;
  const images = [...new Set(svcs.map((s) => s.image))].length;
  if (!st) {
    return `<div class="summary"><p class="muted">${state.stats ? "No statistics" : "Loading statistics…"}</p>${urlsHtml(svcs)}${p.stack ? stackInfoHtml(p) : ""}</div>`;
  }
  const memTotal = state.stats.memTotal || 0;
  const use = resourceUse(Object.values(st.containers));
  const lines = (...items) => items.filter(Boolean).join("</span><span class=\"muted\">");
  const tile = (label, value, sub = "", extra = "") =>
    `<div class="tile"><span class="lbl">${label}</span><strong>${value}</strong>${extra}${sub ? `<span class="muted">${sub}</span>` : ""}</div>`;
  return `<div class="summary">
    <div class="tiles">
      ${tile("Containers", `${st.running}/${st.total}`, unhealthy ? `${unhealthy} not healthy` : "running")}
      ${tile("CPU", fmtPct(cpuOfHost(st.cpu)), lines(`of host · ${coresText(st.cpu)}`,
        use.cpu && useText(use.cpu, "cpu")), bar(cpuOfHost(st.cpu)))}
      ${tile("RAM", fmtBytes(st.mem), lines(memTotal && `${fmtPct(pctOf(st.mem, memTotal))} of host`,
        use.mem && useText(use.mem, "mem"), use.reserve && useText(use.reserve, "reserve")), bar(pctOf(st.mem, memTotal)))}
      ${tile("Network", `↓ ${fmtBytes(st.netRx)}`, `↑ ${fmtBytes(st.netTx)}`)}
      ${tile("Disk I/O", `R ${fmtBytes(st.blkRead)}`, `W ${fmtBytes(st.blkWrite)}`)}
      ${tile("Processes", st.pids, `${images} image${images === 1 ? "" : "s"}`)}
    </div>
    ${ports.length ? `<div class="kv"><span class="lbl">Ports</span> ${ports.map((x) => `<code>${esc(x)}</code>`).join(" ")}</div>` : ""}
    ${urlsHtml(svcs)}
    ${p.stack ? stackInfoHtml(p) : `<div class="kv"><span class="lbl">File</span> <code>${esc(p.configFiles.join(", "))}</code>${p.filesAvailable ? "" : ' <span class="muted">(not reachable from the container)</span>'}</div>`}
  </div>`;
}

function headStatsHtml(p) {
  const st = state.stats?.projects?.[p.name];
  if (!st || !st.running) return "";
  return `<span class="muted hstats">CPU ${fmtPct(cpuOfHost(st.cpu))} · RAM ${fmtBytes(st.mem)}</span>`;
}

// filters: key -> [label, predicate (null = everything)]
const inStates = (...states) => (p) => states.includes(p.state);
const STATE_FILTERS = {
  all: ["All", null],
  running: ["Running", inStates("running")],
  starting: ["Starting", inStates("starting")],
  problem: ["Problem", inStates("unhealthy", "partial")],
  stopped: ["Stopped", inStates("stopped", "absent")],
};
const OPTIONAL_FILTERS = ["starting", "problem"];  // hidden while empty (unless active)
// list groups: with / without a docker-compose-*.yaml in COMPOSE_DIR (Up / Down / Pull / Edit)
const GROUPS = [["stack", "Compose file", (p) => !!p.stack], ["nostack", "No compose file", (p) => !p.stack]];

function renderChips(byName) {
  $("#chips").innerHTML = Object.entries(STATE_FILTERS).map(([key, [label, pred]]) => {
    const count = pred ? byName.filter(pred).length : byName.length;
    if (!count && OPTIONAL_FILTERS.includes(key) && state.stateFilter !== key) return "";
    return `<button class="chip ${key} ${state.stateFilter === key ? "active" : ""}" data-filter="${key}"
      role="tab" aria-selected="${state.stateFilter === key}">${label} <span>${count}</span></button>`;
  }).join("");
}

function searchedProjects() {
  const f = state.filter.toLowerCase();
  return state.projects.filter((p) => !f || p.name.toLowerCase().includes(f));
}

function visibleProjects() {
  const pred = (STATE_FILTERS[state.stateFilter] || STATE_FILTERS.all)[1];
  return searchedProjects().filter((p) => !pred || pred(p));
}

// Update the children of `cur` to match `next`, reusing the existing elements: replacing them
// (innerHTML) would reset the scroll position and abort a running touch scroll.
// Elements with data-key are matched by key, the others by position.
const keyOf = (n) => n.dataset?.key;
function morphChildren(cur, next) {
  const wanted = new Set([...next.children].map(keyOf).filter(Boolean));
  const byKey = new Map();
  for (const el of [...cur.children]) {
    const k = keyOf(el);
    if (!k) continue;
    if (wanted.has(k)) byKey.set(k, el); else el.remove();
  }
  let at = cur.firstChild;
  for (const n of [...next.childNodes]) {
    const k = keyOf(n);
    let old = null;
    if (k) {
      old = byKey.get(k);
      // drop leftovers in front of it rather than moving it (moving resets the scroll position)
      while (old && at && at !== old && !keyOf(at)) { const x = at; at = at.nextSibling; x.remove(); }
    } else if (at && !keyOf(at) && at.nodeName === n.nodeName) old = at;
    if (!old) { cur.insertBefore(n, at); continue; }
    if (old === at) at = at.nextSibling; else cur.insertBefore(old, at);
    morph(old, n);
  }
  while (at) { const x = at; at = at.nextSibling; x.remove(); }
}

function morph(old, n) {
  if (old.isEqualNode(n)) return;
  if (old.nodeType !== Node.ELEMENT_NODE) { old.nodeValue = n.nodeValue; return; }
  for (const a of [...old.attributes]) if (!n.hasAttribute(a.name)) old.removeAttribute(a.name);
  for (const a of n.attributes) if (old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value);
  morphChildren(old, n);
}

function setHtml(el, html) {
  const t = document.createElement("template");
  t.innerHTML = html;
  morphChildren(el, t.content);
}

// Output boxes: the scroll state lives in state.output[name]. `follow` = stick to the bottom;
// any scroll up by the user ends it, reaching the bottom turns it on again.
function outputScrolled(el) {
  const out = state.output[el.dataset.name];
  if (!out || !el.clientHeight) return;  // collapsed
  const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
  if (gap <= 1) out.follow = true;
  else if (el.scrollTop < (out.top || 0)) out.follow = false;
  else if (gap < 8) out.follow = true;
  out.top = el.scrollTop;
}

function restoreOutputScroll() {
  document.querySelectorAll("#projects .outbox-body").forEach((el) => {
    const out = state.output[el.dataset.name];
    if (!out || !el.clientHeight) return;
    const want = out.follow ? el.scrollHeight - el.clientHeight : out.top || 0;
    if (Math.abs(el.scrollTop - want) > 1) el.scrollTop = want;
    out.top = el.scrollTop;
  });
}

const badgeText = (p) => {
  const counts = p.status ? " · " + p.status.replace(/[a-z]+\((\d+)\)/g, "$1").replace(/,\s*/g, "/") : "";
  return esc((state.busy[p.name] ? state.busy[p.name] + "…" : STATE_LABEL[p.state]) + counts);
};
const dotClass = (p) => `dot ${state.busy[p.name] ? "busy" : p.state}`;
const selfMark = (p) => (p.self ? " <span class='muted'>(this app)</span>" : "");

function renderList() {
  const list = visibleProjects();
  if (!list.length) {
    $("#plist").innerHTML = `<p class="muted center">No matches</p>`;
    return;
  }
  const item = (p) => {
    const sel = p.name === state.selected;
    return `<button class="pitem ${sel ? "active" : ""}" data-key="p:${esc(p.name)}" data-name="${esc(p.name)}" aria-current="${sel}">
      <span class="${dotClass(p)}"></span>
      <span class="pname">${esc(p.name)}${selfMark(p)}</span>
      <span class="badge ${p.state}" title="${esc(p.status)}">${badgeText(p)}</span>
    </button>`;
  };
  if (!state.projects.some((p) => p.stack)) return setHtml($("#plist"), list.map(item).join(""));  // nothing to group
  setHtml($("#plist"), GROUPS.map(([key, label, pred]) => {
    const members = list.filter(pred);
    if (!members.length) return "";
    const open = !!state.filter || !state.groupsClosed.has(key);  // a search never hides its hits
    return `<button class="group" data-key="g:${key}" data-group="${key}" aria-expanded="${open}">
      <span class="chev">›</span><span>${label}</span><span class="count">${members.length}</span></button>`
      + (open ? members.map(item).join("") : "");
  }).join(""));
}

function renderDetail() {
  const p = state.projects.find((x) => x.name === state.selected);
  if (!p) {
    $("#projects").innerHTML = `<p class="muted center">${state.projects.length ? "Pick a project from the list." : "No compose projects."}</p>`;
    return;
  }
  const busy = state.busy[p.name];
  const out = state.output[p.name];
  const n = esc(p.name);
  const absent = p.state === "absent";
  const startTitle = p.stack ? "docker compose start"
    : p.filesAvailable ? "docker compose up -d" : "docker compose start (compose file not reachable)";
  setHtml($("#projects"), `<article class="card" data-key="${n}">
    <div class="card-head">
      <button class="icon-btn to-list" data-act="to-list" title="Project list" aria-label="Project list">←</button>
      <span class="${dotClass(p)}"></span>
      <div class="card-title">
        <strong>${n}${selfMark(p)}</strong>
        <span class="muted path">${esc(p.configFiles.join(", "))}</span>
        ${headStatsHtml(p)}
      </div>
      <span class="badge ${p.state}" title="${esc(p.status)}">${badgeText(p)}</span>
    </div>
    <div class="toolbar">
    <div class="actions">
      <button class="btn start" data-act="start" data-name="${n}" title="${esc(startTitle)}" ${busy || absent || p.state === "running" || p.state === "starting" ? "disabled" : ""}>▶ Start</button>
      <button class="btn stop" data-act="stop" data-name="${n}" ${busy || absent || p.state === "stopped" || p.self ? "disabled" : ""}>■ Stop</button>
      <button class="btn restart" data-act="restart" data-name="${n}" ${busy || absent || p.state === "stopped" ? "disabled" : ""}>↻ Restart</button>
      <button class="btn logs" data-act="logs" data-name="${n}" ${absent ? "disabled" : ""}>☰ Log</button>
    </div>
    ${p.stack ? `<div class="actions stack-actions">
      <button class="btn up" data-act="up" data-name="${n}" title="${esc("docker " + p.stack.command + " up -d --remove-orphans")}" ${busy ? "disabled" : ""}>⬆ Up</button>
      <button class="btn down" data-act="down" data-name="${n}" title="${esc("docker " + p.stack.command + " down --remove-orphans")}" ${busy || absent || p.self ? "disabled" : ""}>⬇ Down</button>
      <button class="btn pull" data-act="pull" data-name="${n}" title="docker compose pull, then down + up -d" ${busy || p.self ? "disabled" : ""}>⤓ Pull</button>
      <button class="btn edit" data-act="edit" data-name="${n}">✎ Edit</button>
    </div>` : ""}
    </div>
    ${out ? `<div class="outbox ${out.running ? "running" : out.ok ? "ok" : "err"} ${out.collapsed ? "collapsed" : ""}" data-key="output">
      <div class="outbox-head" data-act="out-toggle" data-name="${n}">
        <span class="outbox-title">${out.running ? "⏳" : out.ok ? "✓" : "✗"} ${esc(out.title || "output")}</span>
        <button class="outbox-btn" data-act="out-toggle" data-name="${n}" title="Collapse / expand">${out.collapsed ? "▸" : "▾"}</button>
        <button class="outbox-btn" data-act="clear-output" data-name="${n}" title="Close" aria-label="Close">✕</button>
      </div>
      <pre class="outbox-body" data-name="${n}">${esc(out.text)}</pre>
    </div>` : ""}
    ${summaryHtml(p)}${serviceHtml(p)}
  </article>`);
  restoreOutputScroll();
}

function render() {
  if (!state.loaded) return;
  renderChips(searchedProjects());
  renderList();
  renderDetail();
  renderDash();
  nav.renderBar();
}

// the selected project is gone (or none yet): take the first one of the list
function ensureSelected() {
  if (state.projects.some((p) => p.name === state.selected)) return;
  const first = GROUPS.map(([, , pred]) => state.projects.find(pred)).find(Boolean);
  state.selected = first?.name || "";
  if (nav.detail) {  // phones: back to the list rather than to another project (an open view stays)
    nav.detail = false;
    nav.apply();
  }
}

async function selectProject(name) {
  const changed = state.selected !== name;
  state.selected = name;
  localStorage.setItem("selected", name);
  if (changed) $("#projects").scrollTop = 0;
  nav.home(true);
  render();
  await loadServices(name);
  render();
}

// ------------------------------------------------------------------ actions
const CONFIRM = {
  stop: (n) => `Stop project "${n}"?`,
  restart: (n) => `Restart project "${n}"?`,
  pull: (n) => `Pull: download new images for "${n}", then down + up -d.\nThe service is briefly down (it keeps running during the download).`,
  down: (n) => `docker compose down: stop and REMOVE the containers and networks of "${n}"?\n(Volumes and the ./data directory are kept.)`,
};

async function doAction(name, action) {
  if (CONFIRM[action] && !confirm(CONFIRM[action](name))) return;
  if (action === "pull") return doPull(name);
  state.busy[name] = action;
  delete state.output[name];
  render();
  try {
    const r = await api(`api/projects/${encodeURIComponent(name)}/${action}`, { method: "POST" });
    toast(`${name}: ${r.command} done`);
    const text = r.output.trim();
    if (text) state.output[name] = { ok: true, text, title: r.command };
  } catch (e) {
    toast(`${name}: error`, true);
    state.output[name] = { ok: false, text: e.body?.output || e.message, title: `${action}: error` };
  } finally {
    delete state.busy[name];
    await loadProjects();
  }
}

// pull -> down -> up: NDJSON stream, live output on the card
async function doPull(name) {
  state.busy[name] = "pull";
  const out = state.output[name] = { ok: true, running: true, follow: true, title: "pull → down → up -d", text: "" };
  const lines = [];
  let raf = 0;
  const push = (l) => {
    lines.push(l);
    // dropping old lines would move the text under a user who scrolled up
    const max = out.follow ? 400 : 5000;
    if (lines.length > max) lines.splice(0, lines.length - max);
    out.text = lines.join("\n");
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); });
  };
  render();
  let done = null;
  try {
    const r = await fetch(`api/projects/${encodeURIComponent(name)}/pull`, { method: "POST" });
    if (!r.ok) {
      let msg = `HTTP ${r.status}`;
      try { msg = (await r.json()).detail || msg; } catch { /* no json */ }
      throw new Error(msg);
    }
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const raw = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!raw.trim()) continue;
        const m = JSON.parse(raw);
        if (m.step) { out.title = `pull → down → up -d · ${m.step}…`; push(`── ${m.step} ──`); }
        else if (m.line !== undefined) push(m.line);
        else if (m.done) done = m;
      }
    }
    if (!done) throw new Error("Connection lost – the job keeps running on the server, refresh later.");
    out.ok = done.ok;
    out.title = done.ok ? "pull → down → up -d done" : "pull → down → up -d: error";
    toast(`${name}: pull ${done.ok ? "done" : "error"}`, !done.ok);
  } catch (e) {
    out.ok = false;
    out.title = "pull: error";
    push(e.message);
    toast(`${name}: pull error`, true);
  } finally {
    out.running = false;
    delete state.busy[name];
    await loadProjects();
  }
}

// a single container: docker restart
async function doContainerRestart(name, ctr) {
  if (!confirm(`Restart container "${ctr}"?`)) return;
  state.busyCtr[ctr] = "restart";
  render();
  try {
    await api(`api/projects/${encodeURIComponent(name)}/containers/${encodeURIComponent(ctr)}/restart`, { method: "POST" });
    toast(`${ctr}: restarted`);
  } catch (e) {
    toast(`${ctr}: restart error`, true);
    state.output[name] = { ok: false, text: e.body?.output || e.message, title: `restart ${ctr}: error` };
  } finally {
    delete state.busyCtr[ctr];
    await loadProjects();
  }
}

// `haproxy -c` in the container; the result (also a good one) goes to the card's output box
async function doContainerCheck(name, ctr) {
  state.busyCtr[ctr] = "check";
  render();
  try {
    const r = await api(`api/projects/${encodeURIComponent(name)}/containers/${encodeURIComponent(ctr)}/haproxy-check`, { method: "POST" });
    // haproxy prints nothing for a good config, only warnings
    const verdict = !r.ok ? "config error" : r.output ? "config OK, with warnings" : "config OK";
    toast(`${ctr}: ${verdict}`, !r.ok);
    state.output[name] = { ok: r.ok, title: `${ctr}: ${verdict}`,
      text: [`$ ${r.command}`, r.output || (r.ok ? "The configuration is valid." : "The check failed without any output.")].join("\n") };
  } catch (e) {
    toast(`${ctr}: check error`, true);
    state.output[name] = { ok: false, text: e.message, title: `check ${ctr}: error` };
  } finally {
    delete state.busyCtr[ctr];
    render();
    showOutput(name);
  }
}

// the output box is at the top of the card, the container's button can be far below it
function showOutput(name) {
  [...document.querySelectorAll("#projects .outbox-body")].find((el) => el.dataset.name === name)
    ?.closest(".outbox").scrollIntoView({ block: "center" });
}

// send the signal of the container's reload label
async function doContainerReload(name, ctr, signal) {
  if (!confirm(`Reload container "${ctr}"?\n(docker kill -s ${signal})`)) return;
  state.busyCtr[ctr] = "reload";
  render();
  try {
    await api(`api/projects/${encodeURIComponent(name)}/containers/${encodeURIComponent(ctr)}/reload`, { method: "POST" });
    toast(`${ctr}: ${signal} sent`);
  } catch (e) {
    toast(`${ctr}: reload error`, true);
    state.output[name] = { ok: false, text: e.message, title: `reload ${ctr}: error` };
  } finally {
    delete state.busyCtr[ctr];
    await loadProjects();
  }
}

// ------------------------------------------------------------------ log view
const log = { es: null, name: null, lines: 0, MAX: 5000 };

function colorize(line) {
  let html = esc(line);
  // highlight the "service-1  | ..." prefix
  html = html.replace(/^([\w.-]+\s*\|)/, '<span class="lp">$1</span>');
  if (/\b(error|fatal|exception|panic|crit(ical)?)\b/i.test(line)) html = `<span class="le">${html}</span>`;
  else if (/\bwarn(ing)?\b/i.test(line)) html = `<span class="lw">${html}</span>`;
  return html;
}

// --- search in the log: matches are wrapped in <mark class="f"> after rendering
const logFind = { re: null, marks: [], cur: -1, MAX: 5000 };

function logUnmark(root) {
  root.querySelectorAll("mark.f").forEach((m) => m.replaceWith(document.createTextNode(m.textContent)));
  root.normalize();
}

function logHighlight(root) {
  const re = logFind.re;
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n);
  let made = 0;
  for (const n of nodes) {
    if (made >= logFind.MAX) break;
    const t = n.nodeValue;
    re.lastIndex = 0;
    let last = 0, m, frag = null;
    while ((m = re.exec(t)) && made < logFind.MAX) {
      if (!m[0]) { re.lastIndex++; continue; }
      frag = frag || document.createDocumentFragment();
      frag.append(t.slice(last, m.index));
      const mk = document.createElement("mark");
      mk.className = "f";
      mk.textContent = m[0];
      frag.append(mk);
      last = m.index + m[0].length;
      made++;
    }
    if (frag) { frag.append(t.slice(last)); n.replaceWith(frag); }
  }
}

function logFindBuild() {
  const q = $("#log-q").value;
  const input = $("#log-q");
  input.classList.remove("bad");
  if (!q) return null;
  try {
    const src = $("#log-re").getAttribute("aria-pressed") === "true" ? q : q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(src, $("#log-case").getAttribute("aria-pressed") === "true" ? "g" : "gi");
  } catch { input.classList.add("bad"); return null; }
}

function logFindUpdateCount() {
  const n = logFind.marks.length;
  $("#log-count").textContent = !logFind.re ? "" : !n ? "0" : `${logFind.cur + 1}/${n}${n >= logFind.MAX ? "+" : ""}`;
}

// re-collect the marks (keeps the current one if it still exists)
function logFindRefresh(jump) {
  const out = $("#log-output");
  const prev = logFind.marks[logFind.cur];
  logFind.marks = [...out.querySelectorAll("mark.f")];
  logFind.cur = prev ? logFind.marks.indexOf(prev) : -1;
  if (logFind.cur < 0 && logFind.marks.length && jump) logFind.cur = logFind.marks.length - 1;
  logFindShow(jump);
}

function logFindShow(scroll) {
  logFind.marks.forEach((m) => m.classList.remove("cur"));
  const m = logFind.marks[logFind.cur];
  if (m) {
    m.classList.add("cur");
    if (scroll) m.scrollIntoView({ block: "center", inline: "nearest" });
  }
  logFindUpdateCount();
}

function logFindRun() {
  const out = $("#log-output");
  logUnmark(out);
  logFind.re = logFindBuild();
  logFind.marks = []; logFind.cur = -1;
  if (logFind.re) { logHighlight(out); logFindRefresh(true); } else logFindUpdateCount();
}

function logFindStep(dir) {
  const n = logFind.marks.length;
  if (!n) return;
  logFind.cur = (logFind.cur + dir + n) % n;
  logFindShow(true);
}

function logFindOpen() {
  $("#log-find").classList.remove("hidden");
  $("#log-q").focus();
  $("#log-q").select();
}

function logFindClose() {
  $("#log-find").classList.add("hidden");
  logUnmark($("#log-output"));
  logFind.re = null; logFind.marks = []; logFind.cur = -1;
  $("#log-count").textContent = "";
}

function atBottom(el) {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 40;
}

function startLogStream() {
  if (log.es) log.es.close();
  const out = $("#log-output");
  out.innerHTML = "";
  log.lines = 0;
  logFind.marks = []; logFind.cur = -1;
  const params = new URLSearchParams({
    tail: $("#log-tail").value,
    follow: $("#log-follow").checked ? "true" : "false",
  });
  const svc = $("#log-service").value;
  if (svc) params.set("service", svc);
  $("#log-state").textContent = "connecting…";

  const es = new EventSource(`api/projects/${encodeURIComponent(log.name)}/logs?${params}`);
  log.es = es;
  let buf = [];
  let scheduled = false;

  const flush = () => {
    scheduled = false;
    if (!buf.length) return;
    const stick = atBottom(out);
    const html = buf.map(colorize).join("\n") + "\n";
    if (logFind.re) {
      const tmp = document.createElement("div");
      tmp.innerHTML = html;
      logHighlight(tmp);
      out.append(...tmp.childNodes);
    } else out.insertAdjacentHTML("beforeend", html);
    log.lines += buf.length;
    buf = [];
    // drop old lines when there are too many
    if (log.lines > log.MAX) {
      const all = out.innerHTML.split("\n");
      out.innerHTML = all.slice(all.length - log.MAX).join("\n");
      log.lines = log.MAX;
    }
    if (logFind.re) logFindRefresh(false);
    if (stick) out.scrollTop = out.scrollHeight;
  };

  es.onopen = () => { $("#log-state").textContent = $("#log-follow").checked ? "live" : ""; };
  es.onmessage = (ev) => {
    buf.push(JSON.parse(ev.data));
    if (!scheduled) { scheduled = true; requestAnimationFrame(flush); }
  };
  es.addEventListener("end", () => {
    flush();
    es.close();
    $("#log-state").textContent = "ended";
  });
  es.onerror = () => {
    if (es.readyState === EventSource.CLOSED) $("#log-state").textContent = "disconnected";
    else $("#log-state").textContent = "reconnecting…";
  };
}

async function openLogs(name, service = "") {
  log.name = name;
  $("#log-project").textContent = name;
  const sel = $("#log-service");
  sel.innerHTML = `<option value="">all services</option>`;
  if (!state.services[name]) await loadServices(name);
  const svcs = Array.isArray(state.services[name]) ? state.services[name] : [];
  [...new Set(svcs.map((s) => s.service))].forEach((s) => {
    sel.insertAdjacentHTML("beforeend", `<option value="${esc(s)}">${esc(s)}</option>`);
  });
  sel.value = service;
  $("#logview").classList.remove("hidden");
  nav.open("log");
  startLogStream();
}

function closeLogs() {
  if (log.es) { log.es.close(); log.es = null; }
  logFindClose();
  $("#log-q").value = "";
  $("#logview").classList.add("hidden");
  nav.closed("log");
}


// The editor (openEditor, openFileEditor, ...) lives in files.js.

// ------------------------------------------------------------------ events
$("#projects").addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]");
  if (!el) return;
  if (el.disabled) return;
  const { act, name, svc, file, ctr, signal } = el.dataset;
  if (act === "to-list") nav.home(false);
  else if (act === "edit") openEditor(name, file);
  else if (act === "logs") openLogs(name, svc || "");
  else if (act === "crestart") doContainerRestart(name, ctr);
  else if (act === "ccheck") doContainerCheck(name, ctr);
  else if (act === "creload") doContainerReload(name, ctr, signal);
  else if (act === "snippets") openSnippets(name, ctr);
  else if (act === "info") openInfo(name, ctr);
  else if (act === "exec") openExec(name, ctr);
  else if (act === "clear-output") { delete state.output[name]; render(); }
  else if (act === "out-toggle") {
    if (state.output[name]) state.output[name].collapsed = !state.output[name].collapsed;
    render();
  }
  else doAction(name, act);
});

// scroll events don't bubble -> capture
$("#projects").addEventListener("scroll", (e) => {
  if (e.target.classList?.contains("outbox-body")) outputScrolled(e.target);
}, true);

$("#refresh").addEventListener("click", loadProjects);
$("#plist").addEventListener("click", (e) => {
  const g = e.target.closest("[data-group]");
  if (g) {
    const key = g.dataset.group;
    if (!state.groupsClosed.delete(key)) state.groupsClosed.add(key);
    localStorage.setItem("groupsClosed", JSON.stringify([...state.groupsClosed]));
    return render();
  }
  const p = e.target.closest(".pitem");
  if (p) selectProject(p.dataset.name);
});
$("#search").addEventListener("input", (e) => { state.filter = e.target.value; render(); });
$("#chips").addEventListener("click", (e) => {
  const b = e.target.closest("[data-filter]");
  if (!b) return;
  state.stateFilter = b.dataset.filter;
  localStorage.setItem("stateFilter", state.stateFilter);
  render();
});

$("#log-close").addEventListener("click", () => closeLogs());
$("#log-service").addEventListener("change", startLogStream);
$("#log-tail").addEventListener("change", startLogStream);
$("#log-follow").addEventListener("change", startLogStream);
$("#log-wrap").addEventListener("change", (e) => $("#log-output").classList.toggle("wrap", e.target.checked));
$("#log-output").classList.toggle("wrap", $("#log-wrap").checked);
const LOG_FONT_KEY = "logFont";
function setLogFont(px) {
  $("#log-output").style.setProperty("--log-size", `${px}px`);
  $("#log-font").value = px;
  localStorage.setItem(LOG_FONT_KEY, px);
}
setLogFont(+localStorage.getItem(LOG_FONT_KEY) || (matchMedia("(max-width: 720px)").matches ? 12 : 13));
$("#log-font").addEventListener("input", (e) => {
  const out = $("#log-output");
  const stick = atBottom(out);
  setLogFont(+e.target.value);
  if (stick) out.scrollTop = out.scrollHeight;
});
$("#log-download").addEventListener("click", () => {
  const text = $("#log-output").textContent;
  if (!text.trim()) { toast("Nothing to download", true); return; }
  const svc = $("#log-service").value;
  const ts = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  a.download = `${log.name}${svc ? "-" + svc : ""}-${ts}.log`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});
$("#log-search-btn").addEventListener("click", () => {
  if ($("#log-find").classList.contains("hidden")) logFindOpen(); else logFindClose();
});
$("#log-find-close").addEventListener("click", logFindClose);
$("#log-q").addEventListener("input", logFindRun);
$("#log-case").addEventListener("click", (e) => { const b = e.currentTarget; b.setAttribute("aria-pressed", b.getAttribute("aria-pressed") !== "true"); logFindRun(); });
$("#log-re").addEventListener("click", (e) => { const b = e.currentTarget; b.setAttribute("aria-pressed", b.getAttribute("aria-pressed") !== "true"); logFindRun(); });
$("#log-next").addEventListener("click", () => logFindStep(1));
$("#log-prev").addEventListener("click", () => logFindStep(-1));
$("#log-q").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); logFindStep(e.shiftKey ? -1 : 1); }
  else if (e.key === "Escape") { e.preventDefault(); logFindClose(); }
});
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f" && nav.active === "log") {
    e.preventDefault(); logFindOpen();
  }
});
$("#log-bottom").addEventListener("click", () => { const o = $("#log-output"); o.scrollTop = o.scrollHeight; });
// auto refresh, only while the page is visible (on phones also: not while a view covers the list)
setInterval(() => {
  if (document.visibilityState === "visible" && (WIDE.matches || !nav.active || nav.active === "dash")
      && !Object.keys(state.busy).length) loadProjects();
}, REFRESH_MS);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") loadProjects();
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

nav.apply();
loadProjects();
