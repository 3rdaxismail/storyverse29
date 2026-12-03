import { describe, expect, it, beforeEach } from 'vitest';
import {
  assertImageSpendAllowed,
  assertNoDuplicatePendingTarget,
  assertGoogleDriveEnabled,
  assertR2UploadAllowed,
  beginArticleImageJob,
  endArticleImageJob,
  getBlogImageMonthlyBudgetInr,
  isBlogImageGenerationEnabled,
  isBlogImageGenerationDisabled,
  isBlogGoogleDriveEnabled,
  maxImageRetries,
  resetArticleImageJobsForTests,
  BlogImagePolicyError,
} from './imagePolicy';
import {
  MockGoogleDriveStorage,
  putBlogImageToDrive,
  validateBlogImagePayload,
} from './googleDriveStorage';
import {
  buildBlogLogicalKey,
  buildBlogImageDeliveryUrl,
  isPrivateLogicalKey,
} from './blogObjectStorage';
import { DisabledImageProvider } from './DisabledImageProvider';
import { uploadBlogImageBytes } from './firebaseStorageUpload';
import { generateImagesForArticle } from './blogImageGeneration';
import {
  createGoogleJwtAssertion,
  getGoogleAccessToken,
  getGoogleDriveAuthMode,
  getGoogleOAuthClientFromEnv,
  hasGoogleDriveCredentials,
  parseGoogleServiceAccountJson,
  resetGoogleAccessTokenCacheForTests,
} from './googleDriveAuth';
import { createBlogObjectStorage } from './googleDriveStorage';
import { estimateFluxImageCostInr, estimateImageCostInrForProvider } from './imageBudget';
import type { BlogImageRecord } from './imageTypes';
import type { WorkerEnv } from '../../types/WorkerEnv';

const disabledEnv = {
  BLOG_IMAGE_PROVIDER: 'disabled',
  BLOG_IMAGE_GENERATION_ENABLED: 'false',
  BLOG_IMAGE_MONTHLY_BUDGET_INR: '100',
  BLOG_GOOGLE_DRIVE_ENABLED: 'false',
} as WorkerEnv;

function pngFixture(): Uint8Array {
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
    0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
    0x54, 0x08, 0xd7, 0x63, 0xf8, 0xff, 0xff, 0x3f,
    0x00, 0x05, 0xfe, 0x02, 0xfe, 0xdc, 0xcc, 0x59,
    0xe7, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
    0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
}

