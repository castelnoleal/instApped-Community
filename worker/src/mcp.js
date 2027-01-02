/* instApped connector: lets people use the Claude or ChatGPT plan they already have to work on their
 * builder projects. © 2026 instApped. All rights reserved.
 *
 * It's a remote MCP server (https://instapped.com/community/mcp) with its own OAuth sign-in:
 *  - Claude and ChatGPT find the sign-in through the OAuth metadata below, register themselves
 *    (dynamic client registration, or a client ID metadata document), and send the person to
 *    /community/oauth/authorize. There the person, signed in to instApped, approves the connection.
 *  - Codes and tokens are signed by this Worker (no storage). Access tokens last an hour, refresh
 *    tokens 90 days. "Disconnect all" in the builder, or signing out everywhere, ends every one of them.
 *  - Every tool checks the person's role on the project, the same as the builder does. Before a
 *    connector changes a project, a saved version is kept so the change can be undone in Versions.
 *
 * Nothing here can spend money, build or publish an app, share a project or change who can see it.
 */
import { builderStore as B } from './builder.js';

const SCOPE = "builder";
const ACCESS_TTL = 3600;
const REFRESH_TTL = 90 * 24 * 3600;
const CODE_TTL = 300;
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const TEXT_EXT = /\.(html?|css|js|mjs|json|txt|md|svg|xml|webmanifest)$/i;
const MAX_FILE = 2_000_000;
const SNAPSHOT_GAP = 15 * 60 * 1000;
const BLOCK_TYPES = "hero, heading, text, image, button, divider, spacer, list, cards, gallery, stats, faq, schedule, contact, links, media, form, todo, notes, habits, expenses, quiz, countdown, timer, memory";

/** The paths this module answers, before the Community app and API. */
export function isConnectorPath(path) {
  return path === "/community/mcp" || path.startsWith("/community/oauth/") ||
    path.startsWith("/community/.well-known/oauth-") || path.startsWith("/.well-known/oauth-") ||
    path.startsWith("/.well-known/openid-configuration/community");
}

const OPEN = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": "authorization,content-type,mcp-protocol-version,mcp-session-id", "access-control-expose-headers": "www-authenticate,mcp-session-id" };
const out = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...OPEN, ...headers } });
const oauthError = (error, description, status = 400) => out({ error, error_description: description }, status);
const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const sha256url = async (s) => b64url(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const nowSec = () => Math.floor(Date.now() / 1000);
const escHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function origins(req) {
  const o = new URL(req.url).origin;
  return { origin: o, issuer: o + "/community", resource: o + "/community/mcp", prm: o + "/community/.well-known/oauth-protected-resource" };
}
function asMetadata(req) {
  const { issuer } = origins(req);
  return {
    issuer,
    authorization_endpoint: issuer + "/oauth/authorize",
    token_endpoint: issuer + "/oauth/token",
    registration_endpoint: issuer + "/oauth/register",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true,
    service_documentation: origins(req).origin + "/builder/",
  };
}
function prMetadata(req) {
  const { issuer, resource } = origins(req);
  return { resource, authorization_servers: [issuer], scopes_supported: [SCOPE], bearer_methods_supported: ["header"], resource_name: "instApped builder", resource_documentation: origins(req).origin + "/builder/" };
}

/* ---------- clients: registered here, or described by a client ID metadata document ---------- */
function okRedirect(u) {
  try {
    const x = new URL(u);
    if (x.hash) return false;
    if (x.protocol === "https:") return true;
    return x.protocol === "http:" && (x.hostname === "localhost" || x.hostname === "127.0.0.1" || x.hostname === "[::1]");
  } catch { return false; }
}
async function register(req, env, H) {
  const b = await req.json().catch(() => null);
  if (!b || !Array.isArray(b.redirect_uris) || !b.redirect_uris.length || b.redirect_uris.length > 6) return oauthError("invalid_redirect_uri", "Give one to six redirect URIs.");
  const r = b.redirect_uris.map(String);
  if (!r.every((u) => u.length <= 500 && okRedirect(u))) return oauthError("invalid_redirect_uri", "Redirect URIs must be https, or http on localhost.");
  const n = String(b.client_name || "An AI app").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 60) || "An AI app";
  const ip = req.headers.get("cf-connecting-ip") || "unknown";
  if (await H.tooMany(env, "mcp-register:" + ip)) return oauthError("slow_down", "Too many tries. Wait a minute.", 429);
  const client_id = "iac_" + (await H.sign(env, { typ: "mcp-client", r, n, exp: nowSec() + 10 * 365 * 24 * 3600 }));
  return out({ client_id, client_id_issued_at: nowSec(), client_name: n, redirect_uris: r, token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }, 201);
}
/* Well-known AI apps that describe themselves with a client ID metadata document. If their document
 * can't be read from here (their site can turn away requests from a server), they're still known by
 * the address of the document, and their return address must then be on that same site. */
