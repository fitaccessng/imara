# IMARA

IMARA is a secure digital home for documents and files. The repository includes the
app foundation, account security flows, a PostgreSQL-backed Free subscription, and
Phase 2's private file library, quota-safe uploads, and folder management.

For the source-verified current platform map, feature status, API/module overview,
data model, mobile readiness, and known documentation drift, see
[the current system audit](./docs/IMARA_CURRENT_SYSTEM_AUDIT.md). Some status
statements below and in older documents predate the current implementation.
For a page-by-page map of the browser experience, see the
[IMARA Web Page & Feature Guide](./docs/IMARA_WEB_GUIDE.md).

## Stack

- `apps/web`: React, TypeScript, Vite, Tailwind CSS, React Router, TanStack Query,
  React Hook Form and Zod
- `apps/api`: NestJS, TypeScript, Prisma and PostgreSQL
- Local database: PostgreSQL 16 via Docker Compose

## Requirements

- Node.js `22.22.3+`, `24.15+`, or `26+`
- npm
- Docker with the Compose plugin, for local PostgreSQL
- SMTP credentials for real email delivery (optional for local testing)

## Run locally

From the repository root:

```sh
npm install
cp .env.example .env
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
docker compose up -d postgres
npm run prisma:generate -w @imara/api
npm run prisma:deploy -w @imara/api
```

The API template's `DATABASE_URL` matches the local Compose service. For local
testing without an SMTP provider, set `EMAIL_DELIVERY=console` in
`apps/api/.env`. Email verification is temporarily skipped for local testing:
new accounts are auto-verified, and existing unverified local accounts can sign
in. Password-reset and workspace invitation links are printed to the API log
instead of emailed; open those links in the browser. This mode is only honored
when `NODE_ENV` is `development` or `test`.
Printed links contain usable one-time tokens, so keep local API logs private.
For local photo/video uploads, use `OBJECT_STORAGE_DRIVER=local`; files are kept
under the ignored `apps/api/.local-object-storage/` directory. This driver is
rejected outside development/test. In production, the API uses
`OBJECT_STORAGE_DRIVER=hivepod` to send objects over authenticated HTTPS to a
small service running on the `imara-documents` HivePod. That service writes to
the pod's persistent `/home/hivepod/data/imara-storage/objects` volume. The API
requires `HIVEPOD_STORAGE_URL` and a private `HIVEPOD_STORAGE_TOKEN`; the
S3-compatible `OBJECT_STORAGE_DRIVER=s3` remains available when Hive Buckets are
operational.
For real email delivery, use `EMAIL_DELIVERY=smtp` and configure
`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM`. The
console mode is not used in production.

Run the API and web app in separate terminals:

```sh
npm run dev:api
```

```sh
npm run dev
```

The frontend is served at `http://localhost:5173` and the API at
`http://localhost:3001/api/v1`. In development, the web app defaults to the
same-origin `/api/v1` path and Vite proxies API requests to port `3001`, avoiding
browser CORS issues when Vite selects a different port. Set `VITE_API_URL` in
`apps/web/.env` only when the API is hosted at a different URL. If using a
direct cross-origin API URL, add the exact frontend origin to `CORS_ORIGINS` in
`apps/api/.env`.

No sample account is created. The seed command only verifies the database connection:

```sh
npm run prisma:seed -w @imara/api
```

## Validation

```sh
npm run build
npm test
```

The frontend and API packages also expose targeted `build` and `test` scripts. The
current `npm test` workspace suite covers API unit tests; the frontend is type-checked
and production-built, but does not yet have a separate UI test runner. Prisma schema
and migration details, API routes, cookie/CORS settings, SMTP behavior, and security
notes are documented in [apps/api/README.md](./apps/api/README.md).

## Phase 1 and 2 functionality

- Registration, login, logout, email verification and resend
- Forgot/reset password and authenticated password change
- HttpOnly, server-side revocable sessions; active-session listing and revocation
- Profile updates, account storage/subscription information and dashboard summary
- Argon2id password hashing, hashed single-use email tokens, DTO validation, origin
  checks, secure headers, and rate limits
- A Free plan quota of 5,368,709,120 bytes (5 GiB), stored as a logical allowance
- Private file upload/download/delete and owned folder management
- PDF, DOCX, PPTX, and media previews; in-browser CSV/XLSX editing and PDF notes
- S3-compatible DockHive Hive Buckets integration, configured with environment values
- Atomic quota reservations, persisted file metadata, and dashboard storage accounting

## Not implemented yet

