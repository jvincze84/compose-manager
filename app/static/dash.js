"use strict";
// Dashboard view (#dashboard): CPU / RAM of every compose project and container, and their totals.
// Uses the globals of app.js (state, esc, bar, resourceUse, useText, setHtml) and nav.js.

const dash = {
  sort: localStorage.getItem("dashSort") || "mem",  // mem | cpu | name
  closed: new Set(JSON.parse(localStorage.getItem("dashClosed") || "[]")),  // collapsed projects
};

function dashRows() {
  const by = (a, b) => (dash.sort === "name" ? 0 : b[dash.sort] - a[dash.sort]) || a.name.localeCompare(b.name);
  return Object.entries(state.stats.projects)
    .filter(([, st]) => st.running)
    .map(([name, st]) => ({ ...st, name, list: Object.entries(st.containers).map(([n, c]) => ({ ...c, name: n })).sort(by) }))
    .sort(by);
}

// value + bar (share of the host, as on the project page) + share of host / limits in figures
function dashCell(kind, item, containers) {
  const used = item[kind];
  const hostPct = kind === "cpu" ? cpuOfHost(used) : pctOf(used, state.stats.memTotal);
  const use = resourceUse(containers);
  const notes = [kind === "cpu" ? coresText(used) : `${fmtPct(hostPct)} of host`];
  for (const k of kind === "cpu" ? ["cpu"] : ["mem", "reserve"]) {
    const u = use[k];
    if (!u) continue;
    const over = k !== "reserve" && (k === "cpu" ? u.used / u.max : pctOf(u.used, u.max)) > 85;
    notes.push(over ? `<span class="over">⚠ ${useText(u, k)}</span>` : useText(u, k));
  }
  const label = kind === "cpu" ? "CPU" : "RAM";
  return `<div class="dcell"><div class="dmain"><strong><span class="lbl dk">${label}</span>${kind === "cpu" ? fmtPct(hostPct) : fmtBytes(used)}</strong>
    ${bar(hostPct)}</div>
    ${notes.map((n) => `<span class="muted">${n}</span>`).join("")}</div>`;
}

function dashTiles(rows) {
  const all = rows.flatMap((p) => p.list);
  const sum = (k) => rows.reduce((t, p) => t + p[k], 0);
  const cpu = sum("cpu"), mem = sum("mem"), memTotal = state.stats.memTotal;
  const use = resourceUse(all);
  const tile = (label, value, subs, extra = "") => `<div class="tile"><span class="lbl">${label}</span><strong>${value}</strong>${extra}
    ${subs.filter(Boolean).map((s) => `<span class="muted">${s}</span>`).join("")}</div>`;
  return `<div class="tiles">
    ${tile("Projects", `${rows.length}/${state.projects.length}`, ["running"])}
    ${tile("Containers", `${sum("running")}/${sum("total")}`, ["running"])}
    ${tile("CPU total", fmtPct(cpuOfHost(cpu)), [`of host · ${coresText(cpu)}`,
      use.cpu && useText(use.cpu, "cpu")], bar(cpuOfHost(cpu)))}
    ${tile("RAM total", fmtBytes(mem), [memTotal && `${fmtPct(pctOf(mem, memTotal))} of host (${fmtBytes(memTotal)})`,
      use.mem && useText(use.mem, "mem"), use.reserve && useText(use.reserve, "reserve")], bar(pctOf(mem, memTotal)))}
  </div>`;
}

function renderDash() {
  if (!nav.isOpen("dash")) return;
  const body = $("#dash-body");
  if (!state.stats) return setHtml(body, `<p class="muted center">Loading statistics…</p>`);
  const rows = dashRows();
  const cells = (item, containers) => dashCell("cpu", item, containers) + dashCell("mem", item, containers);
  $("#dash-all").textContent = rows.some((p) => !dash.closed.has(p.name)) ? "▴ Collapse all" : "▾ Expand all";
  const sorts = [["mem", "RAM"], ["cpu", "CPU"], ["name", "Name"]].map(([k, label]) =>
    `<button class="small-btn" data-sort="${k}" aria-pressed="${dash.sort === k}">${label}</button>`).join("");
  setHtml(body, `<div class="summary" data-key="tiles">${dashTiles(rows)}</div>
    <div class="dash-sort" data-key="sort"><span class="lbl">Sort by</span>${sorts}</div>
    ${rows.map((p) => {
      const open = !dash.closed.has(p.name), n = esc(p.name);
      return `<div class="drow proj" data-key="p:${n}">
        <div class="dname"><button class="dtoggle" data-toggle="${n}" aria-expanded="${open}" aria-label="Containers of ${n}">${open ? "▾" : "▸"}</button>
          <button class="dopen" data-project="${n}" title="Open the project">${n}</button>
          <span class="muted">${p.running}/${p.total}</span></div>
        ${cells(p, p.list)}
      </div>` + (open ? p.list.map((c) => `<div class="drow ctr" data-key="c:${n}/${esc(c.name)}">
        <div class="dname" title="${esc(c.name)}">${esc(c.service || c.name)}${p.list.filter((x) => x.service === c.service).length > 1 ? ` <span class="muted">${esc(c.name)}</span>` : ""}</div>
        ${cells(c, [c])}
      </div>`).join("") : "");
    }).join("") || `<p class="muted center" data-key="none">No running containers.</p>`}`);
}

function openDash() {
  $("#dashboard").classList.remove("hidden");
  nav.open("dash");
  renderDash();
  loadStats();
}

function closeDash() {
  $("#dashboard").classList.add("hidden");
  nav.closed("dash");
}

function dashClosedChanged() {
  localStorage.setItem("dashClosed", JSON.stringify([...dash.closed]));
  renderDash();
}

$("#open-dash").addEventListener("click", openDash);
$("#dash-close").addEventListener("click", closeDash);
$("#dash-all").addEventListener("click", () => {
  const names = dashRows().map((p) => p.name);
  dash.closed = new Set(names.some((n) => !dash.closed.has(n)) ? names : []);
  dashClosedChanged();
});
$("#dash-body").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.sort) {
    dash.sort = b.dataset.sort;
    localStorage.setItem("dashSort", dash.sort);
    renderDash();
  } else if (b.dataset.toggle) {
    if (!dash.closed.delete(b.dataset.toggle)) dash.closed.add(b.dataset.toggle);
    dashClosedChanged();
  } else if (b.dataset.project) selectProject(b.dataset.project);
});
