import { assertSafeSvgMarkup } from './imageValidation';

export interface DiagramSpec {
  title: string;
  nodes: Array<{ id: string; label: string; x: number; y: number }>;
  edges: Array<{ from: string; to: string; label?: string }>;
  footnote?: string;
}

/**
 * Programmatic educational diagrams — precise labels/arrows (not AI raster text).
 */
export function renderEducationalDiagramSvg(spec: DiagramSpec): string {
  const width = 1200;
  const height = 675;
  const nodes = (spec.nodes || []).slice(0, 12);
  const edges = (spec.edges || []).slice(0, 16);
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  const edgeLines = edges.map((edge) => {
    const a = nodeMap.get(edge.from);
    const b = nodeMap.get(edge.to);
    if (!a || !b) return '';
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const label = edge.label
      ? `<text x="${mx}" y="${my - 8}" text-anchor="middle" font-size="18" fill="#5c5346">${escapeXml(edge.label)}</text>`
      : '';
    return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#8a7f6e" stroke-width="2" marker-end="url(#arrow)" />${label}`;
  }).join('');

  const nodeShapes = nodes.map((node) => (
    `<g>
      <rect x="${node.x - 90}" y="${node.y - 28}" width="180" height="56" rx="10" fill="#f4f1ea" stroke="#c4a574" stroke-width="2" />
      <text x="${node.x}" y="${node.y + 6}" text-anchor="middle" font-size="20" font-family="Georgia, serif" fill="#2a2620">${escapeXml(node.label)}</text>
    </g>`
  )).join('');

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(spec.title)}">
  <defs>
    <marker id="arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto" markerUnits="strokeWidth">
      <path d="M0,0 L0,6 L9,3 z" fill="#8a7f6e" />
    </marker>
  </defs>
  <rect width="100%" height="100%" fill="#1a1814" />
  <text x="40" y="48" font-size="28" font-family="Georgia, serif" fill="#f4f1ea">${escapeXml(spec.title)}</text>
  ${edgeLines}
  ${nodeShapes}
  ${spec.footnote ? `<text x="40" y="${height - 28}" font-size="16" fill="#a39a8c">${escapeXml(spec.footnote)}</text>` : ''}
</svg>`;

  return assertSafeSvgMarkup(svg);
}

function escapeXml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Default craft diagram when outline lacks structure. */
export function defaultCraftDiagram(title: string): DiagramSpec {
  return {
    title: title.slice(0, 80) || 'Story craft map',
    nodes: [
      { id: 'a', label: 'Desire', x: 220, y: 320 },
      { id: 'b', label: 'Obstacle', x: 600, y: 200 },
      { id: 'c', label: 'Choice', x: 600, y: 440 },
      { id: 'd', label: 'Consequence', x: 980, y: 320 },
    ],
    edges: [
      { from: 'a', to: 'b', label: 'meets' },
      { from: 'a', to: 'c', label: 'forces' },
      { from: 'b', to: 'd' },
      { from: 'c', to: 'd', label: 'creates' },
    ],
    footnote: 'Storyverse editorial diagram — labels rendered as SVG, not AI text-in-image.',
  };
}
