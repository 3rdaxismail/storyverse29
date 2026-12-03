const MAX_BYTES = 5 * 1024 * 1024;

export function detectImageContentType(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  // PNG
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // WEBP (RIFF....WEBP)
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

export function assertValidRasterImage(bytes: Uint8Array, claimedType?: string): {
  contentType: string;
  byteSize: number;
} {
  if (!bytes?.length) throw new Error('Empty image payload.');
  if (bytes.byteLength > MAX_BYTES) throw new Error('Image exceeds 5MB limit.');
  const detected = detectImageContentType(bytes);
  if (!detected) throw new Error('Image failed magic-byte validation (expected PNG/JPEG/WebP).');
  if (claimedType && claimedType !== detected && !(claimedType === 'image/jpg' && detected === 'image/jpeg')) {
    // Prefer detected type; soft mismatch is OK if claimed is generic
    if (!claimedType.startsWith('image/')) {
      throw new Error(`Invalid claimed content type: ${claimedType}`);
    }
  }
  return { contentType: detected, byteSize: bytes.byteLength };
}

export function assertSafeSvgMarkup(svg: string): string {
  const trimmed = String(svg || '').trim();
  if (!trimmed.startsWith('<svg') && !trimmed.startsWith('<?xml')) {
    throw new Error('Diagram must be SVG markup.');
  }
  if (trimmed.length > 200_000) throw new Error('SVG diagram too large.');
  const lowered = trimmed.toLowerCase();
  if (lowered.includes('<script') || lowered.includes('onload=') || lowered.includes('javascript:')) {
    throw new Error('SVG rejected: unsafe content.');
  }
  return trimmed;
}

/** Rough PNG IHDR width/height when available; else fallbacks. */
export function readPngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (detectImageContentType(bytes) !== 'image/png' || bytes.length < 24) return null;
  const width = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19];
  const height = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23];
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return { width, height };
}
