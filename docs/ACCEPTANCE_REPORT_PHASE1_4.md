# Storyverse Blog Engine — Final Acceptance Report (Phases 1–4)

**Baseline date:** 2026-11-29  
**Verification date:** 2026-11-29 (Gemini local re-verification after key update)  
**Scope:** Local verification only. No production deploy. No production data mutations. No live paid image generation. Production Cron remains disabled (`BLOG_SCHEDULED_PUBLISH_ENABLED=false`).

---

## Verdict

# LIVE — ALL CHECKS PASSED

Founder-approved **Spark-only** production deploy completed 2026-11-29. Hosting (SPA + static `/blog` SEO) and Worker (`BLOG_IMAGE_PROVIDER=disabled`, Cron off) are live on project `storyverse-830fc`. No Blaze, Functions, Storage, Cron enablement, image generation, or test publish. See **Spark Production Deploy Execution**.

---

## Test commands and results

### Build

```powershell
npm run build
```

| Result | Detail |
|--------|--------|
| **PASS** | `tsc -b && vite build` succeeded in prior acceptance run (exit 0) |

### Full Vitest (non-emulator)

```powershell
npx vitest run
```

| Result | Count |
|--------|------:|
| Test files passed | 33 |
| Tests passed | **475** |
| Tests failed | **0** |
| Tests skipped when emulator absent | 47 |

Blog-relevant: workflow e2e, quality, block mapper, images, linking, RSS, sitemap, public draft-access — all green.

### Focused re-check (prior verification)

```powershell
npx vitest run worker/blog/blogWorkflow.e2e.test.ts worker/blog/blogQuality.test.ts tests/security/c1PrivateStory.contract.test.ts src/firebase/services/blogPublicAccess.test.ts worker/blog/blogLinking.test.ts
```

| Result | Count |
|--------|------:|
| Files passed | 5 |
| Tests passed | **25** |
| Failed | **0** |

Covers: outline approval / version invalidation, article draft mapping, quality gate, draft public-access denial, internal linking, C1 contract.

---

## Emulator results (Firebase Emulator Suite)

JDK: local `.tools/jdk-21`. Emulators started via `firebase emulators:exec` (Firestore `:8080`, Storage `:9199`). Connection failures from the prior acceptance run are **not** product failures.

| Command | Suite | Passed | Failed | Skipped |
|---------|-------|-------:|-------:|--------:|
| `npm run test:rules:c1` | `c1PrivateStory.rules.test.ts` | **8** | 0 | 0 |
| `npm run test:rules:c2` | `c2DmIsolation.rules.test.ts` | **12** | 0 | 0 |
| `npm run test:rules:h1` | `h1EngagementCounters.rules.test.ts` | **12** | 0 | 0 |
| `npm run test:rules:h2` | `h2Storage.rules.test.ts` | **13** | 0 | 0 |
| `npx firebase emulators:exec --only firestore --project storyverse-aiplan-rules "npx vitest run tests/security/aiPlan.rules.test.ts"` | `aiPlan.rules.test.ts` | **2** | 0 | 0 |
| **Total emulator rules** | | **47** | **0** | **0** |

Notes: Expected `PERMISSION_DENIED` stderr lines appear on intentional deny cases (assertFails). All scripts exited **0**.

---

## Gemini authentication — env var & precedence

| Item | Finding |
|------|---------|
| Worker env var | **`GEMINI_API_KEY`** via `getGeminiApiKey(env)` → `env.GEMINI_API_KEY` ([`worker/config/aiConfig.ts`](../worker/config/aiConfig.ts)) |
| Authoritative local file | **`worker/.dev.vars`** — Wrangler injects this into the Worker for `npm run dev:worker` |
| Root `.env` | **Not loaded by Wrangler.** Documented convenience only; not Worker source of truth. |
| Production | `npx wrangler secret put GEMINI_API_KEY` (not modified this task) |
| Client | Must never use `VITE_GEMINI_API_KEY` |

Verify script [`scripts/verify-blog-gemini-local.mjs`](../scripts/verify-blog-gemini-local.mjs) loads **only** `worker/.dev.vars`, never prints the key (fingerprint only).

---

## Gemini runtime results

### Command

```powershell
node scripts/verify-blog-gemini-local.mjs
```

In-memory only (no Firestore / production mutations). Exit code **0**.

### Result: **PASS** — 2026-11-29 (after founder key update)

| Check | Result |
|-------|--------|
| Authoritative file | `worker/.dev.vars` |
| Key present | Yes — length 53; sha256_12=`16ff07e11324` (value not printed; **changed** from prior invalid `dd80974ebea0`) |
| Model | `gemini-3.5-flash` |
| Outline generation | **PASS** — 4 sections |
| Founder approval gate | **PASS** (`approvalGateOk: true`) |
| Article blocked without approval | **PASS** (`articleBlockedWithoutApproval: true`) |
| Article generation | **PASS** — 11 blocks; slug set |
| Failure → draft restore | **PASS** (`failureRestoresDraft: true`) |
| Auto-publish | **PASS** — never set to `published` (`neverAutoPublished: true`) |
| Script overall | **`pass: true`** |

### Approval / failure safeguards (live + code)

- Live path: outline → simulated founder approval → article; without approval, article generation is blocked.
- Catch handlers restore `status: 'draft'`, clear `generatingPhase`, set `lastError` ([`blogGeneration.ts`](../worker/blog/blogGeneration.ts)).
- Article generation requires `isOutlineApprovalValid`; version bump invalidates approval.
- Generation never sets `published`.

---

## SEO and route findings

### Firebase Hosting rewrites ([`firebase.json`](../firebase.json))

Order is correct (specific → catch-all):

1. `/read`, `/read/**` → `publicSlugPage`
2. `/story/**` → `publicSlugPage`
3. `/poem/**` → `publicSlugPage`
4. `/user/**` → `publicSlugPage`
5. `/blog`, `/blog/**` → `publicSlugPage`
6. `**` → `/index.html` (SPA)

**Regression check:** Story, poem, user, and read remain on the same Cloud Function path as before blog was added. Blog was inserted **alongside**, not replacing those routes. Catch-all SPA still last.

### Bot HTML ([`functions/src/publicSeo.ts`](../functions/src/publicSeo.ts) + [`blogPublicSeo.ts`](../functions/src/blogPublicSeo.ts))

- Bots: `/blog`, `/blog/:slug`, `/blog/category/:slug`, `/blog/topic/:slug` → crawlable HTML; drafts → 404/`noindex`.
- Bots: existing story/poem/user/read handlers unchanged in behavior.
- Humans: SPA shell via `spaIndex()`.
- Private Storage URLs stripped from OG/body image rendering.

**Deploy pending:** Functions + Hosting rewrite deploy required before production crawlers see bot HTML. Local implementation is complete.

### Sitemap / RSS

