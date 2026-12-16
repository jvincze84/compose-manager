"use strict";
// Snippets: commands of COMPOSE_DIR/snippets.yaml offered on the matching containers (⚡).
// Run = `sh -c` in the container, output on the card; >_ = typed into a shell, not started.
// Uses the globals of app.js, files.js (jsonPost, openFileEditor, edOpen) and exec.js (openExec).

const snip = { project: null, container: null, list: [] };

function openSnippets(project, container) {
  const services = state.services[project];
  const s = Array.isArray(services) && services.find((x) => x.name === container);
  if (!s) return;
  Object.assign(snip, { project, container, list: s.snippets || [] });
  $("#snip-ctr").textContent = container;
  $("#snip-error").textContent = s.snippetsError ? `snippets.yaml:\n${s.snippetsError}` : "";
  $("#snip-error").classList.toggle("hidden", !s.snippetsError);
  $("#snip-list").innerHTML = snip.list.map((x, i) => `<div class="snip">
      <div class="snip-row">
        <strong>${esc(x.name)}${x.user ? ` <span class="muted">(${esc(x.user)})</span>` : ""}</strong>
        <button class="small-btn snip-run" data-snip="run" data-i="${i}" title="Run it and show the output on the card">▶ Run</button>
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

async function runSnippet(project, container, s) {
  if (s.confirm && !confirm(`Run "${s.name}" in ${container}?`)) return;
  const title = `${container}: ${s.name}`;
  const out = { ok: true, running: true, title: `${title}…`, text: "" };
  state.busyCtr[container] = "snippet";
  state.output[project] = out;
  render();
  showOutput(project);
  try {
    const r = await api(`api/projects/${encodeURIComponent(project)}/containers/${encodeURIComponent(container)}/snippet`,
      jsonPost({ id: s.id }));
    const verdict = r.timedOut ? `timed out (${s.timeout} s)` : r.ok ? "done" : `exit code ${r.code}`;
    Object.assign(out, { ok: r.ok, title: `${title}: ${verdict}`,
      text: (r.output || "(no output)") + (r.truncated ? "\n… output truncated" : "") });
    toast(out.title, !r.ok);
  } catch (e) {
    Object.assign(out, { ok: false, title: `${title}: error`, text: e.message });
    toast(out.title, true);
  } finally {
    out.running = false;
    delete state.busyCtr[container];
    // show it even if the box was closed meanwhile, but don't take it from a running Pull
    if (!state.output[project]?.running) state.output[project] = out;
    render();
    loadProjects();  // the list of snippets may have changed, too
  }
}

$("#snip-list").addEventListener("click", (e) => {
  const b = e.target.closest("[data-snip]");
  if (!b) return;
  const { project, container } = snip;
  const s = snip.list[+b.dataset.i];
  if (b.dataset.snip === "run") {
    closeSnippets();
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
