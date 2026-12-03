import { spawn } from "node:child_process";

const procs = [
  { name: "workers", cmd: "npx", args: ["wrangler", "dev", "-c", "wrangler.api.jsonc", "-c", "wrangler.consumer.jsonc"] },
  { name: "web", cmd: "npx", args: ["vite", "web"] },
];

const children = procs.map(({ name, cmd, args }) => {
  const child = spawn(cmd, args, { shell: true, env: process.env });
  const prefix = `[${name}] `;
  const pipe = (stream) =>
    stream.on("data", (chunk) => {
      for (const line of chunk.toString().split(/\r?\n/).filter(Boolean)) {
        console.log(prefix + line);
      }
    });
  pipe(child.stdout);
  pipe(child.stderr);
  return child;
});

const shutdown = () => {
  for (const child of children) child.kill("SIGTERM");
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);