Unit-tested: published blog URLs, category/topic when populated, `/blog/rss.xml`, RFC-822 `pubDate`. Worker Cron flag does not affect feeds.

---

## Security findings

| Area | Finding | Status |
|------|---------|--------|
| Firestore blog | `canManageBlog()` for mutations; public get only `status==published` | PASS (rules + emulator suite green for core app rules) |
| Storage blog | `blog/private/**` admin-only read; `blog/public/**` world-readable | PASS (H2 suite green; blog paths in `storage.rules` reviewed) |
| Worker admin | `requireAdminAccess` + founder email/UID | PASS (code review) |
| Cron | `BLOG_SCHEDULED_PUBLISH_ENABLED=false` in `wrangler.jsonc`; handler no-ops without flag + `BLOG_CRON_ID_TOKEN`/`BLOG_CRON_UID` | PASS |
| Draft SEO leak | Private image URLs rejected for OG; draft slug CMS-wins | PASS (unit) |
| Secrets | Local `GEMINI_API_KEY` in `worker/.dev.vars` validates at Google (fingerprint `16ff07e11324`); value never logged or committed | PASS for local AI |
| FLUX | Not invoked (policy) | N/A |

No security rules were weakened during this verification. Production secrets were not modified.

---

## Remaining pre-deploy items

1. **Live FLUX + Storage upload** — still requires separate founder approval (not run).
2. **Production deploy of Hosting rewrites + `publicSlugPage` blog HTML** — local only until approved.
3. **Mirror valid key to production Worker secret** when deploying: `npx wrangler secret put GEMINI_API_KEY` (not done this task).
4. **Optional:** `INDEXNOW_KEY` + public key file before enabling IndexNow pings.
5. **Optional:** Configure Worker secrets `STORYVERSE_ADMIN_UID`, Firebase keys for local full-stack admin API (not required for rules emulator).

Non-blockers (by design for this task): production Cron remains off; no FLUX calls; no production data writes. Gemini local auth blocker is **cleared**.

---

## Production deployment checklist

Do **not** execute until explicit founder deploy approval (+ optional FLUX approval).

1. [x] Replace `GEMINI_API_KEY` in `worker/.dev.vars` with a valid key.
2. [x] Re-run `node scripts/verify-blog-gemini-local.mjs` → `pass: true`.
3. [ ] (Optional separate approval) Local FLUX hero test per `docs/PHASE3_FLUX_LOCAL_VERIFICATION.md`.
4. [ ] Re-run emulator rules pack (`test:rules:c1/c2/h1/h2` + aiPlan) after any rules edits.
5. [ ] Deploy Firestore + Storage rules.
6. [ ] Deploy Cloud Functions (`publicSlugPage` with blog HTML).
7. [ ] Deploy Firebase Hosting (rewrites as in current `firebase.json`).
8. [ ] Deploy Worker with `BLOG_SCHEDULED_PUBLISH_ENABLED=false` and put production `GEMINI_API_KEY` secret.
9. [ ] Confirm sitemap + RSS on live domain; GSC submit; spot-check Googlebot HTML for `/blog/{slug}`.
10. [ ] GA4: mark `sign_up` / `blog_registration` key events.
11. [ ] Publish only via founder-controlled Studio (no Cron until separate approval).

---

## Cost reminder (unchanged estimates)

| Volume | Est. AI/month |
|--------|---------------|
| 8 articles | ~$0.20–$0.70 |
| 12 articles | ~$0.30–$1.00 |

FLUX not included in live verification this run.

---

## Summary table — checklist 1–22 (updated)

| # | Item | Status after this verification |
|---|------|--------------------------------|
| 1–5, 7–9, 8–19, 21–22 | Code / mock / emulator | **PASS** (see sections above) |
| 2, 4 | Live Gemini outline + article | **PASS** (`pass: true`) |
| 6 | Live FLUX | **NOT RUN** (policy) |
| 10–11 | Bot HTML + Hosting | **PASS locally / NOT DEPLOYED** |
| 20 | Cron local with flag on | **NOT RUN** (flag correctly default off) |

---

**Local acceptance verdict: READY FOR DEPLOYMENT REVIEW** — based on actual `node scripts/verify-blog-gemini-local.mjs` results (`pass: true`; outline 4 sections; article 11 blocks; approval gate enforced; no auto-publish). No production actions were authorised or performed.

---

## Production Deployment Readiness

**Review date:** 2026-11-29  
**Scope:** Code/config inspection only. **No deploy. No production setting changes. No Cron enablement. No FLUX. No production data mutations.**

### Readiness verdict

# READY FOR FOUNDER DEPLOYMENT APPROVAL

Local acceptance is green. Production configs for Hosting rewrites, blog rules, Worker cron-off, and SEO routes are implemented in-repo. Deploy remains blocked until **explicit founder approval**. FLUX live test and Cron enablement remain **separate** approvals (not required to deploy text blog CMS + SEO with Cron left off).

---

### 1. Firebase Hosting configuration and rewrites

| Field | Detail |
|-------|--------|
| **Current implementation** | [`firebase.json`](../firebase.json): `public: dist`. Rewrites (order): `/read`, `/read/**`, `/story/**`, `/poem/**`, `/user/**`, `/blog`, `/blog/**` → Cloud Function `publicSlugPage`; catch-all `**` → `/index.html`. Cache headers for robots/sitemap/assets/SW. |
| **Required production configuration** | Deploy Hosting **after** Functions so rewrite targets exist: `firebase deploy --only functions:publicSlugPage,hosting` (or full functions + hosting). Ensure production build (`npm run build`) produces `dist/`. |
| **Risks** | Deploying Hosting rewrites before Functions → `/blog/**` 500s for bots. Catch-all SPA must stay **last**. `/blog/rss.xml` is **not** served by Hosting; relies on Cloudflare Worker route (see §5). |
| **Verification** | After deploy: human `/blog` → SPA; Googlebot UA on `/blog/{published-slug}` → crawlable HTML; `/story|poem|user|read` still resolve. |
| **Founder approval** | **Yes** — Hosting/Functions deploy. |

---

### 2. Firestore security rules

| Field | Detail |
|-------|--------|
| **Current implementation** | [`firestore.rules`](../firestore.rules): `canManageBlog()` = role `admin` or designated founder email. `blogArticles` get/list published publicly; mutations admin-only; revisions admin-only; `blogCategories` published readable; `blogTopics` / `blogSettings` admin-only; `blogImages` public get only when `visibility==public` / `public==true`. Emulator suites **47/47** PASS. |
| **Required production configuration** | `firebase deploy --only firestore:rules` (and indexes if `firestore.indexes.json` changed). |
| **Risks** | Deploying app code that writes blog docs before rules → permission errors or (if old rules absent) overly open access. Topics are admin-only read (no public topic listing via client without admin). |
| **Verification** | Emulator pack pre-deploy; post-deploy: anonymous client cannot write `blogArticles`; published get succeeds; draft get fails. |
| **Founder approval** | **Yes** — rules deploy. |

