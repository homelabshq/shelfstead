# Notifications

The app can send messages to your phone with the free app [ntfy](https://ntfy.sh).

## Setting it up

1. Install ntfy on your phone and subscribe to a topic. Pick a name nobody can guess, because everyone who knows it can read the messages.
2. Enter the address under **Address of an ntfy topic** on the settings page, for example `https://ntfy.sh/my-secret-topic`, and click **Save settings**.
3. Click **Send a test**. The button appears after saving.

If you run your own ntfy server, use its address instead. To turn notifications off, clear the field and save.

## What you get messages about

- A download is finished
- A download failed
- An automatic update could not be started, for example because the disk is full
- [Saving a website](sources.md#save-a-website) failed

The messages contain the name of the book or the address of the website.
