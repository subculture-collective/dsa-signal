import { expect, test, type Page } from '@playwright/test';

const origin = 'https://chat.localhost:8443';
const cookieName = '__Host-dsa_signal_session';
const handle = process.env.SUITE_HANDLE ?? 'registry.test';
// The local Foundation's disposable account: LOCAL_ROOT_PASSWORD in dsa-proto's deploy/local/docker-compose.yml.
const password = process.env.SUITE_PASSWORD ?? 'local-integration-password';
const jkt = 'A'.repeat(43);

/** Posts from the page, so the browser sends the real Origin header and session cookie. */
const post = (page: Page, path: string, body: unknown) => page.evaluate(async ([url, json]) => {
  const response = await fetch(url, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: json });
  return { status: response.status, body: await response.json() as unknown };
}, [path, JSON.stringify(body)] as const);

test('signs in with a DSA handle, and the entitlement step stays closed', async ({ page, context }) => {
  await page.goto('/');
  expect(await post(page, '/v1/entitlements/challenges', { version: 'v1', jkt }))
    .toEqual({ status: 401, body: { version: 'v1', result: 'rejected', error: 'rejected' } });

  await page.getByLabel('DSA handle').fill(handle);
  await page.getByRole('button', { name: 'Continue with DSA' }).click();

  // The Foundation redirects to the account's own PDS for sign-in and consent.
  await page.waitForURL(url => url.origin !== origin);
  await page.getByRole('textbox', { name: 'Password' }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  const exchange = page.waitForResponse(response => new URL(response.url()).pathname === '/v1/identity/sessions');
  await page.getByRole('button', { name: /^(Accept|Authorize|Allow)$/ }).click();

  const session = await exchange;
  expect(session.status()).toBe(201);
  expect(await session.json()).toEqual({ version: 'v1', result: 'authenticated' });
  await expect(page.getByText('Sign in directly with the secure service')).toBeVisible();
  expect(page.url()).toBe(`${origin}/`);
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);

  // Compare attributes only: a failed assertion must not print the cookie's value.
  const cookies = (await context.cookies(origin)).filter(cookie => cookie.name === cookieName)
    .map(({ domain, path, httpOnly, secure, sameSite }) => ({ domain, path, httpOnly, secure, sameSite }));
  expect(cookies).toEqual([{ domain: 'chat.localhost', path: '/', httpOnly: true, secure: true, sameSite: 'Strict' }]);

  // No membership issuer exists, so there is no signed issuer policy and nothing can be authorized.
  expect(await post(page, '/v1/entitlements/challenges', { version: 'v1', jkt }))
    .toEqual({ status: 503, body: { version: 'v1', result: 'rejected', error: 'unavailable' } });
});