---

### 3. Firebase Storage security rules

| Field | Detail |
|-------|--------|
| **Current implementation** | [`storage.rules`](../storage.rules): `blog/private/**` designated-admin read/write; `blog/public/**` world-read, admin write; legacy `blog/{id}/**` admin-only; SVG allowed on blog paths; ≤5MB. H2 emulator suite green. Uploads use founder ID token via Worker [`firebaseStorageUpload.ts`](../worker/blog/images/firebaseStorageUpload.ts). |
| **Required production configuration** | `firebase deploy --only storage`. |
| **Risks** | Private draft assets must never land under `blog/public/` before publish. Non-founder admins with Firestore `role=admin` but different email **cannot** Storage-write blog media (email-gated). |
| **Verification** | Emulator H2; post-deploy: unauthenticated read of `blog/private/…` denied; `blog/public/…` allowed. |
| **Founder approval** | **Yes** — storage rules deploy. |

---

### 4. Cloudflare Worker configuration and required secrets

| Field | Detail |
|-------|--------|
| **Current implementation** | [`wrangler.jsonc`](../wrangler.jsonc): Worker `storyverse-ai-worker`; vars include model, `ALLOWED_ORIGINS` (localhost + prod domains), `FIREBASE_PROJECT_ID`, public `FIREBASE_API_KEY`, `BLOG_IMAGE_PROVIDER=flux`, **`BLOG_SCHEDULED_PUBLISH_ENABLED=false`**, AI + IMAGES bindings, DO `AI_USAGE`. Routes: apex/www `sitemap.xml*`, `blog/rss.xml*`. Cron trigger `*/15 * * * *` registered but no-ops when flag false. Local secrets: `worker/.dev.vars` (gitignored). |
| **Required production configuration** | Secrets (not in `vars`): `npx wrangler secret put GEMINI_API_KEY`; `npx wrangler secret put STORYVERSE_ADMIN_UID` (fail-safe empty = nobody admin — [`PHASE_47_PRODUCTION.md`](./PHASE_47_PRODUCTION.md)). Optional if geo-blocked: `GEMINI_API_BASE_URL`, `CF_AIG_AUTHORIZATION`. Optional IndexNow: `INDEXNOW_KEY`. Then `npm run deploy` (= `wrangler deploy`). **Do not** set `BLOG_SCHEDULED_PUBLISH_ENABLED=true` without separate approval. |
| **Risks** | Missing prod `GEMINI_API_KEY` → AI 503. Missing `STORYVERSE_ADMIN_UID` → Studio admin API locked. Worker egress may hit Gemini geo-block (needs AI Gateway). `BLOG_IMAGE_PROVIDER=flux` means Studio image generate can incur FLUX cost after Worker deploy if founder clicks generate (code path live; not exercised). Hygiene: keep real keys out of `worker/.dev.vars.example` (scrubbed this review; file was untracked). |
| **Verification** | `wrangler secret list` (names only); health/admin ping; local verify already `pass: true`; post-deploy outline/article via Studio on a **draft**. |
| **Founder approval** | **Yes** — Worker deploy + secret puts. FLUX usage still **separate** if live images desired. |

---

### 5. Public blog SEO HTML and sitemap/RSS

| Field | Detail |
|-------|--------|
| **Current implementation** | Bot HTML: [`publicSeo.ts`](../functions/src/publicSeo.ts) + [`blogPublicSeo.ts`](../functions/src/blogPublicSeo.ts) — `/blog`, article, category, topic; drafts → 404/`noindex`; strips `/blog/private/` from OG/body. Sitemap/RSS: Worker [`handleSitemap`](../worker/routes/sitemap.ts) + [`blogPublic`](../worker/routes/blogPublic.ts); CF zone routes in `wrangler.jsonc`. Functions also export legacy `sitemap` (stories/poems-oriented); **live public URL expects Worker routes**. Unit tests cover published-only URLs / RFC-822 `pubDate`. |
| **Required production configuration** | Deploy Functions (bot HTML) + Hosting rewrites + Worker (sitemap/RSS routes). Optional: IndexNow key file under `public/{key}.txt` + Worker `INDEXNOW_KEY` ([`PHASE4_SEO_GSC.md`](./PHASE4_SEO_GSC.md)). GSC submit `https://www.storyverse.co.in/sitemap.xml`. |
| **Risks** | Hosting `/blog/**` → Function without Worker routes → `/blog/rss.xml` may get SPA shell (broken feed). Dual sitemap implementations can drift if someone points traffic at Functions `sitemap` instead of Worker. |
| **Verification** | `curl` sitemap/RSS for `blog` URLs + `pubDate`; Googlebot UA on published slug; no `blog/private` in feeds/OG. |
| **Founder approval** | **Yes** for deploy/GSC. IndexNow optional. |

---

### 6. Existing story, poem, user and read routes

| Field | Detail |
|-------|--------|
| **Current implementation** | Same `publicSlugPage` handles story/poem/user/read **and** blog. Hosting rewrite list inserts `/blog` **alongside** prior routes; SPA catch-all unchanged. Bot branches for catalog/user/public slug preserved above SPA fallback. |
| **Required production configuration** | Single Functions deploy containing updated `publicSlugPage`; no separate route deletion. |
| **Risks** | Regressions if Function deploy fails mid-way; UA `Vary` caching quirks at CDN. |
| **Verification** | Spot-check live `/story/{slug}`, `/poem/{slug}`, `/user/{id}`, `/read` for human + bot after deploy. |
| **Founder approval** | **Yes** (covered by Functions/Hosting deploy approval). |

---

### 7. Cron and scheduled publishing safeguards

| Field | Detail |
|-------|--------|
| **Current implementation** | Trigger present: `crons: ["*/15 * * * *"]`. Handler ([`worker/index.ts`](../worker/index.ts)) returns immediately unless `BLOG_SCHEDULED_PUBLISH_ENABLED=true` **and** `BLOG_CRON_ID_TOKEN` + `BLOG_CRON_UID` set. Vars default **`false`**. Admin `POST /api/admin/blog/run-scheduled` also respects the flag. |
| **Required production configuration** | Keep flag **`false`**. Do not put cron ID token secrets until separate approval. |
| **Risks** | Cron still **invokes** every 15m (no-op log). Accidental flag flip + secrets → auto-publish of due `scheduled` articles. |
| **Verification** | Confirm wrangler/dashboard var `BLOG_SCHEDULED_PUBLISH_ENABLED=false` after deploy; Worker logs show skip; no unexpected publishes. |
| **Founder approval** | Deploy with Cron **off**: covered by Worker deploy approval. **Enabling Cron: separate explicit approval (do not do now).** |

---

### 8. Production rollback and recovery procedures

