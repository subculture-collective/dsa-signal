import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const output = join(mkdtempSync(join(tmpdir(), 'suite-environment-')), 'suite');
const generate = () => spawnSync('node', ['scripts/generate-suite-environment.mjs', output], { encoding: 'utf8' });
const mode = (name) => lstatSync(join(output, name)).mode & 0o777;

test('writes owner-only throwaway values, prints nothing, and never overwrites', () => {
  const first = generate();
  assert.deepEqual([first.status, first.stdout, first.stderr], [0, '', '']);
  assert.equal(mode('.'), 0o700);
  for (const name of ['suite.env', 'oidc-signing-jwks.json', 'oidc-cookie-keys.json']) assert.equal(mode(name), 0o600);
  assert.equal(mode('oidc-restore-floor'), 0o700);
  assert.deepEqual(readdirSync(join(output, 'oidc-restore-floor')), []);

  const environment = readFileSync(join(output, 'suite.env'), 'utf8');
  const keys = environment.match(/[A-Z_]+_KEY_RING='[^']+'/g).map((line) => JSON.parse(line.split("'")[1]).keys.v1);
  assert.equal(new Set(keys).size, 10);
  // Only the policy root's public half is kept, so nothing can sign a policy for this stack.
  assert.deepEqual(Object.keys(Object.values(JSON.parse(/ROOT_PUBLIC_JWKS='([^']+)'/.exec(environment)[1]))[0]).sort(), ['crv', 'kty', 'x', 'y']);
  assert.ok(readFileSync('backend/src/config.ts', 'utf8').includes(/OIDC_RESTORE_FLOOR_HEAD='([^']+)'/.exec(environment)[1]), 'empty restore-floor head matches the backend');

  assert.equal(generate().status, 1);
  assert.equal(readFileSync(join(output, 'suite.env'), 'utf8'), environment);
});

test('the overlay changes only what signing in against the local Foundation needs', () => {
  const render = (...overlay) => JSON.parse(execFileSync('docker', ['compose', '-p', 'suite-render', '--env-file', 'deploy/locks/images.env', '--env-file', 'deploy/local/policy.env', '-f', 'deploy/local/compose.yaml', ...overlay, '--profile', 'full', 'config', '--format', 'json'],
    { encoding: 'utf8', env: { ...process.env, SUITE_FOUNDATION_CA: '/dev/null' } }));
  const expected = render();
  const foundation = 'https://app.slate.localtest.me:9443';
  const { api, web } = expected.services;
  Object.assign(api.environment, { FOUNDATION_BASE_URL: foundation, NODE_EXTRA_CA_CERTS: '/run/slate/local-ca.crt', ALLOW_PROVISIONAL_AUTHORITY: 'test-only' });
  api.volumes.push({ type: 'bind', source: '/dev/null', target: '/run/slate/local-ca.crt', read_only: true, bind: {} });
  api.networks['slate-suite'] = {};
  web.build.args.VITE_FOUNDATION_BASE_URL = foundation;
  web.build.args.VITE_MEMBERSHIP_URL = '';
  delete web.depends_on;
  expected.networks['slate-suite'] = { name: 'slate-suite', ipam: {}, external: true };
  assert.deepEqual(render('-f', 'deploy/local/suite.compose.yaml'), expected);
});
