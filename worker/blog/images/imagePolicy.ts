/**
 * Fail-closed controls for blog images (generation + Google Drive uploads).
 * Generation and Drive uploads stay off until founder explicitly enables flags.
 */
import type { WorkerEnv } from '../../types/WorkerEnv';
import type { BlogImageRecord } from './imageTypes';

export class BlogImagePolicyError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(message: string, code: string, status = 503) {
    super(message);
    this.name = 'BlogImagePolicyError';
    this.code = code;
    this.status = status;
  }
}

function flagTrue(value: unknown): boolean {
  return String(value || '')
    .trim()
    .toLowerCase() === 'true';
}

export function isBlogImageGenerationEnabled(env: WorkerEnv): boolean {
  return flagTrue(env.BLOG_IMAGE_GENERATION_ENABLED);
}

/** Google Drive object I/O master switch. */
export function isBlogGoogleDriveEnabled(env: WorkerEnv): boolean {
  return flagTrue(env.BLOG_GOOGLE_DRIVE_ENABLED);
}

/** @deprecated Prefer isBlogGoogleDriveEnabled. Kept for transitional call sites. */
export function isBlogR2UploadsEnabled(env: WorkerEnv): boolean {
  return isBlogGoogleDriveEnabled(env) || flagTrue(env.BLOG_R2_UPLOADS_ENABLED);
}

