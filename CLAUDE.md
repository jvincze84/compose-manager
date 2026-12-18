# CLAUDE.md

Context for Claude Code sessions on this project. Keep it up to date when
architecture, conventions or decisions change.

## Project

Compose Manager: a mobile-first PWA, running in Docker, that manages the
`docker compose` projects on the host (list + status, start/stop/restart,
live logs, CPU/RAM stats, per-container restart and shell). Single user,
homelab use. See `README.md` (English, user-facing) for features,
configuration and API.

## Language conventions

- **Talk to the user in Hungarian.**
- Everything in the repo is **English**: UI strings, backend error messages, code
  comments, config file comments, `README.md`, `CLAUDE.md` (switched from Hungarian
  in 2026-11 at the user's request — don't reintroduce Hungarian text).
- Dates/times in the UI use the browser locale (`toLocaleString(undefined, …)`).

## Architecture

- `app/main.py` — FastAPI, single file. No database, no state on disk: everything is
  derived from the docker / docker compose CLI (`asyncio.create_subprocess_exec`,
  never a shell; args are always lists).
  - `list_projects()` → `docker compose ls -a --format json`
  - `project_containers()` → `docker ps -aq` + one `docker inspect` with a Go template
    → `project_state()` / `container_phase()` compute the project state
    (`running | starting | unhealthy | partial | stopped`). Falls back to parsing
    `compose ls` status (`summarize_status`) if inspect fails.
  - `collect_stats()` → one `docker ps` + one `docker stats --no-stream` (~2 s) for all
    containers, grouped by compose label, cached `STATS_CACHE_SEC` behind an asyncio lock.
    `container_limits()` = one `docker inspect` of the running ones → `cpuLimit` (cores; NanoCpus /
    quota / cpuset), `memLimit`, `memReserve`, 0 = not set (`docker stats`' own limit is the host
    total then, so it is not used). No CPU reservation: non-swarm Docker ignores it (verified).
  - Node bar: `GET /api/node` (no docker call) → host CPU % from `/proc/stat` deltas between
    requests (`_cpu_prev`; fresh 0.5 s sample if none in the last 120 s), `os.getloadavg()`,
    `/proc/meminfo` (total − available), `os.statvfs(HOST_DISK_PATH)` (df-style %). `/proc` is
    not namespaced, so these are host values. Host `/` is mounted at `/host/root` ro +
    `bind.recursive: disabled`; missing → container `/` (`disk.host: false`).
  - Actions: `start` = `up -d --remove-orphans` with `-f` files if all config files are
    readable in the container, else `compose start`. `stop`/`restart` = plain compose.
    Stopping `SELF_PROJECT` is refused.
  - `COMPOSE_DIR` stacks (`discover_stacks()`, re-scanned per request): every
    `docker-compose-<key>.yaml` → one stack; `run-*.cmd` is parsed with `shlex`
    (never executed) for `-p/-f/--project-directory/--env-file/--profile`, matched
    via its `-f`. `stack_args()` builds the compose args. Stacks are merged into
    `/api/projects` by project name (`stack` field); stacks without containers get
    state `absent`. `up`/`down` only for stacks; Start on a stack = plain `start`.
  - Pull (stacks only, not `SELF_PROJECT`): `pull_job()` runs pull → down → up as an
    `asyncio` task (`_pull_jobs`, one per project, 409 otherwise) feeding a queue;
    `POST /api/projects/{name}/pull` streams it as NDJSON (+ `{"ping"}` every 15 s).
    The task survives client disconnect on purpose. Pull failure → stop, nothing is
    taken down; down failure → up is still attempted. `PULL_TIMEOUT` (1800 s) for
    the pull step. The generic `/{action}` route is registered first, so it
    forwards `pull` to `api_pull`. Frontend: `doPull()` reads the stream with
    `fetch` + reader into `state.output[name]` (starts with `follow: true`).
  - File editor (`/api/fs/*`, paths relative to `COMPOSE_DIR`): `resolve_rel()` refuses
    `..`, NUL, symlinks resolving outside the root and the backup dir. Listing shows
    everything (max `LIST_LIMIT` = 2000 per dir, hides `.cm-tmp-*` and the backup dir);
    writing only if `is_editable_name()` (`EDIT_EXTENSIONS` + `EDIT_FILENAMES` globs;
    empty env value = default). Read returns `binary` / `tooLarge` / `encodingError`
    (→ read-only), `eol` (CRLF is converted to LF for the textarea and back on save),
    `stacks` (projects using the file). `validate_content()`: stack files/env files →
    `docker compose config -q` with a temp copy substituted; other YAML → PyYAML;
    JSON → `json`; returns `line` for the UI. PUT: sha256 conflict check (409),
    validation (422 unless `force`), no-op if unchanged, backup, in-place write.
    `POST /api/fs/new {dir, name}`: plain name only, whitelisted types only, `O_EXCL`
    (never overwrites; a symlink with that name is refused), chowned to the parent
    dir's owner; a top-level `docker-compose-*.yaml` gets `NEW_FILE_TEMPLATES["compose"]`.
    `POST /api/fs/duplicate {path, name}`: same rules as new (whitelisted name, `O_EXCL`),
    copies content + mode + owner. `POST /api/fs/delete {path, recursive}`: **moves** the
    file / dir (symlink = only the link) to `.compose-manager-backup/.trash/<id>/<rel>`
    (`os.rename`, never a real delete; EXDEV → 409); non-empty dir without `recursive` →
    409 `{nonEmpty, count}` and the UI asks again; root and mount points refused. No
    restore endpoint and no pruning of the trash (undo = `mv` on the host). UI: tree
    buttons act on the open file / current dir (`treeToolsUpdate()`). No rename on purpose.
  - Backups: `COMPOSE_DIR/.compose-manager-backup/<rel path>.<id>`; `<file>.original`
    = content before the first save (or the oldest pre-existing timestamped backup
    is renamed to it) and is **never pruned**; `<file>.<%Y%m%d-%H%M%S-%f>` before
    every save, pruned to `BACKUP_KEEP`. Root dir forced to 0700. Restore has no
    endpoint on purpose: the UI loads the backup and the normal Save writes it.
    `POST /api/fs/diff` = difflib unified diff backup → editor content.
  - Single containers (`/api/projects/{name}/containers/{container}/…`):
    `project_container()` checks `CONTAINER_RE` and that the container's
    `com.docker.compose.project` label equals the project (via `docker inspect`,
    commands then use the container ID). `restart` = `docker restart`.
    Label-driven: `haproxy-check` (`haproxy.config.location` = path in the container →
    `docker exec … haproxy -c -f`; invalid config = 200 + `ok: false`; a valid one prints
    nothing, warnings come with exit 0) and `reload` (`compose.manager.reload.signal` →
    `docker kill --signal`). The value is always read from the label on the server, never
    taken from the request. `action_labels()` (one `docker inspect`) feeds `/services`
    (`haproxyConfig`, `reloadSignal`, `urls`): `compose ps` joins labels with commas, unparsable.
    `url_labels()`: `compose.manager.url.<name>` → links, **http(s) only** (they become `href`s).
    `GET …/inspect` = raw `docker inspect` (with env) for the info card.
  - Snippets: `COMPOSE_DIR/snippets.yaml` (list of `name`, `run`, `match`, `user`, `confirm`,
    `timeout`), re-read per request by `load_snippets()`; `parse_snippets()` skips bad entries and
    returns `(line, error)`s (also used by `validate_content()`). `snippet_matches()` = `fnmatchcase`
    globs, AND over keys, OR within a list. `/services` carries the matching ones (`snippets`,
    `snippetsError`). `POST …/containers/{c}/snippet {id}`: id = content hash, looked up and matched
    again on the server (changed file → 409; script text is never taken from the request).
    It starts a `SnippetJob` (asyncio task, `docker exec [-u] sh -c`, no tty) which survives client
    disconnects on purpose; `_snippet_jobs` = id -> run, oldest first, in memory only;
    `prune_snippet_jobs()` keeps 5 finished ones per container and 32 MiB of output in total;
    one running per container (409). Keeps the last `SNIPPET_MAX_OUTPUT` characters (`text` + `offset`).
    `GET /api/snippet-runs/{id}/stream` = SSE with the position as event id (EventSource resumes via
    `Last-Event-ID`), `POST …/stop`. Stop / optional `timeout` → `kill_marked()` (same `CM_EXEC` marker
    as shells). No default timeout (a 60 s one would have cut e.g. a registry garbage-collect).
    `/services` has `snippetRuns` (newest first) → ⏳ button, "Last runs" in the ⚡ dialog, reopen after a page reload.
  - Exec (shell): `POST …/containers/{c}/exec {cols, rows, shell, root, user}` (`EXEC_SHELLS`:
    auto = bash if present else sh, bash, sh; `root` → `-u 0`) → `ExecSession` in
    `_exec_sessions` (max `EXEC_MAX_SESSIONS` = 8). `docker exec -it` runs on a
    `pty.openpty()` pair (the docker CLI is a session leader with the pty as
    controlling tty via `preexec_fn` → `TIOCSWINSZ` on the master delivers SIGWINCH
    = resize). `--detach-keys ctrl-^,ctrl-@` so Ctrl+P works in the shell.
    Master fd read with `loop.add_reader` → incremental UTF-8 decoder → queue;
    reader paused above 256 queued chunks (backpressure). `GET /api/exec/{id}/stream`
    = SSE (JSON strings, coalesced; `event: end` + exit code), `POST /input {data}`,
    `/resize`, `/close` (POST so `sendBeacon` can use it). Session is killed after
    `EXEC_IDLE_SEC` (60) with no stream attached. **Killing `docker exec` does not
    stop the process in the container** (verified), so each shell gets
    `CM_EXEC=<random marker>` (not the session id) and `close()` runs `EXEC_KILL`
    (`kill_marked()`) via `docker exec` **as the shell's user** (`-u 0` only for root shells: without
    CAP_SYS_PTRACE even root can't read another uid's `/proc/*/environ` — verified):
    HUP, then KILL every process whose environ has the marker. SSE + POST instead of
    WebSocket on purpose: the basic auth middleware is HTTP-only, uvicorn would need
    `websockets`, proxies need no setup.
  - Logs: SSE (`StreamingResponse`), JSON-encoded lines, `event: end` when the process
    exits, `: ping` keep-alive every 15 s; subprocess is killed on client disconnect.
  - Validation: project names `^[a-z0-9][a-z0-9_-]*$`, must exist in `compose ls`;
    service names `SERVICE_RE`.
  - Basic auth middleware (only when `AUTH_USER` and `AUTH_PASSWORD` are both set).
  - `/` and `/manifest.webmanifest` are rendered by the backend to inject
    `APP_NAME` / `APP_SHORT_NAME` (`{{APP_NAME}}` placeholders in `index.html`,
    HTML-escaped). Everything else in `app/static` is served by `StaticFiles`.
