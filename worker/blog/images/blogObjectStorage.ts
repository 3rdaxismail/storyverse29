/**
 * Neutral blog image object-storage contract.
 * Primary implementation: Google Drive (see googleDriveStorage.ts).
 * Cloudflare R2 is retired for the blog image path (no runtime dependency).
 */
import type { WorkerEnv } from '../../types/WorkerEnv';

export type BlogObjectVisibility = 'private' | 'public';

export type BlogObjectPutInput = {
  articleId: string;
  imageId: string;
  role: string;
  visibility: BlogObjectVisibility;
  bytes: Uint8Array;
  contentType: string;
  extension?: string;
  /** Optional logical path hint (Drive appProperties). */
  logicalKey?: string;
};

export type BlogObjectPutResult = {
  /** Stable object id (Drive file id). */
  objectId: string;
  /** Logical key for ops (article-scoped path). */
  logicalKey: string;
  contentType: string;
  byteSize: number;
  /**
   * Public delivery URL when visibility=public — always a Worker-controlled URL,
   * never a raw Drive “anyone with the link” share URL.
   */
  publicDeliveryUrl: string | null;
  written: boolean;
  provider: 'google_drive';
};

export type BlogObjectGetResult = {
  objectId: string;
  bytes: Uint8Array;
  contentType: string;
};

export interface BlogObjectStorage {
  putObject(env: WorkerEnv, input: BlogObjectPutInput): Promise<BlogObjectPutResult>;
  getObject(env: WorkerEnv, objectId: string): Promise<BlogObjectGetResult | null>;
  deleteObject(
    env: WorkerEnv,
    objectId: string,
    expectedArticleId?: string,
  ): Promise<{ deleted: boolean; objectId: string }>;
  copyToPublic?(
    env: WorkerEnv,
    input: { objectId: string; articleId: string; imageId: string; role: string; contentType: string },
  ): Promise<BlogObjectPutResult>;
}

export function buildBlogLogicalKey(input: {
  visibility: BlogObjectVisibility;
  articleId: string;
  imageId: string;
  role: string;
  extension: string;
}): string {
  const articleId = sanitizePathSegment(input.articleId);
  const imageId = sanitizePathSegment(input.imageId);
  const role = sanitizePathSegment(input.role || 'image');
  const ext = sanitizeExtension(input.extension);
  return `blog/${input.visibility}/${articleId}/${role}-${imageId}.${ext}`;
}

export function sanitizePathSegment(value: string): string {
  return (
    String(value || '')
      .trim()
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'x'
  );
}

function sanitizeExtension(ext: string): string {
  const e = String(ext || 'bin')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (['webp', 'png', 'jpg', 'jpeg', 'svg'].includes(e)) {
    return e === 'jpeg' ? 'jpg' : e;
  }
  return 'bin';
}

export function extensionForContentType(contentType: string): string {
  if (contentType === 'image/webp') return 'webp';
  if (contentType === 'image/png') return 'png';
  if (contentType === 'image/svg+xml') return 'svg';
  if (contentType === 'image/jpeg' || contentType === 'image/jpg') return 'jpg';
  return 'bin';
}

/** Worker-controlled public delivery URL (not a Drive share link). */
export function buildBlogImageDeliveryUrl(env: WorkerEnv, imageId: string): string {
  const base = String(env.BLOG_IMAGE_PUBLIC_BASE_URL || '')
    .trim()
    .replace(/\/$/, '');
  if (base) return `${base}/${encodeURIComponent(imageId)}`;
  // Default: Worker public route on workers.dev / configured host.
  return `/api/blog/images/${encodeURIComponent(imageId)}`;
}

export function isPrivateLogicalKey(key: string | null | undefined): boolean {
  return Boolean(key && String(key).startsWith('blog/private/'));
}

export function isPublicLogicalKey(key: string | null | undefined): boolean {
  return Boolean(key && String(key).startsWith('blog/public/'));
}

export function assertDeleteScopedToArticle(logicalKey: string, articleId: string): void {
  const safeArticle = sanitizePathSegment(articleId);
  const privatePrefix = `blog/private/${safeArticle}/`;
  const publicPrefix = `blog/public/${safeArticle}/`;
  if (!logicalKey.startsWith(privatePrefix) && !logicalKey.startsWith(publicPrefix)) {
    throw new Error('Object delete refused: key is outside the article prefix.');
  }
}
