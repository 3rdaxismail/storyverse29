/**
 * Google Drive object storage for blog images.
 *
 * - Private uploads go into the founder folder (BLOG_GOOGLE_DRIVE_FOLDER_ID).
 * - Auth: OAuth refresh token (personal Gmail) preferred; SA JSON fallback.
 * - Public delivery never uses raw Drive share links — Worker delivery URLs only.
 * - Fail-closed when BLOG_GOOGLE_DRIVE_ENABLED=false.
 */
import type { WorkerEnv } from '../../types/WorkerEnv';
import {
  assertDeleteScopedToArticle,
  buildBlogImageDeliveryUrl,
  buildBlogLogicalKey,
  extensionForContentType,
  type BlogObjectGetResult,
  type BlogObjectPutInput,
  type BlogObjectPutResult,
  type BlogObjectStorage,
} from './blogObjectStorage';
import { getGoogleAccessToken, hasGoogleDriveCredentials } from './googleDriveAuth';
import { assertGoogleDriveEnabled, BlogImagePolicyError } from './imagePolicy';
import { assertSafeSvgMarkup, assertValidRasterImage } from './imageValidation';

const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true';
const DRIVE_FILES = 'https://www.googleapis.com/drive/v3/files';

export function validateBlogImagePayload(bytes: Uint8Array, contentType: string): {
  contentType: string;
  byteSize: number;
} {
  if (contentType === 'image/svg+xml' || contentType.includes('svg')) {
    const text = new TextDecoder().decode(bytes);
    assertSafeSvgMarkup(text);
    if (bytes.byteLength > 200_000) {
      throw new BlogImagePolicyError('SVG exceeds size limit.', 'BLOG_IMAGE_TOO_LARGE', 400);
    }
    return { contentType: 'image/svg+xml', byteSize: bytes.byteLength };
  }
  return assertValidRasterImage(bytes, contentType);
}

function driveFolderId(env: WorkerEnv): string {
  const id = String(env.BLOG_GOOGLE_DRIVE_FOLDER_ID || '').trim();
  if (!id) {
    throw new BlogImagePolicyError(
      'Google Drive folder id missing (BLOG_GOOGLE_DRIVE_FOLDER_ID).',
      'BLOG_DRIVE_FOLDER_MISSING',
      503,
    );
  }
  return id;
}

async function driveFetch(
  env: WorkerEnv,
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const token = await getGoogleAccessToken(env, fetchImpl);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetchImpl(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.headers || {}),
      },
      signal: controller.signal,
    });
    if (response.status === 401) {
      // Force token refresh once.
      const { resetGoogleAccessTokenCacheForTests } = await import('./googleDriveAuth');
      resetGoogleAccessTokenCacheForTests();
      const fresh = await getGoogleAccessToken(env, fetchImpl);
      return fetchImpl(url, {
        ...init,
        headers: {
          Authorization: `Bearer ${fresh}`,
          ...(init.headers || {}),
        },
      });
    }
    if (response.status === 429) {
      throw new BlogImagePolicyError(
        'Google Drive rate limit exceeded. Retry later.',
        'BLOG_DRIVE_RATE_LIMIT',
        429,
      );
    }
    return response;
  } catch (error) {
    if (error instanceof BlogImagePolicyError) throw error;
    throw new BlogImagePolicyError(
      `Google Drive request failed: ${error instanceof Error ? error.message : 'network error'}`,
      'BLOG_DRIVE_REQUEST_FAILED',
      503,
    );
  } finally {
    clearTimeout(timeout);
  }
}

type MockCall = {
  op: 'put' | 'get' | 'delete' | 'copy';
  objectId: string;
  logicalKey: string;
  visibility: 'private' | 'public';
};

/**
 * In-memory Drive mock for unit tests. Never performs network I/O.
 * Still respects BLOG_GOOGLE_DRIVE_ENABLED unless allowMockWrite=true.
 */
export class MockGoogleDriveStorage implements BlogObjectStorage {
  readonly calls: MockCall[] = [];
  readonly objects = new Map<string, { bytes: Uint8Array; contentType: string; logicalKey: string; articleId: string }>();
  allowMockWrite = false;
  private seq = 0;

  async putObject(env: WorkerEnv, input: BlogObjectPutInput): Promise<BlogObjectPutResult> {
    assertGoogleDriveEnabled(env);
    if (!this.allowMockWrite) {
      throw new BlogImagePolicyError(
        'Mock Drive write blocked (allowMockWrite=false).',
        'BLOG_DRIVE_MOCK_WRITE_BLOCKED',
        503,
      );
    }
    const validated = validateBlogImagePayload(input.bytes, input.contentType);
    const extension = input.extension || extensionForContentType(validated.contentType);
    const logicalKey =
      input.logicalKey
      || buildBlogLogicalKey({
        visibility: input.visibility,
        articleId: input.articleId,
        imageId: input.imageId,
        role: input.role,
        extension,
      });
    this.seq += 1;
    const objectId = `drive-mock-${this.seq}`;
    this.objects.set(objectId, {
      bytes: input.bytes,
      contentType: validated.contentType,
      logicalKey,
      articleId: input.articleId,
    });
    this.calls.push({ op: 'put', objectId, logicalKey, visibility: input.visibility });
    return {
      objectId,
      logicalKey,
      contentType: validated.contentType,
      byteSize: validated.byteSize,
      publicDeliveryUrl:
        input.visibility === 'public' ? buildBlogImageDeliveryUrl(env, input.imageId) : null,
      written: true,
      provider: 'google_drive',
    };
  }