| Field | Detail |
|-------|--------|
| **Current implementation** | Worker: `npx wrangler rollback <deployment-id> -m "…" -y` (see [`WORKER_SOURCE_INTEGRITY_REPORT`](./ops/WORKER_SOURCE_INTEGRITY_REPORT_2026-11-20.md)). Hosting: Firebase Hosting release history / redeploy prior `dist`. Functions: redeploy previous source revision. Rules: redeploy prior `firestore.rules` / `storage.rules`. Sitemap route issues: remove Worker routes or grey-cloud DNS ([`PHASE5_SITEMAP_ROUTING_PREP`](./ops/PHASE5_SITEMAP_ROUTING_PREP_2026-11-20.md)). DNS emergency: GoDaddy NS backup documented. |
| **Required production configuration** | Before deploy: note current Worker deployment id (`wrangler deployments list`) and Firebase Hosting release. Prefer staged order: rules → functions → hosting → worker secrets → worker. |
| **Risks** | Rolling back Worker without Hosting (or vice versa) can mismatch SEO routes. Rules rollback may be needed if blog collections already written under new shape. |
| **Verification** | Dry-run: capture pre-deploy versions; post-incident rollback drill on Worker preview if available. |
| **Founder approval** | **Yes** before any production rollback execution. |

---

### 9. Environment variables — local vs production

| Variable | Local | Production | Notes |
|----------|-------|------------|-------|
| `GEMINI_API_KEY` | `worker/.dev.vars` | Wrangler **secret** | Authoritative; never `VITE_*` |
| `STORYVERSE_ADMIN_UID` | `.dev.vars` (optional for some paths) | Wrangler **secret**/var | Empty = no Worker admin |
| `FIREBASE_API_KEY` / `FIREBASE_PROJECT_ID` | `.dev.vars` / wrangler vars | wrangler `vars` (web API key is public client key) | Identity Toolkit + Firestore REST |
| `GEMINI_MODEL` / generation vars | `.dev.vars` / wrangler vars | wrangler `vars` | Currently `gemini-3.5-flash` |
| `GEMINI_API_BASE_URL` / `CF_AIG_AUTHORIZATION` | optional `.dev.vars` | optional secrets | Geo-block fix |
| `ALLOWED_ORIGINS` | localhost in `.dev.vars` | includes prod domains in `wrangler.jsonc` | |
| `BLOG_SCHEDULED_PUBLISH_ENABLED` | false | **must stay false** | |
| `BLOG_CRON_ID_TOKEN` / `BLOG_CRON_UID` | unset | unset until Cron approval | |
| `BLOG_IMAGE_PROVIDER` | flux (vars) | flux (vars) | Live FLUX still approval-gated operationally |
| `INDEXNOW_KEY` | optional | optional + public `/{key}.txt` | |
| Root `.env` / `VITE_*` | Vite/frontend only | Hosting build-time | **Not** Worker Gemini source |

| Field | Detail |
|-------|--------|
| **Risks** | Copying key only into root `.env` leaves production/local Worker broken. Putting secrets in `wrangler.jsonc` `vars` or example files risks exposure. |
| **Verification** | Fingerprint-only local verify; `wrangler secret list`; never log full keys. |
| **Founder approval** | **Yes** to set/rotate production secrets. |

---

### Suggested deploy order (after founder approval)

1. Snapshot rollback points (Worker deployment id, Hosting release).  
2. `firebase deploy --only firestore:rules,storage`  
3. `firebase deploy --only functions` (includes `publicSlugPage` blog HTML)  
4. `npm run build` → `firebase deploy --only hosting`  
5. `npx wrangler secret put GEMINI_API_KEY` (+ `STORYVERSE_ADMIN_UID` if not set)  
6. `npm run deploy` (Worker; confirm `BLOG_SCHEDULED_PUBLISH_ENABLED=false`)  
7. Verify story/poem/user/read + blog bot HTML + sitemap + RSS  
8. GSC sitemap submit; publish only via Studio  

**Out of scope until separate approval:** FLUX live image test, Cron enablement, IndexNow (optional), production data seeding beyond founder-created drafts.

---

### Production readiness summary

| # | Area | Ready in repo? | Blocks founder approval? |
|---|------|----------------|--------------------------|
| 1 | Hosting rewrites | Yes | No — needs deploy approval |
| 2 | Firestore rules | Yes (+ emulator PASS) | No |
| 3 | Storage rules | Yes (+ emulator PASS) | No |
| 4 | Worker + secrets plan | Yes (local Gemini PASS) | No — secrets must be put at deploy time |
| 5 | SEO HTML + sitemap/RSS | Yes (unit + local; prod routes need Worker) | No |
| 6 | Story/poem/user/read | Preserved alongside blog | No |
| 7 | Cron safeguards | Flag false; dual-gate | No — keep off |
| 8 | Rollback procedures | Documented | No |
| 9 | Env local vs prod | Documented | No |

**Final production readiness verdict: READY FOR FOUNDER DEPLOYMENT APPROVAL** — inspection-only at review time; see **Production Deployment Execution** below for what was actually deployed after founder authorisation.

---

## Production Deployment Execution

**Authorisation:** Founder-approved production deploy (this session).  
**Execution date:** 2026-11-29  
**Baseline:** this acceptance report (local READY FOR DEPLOYMENT REVIEW + readiness section).

### Final deployment verdict

# LIVE — WITH ISSUES

Worker, Hosting (SPA frontend), and Firestore rules are live. **Cloud Functions (bot SEO HTML) and Storage rules were not deployed** due to project/platform blockers (see below). Existing story/poem/user/read human routes remain HTTP 200. Cron stays off. FLUX was not set and not invoked. No test article was published.

---

### Pre-deployment safety

| Check | Result |
|-------|--------|
| Git branch | `main` @ `ae3e1a9` tracking `origin/main` |
| Working tree | Large set of modified + untracked blog/Worker files **preserved** (no stash drop, no reset, no discard) |
| Firebase project | **`storyverse-830fc`** (`.firebaserc` default; `firebase use` confirms) |
| Cloudflare account | Logged in as `3rdaxismail@gmail.com`; Account ID `96324d1228a4e638eb5ce5e2f5bb5c0a`; Worker `storyverse-ai-worker` |
| Production secrets (names only) | Present before deploy: `GEMINI_API_KEY`, `STORYVERSE_ADMIN_UID`, `GEMINI_API_BASE_URL`, `CF_AIG_AUTHORIZATION` |
| Secret sync | `GEMINI_API_KEY` re-uploaded from verified local `.dev.vars` (fingerprint `16ff07e11324` only; value not logged) |
| Build | `npm run build` **PASS** (exit 0) |
| Tests | Focused vitest **33/33 PASS** (workflow, quality, sitemap, public access, C1 contract) |
| Worker flag changes | `BLOG_IMAGE_PROVIDER` set to **`gemini`** (not `flux`); `BLOG_SCHEDULED_PUBLISH_ENABLED` remains **`false`** |

