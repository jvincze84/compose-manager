"use strict";
// App layout: which view the main pane shows (project page / editor / log / shell), the switcher
// bar above it, and the "back" button. Views stay alive while another one is shown; only their own
// close button (or "back") ends them. Loaded first; uses the other files' globals at call time only.

const WIDE = window.matchMedia("(min-width: 900px)");
const VIEWS = { dash: "dashboard", editor: "editor", log: "logview", term: "termview" };  // view -> element id

const nav = {
  active: null,      // view on top, null = the project page
  recent: [null],    // shown views, the latest last: closing one returns to the one before
  detail: sessionStorage.getItem("detail") === "1",  // phones: project page (true) or list
  popping: false,    // our own history.back() is on its way

  isOpen: (kind) => !document.getElementById(VIEWS[kind]).classList.contains("hidden"),

  // show an (already un-hidden) view, or the project page (null)
  open(kind) {
    this.recent = [...this.recent.filter((k) => k !== kind), kind];
    this.active = kind;
    this.apply();
  },
  home(detail) {
    this.detail = detail;
    sessionStorage.setItem("detail", detail ? "1" : "");
    this.open(null);
  },
  // the view was closed (its element is hidden again)
  closed(kind) {
    this.recent = this.recent.filter((k) => k !== kind);
    if (this.active === kind) this.active = this.recent[this.recent.length - 1] ?? null;
    this.apply();
  },

  apply() {
    for (const [kind, id] of Object.entries(VIEWS)) {
      const el = document.getElementById(id);
      el.classList.toggle("behind", this.active !== kind);
      el.setAttribute("aria-hidden", String(this.active !== kind || !this.isOpen(kind)));
    }
    document.getElementById("projects").classList.toggle("behind", !!this.active);
    document.body.classList.toggle("viewing", !!this.active);
    document.body.classList.toggle("detail", this.detail);
    this.renderBar();
    if (typeof execViewport === "function") execViewport();  // phones: size to the keyboard
    this.sync();
  },

  renderBar() {
    const bar = document.getElementById("viewbar");
    const open = Object.keys(VIEWS).filter(this.isOpen);
    bar.classList.toggle("hidden", !open.length);
    if (!open.length) { bar.innerHTML = ""; return; }
    const label = {
      dash: () => "📊 Dashboard", editor: () => "✎ Editor", log: () => `☰ Log: ${log.name}`, term: () => `>_ ${ex.container}`,
    };
    const tab = (kind, text, extra = "", close = true) => `<div class="vtab ${this.active === kind ? "active" : ""} ${extra}" data-key="${kind || "home"}">
      <button class="vn" role="tab" aria-selected="${this.active === kind}" data-view="${kind || ""}" title="${esc(text)}">${esc(text)}</button>
      ${close ? `<button class="vx" data-vclose="${kind}" title="Close" aria-label="Close ${esc(text)}">✕</button>` : ""}</div>`;
    const home = !WIDE.matches && !this.detail ? "☰ Projects" : state.selected || "☰ Projects";
    setHtml(bar, tab(null, home, "", false)
      + open.map((k) => tab(k, label[k](), k === "editor" && anyDirty() ? "dirty" : "")).join(""));
  },

  close(kind) {
    ({ dash: () => closeDash(), editor: () => closeEditor(), log: () => closeLogs(), term: () => closeExec() })[kind]();
  },

  // one step of the "back" button
  back() {
    if (this.active === "editor" && !WIDE.matches && ed.path && !document.getElementById("ed-tree").classList.contains("hidden")) {
      treeShow(false);  // on phones close the file list first
    } else if (this.active) this.close(this.active);
    else if (!WIDE.matches && this.detail) this.home(false);
  },

  // Keep one history entry above the start while there is something to go back from.
  sync() {
    if (this.popping) return;
    const want = !!this.active || (!WIDE.matches && this.detail);
    if (want && !history.state) history.pushState({ cm: true }, "");
    else if (!want && history.state?.cm) this.pop();
  },
  pop() {
    this.popping = true;
    history.back();
  },
};

// wide screens: the project list can be hidden to make room (phones show one screen at a time anyway)
function sideShow(on) {
  document.body.classList.toggle("side-closed", !on);
  localStorage.setItem("sideClosed", on ? "" : "1");
  const b = document.getElementById("side-toggle");
  b.textContent = on ? "«" : "»";
  b.title = on ? "Hide the project list" : "Show the project list";
  b.setAttribute("aria-expanded", String(on));
}
sideShow(!localStorage.getItem("sideClosed"));
document.getElementById("side-toggle").addEventListener("click", () => sideShow(document.body.classList.contains("side-closed")));

history.replaceState(null, "");  // left over from before a reload

window.addEventListener("popstate", () => {
  if (nav.popping) nav.popping = false;
  else if (document.getElementById("run").open) closeRun(true);
  else if (document.getElementById("snippets").open) closeSnippets(true);
  else if (document.getElementById("info").open) closeInfo(true);
  else nav.back();
  nav.sync();
});

document.getElementById("viewbar").addEventListener("click", (e) => {
  const x = e.target.closest("[data-vclose]");
  if (x) return nav.close(x.dataset.vclose);
  const b = e.target.closest("[data-view]");
  if (!b) return;
  nav.open(b.dataset.view || null);
  if (nav.active === "term" && WIDE.matches) ex.term?.focus();
});

WIDE.addEventListener("change", () => { nav.apply(); render(); });
