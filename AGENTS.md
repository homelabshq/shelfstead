# AGENTS.md

This file provides guidance for AI coding agents working with this codebase.

## Project Overview

**Shelfstead** is a web application for managing Kiwix ZIM file downloads. It allows users to browse/search the Kiwix catalog, download ZIM files with progress tracking (pause/resume/cancel), and manage a local library of downloaded content.

## Tech Stack

| Category | Technology |
|----------|------------|
| Runtime | Node.js 24+ with pnpm |
| Language | TypeScript (ES modules) |
| Web Framework | [Hono](https://hono.dev/) with JSX |
| Frontend | [HTMX](https://htmx.org/) |
| Styling | Plain CSS in `public/styles/app.css` (light and dark), no build step |
| Database | SQLite with [Drizzle ORM](https://orm.drizzle.team/) |
| Downloads | aria2 (system dependency) |

## Project Structure

```
src/
├── index.tsx              # App entry point, Hono server setup
├── auth.ts                # Optional login from APP_AUTH
├── reader.ts              # Optional entrance to kiwix-serve for visitors of the app
├── components/
│   ├── Layout.tsx         # Base HTML layout (nav, head, scripts)
│   ├── Icon.tsx           # Icons
│   ├── Transfer.tsx       # Progress, speed and time left of a download
│   └── format.ts          # Numbers, dates and durations for display
├── db/
│   ├── schema.ts          # Drizzle database schema
│   ├── index.ts           # Database client initialization
│   └── migrate.ts         # Migration runner
├── routes/
│   ├── browse.tsx         # Browse/search Kiwix catalog
│   ├── downloads.tsx      # Download queue management
│   ├── library.tsx        # Local ZIM file management
│   ├── sources.tsx        # Files from links, the Internet Archive and Zimit
│   └── settings.tsx       # App configuration
└── services/
    ├── catalog.ts         # Kiwix catalog sync, filters and grouping
    ├── search.ts          # Ranking and typo correction
    ├── topics.ts          # Readable topics and extra search words
    ├── catalog-parser.ts  # Fetches and parses the Kiwix XML
    ├── catalog-worker.ts  # Runs the parser off the main thread
    ├── downloader.ts      # Download queue
    ├── aria2.ts           # Runs aria2 and talks to it over RPC
    ├── mirrors.ts         # Finds mirrors and tests which are fastest
    ├── temporary-error.ts # Errors after which downloads are tried again
    ├── download-hours.ts  # When downloads may run
    ├── auto-update.ts     # Automatic updates per book
    ├── notify.ts          # ntfy notifications
    ├── languages.ts       # Language names
    ├── disk.ts            # Disk space utilities
    ├── library.ts         # Local file scanner, update detection
    ├── kiwix-library.ts   # Writes the library file kiwix-serve monitors
    ├── kiwix-url.ts       # Address of kiwix-serve for links
    ├── scheduler.ts       # Scheduled catalog sync
    ├── settings.ts        # Settings persistence
    ├── links.ts           # Adds files that are not in the catalog
    ├── link-info.ts       # Checks what a link leads to
    ├── archive.ts         # Internet Archive search
    ├── zimit.ts           # Has websites turned into ZIM files
    ├── zim-file.ts        # Reads and verifies ZIM files
    └── zim-name.ts        # Splits ZIM file names into series and release
```

## Key Architectural Patterns

1. **Server-Side Rendering with HTMX**: Pages render on the server using Hono JSX. HTMX handles dynamic updates via HTML fragments—minimal client-side JavaScript.

2. **Service Layer**: Business logic lives in `src/services/`, keeping route handlers thin.

3. **Downloads**: A queue in `downloader.ts` hands files to one aria2 process, which writes to `<name>.zim.part` (progress in `.part.aria2`) and verifies checksums; the file is renamed when complete. The file size says nothing about progress because pieces arrive out of order. Pause keeps the partial file, resume queues the download again, cancel deletes the partial file. Interrupted downloads are queued again on start. Before large downloads and every few minutes during them, `mirrors.ts` tests the mirrors, and aria2 only gets the fast ones. If those fail, it gets all of them. More mirrors than Kiwix names in the meta4 file are read from its torrent file; BitTorrent itself is not used. After a `TemporaryError`, a download goes back into the queue with a `retryAt` time.

4. **Routes as Sub-Apps**: Each route file exports a Hono app mounted on the main server.

5. **In-Memory Catalog**: `catalog.ts` keeps the catalog (without icons) in memory for searching and filtering. Every sync resets it and writes only new and changed entries.

6. **Release Matching**: Kiwix ids change with every release and names are shared between variants, so files are matched to catalog entries by file name without the date (`parseZimName`).

7. **Linked Books**: Files from other sources get a catalog entry with an id starting with `link:` and no sync time. Searches don't show them, everything else treats them like catalog books.

## Development Commands

| Command | Description |
|---------|-------------|
| `pnpm install` | Install dependencies |
| `pnpm dev` | Development server with hot reload |
| `pnpm build` | Compile TypeScript to `dist/` |
| `pnpm start` | Run production build |
| `pnpm test` | Run the tests |
| `pnpm db:generate` | Generate migrations from schema changes |
| `pnpm db:migrate` | Apply database migrations (also happens on start) |
| `pnpm db:studio` | Open Drizzle Studio for DB inspection |

## Database Schema

Seven tables defined in `src/db/schema.ts`:

- **settings** - Key-value store for app configuration
- **catalog_books** - Cached Kiwix catalog entries (id, title, language, size, url, tags, etc.)
- **downloads** - Download queue with status, progress, file path
- **mirror_speeds** - Results of the last speed test per host
- **auto_updates** - Books (by series) with automatic updates
- **websites** - Websites Zimit is working on
- **local_zims** - Discovered local ZIM files with update tracking

## Important Files

| File | Why It Matters |
|------|----------------|
| `src/index.tsx` | Application entry point, route mounting |
| `src/db/schema.ts` | All database table definitions |
| `src/services/downloader.ts` | Core download logic with process management |
| `src/services/catalog.ts` | Kiwix catalog fetching and search |
| `src/routes/browse.tsx` | Main UI with search, filtering, infinite scroll |

## Code Conventions

- **JSX Runtime**: Uses Hono's JSX (`jsxImportSource: "hono/jsx"`)
- **ES Modules**: All imports use ESM syntax
- **Tests**: `node:test` files in `test/`; import `./setup.js` first so they use a temporary database
- **Frontend**: HTMX is vendored in `public/scripts`; `app.js` holds the few lines of our own. Elements that are replaced while they can have the focus need an `id`, so it can move to their replacement
- **Wording**: The interface is for people who are not technical. Write "server" or "source" instead of "mirror", "file" or "book" instead of "ZIM file", and put expert settings under Advanced

## External Integrations

- **Kiwix Catalog**: Fetches from `https://download.kiwix.org/library/library_zim.xml`
- **Meta4 Files**: Parsed to resolve mirror URLs for ZIM downloads
- **Internet Archive**: Search and metadata API, for files, their checksums and the servers that have them
- **Zimit**: API of `https://zimit.kiwix.org`, asked every minute while it works on a website
- **Kiwix Serve**: Optional integration for viewing downloaded content. Version 4+ reads the generated `kiwix-library.opds` (OPDS; the old library.xml format is not supported)