const KNOWN_APPS = { "claude.ai": "Claude", "chatgpt.com": "ChatGPT" };
const metaCache = new Map();
const META_TTL = 5 * 60 * 1000;
async function readClientMetadata(id) {
  const hit = metaCache.get(id);
  if (hit && hit.until > Date.now()) return hit.doc;
  let doc = null;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 5000);
    // Cloudflare Workers only take redirect "follow" or "manual" ("error" throws), so take "manual" and refuse any redirect.
    const r = await fetch(id, { headers: { accept: "application/json", "user-agent": "instApped-connector/1.0 (+https://instapped.com/builder/)" }, redirect: "manual", signal: ctl.signal });
    clearTimeout(t);
    if (r.status === 200) {
      const text = await r.text();
      if (text.length <= 20000) doc = JSON.parse(text);
    }
  } catch { doc = null; }
  if (doc && typeof doc === "object") { metaCache.set(id, { doc, until: Date.now() + META_TTL }); if (metaCache.size > 200) metaCache.delete(metaCache.keys().next().value); }
  return doc && typeof doc === "object" ? doc : null;
}
async function resolveClient(env, H, clientId) {
  const id = String(clientId || "");
  if (id.startsWith("iac_")) {
    const c = await H.verify(env, id.slice(4), "mcp-client");
    return c ? { id, name: c.n, redirects: c.r } : null;
  }
  if (/^https:\/\/[^\s]+$/.test(id) && id.length <= 500) {
    // A client ID metadata document: the client ID is the address of a JSON file that describes the client.
    let u;
    try { u = new URL(id); } catch { return null; }
    if (!u.pathname || u.pathname === "/" || u.hash || u.username || u.password) return null;
    const d = await readClientMetadata(id);
    if (d) {
      if (d.client_id !== id || !Array.isArray(d.redirect_uris)) return null;
      const redirects = d.redirect_uris.map(String).filter(okRedirect).slice(0, 10);
      if (!redirects.length) return null;
      const name = String(d.client_name || u.hostname).replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 60) || u.hostname;
      return { id, name, redirects };
    }
    const known = KNOWN_APPS[u.hostname];
    if (known && !u.port) return { id, name: known, redirects: [], sameSite: u.origin };
  }
  return null;
}
/** Whether a return address belongs to this client. */
function allowsRedirect(client, uri) {
  const s = String(uri || "");
  if (client.redirects.includes(s)) return true;
  if (!client.sameSite || !okRedirect(s)) return false;
  try { const x = new URL(s); return x.origin === client.sameSite && !x.username && !x.password; } catch { return false; }
}