- `app/static/` — plain HTML/CSS/JS, no framework, no build step.
  - `nav.js` (loaded first) — two-pane shell (`#app`: topbar, `.side` list | `.main` = `#viewbar` +
    `.stage`, nodebar). The stage holds the project page (`#projects`) and the views `#editor`,
    `#logview`, `#termview`; `.hidden` = closed, `.behind` (visibility) = open but not shown, so
    size / scroll / streams survive switching. `nav.open(kind|null)` / `closed(kind)` / `home(detail)`;
    `nav.active` decides keyboard shortcuts. Below 900px (`WIDE`) list and main are two screens
    (`body.detail`, `body.viewing`); views are `position: fixed` there so they never change size.
    History: one `{cm}` entry while there is something to go back from (`sync()`); never call
    `history.back()` directly, use `nav.pop()` (the dialogs do). `#side-toggle` hides the list on
    wide screens (`sideShow()`, `body.side-closed`, localStorage `sideClosed`). One shell at a time: `openExec`
    returns to it or asks before replacing it. Test: `tests/browser/layout.test.mjs`.
  - `app.js`: one global `state` object, `render()` = chips + `renderList()` (`#plist`, groups
    with / without compose file, `GROUPS`) + `renderDetail()` (the `state.selected` project) with
    template strings (always `esc()` user/docker data!) and `setHtml()` / `morph()`
    patches the existing DOM with it (items, the card and the output box are matched by `data-key`).
    **Never assign `innerHTML` of the list in `render()`**: recreated elements lose their
    scroll position and abort a touch scroll (the output boxes jumped). Event delegation via
    `data-act` attributes. `loadStats()` runs in parallel with `loadProjects()`.
    Refresh every 10 s; every 2 s while any project is `starting`.
    localStorage keys: `selected`, `groupsClosed`, `stateFilter`.
    Filter chips = `STATE_FILTERS` (key -> [label, predicate]); single-select;
    `starting` / `problem` are hidden while empty. No group headers while no stacks exist.
    The editor UI lives in `files.js` (loaded after `app.js`, uses its globals).
    Action output (card and editor) = `.outbox`: collapsible (▾) and closable (✕).
    Card output scroll state = `follow` / `top` in `state.output[name]` (`outputScrolled()`,
    `restoreOutputScroll()`): any upward user scroll ends following, reaching the bottom
    resumes it; Pull keeps 400 lines while following, 5000 while the user is scrolled up.
    Test: `tests/browser/output-scroll.test.mjs`.
    Log view: font-size slider (`#log-font`, localStorage `logFont`, CSS var `--log-size`) and
    ⭳ Download (client-side Blob of the lines currently loaded, max `log.MAX`).
    Log search (🔍 / Ctrl+F, `#log-find`): after rendering, matches are wrapped in `mark.f` by DOM
    walking (`logHighlight`; new lines are highlighted in a temp node before append), `logFind` holds
    regex / marks / current; case + regex toggles, Enter / Shift+Enter = next / prev, max 5000 marks.
    Matches spanning two text nodes (the `svc |` prefix span) are not found. Test: `tests/browser/log-search.test.mjs`
    (needs a running instance with a project that has logs; `run.sh` runs it after `exec-follow`, which needs `cmtest`).
    Bottom `#nodebar` (hidden on phones while a view is shown): `loadNode()` runs with `loadProjects()`;
    the toast position leaves room for it.
    Container rows (`containerButtonsHtml()`): Check (`ccheck`) / Reload (`creload`) only with
    the label, ↻ (`crestart`), `>_` (`exec`, running only), Log; `state.busyCtr[ctr]` = running
    action. Check result → the card's output box, scrolled into view. Rows are cards in an
    auto-fill grid; the buttons wrap when a row is narrow. Test: `tests/browser/container-actions.test.mjs`.
  - `dash.js`: the 📊 `#dashboard` view (`openDash` / `closeDash`, `renderDash()` from `render()`):
    total tiles + projects with their containers (`dashSort`, `dashClosed` in localStorage). Bars are
    the share of the host (`bar()`, like the project page; never relative to the biggest row —
    the user read that as a wrong value); host share / limits / reservation as text, ⚠ above 85 %
    of a limit. `resourceUse()` / `useText()` (app.js) sum only the containers that have a limit
    ("n of m containers"), also on the project page. Refreshes on phones too while shown.
    Test: `tests/browser/dashboard.test.mjs`.
  - `files.js`: editor view (`#editor`, global `ed` object) = file browser
    (`#ed-tree`: side panel ≥ 900 px, overlay on phones) + code editor + backups panel
    (`#ed-backups`) + output (`#ed-output`). `openFileEditor()` (✎ Editor button, reopens
    last dir/file from localStorage `edDir` / `edFile`; `edOnlyEdit` filter) and
    `openEditor(project, file)` (card button; stack files in the `#ed-file` quick
    select). Back button → `nav.back()` (closes tree first on
    phones); unsaved changes are confirmed.
    Wide screens: `#ed-split` drags the file list width (`--tree-w` on `.ed-main`, localStorage
    `edTreeWidth`; double click = default, arrow keys). Phones wrap long file names instead.
    « / 📁 close and show the list (`treeToggle()`; wide screens remember it: `edTreeClosed`).
    **Tabs**: `ed.tabs` (`{path, info, hash, orig, text, eol, backup, scroll/selection, mode,
    indent, out}`), `ed.tab` = active. The existing `ed.path/info/hash/orig/eol/backup` +
    the textarea are the LIVE state of the active tab (so the other code stays unchanged):
    `tabSnapshot()` copies it into the tab object, `tabLoad(t)` restores a tab,
    `tabActivate` = snapshot + load, `tabClose(t, force)` (confirm if `tabDirty`; neighbour
    becomes active; none left → `edEmpty()`). `edOpen(path, quiet, activate)` reuses an open
    tab; `ed.busy` blocks switching/closing (an async save must land in its own tab).
    `edOutput` stores the output per tab (`t.out`). Dirty = `tabDirty(t)` / `anyDirty()`
    (leave / popstate / beforeunload use it). Closing the editor drops all tabs but
    `tabsPersist()` keeps `edTabs` + `edFile` in localStorage (restored on wide screens).
    "Close all" (`tabsCloseClean()`, sticky button inside `#ed-tabs`) closes only non-dirty
    tabs, activating a dirty one first. Deleting a path closes its tabs. Undo history is NOT kept across tab switches (the
    textarea value is replaced). `edDiscard()` (↩ button) reloads the file from disk.
  - `editor.js`: `CodeEditor` — dependency-free code editor: transparent `<textarea>`
    over a highlighted `<pre>` + line-number gutter, synced by `transform` on scroll.
    Modes (`modeFor(filename)`, overridable in the footer): yaml, json, env, haproxy,
    ini, conf (first word = directive: nginx/Caddyfile/Dockerfile), sh, bind
    (`named.conf*`, token based incl. `/* */`), zone (`db.*`, `*.zone`; tracks `( )`
    across lines), plain. `LINE_COMMENT` = per-mode Ctrl+/ marker.
    Highlighter output must round-trip to the exact source text, or the caret drifts
    — test by stripping tags in node (`CodeEditor.highlight(mode, text)`).
    `detectIndent()` picks TAB / 2 / 4 spaces. Helpers: YAML auto-indent + list
    continuation, indent after `{[(` and HAProxy section lines, Tab/Shift+Tab block
    indent, Ctrl+/ comment (not JSON), Backspace removes one indent unit, TABs
    flagged in YAML, `setReadOnly()`. Edits go through `execCommand("insertText")` to
    keep undo. Wrap mode hides the gutter.
    Selected word: `sel` / `selUpdate()` (rAF-debounced on select, keyup, mouseup,
    touchend and `selectionchange`) → all occurrences painted as `mark.sel` in the
    same `.code-marks` layer, only while no search is open; whole-word match if the
    selection is a whole word, substring otherwise, case-sensitive, single line,
    ≤ 200 chars; `onSelMatches(n)` → `#ed-occ` button in the footer.
    Multi-edit (`multiEdit()` toggle = `#ed-occ` click, or Ctrl+Shift+L; explicit on
    purpose — the user chose it over "always", so a single occurrence can still be
    retyped normally): `multi.ranges` (positions, copied from `sel.matches`),
    `primary` = the one holding the caret. `beforeinput` (insertText / paste /
    delete*) is cancelled and recomputed as "new word" → `multiApply()` writes it into
    every range with ONE `replace()` over the span first..last (one undo step; scroll
    restored). Non-cancelable / IME composition: native change, then `multiFromDiff()`
    (at `compositionend` / `input`) copies the primary's new text to the others, or
    stops if text outside the primary changed. `multi.text` = expected value; any other
    change (file load in `paint()`), caret outside all ranges (`selUpdate`), Esc, Enter,
    Tab, Ctrl+/, undo/redo, search → `multiStop()`. Painted as `mark.multi`.
    Tested in node with a fake textarea + `execCommand` stub.
    Column selection (`col`: anchor/head line + visual column, TAB = 4, `Infinity` = line end;
    Ctrl+Alt+arrows or Alt+Shift+arrows → `colStart` / `colMove`): `colRows()` derives each
    line's part; native selection = the head line's part (`col.sa/sb`, any other selection
    change ends it). `beforeinput` → `colInput` → `colEdit(ins, del)` = ONE `replace()` over
    the lines (one undo step); plain Left/Right/Home/End = `colCaret`; copy/cut/paste events
    handled (paste: 1 line → every row, N lines = N rows → one each). Painted as `mark.multi`;
    `onMulti(on, n, "column")`. Test: `tests/browser/editor-column.test.mjs` (self-contained).
    Search: `search(query, {caseSens, regex})` / `findNext(dir)` / `replaceCurrent()` /
    `replaceAll()` (one `insertText` = one undo step); matches are painted as `<mark>`s
    in `.code-marks`, a transparent copy of the text under `.code-hl` (same transform),
    current match scrolled into view via its `offsetTop/Left`; `onSearch` callback.
    Find bar UI (`#ed-find`) + Ctrl+F / Ctrl+H / F3 / Esc live in `files.js`;
    localStorage `edFindCase`, `edFindRegex`. Font 15px, 16px ≤ 720px (iOS zooms into
    inputs below 16px). Files > 300 kB are not highlighted. No CDN/library on purpose
    (offline PWA, no build step).
  - `term.js`: `Term` — dependency-free terminal emulator (VT100/xterm subset):
    buffer of rows (`{c: chars[], a: attrs[]}`, attrs = shared frozen objects, `DEF`
    = default), one `<div>` per screen row re-rendered when dirty (rAF), scrolled-off
    lines appended to `.term-sb` (max 2000). Parser states: ground / ESC / CSI / OSC /
    charset / ignored strings. CSI @ A–H J K L M P S T X d f m r s u h l n c,
    DEC modes 1 (app cursor), 6, 7, 25, 47/1047/1049 (alt screen), 2004 (bracketed
    paste); DEC line drawing (`ESC ( 0`, SO/SI). Wide chars = 1 cell (known
    limitation). **Auto-scroll** (`stick`, `gestureUntil`, `autoTop`, `scrollToBottom()`): the
    view follows the output unless the *user* scrolled away. Only a scroll event right after a
    real gesture (wheel, `touchmove`, grabbing the scrollbar; 1.5 s window for touch momentum)
    changes `stick`; taps / clicks (focusing the terminal) do NOT count as gestures, and the
    scroll event of our own `scrollTop` write is ignored. Never measure "am I at the bottom"
    after the scrollback grew (a big burst such as `ls -la` looks like "scrolled up" then) —
    that was the bug (several wrong fixes before the browser test found it). Input: hidden `.term-input` textarea kept at the cursor (phones
    scroll it into view); `keySeq()` for special keys / Ctrl / Alt (AltGr = plain
    char, Hungarian layout!), printable text via the `input` event **diffed against
    a 2-space sentinel** (works with IME / autocorrect / Backspace on phone
    keyboards). Clipboard: mouse selection (mouseup, button 0) → `copySelection()` =
    `execCommand("copy")` (works on plain HTTP) with a document `copy` listener that supplies
    `selectionText()` (row padding trimmed), `clipboard.writeText` fallback; the focus then goes
    back to `.term-input` and the selection stays visible as `::highlight(term-sel)` (`mark`;
    Ctrl+C / Ctrl+Insert while shown = copy again, any other key removes it). Shift+Insert is
    left to the browser (native paste). Right click
    (`contextmenu`, only if the last `pointerType` was mouse and no Shift: phone long press
    keeps the native menu) → `pasteClipboard()` (`clipboard.readText`, secure context only);
    feedback via the `onNotice` option (→ `toast`). Test: `tests/browser/term-clipboard.test.mjs`.
    Test logic in node with DOM stubs (feed `write()`, dump `buf.lines`).
  - `exec.js`: the `#termview` view (`openExec` / `closeExec`), SSE + ordered/coalesced input POSTs, resize debounce,
    key bar (`#term-keys`, pointerdown cancelled to keep the keyboard open; sticky
    Ctrl; Paste via `navigator.clipboard`), view sized to `visualViewport` (on-screen
    keyboard), font size A−/A+ in the header (localStorage `termFont`), shell select +
    root toggle in the header (`termShell`, `termRoot`; change = reconnect),
    `sendBeacon` close on pagehide. Uses `jsonPost()` from `files.js`.
  - `snippets.js`: the ⚡ `<dialog id="snippets">` (`openSnippets` / `closeSnippets`, history state
    `snippets`; the run dialog takes the entry over with `replaceState`, shell / editor close it first). Run → `<dialog id="run">` (`run` object, `openRun()` /
    `closeRun()`): live output as one block per batch of lines + a live last line (`runFlush()`:
    strips colours, `\r` rewrites the line), follows unless scrolled up; stays connected while closed.
    Insert → `openExec(project, ctr, {insert, user})`: `execInsert()` types the text 300 ms after the
    last prompt output, never starting it: bracketed paste if the shell enabled it, otherwise
    multi-line text as `eval '…'` (an open quote keeps the newlines from executing).
  - `info.js`: `<dialog id="info">` (`openInfo` / `closeInfo`, history state `info`), opened by the
    container name; env values (also in the raw JSON) are masked until "Show values"; 📋 copies
    the raw JSON as shown.
    Test: `tests/browser/info.test.mjs` (also covers the URL links).
  - **All scripts share one global scope** (classic `<script>`s): a top-level
    `const`/`let`/`class` declared in two files is a SyntaxError that silently kills
    the whole later file (happened with `jsonPost` → the exec button did nothing).
    Check for duplicates and load all files into one `vm` context in node (stub DOM).
  - `sw.js`: network-first for the shell, never caches `/api/`.
    **Bump `CACHE` (`compose-manager-vN`) whenever static files change.**
