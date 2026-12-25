// Tests for the builder API (worker/src/builder.js) through the real Worker, with an in-memory
// stand-in for the private GitHub data repo, the R2 bucket and the AI providers.
// Run with: node --test worker/test/builder.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";

const files = new Map();
let shaN = 0;
const aiCalls = [];
const gh = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" ? input : input.url);
  const method = (init.method || "GET").toUpperCase();
  if (u.hostname === "api.github.com") {
    const m = u.pathname.match(/^\/repos\/[^/]+\/[^/]+\/(contents|git\/trees)\/(.*)$/);
    if (m && m[1] === "git/trees") return gh({ tree: [...files].map(([path, f]) => ({ type: "blob", path, sha: f.sha })) });
    const path = decodeURIComponent(m[2]);
    if (method === "GET") return files.has(path) ? gh({ content: files.get(path).content, sha: files.get(path).sha }) : gh({ message: "Not Found" }, 404);
    const body = JSON.parse(init.body);
    if (method === "PUT") { const sha = "s" + ++shaN; files.set(path, { content: body.content, sha }); return gh({ content: { sha } }); }
    if (method === "DELETE") { files.delete(path); return gh({}); }
  }
  if (u.hostname === "api.instapped.com") {
    if (/^\/build\/[0-9a-f-]{36}$/.test(u.pathname)) return gh({ status: "success", buildApkUrl: "https://api.instapped.com/download/x/apk" });
  }
  if (u.hostname === "ai.test") {
    const headers = init.headers || {};
    aiCalls.push({ path: u.pathname, headers, body: init.body ? JSON.parse(init.body) : null });
    const k = headers["x-api-key"] || String(headers.authorization || "").replace("Bearer ", "");
    if (k !== "sk-test-0123456789abcdefghij") return gh({ error: { message: "bad key" } }, 401);
    if (u.pathname === "/v1/models") return gh({ data: [{ id: "claude-opus-5-6" }, { id: "gpt-5.2" }, { id: "text-embedding-3" }] });
    const reply = JSON.stringify({ reply: "Added a page.", summary: ["Added Hours"], project: { app: { name: "Shop" }, theme: {}, nav: { type: "tabs" }, pages: [{ id: "home", title: "Home", blocks: [] }, { id: "hours", title: "Hours", blocks: [] }] } });
    if (u.pathname === "/v1/messages") return gh({ content: [{ type: "thinking", thinking: "" }, { type: "text", text: reply }], stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 7 } });
    if (u.pathname === "/v1/chat/completions") return gh({ choices: [{ message: { content: reply }, finish_reason: "stop" }] });
  }
  throw new Error("unexpected fetch " + u);
};
class R2 {
  constructor() { this.m = new Map(); }
  async get(k) { const o = this.m.get(k); return o ? { text: async () => o.v, body: o.v } : null; }
  async put(k, v, o = {}) { if (o.onlyIf && this.m.has(k)) return null; this.m.set(k, { v, meta: o.customMetadata || {} }); return {}; }
  async head(k) { const o = this.m.get(k); return o ? { customMetadata: o.meta } : null; }
  async delete(k) { for (const x of [].concat(k)) this.m.delete(x); }
  async list({ prefix = "" } = {}) { return { objects: [...this.m.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key, customMetadata: this.m.get(key).meta })), truncated: false }; }
}
const r2 = new R2();
const env = { GITHUB_TOKEN: "t", GITHUB_OWNER: "o", GITHUB_DATA_REPO: "d", DATA_ENCRYPTION_KEY: Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString("base64"), SESSION_SECRET: "s".repeat(64), BUILDS: r2, FRONTEND_ORIGINS: "https://instapped.com", INSTAPPED_API: "https://api.instapped.com", ADMIN_USER_IDS: "", OPENAI_BASE_URL: "https://ai.test", ANTHROPIC_BASE_URL: "https://ai.test" };
const worker = (await import("../src/index.js")).default;
async function call(path, { method = "GET", body, token } = {}) {
  const headers = { "content-type": "application/json", origin: "https://instapped.com" };
  if (token) headers.authorization = "Bearer " + token;
  const r = await worker.fetch(new Request("https://instapped.com/community/api/" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);
  return { status: r.status, json: await r.json().catch(() => null), headers: r.headers };
}
const project = (name = "Shop") => ({ name, app: { name, packageName: "com.test.shop", versionName: "1.0.0", versionCode: 1, icon: "data:image/png;base64,AAAA" }, theme: { primary: "#112233" }, nav: { type: "tabs", items: [] }, pages: [{ id: "home", title: "Home", icon: "home", blocks: [{ id: "b1", type: "heading", props: { text: "Hi" } }] }] });
let A, B, Cc;
before(async () => {
  const su = async (email) => (await call("auth/signup", { method: "POST", body: { email, password: "password123", display_name: email.split("@")[0] } })).json.session.access_token;
  A = await su("owner@example.com"); B = await su("friend@example.com"); Cc = await su("stranger@example.com");
});

test("signed-out people can't reach builder projects", async () => {
  const r = await call("builder/projects");
  assert.equal(r.status, 401);
  assert.equal(r.headers.get("access-control-allow-origin"), "https://instapped.com");
});

let pid;
test("create, open, autosave with revisions, and conflicts", async () => {
  const c = await call("builder/projects", { method: "POST", token: A, body: { project: project() } });
  assert.equal(c.status, 200); pid = c.json.id;
  assert.match(pid, /^prj_/);
  assert.ok(files.has("data/builder_projects/" + pid + ".json"), "record in the data repo");
  const raw = await (await r2.get("builder/projects/" + pid + "/current.json")).text();
  assert.ok(!raw.includes("com.test.shop") && !raw.includes("Shop"), "R2 copy is encrypted");
  const g = await call("builder/projects/" + pid, { token: A });
  assert.equal(g.json.role, "owner"); assert.equal(g.json.rev, 1); assert.equal(g.json.project.app.name, "Shop");
  const p2 = { ...g.json.project, name: "Shop 2" };
  const s1 = await call("builder/projects/" + pid, { method: "PUT", token: A, body: { project: p2, base_rev: 1 } });
  assert.equal(s1.json.rev, 2);
  const stale = await call("builder/projects/" + pid, { method: "PUT", token: A, body: { project: p2, base_rev: 1 } });
  assert.equal(stale.status, 409); assert.equal(stale.json.rev, 2); assert.equal(stale.json.error.code, "conflict");
  const forced = await call("builder/projects/" + pid, { method: "PUT", token: A, body: { project: p2, base_rev: 1, force: true } });
  assert.equal(forced.json.rev, 3);
  const list = await call("builder/projects", { token: A });
  assert.equal(list.json.projects.length, 1); assert.equal(list.json.projects[0].name, "Shop 2");
});

test("drafts are private by default; sharing gives viewers and editors the right access", async () => {
  assert.equal((await call("builder/projects/" + pid, { token: B })).status, 404);
  assert.deepEqual((await call("builder/projects", { token: B })).json.projects, []);
  const notOwner = await call("builder/projects/" + pid + "/collaborators", { method: "POST", token: B, body: { email: "friend@example.com", role: "editor" } });
  assert.equal(notOwner.status, 404);
  const nobody = await call("builder/projects/" + pid + "/collaborators", { method: "POST", token: A, body: { email: "nobody@example.com" } });
  assert.equal(nobody.status, 404);
  const add = await call("builder/projects/" + pid + "/collaborators", { method: "POST", token: A, body: { email: "friend@example.com", role: "viewer" } });
  assert.equal(add.status, 200); assert.equal(add.json.meta.collaborators[0].role, "viewer");
  const view = await call("builder/projects/" + pid, { token: B });
  assert.equal(view.json.role, "viewer"); assert.equal(view.json.meta.collaborators[0].email, undefined, "emails only shown to the owner");
  const blocked = await call("builder/projects/" + pid, { method: "PUT", token: B, body: { project: view.json.project, base_rev: view.json.rev } });
  assert.equal(blocked.status, 403);
  await call("builder/projects/" + pid + "/collaborators", { method: "POST", token: A, body: { email: "friend@example.com", role: "editor" } });
  const ed = await call("builder/projects/" + pid, { token: B });
  assert.equal(ed.json.role, "editor");
  const save = await call("builder/projects/" + pid, { method: "PUT", token: B, body: { project: ed.json.project, base_rev: ed.json.rev } });
  assert.equal(save.status, 200);
  assert.equal((await call("builder/projects/" + pid, { method: "DELETE", token: B })).status, 403, "editors can't delete");
  assert.equal((await call("builder/projects/" + pid, { method: "PATCH", token: B, body: { visibility: "members" } })).status, 403, "editors can't change sharing");
  assert.equal((await call("builder/projects/" + pid, { token: Cc })).status, 404);
  await call("builder/projects/" + pid, { method: "PATCH", token: A, body: { visibility: "members" } });
  const member = await call("builder/projects/" + pid, { token: Cc });
  assert.equal(member.json.role, "viewer", "members with the link can view");
  assert.deepEqual((await call("builder/projects", { token: Cc })).json.projects, [], "but it doesn't appear on their dashboard");
  await call("builder/projects/" + pid, { method: "PATCH", token: A, body: { visibility: "private" } });
  assert.equal((await call("builder/projects/" + pid, { token: Cc })).status, 404);
});

test("versions and build history keep the project and replace older builds", async () => {
  const v = await call("builder/projects/" + pid + "/versions", { method: "POST", token: A, body: { label: "Before big change" } });
  assert.equal(v.status, 200);
  const id1 = "11111111-2222-4333-8444-555555555555", id2 = "21111111-2222-4333-8444-555555555555";
  const b1 = await call("builder/projects/" + pid + "/builds", { method: "POST", token: A, body: { build_id: id1, versionName: "1.0.0", versionCode: 1 } });
  assert.equal(b1.json.build.status, "queued"); assert.match(b1.json.version.label, /Built version 1\.0\.0 \(1\)/);
  await call("builder/projects/" + pid + "/builds/" + id1, { method: "PATCH", token: A, body: { status: "success" } });
  await call("builder/projects/" + pid + "/builds", { method: "POST", token: A, body: { build_id: id2, versionName: "1.0.1", versionCode: 2 } });
  const done = await call("builder/projects/" + pid + "/builds/" + id2, { method: "PATCH", token: A, body: { status: "success" } });
  assert.deepEqual(done.json.meta.builds.map((b) => b.status), ["replaced", "success"]);
  const list = await call("builder/projects/" + pid + "/versions", { token: A });
  assert.equal(list.json.versions.length, 3);
  const one = await call("builder/projects/" + pid + "/versions/" + list.json.versions[2].id, { token: A });
  assert.equal(one.json.version.label, "Before big change"); assert.ok(one.json.version.project.pages);
  assert.equal((await call("builder/projects/" + pid + "/builds", { method: "POST", token: A, body: { build_id: "not-a-build" } })).status, 400);
});

test("sharing a finished build for testing creates one Community listing", async () => {
  const s = await call("builder/projects/" + pid + "/share-test", { method: "POST", token: A, body: { build_id: "21111111-2222-4333-8444-555555555555", short_description: "A shop app", publish: true } });
  assert.equal(s.status, 200); assert.equal(s.json.published, true);
  const apps = await call("db/apps", { token: A });
  const app = apps.json.data.find((a) => a.id === s.json.app_id);
  assert.equal(app.instapped_build_id, "21111111-2222-4333-8444-555555555555"); assert.equal(app.testing_open, true);
  const again = await call("builder/projects/" + pid + "/share-test", { method: "POST", token: A, body: { build_id: "21111111-2222-4333-8444-555555555555", publish: false } });
  assert.equal(again.json.app_id, s.json.app_id, "the same listing is updated");
  assert.equal((await call("builder/projects/" + pid + "/share-test", { method: "POST", token: A, body: { build_id: "11111111-2222-4333-8444-555555555555" } })).status, 400, "only successful builds");
  assert.equal((await call("builder/projects/" + pid + "/share-test", { method: "POST", token: B, body: { build_id: "21111111-2222-4333-8444-555555555555" } })).status, 403, "editors can't share publicly");
});

test("AI keys stay on the server and calls go through the official APIs", async () => {
  const bad = await call("builder/ai/keys/anthropic", { method: "PUT", token: A, body: { api_key: "sk-wrong-0123456789abcdefghij" } });
  assert.equal(bad.status, 400); assert.match(bad.json.error.message, /not a chat subscription/);
  const KEY = "sk-test-0123456789abcdefghij";
  const ok = await call("builder/ai/keys/anthropic", { method: "PUT", token: A, body: { api_key: KEY } });
  assert.equal(ok.status, 200); assert.equal(ok.json.default_model, "claude-opus-5-6");
  assert.ok(!JSON.stringify(ok.json).includes(KEY), "the key is never sent back");
  const stored = await (await r2.get("builder/keys/" + JSON.parse(Buffer.from(A.split(".")[0], "base64")).sub + "/anthropic.json")).text();
  assert.ok(!stored.includes(KEY), "stored encrypted");
  const st = await call("builder/ai", { token: A });
  assert.equal(st.json.providers.anthropic.connected, true); assert.equal(st.json.providers.openai.connected, false);
  assert.ok(!JSON.stringify(st.json).includes(KEY));
  assert.equal((await call("builder/ai", { token: B })).json.providers.anthropic.connected, false, "other members don't share the key");
  const noKey = await call("builder/ai/chat", { method: "POST", token: B, body: { provider: "anthropic", model: "claude-opus-5-6", messages: [{ role: "user", content: "hi" }] } });
  assert.equal(noKey.status, 400);
  const chat = await call("builder/ai/chat", { method: "POST", token: A, body: { provider: "anthropic", model: "claude-opus-5-6", mode: "edit", project: project(), messages: [{ role: "user", content: "Add an hours page" }] } });
  assert.equal(chat.status, 200); assert.equal(chat.json.reply, "Added a page."); assert.equal(chat.json.project.pages.length, 2);
  const last = aiCalls[aiCalls.length - 1];
  assert.equal(last.path, "/v1/messages"); assert.equal(last.headers["x-api-key"], KEY); assert.equal(last.headers["anthropic-version"], "2023-06-01");
  assert.equal(last.body.model, "claude-opus-5-6"); assert.match(last.body.system, /Reply with one JSON object only/);
  assert.match(last.body.messages[0].content, /Current project:/);
  assert.ok(!JSON.stringify(chat.json).includes(KEY));
  await call("builder/ai/keys/openai", { method: "PUT", token: A, body: { api_key: KEY } });
  const oa = await call("builder/ai/models/openai", { token: A });
  assert.deepEqual(oa.json.models, ["gpt-5.2"], "non-chat models left out");
  const chat2 = await call("builder/ai/chat", { method: "POST", token: A, body: { provider: "openai", model: "gpt-5.2", mode: "create", messages: [{ role: "user", content: "A shop" }] } });
  assert.equal(chat2.status, 200);
  const oc = aiCalls[aiCalls.length - 1];
  assert.equal(oc.path, "/v1/chat/completions"); assert.equal(oc.headers.authorization, "Bearer " + KEY); assert.deepEqual(oc.body.response_format, { type: "json_object" });
  await call("builder/ai/keys/openai", { method: "DELETE", token: A });
  assert.equal((await call("builder/ai", { token: A })).json.providers.openai.connected, false);
});

test("deleting a project removes its record, content and versions", async () => {
  const d = await call("builder/projects/" + pid, { method: "DELETE", token: A });
  assert.equal(d.status, 200);
  assert.ok(!files.has("data/builder_projects/" + pid + ".json"));
  assert.equal([...r2.m.keys()].filter((k) => k.startsWith("builder/projects/" + pid)).length, 0);
});

test("builder records aren't readable through the generic table API", async () => {
  assert.equal((await call("db/builder_projects", { token: A })).status, 404);
});

test("imported HTML projects keep their kind on the dashboard", async () => {
  const p = { name: "My site", kind: "html", app: { name: "My site" }, pages: [{ id: "index.html", title: "Home" }], files: { "index.html": { type: "text/html", text: "<h1>Hi</h1>" } } };
  const r = await call("builder/projects", { method: "POST", token: A, body: { project: p } });
  assert.equal(r.status, 200);
  await call("builder/projects", { method: "POST", token: A, body: { project: project("Classic") } });
  const list = await call("builder/projects", { token: A });
  const row = list.json.projects.find((x) => x.id === r.json.id);
  assert.equal(row.kind, "html");
  const other = list.json.projects.find((x) => x.kind === "builder");
  assert.ok(other, "older builder projects read as builder");
  const g = await call("builder/projects/" + r.json.id, { token: A });
  assert.equal(g.json.project.files["index.html"].text, "<h1>Hi</h1>");
});

test("hand-off to the instApped app: signed-in only, opened by its code from create.instapped.com, and it lapses", async () => {
  const no = await call("builder/handoff", { method: "POST", body: { html: "<p>x</p>" } });
  assert.equal(no.status, 401);
  const r = await call("builder/handoff", { method: "POST", token: A, body: { html: "<!doctype html><h1>Shop</h1>", app: { name: "Shop", packageName: "com.test.shop", versionName: "1.2.0", versionCode: 7, icon: "javascript:alert(1)" } } });
  assert.equal(r.status, 200);
  assert.match(r.json.code, /^[A-Za-z0-9_-]{32}$/);
  // The app's page reads it without signing in, from create.instapped.com.
  const res = await worker.fetch(new Request("https://instapped.com/community/api/builder/handoff/" + r.json.code, { headers: { origin: "https://create.instapped.com" } }), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "https://create.instapped.com");
  const j = await res.json();
  assert.equal(j.html, "<!doctype html><h1>Shop</h1>");
  assert.equal(j.app.versionCode, 7);
  assert.equal(j.app.icon, "", "only image data is passed on as the icon");
  // Other sites can't read it from a browser.
  const evil = await worker.fetch(new Request("https://instapped.com/community/api/builder/handoff/" + r.json.code, { headers: { origin: "https://evil.example" } }), env);
  assert.notEqual(evil.headers.get("access-control-allow-origin"), "https://evil.example");
  // Wrong codes and lapsed codes are refused.
  assert.equal((await call("builder/handoff/" + "x".repeat(32))).status, 404);
  assert.equal((await call("builder/handoff/short")).status, 404);
  const key = "builder/handoff/" + r.json.code + ".json";
  const realNow = Date.now; Date.now = () => realNow() + 31 * 60 * 1000;
  try { assert.equal((await call("builder/handoff/" + r.json.code)).status, 404); } finally { Date.now = realNow; }
  assert.equal(r2.m.has(key), false, "a lapsed hand-off is deleted");
  // An imported site goes as a ZIP; anything that isn't a ZIP is refused.
  const z = await call("builder/handoff", { method: "POST", token: A, body: { zip: "UEsDBBQAAAAA", app: { name: "Site" } } });
  assert.equal(z.status, 200);
  const zj = await call("builder/handoff/" + z.json.code);
  assert.equal(zj.json.zip, "UEsDBBQAAAAA"); assert.equal(zj.json.html, "");
  assert.equal((await call("builder/handoff", { method: "POST", token: A, body: { zip: "PGh0bWw+" } })).status, 400);
});
