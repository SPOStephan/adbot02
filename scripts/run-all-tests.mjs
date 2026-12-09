// Runs every `test:*` script from package.json (except the aggregate
// `test:meta-all`) one after another, keeps going after a failure and prints
// a summary at the end. Exit code 1 if any script failed.
//
// Usage: npm test            (all scripts)
//        npm test -- geo meta (only scripts whose name contains a filter)
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const filters = process.argv.slice(2);
const SKIP = new Set(["test:meta-all"]);

if (typeof process.getuid === "function" && process.getuid() === 0) {
  console.warn(
    "Hinweis: Die Datenbank-Tests starten ein lokales PostgreSQL (initdb) und " +
      "laufen nicht als root. Bitte als normaler Benutzer ausführen.",
  );
}

const names = Object.keys(scripts)
  .filter((name) => name.startsWith("test:") && !SKIP.has(name))
  .filter((name) => filters.length === 0 || filters.some((f) => name.includes(f)));

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const results = [];
for (const name of names) {
  const started = Date.now();
  console.log(`\n▶ ${name}`);
  const run = spawnSync(npm, ["run", "-s", name], { cwd: root, stdio: "inherit" });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const ok = run.status === 0;
  results.push({ name, ok, seconds });
  console.log(`${ok ? "✔" : "✖"} ${name} (${seconds}s)`);
}

const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} Test-Skripte grün.`);
if (failed.length > 0) {
  console.log("Fehlgeschlagen:");
  for (const result of failed) console.log(`  - ${result.name}`);
  process.exit(1);
}
