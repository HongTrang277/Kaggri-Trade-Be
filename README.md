# Kaggri Trade Backend

Independent NestJS backend for Kaggri Trade. Module 1 implements authentication and user profiles. Module 2 adds Vendor onboarding, Admin review, digitally signed agreements, and selling eligibility.

## Requirements

- Node.js 22.22 or newer
- npm 10 or newer
- PostgreSQL 16 (a compatible recent PostgreSQL version also works)

Docker is not required.

## Local setup

1. Create a PostgreSQL database and user (run these statements as a PostgreSQL administrator):

   ```sql
   CREATE USER kaggri_app WITH PASSWORD 'choose_a_local_password';
   CREATE DATABASE kaggri OWNER kaggri_app;
   ```

2. Copy the environment template and replace every placeholder:

   ```powershell
   Copy-Item .env.example .env
   ```

   For local PostgreSQL, `DATABASE_URL` and `DIRECT_URL` may be identical. For managed
   PostgreSQL, use the pooled URL as `DATABASE_URL` and the direct URL as `DIRECT_URL`
   so migrations do not run through a transaction pooler.

3. Install, validate, migrate, and start:

   ```powershell
   npm ci
   npm run prisma:validate
   npm run db:migrate:deploy
   npm run start:dev
   ```

The API is available at `http://localhost:3000/api/v1`; Swagger is at `http://localhost:3000/api/docs`.

Private onboarding documents, legacy signature images, agreement snapshots, and finalized PDFs are
stored below `PRIVATE_STORAGE_DIR` (default `storage/private`). This directory is never served
as static content and is excluded from Git. Local disk storage is intended for development;
production deployment should replace the injectable storage implementation with durable private
object storage.

## Development Admin seed

Set `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `ADMIN_FULL_NAME` in `.env`, then run:

```powershell
npm run db:seed
```

The seed is repeatable. If the Admin already exists, it leaves the existing password unchanged. Public Admin registration is not available.

## Commands

```powershell
npm run start:dev          # watch mode
npm run build              # production build
npm run start              # run dist/main.js
npm run lint
npm run typecheck
npm test
npm run test:e2e           # requires TEST_DATABASE_URL
npm run prisma:generate
npm run prisma:validate
npm run db:migrate         # create/develop migrations
npm run db:migrate:deploy  # apply committed migrations
npm run db:seed
```

## Endpoints

- `POST /api/v1/auth/register` — public Buyer/Vendor registration; does not issue a session
- `POST /api/v1/auth/login` — create access token and persisted refresh session
- `POST /api/v1/auth/refresh` — one-time refresh-token rotation
- `POST /api/v1/auth/logout` — revoke the current refresh session
- `GET /api/v1/auth/me` — basic authenticated user
- `GET /api/v1/users/me` — user and Buyer/Vendor profile
- `PATCH /api/v1/users/me` — update allowed self-service fields
- `GET /api/v1/health` — process health

### Vendor onboarding and agreements

- `GET|PATCH /api/v1/vendor/onboarding`
- `POST|GET /api/v1/vendor/onboarding/documents`
- `GET|DELETE /api/v1/vendor/onboarding/documents/:documentId[/download]`
- `POST /api/v1/vendor/onboarding/submit`
- `GET /api/v1/vendor/onboarding/history`
- `GET /api/v1/admin/vendor-applications`
- `GET /api/v1/admin/vendor-applications/:applicationId`
- `POST /api/v1/admin/vendor-applications/:applicationId/decision`
- `GET /api/v1/vendor/agreements`
- `GET /api/v1/vendor/agreements/:agreementId[/document|/audit-trail]`
- `GET /api/v1/admin/vendor-agreements/:agreementId[/document]`
- `GET /api/v1/vendor/selling-eligibility`

### Digital signing

- `GET /api/v1/signing/documents[/:id[/file|/verification]]`
- `POST /api/v1/signing/documents/:id/sessions`
- `GET /api/v1/signing/sessions/:id/file`
- `POST /api/v1/signing/sessions/:id/complete`
- `GET|POST /api/v1/signing/certificate`, `POST /api/v1/signing/certificate/revoke`
- `POST /api/v1/signing/verify`
- `GET /api/v1/signing/ca-certificate`, `GET /api/v1/signing/revocation-list`

Cooperation agreements and G3 debt agreements carry certificate-based signatures embedded in the PDF.
The vendor signs first with a key that stays in their browser; Kaggri countersigns with a key held by
a separate signing service. The certificate authority is a self-issued demo CA without legal standing,
and the included agreement text requires business/legal approval. The former image-signing endpoints
answer `DIGITAL_SIGNATURE_REQUIRED`. See [docs/digital-signatures.md](docs/digital-signatures.md).

The access token is stateless and remains usable until its short expiry after logout. Every protected request reloads the User, so suspending an account immediately blocks its existing access tokens.

## Manual smoke test

Register and login through Swagger, click **Authorize**, and paste the returned access token. Alternatively:

```powershell
$body = @{
  role = 'BUYER'
  email = 'buyer@example.com'
  password = 'DemoPass123!'
  fullName = 'Nguyen Van A'
  phone = '+84901234567'
  buyerType = 'INDIVIDUAL'
} | ConvertTo-Json

Invoke-RestMethod -Method Post -Uri http://localhost:3000/api/v1/auth/register -ContentType application/json -Body $body
```

Refresh tokens are returned in JSON because this backend is intended to support multiple client types. Clients must store them securely and replace the stored refresh token after every successful rotation.
