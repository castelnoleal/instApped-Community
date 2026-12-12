# instApped Community — GitHub + Cloudflare Worker

## Architecture

- `instApped-Community` (public): static frontend and Worker source.
- `instApped-Community-Data` (private): encrypted JSON records only.
- Cloudflare Worker: authentication, authorization, encryption, GitHub API access.
- Cloudflare R2: private APK/AAB/ZIP binaries. GitHub is not suitable for large binary uploads.

No GitHub token, encryption key, or database contents are sent to the browser.

## 1. Create the private data repository

In GitHub, create **castelnoleal/instApped-Community-Data** with visibility **Private**, initialize with a README, and use branch `main`. Do not make this repository public. The GitHub integration available to this session cannot create a new repository or change its visibility, so this one step must be done in GitHub's UI.

Create these empty directories by adding a `.gitkeep` file in each:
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
   - `GITHUB_TOKEN`: fine-grained GitHub PAT, resource owner castelnoleal, repository access limited to **instApped-Community-Data**, permissions **Contents: Read and write** and **Metadata: Read-only**.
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