/* ---------- sign-in page ---------- */
function page(title, body, script = "") {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(title)} · instApped</title>
<style>body{max-width:520px;margin:8vh auto;padding:20px;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#f6f7fb;color:#1d2433}.card{background:#fff;border:1px solid #e3e6ef;border-radius:16px;padding:22px 22px 18px;box-shadow:0 10px 30px -18px rgba(16,26,46,.35)}h1{font-size:21px;margin:0 0 10px}ul{padding-left:20px;margin:10px 0}li{margin:4px 0}.who{background:#f0f3fb;border-radius:10px;padding:10px 12px;margin:12px 0;font-size:14.5px}.row{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}button,a.btn{all:unset;cursor:pointer;padding:10px 16px;border-radius:10px;font-weight:600;border:1px solid #d4d9e6;background:#fff;color:#1d2433}button.primary{background:#101a2e;color:#fff;border-color:#101a2e}button[disabled]{opacity:.5;cursor:default}small{color:#5b6478;display:block;margin-top:12px;font-size:13px}.bad{color:#b4232c}</style>
<div class="card">${body}</div>${script ? "<script>" + script + "</script>" : ""}</html>`, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
      "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" },
  });
}
function errorPage(msg) {
  return page("Can't connect", `<h1>This connection can't go ahead</h1><p class="bad">${escHtml(msg)}</p><small>Start again from the app you were connecting, such as Claude or ChatGPT.</small>`);
}
async function authorizePage(req, env, H) {
  const q = new URL(req.url).searchParams;
  const client = await resolveClient(env, H, q.get("client_id"));
  if (!client) return errorPage("The app asking to connect couldn't be identified.");
  const redirect = q.get("redirect_uri") || (client.redirects.length === 1 ? client.redirects[0] : "");
  if (!redirect || !allowsRedirect(client, redirect)) return errorPage("The app's return address doesn't match how it registered.");
  const state = q.get("state") || "";
  const back = (params) => { const u = new URL(redirect); for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v); if (state) u.searchParams.set("state", state); return u.toString(); };
  if (q.get("response_type") !== "code") return Response.redirect(back({ error: "unsupported_response_type" }), 302);
  const challenge = q.get("code_challenge") || "";
  if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) return Response.redirect(back({ error: "invalid_request", error_description: "PKCE with S256 is required." }), 302);
  const host = new URL(redirect).host;
  const ask = { client_id: client.id, redirect_uri: redirect, state, code_challenge: challenge, deny: back({ error: "access_denied" }) };
  const body = `<h1>Connect ${escHtml(client.name)} to instApped?</h1>
<p>${escHtml(client.name)} is asking to work on your instApped builder projects. If you allow it, it can:</p>
<ul><li>See your projects and their pages and files</li><li>Change pages and files in projects you own or edit</li><li>Make new projects in your account</li></ul>
<p>It can't build or publish apps, share projects or spend money. Before each change, instApped keeps a saved version you can go back to.</p>
<div class="who" id="who">Checking your instApped account…</div>
<div class="row"><button class="primary" id="ok" disabled>Allow</button><button id="no">Don't allow</button><a class="btn" id="signin" href="/builder/" target="_blank" rel="noopener" hidden>Sign in to instApped</a></div>
<small>After you allow it, you'll go back to ${escHtml(host)}. Only allow a connection you started yourself. You can disconnect it anytime in the builder, under AI.</small>
<p role="status" id="msg" class="bad"></p>`;
  const script = `const A=${JSON.stringify(ask).replace(/</g, "\\u003c")};const $=(i)=>document.getElementById(i);
function tok(){try{return localStorage.getItem('ic_session')||''}catch(e){return''}}
async function who(){const t=tok();if(!t){$('who').textContent='You are not signed in to instApped. Sign in, then come back to this page.';$('signin').hidden=false;$('ok').disabled=true;return}
try{const r=await fetch('/community/api/auth/session',{headers:{Authorization:'Bearer '+t}});const j=await r.json();if(!j.user)throw 0;$('who').textContent='Signed in as '+(j.user.display_name||j.user.username||'your account')+'.';$('signin').hidden=true;$('ok').disabled=false}catch(e){$('who').textContent='Your sign-in has ended. Sign in to instApped again, then come back to this page.';$('signin').hidden=false;$('ok').disabled=true}}
window.addEventListener('storage',who);window.addEventListener('focus',who);who();
$('no').onclick=()=>{location.href=A.deny};
$('ok').onclick=async()=>{$('ok').disabled=true;$('msg').textContent='';try{const r=await fetch('/community/oauth/approve',{method:'POST',headers:{'content-type':'application/json',Authorization:'Bearer '+tok()},body:JSON.stringify(A)});const j=await r.json().catch(()=>({}));if(!r.ok||!j.redirect)throw Error(j.error_description||'The connection could not be approved. Try again.');location.href=j.redirect}catch(e){$('msg').textContent=e.message;$('ok').disabled=false}};`;
  return page("Connect to instApped", body, script);
}
async function approve(req, env, H) {
  const user = await H.currentUser(req, env);
  if (!user) return oauthError("login_required", "Sign in to instApped first.", 401);
  const b = await req.json().catch(() => ({}));
  const client = await resolveClient(env, H, b.client_id);
  if (!client || !allowsRedirect(client, b.redirect_uri)) return oauthError("invalid_client", "The app asking to connect couldn't be identified.");
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(String(b.code_challenge || ""))) return oauthError("invalid_request", "The request is missing its check code.");
  const profile = await H.readRecord(env, "profiles", user.id);
  const code = await H.sign(env, { typ: "mcp-code", sub: user.id, v: profile.token_v || 0, mv: profile.mcp_v || 0, c: await sha256url(client.id), ru: b.redirect_uri, ch: b.code_challenge, n: client.name, exp: nowSec() + CODE_TTL });
  const u = new URL(b.redirect_uri); u.searchParams.set("code", code); if (b.state) u.searchParams.set("state", String(b.state));
  return out({ redirect: u.toString() });
}
async function revokeAll(req, env, H) {
  const user = await H.currentUser(req, env);
  if (!user) return oauthError("login_required", "Sign in to instApped first.", 401);
  const profile = await H.readRecord(env, "profiles", user.id);
  await H.writeRecord(env, "profiles", { ...profile, mcp_v: (profile.mcp_v || 0) + 1 });
  return out({ ok: true });
}

