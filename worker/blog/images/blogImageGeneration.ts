import { getGeminiApiKey } from '../../config/aiConfig';
import { persistAiUsageRecord } from '../../usage/aiUsageManager';
import { estimateAiSpendInr } from '../../config/aiCostAccounting';
import type { WorkerEnv } from '../../types/WorkerEnv';
import { getBlogArticle, updateBlogArticle } from '../firestoreBlog';
import type { BlogArticleRecord, BlogBlock, BlogImageRef } from '../blogTypes';
import { IMAGE_LICENSING_NOTES } from './editorialStyle';
import { FluxImageProvider, type WorkersAiBinding } from './FluxImageProvider';
import { GeminiImageProvider } from './GeminiImageProvider';
import { defaultCraftDiagram, renderEducationalDiagramSvg } from './svgDiagram';
import { convertToWebpIfPossible, type ImagesBinding } from './webpConvert';
import { assertSafeSvgMarkup, assertValidRasterImage } from './imageValidation';
import { getBlogImage, listBlogImagesForArticle, upsertBlogImage } from './firestoreImages';
import type { BlogImageProviderId, BlogImageRecord, BlogImageRole, ImageProvider } from './imageTypes';

export class BlogImageError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(message: string, code: string, status = 400) {
    super(message);
    this.name = 'BlogImageError';
    this.code = code;
    this.status = status;
  }
}

const USD_INR = 84;

type ImageTarget = {
  role: BlogImageRole;
  prompt: string;
  alt: string;
  caption: string;
  blockId: string | null;
};

function maxPerArticle(env: WorkerEnv): number {
  const n = Number(env.BLOG_IMAGE_MAX_PER_ARTICLE || 8);
  return Number.isFinite(n) && n > 0 ? Math.min(20, n) : 8;
}

function cooldownMs(env: WorkerEnv): number {
  const n = Number(env.BLOG_IMAGE_COOLDOWN_MS || 20000);
  return Number.isFinite(n) && n >= 0 ? n : 20000;
}

export {
  isBlogImageGenerationDisabled,
  isBlogImageGenerationEnabled,
  getBlogImageMonthlyBudgetInr,
} from './imagePolicy';

import {
  assertImageSpendAllowed,
  assertNoDuplicatePendingTarget,
  beginArticleImageJob,
  endArticleImageJob,
  isBlogImageGenerationDisabled,
  isBlogImageProviderDisabled,
  maxImageRetries,
  BlogImagePolicyError,
} from './imagePolicy';
import { DisabledImageProvider } from './DisabledImageProvider';

function resolveProviderId(env: WorkerEnv, override?: string): BlogImageProviderId {
  assertImageGenerationAllowed(env);
  const raw = (override || env.BLOG_IMAGE_PROVIDER || 'disabled').trim().toLowerCase();
  if (raw === 'gemini') return 'gemini';
  if (raw === 'flux') return 'flux';
  if (raw === 'disabled' || raw === 'off' || raw === 'none' || raw === 'spark') return 'disabled';
  throw new BlogImageError(
    `Unknown BLOG_IMAGE_PROVIDER "${raw}". Use disabled | gemini | flux.`,
    'BLOG_IMAGE_PROVIDER_INVALID',
    400,
  );
}

function assertImageGenerationAllowed(env: WorkerEnv, estimatedCostInr = 1): void {
  try {
    // Fail-closed on flags + budget before any provider construction.
    assertImageSpendAllowed(env, estimatedCostInr, { monthKey: '2099-01', spentInr: 0 });
  } catch (error) {
    if (error instanceof BlogImagePolicyError) {
      throw new BlogImageError(error.message, error.code, error.status);
    }
    throw error;
  }
  if (isBlogImageProviderDisabled(env) || isBlogImageGenerationDisabled(env)) {
    throw new BlogImageError(
      'Blog image generation is disabled. Use Hosting/manual URLs. Gemini text outline/article remains available.',
      'BLOG_IMAGE_DISABLED_SPARK',
      503,
    );
  }
}

