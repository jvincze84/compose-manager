# Compose Manager

A small, mobile-first web app (installable as a PWA) for managing the
`docker compose` projects running on a Docker host — from your phone or tablet.

It runs as a container itself and talks to the host's Docker daemon through the
Docker socket.

## Features

- **Two-pane layout** using the whole window: the project list on the left, the
  selected project (or the editor, a log, a shell) on the right. On phones they
  are two screens.
- **Views stay open:** switch between the project page, the editor, a log and a
  shell with the tabs above the right pane; unsaved edits, the running log and the
  shell session are kept. *Back* / ✕ closes the shown view.
- **Project list** with live status, based on `docker compose ls -a`
  (auto-refresh every 10 s, search box, state filter chips), in two collapsible
  groups: with / without a compose file in `COMPOSE_DIR`
- **Accurate status:** a project only turns green once *every* container is
  really up — healthchecks must report `healthy`, containers without a
  healthcheck must have been running for a few seconds
- **Start / Stop / Restart** per project (with confirmation for stop/restart)
- **Compose file directory** (`COMPOSE_DIR`, default `/docker-compose`):
  `docker-compose-*.yaml` files there get **Up / Down / Pull** buttons —
  projects appear even when they have no containers (after `down`)
- **Editor with file browser** for the whole `COMPOSE_DIR`: YAML, JSON,
  HAProxy, INI/TOML, nginx-style configs, shell, BIND, `.env`… with syntax
  highlighting, search / replace, validation and **automatic backups of every change** (the
  original is always kept)
- **Dashboard** (📊): CPU and RAM of every compose project and container, with the
  totals; sortable by RAM, CPU or name
- **Limits and reservations:** where a container has a CPU limit, memory limit or
  memory reservation, its usage is also shown against that (in addition to the
  share of the host); project and total figures count the containers that have one.
  (`reservations.cpus` is not shown: Docker applies no CPU reservation without swarm.)
- **Links** from `compose.manager.url.*` labels, and a **container info card** (click the
  container name): image, command, state, health, networks, mounts, limits, environment
  (values hidden until asked), labels and the raw `docker inspect`
- **Project summary:** running/total containers, CPU, memory (incl. % of host),
  network and disk I/O, PIDs, published ports, compose file path
- **Per-service details:** state, health, image, ports, CPU and memory bars;
  per container **↻ restart** (`docker restart`), **>_ shell** and **Log**
- **HAProxy config check** and **reload** (send a signal) per container, enabled
  with container labels (see *Container labels*)
- **Snippets** (⚡): your own commands from `COMPOSE_DIR/snippets.yaml`, offered on the
  matching containers; run them or insert them into a shell (see *Snippets*)
- **Shell in a container** (`>_`): an interactive terminal (`docker exec -it`;
  auto = `bash` if the image has it, otherwise `sh`, or pick one; optionally
  as **root**) in the browser — colours, `vi`,
  `top`, `less` work; key bar for phones (Esc, Tab, Ctrl, arrows, `|`, `~` …)
- **Live logs** (Server-Sent Events) for a whole project or a single service,
  with tail size, follow and line-wrap options and error/warning highlighting
- **Host status bar** at the bottom: CPU, RAM and disk usage of the host's `/`
  (tap / hover for absolute values and load average)
- Remembered filter, collapsed groups and selected project (localStorage)
- Optional HTTP Basic auth
- Configurable app name (shown when installed on the home screen)

## Quick start

```bash
git clone <this-repo> compose-manager
cd compose-manager
cp .env.example .env      # set AUTH_USER / AUTH_PASSWORD!
docker compose up -d --build
```

Open `http://<host>:8095`.

## Configuration

