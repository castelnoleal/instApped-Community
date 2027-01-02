// Tests for the instApped connector (worker/src/mcp.js): OAuth sign-in for Claude and ChatGPT, and the
// MCP tools that work on builder projects. In-memory stand-ins for the data repo and the R2 bucket.
// Run with: node --test worker/test/connector.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { webcrypto, createHash } from "node:crypto";

const files = new Map();
const CLAUDE_ID = "https://claude.ai/oauth/mcp-oauth-client-metadata", CLAUDE_CB = "https://claude.ai/api/mcp/auth_callback";
const GPT_ID = "https://chatgpt.com/oauth/J6q1test/client-metadata.json", GPT_CB = "https://chatgpt.com/connector_platform_oauth_redirect";
const GPT_BLOCKED_ID = "https://chatgpt.com/oauth/J6q1blocked/client-metadata.json";
let shaN = 0;
const gh = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" ? input : input.url);
  const method = (init.method || "GET").toUpperCase();
  // Cloudflare Workers refuse redirect: "error" unless a compatibility flag is on; behave the same here.
  if (init.redirect === "error") throw new TypeError('Invalid redirect value. Use "follow" or "manual". To use "error", enable the fetch_redirect_error compatibility flag.');
  if (u.hostname === "api.github.com") {
    const m = u.pathname.match(/^\/repos\/[^/]+\/[^/]+\/(contents|git\/trees)\/(.*)$/);
    if (m && m[1] === "git/trees") return gh({ tree: [...files].map(([path, f]) => ({ type: "blob", path, sha: f.sha })) });
    const path = decodeURIComponent(m[2]);
    if (method === "GET") return files.has(path) ? gh({ content: files.get(path).content, sha: files.get(path).sha }) : gh({ message: "Not Found" }, 404);
    const body = JSON.parse(init.body);
    if (method === "PUT") { const sha = "s" + ++shaN; files.set(path, { content: body.content, sha }); return gh({ content: { sha } }); }
    if (method === "DELETE") { files.delete(path); return gh({}); }
  }
  if (u.href === "https://client.test/oauth/meta.json") return gh({ client_id: u.href, client_name: "Test AI", redirect_uris: ["https://client.test/callback"] });
  // Claude's real client ID metadata document (as served by claude.ai on Jan 2, 2027).
  if (u.href === CLAUDE_ID) return gh({ client_id: CLAUDE_ID, client_name: "Claude", client_uri: "https://claude.ai", redirect_uris: [CLAUDE_CB], grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"], response_types: ["code"], token_endpoint_auth_method: "none" });
  if (u.href === GPT_ID) return gh({ client_id: GPT_ID, client_name: "ChatGPT", redirect_uris: [GPT_CB] });
  if (u.href === GPT_BLOCKED_ID) return new Response("<html>Just a moment...</html>", { status: 403, headers: { "content-type": "text/html" } });
  if (u.href === "https://moved.test/meta.json") return new Response(null, { status: 302, headers: { location: "https://elsewhere.test/meta.json" } });
  if (u.href === "https://evil.test/meta.json") return gh({ client_id: "https://other.test/meta.json", redirect_uris: ["https://evil.test/cb"] });
  throw new Error("unexpected fetch " + u);
};
class R2 {
  constructor() { this.m = new Map(); }
  async get(k) { const o = this.m.get(k); return o ? { text: async () => o.v, body: o.v } : null; }
  async put(k, v, o = {}) { this.m.set(k, { v, meta: o.customMetadata || {} }); return {}; }
  async head(k) { const o = this.m.get(k); return o ? { customMetadata: o.meta } : null; }
  async delete(k) { for (const x of [].concat(k)) this.m.delete(x); }
  async list({ prefix = "" } = {}) { return { objects: [...this.m.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key, customMetadata: this.m.get(key).meta })), truncated: false }; }
}
const r2 = new R2();
const env = { GITHUB_TOKEN: "t", GITHUB_OWNER: "o", GITHUB_DATA_REPO: "d", DATA_ENCRYPTION_KEY: Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString("base64"), SESSION_SECRET: "s".repeat(64), BUILDS: r2, FRONTEND_ORIGINS: "https://instapped.com", INSTAPPED_API: "https://api.instapped.com", ADMIN_USER_IDS: "" };
const worker = (await import("../src/index.js")).default;
const ORIGIN = "https://instapped.com";
async function raw(path, { method = "GET", body, token, form, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.authorization = "Bearer " + token;
  let b;
  if (form) { h["content-type"] = "application/x-www-form-urlencoded"; b = new URLSearchParams(form).toString(); }
  else if (body !== undefined) { h["content-type"] = "application/json"; b = JSON.stringify(body); }
  return worker.fetch(new Request(ORIGIN + path, { method, headers: h, body: b, redirect: "manual" }), env);
}
async function call(path, opts) { const r = await raw(path, opts); return { status: r.status, json: await r.clone().json().catch(() => null), text: await r.text(), headers: r.headers }; }
const api = (p, o = {}) => call("/community/api/" + p, { ...o, headers: { origin: ORIGIN } });
const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const verifier = "v".repeat(20) + "0123456789abcdefghijklmnopqrstuv";
const challenge = b64url(createHash("sha256").update(verifier).digest());
let rpcId = 0;
const rpc = (token, method, params) => call("/community/mcp", { method: "POST", token, body: { jsonrpc: "2.0", id: ++rpcId, method, params } });
const tool = async (token, name, args) => { const r = await rpc(token, "tools/call", { name, arguments: args }); assert.equal(r.status, 200); return r.json.result; };

let A, B, htmlPid, appPid, clientId, access, refresh;
before(async () => {
  const su = async (email) => (await api("auth/signup", { method: "POST", body: { email, password: "password123", display_name: email.split("@")[0] } })).json.session.access_token;
  A = await su("owner@example.com"); B = await su("stranger@example.com");
  const h = await api("builder/projects", { method: "POST", token: A, body: { project: { name: "Lamp shop", kind: "html", main: "index.html", app: { name: "Lamp shop" }, pages: [{ id: "index.html", title: "Lamps" }], files: { "index.html": { type: "text/html", text: "<!doctype html><html><head><title>Lamps</title><link rel=stylesheet href=css/site.css></head><body><h1>Welcome to Lumen</h1></body></html>" }, "css/site.css": { type: "text/css", text: "h1{color:navy}" } } } } });
  htmlPid = h.json.id;
  const b = await api("builder/projects", { method: "POST", token: A, body: { project: { name: "Cafe", app: { name: "Cafe", packageName: "com.test.cafe", versionName: "1.0.0", versionCode: 1 }, theme: { primary: "#112233" }, nav: { type: "tabs", items: [] }, pages: [{ id: "home", title: "Home", icon: "home", blocks: [{ id: "b1hero", type: "hero", props: { title: "Fresh every morning" } }] }] } } });
  appPid = b.json.id;
});

test("Claude and ChatGPT can find the sign-in", async () => {
  const un = await call("/community/mcp", { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} } });
  assert.equal(un.status, 401);
  assert.match(un.headers.get("www-authenticate"), /resource_metadata="https:\/\/instapped\.com\/community\/\.well-known\/oauth-protected-resource"/);
  const prm = await call("/community/.well-known/oauth-protected-resource");
  assert.equal(prm.json.resource, ORIGIN + "/community/mcp");
  assert.deepEqual(prm.json.authorization_servers, [ORIGIN + "/community"]);
  for (const p of ["/.well-known/oauth-authorization-server/community", "/community/.well-known/oauth-authorization-server", "/.well-known/openid-configuration/community"]) {
    const as = await call(p);
    assert.equal(as.json.issuer, ORIGIN + "/community", p);
    assert.equal(as.json.token_endpoint, ORIGIN + "/community/oauth/token");
    assert.deepEqual(as.json.code_challenge_methods_supported, ["S256"]);
    assert.equal(as.json.client_id_metadata_document_supported, true);
  }
  const prm2 = await call("/.well-known/oauth-protected-resource/community/mcp");
  assert.equal(prm2.json.resource, ORIGIN + "/community/mcp");
});

