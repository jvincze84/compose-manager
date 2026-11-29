# Ansible: update compose-manager

Replaces the image tag in `/docker-compose/docker-compose-compose-manager.yaml`
on every host of the `compose_manager` inventory group, then recreates the
project (`docker pull` → `down` → `up -d`) and waits until the container runs
the new image. Hosts are updated one at a time (`serial: 1`).

```bash
cp inventory.example.ini inventory.ini   # edit hosts
ansible-playbook -i inventory.ini update-compose-manager.yml -e cm_version=v2.3.0
```

- Dry run: add `--check --diff`.
- The image is pulled **before** the file is changed: an unknown tag fails the
  host without touching anything.
- If the file already has the requested image, nothing is restarted
  (`-e cm_force_restart=true` to recreate anyway).
- The original file is kept next to it as `docker-compose-compose-manager.yaml.<timestamp>~`.

| Variable | Default |
|---|---|
| `cm_version` | — (required) |
| `cm_image_repo` | `registry.rp.vincze.work/compose-manager` |
| `cm_hosts` | `compose_manager` |
| `cm_serial` | `1` |
| `cm_project` | `compose-manager` (also the container name) |
| `cm_project_dir` | `/docker-compose` |
| `cm_compose_file` | `{{ cm_project_dir }}/docker-compose-compose-manager.yaml` |
| `cm_compose_cmd` | `docker-compose` (or `"docker compose"`) |
| `cm_force_restart` | `false` |

Runs with `become: true` (writing `/docker-compose` and using docker).