- `Dockerfile`: `python:3.13-slim` + docker CLI and compose plugin copied from `docker:cli`.
  Python deps: fastapi (0.165.x), uvicorn, PyYAML (editor validation); `starlette>=1.3.1`
  is pinned explicitly because older versions have known CVEs (checked with pip-audit).
- `docker-compose.yml`: mounts docker.sock and `/opt`, `/home` read-only **at the same
  path** (needed for `up -d` with the original compose files). Port `${PORT:-8095}`.
  `${COMPOSE_DIR:-/docker-compose}` is mounted **read-write**, same path. Host `/` →
  `/host/root` read-only, non-recursive (only for the "Disk /" statvfs).

## Host environment (as of 2026-11)

- Host: Debian, Docker 29.x, Compose v5.x.
- Host ports 8080 and 8090 are taken → default 8095.
- Existing compose projects: `/docker-compose/docker-compose-*.yaml` started via
  `run-*.cmd` (frigate, immich-app, gitea-runner, scp-server; immich's YAML says
  `name: immich` but runs as `-p immich-app`), `/docker-iac/<name>/docker-compose.yaml`
  (forgejo, haproxy, openbao, semaphore, vaultwarden, directory-list),
  this app at `/opt/compose-manager`. `.env-*` files contain secrets — don't print them.
