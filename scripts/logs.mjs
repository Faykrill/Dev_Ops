import { spawn } from "node:child_process";

for (const [name, config] of [["api", "wrangler.api.jsonc"], ["worker", "wrangler.consumer.jsonc"]]) {
  const child = spawn("npx", ["wrangler", "tail", "-c", config, "--format", "pretty"], { shell: true });
  child.stdout.on("data", (c) => process.stdout.write(`[${name}] ${c}`));
  child.stderr.on("data", (c) => process.stderr.write(`[${name}] ${c}`));
}