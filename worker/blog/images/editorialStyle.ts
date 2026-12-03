/**
 * Storyverse editorial illustration style — applied to all AI image prompts.
 * Keep AI images free of embedded typography; diagrams use programmatic SVG.
 */
export const STORYVERSE_EDITORIAL_STYLE = [
  'Storyverse editorial illustration style:',
  'muted warm neutrals with soft parchment and charcoal tones,',
  'literary atmosphere, gentle directional light, shallow depth,',
  'painterly but clean, no photoreal faces of celebrities,',
  'no logos, no watermarks, no UI chrome, no readable text or lettering in the image,',
  'composition suitable for a writing-education magazine,',
  '16:9 framing unless noted otherwise.',
].join(' ');

export const IMAGE_LICENSING_NOTES = {
  fluxSchnell: [
    'Cloudflare Workers AI hosts @cf/black-forest-labs/flux-1-schnell.',
    'Commercial use of generated outputs is governed by Cloudflare Workers AI Terms of Service',
    'and Black Forest Labs FLUX.1 [schnell] license (Apache-2.0 for model weights; hosted inference follows CF terms).',
    'Founder must confirm current CF + BFL terms before production publishing of generated art.',
  ].join(' '),
  geminiImage: [
    'Gemini image models (e.g. Flash Image / Lite) are governed by Google Gemini API Terms.',
    'Paid-tier usage required for production image output in many regions.',
    'Founder must confirm Google AI commercial-use terms before enabling gemini provider in production.',
  ].join(' '),
};

export function buildStyledPrompt(role: 'hero' | 'inline' | 'diagram', subjectPrompt: string): string {
  const roleHint = role === 'hero'
    ? 'Wide editorial hero illustration, atmospheric, inviting, no text.'
    : role === 'diagram'
      ? 'Visual concept reference only; final diagram will be drawn as SVG with precise labels.'
      : 'In-article contextual illustration supporting a writing craft section, no text.';
  return `${STORYVERSE_EDITORIAL_STYLE} ${roleHint} Subject: ${String(subjectPrompt || '').slice(0, 1200)}`;
}