- **Never stop/restart the user's real projects for testing.**
- No `node` on the host. For JS syntax checks use this image (pulled 2026-11-24;
  ~GBs, now cached locally):
  `docker run --rm --network none -v "$PWD/app/static/app.js:/tmp/app.js:ro" docker.gitea.com/runner-images:ubuntu-latest node --check /tmp/app.js`
- Headless browser tests exist (`tests/browser/`, see "Browser tests" below); the
  Playwright image (`mcr.microsoft.com/playwright:v1.56.0-noble`, ~2 GB) is pulled and
  approved by the user. Use them for any UI behaviour you cannot verify by reading code —
  **don't guess at UI bugs without reproducing them** (the terminal auto-scroll took four
  attempts). Layout / looks are still not screenshot-tested.

## Testing workflow

There are no unit / API tests (only the browser tests below). Manual procedure used so far:

```bash
docker build -q -t compose-manager:latest .
docker run -d --name cm-test -p 127.0.0.1:18099:8080 \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v /tmp/claude-1000:/tmp/claude-1000:ro compose-manager:latest
curl -s localhost:18099/api/projects | python3 -m json.tool
# dummy compose project in the session scratchpad for start/stop/restart tests
docker rm -f cm-test        # always clean up
docker compose -p cmtest down
```