test("an app registers, the person approves it, and it gets tokens", async () => {
  const bad = await call("/community/oauth/register", { method: "POST", body: { redirect_uris: ["http://evil.test/cb"] } });
  assert.equal(bad.status, 400);
  const reg = await call("/community/oauth/register", { method: "POST", body: { client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] } });
  assert.equal(reg.status, 201); clientId = reg.json.client_id;
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: "https://claude.ai/api/mcp/auth_callback", code_challenge: challenge, code_challenge_method: "S256", state: "st1", scope: "builder" });
  const pg = await call("/community/oauth/authorize?" + q);
  assert.equal(pg.status, 200);
  assert.match(pg.text, /Connect Claude to instApped\?/);
  assert.match(pg.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  const wrong = await call("/community/oauth/authorize?" + new URLSearchParams({ ...Object.fromEntries(q), redirect_uri: "https://evil.test/cb" }));
  assert.match(wrong.text, /return address doesn't match/, "a return address the app didn't register is refused");
  const noPkce = await raw("/community/oauth/authorize?" + new URLSearchParams({ ...Object.fromEntries(q), code_challenge: "" }));
  assert.equal(noPkce.status, 302); assert.match(noPkce.headers.get("location"), /error=invalid_request/);
  const signedOut = await call("/community/oauth/approve", { method: "POST", body: { client_id: clientId, redirect_uri: "https://claude.ai/api/mcp/auth_callback", code_challenge: challenge, state: "st1" } });
  assert.equal(signedOut.status, 401, "only a signed-in person can approve");
  const ok = await call("/community/oauth/approve", { method: "POST", token: A, body: { client_id: clientId, redirect_uri: "https://claude.ai/api/mcp/auth_callback", code_challenge: challenge, state: "st1" } });
  assert.equal(ok.status, 200);
  const back = new URL(ok.json.redirect);
  assert.equal(back.origin + back.pathname, "https://claude.ai/api/mcp/auth_callback");
  assert.equal(back.searchParams.get("state"), "st1");
  const code = back.searchParams.get("code");
  const badV = await call("/community/oauth/token", { method: "POST", form: { grant_type: "authorization_code", code, redirect_uri: "https://claude.ai/api/mcp/auth_callback", client_id: clientId, code_verifier: "x".repeat(50) } });
  assert.equal(badV.json.error, "invalid_grant", "the wrong check code is refused");
  const t = await call("/community/oauth/token", { method: "POST", form: { grant_type: "authorization_code", code, redirect_uri: "https://claude.ai/api/mcp/auth_callback", client_id: clientId, code_verifier: verifier } });
  assert.equal(t.status, 200); assert.equal(t.json.token_type, "Bearer");
  access = t.json.access_token; refresh = t.json.refresh_token;
  const r = await call("/community/oauth/token", { method: "POST", form: { grant_type: "refresh_token", refresh_token: refresh, client_id: clientId } });
  assert.equal(r.status, 200); assert.ok(r.json.access_token);
  const other = await call("/community/oauth/token", { method: "POST", form: { grant_type: "refresh_token", refresh_token: refresh, client_id: "iac_someone-else" } });
  assert.equal(other.json.error, "invalid_grant", "another app can't use the refresh token");
});

