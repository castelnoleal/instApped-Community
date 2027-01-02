# Runs the Community Worker in workerd (Cloudflare's Workers runtime) for worker/test/workerd.test.mjs.
using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "main", worker = .community),
    (name = "fake-internet", worker = .fake),
  ],
  sockets = [ (name = "http", address = "127.0.0.1:8799", http = (), service = "main") ]
);
const community :Workerd.Worker = (
  modules = [
    (name = "index.js", esModule = embed "../../src/index.js"),
    (name = "builder.js", esModule = embed "../../src/builder.js"),
    (name = "mcp.js", esModule = embed "../../src/mcp.js"),
    (name = "aster-connect.js", esModule = embed "../../src/aster-connect.js"),
  ],
  compatibilityDate = "2026-12-12",
  compatibilityFlags = ["global_fetch_strictly_public"],
  globalOutbound = "fake-internet",
  bindings = [
    (name = "SESSION_SECRET", text = "test-secret-test-secret-test-secret-test-secret-test-secret-0000"),
    (name = "GITHUB_OWNER", text = "o"),
    (name = "GITHUB_DATA_REPO", text = "d"),
    (name = "FRONTEND_ORIGINS", text = "https://instapped.com"),
    # The sign-in page doesn't touch storage; the connector only checks that a bucket is bound.
    (name = "BUILDS", json = "{}"),
  ],
);
const fake :Workerd.Worker = (
  modules = [ (name = "fake-internet.js", esModule = embed "fake-internet.js") ],
  compatibilityDate = "2026-12-12",
);