For `COMPOSE_DIR` tests: put a `docker-compose-cmtest.yaml`, `run-cmtest.cmd` and
`.env-cmtest` into a scratchpad dir and run the test container with
`-e COMPOSE_DIR=<dir> -v <dir>:<dir>`. Real `/docker-compose` may be mounted `:ro`
for read-only discovery checks (GET only).

Useful dummy project: a busybox `web` service with a healthcheck that becomes healthy
after ~8 s, a plain `worker`, and an `init` service that exits 0 — covers the
starting → running transition and the "exited 0 is fine" rule.

Do **not** redeploy the user's running instance (`docker compose up -d --build`)
unless asked — tell them the command instead.

### Browser tests (`tests/browser/`)

`tests/browser/run.sh` runs every `*.test.mjs` in headless Chromium (Playwright in Docker, host
network, repo mounted read-only; `npm install playwright` is cached in `/tmp/cm-playwright-npm`):

- `term-follow.test.mjs` — self-contained: loads `term.js` + `style.css` into a bare page and
  feeds output in bursts / chunks; desktop + phone viewport. Checks auto-scroll, that a
  user scroll-up is left alone, and that following resumes at the bottom.
  `TERM_JS=/path/term.js tests/browser/run.sh` tests another version (compare with `git show`).
- `exec-follow.test.mjs` — end to end against a RUNNING instance (`BASE_URL`, default
  `127.0.0.1:18099`; project `CM_PROJECT`, default `cmtest`): opens the real `>_` shell, types
  `ls -la …` / `seq`, checks the terminal follows. Setup: dummy compose project `cmtest`
  (busybox `sleep 3600`) + the `cm-test` container from "Testing workflow"; to test an older
  file mount it over `/srv/app/static/<file>`. Clean up afterwards.
