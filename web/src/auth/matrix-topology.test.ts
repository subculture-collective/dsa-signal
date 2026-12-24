import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllEnvs());

it('takes every address from the build settings', async () => {
  vi.stubEnv('VITE_CHAT_ORIGIN', 'https://chat.example.org');
  vi.stubEnv('VITE_MATRIX_HOMESERVER', 'https://matrix.example.org');
  vi.stubEnv('VITE_MATRIX_AUTH_ORIGIN', 'https://auth.example.org');
  const { MATRIX_CLIENT_METADATA_VERSION, ...addresses } = await import('./matrix-topology');
  expect(MATRIX_CLIENT_METADATA_VERSION).toBeTruthy();
  expect(addresses).toEqual({
    MATRIX_HOMESERVER: 'https://matrix.example.org',
    MATRIX_ISSUER: 'https://auth.example.org/',
    MATRIX_AUTHORIZATION_ENDPOINT: 'https://auth.example.org/authorize',
    MATRIX_TOKEN_ENDPOINT: 'https://auth.example.org/oauth2/token',
    MATRIX_REGISTRATION_ENDPOINT: 'https://auth.example.org/oauth2/registration',
    MATRIX_REVOCATION_ENDPOINT: 'https://auth.example.org/oauth2/revoke',
    MATRIX_REDIRECT_URI: 'https://chat.example.org/',
  });
});

it.each(['http://matrix.example.org', 'https://matrix.example.org/', 'https://matrix.example.org/path'])('refuses %s, which is not an HTTPS origin', async address => {
  vi.stubEnv('VITE_MATRIX_HOMESERVER', address);
  await expect(import('./matrix-topology')).rejects.toThrow('Not an HTTPS origin');
});