/* ---------- tokens ---------- */
async function readForm(req) {
  const t = (req.headers.get("content-type") || "").toLowerCase();
  if (t.includes("application/json")) return (await req.json().catch(() => ({}))) || {};
  const f = new URLSearchParams(await req.text());
  return Object.fromEntries(f.entries());
}
async function issue(env, H, base) {
  const access_token = await H.sign(env, { typ: "mcp-access", sub: base.sub, v: base.v, mv: base.mv, n: base.n, exp: nowSec() + ACCESS_TTL });
  const refresh_token = await H.sign(env, { typ: "mcp-refresh", sub: base.sub, v: base.v, mv: base.mv, n: base.n, c: base.c, exp: nowSec() + REFRESH_TTL });
  return out({ access_token, token_type: "Bearer", expires_in: ACCESS_TTL, refresh_token, scope: SCOPE });
}
async function current(env, H, p) {
  const profile = await H.readRecord(env, "profiles", p.sub);
  if (!profile || (profile.token_v || 0) !== p.v || (profile.mcp_v || 0) !== p.mv) return null;
  return profile;
}
async function token(req, env, H) {
  const b = await readForm(req);
  if (b.grant_type === "authorization_code") {
    const c = await H.verify(env, String(b.code || ""), "mcp-code");
    if (!c) return oauthError("invalid_grant", "The sign-in code is wrong or has lapsed.");
    if (String(b.redirect_uri || c.ru) !== c.ru) return oauthError("invalid_grant", "The return address doesn't match.");
    if (b.client_id && (await sha256url(String(b.client_id))) !== c.c) return oauthError("invalid_grant", "This code belongs to another app.");
    if (!b.code_verifier || (await sha256url(String(b.code_verifier))) !== c.ch) return oauthError("invalid_grant", "The check code doesn't match.");
    if (!(await current(env, H, c))) return oauthError("invalid_grant", "This connection was ended. Connect again.");
    return issue(env, H, c);
  }
  if (b.grant_type === "refresh_token") {
    const r = await H.verify(env, String(b.refresh_token || ""), "mcp-refresh");
    if (!r) return oauthError("invalid_grant", "Connect instApped again.");
    if (b.client_id && (await sha256url(String(b.client_id))) !== r.c) return oauthError("invalid_grant", "This token belongs to another app.");
    if (!(await current(env, H, r))) return oauthError("invalid_grant", "This connection was ended. Connect again.");
    return issue(env, H, r);
  }
  return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
}

