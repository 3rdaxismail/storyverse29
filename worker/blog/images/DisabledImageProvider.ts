import type { GeneratedImageBytes, ImageGenerateRequest, ImageProvider, BlogImageProviderId } from './imageTypes';
import { BlogImagePolicyError } from './imagePolicy';

/**
 * Provider that never calls FLUX, Gemini, or any paid API.
 * Used whenever generation is disabled or budget is ₹0.
 */
export class DisabledImageProvider implements ImageProvider {
  readonly id: BlogImageProviderId = 'disabled';
  readonly displayName = 'Disabled (zero-spend)';

  async generate(_request: ImageGenerateRequest): Promise<GeneratedImageBytes> {
    throw new BlogImagePolicyError(
      'Image generation provider is disabled. No external image API was called.',
      'BLOG_IMAGE_PROVIDER_DISABLED',
      503,
    );
  }
}