function createProvider(env: WorkerEnv, id: BlogImageProviderId): ImageProvider {
  // Never construct paid providers unless policy already allowed generation.
  if (id === 'disabled' || isBlogImageProviderDisabled(env) || isBlogImageGenerationDisabled(env)) {
    return new DisabledImageProvider();
  }
  if (id === 'gemini') {
    const key = getGeminiApiKey(env);
    if (!key) {
      throw new BlogImageError('GEMINI_API_KEY missing for gemini image provider.', 'BLOG_GEMINI_KEY_MISSING', 503);
    }
    return new GeminiImageProvider(key, env.BLOG_GEMINI_IMAGE_MODEL || undefined);
  }
  if (!env.AI) {
    throw new BlogImageError(
      'Workers AI binding (env.AI) is not configured. Add ai.binding in wrangler for FLUX.',
      'BLOG_AI_BINDING_MISSING',
      503,
    );
  }
  return new FluxImageProvider(env.AI as WorkersAiBinding);
}

function visibilityForArticle(article: BlogArticleRecord): 'private' | 'public' {
  return article.status === 'published' ? 'public' : 'private';
}

async function recordImageUsage(
  env: WorkerEnv,
  idToken: string,
  uid: string,
  articleId: string,
  provider: string,
  model: string,
  success: boolean,
  costUsd: number,
  errorType?: string,
): Promise<void> {
  const totalTokens = Math.max(1, Math.round(costUsd * 1_000_000));
  await persistAiUsageRecord(env, idToken, uid, {
    uid,
    timestamp: new Date().toISOString(),
    model,
    inputTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    totalTokens,
    requestType: success ? 'blog_image' : 'blog_image_failed',
    success,
    estimatedCostUsd: costUsd,
    estimatedCostInr: Math.round(costUsd * USD_INR * 1000) / 1000 || estimateAiSpendInr(totalTokens),
    storyId: articleId,
    contextMode: 'blog_image',
    latencyMs: null,
    provider,
    errorType: errorType || null,
  }).catch(() => undefined);
}

function assertNotInCooldown(env: WorkerEnv, existing: BlogImageRecord[]): void {
  const latest = existing[0];
  if (!latest?.updatedAt) return;
  const ts = Date.parse(latest.updatedAt);
  if (Number.isFinite(ts) && Date.now() - ts < cooldownMs(env)) {
    throw new BlogImageError('Image generation cooldown active. Retry shortly.', 'BLOG_IMAGE_COOLDOWN', 429);
  }
}

function assertUnderLimit(env: WorkerEnv, existing: BlogImageRecord[]): void {
  const readyCount = existing.filter((img) => img.status === 'ready').length;
  if (readyCount >= maxPerArticle(env)) {
    throw new BlogImageError(
      `Per-article image limit reached (${maxPerArticle(env)}). Delete or archive before generating more.`,
      'BLOG_IMAGE_LIMIT',
      429,
    );
  }
}

