# Blog images — Google Drive storage

**Status (2026-12-03):** Implemented locally with **OAuth (personal Gmail) preferred**. **Not deployed. Generation disabled. Drive uploads disabled** until local smoke + founder enablement.

Replaces Cloudflare R2 as the object store for Storyverse Blog AI images. Firebase Spark constraints remain (no Firebase Storage, no Blaze).

## Architecture

```
Admin Studio
  ├─ Manual / Hosting URL ───► Firestore article.heroImage / seo.og*   (allowed now)
  └─ AI generate (flagged off) ─► policy + ₹100 budget ledger
         → ImageProvider (flux|gemini) — not activated
         → WebP convert (Cloudflare Images) when available
         → Google Drive private upload (OAuth user or SA)
         → Firestore blogImages (driveFileId, logicalKey, lifecycle)
         → Preview via admin content route (auth)
         → Approve → optional private→public Drive copy
         → Public GET /api/blog/images/:imageId (status-checked stream)
```

### Lifecycle display statuses

Draft → Private → Approved → Public · Rejected

### Public delivery strategy (selected)

**Worker-authenticated delivery**, not raw Google Drive share links.

| Route | Who | Behavior |
|-------|-----|----------|
| `GET /api/admin/blog/articles/:id/images/:imageId/content` | Admin | Streams private/public Drive bytes after auth + article match |
| `GET /api/blog/images/:imageId` | Public | Streams **only** if Firestore record is `visibility=public` and lifecycle `approved`/`ready` |

**Why not Drive “anyone with the link” URLs?**

- Unreliable for OG/SEO and long-lived CDN caching  
- Easy to leak unapproved files if ACLs are wrong  
- Hotlinking / quota pressure on Google  
- Hard to revoke cleanly  

**Limitations**

- Public route needs `BLOG_IMAGE_DELIVERY_ID_TOKEN` (server-side Firebase ID token) to read `blogImages`  
- Drive API latency and quotas apply  
- Large files stream through the Worker (timeouts possible)

## Feature flags (current)

| Flag | Value | Meaning |
|------|-------|---------|
| `BLOG_IMAGE_GENERATION_ENABLED` | `false` | No paid image API calls |
| `BLOG_IMAGE_PROVIDER` | `disabled` | No FLUX/Gemini image provider |
| `BLOG_IMAGE_MONTHLY_BUDGET_INR` | `100` | Cap when generation is later enabled |
| `BLOG_GOOGLE_DRIVE_ENABLED` | `false` | No Drive upload/download |
| `BLOG_IMAGE_MAX_RETRIES` | `0` | No paid retries |

## Auth path (personal Gmail — preferred)

Target account: **3rdaxismail@gmail.com**.

Personal Gmail Drive should use **OAuth user credentials + refresh token**, not a service account alone (SA uploads are owned by the SA; folder sharing is awkward without Workspace).

### Google Cloud Console steps (founder)

