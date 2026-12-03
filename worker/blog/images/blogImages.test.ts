import { describe, expect, it } from 'vitest';
import { buildStyledPrompt, IMAGE_LICENSING_NOTES, STORYVERSE_EDITORIAL_STYLE } from './editorialStyle';
import {
  assertSafeSvgMarkup,
  assertValidRasterImage,
  detectImageContentType,
  readPngSize,
} from './imageValidation';
import { defaultCraftDiagram, renderEducationalDiagramSvg } from './svgDiagram';
import { convertToWebpIfPossible } from './webpConvert';
import {
  applyBlogImageApproval,
  applyBlogImageRejection,
  applyImageToArticle,
  BlogImageError,
  collectTargets,
} from './blogImageGeneration';
import type { BlogArticleRecord } from '../blogTypes';
import { DEFAULT_BLOG_PROMO } from '../blogTypes';
import type { BlogImageRecord } from './imageTypes';
import { FluxImageProvider } from './FluxImageProvider';

function baseImage(overrides: Partial<BlogImageRecord> = {}): BlogImageRecord {
  return {
    id: 'img-1',
    articleId: 'art-1',
    blockId: null,
    role: 'hero',
    provider: 'disabled',
    model: '',
    prompt: '',
    alt: 'Hero',
    caption: '',
    storagePath: null,
    r2Key: null,
    r2Bucket: null,
    url: '',
    svgMarkup: null,
    contentType: 'image/webp',
    width: 1200,
    height: 675,
    byteSize: 0,
    status: 'ready',
    lifecycleStatus: 'uploaded',
    source: 'ai_generated',
    visibility: 'private',
    approvedAt: null,
    approvedBy: null,
    rejectedAt: null,
    rejectedBy: null,
    rejectionNotes: null,
    version: 1,
    previousImageId: null,
    costUsd: 0,
    costInr: 0,
    retryCount: 0,
    error: null,
    createdAt: '2026-11-29T00:00:00.000Z',
    updatedAt: '2026-11-29T00:00:00.000Z',
    createdBy: 'founder',
    ...overrides,
  };
}

function pngBytes(width = 2, height = 2): Uint8Array {
  // Minimal valid-looking PNG header + IHDR dims (not a full decodeable PNG for browsers,
  // but enough for magic-byte + IHDR size helpers used in unit tests).
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes[16] = (width >>> 24) & 0xff;
  bytes[17] = (width >>> 16) & 0xff;
  bytes[18] = (width >>> 8) & 0xff;
  bytes[19] = width & 0xff;
  bytes[20] = (height >>> 24) & 0xff;
  bytes[21] = (height >>> 16) & 0xff;
  bytes[22] = (height >>> 8) & 0xff;
  bytes[23] = height & 0xff;
  return bytes;
}

