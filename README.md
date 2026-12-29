# ZIM Library Manager

Download Wikipedia, Stack Exchange, Project Gutenberg and thousands of other sites for offline use, and manage them from your browser.

[Kiwix](https://kiwix.org) publishes whole websites as single `.zim` files. This app lets you search that catalog, download files to your home server and keep them up to date. It is set up together with [kiwix-serve](https://github.com/kiwix/kiwix-tools), which lets every device on your network read them.

![browse](./screenshots/00-browse.png)

**Contents:** [Features](#features) · [Installation](#installation) · [First steps](#first-steps) · [Configuration](#configuration) · [Everyday use](#everyday-use) · [Maintenance](#maintenance) · [Security](#security) · [Troubleshooting](#troubleshooting)

## Features

- Search the Kiwix catalog by text, language, category and tag
- Download queue with progress, speed, pause, resume and cancel
- Picks the fastest mirror for large files, and tries others if one fails
- Interrupted downloads continue after a restart or power cut
- Shows which of your files have a newer release
- New downloads appear in kiwix-serve without restarting it

## Installation

### What you need

- A 64-bit computer or server: Intel/AMD, or ARM such as a Raspberry Pi 4 or 5
- [Docker](https://docs.docker.com/engine/install/) with the Compose plugin (`docker compose version` should print a version)
- Enough disk space. Files range from under 1 MB to over 100 GB, and the app always keeps 1 GB free

### 1. Create the folders

```bash
mkdir -p zim-library-manager/data zim-library-manager/zim-files
cd zim-library-manager
```

Create them yourself as shown. Otherwise Docker creates them as root and the app can't write to them.

### 2. Download the compose file

```bash
curl -o docker-compose.yml https://raw.githubusercontent.com/homelabshq/zim-library-manager/main/docker-compose.example.yml
```

### 3. Create the settings file

Create a file named `.env` in the same folder:

```bash
# Your time zone
TZ=Europe/Berlin

# Your user and group id: the output of "id -u" and "id -g"
PUID=1000
PGID=1000
```

If port 3000 or 8080 is already in use, or the files should go to another disk, see [Configuration](#configuration) before you continue.

### 4. Start it

```bash
docker compose up -d
```

| Address | What it is |
|---------|------------|
| `http://<your-server>:3000` | ZIM Library Manager: find and download content |
| `http://<your-server>:8080` | kiwix-serve: read what you have downloaded |

Both start again automatically when the server reboots.

## First steps

1. Open `http://<your-server>:3000`. The catalog is downloaded on the first start, so if it is empty, wait a minute and reload the page.
2. Pick a language, search for something and click **Download**. A small file is good for a first try.
3. Follow the progress on the **Downloads** page.
4. When it is finished, open **Library** and click **View** to read it.

Many books come in several variants with the same title. The name below the title tells them apart:

| Name contains | Content |
|---------------|---------|
| `maxi` | Complete articles with pictures |
| `nopic` | Complete articles without pictures |
| `mini` | Only the introduction and infobox of each article |

## Configuration

### The `.env` file

All of these are optional. Run `docker compose up -d` after changing them.

| Variable | Default | Description |
|----------|---------|-------------|
| `KIWIX_SERVE_URL` | automatic | Fixed address for the **View** buttons, see [Using several addresses](#using-several-addresses) |
| `TZ` | `UTC` | Time zone for the sync schedule and displayed times |
| `PUID`, `PGID` | `1000` | User and group that own the downloaded files |
| `APP_PORT` | `3000` | Port of ZIM Library Manager |
| `KIWIX_PORT` | `8080` | Port of kiwix-serve |
| `ZIM_DIR` | `./zim-files` | Folder on your server for the ZIM files |

For example, to store the files on an external disk and use port 8090 for kiwix-serve:

```bash
ZIM_DIR=/mnt/storage/zim
KIWIX_PORT=8090
```

The folder has to exist and belong to the user from `PUID`.

### The settings page

| Setting | Default | Description |
|---------|---------|-------------|
| Download Folder | `/app/zim-files` | Folder inside the container. Leave it as it is and use `ZIM_DIR` instead |
| Kiwix-Serve URL | automatic | Same as `KIWIX_SERVE_URL` |
| Simultaneous Downloads | `2` | Further downloads wait in the queue |
| Catalog Sync Schedule | `0 0 * * *` | When to refresh the catalog and check for updates, as a [cron expression](https://crontab.guru). The default is every day at midnight |

A Kiwix-Serve URL saved here is used instead of the one from the `.env` file.

### Using several addresses

You can open the app through any address that reaches your server, without setting anything up. The **View** buttons use the same address with the port of kiwix-serve:

| You open | View opens |
|----------|------------|
| `http://192.168.1.10:3000` | `http://192.168.1.10:8080` |
| `http://myserver.local:3000` | `http://myserver.local:8080` |
| `http://myserver:3000` (e.g. Tailscale) | `http://myserver:8080` |

Names ending in `.local` need Avahi (mDNS) on the server and only work in your home network. Short Tailscale names need MagicDNS.

If you use a reverse proxy or HTTPS, kiwix-serve usually has an address of its own. Set it as `KIWIX_SERVE_URL`, for example `https://kiwix.example.com`. **View** then always opens that address.

## Everyday use

### Pausing and cancelling

**Pause** keeps what has been downloaded so far, and **Resume** continues from there. **Cancel** deletes the partial file. While a download is running, its file name ends in `.part`.

### Updating a book

When Kiwix publishes a newer release, the book gets an **Update Available** badge. **Update** downloads the new release next to the old one, so you need space for both. The old file is then marked **Old Version** and stays until you delete it.

Updates are never downloaded without you clicking the button.

### Adding ZIM files you already have

Copy them into the `zim-files` folder, then click **Rescan Library** on the Library page. Keep the original file names, because updates are recognized by them.

## Maintenance

Run these commands in the folder with your `docker-compose.yml`.

| Task | Command |
|------|---------|
| Update to the latest version | `docker compose pull && docker compose up -d` |
| Show the logs | `docker compose logs -f zim-library-manager` |
| Check that it is running | `docker compose ps` |
| Stop it | `docker compose down` |

**Backup:** your settings and download list are in the `data` folder. Stop the app before you copy it. The ZIM files can always be downloaded again.

**Uninstall:** run `docker compose down`, then delete the folder. This also deletes your ZIM files, unless `ZIM_DIR` points somewhere else.

### Switching from the original project

This is a fork of [w3cj/zim-library-manager](https://github.com/w3cj/zim-library-manager), and your existing `data` and `zim-files` folders keep working:

1. Stop the old container.
2. Follow the [installation](#installation) in the folder that contains `data` and `zim-files`.
3. Before starting, hand the files over to your user, since the app no longer runs as root:
   ```bash
   sudo chown -R "$(id -u):$(id -g)" data zim-files
   ```
4. If you had set a Kiwix-Serve URL, clear it on the settings page to let **View** follow [the address you are using](#using-several-addresses).

## Security

There is no login. Anyone who can open the app can download and delete files, so **don't make it reachable from the internet**.

To use it away from home, connect through a VPN such as WireGuard or Tailscale, or put it behind a reverse proxy that asks for a password. The proxy has to pass on the original `Host` header. Caddy and Traefik do this by default; for nginx, add:

```nginx
proxy_set_header Host $http_host;
```

## Troubleshooting

**The container keeps restarting with "readonly database" or "unable to open database file", or a folder is "not writable"**
The `data` or ZIM folder belongs to another user. Compare `ls -ln` with `PUID` and `PGID`, and fix it with `sudo chown -R 1000:1000 data zim-files`, using your own ids.

**"port is already allocated"**
Another program uses the port. Set `APP_PORT` or `KIWIX_PORT` in the `.env` file.

**The catalog stays empty**
Click **Sync Catalog Now** on the settings page to see the error. The server needs access to `download.kiwix.org`.

**"View" opens the wrong page or nothing**
Clear the Kiwix-Serve URL on the settings page, unless kiwix-serve has its own address. If you don't use the compose file, `KIWIX_PORT` has to match the port of kiwix-serve.

**Buttons show "Forbidden"**
Your reverse proxy doesn't pass on the `Host` header, see [Security](#security).

**"Not enough disk space"**
The app counts the space all running and queued downloads still need, plus 1 GB. Delete files or cancel other downloads.

**"Kiwix no longer offers this release"**
It was replaced by a newer one. Sync the catalog on the settings page and download the book again.

**A download is slow**
Pause and resume it. For large files this compares the mirrors again.

**Something else?**
Look at the logs with `docker compose logs zim-library-manager` and [open an issue](https://github.com/homelabshq/zim-library-manager/issues).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) to run the project from source.

## License

[MIT](LICENSE), based on [zim-library-manager](https://github.com/w3cj/zim-library-manager) by w3cj.
