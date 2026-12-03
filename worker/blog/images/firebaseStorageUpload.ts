/**
 * Firebase Storage upload path — permanently disabled on Spark / R2-forward architecture.
 * Callers must use Hosting/manual URLs or the R2 adapter (`r2Storage.ts`) after founder approval.
 */
import { BlogImagePolicyError } from './imagePolicy';

/**
 * @deprecated Always fails closed. Zero Firebase Storage writes.
 */
export async function uploadBlogImageBytes(_params: {
  env: unknown;
  idToken: string;
  path: string;
  bytes: Uint8Array;
  contentType: string;
}): Promise<{ downloadUrl: string; storagePath: string }> {
  throw new BlogImagePolicyError(
    'Firebase Storage uploads are disabled (Spark + R2-forward path). Use Hosting/manual URLs or future R2 after founder approval.',
    'BLOG_FIREBASE_STORAGE_DISABLED',
    503,
  );
}