- `term-clipboard.test.mjs` — self-contained: `term.js` + `style.css`; mouse-drag selection is
  auto-copied (trimmed), Ctrl+C, right-click paste (+ bracketed), Shift+right click / touch
  long press keep the native menu. Clipboard permissions granted on the context.
- `editor-column.test.mjs` — self-contained: `editor.js` + `style.css` in a bare page; column
  selection keys, typing / Backspace / Delete, Home / End, copy / paste, undo, Esc / click.
- `output-scroll.test.mjs` — self-contained: the real page with a fake API; output box on the
  cards keeps its position across refreshes, Pull follows, scroll-up during Pull (wheel / finger)
  is left alone. Touch = CDP `Input.dispatchTouchEvent` (`synthesizeScrollGesture` does not
  scroll with touch here); the touched point must not be under the fixed bars.
- `container-actions.test.mjs` — self-contained (fake API): Check / Reload buttons by label,
  their results and layout; `SHOTS=<dir>` env saves screenshots.
- `snippets.test.mjs` — end to end like `exec-follow`: `cmtest` with services `web` (busybox, must sort
  first, with some log lines) and `zdeb` (`debian:stable-slim` = bash), `cm-test` with a writable `COMPOSE_DIR`
  containing `snippets.example.yaml` as `snippets.yaml`. `SHOTS=<dir>` as above.
