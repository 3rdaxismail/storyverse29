/**
 * WebP conversion via Cloudflare Images binding when available.
 * Falls back to original JPEG/PNG bytes if IMAGES binding is missing or fails
 * (documented Worker runtime compatibility path).
 */
export interface ImagesBinding {
  input(bytes: ArrayBuffer | ReadableStream | Uint8Array): {
    transform(opts: { width?: number; height?: number; fit?: string }): {
      output(opts: { format: string; quality?: number }): Promise<{ response(): Response }>;
    };
    output(opts: { format: string; quality?: number }): Promise<{ response(): Response }>;
  };
}

export async function convertToWebpIfPossible(
  images: ImagesBinding | undefined,
  bytes: Uint8Array,
  width: number,
): Promise<{ bytes: Uint8Array; contentType: string; converted: boolean; note: string }> {
  if (!images) {
    return {
      bytes,
      contentType: '',
      converted: false,
      note: 'IMAGES binding unavailable — storing original raster from provider.',
    };
  }

  try {
    const handle = images.input(bytes);
    const transformed = typeof (handle as { transform?: unknown }).transform === 'function'
      ? handle.transform({ width: Math.min(1600, Math.max(640, width || 1200)), fit: 'scale-down' })
      : handle;
    const out = await transformed.output({ format: 'image/webp', quality: 82 });
    const response = out.response();
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (!buffer.length) throw new Error('Empty WebP output');
    return {
      bytes: buffer,
      contentType: 'image/webp',
      converted: true,
      note: 'Converted to WebP via Cloudflare Images binding.',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'WebP conversion failed';
    return {
      bytes,
      contentType: '',
      converted: false,
      note: `WebP conversion skipped: ${message.slice(0, 160)}`,
    };
  }
}