### Rollback references (captured before/during deploy)

| Resource | Reference |
|----------|-----------|
| Worker prior version | `9b035c75-04a1-43c2-a4f3-2247d2c4884b` (2026-11-20); also known good `80bab3c1-3b8c-4928-95a4-06eee387aca4` |
| Worker new version | `52710aae-5a29-40b7-bb34-8a8bfcf68c6f` |
| Hosting prior live release | Channel `live` last release **2026-11-28 21:12:31** (`https://storyverse-830fc.web.app`) |
| Hosting rollback command | Firebase Hosting version history / re-release prior version for site `storyverse-830fc` |
| Worker rollback command | `npx wrangler rollback 9b035c75-04a1-43c2-a4f3-2247d2c4884b -m "Rollback blog worker deploy" -y` |
| Rollback executed? | **No** — no critical route/auth regression requiring rollback |

---

### Deployed services and timestamps (UTC)

| Stage | Action | Result | Timestamp / ID |
|-------|--------|--------|----------------|
| 1. Functions `publicSlugPage` + `sitemap` | `firebase deploy --only functions:publicSlugPage,functions:sitemap` | **BLOCKED** — project not on Blaze; cannot enable Cloud Build / Artifact Registry | ~2026-11-29T10:30Z |
| 2. Verify Functions | — | **SKIPPED** (not deployed; `firebase functions:list` empty) | — |
| 3. Cloudflare Worker | `npx wrangler deploy` | **PASS** | Version `52710aae-5a29-40b7-bb34-8a8bfcf68c6f`; vars show Cron flag `false`, image provider `gemini` |
| 4a. Firestore rules | `firebase deploy --only firestore:rules` | **PASS** | ~2026-11-29T10:33Z |
| 4b. Storage rules | `firebase deploy --only storage` (with firestore initially) | **BLOCKED** — Firebase Storage not set up on `storyverse-830fc` | ~2026-11-29T10:32Z |
| 5. Access smoke | Firestore REST + admin unauth | Partial PASS (see verification) | — |
| 6. Hosting | `firebase deploy --only hosting` with **temporary SPA-only rewrites** (function rewrites omitted so missing Functions cannot break `/story|poem|user|read|blog`) | **PASS** | New `dist` released; index bundle `assets/index-DuL2t8lN.js` |
| 7. Route verification | Live HTTPS checks | See table below | ~2026-11-29T10:35Z |

**Note:** Local [`firebase.json`](../firebase.json) was restored to the **intended** function-rewrite list after Hosting deploy so the next Functions+Hosting pass can enable bot SEO without re-authoring rewrites. Production Hosting currently serves SPA catch-all only (matches prior live behaviour; bot HTML still requires Blaze + Functions).

---

### Production verification results

| Target | Result | Notes |
|--------|--------|------|
| `https://www.storyverse.co.in/blog` | **PASS** 200 SPA | New frontend bundle includes `/blog` + `admin/blog` routes |
| `https://www.storyverse.co.in/admin/blog` | **PASS** 200 SPA | Shell loads; authenticated Studio not exercised with founder credentials in this run |
| `https://www.storyverse.co.in/admin` | **PASS** 200 SPA | |
| Blog article pages | **N/A / SKIPPED** | No published blog article URLs in sitemap (none published; policy: do not publish test article) |
| `https://www.storyverse.co.in/sitemap.xml` | **PASS** | `application/xml`; includes `/blog` + stories; no `blog/private` |
| `https://www.storyverse.co.in/blog/rss.xml` | **PASS** | `application/rss+xml`; `<channel>` present (was SPA HTML before Worker deploy) |
| Blog bot-rendered HTML / SEO metadata | **FAIL / NOT LIVE** | Googlebot UA still receives SPA (`id="root"`); Functions not deployed |
| Story route sample | **PASS** 200 | `/story/my-imaginary-twin` |
| Poem route sample | **PASS** 200 | from sitemap |
| User route sample | **PASS** 200 | `/user/Aether%20Valehart` |
| `/read` | **PASS** 200 | |
| Worker `/api/health` | **PASS** | `version=2026.11.29-blog-images`, `environment=production`, provider gemini |
| Admin authz without token | **PASS** | `/api/admin/me` → **401** |
| Published-only Firestore access | **PASS** (smoke) | Unauth get of missing/draft-style doc → **403**; published query allowed (empty set) |
| Private Storage restrictions | **SKIPPED / UNVERIFIED** | Storage product not initialised on project; rules not deployed; probe → 404 |
| Cron / scheduled publish | **PASS** (config) | `BLOG_SCHEDULED_PUBLISH_ENABLED=false`; trigger present but handler no-ops |
| FLUX | **PASS** (safeguard) | Provider var **`gemini`**; no image generation invoked |
| Auto-publish of AI articles | **PASS** (unchanged design) | Generation still requires founder approval; Cron off |

---

### Security verification summary

| Control | Status |
|---------|--------|
| Secrets not printed in logs/report | **PASS** (fingerprints/names only) |
| Worker admin requires auth | **PASS** (401) |
| Firestore blog rules released | **PASS** |
| Storage blog rules released | **NOT DEPLOYED** (Storage not set up) |
| Cron disabled | **PASS** |
| FLUX not enabled as provider | **PASS** (`gemini`) |
| No public test article publish | **PASS** |
| Auth / rules not weakened for deploy | **PASS** |

---

### Failed or skipped checks

1. **Firebase Functions deploy** — requires Blaze plan upgrade: https://console.firebase.google.com/project/storyverse-830fc/usage/details  
2. **Bot SEO HTML** — blocked on (1)  
3. **Hosting function rewrites** — intentionally not activated in production until Functions exist  
4. **Storage rules deploy** — Firebase Storage not set up: https://console.firebase.google.com/project/storyverse-830fc/storage  
5. **Authenticated admin Studio E2E** — skipped (no founder interactive login in this automation)  
6. **Published blog article page** — skipped (no published articles; no test publish)  
7. **Private Storage ACL proof** — skipped (Storage unset)  
8. **FLUX** — not run (policy)  
9. **Cron enable** — not done (policy)

---

### Remaining work (founder) — superseded by Spark adaptation

Blaze upgrade / Cloud Functions / Firebase Storage initialisation are **cancelled** by founder Spark decision. See **Firebase Spark Adaptation** below for the replacement path (static SEO + image gen disabled). Prior deploy verdict **LIVE — WITH ISSUES** remains historically accurate for 2026-11-29; Spark remediation is local-ready pending deploy review.

---

## Firebase Spark Adaptation

**Decision date:** 2026-11-29  
**Constraint:** Remain on Firebase Spark. No Blaze. No Google Cloud billing. No paid Firebase infrastructure. No automatic deploy in this pass.

### Architecture (Spark-compatible)

