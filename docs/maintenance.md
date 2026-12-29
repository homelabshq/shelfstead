# Maintenance

Run these commands in the folder with your `docker-compose.yml`.

| Task | Command |
|------|---------|
| Update to the latest version | `docker compose pull && docker compose up -d` |
| Show the logs | `docker compose logs -f shelfstead` |
| Check that it is running | `docker compose ps` |
| Stop it | `docker compose down` |
| Start it again | `docker compose up -d` |

## Updating the app

```bash
docker compose pull && docker compose up -d
```

This also updates kiwix-serve. Your settings and files are kept, and running downloads continue afterwards.

### Choosing a version

You get the latest [release](https://github.com/homelabshq/shelfstead/releases) by default. To use something else, change the end of the `image` line in `docker-compose.yml`:

| Image | What you get |
|-------|--------------|
| `shelfstead:latest` | The latest release |
| `shelfstead:1.0` | Only fixes for version 1.0 |
| `shelfstead:1.0.0` | Exactly this version |
| `shelfstead:edge` | Every change right away, before it is released. It can have bugs, so make a [backup](#backup) first |

Going back to an older version is not always possible, because a newer one may have changed the database. Restore a backup from before the update if the older version doesn't start.

## Backup

Your settings, the download list and the choices for automatic updates are in the `data` folder. Stop the app before you copy it:

```bash
docker compose down
cp -a data "data-backup-$(date +%F)"
docker compose up -d
```

Keep a copy of the `.env` file too. Books from the catalog can be downloaded again, but only in their current release. Back up the ZIM files you made yourself or got from [other sources](sources.md), as they may not be available later.

To restore, stop the app, put the `data` folder back and start it again.

## Uninstalling

Run `docker compose down`, then delete the folder. This also deletes your ZIM files, unless `ZIM_DIR` points somewhere else.

## Moving from ZIM Library Manager

Shelfstead was called ZIM Library Manager before. Your `data` and `zim-files` folders keep working.

If you used the image `ghcr.io/homelabshq/zim-library-manager`, get the new compose file in the same folder and start it. `--remove-orphans` removes the container with the old name, which would block the port otherwise:

```bash
curl -fLO https://raw.githubusercontent.com/homelabshq/shelfstead/main/docker-compose.yml
docker compose up -d --remove-orphans
```

If you had changed the compose file, change only the image to `ghcr.io/homelabshq/shelfstead:latest` instead.

If you used the original project, [w3cj/zim-library-manager](https://github.com/w3cj/zim-library-manager):

1. Stop the old container.
2. Follow the [installation](../README.md#installation) in the folder that contains `data` and `zim-files`, but don't start it yet.
3. Hand the files over to your user, since the app no longer runs as root:
   ```bash
   sudo chown -R "$(id -u):$(id -g)" data zim-files
   ```
4. Start it with `docker compose up -d`.
5. If you had set an address for Kiwix, clear it on the settings page to let **Read** follow [the address you are using](access-and-security.md#using-several-addresses).
