# Troubleshooting

If your problem is not listed here, look at the logs with `docker compose logs shelfstead` and [open an issue](https://github.com/homelabshq/shelfstead/issues).

## Starting

### The container keeps restarting, or a folder is "not writable"

The logs say "readonly database" or "unable to open database file". The `data` or ZIM folder belongs to another user. Compare the output of `ls -ln` with `PUID` and `PGID` in your `.env` file, and fix it with your own ids:

```bash
sudo chown -R 1000:1000 data zim-files
```

If you use `ZIM_DIR`, replace `zim-files` with that folder.

### "port is already allocated"

Another program uses the port. Set `APP_PORT` or `KIWIX_PORT` in the [`.env` file](configuration.md#the-env-file).

### The catalog stays empty

Click **Check now** on the settings page to see the error. The server needs access to `download.kiwix.org`.

## Using the app

### "Read" opens the wrong page or nothing

Clear **Address of Kiwix** under **Advanced** on the settings page and save, unless kiwix-serve has [its own address](access-and-security.md#a-fixed-address-for-kiwix). If you don't use the compose file, `KIWIX_PORT` has to match the port of kiwix-serve.

### Buttons fail with "Forbidden"

Your reverse proxy doesn't pass on the `Host` header, see [Reverse proxy](access-and-security.md#reverse-proxy).

## Downloads

### A download doesn't start

It waits if other downloads are running or if it is outside the download hours. In the second case, the Downloads page says so. If the hours are off, set `TZ` in the `.env` file. The settings page shows the time of the server.

### A download is slow

Check the speed limit on the settings page. Otherwise it depends on your connection and on how busy the mirrors are. The app [chooses the fastest ones](downloading.md#the-files) by itself, and **Too slow? Find a faster source** on the Downloads page tests them again. Downloading fewer files at the same time gives each one more speed.

### "Not enough disk space"

The app counts the space all running and queued downloads still need, plus 1 GB. Delete files or cancel other downloads.

### "Kiwix no longer offers this release"

It was replaced by a newer one. Click **Check now** on the settings page, then download the book again from the Find page.

### "No server could provide an intact copy of the file"

The mirrors are unreachable or their copy is damaged. Click **Try again** later. What is already downloaded and correct is kept.

## Other sources

### "The link doesn't lead to a ZIM file"

The address has to be the one of the file itself, not of a page that offers it. Links that need a login don't work.

### A website stays at "Waiting for Zimit"

Zimit works through the requests of all its users one after the other, so this can take a while.

### A website fails, or pages are missing

The website may block Zimit or work in a way Zimit can't save. It may also be over the [limits of Zimit](sources.md#save-a-website).
