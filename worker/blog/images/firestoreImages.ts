import type { WorkerEnv } from '../../types/WorkerEnv';
import type { BlogImageRecord } from './imageTypes';

const FIRESTORE_BASE = 'https://firestore.googleapis.com/v1';

function projectId(env: WorkerEnv): string {
  return (env.FIREBASE_PROJECT_ID || 'storyverse-830fc').trim();
}

function imagesCollection(env: WorkerEnv): string {
  return `${FIRESTORE_BASE}/projects/${projectId(env)}/databases/(default)/documents/blogImages`;
}

function imagePath(env: WorkerEnv, id: string): string {
  return `${imagesCollection(env)}/${encodeURIComponent(id)}`;
}

async function fsFetch(url: string, idToken: string, init?: RequestInit): Promise<Response> {
  return fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
}

function encodeValue(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
  if (typeof value === 'object') {
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      fields[k] = encodeValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

function encodeDocument(data: Record<string, unknown>): { fields: Record<string, unknown> } {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    fields[key] = encodeValue(value);
  }
  return { fields };
}

function decodeValue(value: unknown): unknown {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if ('stringValue' in record) return String(record.stringValue ?? '');
  if ('integerValue' in record) return Number(record.integerValue);
  if ('doubleValue' in record) return Number(record.doubleValue);
  if ('booleanValue' in record) return Boolean(record.booleanValue);
  if ('nullValue' in record) return null;
  if ('mapValue' in record) {
    const fields = ((record.mapValue as { fields?: Record<string, unknown> })?.fields) || {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) out[k] = decodeValue(v);
    return out;
  }
  if ('arrayValue' in record) {
    return (((record.arrayValue as { values?: unknown[] })?.values) || []).map(decodeValue);
  }
  return null;
}

function decodeFields(fields?: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = decodeValue(v);
  return out;
}

function mapImage(id: string, data: Record<string, unknown>): BlogImageRecord {
  return {
    id,
    articleId: String(data.articleId || ''),
    blockId: data.blockId ? String(data.blockId) : null,
    role: (data.role as BlogImageRecord['role']) || 'inline',
    provider: (data.provider as BlogImageRecord['provider']) || 'disabled',
    model: String(data.model || ''),
    prompt: String(data.prompt || ''),
    alt: String(data.alt || ''),
    caption: String(data.caption || ''),
    storagePath: data.storagePath ? String(data.storagePath) : null,
    r2Key: data.r2Key ? String(data.r2Key) : null,
    r2Bucket: data.r2Bucket ? String(data.r2Bucket) : null,
    driveFileId: data.driveFileId ? String(data.driveFileId) : null,
    logicalKey: data.logicalKey ? String(data.logicalKey) : null,
    driveFolderId: data.driveFolderId ? String(data.driveFolderId) : null,
    url: String(data.url || ''),
    svgMarkup: data.svgMarkup ? String(data.svgMarkup) : null,
    contentType: String(data.contentType || ''),
    width: Number(data.width) || 0,
    height: Number(data.height) || 0,
    byteSize: Number(data.byteSize) || 0,
    status: (data.status as BlogImageRecord['status']) || 'pending',
    lifecycleStatus: (data.lifecycleStatus as BlogImageRecord['lifecycleStatus']) || null,
    source: (data.source as BlogImageRecord['source']) || null,
    visibility: (data.visibility as BlogImageRecord['visibility']) || 'private',
    approvedAt: data.approvedAt ? String(data.approvedAt) : null,
    approvedBy: data.approvedBy ? String(data.approvedBy) : null,
    rejectedAt: data.rejectedAt ? String(data.rejectedAt) : null,
    rejectedBy: data.rejectedBy ? String(data.rejectedBy) : null,
    rejectionNotes: data.rejectionNotes ? String(data.rejectionNotes) : null,
    version: Number(data.version) || 1,
    previousImageId: data.previousImageId ? String(data.previousImageId) : null,
    costUsd: Number(data.costUsd) || 0,
    costInr: Number(data.costInr) || 0,
    retryCount: Number(data.retryCount) || 0,
    error: data.error ? String(data.error) : null,
    createdAt: String(data.createdAt || ''),
    updatedAt: String(data.updatedAt || ''),
    createdBy: String(data.createdBy || ''),
  };
}

export async function listBlogImagesForArticle(
  env: WorkerEnv,
  idToken: string,
  articleId: string,
): Promise<BlogImageRecord[]> {
  const url = `${FIRESTORE_BASE}/projects/${projectId(env)}/databases/(default)/documents:runQuery`;
  const response = await fsFetch(url, idToken, {
    method: 'POST',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'blogImages' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'articleId' },
            op: 'EQUAL',
            value: { stringValue: articleId },
          },
        },
        limit: 100,
      },
    }),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Failed to list blog images (${response.status}): ${text.slice(0, 160)}`);
  }
  const rows = (await response.json()) as Array<{ document?: { name?: string; fields?: Record<string, unknown> } }>;
  return rows
    .filter((row) => row.document?.name)
    .map((row) => {
      const id = (row.document?.name || '').split('/').pop() || '';
      return mapImage(id, decodeFields(row.document?.fields));
    })
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export async function getBlogImage(
  env: WorkerEnv,
  idToken: string,
  id: string,
): Promise<BlogImageRecord | null> {
  const response = await fsFetch(imagePath(env, id), idToken, { method: 'GET' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Failed to load image (${response.status})`);
  const doc = (await response.json()) as { name?: string; fields?: Record<string, unknown> };
  const idFromName = (doc.name || '').split('/').pop() || id;
  return mapImage(idFromName, decodeFields(doc.fields));
}

export async function upsertBlogImage(
  env: WorkerEnv,
  idToken: string,
  image: BlogImageRecord,
): Promise<BlogImageRecord> {
  const { id, ...rest } = image;
  const body = encodeDocument(rest as unknown as Record<string, unknown>);
  const existing = await fsFetch(imagePath(env, id), idToken, { method: 'GET' });
  const response = existing.ok
    ? await fsFetch(
      `${imagePath(env, id)}?${Object.keys(body.fields).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&')}`,
      idToken,
      { method: 'PATCH', body: JSON.stringify(body) },
    )
    : await fsFetch(`${imagesCollection(env)}?documentId=${encodeURIComponent(id)}`, idToken, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Failed to save blog image (${response.status}): ${text.slice(0, 200)}`);
  }
  return image;
}
