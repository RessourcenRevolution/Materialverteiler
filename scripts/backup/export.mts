// Downloads a backup of the production data into .backup/<timestamp>/:
//   - pocketbase.zip    latest Pocketbase backup
//   - keystone.db       Keystone SQLite database
//   - keystone-assets/  Keystone uploaded images
//
// The server is configured in .env, see .env.example.
//
// Usage: node scripts/backup/export.mts

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Load the server configuration from .env
const ROOT = join(import.meta.dirname, "../..");
process.loadEnvFile(join(ROOT, ".env"));

// Reads a required environment variable
const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set, see .env.example`);
  return value;
};

const host = env("BACKUP_SSH_HOST");
const pocketbaseBackupsDir = env("BACKUP_POCKETBASE_BACKUPS_DIR");
const keystoneAssetsDir = env("BACKUP_KEYSTONE_ASSETS_DIR");
const keystoneContainer = env("BACKUP_KEYSTONE_CONTAINER");

// Path inside the Keystone container, as set up by apps/keystone/Dockerfile
const KEYSTONE_DB = "/app/apps/keystone/data/keystone.db";
const KEYSTONE_TMP_DB = "/tmp/keystone-export.db";

// Every export gets its own folder, e.g. .backup/2026-12-05T09-52-40
const timestamp = new Date().toISOString().slice(0, 19).replace(/:/g, "-");
const backupDir = join(ROOT, ".backup", timestamp);
mkdirSync(backupDir, { recursive: true });

// Runs a command on the server and returns its output
const ssh = (command: string) =>
  execFileSync("ssh", [host, command], { maxBuffer: Infinity });
// Copies a file or folder from the server to this machine
const download = (remotePath: string, localPath: string) =>
  execFileSync("scp", ["-r", `${host}:${remotePath}`, localPath], {
    stdio: "inherit",
  });

console.log("→ Downloading latest Pocketbase backup");
// Newest zip in the Pocketbase backups folder
const latestPbBackup = ssh(`ls -t ${pocketbaseBackupsDir}/*.zip | head -n 1`)
  .toString()
  .trim();
console.log(`  ${latestPbBackup}`);
download(latestPbBackup, join(backupDir, "pocketbase.zip"));

console.log("→ Dumping Keystone database");
// Use SQLite's online backup in the running container for a consistent copy.
// Node script run inside the container: backs up keystone.db to a temp file
const backupJs = `require('node:sqlite').backup(new (require('node:sqlite').DatabaseSync)('${KEYSTONE_DB}'), '${KEYSTONE_TMP_DB}')`;
const dockerExec = `docker exec ${keystoneContainer}`;
ssh(`${dockerExec} node --disable-warning=ExperimentalWarning -e "${backupJs}"`);
// Stream the temp file out of the container, then remove it
writeFileSync(
  join(backupDir, "keystone.db"),
  ssh(`${dockerExec} cat ${KEYSTONE_TMP_DB}`),
);
ssh(`${dockerExec} rm ${KEYSTONE_TMP_DB}`);

console.log("→ Downloading Keystone assets");
download(keystoneAssetsDir, join(backupDir, "keystone-assets"));

console.log(`✓ Backup written to ${backupDir}`);
