# Configuration

![The settings page](../screenshots/03-settings.png)

There are two places for settings: the `.env` file for ports, folders and the time zone, and the **Settings** page of the app for everything else.

## The `.env` file

It is in the same folder as your `docker-compose.yml`. All values are optional. Run `docker compose up -d` after changing them.

| Variable | Default | Description |
|----------|---------|-------------|
| `TZ` | `UTC` | Time zone for the schedule, the download hours and displayed times, for example `Europe/Berlin` |
| `PUID`, `PGID` | `1000` | User and group that own the downloaded files. Use the output of `id -u` and `id -g` |
| `APP_PORT` | `3000` | Port of the app |
| `KIWIX_PORT` | `8080` | Port of kiwix-serve |
| `ZIM_DIR` | `./zim-files` | Folder on your server for the ZIM files |
| `KIWIX_SERVE_URL` | automatic | Fixed address for the **Read** buttons, see [Access and security](access-and-security.md#a-fixed-address-for-kiwix) |

For example, to store the files on an external disk and use port 8090 for kiwix-serve:

```bash
ZIM_DIR=/mnt/storage/zim
KIWIX_PORT=8090
```

The folder has to exist and belong to the user from `PUID`. Files you already have are not moved, so copy them to the new folder yourself.

## The settings page

Click **Save settings** at the bottom after changing something.

| Setting | Default | Description |
|---------|---------|-------------|
| Folder | `/app/zim-files` | Folder inside the container. Leave it as it is and use `ZIM_DIR` instead |
| Downloads at a time | `2` | From 1 to 10. Further downloads wait in the queue |
| Speed limit | `0` | In MB/s, for all downloads together. 0 means no limit |
| Only download between | empty | For example 01:00 and 07:00, or 23:00 and 07:00. Outside these hours, downloads wait and continue later. Leave both empty to download at any time |
| Address of Kiwix | automatic | Same as `KIWIX_SERVE_URL` |
| Address of an ntfy topic | off | See [Notifications](notifications.md) |
| Check for new versions | Every night | When to get the latest catalog, look for updates and start [automatic updates](updating-books.md#automatic-updates). **Custom** takes a [cron expression](https://crontab.guru) |

**Check now** gets the latest catalog right away.

An address of Kiwix saved here is used instead of the one from the `.env` file. The field also shows the address from the `.env` file, and saving the page stores it. If you change `KIWIX_SERVE_URL` later and nothing happens, clear the field and save.