/* ---------- the MCP server ---------- */
const TOOLS = [
  { name: "list_projects", title: "List my instApped projects", description: "Lists the instApped builder projects this person can open: id, name, kind (\"builder\" for template apps made of blocks, \"html\" for imported or HTML sites), their role and when each was last saved. Start here to find the project they mean.", inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: "get_project", title: "Open a project", description: "Shows how a project is laid out. For \"html\" projects: its pages and every file with its size. For \"builder\" projects: the app's name, theme, menu and each page with its blocks (id, type and a short preview). Also gives the link that opens the project in the instApped builder.", inputSchema: { type: "object", properties: { project_id: { type: "string", description: "The project's id, like prj_ab12cd34" } }, required: ["project_id"], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: "read_file", title: "Read a file", description: "Reads one text file of an \"html\" project, such as index.html, css/style.css or js/app.js. Read a file before you change it.", inputSchema: { type: "object", properties: { project_id: { type: "string" }, path: { type: "string", description: "The file's path in the project, like index.html" } }, required: ["project_id", "path"], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: "edit_file", title: "Change part of a file", description: "Replaces exact text in a file of an \"html\" project. old_text must match the file exactly once (include enough around it), unless replace_all is true. Best for small changes. The person sees the change in the builder right away.", inputSchema: { type: "object", properties: { project_id: { type: "string" }, path: { type: "string" }, old_text: { type: "string" }, new_text: { type: "string" }, replace_all: { type: "boolean" } }, required: ["project_id", "path", "old_text", "new_text"], additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "write_file", title: "Write a whole file", description: "Writes a whole text file in an \"html\" project, replacing it if it exists or adding it if it doesn't (new .html files become pages). Use for new files or big rewrites; use edit_file for small changes. Keep relative links between files working.", inputSchema: { type: "object", properties: { project_id: { type: "string" }, path: { type: "string" }, content: { type: "string" } }, required: ["project_id", "path", "content"], additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: true } },
  { name: "read_page", title: "Read a template page", description: "Reads one page of a \"builder\" project (a template app) as JSON: its title, icon and blocks, each with id, type and props. Block types: " + BLOCK_TYPES + ". Read a page before you change it, and copy the shape of existing blocks.", inputSchema: { type: "object", properties: { project_id: { type: "string" }, page_id: { type: "string" } }, required: ["project_id", "page_id"], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: "update_page", title: "Change a template page", description: "Replaces one page of a \"builder\" project with new JSON in the same shape read_page gives: {title, icon, hideTitle, blocks:[{id, type, props}]}. Keep the ids of blocks you keep; new blocks may leave id out. Block types: " + BLOCK_TYPES + ". To add a new page, give a page_id that doesn't exist yet.", inputSchema: { type: "object", properties: { project_id: { type: "string" }, page_id: { type: "string" }, page: { type: "object" } }, required: ["project_id", "page_id", "page"], additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: true } },
  { name: "create_project", title: "Make a new HTML project", description: "Makes a new \"html\" project in the person's instApped account from one HTML page (index.html). Add more files after with write_file. It opens in the instApped builder, where the person can edit it, preview it and build an Android app.", inputSchema: { type: "object", properties: { name: { type: "string", description: "The app's name, up to 40 characters" }, html: { type: "string", description: "A whole HTML page for index.html" } }, required: ["name", "html"], additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: false } },
];
const INSTRUCTIONS = "instApped builder projects are Android apps people make at instapped.com/builder. Use list_projects to find the project the person means, then get_project. \"html\" projects are made of files: read_file before edit_file or write_file. \"builder\" projects are template apps made of blocks: read_page before update_page. Changes save to the person's account and show in the builder straight away; a version is kept before changes so they can be undone in the builder's Versions. Building, publishing and sharing happen in the builder, not here.";

const textResult = (text, isError = false) => ({ content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) });
const jsonResult = (obj) => ({ content: [{ type: "text", text: JSON.stringify(obj, null, 2) }], structuredContent: obj });
class ToolError extends Error {}

function cleanPath(p) {
  const s = String(p || "").replace(/\\/g, "/").replace(/^\.?\//, "").trim();
  if (!s || s.length > 160 || s.includes("..") || s.startsWith("/") || !/^[A-Za-z0-9._\-/ ]+$/.test(s) || s.endsWith("/")) return "";
  return s;
}
const isPage = (p) => /\.html?$/i.test(p);
const mimeOf = (p) => ({ html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", json: "application/json", txt: "text/plain", md: "text/markdown", svg: "image/svg+xml", xml: "application/xml", webmanifest: "application/manifest+json" })[String(p).split(".").pop().toLowerCase()] || "text/plain";
const titleOf = (html, fb) => { const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html || ""); const t = m ? m[1].replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim() : ""; return (t || fb).slice(0, 60); };
const builderUrl = (req, pid) => origins(req).origin + "/builder/#/p/" + pid;

async function openProject(env, H, user, pid, needEdit) {
  if (!B.PID_RE.test(String(pid || ""))) throw new ToolError("That project id doesn't look right. Use list_projects to find it.");
  const meta = await H.readRecord(env, "builder_projects", pid);
  const role = B.roleFor(meta, user);
  if (!meta || !role) throw new ToolError("That project wasn't found, or it isn't shared with this account.");
  if (needEdit && !B.canEdit(role)) throw new ToolError("This account can view that project but not change it. Ask its owner to make you an editor.");
  const cur = await B.readCurrent(env, pid, H);
  if (!cur || !cur.project) throw new ToolError("That project has nothing saved yet. Open it in the builder first.");
  return { meta, role, cur, project: cur.project };
}
async function saveProject(env, H, user, via, o, project) {
  const list = await B.listVersions(env, o.meta.id).catch(() => []);
  const last = list[0];
  if (via === 'Aster' || !last || Date.now() - Date.parse(last.at || 0) > SNAPSHOT_GAP) await B.snapshot(env, o.meta.id, user, ("Before changes from " + via).slice(0, 80), H);
  const fresh = await B.readCurrent(env, o.meta.id, H);
  if (fresh && fresh.rev !== o.cur.rev) throw new ToolError("The project was just saved somewhere else, maybe in the builder. Read it again, then make the change.");
  project.id = o.meta.id;
  const bad = B.checkProject(project); if (bad) throw new ToolError(bad);
  const at = H.now();
  const doc = { rev: o.cur.rev + 1, saved_at: at, saved_by: user.id, saved_by_name: (B.nameOf(user) + " via " + via).slice(0, 60), project };
  await B.writeCurrent(env, o.meta.id, doc, H);
  const app = B.appSummary(project), name = String(project.name || app.name || o.meta.name).slice(0, 80);
  if (JSON.stringify(app) !== JSON.stringify(o.meta.app || {}) || name !== o.meta.name) await H.writeRecord(env, "builder_projects", { ...o.meta, app, name, updated_at: at });
  return doc.rev;
}
function blockPreview(b) {
  const p = (b && b.props) || {};
  const t = p.title || p.text || p.label || p.heading || (Array.isArray(p.items) && p.items[0] && (p.items[0].title || p.items[0].label || p.items[0].text)) || "";
  return String(t).replace(/\s+/g, " ").slice(0, 60);
}

async function callTool(name, args, ctx) {
  const { req, env, H, user, via } = ctx;
  args = args && typeof args === "object" ? args : {};
  if (name === "list_projects") {
    const list = await B.listProjects(env, user, H);
    return jsonResult({ projects: list.map((p) => ({ id: p.id, name: p.name, kind: p.kind, role: p.role, can_edit: B.canEdit(p.role), updated_at: p.updated_at, open_in_builder: builderUrl(req, p.id) })), note: list.length ? undefined : "No projects in this account yet. Projects saved only in a browser aren't in the account; the person can use Save to account in the builder." });
  }
  if (name === "get_project") {
    const o = await openProject(env, H, user, args.project_id, false);
    const p = o.project, base = { id: o.meta.id, name: o.meta.name, kind: p.kind === "html" ? "html" : "builder", role: o.role, can_edit: B.canEdit(o.role), revision: o.cur.rev, saved_at: o.cur.saved_at, open_in_builder: builderUrl(req, o.meta.id) };
    if (base.kind === "html") {
      const files = Object.keys(p.files || {}).sort().map((f) => ({ path: f, text: typeof p.files[f].text === "string", kb: Math.max(1, Math.round(((p.files[f].text || p.files[f].data || "").length) / 1024)) }));
      return jsonResult({ ...base, main_page: p.main, pages: (p.pages || []).map((x) => ({ path: x.id, title: x.title })), files });
    }
    return jsonResult({ ...base, app: { name: (p.app || {}).name, versionName: (p.app || {}).versionName }, theme: p.theme, menu: p.nav, pages: (p.pages || []).map((pg) => ({ id: pg.id, title: pg.title, blocks: (pg.blocks || []).map((b) => ({ id: b.id, type: b.type, preview: blockPreview(b) })) })) });
  }
  if (name === "read_file") {
    const o = await openProject(env, H, user, args.project_id, false);
    if (o.project.kind !== "html") throw new ToolError("This is a template app made of blocks. Use read_page instead.");
    const path = cleanPath(args.path), f = path && o.project.files && o.project.files[path];
    if (!f) throw new ToolError("There's no file " + JSON.stringify(String(args.path || "")) + " in this project. get_project lists the files.");
    if (typeof f.text !== "string") throw new ToolError(path + " is a picture or other file, not text.");
    return textResult(f.text);
  }
  if (name === "edit_file" || name === "write_file") {
    const o = await openProject(env, H, user, args.project_id, true);
    const p = o.project;
    if (p.kind !== "html") throw new ToolError("This is a template app made of blocks. Use read_page and update_page instead.");
    const path = cleanPath(args.path);
    if (!path || !TEXT_EXT.test(path)) throw new ToolError("Use a text file path like index.html, css/style.css or js/app.js.");
    p.files = p.files || {}; p.pages = p.pages || [];
    let text;
    if (name === "edit_file") {
      const f = p.files[path];
      if (!f || typeof f.text !== "string") throw new ToolError("There's no text file " + path + " in this project.");
      const oldT = String(args.old_text ?? ""), newT = String(args.new_text ?? "");
      if (!oldT) throw new ToolError("old_text is empty.");
      const n = f.text.split(oldT).length - 1;
      if (!n) throw new ToolError("old_text wasn't found in " + path + ". Read the file again and copy the text exactly.");
      if (n > 1 && !args.replace_all) throw new ToolError("old_text is in " + path + " " + n + " times. Include more around it, or set replace_all.");
      text = args.replace_all ? f.text.split(oldT).join(newT) : f.text.replace(oldT, () => newT);
    } else text = String(args.content ?? "");
    if (text.length > MAX_FILE) throw new ToolError("That file is too large. Keep files under about 2 MB.");
    const isNew = !p.files[path];
    p.files[path] = { type: (p.files[path] && p.files[path].type) || mimeOf(path), text };
    if (isPage(path)) { const pg = p.pages.find((x) => x.id === path); if (pg) pg.title = titleOf(text, pg.title); else p.pages.push({ id: path, title: titleOf(text, path) }); }
    const rev = await saveProject(env, H, user, via, o, p);
    return textResult((isNew ? "Added " : "Saved ") + path + " (revision " + rev + "). The person sees it in the builder: " + builderUrl(req, o.meta.id));
  }
  if (name === "read_page") {
    const o = await openProject(env, H, user, args.project_id, false);
    if (o.project.kind === "html") throw new ToolError("This project is made of HTML files. Use read_file instead.");
    const pg = (o.project.pages || []).find((x) => x.id === String(args.page_id || ""));
    if (!pg) throw new ToolError("There's no page " + JSON.stringify(String(args.page_id || "")) + ". get_project lists the pages.");
    return jsonResult(pg);
  }
  if (name === "update_page") {
    const o = await openProject(env, H, user, args.project_id, true);
    const p = o.project;
    if (p.kind === "html") throw new ToolError("This project is made of HTML files. Use edit_file or write_file instead.");
    const pid = String(args.page_id || "").trim();
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(pid)) throw new ToolError("page_id should be short, like home or menu, with lowercase letters, numbers and dashes.");
    const np = args.page && typeof args.page === "object" && !Array.isArray(args.page) ? args.page : null;
    if (!np || !Array.isArray(np.blocks)) throw new ToolError("page needs a blocks list.");
    if (np.blocks.length > 80) throw new ToolError("That's too many blocks for one page.");
    const ids = new Set();
    const blocks = np.blocks.map((b, i) => {
      if (!b || typeof b !== "object" || typeof b.type !== "string") throw new ToolError("Block " + (i + 1) + " needs a type.");
      if (!BLOCK_TYPES.split(", ").includes(b.type)) throw new ToolError("Block " + (i + 1) + " has the type " + JSON.stringify(b.type) + ", which the builder doesn't have. Types: " + BLOCK_TYPES + ".");
      let id = typeof b.id === "string" && /^[a-z0-9]{4,24}$/i.test(b.id) && !ids.has(b.id) ? b.id : "b" + crypto.randomUUID().replace(/-/g, "").slice(0, 9);
      ids.add(id);
      return { id, type: b.type, props: b.props && typeof b.props === "object" && !Array.isArray(b.props) ? b.props : {} };
    });
    p.pages = p.pages || [];
    const old = p.pages.find((x) => x.id === pid);
    const page = { ...(old || {}), id: pid, title: String(np.title || (old && old.title) || pid).slice(0, 40), icon: String(np.icon || (old && old.icon) || "star").slice(0, 30), hideTitle: Boolean(np.hideTitle ?? (old && old.hideTitle)), blocks };
    if (old) p.pages[p.pages.indexOf(old)] = page; else { if (p.pages.length >= 20) throw new ToolError("This app already has the most pages it can have."); p.pages.push(page); }
    const rev = await saveProject(env, H, user, via, o, p);
    return textResult((old ? "Saved the page " : "Added the page ") + pid + " (revision " + rev + "). " + (old ? "" : "To show it in the app's menu, the person can add it under Menu in the builder. ") + "The person sees it in the builder: " + builderUrl(req, o.meta.id));
  }
  if (name === "create_project") {
    const html = String(args.html || ""), appName = String(args.name || "").replace(/\s+/g, " ").trim().slice(0, 40) || titleOf(html, "My app");
    if (!/<html|<body|<!doctype/i.test(html)) throw new ToolError("html should be a whole HTML page.");
    if (html.length > MAX_FILE) throw new ToolError("That page is too large. Keep it under about 2 MB.");
    const all = await H.listRecords(env, "builder_projects");
    if (all.filter((m) => m.owner_id === user.id).length >= 60) throw new ToolError("This account has the most projects it can keep. The person can delete one in the builder.");
    const pid = "prj_" + crypto.randomUUID().replace(/-/g, "").slice(0, 12), at = H.now();
    const project = { id: pid, name: appName, kind: "html", template: "imported", main: "index.html", files: { "index.html": { type: "text/html", text: html } }, pages: [{ id: "index.html", title: titleOf(html, appName) }], app: { name: appName } };
    const meta = { id: pid, owner_id: user.id, owner_name: B.nameOf(user), name: appName, template: "imported", kind: "html", visibility: "private", collaborators: [], builds: [], app: B.appSummary(project), created_at: at, updated_at: at };
    await H.writeRecord(env, "builder_projects", meta);
    await B.writeCurrent(env, pid, { rev: 1, saved_at: at, saved_by: user.id, saved_by_name: (B.nameOf(user) + " via " + via).slice(0, 60), project }, H);
    return jsonResult({ id: pid, name: appName, open_in_builder: builderUrl(req, pid), note: "Made a private project. The person can open it in the builder to preview it and build an Android app." });
  }
  throw new ToolError("There's no tool called " + name + ".");
}

async function mcp(req, env, H) {
  const { prm } = origins(req);
  const unauth = (msg) => new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: msg }, id: null }), { status: 401, headers: { "content-type": "application/json", ...OPEN, "www-authenticate": `Bearer resource_metadata="${prm}", scope="${SCOPE}"` } });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "Use POST." }), { status: 405, headers: { allow: "POST", "content-type": "application/json", ...OPEN } });
  const t = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const grant = t ? await H.verify(env, t, "mcp-access") : null;
  if (!grant) return unauth("Connect your instApped account.");
  let msg;
  try { msg = await req.json(); } catch { return out({ jsonrpc: "2.0", error: { code: -32700, message: "That message isn't JSON." }, id: null }, 400); }
  if (Array.isArray(msg)) return out({ jsonrpc: "2.0", error: { code: -32600, message: "Send one message at a time." }, id: null }, 400);
  const id = msg && msg.id !== undefined ? msg.id : null;
  const reply = (result) => out({ jsonrpc: "2.0", id, result });
  const error = (code, message) => out({ jsonrpc: "2.0", id, error: { code, message } });
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return error(-32600, "That isn't a JSON-RPC request.");
  if (msg.id === undefined) return new Response(null, { status: 202, headers: OPEN }); // a notification
  const profile = await current(env, H, grant);
  if (!profile) return unauth("This connection was ended. Connect instApped again.");
  const user = { ...profile, role: "member" };
  const m = msg.method, params = msg.params || {};
  if (m === "initialize") {
    const asked = String(params.protocolVersion || "");
    return reply({ protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[1], capabilities: { tools: { listChanged: false } }, serverInfo: { name: "instapped-builder", title: "instApped builder", version: "1.0.0" }, instructions: INSTRUCTIONS });
  }
  if (m === "ping") return reply({});
  if (m === "tools/list") return reply({ tools: TOOLS });
  if (m === "resources/list") return reply({ resources: [] });
  if (m === "prompts/list") return reply({ prompts: [] });
  if (m === "tools/call") {
    const via = String(grant.n || "an AI app").slice(0, 30);
    try { return reply(await callTool(String(params.name || ""), params.arguments, { req, env, H, user, via })); }
    catch (e) {
      if (e instanceof ToolError) return reply(textResult(e.message, true));
      console.error("connector tool failed", params.name, e && e.message);
      return reply(textResult("Something went wrong on instApped's side. Try again in a moment.", true));
    }
  }
  return error(-32601, "instApped doesn't know " + m + ".");
}