export function collectTargets(article: BlogArticleRecord): ImageTarget[] {
  const targets: ImageTarget[] = [];
  const plan = article.outline?.imagePlan || [];
  for (const item of plan) {
    targets.push({
      role: item.role === 'hero' ? 'hero' : 'inline',
      prompt: item.prompt,
      alt: item.alt || 'Editorial illustration',
      caption: item.caption || '',
      blockId: null,
    });
  }

  for (const block of article.blocks || []) {
    if (block.type === 'image' && block.image && !block.image.url) {
      targets.push({
        role: block.image.role === 'hero' ? 'hero' : 'inline',
        prompt: block.image.caption || block.image.alt || article.title,
        alt: block.image.alt || 'Editorial illustration',
        caption: block.image.caption || '',
        blockId: block.id,
      });
    }
  }

  targets.push({
    role: 'diagram',
    prompt: `Diagram for: ${article.title}`,
    alt: `Diagram: ${article.title}`,
    caption: 'Educational diagram (SVG)',
    blockId: null,
  });

  if (targets.every((t) => t.role !== 'hero')) {
    targets.unshift({
      role: 'hero',
      prompt: `Editorial hero for: ${article.title}`,
      alt: article.title,
      caption: '',
      blockId: null,
    });
  }

  const seen = new Set<string>();
  return targets.filter((t) => {
    const key = `${t.role}:${t.alt}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function applyImageToArticle(
  article: BlogArticleRecord,
  image: BlogImageRecord,
): Partial<BlogArticleRecord> {
  const blocks = [...(article.blocks || [])];
  let heroImage = article.heroImage;

  if (image.role === 'diagram' && image.svgMarkup) {
    const svgMarkup = assertSafeSvgMarkup(image.svgMarkup);
    const typed: BlogBlock = {
      id: image.blockId || `diagram-${image.id}`,
      type: 'diagram',
      text: image.alt,
      svgMarkup,
      image: {
        id: image.id,
        url: image.url || '',
        alt: image.alt,
        caption: image.caption,
        width: image.width || 1200,
        height: image.height || 675,
        role: 'inline',
        storagePath: image.storagePath || undefined,
      },
    };
    const idx = blocks.findIndex((b) => b.id === typed.id || b.type === 'diagram');
    if (idx >= 0) blocks[idx] = typed;
    else blocks.push(typed);
  } else if (image.url) {
    const ref: BlogImageRef = {
      id: image.id,
      url: image.url,
      alt: image.alt,
      caption: image.caption,
      width: image.width,
      height: image.height,
      role: image.role === 'hero' ? 'hero' : 'inline',
      storagePath: image.storagePath || undefined,
    };
    if (image.role === 'hero') heroImage = ref;
    if (image.blockId) {
      const idx = blocks.findIndex((b) => b.id === image.blockId);
      if (idx >= 0) {
        blocks[idx] = { ...blocks[idx], type: 'image', image: ref };
      }
    } else {
      const placeholderIdx = blocks.findIndex((b) => b.type === 'image' && !b.image?.url);
      if (placeholderIdx >= 0) {
        blocks[placeholderIdx] = { ...blocks[placeholderIdx], image: ref };
      } else if (image.role !== 'hero') {
        blocks.push({ id: `img-${image.id}`, type: 'image', image: ref });
      }
    }
  }

  const seo = { ...article.seo };
  if (image.role === 'hero' && image.url && image.visibility === 'public') {
    seo.ogImageUrl = image.url;
    seo.twitterImageUrl = image.url;
  }

  return { blocks, heroImage, seo };
}

async function generateOneTarget(
  env: WorkerEnv,
  idToken: string,
  article: BlogArticleRecord,
  target: ImageTarget,
  editor: { uid: string },
  providerId: BlogImageProviderId,
  options?: { previousImageId?: string | null; version?: number },
): Promise<{ record: BlogImageRecord; notes: string[] }> {
  const notes: string[] = [];
  const imageId = crypto.randomUUID();
  const now = new Date().toISOString();
  const visibility = visibilityForArticle(article);
  let record: BlogImageRecord = {
    id: imageId,
    articleId: article.id,
    blockId: target.blockId,
    role: target.role,
    provider: target.role === 'diagram' ? 'svg' : providerId,
    model: target.role === 'diagram' ? 'svg-diagram-v1' : providerId,
    prompt: target.prompt,
    alt: target.alt,
    caption: target.caption,
    storagePath: null,
    url: '',
    svgMarkup: null,
    contentType: '',
    width: 1200,
    height: 675,
    byteSize: 0,
    status: 'pending',
    visibility,
    version: options?.version || 1,
    previousImageId: options?.previousImageId || null,
    costUsd: 0,
    costInr: 0,
    retryCount: 0,
    error: null,
    createdAt: now,
    updatedAt: now,
    createdBy: editor.uid,
  };

  if (target.role === 'diagram') {
    // Spark / R2-forward: never touch Firebase Storage. Inline SVG only.
    const svg = assertSafeSvgMarkup(
      renderEducationalDiagramSvg(defaultCraftDiagram(article.title || target.alt)),
    );
    const bytes = new TextEncoder().encode(svg);
    notes.push('Diagram stored inline (no Storage/R2 write).');
    record = {
      ...record,
      status: 'ready',
      lifecycleStatus: 'ready',
      source: 'svg_inline',
      provider: 'svg',
      svgMarkup: svg,
      url: '',
      storagePath: null,
      r2Key: null,
      contentType: 'image/svg+xml',
      byteSize: bytes.byteLength,
      updatedAt: new Date().toISOString(),
    };
    return { record, notes };
  }

  const provider = createProvider(env, providerId);
  const retriesAllowed = maxImageRetries(env);
  let generated;
  try {
    generated = await provider.generate({
      prompt: target.prompt,
      role: target.role,
      width: 1024,
      height: 576,
    });
  } catch (error) {
    record = {
      ...record,
      status: 'failed',
      lifecycleStatus: 'failed',
      source: 'ai_generated',
      error: error instanceof Error ? error.message.slice(0, 280) : 'Generation failed',
      retryCount: 0,
      updatedAt: new Date().toISOString(),
    };
    await upsertBlogImage(env, idToken, record);
    await recordImageUsage(env, idToken, editor.uid, article.id, providerId, providerId, false, 0, 'BLOG_IMAGE_GEN_FAILED');
    // Zero-spend: retriesAllowed is 0 — never make a second paid provider call.
    if (retriesAllowed < 1) {
      return { record, notes: [...notes, 'Retry skipped (BLOG_IMAGE_MAX_RETRIES=0 / zero-spend).'] };
    }
    try {
      generated = await provider.generate({
        prompt: target.prompt,
        role: target.role,
        width: 1024,
        height: 576,
      });
      record.retryCount = 1;
    } catch (retryError) {
      record.error = retryError instanceof Error ? retryError.message.slice(0, 280) : 'Retry failed';
      record.retryCount = 1;
      record.updatedAt = new Date().toISOString();
      await upsertBlogImage(env, idToken, record);
      return { record, notes };
    }
  }

  const validated = assertValidRasterImage(generated.bytes, generated.contentType);
  const converted = await convertToWebpIfPossible(env.IMAGES as ImagesBinding | undefined, generated.bytes, generated.width);
  const outBytes = converted.converted ? converted.bytes : generated.bytes;
  const contentType = converted.converted ? 'image/webp' : validated.contentType;
  if (converted.note) notes.push(converted.note);

  // Google Drive persistence; fails closed while BLOG_GOOGLE_DRIVE_ENABLED=false.
  const { putBlogImageToDrive } = await import('./googleDriveStorage');
  let uploaded;
  try {
    uploaded = await putBlogImageToDrive(env, {
      articleId: article.id,
      imageId,
      role: target.role,
      visibility: 'private', // private until founder approval — never public on generate
      bytes: outBytes,
      contentType,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 280) : 'Drive upload blocked';
    record = {
      ...record,
      provider: generated.provider,
      model: generated.model,
      status: 'failed',
      lifecycleStatus: 'generated',
      source: 'ai_generated',
      contentType,
      width: generated.width,
      height: generated.height,
      byteSize: outBytes.byteLength,
      costUsd: generated.costUsd,
      costInr: Math.round(generated.costUsd * USD_INR * 1000) / 1000,
      error: message,
      updatedAt: new Date().toISOString(),
    };
    await upsertBlogImage(env, idToken, record);
    await recordImageUsage(env, idToken, editor.uid, article.id, generated.provider, generated.model, false, 0, 'BLOG_DRIVE_UPLOAD_BLOCKED');
    return { record, notes: [...notes, 'Generated bytes not persisted — Google Drive disabled or upload failed.'] };
  }

  record = {
    ...record,
    provider: generated.provider,
    model: generated.model,
    status: 'ready',
    lifecycleStatus: 'uploaded',
    source: 'ai_generated',
    visibility: 'private',
    url: '', // no public URL until founder approval + Worker delivery
    storagePath: null,
    r2Key: null,
    r2Bucket: null,
    driveFileId: uploaded.objectId,
    logicalKey: uploaded.logicalKey,
    driveFolderId: String(env.BLOG_GOOGLE_DRIVE_FOLDER_ID || '') || null,
    contentType: uploaded.contentType,
    width: generated.width,
    height: generated.height,
    byteSize: uploaded.byteSize,
    costUsd: generated.costUsd,
    costInr: Math.round(generated.costUsd * USD_INR * 1000) / 1000,
    error: null,
    updatedAt: new Date().toISOString(),
  };
  await recordImageUsage(env, idToken, editor.uid, article.id, generated.provider, generated.model, true, generated.costUsd);
  return { record, notes: [...notes, 'Stored privately in Google Drive pending founder approval.'] };
}

export async function generateImagesForArticle(
  env: WorkerEnv,
  idToken: string,
  articleId: string,
  editor: { uid: string },
  options?: { provider?: string; onlyMissing?: boolean },
): Promise<{ article: BlogArticleRecord; images: BlogImageRecord[]; licensing: typeof IMAGE_LICENSING_NOTES; notes: string[] }> {
  const { estimateImageCostInrForProvider, reserveImageBudgetInr } = await import('./imageBudget');
  const providerHint = (options?.provider || env.BLOG_IMAGE_PROVIDER || 'disabled').trim().toLowerCase();
  const estimatedCostInr = estimateImageCostInrForProvider(providerHint);
  assertImageGenerationAllowed(env, estimatedCostInr);
  beginArticleImageJob(articleId);
  try {
    // Reserve budget before any paid provider call (fail-closed on ledger errors).
    await reserveImageBudgetInr(env, idToken, estimatedCostInr);

    const article = await getBlogArticle(env, idToken, articleId);
    if (!article) throw new BlogImageError('Article not found.', 'NOT_FOUND', 404);

    const existing = await listBlogImagesForArticle(env, idToken, articleId);
    assertUnderLimit(env, existing);
    assertNotInCooldown(env, existing);

    const providerId = resolveProviderId(env, options?.provider);
    if (providerId === 'disabled') {
      throw new BlogImageError(
        'Image provider is disabled. No external image API called.',
        'BLOG_IMAGE_PROVIDER_DISABLED',
        503,
      );
    }
    const notes: string[] = [
      providerId === 'gemini' ? IMAGE_LICENSING_NOTES.geminiImage : IMAGE_LICENSING_NOTES.fluxSchnell,
    ];

    const readyCount = existing.filter((img) => img.status === 'ready').length;
    const targets = collectTargets(article).filter((target) => {
      if (!options?.onlyMissing) return true;
      if (target.role === 'diagram') {
        return !existing.some((img) => img.role === 'diagram' && img.status === 'ready');
      }
      return !existing.some((img) => img.role === target.role && img.alt === target.alt && img.status === 'ready');
    }).slice(0, Math.max(0, maxPerArticle(env) - readyCount));

    if (targets.length === 0) {
      return { article, images: existing, licensing: IMAGE_LICENSING_NOTES, notes: [...notes, 'No missing image targets.'] };
    }

    for (const target of targets) {
      try {
        assertNoDuplicatePendingTarget(existing, target.role, target.alt);
      } catch (error) {
        if (error instanceof BlogImagePolicyError) {
          throw new BlogImageError(error.message, error.code, error.status);
        }
        throw error;
      }
    }

    const retriesAllowed = maxImageRetries(env);
    let working = article;
    const created: BlogImageRecord[] = [];

    for (const target of targets) {
      try {
        const { record, notes: stepNotes } = await generateOneTarget(
          env,
          idToken,
          working,
          target,
          editor,
          providerId,
        );
        if ((record.retryCount || 0) > retriesAllowed && record.status === 'failed') {
          notes.push(`Retries capped at ${retriesAllowed} (zero-spend / policy).`);
        }
        notes.push(...stepNotes);
        await upsertBlogImage(env, idToken, record);
        if (record.status === 'ready') {
          const patch = applyImageToArticle(working, record);
          working = await updateBlogArticle(env, idToken, articleId, patch, editor.uid);
        }
        created.push(record);
      } catch (error) {
        const failedId = crypto.randomUUID();
        const failed: BlogImageRecord = {
          id: failedId,
          articleId,
          blockId: target.blockId,
          role: target.role,
          provider: target.role === 'diagram' ? 'svg' : providerId,
          model: providerId,
          prompt: target.prompt,
          alt: target.alt,
          caption: target.caption,
          storagePath: null,
          r2Key: null,
          url: '',
          svgMarkup: null,
          contentType: '',
          width: 0,
          height: 0,
          byteSize: 0,
          status: 'failed',
          lifecycleStatus: 'failed',
          source: 'ai_generated',
          visibility: visibilityForArticle(working),
          version: 1,
          previousImageId: null,
          costUsd: 0,
          costInr: 0,
          retryCount: 0,
          error: error instanceof Error ? error.message.slice(0, 280) : 'Image pipeline failed',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          createdBy: editor.uid,
        };
        await upsertBlogImage(env, idToken, failed).catch(() => undefined);
        created.push(failed);
      }
    }

    return {
      article: working,
      images: created,
      licensing: IMAGE_LICENSING_NOTES,
      notes,
    };
  } catch (error) {
    if (error instanceof BlogImagePolicyError) {
      throw new BlogImageError(error.message, error.code, error.status);
    }
    throw error;
  } finally {
    endArticleImageJob(articleId);
  }
}

export async function regenerateBlogImage(
  env: WorkerEnv,
  idToken: string,
  articleId: string,
  imageId: string,
  editor: { uid: string },
  options?: { provider?: string },
): Promise<{ article: BlogArticleRecord; image: BlogImageRecord; previous: BlogImageRecord }> {
  assertImageGenerationAllowed(env);
  const previous = await getBlogImage(env, idToken, imageId);
  if (!previous || previous.articleId !== articleId) {
    throw new BlogImageError('Image not found.', 'NOT_FOUND', 404);
  }

  const existing = await listBlogImagesForArticle(env, idToken, articleId);
  assertNotInCooldown(env, existing);

  const archived: BlogImageRecord = {
    ...previous,
    status: 'archived',
    updatedAt: new Date().toISOString(),
  };
  await upsertBlogImage(env, idToken, archived);

  const article = await getBlogArticle(env, idToken, articleId);
  if (!article) throw new BlogImageError('Article not found.', 'NOT_FOUND', 404);

  const providerId = resolveProviderId(env, options?.provider);
  const target: ImageTarget = {
    role: previous.role,
    prompt: previous.prompt || article.title,
    alt: previous.alt,
    caption: previous.caption,
    blockId: previous.blockId,
  };

  const { record } = await generateOneTarget(env, idToken, article, target, editor, providerId, {
    previousImageId: previous.id,
    version: (previous.version || 1) + 1,
  });
  await upsertBlogImage(env, idToken, record);

  let working = article;
  if (record.status === 'ready') {
    const patch = applyImageToArticle(working, record);
    working = await updateBlogArticle(env, idToken, articleId, patch, editor.uid);
  } else {
    throw new BlogImageError(record.error || 'Regeneration failed.', 'BLOG_IMAGE_REGEN_FAILED', 502);
  }

  return { article: working, image: record, previous: archived };
}

/**
 * Founder approval gate: mark image approved. Public R2 URL / object copy
 * only when BLOG_R2_UPLOADS_ENABLED (zero-spend: metadata-only approval).
 * Never mints a public URL from a private key.
 */
export async function approveBlogImageForPublic(
  env: WorkerEnv,
  idToken: string,
  articleId: string,
  imageId: string,
  approver: { uid: string },
): Promise<BlogImageRecord> {
  const image = await getBlogImage(env, idToken, imageId);
  if (!image || image.articleId !== articleId) {
    throw new BlogImageError('Image not found.', 'NOT_FOUND', 404);
  }
  const now = new Date().toISOString();
  const driveEnabled = String(env.BLOG_GOOGLE_DRIVE_ENABLED || '').toLowerCase() === 'true';
  const { buildBlogImageDeliveryUrl } = await import('./blogObjectStorage');
  let promotedDriveFileId: string | null = null;
  let promotedLogicalKey: string | null = null;
  let publicDeliveryUrl: string | null = null;

  const privateDriveId = image.driveFileId || null;
  if (driveEnabled && privateDriveId && (image.logicalKey?.startsWith('blog/private/') || !image.logicalKey?.startsWith('blog/public/'))) {
    try {
      const { createBlogObjectStorage } = await import('./googleDriveStorage');
      const storage = createBlogObjectStorage(env);
      if (storage.copyToPublic) {
        const copied = await storage.copyToPublic(env, {
          objectId: privateDriveId,
          articleId,
          imageId,
          role: image.role,
          contentType: image.contentType || 'image/webp',
        });
        promotedDriveFileId = copied.objectId;
        promotedLogicalKey = copied.logicalKey;
        publicDeliveryUrl = buildBlogImageDeliveryUrl(env, imageId);
      }
    } catch (error) {
      // Metadata approval still proceeds; founder can retry promote when Drive is healthy.
      if (error instanceof BlogImagePolicyError) {
        // keep private
      }
    }
  } else if (image.visibility === 'public' || image.logicalKey?.startsWith('blog/public/')) {
    publicDeliveryUrl = buildBlogImageDeliveryUrl(env, imageId);
  }

  const next = applyBlogImageApproval(
    image,
    approver.uid,
    {
      driveUploadsEnabled: driveEnabled,
      publicDeliveryUrl,
      promotedDriveFileId,
      promotedLogicalKey,
    },
    now,
  );
  await upsertBlogImage(env, idToken, next);
  return next;
}

/**
 * Founder rejection gate: mark image rejected and keep any private object private.
 * Does not call image APIs or write to R2.
 */
export async function rejectBlogImage(
  env: WorkerEnv,
  idToken: string,
  articleId: string,
  imageId: string,
  rejector: { uid: string },
  notes?: string,
): Promise<BlogImageRecord> {
  const image = await getBlogImage(env, idToken, imageId);
  if (!image || image.articleId !== articleId) {
    throw new BlogImageError('Image not found.', 'NOT_FOUND', 404);
  }
  if (image.status === 'archived') {
    throw new BlogImageError('Cannot reject archived image.', 'BLOG_IMAGE_REJECT_INVALID', 400);
  }

  const now = new Date().toISOString();
  const next = applyBlogImageRejection(image, rejector.uid, notes, now);
  await upsertBlogImage(env, idToken, next);
  return next;
}

/** Pure rejection transition — used by API and unit tests. */
export function applyBlogImageRejection(
  image: BlogImageRecord,
  rejectorUid: string,
  notes?: string,
  now = new Date().toISOString(),
): BlogImageRecord {
  if (image.status === 'archived') {
    throw new BlogImageError('Cannot reject archived image.', 'BLOG_IMAGE_REJECT_INVALID', 400);
  }
  const clearUrl = Boolean(image.driveFileId || image.r2Key) || image.source === 'ai_generated';
  return {
    ...image,
    lifecycleStatus: 'rejected',
    visibility: 'private',
    url: clearUrl ? '' : image.url,
    approvedAt: null,
    approvedBy: null,
    rejectedAt: now,
    rejectedBy: rejectorUid,
    rejectionNotes: (notes || '').trim().slice(0, 500) || null,
    updatedAt: now,
  };
}

/** Pure approval transition — used by API and unit tests. Never mints public URL for private objects. */
export function applyBlogImageApproval(
  image: BlogImageRecord,
  approverUid: string,
  options?: {
    driveUploadsEnabled?: boolean;
    r2UploadsEnabled?: boolean;
    publicDeliveryUrl?: string | null;
    publicUrlForPublicKey?: string | null;
    promotedDriveFileId?: string | null;
    promotedLogicalKey?: string | null;
  },
  now = new Date().toISOString(),
): BlogImageRecord {
  if (image.status === 'archived' || image.lifecycleStatus === 'rejected') {
    throw new BlogImageError('Cannot approve archived/rejected image.', 'BLOG_IMAGE_APPROVE_INVALID', 400);
  }
  let next: BlogImageRecord = {
    ...image,
    lifecycleStatus: 'approved',
    approvedAt: now,
    approvedBy: approverUid,
    rejectedAt: null,
    rejectedBy: null,
    rejectionNotes: null,
    updatedAt: now,
  };
  const hasPrivateObject = Boolean(
    image.driveFileId
    || image.logicalKey?.startsWith('blog/private/')
    || image.r2Key?.startsWith('blog/private/'),
  );
  if (
    image.source === 'manual_url'
    || image.source === 'hosting_static'
    || (image.svgMarkup && !image.driveFileId && !image.r2Key)
  ) {
    next = { ...next, visibility: 'public', status: 'ready' };
  } else if (hasPrivateObject && !(options?.driveUploadsEnabled || options?.r2UploadsEnabled)) {
    // Metadata-only approval while Drive uploads disabled; object stays private.
    next = { ...next, visibility: 'private', url: '' };
  } else if (hasPrivateObject && (options?.driveUploadsEnabled || options?.promotedDriveFileId)) {
    // After private→public Drive copy (or metadata promote with delivery URL).
    next = {
      ...next,
      visibility: 'public',
      status: 'ready',
      driveFileId: options.promotedDriveFileId || image.driveFileId,
      logicalKey: options.promotedLogicalKey || image.logicalKey,
      url: options.publicDeliveryUrl || options.publicUrlForPublicKey || '',
    };
  } else if (image.logicalKey?.startsWith('blog/public/') || image.r2Key?.startsWith('blog/public/')) {
    next = {
      ...next,
      visibility: 'public',
      status: 'ready',
      url: options?.publicDeliveryUrl || options?.publicUrlForPublicKey || image.url || '',
    };
  }
  return next;
}

export async function deleteBlogImage(
  env: WorkerEnv,
  idToken: string,
  articleId: string,
  imageId: string,
  editor: { uid: string },
): Promise<BlogArticleRecord> {
  const image = await getBlogImage(env, idToken, imageId);
  if (!image || image.articleId !== articleId) {
    throw new BlogImageError('Image not found.', 'NOT_FOUND', 404);
  }

  // Scoped Drive object delete only when Drive enabled; never delete outside article ownership.
  if (image.driveFileId && String(env.BLOG_GOOGLE_DRIVE_ENABLED || '').toLowerCase() === 'true') {
    try {
      const { createBlogObjectStorage } = await import('./googleDriveStorage');
      await createBlogObjectStorage(env).deleteObject(env, image.driveFileId, articleId);
    } catch {
      // Metadata archive still proceeds; object delete failure is non-fatal when Drive is off/unhealthy.
    }
  }

  const archived: BlogImageRecord = {
    ...image,
    status: 'archived',
    lifecycleStatus: 'archived',
    url: image.visibility === 'private' ? '' : image.url,
    updatedAt: new Date().toISOString(),
  };
  await upsertBlogImage(env, idToken, archived);

  const article = await getBlogArticle(env, idToken, articleId);
  if (!article) throw new BlogImageError('Article not found.', 'NOT_FOUND', 404);

  const blocks = (article.blocks || []).map((block) => {
    if (block.image?.id === imageId) {
      return {
        ...block,
        image: { ...block.image, url: '', id: imageId },
        svgMarkup: block.type === 'diagram' ? undefined : block.svgMarkup,
      };
    }
    return block;
  }).filter((block) => !(block.type === 'diagram' && block.image?.id === imageId && !block.svgMarkup));

  const heroImage = article.heroImage?.id === imageId
    ? { ...article.heroImage, url: '' }
    : article.heroImage;

  return updateBlogArticle(env, idToken, articleId, { blocks, heroImage }, editor.uid);
}

/**
 * On article publish: promote only founder-approved / inline-safe images.
 * Never uses Firebase Storage or R2. Never exposes private Drive files as public URLs.
 * Private→public Drive copy requires BLOG_GOOGLE_DRIVE_ENABLED + approved lifecycle.
 */
export async function promoteBlogImagesOnPublish(
  env: WorkerEnv,
  idToken: string,
  articleId: string,
  editorUid: string,
): Promise<BlogArticleRecord> {
  const article = await getBlogArticle(env, idToken, articleId);
  if (!article) throw new BlogImageError('Article not found.', 'NOT_FOUND', 404);
  if (article.status !== 'published') return article;

  const images = await listBlogImagesForArticle(env, idToken, articleId);
  let working = article;
  const driveEnabled = String(env.BLOG_GOOGLE_DRIVE_ENABLED || '').toLowerCase() === 'true';
  const { buildBlogImageDeliveryUrl } = await import('./blogObjectStorage');

  for (const image of images) {
    if (image.status === 'archived' || image.lifecycleStatus === 'rejected') continue;

    // Inline SVG — safe to mark public in metadata (no object store).
    if (image.svgMarkup && !image.driveFileId && !image.r2Key && !image.storagePath) {
      const next = {
        ...image,
        visibility: 'public' as const,
        lifecycleStatus: 'approved' as const,
        source: image.source || ('svg_inline' as const),
        updatedAt: new Date().toISOString(),
      };
      await upsertBlogImage(env, idToken, next);
      const patch = applyImageToArticle(working, next);
      working = await updateBlogArticle(env, idToken, articleId, patch, editorUid);
      continue;
    }

    // Manual / Hosting URLs already on the article — leave as-is.
    if (image.source === 'manual_url' || image.source === 'hosting_static') {
      continue;
    }

    const isPrivateObject = Boolean(
      image.driveFileId
      || image.logicalKey?.startsWith('blog/private/')
      || image.r2Key?.startsWith('blog/private/'),
    );
    if (!isPrivateObject) continue;
    if (image.lifecycleStatus !== 'approved' || !image.approvedAt) {
      continue; // fail closed: unapproved private images are not publicized
    }
    if (!driveEnabled || !image.driveFileId) continue;

    try {
      const { createBlogObjectStorage } = await import('./googleDriveStorage');
      const storage = createBlogObjectStorage(env);
      if (!storage.copyToPublic) continue;
      const copied = await storage.copyToPublic(env, {
        objectId: image.driveFileId,
        articleId,
        imageId: image.id,
        role: image.role,
        contentType: image.contentType || 'image/webp',
      });
      const next = {
        ...image,
        visibility: 'public' as const,
        status: 'ready' as const,
        driveFileId: copied.objectId,
        logicalKey: copied.logicalKey,
        url: buildBlogImageDeliveryUrl(env, image.id),
        updatedAt: new Date().toISOString(),
      };
      await upsertBlogImage(env, idToken, next);
      const patch = applyImageToArticle(working, next);
      working = await updateBlogArticle(env, idToken, articleId, patch, editorUid);
    } catch {
      // Leave private if promote copy fails.
    }
  }

  return working;
}

export { IMAGE_LICENSING_NOTES };