Scanner/OCR, sharing, paid plans/payments, business workspaces,
notifications, and administration are future milestones. Object storage remains
unavailable until a DockHive S3-compatible endpoint, bucket, and access credentials are
configured; no credentials or provider endpoint are checked into this repository.

## Configuration and deployment

The checked-in environment files are examples only. Do not commit `.env` files or
production credentials. For production, use managed PostgreSQL, HTTPS, a production
frontend origin in `CORS_ORIGINS`, `COOKIE_SECURE=true`, and real SMTP credentials.
Review the API README for cross-site cookie configuration and operational caveats.

For the `www.useimara.space` web deployment, map `api.useimara.space` to the
DockHive API service and serve it over HTTPS. Set `VITE_API_URL` to
`https://api.useimara.space/api/v1` in the web build environment, and allow the
frontend origins below in the API's `CORS_ORIGINS`. Use `COOKIE_SECURE=true` and
`COOKIE_SAME_SITE=lax`; keeping the API on the same site avoids browsers' third-party
cookie restrictions. Until the custom API domain is active, production builds should
not be deployed with this endpoint.

Set `VITE_PUBLIC_APP_URL` to
`https://www.useimara.space` in the web build environment. Set `FRONTEND_URL` to the
same URL in the API environment so email links point to the deployed app, and set
`CORS_ORIGINS=https://www.useimara.space,https://useimara.space` if both hostnames
serve the app.

For Google sign-in, set `GOOGLE_CLIENT_ID` in the deployed API service to the same
Web application OAuth client ID used as `VITE_GOOGLE_CLIENT_ID` in the web/mobile
build. Add `https://www.useimara.space` to that Web client's Authorized JavaScript
origins. Android also needs an Android OAuth client registered for package
`app.useimara.space` and the signing certificate SHA-1 fingerprints for the builds
you distribute. Redeploy the API after changing its environment; otherwise Google
sign-in returns HTTP 503 even if the Google button is configured in the app.

For email, set `EMAIL_DELIVERY=smtp`, `SMTP_HOST=smtp-relay.brevo.com`,
`SMTP_PORT=587`, `SMTP_SECURE=false`, and `SMTP_USER` to the SMTP login provided by
your email provider. Set `SMTP_PASSWORD` to the provider's SMTP key (not your
account password), and `SMTP_FROM` to a sender address verified by that provider,
for example `IMARA <noreply@useimara.space>`. Add these values to the API host's
environment/secret settings as well as local `apps/api/.env` when testing locally.
Never put the SMTP key in the web app environment or commit it.

For Namecheap cPanel, build the web app with `npm run build -w @imara/web` and
upload the **contents** of `apps/web/dist` (including `.htaccess`) into the
document root assigned to `www.useimara.space` in cPanel's Domains page. Point the
domain's DNS at the server using the exact record/target shown by Namecheap or
your DNS provider, then enable HTTPS in cPanel. The `.htaccess` file disables
directory indexes and routes client-side pages back to `index.html`. The current
build output includes this rule; a LiteSpeed/Apache 404 on `/respond/<token>` or
`/form/<token>` means the files or rewrite rules are not active in that domain's
document root. Configure `useimara.space` to serve the same SPA document root as
`www.useimara.space`; generated public links use the `www` host. Verify both a
direct deep-link load and a browser refresh after each web deployment.

### Viewing and editing documents

PDF, DOCX, and PPTX files have browser previews. CSV/XLSX can be edited in a
spreadsheet grid; PDFs support page notes; DOCX/PPTX support lightweight text
editing while retaining the surrounding document package. WPS files are previewed
when they use the supported OOXML package format; legacy binary WPS files must be
converted to DOCX or PDF first. Complex layout, images, and mixed text formatting
are not fully represented in these previews. These features run in the browser and
do not require a document server. Saves use the API's permission and quota checks.

The current Word editing path updates the DOCX OOXML package with JSZip and renders
original page layout with `docx-preview`. New Word files use A4 portrait pages,
one-inch margins, Arial 11 pt, and 1.15 line spacing. Basic text styling, paragraph
styles, alignment, lists, indentation, spacing, and find/replace are available.
Files containing structures the editor cannot safely round-trip (such as tables,
images, hyperlinks, lists imported with numbering metadata, manual page breaks, or
unsupported run/paragraph properties) open read-only so saving cannot silently
discard that content. Spreadsheet editing uses `@e965/xlsx`; PDF annotation uses
`pdf-lib`. Word changes currently require an explicit Save; automatic saving and
version restoration are not implemented.
