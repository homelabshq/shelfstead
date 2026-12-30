# Other sources

The **Add more** page has three ways to get files that are not in the Kiwix catalog. You can also [add files you already have](#adding-zim-files-you-already-have). All of them show up in your library and in kiwix-serve like other books. Only files that are also in the Kiwix catalog get updates.

The app checks that a file arrived undamaged. It can't tell whether the content is trustworthy.

## Save a website

Enter an address, and [Zimit](https://zimit.kiwix.org), a free service by Kiwix, turns the website into a ZIM file. This can take a few hours. Follow it on the **Downloads** page. The file is downloaded when it is ready.

- Zimit takes one website at a time.
- It saves up to 4 GB and works for up to 2 hours per website. If a website is larger, the file only contains a part and is marked as incomplete.
- It sees the address you enter, and only gets pages that need no login.

For larger websites, you can [run Zimit yourself](https://github.com/openzim/zimit#usage) and [add the file](#adding-zim-files-you-already-have).

## Add from a link

Paste the address of a ZIM file on any server. The page of an Internet Archive upload works too: the app then shows the files in it to choose from.

The link has to lead to the file itself and work without a login.

## Search the Internet Archive

This is useful for detailed maps, for example. Leave the field empty to see the most downloaded uploads. **Show files** lists the ZIM files of an upload with their size.

Anyone can upload there and Kiwix doesn't check the files, so look at who made a file before you download it. Old copies of Wikipedia and similar sites are left out unless you search for them by name.

## Adding ZIM files you already have

1. Copy them into the `zim-files` folder, or the one you set as `ZIM_DIR`. Files in subfolders are not found.
2. Click **Look for new files** on the **My library** page.

Keep the original file names, because [updates](updating-books.md) are recognized by them. Files that are in the Kiwix catalog under the same name get updates like any other book.
