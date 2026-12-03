import { loadEnv } from "./env.mjs";

const env = loadEnv();
const API = (env.API_URL ?? "").replace(/\/+$/, "");

const res = await fetch(`${API}/internal/reap`, {
  method: "POST",
  headers: { "x-internal-token": env.INTERNAL_TOKEN ?? "" },
});
console.log(res.status, await res.text());
process.exit(res.ok ? 0 : 1);