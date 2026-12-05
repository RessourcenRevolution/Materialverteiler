// Restores a backup created by export.mts into the local development setup,
// replacing the local Pocketbase data, Keystone database and Keystone assets.
// Afterwards the Pocketbase SMTP settings are pointed at the local Mailpit and
// the Keystone API user from apps/web/mise.toml is (re)created.
//
// Usage: node scripts/backup/import.mts [backup-dir]   (defaults to the latest)

import bcrypt from "bcryptjs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Local data locations of the apps
const ROOT = join(import.meta.dirname, "../..");
const PB_DATA = join(ROOT, "apps/api/pb_data");
const KEYSTONE_DB = join(ROOT, "apps/keystone/data/keystone.db");
const KEYSTONE_ASSETS = join(ROOT, "apps/keystone/assets");

// SMTP settings for the local Mailpit (see mise run //:dev)
const MAILPIT_SMTP = {
  enabled: true,
  host: "localhost",
  port: 1025,
  username: "",
  password: "",
  authMethod: "PLAIN",
  tls: false,
  localName: "",
};

// Backup folders are named by timestamp, so the last one is the newest
const latestBackup = () => {
  const backups = join(ROOT, ".backup");
  const name = existsSync(backups) ? readdirSync(backups).sort().at(-1) : null;
  if (!name) throw new Error("No backups found in .backup/, run export first");
  return join(backups, name);
};

// True if something responds on the given URL
const isRunning = (url: string) =>
  fetch(url).then(
    () => true,
    () => false,
  );

const backupDir = process.argv[2] ? resolve(process.argv[2]) : latestBackup();
console.log(`Importing ${backupDir}`);

// Overwriting the databases while the apps use them would corrupt them
if (
  (await isRunning("http://localhost:8090/api/health")) ||
  (await isRunning("http://localhost:3002"))
) {
  console.error("Stop the local Pocketbase and Keystone apps before importing");
  process.exit(1);
}

console.log("→ Restoring Pocketbase data");
// A Pocketbase backup zip is a copy of pb_data, so unzipping restores it
rmSync(PB_DATA, { recursive: true, force: true });
execFileSync("unzip", ["-q", join(backupDir, "pocketbase.zip"), "-d", PB_DATA], {
  stdio: "inherit",
});

console.log("→ Pointing Pocketbase SMTP settings to Mailpit");
// Pocketbase keeps its settings as JSON in the _params table
const db = new DatabaseSync(join(PB_DATA, "data.db"));
db.prepare(
  "UPDATE _params SET value = json_set(value, '$.smtp', json(?)) WHERE id = 'settings'",
).run(JSON.stringify(MAILPIT_SMTP));
db.close();

console.log("→ Restoring Keystone database");
// Remove the old database including leftover SQLite journal files
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  rmSync(KEYSTONE_DB + suffix, { force: true });
}
cpSync(join(backupDir, "keystone.db"), KEYSTONE_DB);

console.log("→ Setting Keystone API user credentials from apps/web/mise.toml");
// Read the credentials the web app uses from apps/web/mise.toml
const webEnv = JSON.parse(
  execFileSync("mise", ["env", "--json"], {
    cwd: join(ROOT, "apps/web"),
    encoding: "utf8",
  }),
);
// Create the API user, or reset its password if it exists (same hashing as Keystone)
const keystoneDb = new DatabaseSync(KEYSTONE_DB);
keystoneDb
  .prepare(
    `INSERT INTO User (id, name, email, password, createdAt)
     VALUES (?, 'API user', ?, ?, ?)
     ON CONFLICT (email) DO UPDATE SET password = excluded.password`,
  )
  .run(
    randomUUID(),
    webEnv.KEYSTONE_API_USER_EMAIL,
    bcrypt.hashSync(webEnv.KEYSTONE_API_USER_PASSWORD, 10),
    Date.now(),
  );
keystoneDb.close();

console.log("→ Restoring Keystone assets");
rmSync(KEYSTONE_ASSETS, { recursive: true, force: true });
cpSync(join(backupDir, "keystone-assets"), KEYSTONE_ASSETS, { recursive: true });

console.log("✓ Import done");
