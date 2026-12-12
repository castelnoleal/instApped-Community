# instApped Community

A community hub for app creators and testers: public app discovery, creator profiles, app listings, testing requests, 1:1 testing exchanges, feedback, and an admin entry point.

## Current MVP

- Email/password authentication through Supabase Auth.
- Public app discovery and creator listings.
- Creator profile editing and app listing management.
- Test-only requests activate immediately; 1:1 exchange requests require one published app owned by the requester and creator acceptance. Accepting an exchange automatically creates the reciprocal active test assignment.
- APK, AAB, and ZIP build uploads to a private Supabase Storage bucket, with short-lived signed download links after testing access is granted.
- Public app-page comment threads plus private tester feedback submission from accepted testing requests.
- InstApped promotional banner and in-app help panel.
- Admin navigation for accounts with the admin role.

## Stack

- Responsive static frontend (HTML/CSS/JavaScript).
- Supabase Auth, Postgres, Row Level Security, RPC functions.
- Deployable to Cloudflare Pages, GitHub Pages, or any static host.

## Setup

1. Create a Supabase project.
2. Open SQL Editor and run `supabase/schema.sql`.
3. In Authentication > Providers, enable Email. Configure email confirmation and redirect URLs for your deployed domain.
4. In Table Editor, set `profiles.role = 'admin'` for your trusted administrator account only. Never let users self-assign admin.
5. Create a **private** Storage bucket named `app-builds`. The SQL script adds owner-folder upload/update/delete policies and authenticated read access for signed download URLs.
6. Deploy the repository root as a static site. Open the app, enter the Supabase Project URL and public anon/publishable key. The browser stores these two public client settings locally.
7. Test with two separate accounts: publish an app from account A; request test-only and exchange from account B; accept as A; submit feedback as B.

## Security and launch notes

- The frontend uses only the Supabase public anon/publishable key. **Never put a service-role key or signing secret in browser code.**
- RLS and RPC functions enforce ownership and request eligibility. Test the policies in a staging project before launch.
- Build uploads are private and downloads use short-lived signed URLs, but malware scanning, content moderation, abuse reporting, rate limiting, email/push notifications, and audit logs remain production follow-ups.
- Exchange is recorded as a single accepted 1:1 agreement. It does not automatically install software or verify that either party completed testing; add explicit completion confirmations and dispute handling before public launch.
- Admin tools are intentionally conservative in this first version. Grant admin role manually in the database.

## Deployment

For Cloudflare Pages, connect this repository, use the repository root as the build output directory, and leave the build command empty. Add a custom domain when ready.
