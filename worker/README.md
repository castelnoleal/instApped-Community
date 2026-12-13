# instApped Community — GitHub + Cloudflare Worker

## Architecture

- `instApped-Community` (public): static frontend and Worker source.
- `instAppedComBase` (private): encrypted JSON records only.
- Cloudflare Worker: authentication, authorization, encryption, GitHub API access.
- Cloudflare R2: private APK/AAB/ZIP binaries. GitHub is not suitable for large binary uploads.

No GitHub token, encryption key, or database contents are sent to the browser.

## 1. Create the private data repository

The private repository **castelnoleal/instAppedComBase** is already created and initialized on branch `main`. Keep its visibility set to **Private**.

The initial collection directories have already been created:
- `data/profiles/`
- `data/apps/`
- `data/test_requests/`
- `data/feedback/`
- `data/app_comments/`
- `data/notifications/`

Records are individually AES-256-GCM encrypted. Do not edit data files manually.

## 2. Create Cloudflare resources

1. Create a Worker named `instapped-community-api`.
2. Create an R2 bucket named `instapped-community-builds`.
3. Deploy this `worker/` directory using Wrangler: `cd worker && npx wrangler deploy`. For automated deploys, add GitHub Actions repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`; `.github/workflows/deploy-community-worker.yml` deploys when Worker files change.
4. Bind the R2 bucket using the binding name `BUILDS` (already described in wrangler.toml).
5. Set Worker secrets:
   - `GITHUB_TOKEN`: fine-grained GitHub PAT, resource owner castelnoleal, repository access limited to **instAppedComBase**, permissions **Contents: Read and write** and **Metadata: Read-only**.
   - `DATA_ENCRYPTION_KEY`: base64-encoded 32 random bytes.
   - `SESSION_SECRET`: long random secret (at least 32 random bytes).
6. Set `ADMIN_EMAILS` as a Worker variable to your trusted admin email address(es), comma-separated.
7. Set the Worker variable `FRONTEND_ORIGIN` to your exact Cloudflare Pages/custom domain (for example `https://community.instapped.com`). Do not leave it as `*` for public launch.

Generate secrets locally:
```bash
openssl rand -base64 32  # DATA_ENCRYPTION_KEY
openssl rand -hex 32     # SESSION_SECRET
npx wrangler secret put GITHUB_TOKEN
npx wrangler secret put DATA_ENCRYPTION_KEY
npx wrangler secret put SESSION_SECRET
```

## 3. Configure frontend

Deploy the repository root to Cloudflare Pages. Set the Worker API URL in the community setup screen. This URL is public; secrets are not.

## 4. Important launch limitations

- This is a GitHub-backed starter, not a high-throughput transactional database. Every record is a separate encrypted GitHub file. GitHub API rate limits and write races limit scale.
- Account creation/login is implemented with PBKDF2 password hashing and signed 7-day bearer sessions. Email verification, password-reset email delivery, MFA, session revocation, and abuse throttling are not yet implemented. Do not present this as production-grade identity until those are added.
- Private R2 build downloads require a signed-download proxy/custom domain. The starter intentionally refuses to expose public build URLs by default. Implement the download proxy before enabling build downloads in production.
- Configure strict CORS, rate limits, request size limits, security headers, backup/recovery, audit logging, moderation/reporting, and concurrency-safe writes before launch.
- GitHub's history is a recovery mechanism, not a substitute for encrypted offsite backups.
- This backend deliberately does not use Supabase or D1 for application records.

## Phase 1 security changes (branch phase1-stabilization)