test("a client ID metadata document works, and a mismatched one doesn't", async () => {
  const q = new URLSearchParams({ response_type: "code", client_id: "https://client.test/oauth/meta.json", redirect_uri: "https://client.test/callback", code_challenge: challenge, code_challenge_method: "S256" });
  const pg = await call("/community/oauth/authorize?" + q);
  assert.match(pg.text, /Connect Test AI to instApped\?/);
  const bad = await call("/community/oauth/authorize?" + new URLSearchParams({ ...Object.fromEntries(q), client_id: "https://evil.test/meta.json", redirect_uri: "https://evil.test/cb" }));
  assert.match(bad.text, /couldn't be identified/);
});

async function connectWith(id, cb, name) {
  const q = new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: cb, code_challenge: challenge, code_challenge_method: "S256", state: "s-" + name, scope: "builder", resource: ORIGIN + "/community/mcp" });
  const pg = await call("/community/oauth/authorize?" + q);
  assert.equal(pg.status, 200, name);
  assert.match(pg.text, new RegExp("Connect " + name + " to instApped\\?"), name + " is identified");
  const ok = await call("/community/oauth/approve", { method: "POST", token: A, body: { client_id: id, redirect_uri: cb, code_challenge: challenge, state: "s-" + name } });
  assert.equal(ok.status, 200, name + " approve");
  const back = new URL(ok.json.redirect);
  assert.equal(back.origin + back.pathname, cb);
  const t = await call("/community/oauth/token", { method: "POST", form: { grant_type: "authorization_code", code: back.searchParams.get("code"), redirect_uri: cb, client_id: id, code_verifier: verifier, resource: ORIGIN + "/community/mcp" } });
  assert.equal(t.status, 200, name + " token"); assert.ok(t.json.access_token);
  const init = await rpc(t.json.access_token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name, version: "1" } });
  assert.equal(init.status, 200, name + " MCP");
}

