import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import jwt from 'jsonwebtoken';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';

const appDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testJwtSecret = 'api-integration-test-secret-with-at-least-32-characters';
let server;
let baseUrl;
let serverOutput = '';

async function findAvailablePort() {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve, reject) => {
    listener.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

before(async () => {
  const port = await findAvailablePort();
  baseUrl = `http://127.0.0.1:${port}`;
  server = spawn(
    process.execPath,
    [path.join(appDirectory, 'node_modules', 'next', 'dist', 'bin', 'next'), 'start', '-H', '127.0.0.1', '-p', String(port)],
    {
      cwd: appDirectory,
      env: {
        ...process.env,
        JWT_SECRET: testJwtSecret,
        POSTHOG_PERSONAL_API_KEY: '',
        NODE_ENV: 'production',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  server.stdout.setEncoding('utf8').on('data', (chunk) => { serverOutput += chunk; });
  server.stderr.setEncoding('utf8').on('data', (chunk) => { serverOutput += chunk; });

  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(`Next.js exited before becoming ready:\n${serverOutput}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/images/process`);
      if (response.ok) return;
    } catch {
      await delay(250);
    }
  }
  throw new Error(`Next.js did not become ready in time:\n${serverOutput}`);
});

after(async () => {
  if (server && server.exitCode === null) {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
});

test('preserves API docs, authorization, CORS preflight, and 404 behavior', async () => {
  const docs = await fetch(`${baseUrl}/api/images/process`);
  assert.equal(docs.status, 200);
  assert.match((await docs.json()).endpoint, /images\/process/);

  const unauthorized = await fetch(`${baseUrl}/api/auth/me`);
  assert.equal(unauthorized.status, 401);

  const preflight = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://localhost:5173',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type,authorization',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');

  const denied = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://untrusted.example.test',
      'Access-Control-Request-Method': 'POST',
    },
  });
  assert.equal(denied.headers.get('access-control-allow-origin'), null);

  const unknown = await fetch(`${baseUrl}/api/migration-smoke-not-found`);
  assert.equal(unknown.status, 404);
});

test('protects PostHog administration with superadmin authorization', async () => {
  const endpoint = `${baseUrl}/api/admin/posthog/status`;
  const anonymous = await fetch(endpoint);
  assert.equal(anonymous.status, 401);

  const superadminToken = jwt.sign(
    { id: 1, email: 'admin@test.local', role: 'superadmin' },
    testJwtSecret,
    { expiresIn: '5m' },
  );
  const authorized = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${superadminToken}` },
  });
  assert.equal(authorized.status, 200);
  assert.equal((await authorized.json()).configured, false);

  const userToken = jwt.sign(
    { id: 2, email: 'user@test.local', role: 'user' },
    testJwtSecret,
    { expiresIn: '5m' },
  );
  const forbidden = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert.equal(forbidden.status, 403);
});

test('unwraps Google Images result links and retains private-address blocking', async () => {
  const googleResultUrl = new URL('https://www.google.com/imgres');
  googleResultUrl.searchParams.set('imgurl', 'http://127.0.0.1/test-image.png');
  const response = await fetch(`${baseUrl}/api/images/fetch-url`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: googleResultUrl.toString() }),
  });
  const result = await response.json();

  assert.equal(response.status, 403);
  assert.match(result.error, /private or local addresses/i);

  const missingImageUrl = await fetch(`${baseUrl}/api/images/fetch-url`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://www.google.com/imgres?q=sample' }),
  });
  const missingImageResult = await missingImageUrl.json();

  assert.equal(missingImageUrl.status, 400);
  assert.match(missingImageResult.error, /direct image URL/i);
});

test('processes a multipart image through the Next.js API', async () => {
  const image = await sharp({
    create: {
      width: 32,
      height: 24,
      channels: 3,
      background: { r: 40, g: 180, b: 90 },
    },
  }).png().toBuffer();
  const form = new FormData();
  form.append('image', new Blob([image], { type: 'image/png' }), 'sample.png');
  form.append('format', 'png');

  const response = await fetch(`${baseUrl}/api/images/process?responseType=json`, {
    method: 'POST',
    body: form,
  });
  const result = await response.json();

  assert.equal(response.status, 200, JSON.stringify(result));
  assert.equal(result.width, 32);
  assert.equal(result.height, 24);
  assert.equal(result.format, 'png');

  const batchForm = new FormData();
  batchForm.append('images', new Blob([image], { type: 'image/png' }), 'sample.png');
  batchForm.append('format', 'png');
  const batchResponse = await fetch(`${baseUrl}/api/images/batch?responseType=json`, {
    method: 'POST',
    body: batchForm,
  });
  const batchResult = await batchResponse.json();

  assert.equal(batchResponse.status, 200, JSON.stringify(batchResult));
  assert.equal(batchResult.results[0].width, 32);
  assert.equal(batchResult.results[0].height, 24);
  assert.equal(batchResult.results[0].format, 'png');
});
