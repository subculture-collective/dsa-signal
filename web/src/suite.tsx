import { SuiteHeader, defaultSuiteApps, type SuiteApp } from '@dsaslate/ui';

type SuiteEnv = Record<string, string | undefined>;

export function readSuiteConfig(env: SuiteEnv = import.meta.env) {
  const organizationName = env.VITE_SUITE_ORG_NAME?.trim() || 'Slate';
  let apps: readonly SuiteApp[] = defaultSuiteApps;
  if (env.VITE_SUITE_APPS) {
    const parsed: unknown = JSON.parse(env.VITE_SUITE_APPS);
    const valid = Array.isArray(parsed) && parsed.every((app) => typeof app?.id === 'string' && typeof app.label === 'string' && typeof app.href === 'string');
    if (!valid) throw new Error('VITE_SUITE_APPS must be a JSON array of { id, label, href }');
    apps = parsed;
  }
  return { organizationName, apps, theme: env.VITE_SUITE_THEME?.trim() || undefined };
}

/** It gets no handle and nothing about a conversation, so it cannot show or link either. */
export function AppHeader() {
  const { organizationName, apps } = readSuiteConfig();
  return <SuiteHeader organizationName={organizationName} apps={apps} currentApp="chat" />;
}
