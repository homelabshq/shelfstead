# Updating books

![The My library page](../screenshots/02-library.png)

This page is about new releases of the books in your library. To update the app itself, see [Maintenance](maintenance.md#updating-the-app).

## Updating by hand

When Kiwix publishes a newer release, the book is marked **Update available** in **My library**. **Update** downloads the new release next to the old one, so you need space for both. The old file is then marked **Old version** and stays until you delete it.

The app looks for new releases every night. You can change this under **New books and updates** on the [settings page](configuration.md#the-settings-page), or click **Check now** there.

## Automatic updates

Choose one of these under **Update automatically** next to a book in **My library**:

| Choice | What happens |
|--------|--------------|
| No | Nothing is downloaded unless you click **Update** |
| Yes, and keep the old version | New releases are downloaded when the app finds them. You delete old versions yourself |
| Yes, and delete the old version | The same, but older versions of the book are deleted once the new file is complete and checked. This also applies if you click **Update** yourself |

You need space for both versions in any case, because the old one is only deleted at the end.

The choice is remembered per book and version, for example only for Wikipedia without pictures. If you pause or cancel an automatic update, it is not started again. Removing a cancelled one from the Downloads page makes the app forget this, and the next check starts it again.

## Books without updates

The choice is only shown for books that are in the Kiwix catalog. Files are recognized by their name, such as `wikipedia_en_all_maxi_2026-08.zim`, so don't rename them. Other files, such as [saved websites](sources.md#save-a-website), get no updates.
