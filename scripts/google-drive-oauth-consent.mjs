#!/usr/bin/env node
/**
 * One-time local OAuth consent for personal Gmail Drive (blog images).
 *
 * Usage (from repo root):
 *   node scripts/google-drive-oauth-consent.mjs
 *
 * Prerequisites (Google Cloud Console, as 3rdaxismail@gmail.com):
 *   1. Create/select a GCP project
 *   2. Enable "Google Drive API"
 *   3. Configure OAuth consent screen (External; add yourself as test user)
 *   4. Create OAuth client ID → Application type: Desktop app
 *   5. Put client id/secret into worker/.dev.vars (see printed names)
 *
 * This script opens a browser, listens on http://127.0.0.1:53682/oauth2callback,
 * exchanges the code for a refresh_token, and prints lines to paste into
 * worker/.dev.vars. It never writes secrets to git.
 *
 * Does NOT deploy, enable Cron, call FLUX, or mutate production.
 */
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DEV_VARS = resolve(ROOT, 'worker/.dev.vars');
const REDIRECT_URI = 'http://127.0.0.1:53682/oauth2callback';
const SCOPE = 'https://www.googleapis.com/auth/drive';
const PORT = 53682;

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

function openBrowser(url) {
  const platform = process.platform;
  if (platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
  } else if (platform === 'darwin') {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  }
}

const vars = parseDevVars(DEV_VARS);
const clientId = (process.env.GOOGLE_DRIVE_CLIENT_ID || vars.GOOGLE_DRIVE_CLIENT_ID || '').trim();
const clientSecret = (process.env.GOOGLE_DRIVE_CLIENT_SECRET || vars.GOOGLE_DRIVE_CLIENT_SECRET || '').trim();

if (!clientId || !clientSecret) {
  console.error(`
Missing OAuth client credentials.

In Google Cloud Console (signed in as 3rdaxismail@gmail.com):
  1. APIs & Services → Enable Google Drive API
  2. OAuth consent screen → External → add 3rdaxismail@gmail.com as test user
  3. Credentials → Create OAuth client ID → Desktop app
  4. Copy Client ID + Client secret into worker/.dev.vars:

GOOGLE_DRIVE_CLIENT_ID=....apps.googleusercontent.com
GOOGLE_DRIVE_CLIENT_SECRET=....

Then re-run: node scripts/google-drive-oauth-consent.mjs
`);
  process.exit(1);
}

const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
authUrl.searchParams.set('client_id', clientId);
authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
authUrl.searchParams.set('response_type', 'code');
authUrl.searchParams.set('scope', SCOPE);
authUrl.searchParams.set('access_type', 'offline');
authUrl.searchParams.set('prompt', 'consent');
authUrl.searchParams.set('include_granted_scopes', 'true');

console.log('Google Drive OAuth consent (personal Gmail)');
console.log(`Account expected: 3rdaxismail@gmail.com`);
console.log(`Redirect: ${REDIRECT_URI}`);
console.log(`Scope: ${SCOPE}`);
console.log('');
console.log('Opening browser… If it does not open, visit:');
console.log(authUrl.toString());
console.log('');

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
    if (url.pathname !== '/oauth2callback') {
      res.writeHead(404).end('Not found');
      return;
    }
    const err = url.searchParams.get('error');
    if (err) {
      res.writeHead(400, { 'Content-Type': 'text/plain' }).end(`OAuth error: ${err}`);
      console.error('Consent failed:', err);
      server.close();
      process.exit(1);
    }
    const code = url.searchParams.get('code');
    if (!code) {
      res.writeHead(400).end('Missing code');
      return;
    }

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: REDIRECT_URI,
        grant_type: 'authorization_code',
      }),
    });
    const json = await tokenRes.json();
    if (!tokenRes.ok || !json.refresh_token) {
      const detail = json.error_description || json.error || JSON.stringify(json);
      res.writeHead(500, { 'Content-Type': 'text/plain' }).end(`Token exchange failed: ${detail}`);
      console.error('Token exchange failed:', detail);
      console.error('Tip: If refresh_token is missing, revoke prior grants at https://myaccount.google.com/permissions and retry with prompt=consent.');
      server.close();
      process.exit(1);
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
      '<html><body><h1>Storyverse Drive OAuth OK</h1><p>You can close this tab and return to the terminal.</p></body></html>',
    );

    console.log('');
    console.log('=== Paste into worker/.dev.vars (gitignored) ===');
    console.log(`GOOGLE_DRIVE_CLIENT_ID=${clientId}`);
    console.log(`GOOGLE_DRIVE_CLIENT_SECRET=${clientSecret}`);
    console.log(`GOOGLE_DRIVE_REFRESH_TOKEN=${json.refresh_token}`);
    console.log('# Also set (from Drive folder URL .../folders/<id>):');
    console.log('# BLOG_GOOGLE_DRIVE_FOLDER_ID=<folder-id>');
    console.log('# Keep generation off; enable Drive only for local smoke tests:');
    console.log('# BLOG_GOOGLE_DRIVE_ENABLED=true');
    console.log('================================================');
    console.log('');
    console.log('Next: node scripts/google-drive-smoke-upload.mjs');
    server.close();
    process.exit(0);
  } catch (error) {
    console.error(error);
    res.writeHead(500).end('Internal error');
    server.close();
    process.exit(1);
  }
});

server.listen(PORT, '127.0.0.1', () => {
  openBrowser(authUrl.toString());
  console.log(`Listening on http://127.0.0.1:${PORT} … waiting for consent.`);
});
