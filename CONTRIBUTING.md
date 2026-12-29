# Contributing

## Tech Stack

- **Runtime**: Node.js with pnpm
- **Language**: TypeScript
- **Web Framework**: [Hono](https://hono.dev/) with JSX
- **Frontend**: [HTMX](https://htmx.org/) for interactivity
- **Styling**: [Bootstrap 5](https://getbootstrap.com/) (Bootswatch Darkly theme)
- **Database**: SQLite with [Drizzle ORM](https://orm.drizzle.team/)
- **Download Tool**: wget

## Prerequisites

- Node.js 24+
- pnpm
- wget

## Setup

```bash
pnpm install
```

## Development

```bash
DOWNLOAD_FOLDER="$PWD/zim-files" pnpm dev
```

The server will start at http://localhost:3000. Database migrations are applied on start.

## Tests

```bash
pnpm test
```

The tests use a temporary folder and a local HTTP server, but need wget.

## Production Build

```bash
pnpm build
pnpm start
```

## Scripts

| Command | Description |
|---------|-------------|
| `pnpm dev` | Start development server with hot reload |
| `pnpm build` | Build TypeScript to JavaScript |
| `pnpm start` | Run production build |
| `pnpm test` | Run the tests |
| `pnpm db:generate` | Generate Drizzle migrations |
| `pnpm db:migrate` | Apply database migrations |
| `pnpm db:studio` | Open Drizzle Studio for database inspection |

## API Endpoints

### Browse
- `GET /browse` - Browse page
- `GET /browse/search` - Further search results (HTMX partial)
- `GET /browse/icon/:bookId` - Book icon
- `POST /browse/download/:bookId` - Start download
- `GET /browse/download/:bookId/status` - Download progress (HTMX partial)

### Downloads
- `GET /downloads` - Downloads page
- `GET /downloads/list` - Download list (HTMX partial)
- `POST /downloads/:id/pause` - Pause download
- `POST /downloads/:id/resume` - Resume or retry download
- `POST /downloads/:id/cancel` - Cancel download
- `DELETE /downloads/:id` - Remove from list

### Library
- `GET /library` - Library page
- `POST /library/scan` - Rescan download folder
- `POST /library/:id/update` - Download the latest release
- `DELETE /library/:id` - Delete ZIM file

### Settings
- `GET /settings` - Settings page
- `POST /settings` - Save settings
- `POST /settings/sync` - Sync Kiwix catalog

### Other
- `GET /health` - Health check

## How Downloads Work

1. Clicking "Download" adds the book to the queue
2. When a slot is free, the app fetches the meta4 file from Kiwix, which lists the mirrors and the exact size
3. For large files, the mirrors are briefly tested to find the fastest
4. `wget -c` downloads to `<name>.zim.part`, moving on to the next mirror if one fails
5. Progress is read from the size of the partial file
6. The size is checked, the file is renamed to `<name>.zim` and the library is rescanned

Pausing stops wget and keeps the partial file; resuming queues the download again. Downloads that were running when the app stopped are queued again on the next start.

## How Updates Are Detected

Kiwix gives every release a new catalog id, so ids can't link a file to its successor. Files and catalog entries are matched by file name without the date (`wikipedia_en_all_maxi`), and the date tells which is newer.
