// Stands in for the internet when the connector runs in workerd (Cloudflare's Workers runtime) in tests:
// serves Claude's and ChatGPT's client ID metadata documents, and turns one away the way a bot check would.
const json = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
export default {
  async fetch(req) {
    const u = new URL(req.url);
    if (u.href === "https://claude.ai/oauth/mcp-oauth-client-metadata") return json({ client_id: u.href, client_name: "Claude", client_uri: "https://claude.ai", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" });
    if (u.href === "https://chatgpt.com/oauth/J6q1test/client-metadata.json") return json({ client_id: u.href, client_name: "ChatGPT", redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"] });
    if (u.href === "https://chatgpt.com/oauth/J6q1blocked/client-metadata.json") return new Response("Just a moment...", { status: 403 });
    if (u.href === "https://moved.test/meta.json") return new Response(null, { status: 302, headers: { location: "https://elsewhere.test/meta.json" } });
    return new Response("not here", { status: 404 });
  },
};
