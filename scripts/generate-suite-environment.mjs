/**
 * Throwaway control-plane values for the local sign-in stack (`make suite-up`).
 * Everything goes in one owner-only directory outside git, and nothing is printed.
 *
 * The policy root's private key is discarded, so no issuer policy can be signed
 * for this root and the entitlement endpoints stay closed. `SUITE_ISSUER` gives
 * the stack another root, whose owner signed a policy.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateMatrixLocalSecrets } from './generate-matrix-local-secrets.mjs';

const RINGS = ['SUBJECT', 'ENVELOPE', 'CHALLENGE', 'SESSION_BINDING', 'JTI', 'IDEMPOTENCY', 'REQUEST_FINGERPRINT', 'OIDC_ADAPTER', 'OIDC_INDEX', 'REVOCATION_EVIDENCE'];
const ROOT_DID = 'did:web:policy-root.invalid';
// INITIAL_RESTORE_FLOOR_HEAD in backend/src/oidc/restore-floor.ts: the public head of an empty restore floor.
const EMPTY_FLOOR_HEAD = 'BQSLpPDcieO3Yt-iBZbnZTblaCULvwaJAAxi4Pd8TtA';
const key = () => randomBytes(32).toString('base64url');

export async function generateSuiteEnvironment(output) {
  const dir = resolve(output);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const put = (name, content) => writeFile(join(dir, name), content, { mode: 0o600, flag: 'wx' });

  await put('upstream-client-secret', key());
  await generateMatrixLocalSecrets({ upstream: join(dir, 'upstream-client-secret'), output: join(dir, 'matrix-local') });
  await rm(join(dir, 'upstream-client-secret'));

  const signing = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' });
  await put('oidc-signing-jwks.json', JSON.stringify({ keys: [{ ...signing, kid: 'suite', use: 'sig', alg: 'RS256' }] }));
  await put('oidc-cookie-keys.json', JSON.stringify([key()]));
  await mkdir(join(dir, 'oidc-restore-floor'), { mode: 0o700 });

  const { kty, crv, x, y } = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
  const environment = {
    MATRIX_LOCAL_SECRETS_DIR: join(dir, 'matrix-local'),
    OIDC_SIGNING_JWKS_SOURCE: join(dir, 'oidc-signing-jwks.json'),
    OIDC_COOKIE_KEYS_SOURCE: join(dir, 'oidc-cookie-keys.json'),
    OIDC_RESTORE_FLOOR_DIR: join(dir, 'oidc-restore-floor'),
    OIDC_RESTORE_FLOOR_HEAD: EMPTY_FLOOR_HEAD,
    OIDC_EPOCH: randomBytes(16).toString('base64url'),
    ROOT_DIDS: JSON.stringify([ROOT_DID]),
    ROOT_PUBLIC_JWKS: JSON.stringify({ [`${ROOT_DID}#root`]: { kty, crv, x, y } }),
    COOKIE_KEY: key(),
    ...Object.fromEntries(RINGS.map((name) => [`${name}_KEY_RING`, JSON.stringify({ active: 'v1', keys: { v1: key() } })])),
  };
  // Written last: `make suite-up` treats this file as the sign that the directory is complete.
  await put('suite.env', Object.entries(environment).map(([name, value]) => `${name}='${value}'\n`).join(''));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) { process.stderr.write('usage: node scripts/generate-suite-environment.mjs <output-directory>\n'); process.exit(2); }
  await generateSuiteEnvironment(process.argv[2]).catch(() => { process.stderr.write('suite environment generation failed\n'); process.exitCode = 1; });
}