- **Admin:** admin rights now come from `ADMIN_USER_IDS` in `wrangler.toml`. `ADMIN_EMAILS` alone no longer makes anyone admin, because emails are not verified yet. After signing up, call `GET /api/auth/session` with your token to read your account id, add it to `ADMIN_USER_IDS`, and redeploy.
- **Sessions and download tickets** carry a token type, so a download link can no longer be used as a login. Tokens issued before this change stop working; users sign in again.
- **Email index:** each account gets an encrypted `data/email_index/<hmac>.json` file. Login and signup read one file instead of every profile. Accounts created before this change need `LEGACY_EMAIL_SCAN = "1"` set once so their first login builds the index (the private repo had no accounts when this was written).
- **Password check** reads the hash's version prefix and compares in constant time.
- **Create requests** keep only known fields for apps, comments and feedback. Feedback records store the app owner, so owners can read feedback on their apps.
- **CORS:** `FRONTEND_ORIGINS` lists exact allowed origins, including `https://instapped.com`.
- **CPU note:** each password hash costs about 50 ms of CPU. The Workers Free plan allows about 10 ms per request, so signup and login need the Workers Paid plan or a lighter hash setting.


## instapped.com/community

The Worker has a route for `instapped.com/community*` (see `wrangler.toml`).
- `/community/api/*` is the API (same as `/api/*` on the workers.dev address, which still works).
- Every other `/community/*` path is fetched from the Cloudflare Pages project set in `FRONTEND_PAGES_URL`, so the app is published by pushing to this repo as before.
- On instapped.com the app calls its API at `/community/api`, so no other server address is used. If the Community moves to its own domain later, change the route and `FRONTEND_PAGES_URL`.

## Community features (December 2026)

- **App links instead of uploads:** makers add a website link, an app link and any extra links (forms, Drive, store pages) for the same app. `POST /api/storage/upload` now answers 410. Builds uploaded earlier can still be downloaded by the maker, accepted testers and the admin.
- **Icons:** `POST /api/storage/icon` takes one PNG, JPG, WebP or GIF up to 2 MB (checked by its bytes, not its name) and stores it in R2 under `icons/`. `GET /api/icons/<id>.<ext>` serves it with `nosniff` and a locked-down content security policy. The app shrinks icons to 256 px before upload where the browser can.
- **New tables:** `ads` (admin writes, public reads active ones), `announcements` (admin writes, everyone reads), `site_feedback` (members write, admin reads), `feedback_replies` (the tester, the maker and the admin), plus `parent_id` on `app_comments` for replies. Replies, comments and feedback send a notification to the other person.
- **Admin:** can read every row, message one member through `notifications`, and download any build.
- **Weekly highlights:** `GET /api/stats/weekly` returns top testers, most tested apps and top creators for the last 7 days (names, icons and counts only), cached for 10 minutes.
- **Read cache:** records are cached in the Worker by git blob sha, so unchanged files aren't fetched from GitHub again. A changed file has a new sha and is always read fresh.

## Apps built with instApped (December 2026)

- instApped (create.instapped.com and the Android app) has **Share on Community** in Projects and on the build-ready screen. It opens `instapped.com/community/#/import=<data>` with the device's projects: name, version, website, a small icon and the newest build ID. The data sits in the address fragment, so it never reaches a server, and the app clears it from the address straight away.
- After signing in (or signing up), the member sees **Your instApped apps** and picks what to share. Sharing saves a normal listing plus `instapped_build_id` and `instapped_pid`.
- The Worker checks every build ID with the instApped build service (`INSTAPPED_API`, `GET /build/<id>` must say success) before saving it. Only the build ID is stored; the APK stays with the build service, so Community storage does not grow with builds.
- Accepted testers, the maker and admins download through `storage/signed-url` and `storage/download`, which stream `GET /download/<id>/apk` from the build service. Other members and guests only see `has_instapped_build`, never the build ID.
- When the maker rebuilds in instApped, the old build is replaced there. Testers asking for it get a clear "ask the maker to share their newest build" message; the maker taps Share on Community again and then **Share newest build**.
- `compatibility_flags = ["global_fetch_strictly_public"]` lets this Worker reach `api.instapped.com`, which is on the same zone.