  async getObject(env: WorkerEnv, objectId: string): Promise<BlogObjectGetResult | null> {
    assertGoogleDriveEnabled(env);
    const hit = this.objects.get(objectId);
    if (!hit) return null;
    this.calls.push({
      op: 'get',
      objectId,
      logicalKey: hit.logicalKey,
      visibility: hit.logicalKey.includes('/public/') ? 'public' : 'private',
    });
    return { objectId, bytes: hit.bytes, contentType: hit.contentType };
  }

  async deleteObject(
    env: WorkerEnv,
    objectId: string,
    expectedArticleId?: string,
  ): Promise<{ deleted: boolean; objectId: string }> {
    assertGoogleDriveEnabled(env);
    const hit = this.objects.get(objectId);
    if (!hit) return { deleted: false, objectId };
    if (expectedArticleId) {
      try {
        assertDeleteScopedToArticle(hit.logicalKey, expectedArticleId);
      } catch {
        throw new BlogImagePolicyError(
          'Drive delete refused: key is outside the article prefix.',
          'BLOG_DRIVE_DELETE_SCOPE',
          400,
        );
      }
      if (hit.articleId !== expectedArticleId) {
        throw new BlogImagePolicyError(
          'Drive delete refused: article ownership mismatch.',
          'BLOG_DRIVE_DELETE_SCOPE',
          400,
        );
      }
    }
    this.objects.delete(objectId);
    this.calls.push({
      op: 'delete',
      objectId,
      logicalKey: hit.logicalKey,
      visibility: hit.logicalKey.includes('/public/') ? 'public' : 'private',
    });
    return { deleted: true, objectId };
  }

  async copyToPublic(
    env: WorkerEnv,
    input: { objectId: string; articleId: string; imageId: string; role: string; contentType: string },
  ): Promise<BlogObjectPutResult> {
    assertGoogleDriveEnabled(env);
    const hit = this.objects.get(input.objectId);
    if (!hit) {
      throw new BlogImagePolicyError('Drive object not found for promote.', 'BLOG_DRIVE_NOT_FOUND', 404);
    }
    return this.putObject(env, {
      articleId: input.articleId,
      imageId: input.imageId,
      role: input.role,
      visibility: 'public',
      bytes: hit.bytes,
      contentType: input.contentType || hit.contentType,
    });
  }

  reset(): void {
    this.calls.length = 0;
    this.objects.clear();
    this.seq = 0;
  }
}

