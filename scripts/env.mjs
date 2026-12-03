import { existsSync, readFileSync } from "node:fs";

export function loadEnv(files = [".env", ".dev.vars"]) {
  const env = { ...process.env };
  for (const file of files) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const match = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/.exec(line);
      if (!match) continue;
      let value = match[2].trim();
      if (/^(".*"|'.*')$/.test(value)) value = value.slice(1, -1);
      if (process.env[match[1]] === undefined) env[match[1]] = value;
    }
  }
  return env;
}