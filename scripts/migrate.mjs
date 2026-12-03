import { readFileSync, readdirSync } from "node:fs";
import { neon } from "@neondatabase/serverless";
import { loadEnv } from "./env.mjs";

const env = loadEnv();
if (!env.DATABASE_URL) {
  console.error("DATABASE_URL не задан (.env или .dev.vars)");
  process.exit(1);
}

const sql = neon(env.DATABASE_URL);
const files = readdirSync("migrations").filter((f) => f.endsWith(".sql")).sort();

for (const file of files) {
  const statements = readFileSync(`migrations/${file}`, "utf8")
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const statement of statements) {
    await sql.query(statement, []);
    console.log(`✓ ${file}: ${statement.split("\n")[0].slice(0, 70)}`);
  }
}
console.log("Миграции применены");