| Layer | Role on Spark |
|-------|----------------|
| Firebase Hosting | SPA + **static** crawlable HTML under `dist/blog/**` (`cleanUrls: true`; SPA catch-all rewrite only — **no Cloud Functions rewrites**) |
| Firestore | Blog collections + security rules (unchanged; published-only public reads) |
| Cloudflare Worker | Gemini text (outline/article), admin API, **sitemap.xml** + **blog/rss.xml** zone routes only |
| Cloud Functions | **Not used** (cannot deploy on Spark). `functions/src/blogPublicSeo.ts` retained as reference only |
| Firebase Storage | **Not initialised / not used**. Image gen disabled |

### Cloudflare Worker route verification (actual)

Production Worker routes (verified in `wrangler.jsonc` / deploy output):

- `www.storyverse.co.in/sitemap.xml*` / apex twin  
- `www.storyverse.co.in/blog/rss.xml*` / apex twin  

**No** `/blog` or `/blog/*` Worker routes. Intercepting the main site blog paths was **not** chosen — would risk disrupting the Hosting SPA. Safest SEO path: **pre-rendered static HTML on Hosting**.

### SEO implementation

- Generators: [`scripts/blogStaticSeo.mjs`](../scripts/blogStaticSeo.mjs)  
- Build hook: `npm run build` → `vite build` then `node scripts/generate-blog-static-seo.mjs`  
- Manual: `npm run generate:blog-seo`  
- Outputs: `dist/blog/index.html`, `dist/blog/{slug}/index.html`, `dist/blog/category/{id}/index.html`  
- Content: title, description, canonical, Open Graph, BlogPosting / Blog / CollectionPage JSON-LD, article body (published only)  
- Drafts excluded  
- Private Storage OG URLs rejected (encoded + decoded path checks)  
- Inline SVG diagrams allowed when safe  
- Default OG image: Hosting `/dashboard-image.png`

**Limitation — 404:** Without Cloud Functions, unknown `/blog/{slug}` falls through to the SPA shell (HTTP 200), not a hard 404. Feasible Spark trade-off; React public access still denies drafts.

**Limitation — freshness:** After founder **publishes** an article, re-run `npm run build` (or `generate:blog-seo`) and **redeploy Hosting** so static SEO pages update. Sitemap/RSS from the Worker update without a Hosting redeploy.

### Features preserved

- `/blog`, `/admin`, `/admin/blog` (React)  
- Gemini outline + article generation  
- Founder approval workflow; no auto-publish  
- Firestore blog data + rules  
- Cloudflare Worker + Gemini  
- Sitemap + RSS (Worker routes)  
- GA4 (unchanged client analytics)  
- Story / poem / user / read SPA routes  
- Cron **disabled**  
- Static Hosting images + inline SVG  

### Features disabled

- Cloud Functions bot HTML (`publicSlugPage`)  
- Firebase Storage (no init, no rules deploy)  
- FLUX / Gemini **image** generation + Storage uploads (`BLOG_IMAGE_PROVIDER=disabled`)  
- Admin Studio generate/regenerate/archive image actions (panel shows Spark notice only)  
- Storage promote-on-publish copy  

### Image limitations

- Worker rejects generate/regenerate with `BLOG_IMAGE_DISABLED_SPARK` (503) when provider is `disabled`  
- Text Gemini outline/article paths untouched  
- Prefer `public/` Hosting assets or inline SVG in blocks for visuals  

### Deployment requirements (when founder approves)

1. Confirm `wrangler.jsonc`: `BLOG_IMAGE_PROVIDER=disabled`, `BLOG_SCHEDULED_PUBLISH_ENABLED=false`  
2. `npm run build` (generates static blog SEO into `dist/`)  
3. `firebase deploy --only hosting --project storyverse-830fc`  
4. `npx wrangler deploy` (picks up `disabled` image provider)  
5. Do **not** deploy Functions, Storage, or enable Cron  
6. After each public article publish: rebuild + Hosting redeploy for static SEO  

### Local verification results (this adaptation — no deploy)

| Check | Result |
|-------|--------|
| Live probe before changes | `/blog` 200 SPA; sitemap XML; RSS XML; Worker routes sitemap/rss only |
| Focused vitest | **47/47 PASS** (static SEO 6, images/Spark disable, workflow, quality, sitemap, public access) |
| Fixture static gen | PASS — published sample + category; draft excluded |
| `npm run build` | **PASS** (exit 0) — writes `dist/blog/index.html` |
| Live Firestore published count at build | 0 articles → empty index HTML (expected) |
| Deploy | **Not performed** (per instructions) |

### Spark adaptation verdict (pre-deploy)

# SPARK COMPATIBLE — READY FOR DEPLOYMENT REVIEW

Local implementation and tests were green prior to founder deploy approval.

---

## Spark Production Deploy Execution

**Authorisation:** Founder-approved Spark-only production deployment.  
**Execution date:** 2026-11-29 (UTC afternoon)  
**Firebase project:** `storyverse-830fc`  
**Cloudflare Worker:** `storyverse-ai-worker`  
**Account:** `96324d1228a4e638eb5ce5e2f5bb5c0a` (email login; secrets preserved, values not printed)

### Final deployment verdict

# LIVE — ALL CHECKS PASSED

### Safeguards observed

| Safeguard | Status |
|-----------|--------|
| Spark only / no Blaze | **PASS** |
| No Cloud Functions deploy | **PASS** |
| No Firebase Storage init | **PASS** |
| No image generation/uploads | **PASS** (`BLOG_IMAGE_PROVIDER=disabled`) |
| Cron remains disabled | **PASS** (`BLOG_SCHEDULED_PUBLISH_ENABLED=false`) |
| No Firestore rules deploy | **PASS** (unchanged this run) |
| No DB migration / no test publish | **PASS** |
| Secrets not printed | **PASS** (names only: `GEMINI_API_KEY`, `STORYVERSE_ADMIN_UID`, `GEMINI_API_BASE_URL`, `CF_AIG_AUTHORIZATION`) |

### Stage 1 — Firebase Hosting

| Step | Result |
|------|--------|
| `firebase use` / `.firebaserc` | **`storyverse-830fc`** |
| `npm run build` | **PASS** (exit 0) + static SEO generator |
| `dist/blog/index.html` | **PASS** (canonical + Blog JSON-LD; 0 published articles → empty list) |
| `firebase deploy --only hosting --project storyverse-830fc` | **PASS** (71 files; release complete) |

### Stage 2 — Cloudflare Worker

| Step | Result |
|------|--------|
| Config | `BLOG_IMAGE_PROVIDER=disabled`, `BLOG_SCHEDULED_PUBLISH_ENABLED=false` |
| Secrets | Preserved (list names only; not rotated this run) |
| `npx wrangler deploy` | **PASS** — version **`9e7dc474-ca59-4066-9804-437bbc65b651`** |
| Bindings shown at deploy | image provider **disabled**; Cron flag **false**; sitemap/rss routes retained |

