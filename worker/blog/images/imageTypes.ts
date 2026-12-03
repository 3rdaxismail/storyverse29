export type BlogImageRole = 'hero' | 'inline' | 'diagram';
/** Includes disabled for zero-spend fail-closed provider. */
export type BlogImageProviderId = 'flux' | 'gemini' | 'svg' | 'disabled' | 'manual' | 'r2' | 'drive';
export type BlogImageVisibility = 'private' | 'public';
/** Legacy pipeline statuses (kept for Firestore compat). */
export type BlogImageStatus = 'pending' | 'ready' | 'failed' | 'archived';
/**
 * Extended lifecycle:
 * pending_generation → generated → uploaded → approved → ready
 * or rejected / failed / archived at any gate.
 * Display mapping: Draft / Private / Approved / Public / Rejected.
 */
export type BlogImageLifecycleStatus =
  | 'pending_generation'
  | 'generated'
  | 'uploaded'
  | 'approved'
  | 'rejected'
  | 'ready'
  | 'failed'
  | 'archived';

export type BlogImageSource =
  | 'manual_url'
  | 'hosting_static'
  | 'ai_generated'
  | 'uploaded'
  | 'svg_inline';

export interface BlogImageRecord {
  id: string;
  articleId: string;
  blockId: string | null;
  role: BlogImageRole;
  provider: BlogImageProviderId;
  model: string;
  prompt: string;
  alt: string;
  caption: string;
  /** @deprecated Firebase Storage path — unused on Spark/Drive path. */
  storagePath: string | null;
  /** @deprecated R2 object key — retired; prefer driveFileId + logicalKey. */
  r2Key?: string | null;
  r2Bucket?: string | null;
  /** Google Drive file id (private until approved). */
  driveFileId?: string | null;
  /** Logical article-scoped key: blog/{private|public}/{articleId}/... */
  logicalKey?: string | null;
  /** Drive folder id used for the upload (ops metadata only). */
  driveFolderId?: string | null;
  url: string;
  /** Inline SVG for diagram role (preferred over raster for labels). */
  svgMarkup: string | null;
  contentType: string;
  width: number;
  height: number;
  byteSize: number;
  status: BlogImageStatus;
  /** R2-era lifecycle; optional for older docs. */
  lifecycleStatus?: BlogImageLifecycleStatus | null;
  source?: BlogImageSource | null;
  visibility: BlogImageVisibility;
  /** Founder approval gate before public visibility. */
  approvedAt?: string | null;
  approvedBy?: string | null;
  rejectedAt?: string | null;
  rejectedBy?: string | null;
  rejectionNotes?: string | null;
  version: number;
  previousImageId: string | null;
  costUsd: number;
  costInr: number;
  retryCount: number;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export interface GeneratedImageBytes {
  bytes: Uint8Array;
  contentType: string;
  width: number;
  height: number;
  model: string;
  provider: BlogImageProviderId;
  costUsd: number;
  rawFormat: string;
}

export interface ImageGenerateRequest {
  prompt: string;
  role: BlogImageRole;
  width?: number;
  height?: number;
  /** For gemini optional path */
  geminiApiKey?: string;
}

export interface ImageProvider {
  readonly id: BlogImageProviderId;
  readonly displayName: string;
  generate(request: ImageGenerateRequest): Promise<GeneratedImageBytes>;
}
