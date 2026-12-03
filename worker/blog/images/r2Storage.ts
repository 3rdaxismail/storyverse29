/**
 * @deprecated Cloudflare R2 is retired for Storyverse blog images.
 * Use googleDriveStorage.ts / blogObjectStorage.ts instead.
 * This module remains only so legacy imports fail closed with a clear error.
 */
import type { WorkerEnv } from '../../types/WorkerEnv';
import { BlogImagePolicyError } from './imagePolicy';

function retired(): never {
  throw new BlogImagePolicyError(
    'Cloudflare R2 is retired for blog images. Use Google Drive (BLOG_GOOGLE_DRIVE_ENABLED).',
    'BLOG_R2_RETIRED',
    503,
  );
}

export type BlogR2Visibility = 'private' | 'public';

export function buildBlogR2ObjectKey(): string {
  return retired();
}

export function buildBlogR2PublicUrl(_env: WorkerEnv, _key: string, _visibility: BlogR2Visibility): string | null {
  return retired();
}

export function assertPublicUrlSafeForKey(): void {
  return retired();
}

export function assertR2DeleteScopedToArticle(): void {
  return retired();
}

export function validateBlogImagePayload(): never {
  return retired();
}

export class MockBlogR2Storage {
  allowMockWrite = false;
  calls: unknown[] = [];
  objects = new Map<string, Uint8Array>();
  async putObject(): Promise<never> {
    return retired();
  }
  async getObject(): Promise<never> {
    return retired();
  }
  async deleteObject(): Promise<never> {
    return retired();
  }
  reset(): void {
    this.calls = [];
    this.objects.clear();
  }
}

export class WorkerBlogR2Storage {
  async putObject(): Promise<never> {
    return retired();
  }
  async getObject(): Promise<never> {
    return retired();
  }
  async deleteObject(): Promise<never> {
    return retired();
  }
}

export function createBlogR2Storage(_env: WorkerEnv): MockBlogR2Storage {
  return new MockBlogR2Storage();
}

export async function putBlogImageToR2(): Promise<never> {
  return retired();
}
