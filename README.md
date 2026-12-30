<img src="public/images/logo.svg" alt="" width="96" height="96">

# Shelfstead

Find, download and update [Kiwix](https://kiwix.org) files such as Wikipedia, Stack Exchange and Project Gutenberg, and read them offline on every device in your network.

![The search page](./screenshots/00-browse.png)

## Features

- Search the Kiwix catalog by topic and language, even with typos
- Download queue with pause and resume. It uses several of the fastest mirrors at once, continues after a restart and checks every file
- Automatic updates for the books you choose
- Speed limit and download hours, for example only at night
- Files from any link or the Internet Archive, and whole websites saved as a ZIM file
- Notifications on your phone when a download finishes or fails
- Works on phones, and follows the light or dark mode of your device
- Comes with [kiwix-serve](https://github.com/kiwix/kiwix-tools) to read the files. New downloads show up there by themselves

## Installation

You need [Docker](https://docs.docker.com/engine/install/) with the Compose plugin on a 64-bit computer (Intel/AMD, or ARM such as a Raspberry Pi 4 or 5). Files range from under 1 MB to over 100 GB, so check your disk space.

**1. Create the folders and get the compose file.** Create the folders yourself as shown, otherwise they belong to root and the app can't write to them.

```bash
mkdir -p shelfstead/data shelfstead/zim-files
cd shelfstead
curl -fLO https://raw.githubusercontent.com/homelabshq/shelfstead/main/docker-compose.yml
```

**2. Create the settings file.** Replace `Europe/Berlin` with your time zone.

```bash
echo "TZ=Europe/Berlin" > .env
echo "PUID=$(id -u)" >> .env
echo "PGID=$(id -g)" >> .env
```

To use other ports than 3000 and 8080, or another disk for the files, see [Configuration](docs/configuration.md).

**3. Start it.**

```bash
docker compose up -d
```

Both parts start again by themselves when the server reboots.

> **Security:** anyone in your network can open the app unless you set a [login](docs/access-and-security.md#login). Don't make it reachable from the internet. See [Access and security](docs/access-and-security.md).

## First steps

1. Open `http://<your-server>:3000`. Getting the catalog takes about a minute the first time.
2. Search for something and click **Download**. A small file is good for a first try.
3. Follow the progress on the **Downloads** page.
4. When it is finished, open **My library** and click **Read**. This opens kiwix-serve, which is at `http://<your-server>:8080`.

## Updating

Run this in the folder with your `docker-compose.yml`:

```bash
docker compose pull && docker compose up -d
```

## Documentation

- [Configuration](docs/configuration.md): ports, folders, time zone and the settings page
- [Access and security](docs/access-and-security.md): several addresses, VPN, reverse proxy
- [Finding and downloading](docs/downloading.md): versions of a book, pause and cancel
- [Updating books](docs/updating-books.md): new releases and automatic updates
- [Other sources](docs/sources.md): websites, links, the Internet Archive and your own files
- [Notifications](docs/notifications.md): messages on your phone
- [Maintenance](docs/maintenance.md): logs, backup, uninstalling, moving from ZIM Library Manager
- [Troubleshooting](docs/troubleshooting.md): error messages and what to do

To run the project from source, see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE-MIT) or [Apache 2.0](LICENSE-APACHE), whichever you prefer. Based on [zim-library-manager](https://github.com/w3cj/zim-library-manager) by w3cj, which is MIT licensed. Parts from other projects are listed in [THIRD-PARTY-LICENSES](THIRD-PARTY-LICENSES).

Shelfstead is an independent project and not affiliated with Kiwix.
