import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "./schema.js";
import { mkdirSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";

const DATA_DIR = process.env.DATA_DIR || "./data";
const MIGRATIONS_DIR = fileURLToPath(new URL("../../drizzle", import.meta.url));

mkdirSync(DATA_DIR, { recursive: true });

const sqlite = new Database(join(DATA_DIR, "zim-library.db"));
export const db = drizzle(sqlite, { schema });

// Migrating on open means the app never runs against an outdated schema
migrate(db, { migrationsFolder: MIGRATIONS_DIR });

export * from "./schema.js";