export function getBlogImageMonthlyBudgetInr(env: WorkerEnv): number {
  const n = Number(env.BLOG_IMAGE_MONTHLY_BUDGET_INR);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

export function isBlogImageProviderDisabled(env: WorkerEnv): boolean {
  const raw = String(env.BLOG_IMAGE_PROVIDER || '')
    .trim()
    .toLowerCase();
  return !raw || raw === 'disabled' || raw === 'off' || raw === 'none' || raw === 'spark';
}

/** @deprecated Prefer isBlogImageGenerationEnabled + budget checks. Kept for call-site compat. */
export function isBlogImageGenerationDisabled(env: WorkerEnv): boolean {
  return !isBlogImageGenerationEnabled(env) || isBlogImageProviderDisabled(env);
}

export type BudgetLedger = {
  /** Calendar month key YYYY-MM (UTC). */
  monthKey: string;
  spentInr: number;
};

export function currentBudgetMonthKey(now = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

/**
 * Fail-closed: any missing/zero budget, disabled generation, or overspend rejects.
 * Does not perform network I/O — callers supply spentInr (0 when unknown → still fails if budget is 0).
 */
export function assertImageSpendAllowed(
  env: WorkerEnv,
  estimatedCostInr: number,
  ledger?: BudgetLedger | null,
): void {
  if (!isBlogImageGenerationEnabled(env)) {
    throw new BlogImagePolicyError(
      'Blog image generation is disabled (BLOG_IMAGE_GENERATION_ENABLED=false).',
      'BLOG_IMAGE_GENERATION_DISABLED',
      503,
    );
  }
  if (isBlogImageProviderDisabled(env)) {
    throw new BlogImagePolicyError(
      'Blog image provider is disabled (BLOG_IMAGE_PROVIDER=disabled). No FLUX/Gemini image API calls are made.',
      'BLOG_IMAGE_PROVIDER_DISABLED',
      503,
    );
  }

  const budget = getBlogImageMonthlyBudgetInr(env);
  if (budget <= 0) {
    throw new BlogImagePolicyError(
      'Monthly image budget is ₹0 (BLOG_IMAGE_MONTHLY_BUDGET_INR=0). Fail-closed: refusing paid image generation.',
      'BLOG_IMAGE_BUDGET_ZERO',
      503,
    );
  }

  const estimate = Number.isFinite(estimatedCostInr) ? Math.max(0, estimatedCostInr) : 0;
  if (estimate <= 0) {
    throw new BlogImagePolicyError(
      'Estimated image cost is unavailable or zero while a paid provider is selected. Fail-closed.',
      'BLOG_IMAGE_COST_UNKNOWN',
      503,
    );
  }

  const monthKey = ledger?.monthKey || currentBudgetMonthKey();
  const spent = ledger?.spentInr ?? 0;
  const effectiveSpent = ledger && ledger.monthKey === monthKey ? spent : 0;
  if (effectiveSpent + estimate > budget) {
    throw new BlogImagePolicyError(
      `Image spend would exceed monthly budget (spent ₹${effectiveSpent} + est ₹${estimate} > ₹${budget}).`,
      'BLOG_IMAGE_BUDGET_EXCEEDED',
      503,
    );
  }
}

export function assertGoogleDriveEnabled(env: WorkerEnv): void {
  if (!isBlogGoogleDriveEnabled(env)) {
    throw new BlogImagePolicyError(
      'Google Drive image storage is disabled (BLOG_GOOGLE_DRIVE_ENABLED=false). No Drive uploads/downloads will be performed.',
      'BLOG_DRIVE_DISABLED',
      503,
    );
  }
}

/** @deprecated Prefer assertGoogleDriveEnabled. */
export function assertR2UploadAllowed(env: WorkerEnv): void {
  // Transitional: R2 path retired — map to Drive gate (never allow R2 writes).
  if (flagTrue(env.BLOG_R2_UPLOADS_ENABLED) && !isBlogGoogleDriveEnabled(env)) {
    throw new BlogImagePolicyError(
      'Cloudflare R2 is retired for blog images. Use Google Drive (BLOG_GOOGLE_DRIVE_ENABLED).',
      'BLOG_R2_RETIRED',
      503,
    );
  }
  assertGoogleDriveEnabled(env);
}

/** Reject Firebase Storage paths in the Spark / Drive workflow. */
export function assertNotFirebaseStoragePath(path: string | null | undefined): void {
  const value = String(path || '');
  if (/firebasestorage\.googleapis\.com/i.test(value) || value.includes('.firebasestorage.app')) {
    throw new BlogImagePolicyError(
      'Firebase Storage paths are not allowed in the Spark/Drive image workflow.',
      'BLOG_FIREBASE_STORAGE_FORBIDDEN',
      400,
    );
  }
}

const inFlightByArticle = new Map<string, number>();

export function beginArticleImageJob(articleId: string): void {
  const id = String(articleId || '').trim();
  if (!id) {
    throw new BlogImagePolicyError('articleId required.', 'BLOG_IMAGE_ARTICLE_REQUIRED', 400);
  }
  if (inFlightByArticle.has(id)) {
    throw new BlogImagePolicyError(
      'An image job is already running for this article. Concurrent generation is blocked.',
      'BLOG_IMAGE_CONCURRENT',
      409,
    );
  }
  inFlightByArticle.set(id, Date.now());
}

export function endArticleImageJob(articleId: string): void {
  inFlightByArticle.delete(String(articleId || '').trim());
}

/** Test helper — clears isolate-local locks. */
export function resetArticleImageJobsForTests(): void {
  inFlightByArticle.clear();
}

export function assertNoDuplicatePendingTarget(
  existing: BlogImageRecord[],
  role: string,
  alt: string,
): void {
  const hit = existing.find(
    (img) =>
      img.role === role
      && img.alt === alt
      && (img.status === 'pending' || img.lifecycleStatus === 'pending_generation' || img.lifecycleStatus === 'generated'),
  );
  if (hit) {
    throw new BlogImagePolicyError(
      `Duplicate image job blocked for role=${role} (existing ${hit.id} status=${hit.status}).`,
      'BLOG_IMAGE_DUPLICATE_PENDING',
      409,
    );
  }
}

export function maxImageRetries(env: WorkerEnv): number {
  if (!isBlogImageGenerationEnabled(env) || getBlogImageMonthlyBudgetInr(env) <= 0) {
    return 0;
  }
  const n = Number(env.BLOG_IMAGE_MAX_RETRIES);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(2, Math.floor(n));
}