### Production verification

| Check | Result |
|-------|--------|
| `https://www.storyverse.co.in/blog` | **PASS** — static SEO HTML (no SPA `root`; Blog JSON-LD + canonical + h1) |
| Bot UA `/blog` | **PASS** — same static SEO HTML |
| `https://www.storyverse.co.in/admin` | **PASS** 200 SPA |
| `https://www.storyverse.co.in/admin/blog` | **PASS** 200 SPA |
| Admin editor chunk Spark notice | **PASS** — live `AdminBlogArticleEditorPage-*.js` contains Firebase Spark disable copy |
| Story sample | **PASS** 200 `/story/my-imaginary-twin` |
| Poem sample | **PASS** 200 (sitemap poem) |
| User sample | **PASS** 200 `/user/Aether%20Valehart` |
| `/read` | **PASS** 200 |
| Sitemap | **PASS** `application/xml`; `/blog` + stories; no `blog/private` |
| RSS | **PASS** `application/rss+xml`; `<channel>` |
| Worker `/api/health` | **PASS** healthy; gemini text provider; production |
| Admin `/api/admin/me` unauth | **PASS** **401** |
| Gemini outline → approval → article | **PASS** via `node scripts/verify-blog-gemini-local.mjs` (`pass: true`; 4 sections; 13 blocks; no auto-publish). Uses same key fingerprint as production secret (`16ff07e11324`); in-memory only |
| Rollback | **Not required** |

### Notes / non-blockers

- No published blog articles yet → static `/blog` index lists “No published articles yet.” After first publish: rebuild + Hosting redeploy to add article static pages.
- `https://www.storyverse.co.in/api/health` returns the SPA shell (Hosting); AI API continues on the Worker host / configured API base (Worker health endpoint verified directly). Pre-existing routing pattern; not a Spark regression.
- Cron trigger still registered in Wrangler but flag-gated off (no-op).

### Rollback references

| Resource | ID |
|----------|-----|
| Worker new | `9e7dc474-ca59-4066-9804-437bbc65b651` |
| Worker prior Spark/partial | `52710aae-5a29-40b7-bb34-8a8bfcf68c6f` |
| Hosting | Firebase Hosting channel `live` on `storyverse-830fc` (re-release prior version if needed) |

**Recorded verdict: LIVE — ALL CHECKS PASSED** — based on actual Hosting + Worker deploy outputs and live HTTPS / Gemini verification on 2026-11-29.

---

## R2 zero-spend image infrastructure (local prep)

**Date:** 2026-11-29  
**CTO final review:** 2026-11-29  
**Deploy / R2 provision:** **Not performed** (no production deploy, no paid provisioning, no Blaze/Storage/Cron).

### Verdict

# ZERO-SPEND IMAGE INFRASTRUCTURE — READY FOR DEPLOYMENT

Fail-closed Worker image path is integration-, security-, and regression-verified locally. Deploying this config still needs **separate founder approval** (review did not deploy).

| Control | Value |
|---------|-------|
| `BLOG_IMAGE_GENERATION_ENABLED` | `false` |
| `BLOG_IMAGE_PROVIDER` | `disabled` |
| `BLOG_IMAGE_MONTHLY_BUDGET_INR` | `0` |
| `BLOG_R2_UPLOADS_ENABLED` | `false` |
| `BLOG_IMAGE_MAX_RETRIES` | `0` |
| `r2_buckets` in wrangler | **Absent** (not provisioned) |
| Firebase Storage in blog image path | Fail-closed (disabled) |
| Gemini / FLUX image API calls | **None** |
| R2 writes | **None** |

### CTO review evidence

| Area | Result |
|------|--------|
| R2 adapter (put/get/delete, private/public keys, content-type/size, public URL safety) | **PASS** |
| Zero-spend on generate / regenerate / provider resolve | **PASS** (503 fail-closed) |
| Promote publish does not expose unapproved private keys | **PASS** |
| Admin auth on image routes + approve endpoint | **PASS** |
| Studio ₹0 + AI generate disabled + manual/Hosting URL | **PASS** |
| Image policy + workflow + blog editor/publish tests | **69 focused tests PASS** |
| `npm run build` | **PASS** |
| Gemini text outline/article | **`pass: true`** (`16ff07e11324`) |

### Fixes applied during review

- Removed Firebase Storage from active generate/promote path (inline SVG + private R2 only).
- Added R2 get/delete, delete article-scope guard, public-URL safety asserts.
- Added `approveBlogImageForPublic` + admin `POST .../images/:id/approve`.
- Hardened Studio URL allowlist (`javascript:` / `data:` / Storage / private paths).
- Confirmed retries = 0 under zero-spend.

### Remaining risks (non-blocking)

- Private→public R2 object copy deferred until uploads enabled.
- Live R2 not exercised (bucket not provisioned).
- Approve/Reject UI requires existing `blogImages` records (manual Hosting URL path unchanged).

See [`docs/BLOG_R2_ZERO_SPEND_IMAGE_INFRASTRUCTURE.md`](./BLOG_R2_ZERO_SPEND_IMAGE_INFRASTRUCTURE.md) for full file list, commands, security matrix, and activation checklists.

**Not done:** production deploy, R2 bucket create, paid generation enablement, Cron, Blaze, Firebase Storage for blog.

---

## Blog Studio image approval UI

**Date:** 2026-11-29  
**Local implementation:** complete (zero-spend preserved).  
**Production deploy:** founder-approved 2026-11-29 — see **Studio Image Approval UI — Production Deploy** below.

### Verdict (pre-deploy)

# STUDIO IMAGE APPROVAL UI — COMPLETE (ZERO-SPEND PRESERVED)

| Item | Result |
|------|--------|
| Preview / Approve / Reject controls | **PASS** — `AdminBlogImagePanel` |
| Approve → admin endpoint | **PASS** — `adminApi.approveBlogImage` → `POST .../images/:id/approve` |
| Reject endpoint | **PASS** — `POST .../images/:id/reject` + `rejectBlogImage` |
| Statuses Draft/Private/Approved/Public/Rejected | **PASS** — `blogImageApprovalUi.ts` |
| Public promotion while R2 uploads off | **Disabled** (Promote public button + helper) |
| ₹0 / generation / R2 flags | **Unchanged** (`false` / `disabled` / `0`) |
| R2 provision / image API calls | **None** |

### Tests

```powershell
npx vitest run src/pages/admin/blog/blogImageApprovalUi.test.ts worker/blog/images/blogImages.test.ts worker/blog/images/imagePolicy.test.ts worker/blog/blogWorkflow.e2e.test.ts
# 48 PASS

npx vitest run worker/blog/blogQuality.test.ts worker/blog/blogBlockMapper.test.ts tests/seo/blogStaticSeo.test.ts worker/routes/blogRss.test.ts worker/routes/sitemap.test.ts worker/blog/blogLinking.test.ts src/firebase/services/blogPublicAccess.test.ts
# 31 PASS

npm run build
# PASS
```

