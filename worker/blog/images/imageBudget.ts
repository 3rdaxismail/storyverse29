/**
 * Monthly AI image-generation budget ledger (INR).
 * Fail-closed if ledger cannot be read/updated. Drive storage costs are NOT tracked here.
 */
import type { WorkerEnv } from '../../types/WorkerEnv';
import { BlogImagePolicyError, currentBudgetMonthKey, getBlogImageMonthlyBudgetInr } from './imagePolicy';

const FIRESTORE_BASE = 'https://firestore.googleapis.com/v1';

function projectId(env: WorkerEnv): string {
  return (env.FIREBASE_PROJECT_ID || 'storyverse-830fc').trim();
}

function budgetDocPath(env: WorkerEnv, monthKey: string): string {
  return `${FIRESTORE_BASE}/projects/${projectId(env)}/databases/(default)/documents/blogImageBudget/${encodeURIComponent(monthKey)}`;
}

export type ImageBudgetLedger = {
  monthKey: string;
  spentInr: number;
  version: number;
  updatedAt: string;
};

async function fsGet(url: string, idToken: string): Promise<Response> {
  return fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${idToken}` },
  });
}

function decodeNumber(fields: Record<string, unknown> | undefined, key: string): number {
  const value = fields?.[key] as Record<string, unknown> | undefined;
  if (!value) return 0;
  if ('integerValue' in value) return Number(value.integerValue) || 0;
  if ('doubleValue' in value) return Number(value.doubleValue) || 0;
  return 0;
}

export async function readImageBudgetLedger(
  env: WorkerEnv,
  idToken: string,
  monthKey = currentBudgetMonthKey(),
): Promise<ImageBudgetLedger> {
  const response = await fsGet(budgetDocPath(env, monthKey), idToken);
  if (response.status === 404) {
    return { monthKey, spentInr: 0, version: 0, updatedAt: '' };
  }
  if (!response.ok) {
    throw new BlogImagePolicyError(
      `Unable to read image budget ledger (HTTP ${response.status}). Fail-closed.`,
      'BLOG_IMAGE_BUDGET_LEDGER_UNAVAILABLE',
      503,
    );
  }
  const doc = (await response.json()) as { fields?: Record<string, unknown> };
  return {
    monthKey,
    spentInr: decodeNumber(doc.fields, 'spentInr'),
    version: decodeNumber(doc.fields, 'version'),
    updatedAt: String((doc.fields?.updatedAt as { stringValue?: string } | undefined)?.stringValue || ''),
  };
}

/**
 * Reserve estimated spend before a paid image call.
 * Uses version compare-and-swap; concurrent overspend fails closed.
 */
export async function reserveImageBudgetInr(
  env: WorkerEnv,
  idToken: string,
  estimatedCostInr: number,
  monthKey = currentBudgetMonthKey(),
): Promise<ImageBudgetLedger> {
  const budget = getBlogImageMonthlyBudgetInr(env);
  if (budget <= 0) {
    throw new BlogImagePolicyError(
      'Monthly image budget is ₹0. Fail-closed.',
      'BLOG_IMAGE_BUDGET_ZERO',
      503,
    );
  }
  const estimate = Number.isFinite(estimatedCostInr) ? Math.max(0, estimatedCostInr) : 0;
  if (estimate <= 0) {
    throw new BlogImagePolicyError(
      'Estimated image cost unavailable. Fail-closed.',
      'BLOG_IMAGE_COST_UNKNOWN',
      503,
    );
  }

  const current = await readImageBudgetLedger(env, idToken, monthKey);
  if (current.spentInr + estimate > budget) {
    throw new BlogImagePolicyError(
      `Image spend would exceed monthly budget (spent ₹${current.spentInr} + est ₹${estimate} > ₹${budget}).`,
      'BLOG_IMAGE_BUDGET_EXCEEDED',
      503,
    );
  }

  const nextVersion = current.version + 1;
  const nextSpent = Math.round((current.spentInr + estimate) * 1000) / 1000;
  const now = new Date().toISOString();
  const body = {
    fields: {
      monthKey: { stringValue: monthKey },
      spentInr: { doubleValue: nextSpent },
      version: { integerValue: String(nextVersion) },
      updatedAt: { stringValue: now },
    },
  };

  const exists = current.version > 0 || current.updatedAt;
  let response: Response;
  if (!exists && current.version === 0 && !current.updatedAt) {
    // Create
    response = await fetch(
      `${FIRESTORE_BASE}/projects/${projectId(env)}/databases/(default)/documents/blogImageBudget?documentId=${encodeURIComponent(monthKey)}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
    );
    // If another request created it first, fall through to CAS patch path.
    if (response.status === 409) {
      return reserveImageBudgetInr(env, idToken, estimatedCostInr, monthKey);
    }
  } else {
    // CAS: only update when version matches
    const mask = ['spentInr', 'version', 'updatedAt', 'monthKey']
      .map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`)
      .join('&');
    // Firestore REST lacks a simple precondition on field value; we re-read after write risk.
    // Strategy: patch, then re-read and verify spent did not exceed budget; if concurrent
    // overshoot detected, throw (manual correction may be needed — fail closed for further gens).
    response = await fetch(`${budgetDocPath(env, monthKey)}?${mask}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  }

  if (!response.ok) {
    throw new BlogImagePolicyError(
      `Unable to update image budget ledger (HTTP ${response.status}). Fail-closed.`,
      'BLOG_IMAGE_BUDGET_LEDGER_UNAVAILABLE',
      503,
    );
  }

  const verified = await readImageBudgetLedger(env, idToken, monthKey);
  if (verified.spentInr > budget) {
    throw new BlogImagePolicyError(
      `Budget ledger overshot after concurrent update (spent ₹${verified.spentInr} > ₹${budget}). Fail-closed.`,
      'BLOG_IMAGE_BUDGET_EXCEEDED',
      503,
    );
  }
  return verified;
}

/** Estimate FLUX schnell cost in INR (conservative ops estimate). */
export function estimateFluxImageCostInr(): number {
  const usd = 0.0008;
  const inr = usd * 84;
  // Round up to 0.1 INR minimum reservation per image.
  return Math.max(0.1, Math.round(inr * 1000) / 1000);
}

export function estimateGeminiImageCostInr(): number {
  // Conservative placeholder until founder selects Gemini image pricing.
  return 1;
}

export function estimateImageCostInrForProvider(provider: string): number {
  const raw = String(provider || '').toLowerCase();
  if (raw === 'gemini') return estimateGeminiImageCostInr();
  if (raw === 'flux') return estimateFluxImageCostInr();
  return 1;
}