1. Sign in to [Google Cloud Console](https://console.cloud.google.com/) as **3rdaxismail@gmail.com**.  
2. Create or select a GCP project.  
3. **APIs & Services → Library** → enable **Google Drive API**.  
4. **APIs & Services → OAuth consent screen**  
   - User type: **External**  
   - App name / support email: your choice / `3rdaxismail@gmail.com`  
   - Scopes: add `https://www.googleapis.com/auth/drive`  
   - **Test users:** add `3rdaxismail@gmail.com`  
5. **APIs & Services → Credentials → Create credentials → OAuth client ID**  
   - Application type: **Desktop app**  
   - Copy **Client ID** and **Client secret**  
6. In Drive (same Gmail), create a folder e.g. `Storyverse Blog Images` (private).  
7. Copy the folder ID from the URL: `https://drive.google.com/drive/folders/<FOLDER_ID>`.

### Local secrets (`worker/.dev.vars` — gitignored)

```bash
# After creating the Desktop OAuth client:
GOOGLE_DRIVE_CLIENT_ID=....apps.googleusercontent.com
GOOGLE_DRIVE_CLIENT_SECRET=....

# One-time browser consent (prints refresh token to paste):
#   node scripts/google-drive-oauth-consent.mjs
GOOGLE_DRIVE_REFRESH_TOKEN=....

BLOG_GOOGLE_DRIVE_FOLDER_ID=<folder-id>
# Keep false until smoke passes; then true for local Worker Drive I/O only
BLOG_GOOGLE_DRIVE_ENABLED=false
```

### Local commands

```bash
node scripts/google-drive-oauth-consent.mjs
node scripts/google-drive-smoke-upload.mjs --dry-run   # auth + about only
node scripts/google-drive-smoke-upload.mjs            # tiny PNG upload + delete
```

### Fallback: service account

Still supported via `GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON` + sharing the folder with the SA email as Editor. Prefer OAuth for this personal Gmail setup. OAuth wins when both are present.

## Cloudflare Worker secrets / vars (production — founder deploy only)

```bash
# Prefer OAuth trio as secrets (never commit)
npx wrangler secret put GOOGLE_DRIVE_CLIENT_ID
npx wrangler secret put GOOGLE_DRIVE_CLIENT_SECRET
npx wrangler secret put GOOGLE_DRIVE_REFRESH_TOKEN

# Or SA fallback:
# npx wrangler secret put GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON

# Vars (wrangler.jsonc or dashboard)
BLOG_GOOGLE_DRIVE_FOLDER_ID=<folder-id>

# Public delivery Firestore read token (server-only):
npx wrangler secret put BLOG_IMAGE_DELIVERY_ID_TOKEN
```

Do **not** deploy until founder approval. Do **not** enable Cron or FLUX as part of Drive setup.

## Budget enforcement (₹100 / month)

- Ledger collection: `blogImageBudget/{YYYY-MM}` with `spentInr` + `version`  
- `reserveImageBudgetInr` runs **before** any paid provider call  
- Fail-closed if ledger unread/unwritable or concurrent overshoot  
- Drive storage/API usage is **not** part of this ₹100 image-generation budget  

## Provider cost note (not activated)

| Provider | Est. / image | Notes |
|----------|--------------|-------|
| FLUX.1 schnell (Workers AI) | ~₹0.07 | Cheapest path for volume under ₹100 |
| Gemini image | ~₹1+ (placeholder) | Confirm Google pricing before enabling |

**Recommendation:** Prefer **FLUX** for the ₹100 monthly cap; keep Gemini for text only until image pricing is confirmed. Generation remains separately approval-gated.

## Security model

- Admin-only generate / approve / reject / private preview  
- Public route refuses private/rejected/archived  
- Article ownership checked on admin content + Drive delete  
- MIME/size validation; no Firebase Storage; no raw Drive share URLs in Studio  
- Credentials only in Worker secrets / `.dev.vars`  

## Activation checklist (requires founder approval)

- [ ] OAuth Desktop client created; Drive API enabled  
- [ ] Consent completed as `3rdaxismail@gmail.com`; refresh token in `.dev.vars`  
- [ ] Folder created + `BLOG_GOOGLE_DRIVE_FOLDER_ID` set  
- [ ] `node scripts/google-drive-smoke-upload.mjs` PASS  
- [ ] `BLOG_IMAGE_DELIVERY_ID_TOKEN` set (for Worker delivery)  
- [ ] Confirm Drive/GCP billing implications  
- [ ] Set `BLOG_GOOGLE_DRIVE_ENABLED=true` (local first)  
- [ ] Set provider + `BLOG_IMAGE_GENERATION_ENABLED=true` (separate approval)  
- [ ] Deploy Worker + Hosting (separate approval)  
- [ ] Spot-check Preview / Approve / Reject / public URL  

## Rollback

1. Set `BLOG_IMAGE_GENERATION_ENABLED=false`, `BLOG_IMAGE_PROVIDER=disabled`, `BLOG_GOOGLE_DRIVE_ENABLED=false`  
2. Redeploy Worker (if previously deployed)  
3. Studio falls back to Manual/Hosting URLs  

## Key files

- `worker/blog/images/googleDriveStorage.ts`  
- `worker/blog/images/googleDriveAuth.ts`  
- `worker/blog/images/blogObjectStorage.ts`  
- `worker/blog/images/imageBudget.ts`  
- `worker/blog/images/imageDelivery.ts`  
- `worker/blog/images/blogImageGeneration.ts`  
- `worker/blog/images/webpConvert.ts`  
- `worker/blog/images/r2Storage.ts` (retired fail-closed stub)  
- `scripts/google-drive-oauth-consent.mjs`  
- `scripts/google-drive-smoke-upload.mjs`  
- `src/pages/admin/blog/AdminBlogImagePanel.tsx`  