/** Everything the connector answers. H carries the Community Worker's helpers. */
export async function connectorRoute(req, env, H) {
  const path = new URL(req.url).pathname;
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: OPEN });
  if (!env.BUILDS) return out({ error: "unavailable", error_description: "The connector isn't available right now." }, 503);
  if (/^\/(community\/)?\.well-known\/oauth-protected-resource/.test(path)) return out(prMetadata(req), 200, { "cache-control": "public, max-age=3600" });
  if (/^\/(community\/)?\.well-known\/oauth-authorization-server/.test(path) || /openid-configuration/.test(path)) return out(asMetadata(req), 200, { "cache-control": "public, max-age=3600" });
  try {
    if (path === "/community/mcp") return await mcp(req, env, H);
    if (path === "/community/oauth/register" && req.method === "POST") return await register(req, env, H);
    if (path === "/community/oauth/authorize" && req.method === "GET") return await authorizePage(req, env, H);
    if (path === "/community/oauth/approve" && req.method === "POST") return await approve(req, env, H);
    if (path === "/community/oauth/token" && req.method === "POST") return await token(req, env, H);
    if (path === "/community/oauth/revoke-all" && req.method === "POST") return await revokeAll(req, env, H);
  } catch (e) {
    console.error("connector route failed", path, e && e.message);
    return oauthError("server_error", "Something went wrong. Try again.", 500);
  }
  return out({ error: "not_found" }, 404);
}

/** The native Aster grant is intentionally distinct from MCP OAuth tokens.
 * The caller verifies its device-bound verifier and scope before dispatch.
 */
export async function asterBuilderTool(name, args, access, ctx) {
  const read = ["list_projects","get_project","read_file","read_page"];
  const write = ["edit_file","write_file","update_page","create_project"];
  if (!read.includes(name) && !(access === "write" && write.includes(name))) {
    return out({error:"This Aster connection does not permit that action."},403);
  }
  try {
    return out(await callTool(name,args,ctx));
  } catch(e) {
    if (e instanceof ToolError) return out(textResult(e.message,true));
    return out({error:"Builder operation failed."},500);
  }
}