- Verified: the e2e test fails on the pre-fix `term.js` and passes on the fix.
- Add a test here when fixing a UI bug that needs a real browser. Synthetic scroll gestures:
  `page.mouse.wheel` (desktop), a dispatched `touchmove` event (phone) — Playwright's `page.click`
  on `#term` is a real click and reproduces the "tap to focus" case.

## Decisions & rationale

- `stop` instead of `down`: projects are discovered from container labels; after
  `down` they would vanish from the list.
- Pull order is pull → down → up (user asked for down → pull → up; changed for
  shorter downtime and safety on pull failure — explained to the user).
- Start uses `up -d` (applies compose file changes) for projects outside
  `COMPOSE_DIR`; for `COMPOSE_DIR` stacks there is a separate Up button, so Start is
  plain `compose start` there.
- Green only when truly started: healthcheck `healthy`, or no healthcheck and running
  ≥ `START_GRACE_SEC`. Exit code 0 containers don't count as failures.
- The API reports CPU % per core (100 % = 1 core, as `docker stats`); the UI shows the share
  of the host everywhere (`cpuOfHost()`), so figures and bars agree (user's request), with
  cores as the secondary text. Limit figures are relative to the limit.
- Snippets live in one file in `COMPOSE_DIR`, not in container labels / annotations (user's decision):
  no recreate after a change, no `$$` escaping, works for projects outside `COMPOSE_DIR` too.
- App name via env (`APP_NAME`, `APP_SHORT_NAME`) rather than a UI setting.

## Ideas / possible next steps

Mentioned to the user, not requested yet: wide-character support in `term.js`,
rename / new folder in the file browser, UI to browse / restore / empty the trash,
`haproxy -c` / `named-checkconf` validation, Up/Down/edit for projects outside
`COMPOSE_DIR` (e.g. `/docker-iac`).
