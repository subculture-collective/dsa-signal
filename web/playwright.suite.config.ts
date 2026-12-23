import { defineConfig } from '@playwright/test';

// Foundation sign-in against the local suite stack: `make suite-up suite-test`.
// CI has no Foundation, so this is not part of `make verify`.
export default defineConfig({
  testDir: './e2e',
  testMatch: 'suite-signin.spec.ts',
  timeout: 90_000,
  forbidOnly: true,
  reporter: 'list',
  use: {
    baseURL: 'https://chat.localhost:8443',
    // Both gateways sign with their own local CA.
    ignoreHTTPSErrors: true,
    // Sign-in codes are credentials. Never keep browser artifacts from this run.
    trace: 'off',
    screenshot: 'off',
    video: 'off',
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } }
      : {}),
  },
});
