// Runs the connector's sign-in page in workerd, Cloudflare's own Workers runtime, so that runtime
// differences (like fetch refusing redirect: "error") show up in tests and not only for real users.
// Needs the workerd binary: set WORKERD to its path (CI installs it with npm), or it is skipped.
// Run with: WORKERD=/path/to/workerd node --test worker/test/workerd.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const BIN = process.env.WORKERD || "";
const dir = join(dirname(fileURLToPath(import.meta.url)), "workerd");
const BASE = "http://127.0.0.1:8799";
let proc;

before(async () => {
  if (!BIN) return;
  proc = spawn(BIN, ["serve", "config.capnp"], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  proc.stdout.on("data", (d) => (log += d)); proc.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 100; i++) {
    try { await fetch(BASE + "/community/mcp"); return; } catch { await new Promise((r) => setTimeout(r, 200)); }
  }
  throw new Error("workerd didn't start:\n" + log);
});
after(() => { if (proc) proc.kill(); });

const challenge = "a".repeat(43);
async function authorize(clientId, redirect) {
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256" });
  const r = await fetch(BASE + "/community/oauth/authorize?" + q, { headers: { host: "instapped.com" }, redirect: "manual" });
  return r.text();
}

test("Claude's connection is identified in the Workers runtime", { skip: !BIN && "set WORKERD" }, async () => {
  assert.match(await authorize("https://claude.ai/oauth/mcp-oauth-client-metadata", "https://claude.ai/api/mcp/auth_callback"), /Connect Claude to instApped\?/);
});

test("ChatGPT's connection is identified in the Workers runtime", { skip: !BIN && "set WORKERD" }, async () => {
  assert.match(await authorize("https://chatgpt.com/oauth/J6q1test/client-metadata.json", "https://chatgpt.com/connector_platform_oauth_redirect"), /Connect ChatGPT to instApped\?/);
});

test("ChatGPT is still identified when chatgpt.com turns the request away, only back to chatgpt.com", { skip: !BIN && "set WORKERD" }, async () => {
  const id = "https://chatgpt.com/oauth/J6q1blocked/client-metadata.json";
  assert.match(await authorize(id, "https://chatgpt.com/connector_platform_oauth_redirect"), /Connect ChatGPT to instApped\?/);
  assert.match(await authorize(id, "https://evil.test/cb"), /return address doesn't match/);
});

test("a document that redirects is refused in the Workers runtime", { skip: !BIN && "set WORKERD" }, async () => {
  assert.match(await authorize("https://moved.test/meta.json", "https://moved.test/cb"), /couldn't be identified/);
});