test("Claude connects with its client ID metadata document", async () => {
  await connectWith(CLAUDE_ID, CLAUDE_CB, "Claude");
});

test("ChatGPT connects with its client ID metadata document", async () => {
  await connectWith(GPT_ID, GPT_CB, "ChatGPT");
});

test("ChatGPT still connects when chatgpt.com turns away the server's request, but only back to chatgpt.com", async () => {
  await connectWith(GPT_BLOCKED_ID, GPT_CB, "ChatGPT");
  const q = { response_type: "code", client_id: GPT_BLOCKED_ID, code_challenge: challenge, code_challenge_method: "S256" };
  const evil = await call("/community/oauth/authorize?" + new URLSearchParams({ ...q, redirect_uri: "https://evil.test/cb" }));
  assert.match(evil.text, /return address doesn't match/);
  const lookalike = await call("/community/oauth/authorize?" + new URLSearchParams({ ...q, redirect_uri: "https://chatgpt.com.evil.test/cb" }));
  assert.match(lookalike.text, /return address doesn't match/);
  const none = await call("/community/oauth/authorize?" + new URLSearchParams(q));
  assert.match(none.text, /return address doesn't match/, "no return address given");
  const approveEvil = await call("/community/oauth/approve", { method: "POST", token: A, body: { client_id: GPT_BLOCKED_ID, redirect_uri: "https://evil.test/cb", code_challenge: challenge } });
  assert.equal(approveEvil.json.error, "invalid_client");
  const unknown = await call("/community/oauth/authorize?" + new URLSearchParams({ ...q, client_id: "https://unknown.test/blocked.json", redirect_uri: "https://unknown.test/cb" }));
  assert.match(unknown.text, /couldn't be identified/, "an unknown app whose document can't be read is refused");
});

test("a client ID metadata document that redirects is refused", async () => {
  const q = new URLSearchParams({ response_type: "code", client_id: "https://moved.test/meta.json", redirect_uri: "https://moved.test/cb", code_challenge: challenge, code_challenge_method: "S256" });
  const pg = await call("/community/oauth/authorize?" + q);
  assert.match(pg.text, /couldn't be identified/);
});

test("the MCP server answers and lists its tools", async () => {
  const init = await rpc(access, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(init.json.result.protocolVersion, "2025-06-18");
  assert.equal(init.json.result.serverInfo.name, "instapped-builder");
  const note = await call("/community/mcp", { method: "POST", token: access, body: { jsonrpc: "2.0", method: "notifications/initialized" } });
  assert.equal(note.status, 202);
  const tl = await rpc(access, "tools/list", {});
  const names = tl.json.result.tools.map((t) => t.name);
  for (const n of ["list_projects", "get_project", "read_file", "edit_file", "write_file", "read_page", "update_page", "create_project"]) assert.ok(names.includes(n), n);
  assert.ok(!names.some((n) => /build|publish|share|delete/.test(n)), "no tool builds, publishes, shares or deletes");
});

test("the connector edits an imported site, keeps a version, and the builder sees the change", async () => {
  const list = await tool(access, "list_projects", {});
  assert.ok(list.structuredContent.projects.some((p) => p.id === htmlPid && p.kind === "html" && p.can_edit));
  const gp = await tool(access, "get_project", { project_id: htmlPid });
  assert.ok(gp.structuredContent.files.some((f) => f.path === "css/site.css"));
  const rf = await tool(access, "read_file", { project_id: htmlPid, path: "index.html" });
  assert.match(rf.content[0].text, /Welcome to Lumen/);
  const twice = await tool(access, "edit_file", { project_id: htmlPid, path: "index.html", old_text: "Nope", new_text: "x" });
  assert.equal(twice.isError, true);
  const e = await tool(access, "edit_file", { project_id: htmlPid, path: "index.html", old_text: "Welcome to Lumen", new_text: "Lamps for every room" });
  assert.ok(!e.isError, e.content[0].text);
  const w = await tool(access, "write_file", { project_id: htmlPid, path: "about.html", content: "<!doctype html><title>About us</title><p>Hi</p>" });
  assert.match(w.content[0].text, /Added about\.html/);
  const g = await api("builder/projects/" + htmlPid, { token: A });
  assert.match(g.json.project.files["index.html"].text, /Lamps for every room/);
  assert.ok(g.json.project.pages.some((p) => p.id === "about.html" && p.title === "About us"), "a new page shows in the project's pages");
  const v = await api("builder/projects/" + htmlPid + "/versions", { token: A });
  assert.equal(v.json.versions.filter((x) => /Before changes from Claude/.test(x.label)).length, 1, "one version is kept before the changes");
  const rev = await api("builder/projects/" + htmlPid + "/rev", { token: A });
  assert.equal(rev.json.rev, g.json.rev);
  assert.match(rev.json.saved_by_name, /via Claude/);
  const bad = await tool(access, "write_file", { project_id: htmlPid, path: "../secrets.txt", content: "x" });
  assert.equal(bad.isError, true);
});

test("the connector changes a template app's page", async () => {
  const rp = await tool(access, "read_page", { project_id: appPid, page_id: "home" });
  assert.equal(rp.structuredContent.blocks[0].type, "hero");
  const wrongType = await tool(access, "update_page", { project_id: appPid, page_id: "home", page: { blocks: [{ type: "rocket", props: {} }] } });
  assert.equal(wrongType.isError, true);
  const up = await tool(access, "update_page", { project_id: appPid, page_id: "home", page: { title: "Home", blocks: [{ id: "b1hero", type: "hero", props: { title: "Hot coffee" } }, { type: "text", props: { text: "Open 7am" } }] } });
  assert.ok(!up.isError, up.content[0].text);
  const g = await api("builder/projects/" + appPid, { token: A });
  const blocks = g.json.project.pages[0].blocks;
  assert.equal(blocks[0].props.title, "Hot coffee"); assert.equal(blocks[0].id, "b1hero"); assert.match(blocks[1].id, /^b[0-9a-f]{9}$/);
  const html = await tool(access, "read_file", { project_id: appPid, path: "index.html" });
  assert.equal(html.isError, true, "template apps use pages, not files");
});

test("the connector makes a new project in the account", async () => {
  const c = await tool(access, "create_project", { name: "Pizza place", html: "<!doctype html><html><head><title>Pizza</title></head><body><h1>Pizza</h1></body></html>" });
  const id = c.structuredContent.id;
  const g = await api("builder/projects/" + id, { token: A });
  assert.equal(g.json.role, "owner"); assert.equal(g.json.project.kind, "html"); assert.equal(g.json.meta.visibility, "private");
});

test("another person's projects stay out of reach", async () => {
  const reg = await call("/community/oauth/register", { method: "POST", body: { client_name: "ChatGPT", redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"] } });
  const ok = await call("/community/oauth/approve", { method: "POST", token: B, body: { client_id: reg.json.client_id, redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect", code_challenge: challenge } });
  const code = new URL(ok.json.redirect).searchParams.get("code");
  const t = await call("/community/oauth/token", { method: "POST", body: { grant_type: "authorization_code", code, redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect", client_id: reg.json.client_id, code_verifier: verifier } });
  const bAccess = t.json.access_token;
  const list = await tool(bAccess, "list_projects", {});
  assert.equal(list.structuredContent.projects.length, 0);
  const peek = await tool(bAccess, "read_file", { project_id: htmlPid, path: "index.html" });
  assert.equal(peek.isError, true);
  const write = await tool(bAccess, "edit_file", { project_id: htmlPid, path: "index.html", old_text: "Lamps", new_text: "Mine" });
  assert.equal(write.isError, true);
});

test("Disconnect all ends every connection", async () => {
  const r = await call("/community/oauth/revoke-all", { method: "POST", token: A });
  assert.equal(r.status, 200);
  const after = await rpc(access, "tools/list", {});
  assert.equal(after.status, 401);
  const rt = await call("/community/oauth/token", { method: "POST", form: { grant_type: "refresh_token", refresh_token: refresh, client_id: clientId } });
  assert.equal(rt.json.error, "invalid_grant");
  const still = await api("builder/projects", { token: A });
  assert.equal(still.status, 200, "the person stays signed in to the builder");
});

test("Aster grants require device verifier, explicit write scope, and project role", async () => {
  const verifier="a".repeat(64), challenge=createHash("sha256").update(verifier).digest("hex");
  const grantFor=async (token, builder_access)=>(await api("aster/authorize",{method:"POST",token,body:{challenge,builder_access}})).json.grant;
  const invoke=(token,name,args={},v=verifier)=>api("aster/tools",{method:"POST",token,body:{verifier:v,name,args}});
  const legacy=await grantFor(A, null);
  assert.equal((await invoke(legacy,"list_projects")).status,403);
  const read=await grantFor(A, "read");
  assert.equal((await invoke(read,"list_projects",{},"b".repeat(64))).status,403);
  assert.equal((await invoke(read,"list_projects")).status,200);
  assert.equal((await invoke(read,"edit_file",{project_id:htmlPid})).status,403);
  const write=await grantFor(A,"write");
  assert.equal((await invoke(write,"publish",{project_id:htmlPid})).status,403);
  const other=await grantFor(B,"write");
  assert.equal((await invoke(other,"get_project",{project_id:htmlPid})).json.isError,true);
  const file=await invoke(write,"read_file",{project_id:htmlPid,path:"index.html"});
  assert.equal(file.status,200);
  const old=file.json.content[0].text;
  const newText=old.replace("</body>","<p>Aster verified edit</p></body>");
  assert.notEqual(old,newText);
  const res=await invoke(write,"edit_file",{project_id:htmlPid,path:"index.html",old_text:old,new_text:newText});
  assert.equal(res.status,200);
  assert.notEqual(res.json.isError,true);
  const updated=await invoke(write,"read_file",{project_id:htmlPid,path:"index.html"});
  assert.match(updated.json.content[0].text,/Aster verified edit/);
});
