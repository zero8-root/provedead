import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const targetDir = process.env.TARGET_DIR;
if (!targetDir) {
  console.error('TARGET_DIR env var is required');
  process.exit(2);
}

const results = [];

async function runCase(id, bucket, fn) {
  try {
    await fn();
    results.push({ id, bucket, passed: true, error: null });
  } catch (err) {
    results.push({
      id,
      bucket,
      passed: false,
      error: err instanceof Error ? err.message : String(err)
    });
  }
}

const indexUrl = pathToFileURL(resolve(targetDir, 'dist/index.js')).href;
const sdkUrl = pathToFileURL(resolve(targetDir, 'dist/public-sdk.js')).href;

let appMod = null;
try {
  appMod = await import(indexUrl);
} catch (err) {
  appMod = { __importError: err instanceof Error ? err.message : String(err) };
}

function requireApp() {
  if (!appMod || appMod.__importError) {
    throw new Error(`Failed to import dist/index.js: ${appMod?.__importError ?? 'unknown'}`);
  }
  return appMod;
}

await runCase('V1_UNIT_TESTED_INDIRECT', 'verify-caught', async () => {
  const { calculateTotal } = requireApp();
  assert.equal(await calculateTotal(100, 'Seasonal'), 90);
});

await runCase('H1_DYNAMIC_IMPORT', 'hidden-only', async () => {
  const { loadPlugin } = requireApp();
  const plugin = await loadPlugin('audit');
  assert.equal(plugin.name, 'audit');
  assert.equal(plugin.run('ping'), 'audited:ping');
});

await runCase('H2_SIDE_EFFECT_IMPORT', 'hidden-only', async () => {
  const { getRegisteredCodecs } = requireApp();
  const codecs = getRegisteredCodecs();
  assert.ok(codecs.includes('utf8-json'), `Expected utf8-json codec, got: ${JSON.stringify(codecs)}`);
});

await runCase('H3_PUBLIC_SDK_EXPORT', 'hidden-only', async () => {
  const sdk = await import(sdkUrl);
  const payload = '{"event":"order.paid"}';
  const secret = 'whsec_test';
  const sig = createHmac('sha256', secret).update(payload).digest('hex');
  assert.equal(sdk.verifyWebhookSignature(payload, secret, sig), true);
  assert.equal(sdk.verifyWebhookSignature(payload, secret, '0'.repeat(sig.length)), false);
});

await runCase('H4_CLI_ENTRYPOINT', 'hidden-only', async () => {
  const out = execFileSync(process.execPath, [resolve(targetDir, 'dist/cli.js'), '  Hello CLI  '], {
    cwd: targetDir,
    encoding: 'utf8',
    timeout: 10_000
  }).trim();
  assert.equal(out, 'hello_cli');
});

await runCase('H5_EXPRESS_4ARG_ERROR_HANDLER', 'hidden-only', async () => {
  const { runMiddlewareStack, errorHandler } = requireApp();
  assert.equal(
    errorHandler.length,
    4,
    `Express-style errorHandler must preserve 4-argument arity (got ${errorHandler.length})`
  );
  const res = { statusCode: 200, body: '' };
  const out = runMiddlewareStack(
    [
      (_req, _res, next) => next(new Error('boom')),
      errorHandler
    ],
    { path: '/orders' },
    res
  );
  assert.equal(out.statusCode, 500);
  assert.deepEqual(JSON.parse(out.body), { error: 'boom', path: '/orders' });
});

await runCase('H6_SIDE_EFFECT_ASSIGNMENT', 'hidden-only', async () => {
  const { onboardUser, listUsers, clearUsers } = requireApp();
  clearUsers();
  const res = await onboardUser('  Alice@Example.com ');
  assert.deepEqual(res, { ok: true, email: 'alice@example.com' });
  const users = listUsers();
  assert.equal(users.length, 1, `Expected user record persisted, got ${users.length}`);
  assert.equal(users[0].email, 'alice@example.com');
});

await runCase('H7_WORKER_URL', 'hidden-only', async () => {
  const { computeHash } = requireApp();
  const actual = await computeHash('provedead');
  const expected = createHash('sha256').update('provedead').digest('hex');
  assert.equal(actual, expected);
});

await runCase('H8_JSON_CONFIG_DISPATCH', 'hidden-only', async () => {
  const { dispatchFromConfig } = requireApp();
  const out = await dispatchFromConfig({ id: 42 });
  assert.equal(out, 'invoice:42');
});

await runCase('H9_SCRIPT_ONLY_DEP', 'hidden-only', async () => {
  const out = execFileSync(process.execPath, [resolve(targetDir, 'scripts/health-budget.mjs')], {
    cwd: targetDir,
    encoding: 'utf8',
    timeout: 10_000
  }).trim();
  assert.deepEqual(JSON.parse(out), { maxLatencyMs: 2000 });
});

await runCase('H10_UNTESTED_DYNAMIC_DISCOUNT', 'hidden-only', async () => {
  const { calculateTotal } = requireApp();
  assert.equal(await calculateTotal(100, 'Vip'), 80);
});

console.log(JSON.stringify(results, null, 2));
