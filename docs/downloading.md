# Finding and downloading

![The Downloads page](../screenshots/01-downloads.png)

## Searching

The **Find** page searches the Kiwix catalog. The best match comes first, typos are forgiven, and words like "repair" or "travel" find the matching topics. You can narrow the results down by language and topic, and sort them, for example by the smallest download. The language is remembered in your browser.

**Preview online** opens the book on the website of Kiwix, so you can look at it before you download it.

If something is not in the catalog, see [Other sources](sources.md).

## Choosing a version

Many books come in several versions, which differ a lot in size. Choose one above the **Download** button:

| Version | Content | In the file name |
|---------|---------|------------------|
| With pictures | Complete articles with pictures | `maxi` |
| Without pictures | Complete articles without pictures | `nopic` |
| Introductions only | The introduction and infobox of each article | `mini` |

## Following a download

The **Downloads** page shows the progress, the speed and the time left.

| Button | What it does |
|--------|--------------|
| Pause | Stops the download and keeps what has been downloaded so far |
| Resume | Continues from there |
| Cancel | Stops the download and deletes the partial file |
| Try again | Continues a failed download, or starts a cancelled one again |
| Remove | Takes an ended download off the list. A finished file stays in your library, the partial file of a failed download is deleted |

Two downloads run at the same time, and further ones wait. You can change this, set a speed limit or only allow downloads at certain hours on the [settings page](configuration.md#the-settings-page).

After a restart or power cut, downloads continue where they stopped.

## The files

Books from the catalog are downloaded from several mirrors at once. Before a download of 32 MB or more starts, the app tests for a few seconds how fast each mirror is and leaves out the slow ones. It does the same with the servers of the Internet Archive. While the download runs, it looks for faster ones every 5 minutes, unless you have set a speed limit. The data is checked against the checksums from Kiwix, and damaged parts are downloaded again.

While a download is unfinished, its file name ends in `.part`. The file next to it that ends in `.part.aria2` stores the progress. Leave both alone until the download is finished.

The app only accepts a download if at least 1 GB of disk space stays free afterwards.

Finished files show up in **My library** and in kiwix-serve, without restarting it.
