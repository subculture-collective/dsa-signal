/** This deployment's addresses, fixed at build time. The defaults are the local stack. Kept SDK-free so persistence and startup share it. */
const origin = (value: string | undefined, local: string): string => {
  const address = value || local;
  if (!address.startsWith('https://') || new URL(address).origin !== address) throw new Error(`Not an HTTPS origin: ${address}`);
  return address;
};
// Playwright loads this file without Vite, so `env` can be missing.
const AUTH_ORIGIN = origin(import.meta.env?.VITE_MATRIX_AUTH_ORIGIN, 'https://auth.localhost:8443');
export const MATRIX_HOMESERVER = origin(import.meta.env?.VITE_MATRIX_HOMESERVER, 'https://matrix.localhost:8443');
export const MATRIX_ISSUER = `${AUTH_ORIGIN}/`;
export const MATRIX_AUTHORIZATION_ENDPOINT = `${AUTH_ORIGIN}/authorize`;
export const MATRIX_TOKEN_ENDPOINT = `${AUTH_ORIGIN}/oauth2/token`;
export const MATRIX_REGISTRATION_ENDPOINT = `${AUTH_ORIGIN}/oauth2/registration`;
export const MATRIX_REVOCATION_ENDPOINT = `${AUTH_ORIGIN}/oauth2/revoke`;
export const MATRIX_REDIRECT_URI = `${origin(import.meta.env?.VITE_CHAT_ORIGIN, 'https://chat.localhost:8443')}/`;
/** Bump whenever any exact DCR metadata field changes; this value is non-secret. */
export const MATRIX_CLIENT_METADATA_VERSION = 'dcr-v1-7f5a56e2';
