"use strict";
// Container info card (#info): the interesting parts of `docker inspect`, opened by the container name.
// Environment values are masked until asked for (they usually hold passwords).
// Uses the globals of app.js ($, api, esc, fmtBytes, fmtCpus) and nav.js.

const info = { data: null, reveal: false, token: 0 };

const infoTime = (t) => (t && !t.startsWith("0001") ? new Date(t).toLocaleString(undefined) : "");
const infoCmd = (a) => (Array.isArray(a) ? a.join(" ") : a || "");

// [[label, value]] -> <dl>; rows without a value are left out
function infoList(rows) {
  const shown = rows.filter(([, v]) => v !== undefined && v !== null && v !== "");
  return shown.length ? `<dl>${shown.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : "";
}
const infoSection = (title, html) => (html ? `<h3>${title}</h3>${html}` : "");

function infoEnv(env) {
  return (env || []).map((e) => {
    const i = e.indexOf("=");
    return i < 0 ? [e, ""] : [e.slice(0, i), info.reveal || i === e.length - 1 ? e.slice(i + 1) : "••••••"];
  }).sort((a, b) => a[0].localeCompare(b[0]));
}

function infoHtml(d) {
  const c = d.Config || {}, h = d.HostConfig || {}, s = d.State || {}, n = d.NetworkSettings || {};
  const health = s.Health, lastCheck = health?.Log?.[health.Log.length - 1];
  const env = infoEnv(c.Env);
  const ports = Object.entries(n.Ports || {}).map(([p, to]) =>
    [p, to?.length ? to.map((x) => `${x.HostIp || "*"}:${x.HostPort}`).join(", ") : "not published"]);
  const cpus = h.NanoCpus ? h.NanoCpus / 1e9 : h.CpuQuota > 0 ? h.CpuQuota / (h.CpuPeriod || 100000) : 0;
  const raw = info.reveal ? d : { ...d, Config: { ...c, Env: (c.Env || []).map((e) => e.replace(/=.+/s, "=••••••")) } };
  return infoSection("🐋 Container", infoList([
    ["Name", (d.Name || "").replace(/^\//, "")], ["ID", (d.Id || "").slice(0, 12)], ["Image", c.Image], ["Image ID", (d.Image || "").replace("sha256:", "").slice(0, 12)],
    ["Created", infoTime(d.Created)], ["Command", infoCmd(c.Cmd)], ["Entrypoint", infoCmd(c.Entrypoint)],
    ["Working dir", c.WorkingDir], ["User", c.User], ["Hostname", c.Hostname],
  ])) + infoSection("ℹ️ State", infoList([
    ["Status", s.Status], ["Started", infoTime(s.StartedAt)], ["Finished", s.Running ? "" : infoTime(s.FinishedAt)],
    ["Exit code", s.Running ? "" : s.ExitCode], ["Error", s.Error], ["OOM killed", s.OOMKilled ? "yes" : ""],
    ["Restarts", d.RestartCount], ["Restart policy", h.RestartPolicy?.Name],
    ["Health", health?.Status], ["Health test", infoCmd(c.Healthcheck?.Test)],
    ["Last check", lastCheck ? `exit ${lastCheck.ExitCode}: ${lastCheck.Output.trim().slice(-500)}` : ""],
  ])) + infoSection("🌐 Networks", Object.entries(n.Networks || {}).map(([name, net]) => infoList([
    ["Network", name], ["IP", net.IPAddress], ["IPv6", net.GlobalIPv6Address], ["Gateway", net.Gateway],
    ["Aliases", (net.Aliases || []).join(", ")], ["MAC", net.MacAddress],
  ])).join("") || infoList([["Mode", h.NetworkMode]])) + infoSection("🔗 Ports", infoList(ports))
    + infoSection("💾 Mounts", infoList((d.Mounts || []).map((m) =>
      [m.Destination, `${m.Type === "volume" ? m.Name : m.Source || m.Type}${m.RW ? "" : " (read-only)"}`])))
    + infoSection("🛠️ Resources", infoList([
      ["CPU limit", cpus ? fmtCpus(cpus) : ""], ["CPU set", h.CpusetCpus], ["Memory limit", h.Memory ? fmtBytes(h.Memory) : ""],
      ["Memory reservation", h.MemoryReservation ? fmtBytes(h.MemoryReservation) : ""], ["Privileged", h.Privileged ? "yes" : ""],
      ["Capabilities added", (h.CapAdd || []).join(", ")], ["Devices", (h.Devices || []).map((x) => x.PathOnHost).join(", ")],
    ]))
    + (env.length ? `<h3 class="info-env">⚙️ Environment <button class="small-btn" data-info="reveal" aria-pressed="${info.reveal}">${info.reveal ? "Hide values" : "Show values"}</button></h3>${infoList(env.map(([k, v]) => [k, v || " "]))}` : "")
    + infoSection("🏷️ Labels", infoList(Object.entries(c.Labels || {}).sort((a, b) => a[0].localeCompare(b[0]))))
    + `<details class="info-raw"><summary>Raw docker inspect <button class="small-btn" data-info="copy" title="Copy to clipboard (as shown: hidden environment values stay masked)" aria-label="Copy to clipboard">📋</button></summary><pre>${esc(JSON.stringify(raw, null, 2))}</pre></details>`;
}

// execCommand works on plain HTTP too (and inside a modal dialog); the listener supplies the text
function infoCopy(btn) {
  const text = $("#info-body .info-raw pre").textContent;
  const done = (ok) => {
    btn.textContent = ok ? "✓ Copied" : "Copy failed";
    setTimeout(() => { btn.textContent = "📋"; }, 1500);
  };
  const supply = (e) => { e.preventDefault(); e.clipboardData.setData("text/plain", text); };
  document.addEventListener("copy", supply);
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  document.removeEventListener("copy", supply);
  if (ok || !navigator.clipboard?.writeText) return done(ok);
  navigator.clipboard.writeText(text).then(() => done(true), () => done(false));
}

function infoRender() {
  const body = $("#info-body"), open = !!body.querySelector(".info-raw")?.open, top = $("#info").scrollTop;
  body.innerHTML = infoHtml(info.data);
  body.querySelector(".info-raw").open = open;
  $("#info").scrollTop = top;
}

async function openInfo(project, container) {
  const token = ++info.token;
  Object.assign(info, { data: null, reveal: false });
  $("#info-title").textContent = container;
  $("#info-project").textContent = project;
  $("#info-body").innerHTML = `<p class="muted">Loading…</p>`;
  $("#info").showModal();
  $("#info").scrollTop = 0;
  history.pushState({ info: true }, "");
  try {
    const d = await api(`api/projects/${encodeURIComponent(project)}/containers/${encodeURIComponent(container)}/inspect`);
    if (token !== info.token) return;
    info.data = d;
    infoRender();
  } catch (e) {
    if (token === info.token) $("#info-body").innerHTML = `<p class="muted">Error: ${esc(e.message)}</p>`;
  }
}

function closeInfo(keepHistory = false) {
  info.token++;
  info.data = null;
  $("#info").close();
  $("#info-body").innerHTML = "";  // no secrets left in the page
  if (!keepHistory && history.state?.info) nav.pop();
}

$("#info-close").addEventListener("click", () => closeInfo());
$("#info").addEventListener("cancel", (e) => { e.preventDefault(); closeInfo(); });  // Esc
$("#info").addEventListener("click", (e) => {
  if (e.target === e.currentTarget) return closeInfo();  // backdrop
  const copy = e.target.closest("[data-info=copy]");
  if (copy) {
    e.preventDefault();  // inside <summary>: don't open / close the block
    return infoCopy(copy);
  }
  if (e.target.closest("[data-info=reveal]") && info.data) {
    info.reveal = !info.reveal;
    infoRender();
  }
});
