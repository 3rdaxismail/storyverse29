import { buildStyledPrompt } from './editorialStyle';
import type { GeneratedImageBytes, ImageGenerateRequest, ImageProvider } from './imageTypes';
import { assertValidRasterImage } from './imageValidation';

/** Optional secondary provider — Gemini Flash Image family (paid tier). */
const GEMINI_IMAGE_MODEL = 'gemini-2.5-flash-image';
/** Rough paid-tier 1K image estimate (USD); actual billed tokens may differ. */
const GEMINI_EST_USD = 0.04;

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export class GeminiImageProvider implements ImageProvider {
  readonly id = 'gemini' as const;
  readonly displayName = 'Gemini Flash Image (optional)';

  constructor(private readonly apiKey: string, private readonly model = GEMINI_IMAGE_MODEL) {}

  async generate(request: ImageGenerateRequest): Promise<GeneratedImageBytes> {
    if (!this.apiKey) throw new Error('GEMINI_API_KEY missing for gemini image provider.');
    const prompt = buildStyledPrompt(request.role === 'diagram' ? 'diagram' : request.role, request.prompt);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          responseModalities: ['TEXT', 'IMAGE'],
        },
      }),
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Gemini image failed (${response.status}): ${text.slice(0, 200)}`);
    }
    const payload = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }> } }>;
    };
    const part = payload.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
    if (!part?.inlineData?.data) throw new Error('Gemini image response missing inline image data.');
    const bytes = base64ToBytes(part.inlineData.data);
    const validated = assertValidRasterImage(bytes, part.inlineData.mimeType);
    return {
      bytes,
      contentType: validated.contentType,
      width: request.width || 1024,
      height: request.height || 576,
      model: this.model,
      provider: 'gemini',
      costUsd: GEMINI_EST_USD,
      rawFormat: validated.contentType,
    };
  }
}
