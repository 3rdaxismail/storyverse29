#!/usr/bin/env node
/**
 * Safe local smoke test: OAuth/SA token + tiny PNG upload to BLOG_GOOGLE_DRIVE_FOLDER_ID.
 *
 * Usage:
 *   node scripts/google-drive-smoke-upload.mjs
 *   node scripts/google-drive-smoke-upload.mjs --keep   # do not delete uploaded file
 *   node scripts/google-drive-smoke-upload.mjs --dry-run  # auth + about only, no upload
 *
 * Reads worker/.dev.vars only. No FLUX, no Cron, no deploy, no production Firestore writes.
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DEV_VARS = resolve(ROOT, 'worker/.dev.vars');

const args = new Set(process.argv.slice(2));
const keep = args.has('--keep');
const dryRun = args.has('--dry-run');

function parseDevVars(path) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/** 1×1 PNG */
const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xff, 0xff, 0x3f,
  0x00, 0x05, 0xfe, 0x02, 0xfe, 0xdc, 0xcc, 0x59, 0xe7, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

async function getAccessToken(env) {
  const clientId = (env.GOOGLE_DRIVE_CLIENT_ID || '').trim();
  const clientSecret = (env.GOOGLE_DRIVE_CLIENT_SECRET || '').trim();
  const refreshToken = (env.GOOGLE_DRIVE_REFRESH_TOKEN || '').trim();
  if (clientId && clientSecret && refreshToken) {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
      }),
    });
    const json = await res.json();
    if (!res.ok || !json.access_token) {
      throw new Error(`OAuth refresh failed HTTP ${res.status}: ${json.error || JSON.stringify(json)}`);
    }
    return { token: json.access_token, mode: 'oauth' };
  }

  const saRaw = (env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON || '').trim();
  if (saRaw) {
    throw new Error(
      'Service-account smoke via this script is not implemented; use OAuth trio for personal Gmail, or exercise WorkerGoogleDriveStorage in tests.',
    );
  }
  throw new Error(
    'No Drive credentials in worker/.dev.vars. Need GOOGLE_DRIVE_CLIENT_ID + GOOGLE_DRIVE_CLIENT_SECRET + GOOGLE_DRIVE_REFRESH_TOKEN. Run scripts/google-drive-oauth-consent.mjs first.',
  );
}

async function main() {
  const env = parseDevVars(DEV_VARS);
  if (!existsSync(DEV_VARS)) {
    console.error('worker/.dev.vars missing');
    process.exit(1);
  }

  const folderId = (env.BLOG_GOOGLE_DRIVE_FOLDER_ID || '').trim();
  console.log('Drive smoke upload');
  console.log(`  credentials: ${env.GOOGLE_DRIVE_REFRESH_TOKEN ? 'oauth refresh present' : 'missing oauth'}`);
  console.log(`  folder id: ${folderId || '(missing)'}`);
  console.log(`  mode: ${dryRun ? 'dry-run' : keep ? 'upload+keep' : 'upload+delete'}`);

  const { token, mode } = await getAccessToken(env);
  console.log(`  auth: OK (${mode})`);

  const aboutRes = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const about = await aboutRes.json();
  if (!aboutRes.ok) {
    throw new Error(`Drive about failed HTTP ${aboutRes.status}: ${JSON.stringify(about)}`);
  }
  const email = about.user?.emailAddress || '(unknown)';
  console.log(`  Drive user: ${email}`);
  if (email.toLowerCase() !== '3rdaxismail@gmail.com') {
    console.warn(`  WARNING: expected 3rdaxismail@gmail.com, got ${email}`);
  }

  if (dryRun) {
    console.log('Dry-run complete (no upload).');
    return;
  }

  if (!folderId) {
    throw new Error('Set BLOG_GOOGLE_DRIVE_FOLDER_ID in worker/.dev.vars (folder URL .../folders/<id>).');
  }

  const name = `storyverse-smoke-${Date.now()}.png`;
  const metadata = {
    name,
    parents: [folderId],
    appProperties: {
      storyverseSmoke: 'true',
      storyverseVisibility: 'private',
    },
  };
  const boundary = `storyverse_smoke_${Date.now()}`;
  const metaPart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`;
  const fileHeader = `--${boundary}\r\nContent-Type: image/png\r\n\r\n`;
  const footer = `\r\n--${boundary}--`;
  const metaBytes = new TextEncoder().encode(metaPart + fileHeader);
  const footBytes = new TextEncoder().encode(footer);
  const body = new Uint8Array(metaBytes.byteLength + PNG.byteLength + footBytes.byteLength);
  body.set(metaBytes, 0);
  body.set(PNG, metaBytes.byteLength);
  body.set(footBytes, metaBytes.byteLength + PNG.byteLength);

  const uploadRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,parents',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    },
  );
  const uploaded = await uploadRes.json();
  if (!uploadRes.ok || !uploaded.id) {
    throw new Error(`Upload failed HTTP ${uploadRes.status}: ${JSON.stringify(uploaded)}`);
  }
  console.log(`  uploaded: id=${uploaded.id} name=${uploaded.name}`);

  if (!keep) {
    const delRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(uploaded.id)}?supportsAllDrives=true`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
    );
    if (!delRes.ok && delRes.status !== 204) {
      console.warn(`  delete warning HTTP ${delRes.status} (file left: ${uploaded.id})`);
    } else {
      console.log('  deleted smoke file');
    }
  } else {
    console.log('  kept smoke file (--keep)');
  }

  console.log('PASS — Drive auth + upload smoke OK');
}

main().catch((error) => {
  console.error('FAIL:', error instanceof Error ? error.message : error);
  process.exit(1);
});
