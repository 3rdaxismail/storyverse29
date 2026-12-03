/**
 * Public + admin image delivery via Worker (streams from Google Drive).
 * Never exposes private/rejected images on the public route.
 */
import type { WorkerEnv } from '../../types/WorkerEnv';
import { getBlogImage } from './firestoreImages';
import { createBlogObjectStorage } from './googleDriveStorage';
import { BlogImageError } from './blogImageGeneration';
import type { BlogImageRecord } from './imageTypes';

function canServePublicly(image: BlogImageRecord): boolean {
  if (image.status === 'archived') return false;
  if (image.lifecycleStatus === 'rejected') return false;
  if (image.visibility !== 'public') return false;
  if (image.lifecycleStatus !== 'approved' && image.lifecycleStatus !== 'ready') return false;
  return Boolean(image.driveFileId || image.svgMarkup);
}

export async function loadDeliverableImage(
  env: WorkerEnv,
  idToken: string | null,
  imageId: string,
  options: { requirePublic: boolean; articleId?: string },
): Promise<{ image: BlogImageRecord; bytes: Uint8Array; contentType: string }> {
  // Prefer caller admin token (preview). Public route uses delivery secret — never a browser credential.
  const token =
    idToken
    || String(env.BLOG_IMAGE_DELIVERY_ID_TOKEN || env.BLOG_CRON_ID_TOKEN || '').trim();
  if (!token) {
    throw new BlogImageError(
      'Image delivery unavailable (BLOG_IMAGE_DELIVERY_ID_TOKEN not configured).',
      'BLOG_IMAGE_DELIVERY_UNAVAILABLE',
      503,
    );
  }
  const image = await getBlogImage(env, token, imageId);
  if (!image) throw new BlogImageError('Image not found.', 'NOT_FOUND', 404);
  if (options.articleId && image.articleId !== options.articleId) {
    throw new BlogImageError('Image does not belong to this article.', 'BLOG_IMAGE_ARTICLE_MISMATCH', 403);
  }
  if (options.requirePublic && !canServePublicly(image)) {
    throw new BlogImageError('Image is not publicly available.', 'BLOG_IMAGE_NOT_PUBLIC', 403);
  }
  if (!options.requirePublic && image.lifecycleStatus === 'rejected' && !image.driveFileId && !image.svgMarkup) {
    throw new BlogImageError('Image unavailable.', 'BLOG_IMAGE_UNAVAILABLE', 404);
  }

  if (image.svgMarkup) {
    return {
      image,
      bytes: new TextEncoder().encode(image.svgMarkup),
      contentType: 'image/svg+xml',
    };
  }
  if (!image.driveFileId) {
    throw new BlogImageError('Image object missing.', 'BLOG_IMAGE_OBJECT_MISSING', 404);
  }
  if (String(env.BLOG_GOOGLE_DRIVE_ENABLED || '').toLowerCase() !== 'true') {
    throw new BlogImageError(
      'Google Drive is disabled; cannot fetch image bytes.',
      'BLOG_DRIVE_DISABLED',
      503,
    );
  }
  const object = await createBlogObjectStorage(env).getObject(env, image.driveFileId);
  if (!object) throw new BlogImageError('Image object not found in Drive.', 'BLOG_DRIVE_NOT_FOUND', 404);
  return { image, bytes: object.bytes, contentType: object.contentType || image.contentType || 'application/octet-stream' };
}

export function imageBinaryResponse(
  bytes: Uint8Array,
  contentType: string,
  options?: { cacheControl?: string },
): Response {
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': options?.cacheControl || 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