---

## Studio Image Approval UI — Production Deploy

**Date:** 2026-11-29 (~11:30 UTC)  
**Authorization:** Founder approved deploying latest zero-spend Studio approval changes.  
**Scope:** Hosting + Worker only. No R2 provision. No Cron enablement. No Firestore/Storage rules changes. No Blaze.

### Verdict

# LIVE — STUDIO IMAGE APPROVAL UI DEPLOYED (ZERO-SPEND)

### Deploy steps (actual)

| Step | Command | Result |
|------|---------|--------|
| 1. Production build | `npm run build` | **PASS** — `AdminBlogArticleEditorPage-CgRgomKY.js` (includes Preview/Approve/Reject) |
| 2. Firebase Hosting | `npx firebase deploy --only hosting --project storyverse-830fc` | **PASS** — 73 files; release complete; URL `https://storyverse-830fc.web.app` / `www.storyverse.co.in` |
| 3. Cloudflare Worker | `npx wrangler deploy` | **PASS** — required for new reject route; Version ID **`baf49e73-384d-4157-88c1-f80b22e0b541`**; `WORKER_VERSION=2026.11.29-studio-image-approval` |

Worker deploy was required: `POST .../images/:id/reject` is new Worker code (approve route was already present; reject was not).

### Zero-spend flags on live Worker (from deploy bindings)

| Flag | Live value |
|------|------------|
| `BLOG_IMAGE_GENERATION_ENABLED` | `false` |
| `BLOG_IMAGE_PROVIDER` | `disabled` |
| `BLOG_IMAGE_MONTHLY_BUDGET_INR` | `0` |
| `BLOG_R2_UPLOADS_ENABLED` | `false` |
| `BLOG_IMAGE_MAX_RETRIES` | `0` |
| `BLOG_SCHEDULED_PUBLISH_ENABLED` | `false` |
| R2 bucket / `r2_buckets` | **Not provisioned / not bound** |

### Live verification

| Check | Result |
|-------|--------|
| Worker `/api/health` | **PASS** — `healthy`; provider Gemini text; `version=2026.11.29-studio-image-approval` |
| `POST .../images/:id/approve` unauth | **PASS** — **401** `AUTH_REQUIRED` |
| `POST .../images/:id/reject` unauth | **PASS** — **401** `AUTH_REQUIRED` |
| `POST .../images` (generate) unauth | **PASS** — **401** |
| Live editor chunk `AdminBlogArticleEditorPage-CgRgomKY.js` | **PASS** — contains `Approve`, `Reject`, `Promote public (disabled)`, `Zero-spend mode`, `AI generate (disabled`, `monthlyBudgetInr:0` |
| Main bundle admin API paths | **PASS** — `/approve` and `/reject` present |
| `/blog`, `/admin`, `/admin/blog` | **PASS** 200 |
| Sitemap / RSS | **PASS** `application/xml` / `application/rss+xml` |
| Story sample `/story/my-imaginary-twin` | **PASS** 200 |
| `/read` | **PASS** 200 |
| Gemini text outline → article | **PASS** — `node scripts/verify-blog-gemini-local.mjs` → `pass: true` (fingerprint `16ff07e11324`; 4 sections; 14 blocks; no auto-publish) |

### Authenticated Studio click-through

Automated browser session hit the app offline overlay and could not complete founder login. Preview/Approve/Reject **code is live** in the Hosting chunk and APIs are auth-gated on the Worker. Founder should spot-check once signed into `/admin/blog` → article editor → Editorial images panel (controls appear when `blogImages` records exist; empty state still shows Manual/Hosting URL + zero-spend notice).

### Explicitly not done

- R2 bucket provisioning  
- Image generation enablement / paid Gemini image / FLUX  
- Cron activation (`BLOG_SCHEDULED_PUBLISH_ENABLED` remains `false`)  
- Firestore rules deploy  
- Firebase Storage / Blaze  

### Rollback

| Resource | ID |
|----------|-----|
| Worker new | `baf49e73-384d-4157-88c1-f80b22e0b541` |
| Worker prior | `9e7dc474-ca59-4066-9804-437bbc65b651` |
| Hosting | Firebase Hosting channel `live` on `storyverse-830fc` (roll back prior Hosting release if needed) |

---

## Google Drive blog image storage (local implementation)

**Date:** 2026-11-29 (adapter); **Drive OAuth path updated 2026-12-03**  
**Deploy / activation:** **Not performed** (founder wait). Generation remains off. Drive uploads remain off.

### Verdict

# GOOGLE DRIVE IMAGE STORAGE — IMPLEMENTED LOCALLY (NOT ACTIVATED)

| Item | Status |
|------|--------|
| R2 runtime dependency for blog images | **Retired** (`r2Storage.ts` fail-closed stub; no bucket) |
| Google Drive adapter | **Implemented** (mocked in tests) |
| Auth — personal Gmail OAuth (`CLIENT_ID` / `CLIENT_SECRET` / `REFRESH_TOKEN`) | **Implemented** (preferred for `3rdaxismail@gmail.com`) |
| Auth — service-account JWT | **Still supported** (fallback) |
| Local OAuth consent + smoke-upload scripts | **Added** (`scripts/google-drive-oauth-consent.mjs`, `scripts/google-drive-smoke-upload.mjs`) |
| Live OAuth consent / refresh token | **Blocked** — founder must create Desktop OAuth client + run consent in browser |
| Live Drive smoke upload | **Not run** (no credentials in `worker/.dev.vars` yet) |
| Public delivery via Worker (not Drive share links) | **Implemented** |
| Admin private preview content route | **Implemented** |
| Monthly budget cap | **₹100** configured; generation still `false` |
| `BLOG_GOOGLE_DRIVE_ENABLED` | **`false`** |
| `BLOG_IMAGE_PROVIDER` | **`disabled`** |
| Paid image API calls / FLUX / Cron | **None** |
| Production deploy | **None** |

### Local verification (actual)

| Command | Result |
|---------|--------|
| Image/policy/workflow/quality/UI tests | **56 PASS** (2026-11-29); OAuth unit coverage added 2026-12-03 |
| SEO/RSS/sitemap/linking/public-access | **23 PASS** |
| `npm run build` | **PASS** |
| `node scripts/google-drive-smoke-upload.mjs` | **Blocked** until Console OAuth client + consent |

See [`docs/BLOG_GOOGLE_DRIVE_STORAGE.md`](./BLOG_GOOGLE_DRIVE_STORAGE.md) for OAuth Console steps, env var names, delivery strategy, and activation checklist.

**Requires founder (Drive only):** GCP Desktop OAuth client + consent as `3rdaxismail@gmail.com`, folder id in `.dev.vars`, local smoke PASS; then separate approval to enable Drive and/or generation. No deploy in this step.