All settings are environment variables (put them in `.env`, which
`docker-compose.yml` loads automatically).

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8095` | Host port (used by `docker-compose.yml`) |
| `AUTH_USER` / `AUTH_PASSWORD` | *(empty)* | Enables HTTP Basic auth when both are set. **Strongly recommended.** |
| `APP_NAME` | `Compose Manager` | Page title, header and PWA name |
| `APP_SHORT_NAME` | `APP_NAME` (or `Compose`) | Name under the home-screen icon (~12 chars fit) |
| `SELF_PROJECT` | `compose-manager` | Compose project of this app; it cannot be stopped from the UI |
| `START_GRACE_SEC` | `5` | A container without a healthcheck counts as "started" after running this long |
| `STATS_CACHE_SEC` | `4` | How long `docker stats` results are cached |
| `CMD_TIMEOUT` | `300` | Timeout (s) for start/stop/restart/up/down commands |
| `PULL_TIMEOUT` | `1800` | Timeout (s) for the `pull` step of **Pull** |
| `BACKUP_KEEP` | `10` | Previous versions kept per edited file (see *Backups*) |
| `EDIT_EXTENSIONS` | `yaml,yml,json,conf,cfg,cnf,ini,toml,env,txt,md,sh,cmd,bat,xml,properties,service,timer,lua,py,js,css,html,j2,tmpl,template,zone` | Extensions the editor may **write** (everything can be viewed) |
| `EDIT_FILENAMES` | `.env,.env-*,.env.*,Caddyfile,Dockerfile,Makefile,crontab,named.conf*,db.*` | Additional editable file names (glob patterns) |
| `HOST_DISK_PATH` | `/host/root` | Path whose filesystem is shown as "Disk /" in the bottom bar (see below); if missing, the container's own `/` is used |
| `COMPOSE_DIR` | `/docker-compose` | Directory of `docker-compose-*.yaml` / `run-*.cmd` / `.env-*` files (see below) |

### Mounting compose files

`docker-compose.yml` mounts `/opt` and `/home` **read-only at the same path**
as on the host. This matters for **Start**:

- If all compose files of a project are readable inside the container, Start
  runs `docker compose -p <name> -f <files…> up -d --remove-orphans`
  (so changes to the compose file are applied).
- Otherwise it falls back to `docker compose -p <name> start`, which only works
  if the containers still exist.

If your compose projects live elsewhere, add those directories to `volumes`
(same path inside and outside, `:ro` is enough). Relative bind mounts and
`.env` files next to the compose file keep working because the paths are
identical. Variables exported only in your host shell are **not** visible
to the container.

### Host status bar

CPU (`/proc/stat`), RAM (`/proc/meminfo`, `MemTotal − MemAvailable`) and the
load average are not namespaced, so the container sees the host's values without
any setup. For **Disk /** `docker-compose.yml` mounts the host's `/` at
`/host/root` **read-only and non-recursively** (`bind.recursive: disabled`, needs
Docker ≥ 25): only the root filesystem itself is visible there, other mounts
(`/proc`, `/home`, …) appear as empty directories. Without that mount the bar shows
the container's `/` (usually the filesystem of `/var/lib/docker`), the tooltip says so.

### Compose file directory (`COMPOSE_DIR`)

Mount it **read-write at the same path** as on the host (relative bind mounts
such as `./data/...` are resolved by the Docker daemon on the host).

| File | Meaning |
|---|---|
| `docker-compose-<key>.yaml` / `.yml` | one project ("stack") each |
| `run-<key>.cmd` / `.sh` *(optional)* | the command you used to run it, e.g. `docker-compose -p immich-app -f /docker-compose/docker-compose-immich.yaml --project-directory /docker-compose --env-file=/docker-compose/.env-immich up -d`. It is **never executed** — only `-p`, `-f`, `--project-directory`, `--env-file` and `--profile` are read from it (matched to the YAML through `-f`). |
| `.env-<key>`, `.env-<key>-*` | editable env files of the stack |

Without a `run-*.cmd`: project name = the YAML's top-level `name:` or `<key>`,
project directory = `COMPOSE_DIR`, `--env-file .env-<key>` if it exists.

For these projects:

- **Up** = `docker compose <args> up -d --remove-orphans`,
  **Down** = `… down --remove-orphans` (volumes are kept),
  **Start** = plain `compose start` (use Up to apply file changes).
- **Pull** = `pull` → `down --remove-orphans` → `up -d --remove-orphans`, with
  live output on the project page. Images are pulled *before* the project is taken
  down, so downtime is short and a failed pull (registry down, bad tag) leaves
  the project running untouched. The job runs server-side: closing the page or
  losing the connection does not leave the project stopped half-way. Not
  available for the app's own project.
- **Edit** (✎ on the project page) opens the editor with the project's YAML and
  `.env-*` files; see *Editor* below.

### Editor (`✎ Editor` button)

An editor next to the project list, with a **file browser** for the whole `COMPOSE_DIR`
(on phones the file list slides over the editor; 📁 toggles it). On wide screens
drag the divider to give long file names more room (double click = default).

- **Everything is shown, only whitelisted files are editable**
  (`EDIT_EXTENSIONS`, `EDIT_FILENAMES`). Other text files open read-only;
  binary, non-UTF-8 and >1 MiB files are not displayed. Symlinks pointing
  outside `COMPOSE_DIR`, `..` and the backup directory are refused.
- Dependency-free code editor (no CDN, works offline as a PWA): syntax
  highlighting for **YAML, JSON, `.env`, HAProxy, INI/TOML/systemd,
  nginx/Caddyfile/Dockerfile-style configs, shell, BIND `named.conf*` and DNS
  zone files** (`db.*`, `*.zone`), detected from the file name (can be
  overridden in the footer); line numbers; auto-indent (YAML
  `key:` / list continuation, after `{ [ (`, after HAProxy section lines);
  the indent unit (2/4 spaces or TAB) is detected from the file;
  Tab / Shift+Tab block indent, Ctrl+/ comment toggle (`#`, `//` in
  `named.conf`, `;` in zone files), Ctrl+S save; TABs are flagged in YAML.
  CRLF line endings are preserved.
- **Find / replace** (🔍, Ctrl+F, Ctrl+H): matches are highlighted, the
  counter shows `current/total`; Enter / Shift+Enter or F3 / Shift+F3 step
  through them; match case (`Aa`) and regular expressions (`.*`, `$1` in the
  replacement) are optional. Replace / All work only on editable files and
  can be undone with Ctrl+Z (All is a single undo step).
- **Selecting a word highlights all its occurrences** (whole words only when
  a whole word is selected, case-sensitive; any single-line selection works);
  the footer shows the count (`3× ✎`). Hidden while the find bar is open.
- **Edit all occurrences at once:** tap `3× ✎` (or press Ctrl+Shift+L) while
  they are highlighted; typing, Backspace / Delete and paste then change every
  occurrence (one Ctrl+Z undoes a keystroke everywhere). Tapping another
  occurrence continues there. Esc, tapping `✎` again, Enter, Tab, undo or
  moving the cursor outside the occurrences ends it.
- **Column (block) selection:** Ctrl+Alt+arrows (or Alt+Shift+arrows, e.g. where the
  desktop uses Ctrl+Alt+arrows for workspaces) select a rectangle starting at the
  cursor; typing, Backspace / Delete, Tab and paste then edit every line of it
  (one Ctrl+Z undoes it). Left / Right move all cursors, Home / End put them at
  the start / end of every line. Ctrl+C / Ctrl+X copy / cut the block; pasting as
  many lines as the block has puts one on each line. Shift+Tab and Ctrl+/ act on
  the block's lines. Esc, Enter, undo or clicking elsewhere ends it. TABs count
  as 4 columns.
- **✓ Check** validates without saving: `docker compose config -q` for files
  used by a stack (`-f` / `--env-file`), YAML parse for other `.yaml/.yml`,
  JSON parse for `.json`. Errors mark and jump to the offending line. Saving
  runs the same check and asks before writing an invalid file. A concurrent
  change on disk is detected (HTTP 409).
- **Tabs**: opening a file from the browser (or the project quick select) opens
  it in a new tab; opening an already open file just switches to it. Each tab
  keeps its own unsaved text, scroll position, cursor, syntax mode and output.
  A ● marks tabs with unsaved changes, ✕ (or a middle click) closes a tab and
  asks first if it has changes. **Close all** (right end of the tab bar) closes
  only the tabs without unsaved changes; modified ones stay open. Leaving the editor with unsaved tabs asks once.
  The open tabs are reopened next time on wide screens. Note: the undo history
  (Ctrl+Z) is per switch — it starts fresh when you come back to a tab.
- **↩ Discard** (next to Save) throws the unsaved changes away and reloads the
  file from disk (so it also resolves the "file changed on disk" conflict).
- **Save + Up** appears for files used by a stack.
- **＋ New file** creates an empty file in the current directory. Only
  whitelisted file types can be created and existing files are never
  overwritten. A new top-level `docker-compose-<key>.yaml` starts from a small
  `services:` template and immediately shows up as a project (Up to start it).
  The new file gets the owner of its directory.
- **⧉ Duplicate** copies the open file under a new name in the same directory
  (same owner and permissions, never overwrites; the new name must be an
  editable type).
- **🗑 File** / **🗑 Dir** delete the open file / the current directory after a
  confirmation (a non-empty directory asks a second time). Nothing is erased:
  the item is *moved* to `<COMPOSE_DIR>/.compose-manager-backup/.trash/<timestamp>/<path>`
  (root-only). To undo, move it back on the host. The trash is never pruned.
- Files are rewritten in place, so owner and permissions are preserved.

### Container labels (Check / Reload)

Two optional labels add buttons to a container's row (usable while it is running):

| Label | Button |
|---|---|
| `compose.manager.url.<name>` | A link (`http://` or `https://` only) shown on the project page under *Ports*, with a 🔗 on the container; `<name>` is its title, e.g. `compose.manager.url.public: "https://example.com"`. |
| `haproxy.config.location` | **Check** runs `haproxy -c -f <value>` in the container and shows on the project page that the config is OK, or the error messages (warnings too). The value is the path **inside the container**. |
| `compose.manager.reload.signal` | **Reload** sends this signal to the container after a confirmation (`docker kill -s <value>`), e.g. `HUP` or `SIGUSR2`. |

```yaml
services:
  haproxy:
    image: haproxy:lts
    volumes:
      - ./haproxy:/usr/local/etc/haproxy:ro
    labels:
      haproxy.config.location: /usr/local/etc/haproxy/haproxy.cfg
      compose.manager.reload.signal: SIGUSR2
```

Labels are fixed when a container is created: recreate it (**Up**) after adding them.
Reload only reports whether the signal was sent; whether the service accepted the new
config is in its log. It does not run Check first.

### Snippets (⚡)

Frequently used commands live in one file, `COMPOSE_DIR/snippets.yaml`. Create it in the editor
with **＋ New file** (it starts from a template). Changes apply at once, containers are not recreated.

```yaml
- name: List databases
  match: { image: "*postgres*" }
  run: psql -U "$POSTGRES_USER" -l

- name: Flush cache
  match: { project: immich-app, service: redis }
  run: redis-cli FLUSHALL
  confirm: true

- name: Who and how long
  run: |
    whoami
    uptime
```

| Key | Meaning |
|---|---|
| `name`, `run` | Title and shell script (required). `$` needs no escaping. |
| `match` | `project`, `service`, `container`, `image`: a glob pattern or a list of them (any may match). All given keys must match; the image is compared as a whole, so use `*postgres*`. Without `match` the snippet is offered on every container. |
| `user` | Run as this user (`root`, `1000`, `user:group`) instead of the container's default |
| `confirm` | `true`: ask before **Run** |
| `timeout` | Seconds (max 86400); after that the command is killed in the container. Default: no limit |

Containers with a matching snippet get a **⚡** button (usable while they are running):

- **▶ Run** executes it with `sh -c` in the container and opens a window with the **live output**,
  the elapsed time and at the end the exit code. **■ Stop** ends the command in the container.
  - The command runs on the server: closing the window or the page, or losing the connection does
    not stop it. Meanwhile the button is **⏳** and opens the output again.
  - **Last runs** in the ⚡ window lists the last 5 runs of the container (start, duration, result);
    tap one to see its output. They are kept in memory only: an app restart clears them, and the
    oldest ones go earlier if all outputs together exceed 32 MiB.
  - One run per container at a time; the last 1 MiB of the output is kept.
  - There is no input and no terminal. Some programs hold back (buffer) their output when it is not
    a terminal, so it arrives in larger pieces; use **>_** for those.
- **>_** opens a shell with the command typed in but **not started**, for interactive commands or
  ones you want to change first. In shells without bracketed paste (`sh`, bash < 5.1) a multi-line
  snippet is inserted as `eval '…'`, because a plain newline would already start it.

Invalid entries are skipped and listed in the ⚡ dialog (shown on every container then); the editor's
**✓ Check** and Save report them too. Don't put secrets into the file: the commands are sent to the browser.

### Shell in a container (`>_`)

Each container row has a **>_** button (only for running containers). It opens
a full-screen terminal running `docker exec -it <container> <shell>` on a
pseudo-terminal inside the app (`TERM=xterm-256color`).

- **Shell** (header): `auto` (bash if the image has it, otherwise sh),
  `bash` or `sh`. **root** runs it as root (`docker exec -u 0`) instead of
  the container's default user. Changing either opens a new shell; both are
  remembered.

- The terminal emulator is built in (no library, works offline): cursor
  movement, colours (16 / 256 / true colour), the alternate screen (`vi`,
  `less`, `top`, `htop`), line drawing, application cursor keys, bracketed
  paste. Wide (CJK / emoji) characters are treated as one column.
- The size follows the window (`stty size` is kept up to date); **A− / A+**
  (key bar) changes the font size (remembered).
- Phones: tap the terminal to bring up the keyboard; the key bar adds Esc,
  Tab, a sticky **Ctrl** (applies to the next key), ^C, ^D, arrows and a few
  symbols, and **Paste** (clipboard; needs HTTPS). Desktop: selecting text
  with the mouse copies it to the clipboard automatically (trailing blanks
  trimmed), **right click pastes** (needs HTTPS / localhost and the browser's
  clipboard permission; Shift+right click opens the normal menu). Ctrl+C
  copies when text is selected, otherwise it is sent to the shell; Ctrl+V pastes.
- Output streams over SSE, keystrokes are sent with POST — plain HTTP, so
  basic auth and reverse proxies need no WebSocket setup.
- The shell is ended when you close the view, close the tab, or after 60 s
  without a connected page (e.g. lost network). Since stopping `docker exec`
  does not stop the process in the container, every shell is started with a
  `CM_EXEC=<random>` environment variable and on close every process carrying
  it (the shell and what it started) gets `SIGHUP`, then `SIGKILL`.
  Processes that drop their environment (e.g. `su -`, `sudo -i`) are not
  caught. Background jobs started with `nohup … &` are killed too.
- At most 8 shells at a time. Containers without `sh` (distroless images)
  can't be used.

### Backups

Every save backs up the previous content first, in
`COMPOSE_DIR/.compose-manager-backup/<same relative path>`:

- `<file>.original` — the content before the **first** save through this app
  (or the oldest backup that already existed). **Never pruned.**
- `<file>.<YYYYmmdd-HHMMSS-µs>` — the content before each later save; the last
  `BACKUP_KEEP` (default 10) are kept per file.
- The directory is root-only (`0700`), since `.env` files hold secrets.
  Saving identical content creates no backup.

In the editor, **🕘** lists them (⭐ = original). Tapping one loads it into the
editor *without* touching the file — **Save** restores it (backing up the
current version first), "Current" discards it. **±** shows a unified diff
between that backup and the editor's current content.

## How it works

- Projects are discovered from Docker container labels
  (`com.docker.compose.project`, `…config_files`, …) via `docker compose ls -a`.
  The app stores no state of its own.
- **Stop** uses `docker compose stop`, not `down`: containers are kept, so the
  project stays in the list and can be started again. After a `down` a project
  disappears, because its containers (and their labels) are gone.
- Status comes from `docker inspect` of every compose container:

  | State | Meaning |
  |---|---|
  | 🟢 running | all containers up (healthy / past the grace period) |
  | 🔵 starting | a container is `created`, `health: starting` or within the grace period |
  | 🟡 unhealthy | running, but a healthcheck reports `unhealthy` |
  | 🟡 partial | a container exited with a non-zero code, is restarting, dead or paused |
  | 🔴 stopped | nothing is running |

  Containers that exited with code 0 (init/migration jobs) don't spoil
  a green status. One-off `docker compose run` containers are ignored.

### API

| Method & path | Description |
|---|---|
| `GET /api/projects` | Projects with state |
| `GET /api/projects/{name}/services` | Containers of a project (`compose ps -a`) |
| `POST /api/projects/{name}/{start\|stop\|restart\|up\|down}` | Run an action, returns command output (`up`/`down` only for `COMPOSE_DIR` stacks) |
| `POST /api/projects/{name}/pull` | pull → down → up; NDJSON stream of `{"step"}`, `{"line"}`, final `{"done", "ok"}` (409 if already running) |
| `GET /api/fs/list?path=` | Directory listing (paths are relative to `COMPOSE_DIR`), `editable` per entry |
| `GET /api/fs/file?path=` | File content + `hash`, `editable`, `binary`, `eol`, `stacks` using it |
| `POST /api/fs/duplicate` | Copy `{path, name}` in the same directory |
| `POST /api/fs/delete` | `{path, recursive}`: move to the trash (409 `nonEmpty` for a directory without `recursive`) |
| `POST /api/fs/new` | Create `{dir, name}` (whitelisted types only; 409 if it exists) |
| `PUT /api/fs/file` | Save `{path, content, hash, force, eol}`; 422 if validation fails, 409 on conflict, 403 if not whitelisted |
| `POST /api/fs/validate` | Validate `{path, content}` without saving (`ok`, `checked`, `output`, `line`) |
| `GET /api/fs/backups?path=` | Backups, newest first, `original` last |
| `GET /api/fs/backup?path=&id=` | Content of one backup (`id` = timestamp or `original`) |
| `POST /api/fs/diff` | Unified diff of `{path, id}` backup vs. `{content}` |
| `GET /api/projects/{name}/logs?tail=200&follow=true&service=` | Log stream (SSE) |
| `POST /api/projects/{name}/containers/{container}/restart` | `docker restart` one container of the project |
| `POST /api/projects/{name}/containers/{container}/haproxy-check` | `haproxy -c -f <haproxy.config.location>` in the container → `{ok, command, output}` (200 for an invalid config too; 400 without the label) |
| `POST /api/projects/{name}/containers/{container}/reload` | Send the `compose.manager.reload.signal` signal (400 without the label) |
| `POST /api/projects/{name}/containers/{container}/snippet` | Start a snippet `{id}` (from `/services`) → `{id, name, running}` of the run; 409 if one is running in the container or `snippets.yaml` has changed |
| `GET /api/snippet-runs/{id}/stream` | Output of a run from its beginning (SSE: `info`, `{text, skipped}` messages, `end` with `{ok, code, reason, seconds}`); resumes with `Last-Event-ID` |
| `POST /api/snippet-runs/{id}/stop` | End the command |
| `POST /api/projects/{name}/containers/{container}/exec` | Start a shell `{cols, rows, shell: auto\|bash\|sh, root, user}` → `{id}` (running containers only, 429 above 8 shells) |
| `GET /api/exec/{id}/stream` | Terminal output (SSE, JSON strings); `event: end` with the exit code |
| `POST /api/exec/{id}/input` | Keystrokes `{data}` |
| `POST /api/exec/{id}/resize` | Terminal size `{cols, rows}` |
| `POST /api/exec/{id}/close` | End the shell |
| `GET /api/projects/{name}/containers/{container}/inspect` | `docker inspect` of one container |
| `GET /api/stats` | CPU / memory / IO per project and container |
| `GET /api/node` | Host CPU %, load average, RAM and disk (`HOST_DISK_PATH`) usage |

## PWA / installing on a phone

"Add to Home Screen" and the service worker require **HTTPS** (or
`localhost`), so put the app behind a reverse proxy (Traefik, Caddy,
Nginx Proxy Manager, …). Disable response buffering for the log stream
and the shell output (nginx: `proxy_buffering off;` — the app also sends
`X-Accel-Buffering: no`).

The app name is captured at install time; after changing `APP_NAME`
reinstall the app (Chrome on Android may also update it by itself later).

## Security

Access to `/var/run/docker.sock` is effectively **root on the host**.
Always set `AUTH_USER` / `AUTH_PASSWORD` and do not expose the app directly to
the internet — use a VPN (WireGuard, Tailscale, …) or an authenticating
reverse proxy. The **>_ shell** button gives a shell in any of your compose
containers to whoever can open the app.

## Development

```
app/main.py            FastAPI backend (wraps the docker / docker compose CLI)
app/static/            Frontend: plain HTML/CSS/JS, no build step
  index.html           {{APP_NAME}} placeholders are filled in by the backend
  app.js, style.css     project list, actions, log view
  files.js, editor.js  file browser + code editor
  term.js, exec.js     terminal emulator + shell view
  snippets.js          snippet dialog (⚡) and live output
  sw.js                service worker (bump CACHE when static files change)
  manifest.webmanifest name/short_name are overridden by the backend
tests/browser/        headless-Chromium tests (Playwright in Docker): tests/browser/run.sh
Dockerfile             python:slim + docker CLI & compose plugin from docker:cli
docker-compose.yml     deployment
```

Rebuild and redeploy:

```bash
docker compose up -d --build
```