describe('blog image policy (Drive era)', () => {
  beforeEach(() => {
    resetArticleImageJobsForTests();
    resetGoogleAccessTokenCacheForTests();
  });

  it('keeps generation disabled with ₹100 budget cap configured', () => {
    expect(isBlogImageGenerationEnabled(disabledEnv)).toBe(false);
    expect(isBlogImageGenerationDisabled(disabledEnv)).toBe(true);
    expect(getBlogImageMonthlyBudgetInr(disabledEnv)).toBe(100);
    expect(isBlogGoogleDriveEnabled(disabledEnv)).toBe(false);
  });

  it('fail-closes spend when generation is disabled', () => {
    expect(() => assertImageSpendAllowed(disabledEnv, 1)).toThrow(BlogImagePolicyError);
    try {
      assertImageSpendAllowed(disabledEnv, 1);
    } catch (error) {
      expect(error).toMatchObject({ code: 'BLOG_IMAGE_GENERATION_DISABLED' });
    }
  });

  it('fail-closes spend when enabled but would exceed budget', () => {
    const env = {
      ...disabledEnv,
      BLOG_IMAGE_GENERATION_ENABLED: 'true',
      BLOG_IMAGE_PROVIDER: 'flux',
      BLOG_IMAGE_MONTHLY_BUDGET_INR: '100',
    } as WorkerEnv;
    expect(() => assertImageSpendAllowed(env, 5, { monthKey: '2026-11', spentInr: 95 })).not.toThrow();
    expect(() => assertImageSpendAllowed(env, 5, { monthKey: '2026-11', spentInr: 96 })).toThrow(
      /exceed monthly budget/,
    );
  });

  it('blocks Drive uploads while flag is false', async () => {
    expect(() => assertGoogleDriveEnabled(disabledEnv)).toThrowError(/Google Drive image storage is disabled/);
    const mock = new MockGoogleDriveStorage();
    await expect(
      putBlogImageToDrive(
        disabledEnv,
        {
          articleId: 'a1',
          imageId: 'i1',
          role: 'hero',
          visibility: 'private',
          bytes: pngFixture(),
          contentType: 'image/png',
        },
        mock,
      ),
    ).rejects.toMatchObject({ code: 'BLOG_DRIVE_DISABLED' });
    expect(mock.calls).toHaveLength(0);
  });

  it('mock Drive writes when enabled + allowMockWrite', async () => {
    const env = { ...disabledEnv, BLOG_GOOGLE_DRIVE_ENABLED: 'true' } as WorkerEnv;
    const mock = new MockGoogleDriveStorage();
    mock.allowMockWrite = true;
    const result = await putBlogImageToDrive(
      env,
      {
        articleId: 'art-1',
        imageId: 'img-9',
        role: 'hero',
        visibility: 'private',
        bytes: pngFixture(),
        contentType: 'image/png',
      },
      mock,
    );
    expect(result.provider).toBe('google_drive');
    expect(result.logicalKey).toBe('blog/private/art-1/hero-img-9.png');
    expect(result.publicDeliveryUrl).toBeNull();
    expect(isPrivateLogicalKey(result.logicalKey)).toBe(true);
  });

  it('scopes deletes to article and refuses cross-article', async () => {
    const env = { ...disabledEnv, BLOG_GOOGLE_DRIVE_ENABLED: 'true' } as WorkerEnv;
    const mock = new MockGoogleDriveStorage();
    mock.allowMockWrite = true;
    const put = await mock.putObject(env, {
      articleId: 'art-1',
      imageId: 'img-9',
      role: 'hero',
      visibility: 'private',
      bytes: pngFixture(),
      contentType: 'image/png',
    });
    await expect(mock.deleteObject(env, put.objectId, 'other-article')).rejects.toMatchObject({
      code: 'BLOG_DRIVE_DELETE_SCOPE',
    });
  });

  it('builds Worker delivery URLs (never raw Drive share links)', () => {
    expect(buildBlogImageDeliveryUrl({} as WorkerEnv, 'img-1')).toBe('/api/blog/images/img-1');
    expect(
      buildBlogImageDeliveryUrl(
        { BLOG_IMAGE_PUBLIC_BASE_URL: 'https://worker.example/api/blog/images' } as WorkerEnv,
        'img-1',
      ),
    ).toBe('https://worker.example/api/blog/images/img-1');
    expect(buildBlogLogicalKey({
      visibility: 'public',
      articleId: 'a',
      imageId: 'i',
      role: 'hero',
      extension: 'webp',
    })).toBe('blog/public/a/hero-i.webp');
  });

  it('validates raster payloads and rejects empty', () => {
    expect(() => validateBlogImagePayload(new Uint8Array(), 'image/png')).toThrow();
    expect(validateBlogImagePayload(pngFixture(), 'image/png').contentType).toBe('image/png');
  });

  it('DisabledImageProvider never returns bytes', async () => {
    const provider = new DisabledImageProvider();
    await expect(provider.generate({ prompt: 'x', role: 'hero' })).rejects.toMatchObject({
      code: 'BLOG_IMAGE_PROVIDER_DISABLED',
    });
  });

  it('Firebase Storage and R2 helpers fail closed', async () => {
    await expect(
      uploadBlogImageBytes({
        env: disabledEnv,
        idToken: 't',
        path: 'blog/private/x.png',
        bytes: pngFixture(),
        contentType: 'image/png',
      }),
    ).rejects.toMatchObject({ code: 'BLOG_FIREBASE_STORAGE_DISABLED' });
    expect(() => assertR2UploadAllowed(disabledEnv)).toThrow(/Google Drive|R2/);
  });

  it('generateImagesForArticle rejects without calling providers', async () => {
    await expect(
      generateImagesForArticle(disabledEnv, 'token', 'art-1', { uid: 'u1' }),
    ).rejects.toMatchObject({ status: 503 });
  });

  it('blocks concurrent article jobs and duplicate pending targets', () => {
    beginArticleImageJob('art-lock');
    expect(() => beginArticleImageJob('art-lock')).toThrow(/Concurrent/);
    endArticleImageJob('art-lock');
    const existing = [
      {
        id: 'img-1',
        role: 'hero',
        alt: 'Desk',
        status: 'pending',
        lifecycleStatus: 'pending_generation',
      },
    ] as BlogImageRecord[];
    expect(() => assertNoDuplicatePendingTarget(existing, 'hero', 'Desk')).toThrow(/Duplicate/);
  });

  it('maxImageRetries is 0 while generation disabled', () => {
    expect(maxImageRetries(disabledEnv)).toBe(0);
  });

  it('parses service-account JSON and builds JWT assertion shape', async () => {
    // Minimal RSA key for structural tests is heavy; validate parser errors instead.
    expect(() => parseGoogleServiceAccountJson('{')).toThrow(/invalid/i);
    expect(() => parseGoogleServiceAccountJson('{"client_email":"a@b.c"}')).toThrow(/missing/);
    expect(estimateFluxImageCostInr()).toBeGreaterThan(0);
    expect(estimateImageCostInrForProvider('flux')).toBeGreaterThan(0);
    expect(estimateImageCostInrForProvider('gemini')).toBeGreaterThan(0);
  });

  it('createGoogleJwtAssertion produces three JWT segments', async () => {
    const pair = (await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    )) as CryptoKeyPair;
    const pkcs8 = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
    const bytes = new Uint8Array(pkcs8 as ArrayBuffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i += 1) binary += String.fromCharCode(bytes[i]!);
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----`;
    const jwt = await createGoogleJwtAssertion({
      client_email: 'sa@test.iam.gserviceaccount.com',
      private_key: pem,
    });
    expect(jwt.split('.')).toHaveLength(3);
  });

  it('prefers OAuth credentials for personal Drive and refreshes access tokens', async () => {
    expect(getGoogleOAuthClientFromEnv(disabledEnv)).toBeNull();
    expect(hasGoogleDriveCredentials(disabledEnv)).toBe(false);
    expect(getGoogleDriveAuthMode(disabledEnv)).toBe('none');

    expect(() =>
      getGoogleOAuthClientFromEnv({
        ...disabledEnv,
        GOOGLE_DRIVE_CLIENT_ID: 'id.apps.googleusercontent.com',
      } as WorkerEnv),
    ).toThrow(/partially configured/i);

    const oauthEnv = {
      ...disabledEnv,
      BLOG_GOOGLE_DRIVE_ENABLED: 'true',
      BLOG_GOOGLE_DRIVE_FOLDER_ID: 'folder-xyz',
      GOOGLE_DRIVE_CLIENT_ID: 'id.apps.googleusercontent.com',
      GOOGLE_DRIVE_CLIENT_SECRET: 'secret',
      GOOGLE_DRIVE_REFRESH_TOKEN: 'refresh',
    } as WorkerEnv;
    expect(getGoogleDriveAuthMode(oauthEnv)).toBe('oauth');
    expect(hasGoogleDriveCredentials(oauthEnv)).toBe(true);
    expect(createBlogObjectStorage(oauthEnv).constructor.name).toBe('WorkerGoogleDriveStorage');

    const fetchImpl = (async () =>
      new Response(JSON.stringify({ access_token: 'ya29.test', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch;
    const token = await getGoogleAccessToken(oauthEnv, fetchImpl);
    expect(token).toBe('ya29.test');
  });
});
