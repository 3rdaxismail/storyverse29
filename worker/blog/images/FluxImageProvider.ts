import { buildStyledPrompt } from './editorialStyle';
import type { GeneratedImageBytes, ImageGenerateRequest, ImageProvider } from './imageTypes';
import { assertValidRasterImage, readPngSize } from './imageValidation';

/** Cloudflare Workers AI binding shape (subset). */
export interface WorkersAiBinding {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

const FLUX_MODEL = '@cf/black-forest-labs/flux-1-schnell';
/** Approximate CF FLUX.1 schnell cost for a ~1024 tile generation (neurons → USD). */
const FLUX_EST_USD = 0.0008;

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/**
 * FLUX.1 [schnell] via Workers AI.
 * Response formats vary (ArrayBuffer / { image: base64 }).
 */
export class FluxImageProvider implements ImageProvider {
  readonly id = 'flux' as const;
  readonly displayName = 'Cloudflare Workers AI FLUX.1 schnell';

  constructor(private readonly ai: WorkersAiBinding) {}

  async generate(request: ImageGenerateRequest): Promise<GeneratedImageBytes> {
    const prompt = buildStyledPrompt(request.role === 'diagram' ? 'diagram' : request.role, request.prompt);
    const result = await this.ai.run(FLUX_MODEL, {
      prompt,
      steps: 4,
    });

    let bytes: Uint8Array | null = null;
    if (result instanceof ArrayBuffer) {
      bytes = new Uint8Array(result);
    } else if (result && typeof result === 'object') {
      const record = result as Record<string, unknown>;
      if (typeof record.image === 'string') bytes = base64ToBytes(record.image.replace(/^data:image\/\w+;base64,/, ''));
      else if (record.image instanceof ArrayBuffer) bytes = new Uint8Array(record.image);
      else if (ArrayBuffer.isView(record.image)) {
        const view = record.image as ArrayBufferView;
        bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
      }
    }

    if (!bytes) {
      throw new Error('FLUX returned an unrecognized image payload.');
    }

    const validated = assertValidRasterImage(bytes);
    const pngSize = readPngSize(bytes);
    return {
      bytes,
      contentType: validated.contentType,
      width: request.width || pngSize?.width || 1024,
      height: request.height || pngSize?.height || 576,
      model: FLUX_MODEL,
      provider: 'flux',
      costUsd: FLUX_EST_USD,
      rawFormat: validated.contentType,
    };
  }
}
