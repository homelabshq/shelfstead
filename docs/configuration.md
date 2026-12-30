# Configuration

![The settings page](../screenshots/03-settings.png)

There are two places for settings: the `.env` file for ports, folders and the time zone, and the **Settings** page of the app for everything else.

## The `.env` file

It is in the same folder as your `docker-compose.yml`. All values are optional. Run `docker compose up -d` after changing them.

| Variable | Default | Description |
|----------|---------|-------------|
| `TZ` | `UTC` | Time zone for the schedule, the download hours and displayed times, for example `Europe/Berlin` |
| `PUID`, `PGID` | `1000` | User and group that own the downloaded files. Use the output of `id -u` and `id -g` |
| `APP_AUTH` | no login | Name and password for the app, for example `'anna:a long password'`. See [Login](access-and-security.md#login) |
| `APP_PORT` | `3000` | Port of the app |
| `KIWIX_PORT` | `8080` | Port of kiwix-serve |
| `KIWIX_INTERNAL_URL` | off | Lets only people who can open the app read your books. Needs changes to the compose file, see [A login for your books](access-and-security.md#a-login-for-your-books) |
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
| Downloads at a time | `2` | From 1 to 10. Further downloads wait in the queue |
| Speed limit | none | In MB/s, for all downloads together. Leave empty for full speed |
| Only download between | empty | For example 01:00 and 07:00, or 23:00 and 07:00. Outside these hours, downloads wait and continue later. Leave both empty to download at any time |
| Send messages to | off | See [Notifications](notifications.md) |
| Check for new books and updates | Every night | When to get the latest list of books, look for updates and start [automatic updates](updating-books.md#automatic-updates). **At another time** takes a [cron expression](https://crontab.guru) |
| Folder for downloads (Advanced) | `/app/zim-files` | Folder inside the container. Leave it as it is and use `ZIM_DIR` instead |
| Address of Kiwix (Advanced) | automatic | Same as `KIWIX_SERVE_URL` |

**Check now** gets the latest list right away.

An address of Kiwix saved here is used instead of the one from the `.env` file. The field also shows the address from the `.env` file, and saving the page stores it. If you change `KIWIX_SERVE_URL` later and nothing happens, clear the field and save.
