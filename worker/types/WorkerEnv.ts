export interface WorkerEnv {
  AI_USAGE?: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
  };
  /** Cloudflare Workers AI binding (FLUX image generation). */
  AI?: {
    run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
  };
  /** Cloudflare Images binding (WebP/AVIF transcode). */
  IMAGES?: unknown;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  AI_PROVIDER_TIMEOUT_MS?: string;
  GEMINI_TEMPERATURE?: string;
  GEMINI_TOP_P?: string;
  GEMINI_TOP_K?: string;
  GEMINI_CANDIDATE_COUNT?: string;
  ALLOWED_ORIGINS?: string;
  ENVIRONMENT?: string;
  WORKER_VERSION?: string;
  /** Firebase Auth admin UID — empty/missing means no admin access (fail-safe). */
  STORYVERSE_ADMIN_UID?: string;
  /** Public Firebase web API key (Identity Toolkit token lookup). */
  FIREBASE_API_KEY?: string;
  /** Firebase / Firestore project id. */
  FIREBASE_PROJECT_ID?: string;
  /** Max AI chat/tension requests per user per 60s window (default 20). */
  AI_RATE_LIMIT_PER_MINUTE?: string;
  /** Max chat prompt characters (default 20000). */
  AI_MAX_PROMPT_CHARS?: string;
  /** Optional: https://gateway.ai.cloudflare.com/v1/{account}/{gateway}/google-ai-studio */
  GEMINI_API_BASE_URL?: string;
  /** Optional Cloudflare AI Gateway bearer token (cf-aig-authorization). */
  CF_AIG_AUTHORIZATION?: string;
  /** Blog image provider: disabled | flux | gemini (disabled = zero-spend). */
  BLOG_IMAGE_PROVIDER?: string;
  /** Master switch for paid/AI image generation (default false). */
  BLOG_IMAGE_GENERATION_ENABLED?: string;
  /** Monthly image-generation budget in INR; ≤0 = fail-closed for generation. */
  BLOG_IMAGE_MONTHLY_BUDGET_INR?: string;
  /** Allow Worker→Google Drive object I/O (default false). */
  BLOG_GOOGLE_DRIVE_ENABLED?: string;
  /** Target Drive folder id (owned by founder Gmail; from folder URL). */
  BLOG_GOOGLE_DRIVE_FOLDER_ID?: string;
  /**
   * Preferred for personal Gmail Drive: OAuth installed-app client id
   * (worker/.dev.vars locally; wrangler secret in prod — never commit).
   */
  GOOGLE_DRIVE_CLIENT_ID?: string;
  /** OAuth client secret paired with GOOGLE_DRIVE_CLIENT_ID. */
  GOOGLE_DRIVE_CLIENT_SECRET?: string;
  /** Long-lived refresh token from local consent (3rdaxismail@gmail.com). */
  GOOGLE_DRIVE_REFRESH_TOKEN?: string;
  /** Fallback: service-account JSON (Wrangler secret — never commit). */
  GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON?: string;
  /** Optional absolute base for Worker public image delivery URLs. */
  BLOG_IMAGE_PUBLIC_BASE_URL?: string;
  /** @deprecated R2 retired — ignored; prefer BLOG_GOOGLE_DRIVE_ENABLED. */
  BLOG_R2_UPLOADS_ENABLED?: string;
  /** @deprecated R2 retired. */
  BLOG_R2_PUBLIC_BASE_URL?: string;
  BLOG_IMAGE_MAX_PER_ARTICLE?: string;
  BLOG_IMAGE_COOLDOWN_MS?: string;
  /** Max paid generation retries when budget > 0 (ignored when generation disabled). */
  BLOG_IMAGE_MAX_RETRIES?: string;
  /** Optional Gemini image model id (default gemini-2.5-flash-image). */
  BLOG_GEMINI_IMAGE_MODEL?: string;
  /** @deprecated R2 binding retired — do not provision. */
  BLOG_IMAGES_R2?: unknown;
  /** Founder flag: enable Cloudflare Cron scheduled publishing (default off). */
  BLOG_SCHEDULED_PUBLISH_ENABLED?: string;
  /** Shared secret for optional HTTP cron trigger (local/manual). */
  BLOG_CRON_SHARED_SECRET?: string;
  /** Optional ID token used by scheduled handler (local/testing only). */
  BLOG_CRON_ID_TOKEN?: string;
  /**
   * Server-side Firebase ID token used ONLY by the Worker public image delivery route
   * to read blogImages metadata (never exposed to browsers). Prefer a dedicated SA/user token.
   */
  BLOG_IMAGE_DELIVERY_ID_TOKEN?: string;
  /** UID recorded as editor for cron publishes. */
  BLOG_CRON_UID?: string;
  /** IndexNow key (free). Host `/{key}.txt` on the site when enabling. */
  INDEXNOW_KEY?: string;
}
