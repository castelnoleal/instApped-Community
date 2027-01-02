# instApped Community

A community hub for independent app makers and testers. Features include public app discovery, creator profiles, app listings with access links (website, app link, forms, Drive), profile photos and app icons, weekly highlights, an inbox for announcements, admin-managed ads, test-only requests, reciprocal 1:1 testing exchanges, feedback, comments, help, settings, and an admin entry point.

## Architecture

- **Public repository:** frontend and Cloudflare Worker source.
- **Private GitHub repository:** encrypted JSON records, one record per file.
- **Cloudflare Worker:** authentication, authorization, validation, encryption/decryption, GitHub API gateway.
- **Cloudflare R2:** private APK/AAB/ZIP build objects. Binary builds do not belong in Git history.

The browser never receives a GitHub token, encryption key, or direct access to the private data repository. This implementation does not use Supabase or Cloudflare D1 for community records.

## Current implementation

- Email/password signup and login with PBKDF2 password hashing.
- Signed bearer sessions with a seven-day expiry.
- Public app discovery and creator profile display.
- Creator-owned app listings, publish/draft state, testing rules, and metadata.
- Test-only requests become active immediately.
- 1:1 exchange requests require a published app owned by the requester and creator acceptance. Acceptance creates the reciprocal assignment.
- Comments and tester feedback.
- Private R2 build uploads and short-lived signed download tickets.
- Admin role derived from the Worker-side `ADMIN_EMAILS` allowlist.
- AES-GCM encryption for each GitHub-stored JSON record.

## Private data repository

The private database repository is [castelnoleal/instAppedComBase](https://github.com/castelnoleal/instAppedComBase). The Worker configuration points to this repository; keep it private.

## Deployment

Follow [worker/README.md](worker/README.md) carefully. The private GitHub data repository must be created before the API can read/write records. The frontend has the API address set in `API_URL` near the top of the script in `index.html`; change it there if the API moves. The app works from any folder (for example instapped.com/community/) because all its links are relative.

## Sign-in for the instApped Builder

The builder on instapped.com needs a Community account. It sends people to `/community/?next=/builder/…`; after they sign in or create an account they continue to that page. Only `/builder/` and `/website-builder/` addresses on the same site are accepted.

## Important limitations before public launch

This is a working architectural foundation, not a production-certified community service. Email verification, email-based password recovery, MFA, session revocation, robust rate limiting, abuse/reporting workflows, admin moderation actions, security audit logs, and automated backups still need implementation. Set `FRONTEND_ORIGIN` to the exact Pages/custom domain. Do not use a wildcard origin for the public deployment.

GitHub is versioned file storage, not a transactional database. The API writes individual encrypted files and relies on GitHub's blob SHA to reject conflicting updates. It has API rate limits and is not suitable for high-volume concurrent workloads. Plan load testing and recovery procedures before inviting a large user base.

Private build storage uses R2. Configure a private R2 bucket binding named `BUILDS`; downloads are streamed through a short-lived signed Worker ticket and are not public object URLs.

## Repository

Frontend and Worker source: https://github.com/castelnoleal/instApped-Community
