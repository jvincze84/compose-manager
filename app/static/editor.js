"use strict";
// Tiny dependency-free code editor: <textarea> over a highlighted <pre> + line numbers.
// Highlighting for YAML, JSON, .env, HAProxy, INI, configs, shell, BIND named.conf and zone files;
// search / replace (marks painted in a layer under the text); YAML-friendly editing:
// auto-indent, list continuation, Tab / Shift+Tab block indent, Ctrl+/ comment,
// Backspace removes one indent unit, TAB characters are flagged in YAML.
// Selecting a word highlights its occurrences; multi-edit (Ctrl+Shift+L / multiEdit())
// then edits all of them at once. Ctrl+Alt+arrows: column (block) selection, edits every line.

const CodeEditor = (() => {
  const INDENT = "  ";
  const escH = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const span = (cls, s) => (s ? `<span class="t-${cls}">${escH(s)}</span>` : "");

  // highlight ${VAR}, ${VAR:-default}, $VAR in (not yet escaped) text
  function withVars(cls, s) {
    let out = "", last = 0;
    const re = /\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*/g;
    let m;
    while ((m = re.exec(s))) {
      out += span(cls, s.slice(last, m.index)) + span("var", m[0]);
      last = m.index + m[0].length;
    }
    return out + span(cls, s.slice(last));
  }

  // position of the first " #" outside quotes (or a # at line start)
  function commentStart(s) {
    let q = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { if (c === q && s[i - 1] !== "\\") q = null; continue; }
      if (c === '"' || c === "'") { if (i === 0 || /[\s:[{,-]/.test(s[i - 1])) q = c; continue; }
      if (c === "#" && (i === 0 || /\s/.test(s[i - 1]))) return i;
    }
    return -1;
  }

  // YAML scalar / flow value
  function yamlValue(v) {
    if (!v) return "";
    const lead = v.match(/^\s*/)[0];
    const body = v.slice(lead.length);
    const trail = body.match(/\s*$/)[0];
    const core = body.slice(0, body.length - trail.length);
    let h;
    if (/^(["']).*\1$/.test(core)) h = withVars("str", core);
    else if (/^[|>][-+0-9]*$/.test(core)) h = span("punct", core);
    else if (/^[-+]?(\d[\d_]*(\.\d*)?([eE][-+]?\d+)?|0x[\da-fA-F]+|0o[0-7]+|\.inf|\.nan)$/.test(core)) h = span("num", core);
    else if (/^(true|false|yes|no|on|off|True|False|TRUE|FALSE|null|Null|NULL|~)$/.test(core)) h = span("bool", core);
    else if (/^[&*][^\s]+$/.test(core)) h = span("anchor", core);
    else if (/^!/.test(core)) {
      const [, tag, rest] = core.match(/^(!\S*)(.*)$/);
      h = span("tag", tag) + yamlValue(rest);
    } else if (/^[[{]/.test(core)) {
      h = core.split(/([[\]{},])/).map((p) => (/^[[\]{},]$/.test(p) ? span("punct", p) : /^\s*$/.test(p) ? escH(p) : yamlValue(p))).join("");
    } else h = withVars("plain", core);
    return escH(lead) + h + escH(trail);
  }

  function markTabs(s) {
    const m = s.match(/^[ \t]*/)[0];
    if (!m.includes("\t")) return escH(m);
    return m.replace(/\t/g, "\u0001").split("").map((c) => (c === "\u0001" ? '<span class="t-tab">\t</span>' : c)).join("");
  }

  function highlightYaml(text) {
    const lines = text.split("\n");
    let block = -1; // indent of the block scalar (| or >) parent, -1 = none
    return lines.map((line) => {
      const indent = line.match(/^[ \t]*/)[0].length;
      if (block >= 0) {
        if (!line.trim() || indent > block) return escH(line.slice(0, indent)) + span("str", line.slice(indent));
        block = -1;
      }
      const ci = commentStart(line);
      const code = ci >= 0 ? line.slice(0, ci) : line;
      const comment = ci >= 0 ? line.slice(ci) : "";
      let rest = code.slice(indent);
      let h = markTabs(line);
      if (/^(---|\.\.\.)\s*$/.test(rest)) return h + span("doc", rest) + span("comment", comment);
      // list item(s): "- " / "- - "
      let m, dashed = false;
      while ((m = rest.match(/^-(\s+|$)/))) {
        h += span("dash", "-") + escH(m[1]);
        rest = rest.slice(m[0].length);
        dashed = true;
      }
      // environment list: "- KEY=value"
      if (dashed && (m = rest.match(/^([A-Za-z_][A-Za-z0-9_.]*)(=)(.*)$/))) {
        return h + span("key", m[1]) + span("punct", m[2]) + withVars("str", m[3]) + span("comment", comment);
      }
      // key: value
      m = rest.match(/^("(?:[^"\\]|\\.)*"|'[^']*'|[^\s"'#][^#]*?)(\s*)(:)(\s|$)/);
      if (m && !/^[[{]/.test(rest)) {
        const key = m[1];
        h += span(key === "<<" ? "anchor" : "key", key) + escH(m[2]) + span("punct", ":");
        const val = rest.slice(m[0].length - m[4].length);
        if (/^\s*[|>][-+0-9]*\s*$/.test(val)) block = indent;
        h += yamlValue(val);
      } else {
        if (/^\s*[|>][-+0-9]*\s*$/.test(rest)) block = indent;
        h += yamlValue(rest);
      }
      return h + span("comment", comment);
    }).join("\n");
  }

  function highlightEnv(text) {
    return text.split("\n").map((line) => {
      if (/^\s*#/.test(line)) return span("comment", line);
      // KEY=value, also with an array index: KEY[0]=value (e.g. PROXY_ROUTES[0]="a=b")
      const m = line.match(/^(\s*)(export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)(\[[^\]\s]*\])?(\s*=)(.*)$/);
      if (!m) return line.trim() ? span("err", line) : escH(line);
      let val = m[6], comment = "";
      if (!/^\s*["']/.test(val)) {
        const ci = val.search(/\s#/);
        if (ci >= 0) { comment = val.slice(ci); val = val.slice(0, ci); }
      }
      const index = m[4] ? span("punct", "[") + span("num", m[4].slice(1, -1)) + span("punct", "]") : "";
      return escH(m[1]) + span("kw", m[2] || "") + span("key", m[3]) + index + span("punct", m[5]) +
        withVars("str", val) + span("comment", comment);
    }).join("\n");
  }

  // JSON: token based
  function highlightJson(text) {
    const re = /("(?:[^"\\\n]|\\.)*"?)(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)|\b(true|false|null)\b|([{}[\],:])/g;
    let out = "", last = 0, m;
    while ((m = re.exec(text))) {
      out += escH(text.slice(last, m.index));
      if (m[1]) out += m[2] ? span("key", m[1]) + span("punct", m[2]) : withVars("str", m[1]);
      else if (m[3]) out += span("num", m[3]);
      else if (m[4]) out += span("bool", m[4]);
      else out += span("punct", m[5]);
      last = re.lastIndex;
    }
    return out + escH(text.slice(last));
  }

  // the "rest" of a line: quoted strings, variables, numbers, keywords
  const SH_KW = new Set("if then else elif fi for while until do done case esac in function return local export exit set unset source shift break continue".split(" "));
  const HA_KW = new Set(["if", "unless", "or", "!"]);
  function words(s, kw) {
    const re = /("(?:[^"\\]|\\.)*"?|'[^']*'?)|(\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|%\[[^\]]*\]?)|(\b\d+(?:\.\d+)*(?:ms|us|s|m|h|d|k|K|M|G|%)?\b)|([A-Za-z_!][\w.-]*)/g;
    let out = "", last = 0, m;
    while ((m = re.exec(s))) {
      out += escH(s.slice(last, m.index));
      if (m[1]) out += withVars("str", m[1]);
      else if (m[2]) out += span("var", m[2]);
      else if (m[3]) out += span("num", m[3]);
      else out += kw && kw.has(m[4]) ? span("kw", m[4]) : escH(m[4]);
      last = re.lastIndex;
    }
    return out + escH(s.slice(last));
  }

  const HA_SECTIONS = /^(global|defaults|frontend|backend|listen|resolvers|peers|userlist|mailers|program|http-errors|ring|cache|crt-store|traces)\b/;

  // haproxy / ini / conf / sh: line based "key + rest" highlighting
  function highlightConf(text, mode) {
    return text.split("\n").map((line) => {
      const ind = line.match(/^[ \t]*/)[0];
      const body = line.slice(ind.length);
      if (!body) return escH(line);
      if (body[0] === "#" || (mode === "ini" && body[0] === ";")) return escH(ind) + span("comment", body);
      const ci = commentStart(body);
      const code = ci >= 0 ? body.slice(0, ci) : body;
      const comment = ci >= 0 ? body.slice(ci) : "";
      let h;
      let m;
      if (mode === "haproxy" && !ind && (m = code.match(HA_SECTIONS))) {
        h = span("section", m[0]) + span("str", code.slice(m[0].length));
      } else if ((mode === "ini" || mode === "conf") && (m = code.match(/^(\[[^\]]*\]?)(.*)$/))) {
        h = span("section", m[1]) + escH(m[2]);
      } else if ((mode === "ini" || mode === "conf") && (m = code.match(/^([\w.\-/@ ]*?[\w.\-/@])(\s*[=:]\s?)(.*)$/))) {
        h = span("key", m[1]) + span("punct", m[2]) + words(m[3]);
      } else if (mode === "sh") {
        h = (m = code.match(/^([A-Za-z_][A-Za-z0-9_]*)(=)(.*)$/))
          ? span("key", m[1]) + span("punct", m[2]) + words(m[3], SH_KW)
          : words(code, SH_KW);
      } else if ((m = code.match(/^([^\s{};]+)(.*)$/))) {
        // first word = directive (haproxy, nginx, Dockerfile, Caddyfile, ...)
        h = span("key", m[1]) + words(m[2], mode === "haproxy" ? HA_KW : null);
      } else h = words(code);
      return escH(ind) + h + span("comment", comment);
    }).join("\n");
  }

  // BIND named.conf: C-like blocks, // # /* */ comments; the first word of a statement is the key
  const BIND_TOP = new Set(("acl controls dlz dnssec-policy dyndb http include key key-store logging managed-keys " +
    "masters primaries options parental-agents plugin server statistics-channels template tls " +
    "trust-anchors trusted-keys view zone").split(" "));
  const BIND_VAL = new Set("yes no true false none any localhost localnets auto default primary secondary master slave hint forward stub static-stub mirror redirect delegation-only in IN".split(" "));
  function highlightBind(text) {
    const re = /(\/\*[\s\S]*?(?:\*\/|$))|(\/\/[^\n]*|#[^\n]*)|("(?:[^"\\\n]|\\.)*"?)|([{};!])|([0-9A-Fa-f:.]*\d[0-9A-Fa-f:.]*(?:\/\d+)?(?![\w-]))|([A-Za-z_][\w.-]*)/g;
    let out = "", last = 0, stmt = true, depth = 0, m;
    while ((m = re.exec(text))) {
      out += escH(text.slice(last, m.index));
      if (m[1] || m[2]) out += span("comment", m[0]);
      else if (m[3]) { out += span("str", m[3]); stmt = false; }
      else if (m[4]) {
        out += span("punct", m[4]);
        if (m[4] === "{") depth++;
        else if (m[4] === "}") depth = Math.max(0, depth - 1);
        if (m[4] !== "!") stmt = true;
      } else if (m[5]) { out += span("num", m[5]); stmt = false; }
      else {
        const w = m[6];
        out += stmt ? span(depth === 0 && BIND_TOP.has(w) ? "section" : "key", w)
          : BIND_VAL.has(w) ? span("bool", w) : escH(w);
        stmt = false;
      }
      last = re.lastIndex;
    }
    return out + escH(text.slice(last));
  }

  // DNS zone file (BIND): $TTL / $ORIGIN, owner, TTL, class, type, rdata; ";" comments; ( ) spans lines
  const ZONE_TYPES = new Set(("A AAAA AFSDB APL CAA CDNSKEY CDS CERT CNAME CSYNC DHCID DLV DNAME DNSKEY DS EUI48 EUI64 " +
    "HINFO HIP HTTPS IPSECKEY KEY KX LOC MX NAPTR NS NSEC NSEC3 NSEC3PARAM OPENPGPKEY PTR RP RRSIG SIG SMIMEA SOA " +
    "SPF SRV SSHFP SVCB TA TKEY TLSA TSIG TXT URI ZONEMD").split(" "));
  function zoneComment(s) {
    let q = false;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "\\") { i++; continue; }
      if (s[i] === '"') q = !q;
      else if (s[i] === ";" && !q) return i;
    }
    return -1;
  }
  function highlightZone(text) {
    let paren = 0;
    return text.split("\n").map((line) => {
      const ci = zoneComment(line);
      const code = ci >= 0 ? line.slice(0, ci) : line;
      const comment = ci >= 0 ? line.slice(ci) : "";
      const re = /"(?:[^"\\]|\\.)*"?|[()]|[^\s()"]+/g;
      let out = "", last = 0, i = 0, typed = paren > 0, directive = false, m;
      while ((m = re.exec(code))) {
        const t = m[0];
        out += escH(code.slice(last, m.index));
        last = re.lastIndex;
        const first = i++ === 0;
        if (t === "(" || t === ")") { paren = Math.max(0, paren + (t === "(" ? 1 : -1)); out += span("punct", t); continue; }
        if (t[0] === '"') { out += span("str", t); continue; }
        if (first && m.index === 0 && !typed) {
          if (t[0] === "$") { directive = true; out += span("kw", t); continue; }
          out += span("key", t);                                    // owner name
          continue;
        }
        if (directive) out += /^\d+[smhdw]?$/i.test(t) ? span("num", t) : escH(t);
        else if (!typed && /^(\d+[smhdw]?)+$/i.test(t)) out += span("num", t);   // TTL
        else if (!typed && /^(IN|CH|HS|CS|ANY)$/i.test(t)) out += span("kw", t);
        else if (!typed && (ZONE_TYPES.has(t.toUpperCase()) || /^TYPE\d+$/i.test(t))) { typed = true; out += span("section", t); }
        else if ((/^[\d.:]+$/.test(t) && /\d/.test(t)) || /^(\d+[smhdw])+$/i.test(t)) out += span("num", t);
        else out += escH(t);
      }
      return out + escH(code.slice(last)) + span("comment", comment);
    }).join("\n");
  }

  const HIGHLIGHT = {
    yaml: highlightYaml, env: highlightEnv, json: highlightJson,
    haproxy: (t) => highlightConf(t, "haproxy"), ini: (t) => highlightConf(t, "ini"),
    conf: (t) => highlightConf(t, "conf"), sh: (t) => highlightConf(t, "sh"),
    bind: highlightBind, zone: highlightZone,
    plain: (t) => escH(t),
  };
  const MODES = {
    yaml: "YAML", json: "JSON", env: ".env", haproxy: "HAProxy", ini: "INI / TOML", conf: "Config", sh: "Shell",
    bind: "BIND named.conf", zone: "DNS zone", plain: "Plain text",
  };
  // line comment for Ctrl+/ (none = no comments)
  const LINE_COMMENT = { json: "", bind: "//", zone: ";" };

  // file name -> mode
  function modeFor(name) {
    const n = name.toLowerCase();
    const ext = n.includes(".", 1) ? n.slice(n.lastIndexOf(".") + 1) : "";
    if (ext === "yaml" || ext === "yml") return "yaml";
    if (ext === "json") return "json";
    if (n.startsWith(".env") || ext === "env") return "env";
    if (n.includes("haproxy") && /^(cfg|conf)$/.test(ext)) return "haproxy";
    if (/^(named|rndc|bind)\.conf/.test(n) || /\.named\.conf$/.test(n) || n === "named.options") return "bind";
    if (/^(zone|db|rev)$/.test(ext) || /^db\.[^.]/.test(n)) return "zone";   // db.example.com, example.com.zone
    if (/^(ini|toml|cfg|cnf|properties|service|timer|socket|mount|desktop)$/.test(ext)) return "ini";
    if (/^(sh|bash|zsh|cmd|bat)$/.test(ext)) return "sh";
    if (ext === "conf" || n === "caddyfile" || n === "dockerfile" || n === "makefile" || n === "crontab") return "conf";
    return "plain";
  }

  // detect the indent: TAB, or the most common space step (2 / 4)
  function detectIndent(text, mode) {
    const lines = text.split("\n").filter((l) => /^[ \t]+\S/.test(l));
    const tabs = lines.filter((l) => l[0] === "\t").length;
    if (mode !== "yaml" && tabs > lines.length / 2) return "\t";
    const counts = { 2: 0, 4: 0 };
    let prev = 0;
    for (const l of text.split("\n")) {
      if (!l.trim()) continue;
      const n = l.match(/^ */)[0].length;
      const d = Math.abs(n - prev);
      if (d === 2 || d === 4) counts[d]++;
      prev = n;
    }
    if (counts[2] || counts[4]) return counts[4] > counts[2] * 2 ? "    " : "  ";
    return mode === "yaml" || mode === "json" ? "  " : "    ";
  }

  function create(root, ta) {
    const gutter = root.querySelector(".code-gutter");
    const pre = root.querySelector(".code-hl");
    const marks = root.querySelector(".code-marks");  // search matches, painted under the text
    const ed = { mode: "yaml", indent: INDENT, errLine: 0, onCursor: null, onSearch: null, onSelMatches: null,
      onMulti: null, readOnly: false };
    // search: re = global RegExp (null = closed), matches = [[start, end]], cur = index of the current one
    const find = { re: null, regex: false, matches: [], cur: -1, from: 0, capped: false };
    const MAX_MATCHES = 10000;
    // occurrences of the selected word (painted like search matches while no search is open)
    const sel = { text: "", whole: false, matches: [], raf: 0 };
    // multi-edit: the occurrences as ranges [[start, end]] (sorted), edited together;
    // text = the value we expect (anything else changing it ends the mode)
    const multi = { on: false, ranges: [], primary: 0, text: "", syncing: false, composing: false };
    let raf = 0;

    function paint() {
      raf = 0;
      if (multi.on && !multi.composing && !multi.syncing && ta.value !== multi.text) multiStop(false);  // e.g. file loaded
      if (col.on && !col.busy && ta.value !== col.text) colStop(false);
      const text = ta.value;
      pre.innerHTML = (text.length > 300000 ? escH(text) : (HIGHLIGHT[ed.mode] || HIGHLIGHT.plain)(text)) + "\n ";
      const lines = text.split("\n");
      let g = "";
      for (let i = 0; i < lines.length; i++) {
        const cls = i + 1 === ed.errLine ? "err" : ed.mode === "yaml" && /^ *\t/.test(lines[i]) ? "warn" : "";
        g += `<div${cls ? ` class="${cls}"` : ""}>${i + 1}</div>`;
      }
      gutter.innerHTML = g;
      findAll();
      selFindAll();
      ed.onSelMatches?.(sel.matches.length > 1 ? sel.matches.length : 0);
      paintMarks();
      sync();
    }
    function sync() {
      const w = root.classList.contains("wrap") ? `${ta.clientWidth}px` : "";
      const tr = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
      pre.style.width = w;
      pre.style.transform = tr;
      marks.style.width = w;
      marks.style.transform = tr;
      gutter.style.transform = `translateY(${-ta.scrollTop}px)`;
    }
    const refresh = () => { if (!raf) raf = requestAnimationFrame(paint); };

    // ---- search
    function findAll() {
      find.matches = [];
      find.capped = false;
      if (!find.re) { find.cur = -1; return; }
      const text = ta.value, re = find.re;
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text))) {
        if (!m[0].length) { re.lastIndex++; continue; }  // skip empty matches (e.g. "^")
        if (find.matches.length >= MAX_MATCHES) { find.capped = true; break; }
        find.matches.push([m.index, m.index + m[0].length]);
      }
      // keep the current match near where it was (the text may have changed)
      const i = find.matches.findIndex(([s]) => s >= find.from);
      find.cur = find.matches.length ? (i < 0 ? 0 : i) : -1;
      ed.onSearch?.(searchInfo());
    }
    function paintMarks() {
      const search = !!find.re;
      const list = col.on ? colRows().rows.map((r) => [r.ls + r.s, r.ls + r.e])
        : multi.on ? multi.ranges : search ? find.matches : sel.matches.length > 1 ? sel.matches : [];
      if (!list.length) { marks.innerHTML = ""; return; }
      const text = ta.value;
      let h = "", last = 0;
      list.forEach(([s, e], i) => {
        const cls = col.on || multi.on ? "multi" : search ? (i === find.cur ? "cur" : "") : "sel";
        h += escH(text.slice(last, s)) + `<mark${cls ? ` class="${cls}"` : ""}>${escH(text.slice(s, e))}</mark>`;
        last = e;
      });
      marks.innerHTML = h + escH(text.slice(last)) + "\n ";
    }
    const searchInfo = () => ({
      active: !!find.re, count: find.matches.length, index: find.cur + 1, capped: find.capped,
    });
    // select the current match (without stealing the focus from the search box) and scroll to it
    function showCur() {
      if (find.cur < 0) return;
      const [s, e] = find.matches[find.cur];
      find.from = s;
      ta.setSelectionRange(s, e);
      paintMarks();
      const el = marks.querySelector("mark.cur");
      if (el) {
        const lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
        if (el.offsetTop < ta.scrollTop + lh || el.offsetTop + lh > ta.scrollTop + ta.clientHeight - lh) {
          ta.scrollTop = Math.max(0, el.offsetTop - ta.clientHeight / 3);
        }
        if (el.offsetLeft < ta.scrollLeft || el.offsetLeft + el.offsetWidth > ta.scrollLeft + ta.clientWidth) {
          ta.scrollLeft = Math.max(0, el.offsetLeft - ta.clientWidth / 3);
        }
      }
      sync();
      cursor();
      ed.onSearch?.(searchInfo());
    }

    // ---- selected word: highlight every occurrence
    const isWord = (c) => !!c && /[\p{L}\p{N}_]/u.test(c);
    function selFindAll() {
      sel.matches = [];
      const { text, whole } = sel;
      if (!text || find.re) return;
      const v = ta.value;
      for (let i = v.indexOf(text); i >= 0; i = v.indexOf(text, i + text.length)) {
        if (whole && (isWord(v[i - 1]) || isWord(v[i + text.length]))) continue;
        if (sel.matches.length >= MAX_MATCHES) break;
        sel.matches.push([i, i + text.length]);
      }
    }
    // a single-line selection without surrounding whitespace; a selected whole word
    // only matches whole words, a part of a word matches anywhere (case-sensitive)
    function selUpdate() {
      sel.raf = 0;
      const v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
      if (col.on) {    // the caret was moved / clicked elsewhere: end the column mode
        if (!col.busy && (a !== col.sa || b !== col.sb)) colStop();
        return;
      }
      if (multi.on) {  // moving into another occurrence switches to it, anywhere else ends the mode
        if (multi.syncing || multi.composing) return;
        const i = multi.ranges.findIndex(([s, e]) => s <= a && b <= e);
        if (i < 0) multiStop();
        else multi.primary = i;
        return;
      }
      let text = "", whole = false;
      if (b > a && b - a <= 200 && v.length <= 300000) {
        text = v.slice(a, b);
        if (text.includes("\n") || text !== text.trim()) text = "";
        else whole = isWord(text[0]) && isWord(text[text.length - 1]) && !isWord(v[a - 1]) && !isWord(v[b]);
      }
      if (text === sel.text && whole === sel.whole) return;
      sel.text = text;
      sel.whole = whole;
      selFindAll();
      if (!find.re) paintMarks();
      ed.onSelMatches?.(sel.matches.length > 1 ? sel.matches.length : 0);
    }
    const selSchedule = () => { if (!sel.raf) sel.raf = requestAnimationFrame(selUpdate); };

    // ---- multi-edit: typing / deleting in one occurrence changes all of them
    function multiStart() {
      if (ed.readOnly || find.re || sel.matches.length < 2) return false;
      const a = ta.selectionStart, b = ta.selectionEnd;
      const i = sel.matches.findIndex(([s, e]) => s <= a && b <= e);
      if (i < 0) return false;
      Object.assign(multi, { on: true, ranges: sel.matches.map((r) => [...r]), primary: i, text: ta.value });
      ta.focus();
      paintMarks();
      ed.onMulti?.(true, multi.ranges.length);
      return true;
    }
    function multiStop(repaint = true) {
      if (!multi.on) return;
      Object.assign(multi, { on: false, ranges: [], composing: false });
      sel.text = "";  // re-evaluate the selection highlight
      sel.matches = [];
      ed.onMulti?.(false, 0);
      if (repaint) { paintMarks(); selSchedule(); }
    }
    // put `word` into every range (one insertText = one undo step), caret at `caret` in the primary
    function multiApply(word, caret) {
      const rs = multi.ranges, v = ta.value;
      const spanS = rs[0][0], spanE = rs[rs.length - 1][1];
      const nr = [];
      let out = "", last = spanS, shift = 0;
      for (const [s, e] of rs) {
        out += v.slice(last, s) + word;
        nr.push([s + shift, s + shift + word.length]);
        shift += word.length - (e - s);
        last = e;
      }
      out += v.slice(last, spanE);
      const top = ta.scrollTop, left = ta.scrollLeft;
      const pos = nr[multi.primary][0] + Math.max(0, Math.min(caret, word.length));
      multi.syncing = true;
      try { replace(spanS, spanE, out, pos); } finally { multi.syncing = false; }
      ta.scrollTop = top; ta.scrollLeft = left;
      multi.ranges = nr;
      multi.text = ta.value;
      paintMarks();
      sync();
    }
    // the textarea changed natively (IME composition, non-cancelable input): if only the
    // primary occurrence changed, copy it to the others, otherwise end the mode
    function multiFromDiff() {
      const old = multi.text, v = ta.value, [s, e] = multi.ranges[multi.primary];
      const d = v.length - old.length;
      if (e + d < s || v.slice(0, s) !== old.slice(0, s) || v.slice(e + d) !== old.slice(e)) { multiStop(); return; }
      const word = v.slice(s, e + d);
      if (word.includes("\n")) { multiStop(); return; }
      multi.ranges = multi.ranges.map(([rs, re], i) => (i < multi.primary ? [rs, re] : i === multi.primary ? [s, e + d] : [rs + d, re + d]));
      // the primary already holds the new word; multiApply writes it into every range
      multiApply(word, ta.selectionEnd - s);
    }
    function onBeforeInput(e) {
      if (col.on) { if (!col.busy) colInput(e); return; }
      if (!multi.on || multi.syncing || multi.composing || e.inputType === "insertCompositionText") return;
      const t = e.inputType, [s, en] = multi.ranges[multi.primary];
      const a = ta.selectionStart, b = ta.selectionEnd;
      if (a < s || b > en) { multiStop(); return; }
      const word = ta.value.slice(s, en), i = a - s, j = b - s;
      let nw, caret;
      if (/^insert(Text|ReplacementText|FromPaste|FromDrop)$/.test(t)) {
        const data = e.data ?? e.dataTransfer?.getData("text/plain") ?? "";
        if (data.includes("\n")) { multiStop(); return; }
        nw = word.slice(0, i) + data + word.slice(j);
        caret = i + data.length;
      } else if (i < j && /^delete/.test(t)) {
        nw = word.slice(0, i) + word.slice(j);
        caret = i;
      } else if (t === "deleteContentBackward" || t === "deleteWordBackward" || t === "deleteSoftLineBackward") {
        if (!i) { e.preventDefault(); return; }  // would delete outside the occurrence
        const k = t === "deleteContentBackward" ? i - 1 : 0;
        nw = word.slice(0, k) + word.slice(i);
        caret = k;
      } else if (t === "deleteContentForward" || t === "deleteWordForward" || t === "deleteSoftLineForward") {
        if (i === word.length) { e.preventDefault(); return; }
        nw = word.slice(0, i) + (t === "deleteContentForward" ? word.slice(i + 1) : "");
        caret = i;
      } else { multiStop(); return; }               // line break, undo / redo, ...
      e.preventDefault();
      multiApply(nw, caret);
    }

    // ---- column (block) selection: Ctrl+Alt+arrows (or Alt+Shift+arrows) select a rectangle
    // = lines aLine..hLine x visual columns aCol..hCol (TAB = 4 columns, Infinity = line end);
    // typing, Backspace / Delete, paste and Tab then edit every line of it (one undo step).
    // sa / sb = the native selection we set (the head line's part): anything else ends the mode.
    const col = { on: false, aLine: 0, aCol: 0, hLine: 0, hCol: 0, text: "", sa: -1, sb: -1, busy: false };
    const TAB = 4;
    const vcol = (t, i) => {                       // visual column of char index i
      let c = 0;
      for (let k = 0; k < i && k < t.length; k++) c = t[k] === "\t" ? c + TAB - (c % TAB) : c + 1;
      return c;
    };
    const vidx = (t, c) => {                       // char index at visual column c (clamped)
      if (c === Infinity) return t.length;
      let v = 0, k = 0;
      for (; k < t.length && v < c; k++) v = t[k] === "\t" ? v + TAB - (v % TAB) : v + 1;
      return k;
    };
    // the rectangle's lines: { ls: line start, t: text, s / e: selected part (char index in t) }
    function colRows(v = ta.value) {
      const l1 = Math.min(col.aLine, col.hLine), l2 = Math.max(col.aLine, col.hLine);
      const c1 = Math.min(col.aCol, col.hCol), c2 = Math.max(col.aCol, col.hCol);
      let ls = 0;
      for (let i = 0; i < l1; i++) ls = v.indexOf("\n", ls) + 1;
      const rows = [];
      for (let l = l1; l <= l2; l++) {
        let le = v.indexOf("\n", ls);
        if (le < 0) le = v.length;
        const t = v.slice(ls, le);
        rows.push({ ls, t, s: vidx(t, c1), e: vidx(t, c2) });
        ls = le + 1;
      }
      return { l1, c1, c2, rows };
    }
    const colWidth = (rows) => Math.max(0, ...rows.map((r) => vcol(r.t, r.t.length)));
    function colStart() {
      if (ed.readOnly) return false;
      multiStop(false);
      const v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
      const back = ta.selectionDirection === "backward";
      const at = (p) => {
        const ls = v.lastIndexOf("\n", p - 1) + 1;
        return [v.slice(0, ls).split("\n").length - 1, vcol(v.slice(ls, p), p - ls)];
      };
      [col.aLine, col.aCol] = at(back ? b : a);
      [col.hLine, col.hCol] = at(back ? a : b);
      col.on = true;
      return true;
    }
    function colStop(repaint = true) {
      if (!col.on) return;
      col.on = false;
      sel.text = "";
      sel.matches = [];
      ed.onMulti?.(false, 0);
      if (repaint) { paintMarks(); selSchedule(); }
    }
    // after a move / edit: native selection = the head line's part, paint, scroll the head into view
    function colShow() {
      const v = ta.value, { l1, rows } = colRows(v);
      const i = col.hLine - l1, h = rows[i];
      const head = h.ls + vidx(h.t, col.hCol), other = h.ls + vidx(h.t, col.aCol);
      col.sa = Math.min(head, other);
      col.sb = Math.max(head, other);
      col.text = v;
      ta.setSelectionRange(col.sa, col.sb, head < other ? "backward" : "forward");
      paintMarks();
      const el = marks.querySelectorAll("mark")[i];
      if (el) {
        const lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
        if (el.offsetTop < ta.scrollTop) ta.scrollTop = el.offsetTop;
        else if (el.offsetTop + lh > ta.scrollTop + ta.clientHeight) ta.scrollTop = el.offsetTop + lh - ta.clientHeight;
        if (el.offsetLeft < ta.scrollLeft + 8) ta.scrollLeft = Math.max(0, el.offsetLeft - ta.clientWidth / 3);
        else if (el.offsetLeft + el.offsetWidth > ta.scrollLeft + ta.clientWidth - 8) {
          ta.scrollLeft = el.offsetLeft + el.offsetWidth - ta.clientWidth * 2 / 3;
        }
      }
      sync();
      cursor();
      ed.onMulti?.(true, rows.length, "column");
    }
    // Ctrl+Alt+arrow: move the head corner
    function colMove(key) {
      const v = ta.value, { rows } = colRows(v);
      const fin = (c) => (c === Infinity ? colWidth(rows) : c);
      if (key === "ArrowUp") col.hLine = Math.max(0, col.hLine - 1);
      else if (key === "ArrowDown") {
        let n = 0;
        for (let i = v.indexOf("\n"); i >= 0; i = v.indexOf("\n", i + 1)) n++;
        col.hLine = Math.min(n, col.hLine + 1);
      } else if (key === "ArrowLeft") {
        col.aCol = fin(col.aCol);
        col.hCol = Math.max(0, fin(col.hCol) - 1);
      } else {
        col.aCol = fin(col.aCol);
        col.hCol = Math.min(colWidth(rows), fin(col.hCol) + 1);
      }
      colShow();
    }
    // plain Left / Right / Home / End: move every caret (a block collapses to its edge first)
    function colCaret(key) {
      const { c1, c2, rows } = colRows();
      let c;
      if (key === "Home") c = 0;
      else if (key === "End") c = Infinity;
      else if (c1 !== c2) c = key === "ArrowLeft" ? c1 : c2;
      else {
        const f = c1 === Infinity ? colWidth(rows) : c1;
        c = key === "ArrowLeft" ? Math.max(0, f - 1) : Math.min(colWidth(rows), f + 1);
      }
      col.aCol = col.hCol = c;
      colShow();
    }
    // replace the block on every line with ins (a string, or one string per line); with an empty
    // block del = "back" / "fwd" deletes one character before / after each caret (never a line break)
    function colEdit(ins, del) {
      const v = ta.value, { l1, c1, rows } = colRows(v);
      const hi = col.hLine - l1;
      let out = "", head = null;
      rows.forEach((r, i) => {
        const add = Array.isArray(ins) ? ins[i] : ins;
        let a = r.s, b = r.e;
        if (a === b && !add) {
          if (del === "back" && a > 0) a--;
          else if (del === "fwd" && b < r.t.length) b++;
        }
        const nt = r.t.slice(0, a) + add + r.t.slice(b);
        if (i === hi) head = { t: nt, p: a + add.length, reached: vcol(r.t, r.s) >= c1, add, cut: a < r.s };
        out += (i ? "\n" : "") + nt;
      });
      const spanS = rows[0].ls, last = rows[rows.length - 1], spanE = last.ls + last.t.length;
      if (out === v.slice(spanS, spanE)) return;
      // new column: where the head line's caret ended up (if that line is long enough)
      const nc = c1 === Infinity ? Infinity : head.reached ? vcol(head.t, head.p)
        : head.add ? c1 + head.add.length : del === "back" && rows.every((r) => r.s === r.e) ? Math.max(0, c1 - 1) : c1;
      const top = ta.scrollTop, left = ta.scrollLeft;
      col.busy = true;
      try { replace(spanS, spanE, out); } finally { col.busy = false; }
      ta.scrollTop = top; ta.scrollLeft = left;
      col.aCol = col.hCol = nc;
      colShow();
    }
    function colInput(e) {             // beforeinput while the column mode is on
      const t = e.inputType;
      if (/^insert(Text|ReplacementText)$/.test(t) && e.data && !e.data.includes("\n")) {
        e.preventDefault();
        colEdit(e.data);
      } else if (t === "deleteContentBackward" || t === "deleteContentForward") {
        e.preventDefault();
        colEdit("", t === "deleteContentBackward" ? "back" : "fwd");
      } else colStop();                 // composition, line break, undo, word delete, ...
    }

    function cursor() {
      if (!ed.onCursor) return;
      const before = ta.value.slice(0, ta.selectionStart);
      const line = before.split("\n").length;
      ed.onCursor(line, before.length - before.lastIndexOf("\n"));
    }

    // replace text so that undo (Ctrl+Z) keeps working
    function replace(start, end, text, selStart, selEnd) {
      ta.focus();
      ta.setSelectionRange(start, end);
      if (!document.execCommand("insertText", false, text)) ta.setRangeText(text, start, end, "end");
      if (selStart !== undefined) ta.setSelectionRange(selStart, selEnd ?? selStart);
      refresh();
      ta.dispatchEvent(new Event("input"));
    }

    // the full lines touched by the selection
    function selLines() {
      const v = ta.value;
      const s = v.lastIndexOf("\n", ta.selectionStart - 1) + 1;
      let e = ta.selectionEnd;
      if (e > ta.selectionStart && v[e - 1] === "\n") e--;
      const nl = v.indexOf("\n", e);
      e = nl < 0 ? v.length : nl;
      return { s, e, lines: v.slice(s, e).split("\n") };
    }

    function mapLines(fn) {
      const { s, e, lines } = selLines();
      const out = lines.map(fn).join("\n");
      replace(s, e, out, s, s + out.length);
    }

    function onKey(e) {
      if (ed.readOnly) return;
      if (/^Arrow(Up|Down|Left|Right)$/.test(e.key) && e.altKey && (e.ctrlKey || e.shiftKey) && !e.metaKey) {
        e.preventDefault();                          // column selection
        if (col.on || colStart()) colMove(e.key);
        return;
      }
      if (col.on) {
        const plain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); colStop(); return; }
        if (plain && /^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key)) { e.preventDefault(); colCaret(e.key); return; }
        if (plain && e.key === "Tab") { e.preventDefault(); colEdit(ed.indent); return; }
        const slash = (e.ctrlKey || e.metaKey) && (e.key === "/" || e.code === "Slash");
        if (e.key === "Enter") { ta.setSelectionRange(ta.selectionEnd, ta.selectionEnd); colStop(false); }
        else if (e.key === "Tab" || slash) {        // Shift+Tab / Ctrl+/ act on the block's lines
          const { rows } = colRows(), last = rows[rows.length - 1];
          ta.setSelectionRange(rows[0].ls, last.ls + last.t.length);
          colStop(false);
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        if (!multi.on) multiStart();
        return;
      }
      if (multi.on) {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); multiStop(); return; }
        if (e.key === "Enter" || e.key === "Tab" || ((e.ctrlKey || e.metaKey) && (e.key === "/" || e.code === "Slash"))) multiStop();
      }
      const v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
      const unit = ed.indent;
      if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        const out = new RegExp(unit === "\t" ? "^(\\t| {1,4})" : `^ {1,${unit.length}}|^\\t`);
        if (e.shiftKey) mapLines((l) => l.replace(out, ""));
        else if (v.slice(a, b).includes("\n")) mapLines((l) => (l ? unit + l : l));
        else replace(a, b, unit);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === "/" || e.code === "Slash")) {
        e.preventDefault();
        const mark = LINE_COMMENT[ed.mode] ?? "#";
        if (!mark) return;  // JSON has no comments
        const m = escRe(mark);
        const { lines } = selLines();
        const all = lines.filter((l) => l.trim()).every((l) => new RegExp(`^\\s*${m}`).test(l));
        mapLines((l) => (!l.trim() ? l : all ? l.replace(new RegExp(`^(\\s*)${m} ?`), "$1") : l.replace(/^(\s*)/, `$1${mark} `)));
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing) {
        e.preventDefault();
        const ls = v.lastIndexOf("\n", a - 1) + 1;
        const line = v.slice(ls, a);
        let ind = line.match(/^[ \t]*/)[0];
        if (ed.mode === "yaml") {
          const ci = commentStart(line);
          const code = (ci >= 0 ? line.slice(0, ci) : line).trimEnd();
          const dash = code.match(/^(\s*)-(\s+)/);
          if (dash && code.trim() === "-") {
            // empty list item + Enter -> end of list, one level out
            const out = dash[1].slice(0, Math.max(0, dash[1].length - unit.length));
            replace(ls, a, out, ls + out.length);
            return;
          }
          const keyCol = dash ? dash[1] + " ".repeat(1 + dash[2].length) : ind;
          if (/:$/.test(code) || /[:-]\s*[|>][-+0-9]*$/.test(code)) {
            ind = keyCol + unit;                         // indent after "key:"
          } else if (dash && /^\s*-\s+("[^"]*"|'[^']*'|[^\s"'#][^#]*?)\s*:(\s|$)/.test(code)) {
            ind = keyCol;                                // after "- key: value": align with the key
          } else if (dash) {
            ind = dash[1] + "-" + dash[2];               // continue the list
          }
        } else if (ed.mode === "haproxy" && !ind && HA_SECTIONS.test(line)) {
          ind = unit;                                    // indent after "backend x"
        } else if (/[{[(]\s*$/.test(line)) {
          ind += unit;                                   // indent after an opening bracket
        }
        replace(a, b, "\n" + ind);
        return;
      }
      if (e.key === "Backspace" && a === b && a > 0) {
        const ls = v.lastIndexOf("\n", a - 1) + 1;
        const before = v.slice(ls, a);
        const w = unit === "\t" ? 0 : unit.length;
        if (w > 1 && before.length >= 2 && /^ +$/.test(before)) {
          e.preventDefault();
          const n = before.length % w || w;
          replace(a - n, a, "", a - n);
        }
      }
    }

    ta.addEventListener("beforeinput", onBeforeInput);
    // column mode clipboard: copy / cut the block (one line per row); paste one line into every
    // row, or as many lines as rows: one per row (anything else ends the mode, pasted normally)
    ["copy", "cut"].forEach((ev) => ta.addEventListener(ev, (e) => {
      if (!col.on) return;
      const { rows } = colRows();
      if (rows.every((r) => r.s === r.e)) return;
      e.preventDefault();
      e.clipboardData.setData("text/plain", rows.map((r) => r.t.slice(r.s, r.e)).join("\n"));
      if (ev === "cut") colEdit("");
    }));
    ta.addEventListener("paste", (e) => {
      if (!col.on) return;
      const parts = (e.clipboardData?.getData("text/plain") ?? "").replace(/\r\n?/g, "\n").split("\n");
      if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
      const n = colRows().rows.length;
      if (parts.length === 1 || parts.length === n) { e.preventDefault(); colEdit(parts.length === 1 ? parts[0] : parts); }
      else colStop();
    });
    ta.addEventListener("input", () => {
      if (multi.on && !multi.syncing && !multi.composing && ta.value !== multi.text) multiFromDiff();
    });
    ta.addEventListener("compositionstart", () => { if (multi.on) multi.composing = true; });
    ta.addEventListener("compositionend", () => {
      if (!multi.composing) return;
      multi.composing = false;
      setTimeout(() => { if (multi.on && ta.value !== multi.text) multiFromDiff(); });
    });
    ta.addEventListener("input", refresh);
    ta.addEventListener("scroll", sync);
    ta.addEventListener("keydown", onKey);
    ["keyup", "click", "select", "input"].forEach((ev) => ta.addEventListener(ev, cursor));
    ["keyup", "mouseup", "touchend", "select", "selectionchange"].forEach((ev) => ta.addEventListener(ev, selSchedule));
    document.addEventListener("selectionchange", () => { if (document.activeElement === ta) selSchedule(); });
    // Double-click word selection: some platforms (Windows) include the trailing
    // whitespace. Instead of trimming it afterwards (visible flicker), the native
    // word selection is cancelled on the 2nd mousedown and done here. The caret is
    // already at the clicked spot (1st click). Word = same chars as isWord();
    // otherwise the run of whitespace / of the clicked non-word char.
    ta.addEventListener("mousedown", (e) => {
      if (e.detail !== 2 || e.button !== 0 || e.shiftKey) return;
      const v = ta.value;
      let p = ta.selectionStart;
      if (!isWord(v[p]) && isWord(v[p - 1])) p--;        // caret right after a word
      const c = v[p];
      if (c === undefined || c === "\n") return;
      e.preventDefault();
      const same = isWord(c) ? isWord : /\s/.test(c) ? (x) => x !== "\n" && /\s/.test(x ?? "") : (x) => x === c;
      let a = p, b = p + 1;
      while (a > 0 && same(v[a - 1])) a--;
      while (b < v.length && same(v[b])) b++;
      ta.setSelectionRange(a, b);
      selSchedule();
    });
    new ResizeObserver(sync).observe(ta);

    return Object.assign(ed, {
      setMode(m) { ed.mode = HIGHLIGHT[m] ? m : "plain"; refresh(); },
      setIndent(u) { ed.indent = u || INDENT; },
      setReadOnly(on) { if (on) { multiStop(); colStop(); } ed.readOnly = on; ta.readOnly = on; root.classList.toggle("readonly", on); },
      setError(line) { ed.errLine = line || 0; refresh(); },
      setWrap(on) { root.classList.toggle("wrap", on); refresh(); },
      gotoLine(n) {
        const lines = ta.value.split("\n");
        const pos = lines.slice(0, n - 1).reduce((s, l) => s + l.length + 1, 0);
        ta.focus();
        ta.setSelectionRange(pos, pos + (lines[n - 1] || "").length);
        const lh = parseFloat(getComputedStyle(ta).lineHeight) || 19;
        ta.scrollTop = Math.max(0, (n - 4) * lh);
        cursor();
      },
      refresh: paint,
      // query "" closes the search; returns { active, count, index, capped } or { error }
      multiEdit() { return col.on ? (colStop(), false) : multi.on ? (multiStop(), false) : multiStart(); },
      search(query, { caseSens = false, regex = false } = {}) {
        multiStop(false);
        colStop(false);
        find.regex = regex;
        find.from = ta.selectionStart;
        if (!query) find.re = null;
        else {
          try {
            find.re = new RegExp(regex ? query : escRe(query), `g${caseSens ? "" : "i"}${regex ? "m" : ""}`);
          } catch {
            find.re = null;
            paint();
            return { error: true };
          }
        }
        paint();
        showCur();
        return searchInfo();
      },
      findNext(dir = 1) {
        const n = find.matches.length;
        if (!n) return searchInfo();
        const [s, e] = find.matches[find.cur];
        // the caret moved away from the current match: continue from the caret
        if (ta.selectionStart !== s || ta.selectionEnd !== e) {
          const pos = ta.selectionStart;
          const i = dir > 0 ? find.matches.findIndex(([ms]) => ms >= pos)
            : find.matches.findLastIndex(([ms]) => ms < pos);
          find.cur = i < 0 ? (dir > 0 ? 0 : n - 1) : i;
        } else find.cur = (find.cur + dir + n) % n;
        showCur();
        return searchInfo();
      },
      replaceCurrent(str) {
        if (ed.readOnly || find.cur < 0) return searchInfo();
        const [s, e] = find.matches[find.cur];
        const found = ta.value.slice(s, e);
        const out = find.regex ? found.replace(new RegExp(find.re.source, find.re.flags.replace("g", "")), str) : str;
        find.from = s + out.length;
        replace(s, e, out, s + out.length);
        paint();
        showCur();
        return searchInfo();
      },
      replaceAll(str) {
        if (ed.readOnly || !find.matches.length) return 0;
        const n = find.matches.length;
        const top = ta.scrollTop, left = ta.scrollLeft, pos = ta.selectionStart;
        find.re.lastIndex = 0;
        const text = ta.value.replace(find.re, find.regex ? str : () => str);  // plain: "$" is literal
        replace(0, ta.value.length, text, Math.min(pos, text.length));  // one undo step
        ta.scrollTop = top; ta.scrollLeft = left;
        paint();
        return n;
      },
    });
  }

  return { create, modeFor, detectIndent, MODES, highlight: (mode, t) => (HIGHLIGHT[mode] || HIGHLIGHT.plain)(t) };
})();