export class WorkerGoogleDriveStorage implements BlogObjectStorage {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async putObject(env: WorkerEnv, input: BlogObjectPutInput): Promise<BlogObjectPutResult> {
    assertGoogleDriveEnabled(env);
    const folderId = driveFolderId(env);
    const validated = validateBlogImagePayload(input.bytes, input.contentType);
    const extension = input.extension || extensionForContentType(validated.contentType);
    const logicalKey =
      input.logicalKey
      || buildBlogLogicalKey({
        visibility: input.visibility,
        articleId: input.articleId,
        imageId: input.imageId,
        role: input.role,
        extension,
      });
    const name = logicalKey.split('/').pop() || `${input.imageId}.${extension}`;
    const metadata = {
      name,
      parents: [folderId],
      appProperties: {
        storyverseArticleId: input.articleId,
        storyverseImageId: input.imageId,
        storyverseVisibility: input.visibility,
        storyverseLogicalKey: logicalKey,
      },
    };
    const boundary = `storyverse_${crypto.randomUUID().replace(/-/g, '')}`;
    const metaPart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`;
    const fileHeader = `--${boundary}\r\nContent-Type: ${validated.contentType}\r\n\r\n`;
    const footer = `\r\n--${boundary}--`;
    const metaBytes = new TextEncoder().encode(metaPart + fileHeader);
    const footBytes = new TextEncoder().encode(footer);
    const body = new Uint8Array(metaBytes.byteLength + input.bytes.byteLength + footBytes.byteLength);
    body.set(metaBytes, 0);
    body.set(input.bytes, metaBytes.byteLength);
    body.set(footBytes, metaBytes.byteLength + input.bytes.byteLength);

    const response = await driveFetch(
      env,
      DRIVE_UPLOAD,
      {
        method: 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body,
      },
      this.fetchImpl,
    );
    if (!response.ok) {
      throw new BlogImagePolicyError(
        `Google Drive upload failed (HTTP ${response.status}).`,
        'BLOG_DRIVE_UPLOAD_FAILED',
        502,
      );
    }
    const json = (await response.json()) as { id?: string };
    if (!json.id) {
      throw new BlogImagePolicyError(
        'Google Drive upload response missing file id.',
        'BLOG_DRIVE_UPLOAD_FAILED',
        502,
      );
    }
    return {
      objectId: json.id,
      logicalKey,
      contentType: validated.contentType,
      byteSize: validated.byteSize,
      publicDeliveryUrl:
        input.visibility === 'public' ? buildBlogImageDeliveryUrl(env, input.imageId) : null,
      written: true,
      provider: 'google_drive',
    };
  }

  async getObject(env: WorkerEnv, objectId: string): Promise<BlogObjectGetResult | null> {
    assertGoogleDriveEnabled(env);
    const safeId = encodeURIComponent(objectId);
    const metaRes = await driveFetch(
      env,
      `${DRIVE_FILES}/${safeId}?fields=id,mimeType,appProperties&supportsAllDrives=true`,
      { method: 'GET' },
      this.fetchImpl,
    );
    if (metaRes.status === 404) return null;
    if (!metaRes.ok) {
      throw new BlogImagePolicyError(
        `Google Drive metadata failed (HTTP ${metaRes.status}).`,
        'BLOG_DRIVE_DOWNLOAD_FAILED',
        502,
      );
    }
    const meta = (await metaRes.json()) as { mimeType?: string };
    const mediaRes = await driveFetch(
      env,
      `${DRIVE_FILES}/${safeId}?alt=media&supportsAllDrives=true`,
      { method: 'GET' },
      this.fetchImpl,
    );
    if (mediaRes.status === 404) return null;
    if (!mediaRes.ok) {
      throw new BlogImagePolicyError(
        `Google Drive download failed (HTTP ${mediaRes.status}).`,
        'BLOG_DRIVE_DOWNLOAD_FAILED',
        502,
      );
    }
    const buffer = await mediaRes.arrayBuffer();
    return {
      objectId,
      bytes: new Uint8Array(buffer),
      contentType: meta.mimeType || 'application/octet-stream',
    };
  }

  async deleteObject(
    env: WorkerEnv,
    objectId: string,
    expectedArticleId?: string,
  ): Promise<{ deleted: boolean; objectId: string }> {
    assertGoogleDriveEnabled(env);
    if (expectedArticleId) {
      const metaRes = await driveFetch(
        env,
        `${DRIVE_FILES}/${encodeURIComponent(objectId)}?fields=appProperties&supportsAllDrives=true`,
        { method: 'GET' },
        this.fetchImpl,
      );
      if (metaRes.ok) {
        const meta = (await metaRes.json()) as {
          appProperties?: { storyverseArticleId?: string; storyverseLogicalKey?: string };
        };
        const article = meta.appProperties?.storyverseArticleId;
        const logicalKey = meta.appProperties?.storyverseLogicalKey || '';
        if (article && article !== expectedArticleId) {
          throw new BlogImagePolicyError(
            'Drive delete refused: article ownership mismatch.',
            'BLOG_DRIVE_DELETE_SCOPE',
            400,
          );
        }
        if (logicalKey) assertDeleteScopedToArticle(logicalKey, expectedArticleId);
      }
    }
    const response = await driveFetch(
      env,
      `${DRIVE_FILES}/${encodeURIComponent(objectId)}?supportsAllDrives=true`,
      { method: 'DELETE' },
      this.fetchImpl,
    );
    if (response.status === 404) return { deleted: false, objectId };
    if (!response.ok) {
      throw new BlogImagePolicyError(
        `Google Drive delete failed (HTTP ${response.status}).`,
        'BLOG_DRIVE_DELETE_FAILED',
        502,
      );
    }
    return { deleted: true, objectId };
  }

  async copyToPublic(
    env: WorkerEnv,
    input: { objectId: string; articleId: string; imageId: string; role: string; contentType: string },
  ): Promise<BlogObjectPutResult> {
    const existing = await this.getObject(env, input.objectId);
    if (!existing) {
      throw new BlogImagePolicyError('Drive object not found for promote.', 'BLOG_DRIVE_NOT_FOUND', 404);
    }
    return this.putObject(env, {
      articleId: input.articleId,
      imageId: input.imageId,
      role: input.role,
      visibility: 'public',
      bytes: existing.bytes,
      contentType: input.contentType || existing.contentType,
    });
  }
}

export function createBlogObjectStorage(env: WorkerEnv): BlogObjectStorage {
  // Live Drive when OAuth or SA credentials + folder id are present; otherwise mock (still fail-closed).
  if (hasGoogleDriveCredentials(env) && String(env.BLOG_GOOGLE_DRIVE_FOLDER_ID || '').trim()) {
    return new WorkerGoogleDriveStorage();
  }
  return new MockGoogleDriveStorage();
}

export async function putBlogImageToDrive(
  env: WorkerEnv,
  input: BlogObjectPutInput,
  storage: BlogObjectStorage = createBlogObjectStorage(env),
): Promise<BlogObjectPutResult> {
  return storage.putObject(env, input);
}
