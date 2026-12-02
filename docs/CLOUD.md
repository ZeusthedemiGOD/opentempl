# Cloud sync

OpenTempl stays local first. With a backend, the same designs open on your phone and your laptop, and the NVIDIA key stays on the server.

## The pieces

| Piece | Where | What it holds |
| --- | --- | --- |
| Design snapshots | **Backblaze B2** (private bucket) | `designs/<id>/<revision>-<token>.enc`, encrypted on the device |
| Thumbnails | **Backblaze B2** | `thumbs/<id>/<revision>-<token>.enc`, encrypted |
| Metadata | **Neon** (Postgres) | title, size, pages, version, which snapshot is newest |
| Chat history | **Neon** | encrypted turns, plus the copy inside the design itself |
| Passphrase salt | **Neon** | one random PBKDF2 salt, not a secret |
| NVIDIA key | **server env** | never reaches a browser |
| Sign-in | server env | one email and one password, signed session cookie, 90 days |

Everything that leaves the device is encrypted first with AES-GCM, using a key derived from your design passphrase (PBKDF2-SHA256, 310k rounds). B2 and Neon only ever hold ciphertext, so there is no passphrase reset: without it the cloud copies cannot be read.

A design is one Yjs document, and it already contains the pages, the images and the AI chat. So one encrypted snapshot restores all of it, and two devices that edited apart merge instead of overwriting each other.

## Server environment

```
DATABASE_URL=postgresql://user:password@host/db?sslmode=require
B2_KEY_ID=...
B2_APP_KEY=...
B2_BUCKET=opentempl
B2_REGION=us-west-004
CLOUD_EMAIL=you@example.com
CLOUD_PASSWORD=<a long password>
AUTH_SECRET=<a long random string>
APP_URL=https://your-app.vercel.app
NVIDIA_API_KEY=nvapi-...
```

`CLOUD_EMAIL` and `CLOUD_PASSWORD` are the sign-in for the one owner of the app. The password is checked on the server with a constant time compare, is never written into the app bundle, and bad attempts are counted per address so a shared password cannot be ground down by guessing. Anyone who has that password has the whole cloud, so keep it long and change it if it leaks.

The tables are created on the first request, so there is no migration to run. To do it by hand, the schema is in [`api/schema.ts`](../api/schema.ts).

## Try it locally first

The repository ships two stand-ins so the whole backend can run without a Neon project or a Backblaze bucket:

```sh
npm run backend:local
```

That starts a Postgres (PGlite over the postgres wire protocol) on `127.0.0.1:5433` and a small S3-like server on `127.0.0.1:9876`. Put this in `.env` and the editor finds a working backend:

```
DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5433/postgres?sslmode=disable
B2_KEY_ID=local
B2_APP_KEY=local
B2_BUCKET=opentempl
B2_REGION=us-west-004
B2_ENDPOINT=http://127.0.0.1:9876
AUTH_SECRET=anything-long
CLOUD_EMAIL=owner@example.com
CLOUD_PASSWORD=local-password
APP_URL=http://localhost:5181
```

The tables are created on the first request, so there is nothing to migrate.

## One time setup

1. **Neon**: create a project and a database, then copy the connection string into `DATABASE_URL`.
2. **Backblaze**: create an application key with read/write access to a bucket (for example `opentempl`), then let the script create the bucket, set the CORS rule and check the key:
   ```sh
   B2_KEY_ID=... B2_APP_KEY=... B2_BUCKET=opentempl B2_REGION=us-west-004 node scripts/b2-setup.mjs
   ```
   It sets the CORS rule through the S3 API, writes and reads a test object, and prints the `B2_*` values for `.env`.
3. **Bucket CORS**: the script sets this for you. To do it by hand, add a CORS rule under **Bucket Settings → CORS Rules** so browsers can upload straight to it:
   ```json
   {
     "CORSRules": [
       {
         "AllowedOrigins": ["https://your-app.vercel.app", "http://localhost:5181"],
         "AllowedMethods": ["GET", "PUT"],
         "AllowedHeaders": ["*"],
         "ExposeHeaders": ["ETag"],
         "MaxAgeSeconds": 3600
       }
     ]
   }
   ```
4. **Sign-in**: put your email and a long password in the server env as `CLOUD_EMAIL` and `CLOUD_PASSWORD`. There is no third party in the loop: the app asks for both, the server checks them and hands back a session cookie.
5. **Deploy**: `vercel --prod` with the environment variables above. The API is serverless functions in [`api/`](../api), so the app, the API and the file uploads share one origin.

## Using it

- **Sign in** with your email and password once per device, then **unlock** with the design passphrase. The passphrase is held in memory for that tab only; the password is never kept in the browser.
- **Sync now** pushes every local design and pulls cloud designs that are newer. A design also uploads itself when you close it.
- The top bar shows where the cloud stands: **In the cloud**, **Syncing…**, **Cloud synced** or the reason it failed. On a phone the cloud panel becomes a bottom sheet.
- **Nothing is overwritten.** The server numbers every upload (a revision). A device that pushes on top of an old revision is told the current one, pulls it, merges it into its own document and pushes the merged result. Two devices that edited apart end up with both changes.
- **Every upload gets its own object key** (`<revision>-<token>.enc`). Two devices that push the same revision can never write over each other, and a rejected push only ever deletes its own object.
- The AI designer and its chat follow the signed-in session. With no session they fall back to the local `/api/nvidia` proxy and the JSONL archive on disk.

## Tests

`npm test -- --run test/cloud-api.test.ts test/cloud.test.ts` covers the signed uploads, the session cookie and the encrypted envelope. `test/cloud-backend.test.ts` runs the whole backend against a local Postgres and a local object store.
