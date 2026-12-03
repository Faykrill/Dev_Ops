import { spawnSync } from "node:child_process";

const wanted = ["scrape-jobs", "scrape-jobs-dlq"];
const list = spawnSync("npx", ["wrangler", "queues", "list", "--json"], { shell: true, encoding: "utf8" });
if (list.status !== 0) {
  console.error(list.stderr || list.stdout);
  process.exit(1);
}

const out = list.stdout ?? "";
const start = out.indexOf("[");
const end = out.lastIndexOf("]");
const existing =
  start >= 0 && end > start
    ? JSON.parse(out.slice(start, end + 1)).map((q) => q.queue_name ?? q.name)
    : [];

for (const name of wanted) {
  if (existing.includes(name)) {
    console.log(`✓ очередь ${name} уже существует`);
    continue;
  }
  const created = spawnSync("npx", ["wrangler", "queues", "create", name], { shell: true, stdio: "inherit" });
  if (created.status !== 0) process.exit(created.status ?? 1);
}