function baseArticle(overrides: Partial<BlogArticleRecord> = {}): BlogArticleRecord {
  return {
    id: 'art-1',
    slug: 'craft-test',
    status: 'draft',
    title: 'Forced choices',
    excerpt: 'Plot as decisions.',
    categoryId: 'plot-structure',
    categoryLabel: 'Plot',
    tags: [],
    articleType: 'technique',
    searchIntent: 'informational',
    targetAudience: 'writers',
    primaryKeyword: 'plot structure',
    secondaryKeywords: [],
    relatedFeature: 'outline',
    depth: 'standard',
    authorName: 'Storyverse Editorial',
    authorUid: 'founder',
    readMinutes: 6,
    wordCount: 800,
    accent: '#c4a574',
    blocks: [
      { id: 'h1', type: 'heading', level: 2, text: 'Start' },
      {
        id: 'img-ph',
        type: 'image',
        image: {
          id: 'ph',
          url: '',
          alt: 'Inline craft sketch',
          caption: 'A quiet desk and open notebook',
          role: 'inline',
        },
      },
    ],
    toc: [],
    heroImage: null,
    seo: {
      title: 'Forced choices',
      description: 'Plot as decisions.',
      slug: 'craft-test',
      primaryKeyword: 'plot structure',
      secondaryKeywords: [],
      canonicalUrl: '',
      ogTitle: 'Forced choices',
      ogDescription: 'Plot as decisions.',
      ogImageUrl: '',
      twitterTitle: 'Forced choices',
      twitterDescription: 'Plot as decisions.',
      twitterImageUrl: '',
    },
    promo: DEFAULT_BLOG_PROMO,
    relatedArticleIds: [],
    qualityScore: null,
    qualityNotes: '',
    featured: false,
    publishedAt: null,
    scheduledFor: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    lastEditedBy: 'founder',
    outline: {
      version: 1,
      title: 'Forced choices',
      thesis: 'Plot is costly decisions.',
      audiencePromise: 'Rewrite outlines as choices.',
      sections: [{ heading: 'Start', goal: 'Define desire' }],
      imagePlan: [
        {
          role: 'hero',
          prompt: 'Literary desk at dusk',
          alt: 'Hero desk',
          caption: 'Hero',
        },
        {
          role: 'inline',
          prompt: 'Notebook with ink',
          alt: 'Notebook',
        },
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    ...overrides,
  };
}

describe('editorial style', () => {
  it('applies Storyverse style and bans readable text for hero prompts', () => {
    const prompt = buildStyledPrompt('hero', 'A writer at a desk');
    expect(prompt).toContain(STORYVERSE_EDITORIAL_STYLE.slice(0, 20));
    expect(prompt.toLowerCase()).toContain('no readable text');
    expect(prompt).toContain('A writer at a desk');
  });

  it('documents licensing notes for both providers', () => {
    expect(IMAGE_LICENSING_NOTES.fluxSchnell).toMatch(/Commercial use/i);
    expect(IMAGE_LICENSING_NOTES.geminiImage).toMatch(/Gemini/i);
  });
});

describe('image validation', () => {
  it('detects PNG magic bytes and IHDR size', () => {
    const bytes = pngBytes(1024, 576);
    expect(detectImageContentType(bytes)).toBe('image/png');
    expect(readPngSize(bytes)).toEqual({ width: 1024, height: 576 });
    expect(assertValidRasterImage(bytes).contentType).toBe('image/png');
  });

  it('rejects empty and non-image payloads', () => {
    expect(() => assertValidRasterImage(new Uint8Array())).toThrow(/Empty/);
    expect(() => assertValidRasterImage(new Uint8Array([1, 2, 3, 4]))).toThrow(/magic-byte/);
  });

  it('rejects unsafe SVG diagrams', () => {
    expect(() => assertSafeSvgMarkup('<svg><script>alert(1)</script></svg>')).toThrow(/unsafe/);
    expect(assertSafeSvgMarkup('<svg xmlns="http://www.w3.org/2000/svg"></svg>')).toContain('<svg');
  });
});

describe('svg diagrams', () => {
  it('renders labeled nodes and edges without script tags', () => {
    const svg = renderEducationalDiagramSvg(defaultCraftDiagram('Desire → Consequence'));
    expect(svg).toContain('Desire');
    expect(svg).toContain('Consequence');
    expect(svg).toContain('marker-end');
    expect(svg.toLowerCase()).not.toContain('<script');
  });
});

describe('webp conversion compatibility', () => {
  it('falls back when IMAGES binding is missing', async () => {
    const bytes = pngBytes();
    const result = await convertToWebpIfPossible(undefined, bytes, 1024);
    expect(result.converted).toBe(false);
    expect(result.note).toMatch(/IMAGES binding unavailable/);
    expect(result.bytes).toBe(bytes);
  });

  it('falls back when Images output throws', async () => {
    const bytes = pngBytes();
    const broken = {
      input: () => ({
        transform: () => ({
          output: async () => {
            throw new Error('not supported in local runtime');
          },
        }),
      }),
    };
    const result = await convertToWebpIfPossible(broken as never, bytes, 800);
    expect(result.converted).toBe(false);
    expect(result.note).toMatch(/WebP conversion skipped/);
  });
});

describe('targets + article application', () => {
  it('collects hero, inline, and diagram targets from outline/blocks', () => {
    const targets = collectTargets(baseArticle());
    expect(targets.some((t) => t.role === 'hero')).toBe(true);
    expect(targets.some((t) => t.role === 'inline')).toBe(true);
    expect(targets.some((t) => t.role === 'diagram')).toBe(true);
  });

  it('applies hero URL and diagram svgMarkup into blocks[]', () => {
    const article = baseArticle();
    const hero: BlogImageRecord = {
      id: 'img-hero',
      articleId: article.id,
      blockId: null,
      role: 'hero',
      provider: 'flux',
      model: '@cf/black-forest-labs/flux-1-schnell',
      prompt: 'desk',
      alt: 'Hero desk',
      caption: '',
      storagePath: 'blog/private/art-1/hero.webp',
      url: 'https://example.com/hero.webp',
      svgMarkup: null,
      contentType: 'image/webp',
      width: 1200,
      height: 675,
      byteSize: 12000,
      status: 'ready',
      visibility: 'private',
      version: 1,
      previousImageId: null,
      costUsd: 0.0008,
      costInr: 0.067,
      retryCount: 0,
      error: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      createdBy: 'founder',
    };
    const withHero = applyImageToArticle(article, hero);
    expect(withHero.heroImage?.url).toBe('https://example.com/hero.webp');
    // Draft visibility must not leak into public OG fields.
    expect(withHero.seo?.ogImageUrl).toBeFalsy();

    const diagramSvg = renderEducationalDiagramSvg(defaultCraftDiagram(article.title));
    const diagram: BlogImageRecord = {
      ...hero,
      id: 'img-diagram',
      role: 'diagram',
      provider: 'svg',
      model: 'svg-diagram-v1',
      url: '',
      svgMarkup: diagramSvg,
      contentType: 'image/svg+xml',
      costUsd: 0,
    };
    const withDiagram = applyImageToArticle({ ...article, ...withHero } as BlogArticleRecord, diagram);
    const diagramBlock = (withDiagram.blocks || []).find((b) => b.type === 'diagram');
    expect(diagramBlock?.svgMarkup).toContain('<svg');
  });
});

describe('Spark / zero-spend image disable', () => {
  it('treats zero-spend flags as off and rejects generation', async () => {
    const { isBlogImageGenerationDisabled, generateImagesForArticle } = await import(
      './blogImageGeneration'
    );
    const env = {
      BLOG_IMAGE_PROVIDER: 'disabled',
      BLOG_IMAGE_GENERATION_ENABLED: 'false',
      BLOG_IMAGE_MONTHLY_BUDGET_INR: '0',
      BLOG_R2_UPLOADS_ENABLED: 'false',
    } as never;
    expect(isBlogImageGenerationDisabled(env)).toBe(true);
    expect(
      isBlogImageGenerationDisabled({
        BLOG_IMAGE_PROVIDER: 'gemini',
        BLOG_IMAGE_GENERATION_ENABLED: 'true',
        BLOG_IMAGE_MONTHLY_BUDGET_INR: '100',
      } as never),
    ).toBe(false);
    await expect(
      generateImagesForArticle(env, 'token', 'art-1', { uid: 'founder' }),
    ).rejects.toBeInstanceOf(BlogImageError);
    await expect(
      generateImagesForArticle(env, 'token', 'art-1', { uid: 'founder' }),
    ).rejects.toMatchObject({ status: 503 });
  });
});

describe('image approval / rejection permissions', () => {
  it('approves private Drive as Approved+private without public URL when Drive off', () => {
    const privateImg = baseImage({
      driveFileId: 'drive-file-1',
      logicalKey: 'blog/private/art-1/hero-img-1.webp',
      lifecycleStatus: 'uploaded',
      visibility: 'private',
      url: '',
    });
    const approved = applyBlogImageApproval(privateImg, 'founder', { driveUploadsEnabled: false });
    expect(approved.lifecycleStatus).toBe('approved');
    expect(approved.visibility).toBe('private');
    expect(approved.url).toBe('');
    expect(approved.approvedBy).toBe('founder');
    expect(approved.driveFileId).toBe('drive-file-1');
  });

  it('approves private Drive to public Worker delivery URL when promoted', () => {
    const approved = applyBlogImageApproval(
      baseImage({
        driveFileId: 'drive-private',
        logicalKey: 'blog/private/art-1/hero-img-1.webp',
      }),
      'founder',
      {
        driveUploadsEnabled: true,
        promotedDriveFileId: 'drive-public',
        promotedLogicalKey: 'blog/public/art-1/hero-img-1.webp',
        publicDeliveryUrl: '/api/blog/images/img-1',
      },
    );
    expect(approved.visibility).toBe('public');
    expect(approved.url).toBe('/api/blog/images/img-1');
    expect(approved.driveFileId).toBe('drive-public');
  });

  it('approves manual/hosting/svg as public metadata', () => {
    const manual = applyBlogImageApproval(
      baseImage({
        source: 'hosting_static',
        url: 'https://www.storyverse.co.in/dashboard-image.png',
        driveFileId: null,
      }),
      'founder',
    );
    expect(manual.visibility).toBe('public');
    expect(manual.lifecycleStatus).toBe('approved');

    const svg = applyBlogImageApproval(
      baseImage({
        source: 'svg_inline',
        svgMarkup: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        driveFileId: null,
        contentType: 'image/svg+xml',
      }),
      'founder',
    );
    expect(svg.visibility).toBe('public');
  });

  it('refuses approve on rejected/archived and reject on archived', () => {
    expect(() =>
      applyBlogImageApproval(baseImage({ lifecycleStatus: 'rejected' }), 'founder'),
    ).toThrow(BlogImageError);
    expect(() =>
      applyBlogImageApproval(baseImage({ status: 'archived' }), 'founder'),
    ).toThrow(/archived\/rejected/);
    expect(() =>
      applyBlogImageRejection(baseImage({ status: 'archived' }), 'founder'),
    ).toThrow(/archived/);
  });

  it('reject clears AI/Drive public exposure fields', () => {
    const rejected = applyBlogImageRejection(
      baseImage({
        driveFileId: 'drive-file-1',
        logicalKey: 'blog/private/art-1/hero.webp',
        url: 'https://evil.example/should-clear',
        lifecycleStatus: 'uploaded',
      }),
      'founder',
      'not editorial',
    );
    expect(rejected.lifecycleStatus).toBe('rejected');
    expect(rejected.visibility).toBe('private');
    expect(rejected.url).toBe('');
    expect(rejected.approvedAt).toBeNull();
    expect(rejected.rejectionNotes).toBe('not editorial');
  });
});

describe('FLUX provider adapter', () => {
  it('parses base64 image responses and estimates cost', async () => {
    const png = pngBytes(1024, 576);
    let binary = '';
    for (let i = 0; i < png.length; i += 1) binary += String.fromCharCode(png[i]!);
    const b64 = btoa(binary);
    const provider = new FluxImageProvider({
      run: async () => ({ image: b64 }),
    });
    const result = await provider.generate({
      prompt: 'Quiet parchment study',
      role: 'hero',
      width: 1024,
      height: 576,
    });
    expect(result.provider).toBe('flux');
    expect(result.contentType).toBe('image/png');
    expect(result.costUsd).toBeGreaterThan(0);
    expect(result.bytes.byteLength).toBe(png.byteLength);
  });
});
