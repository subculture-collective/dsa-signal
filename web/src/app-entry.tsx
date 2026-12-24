import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import { readSuiteConfig } from './suite';
import { createMatrixRuntime } from './matrix';
import { takeCapturedIdentityReturn, type HandoffStorage } from './auth/identity-handoff';
import { createMembershipStore, takeCapturedMembershipReturn } from './auth/membership';
import { createSignIn } from './auth/sign-in';

let runtime: Awaited<ReturnType<typeof createMatrixRuntime>> | undefined;

const tabStorage = (): HandoffStorage | undefined => { try { return window.sessionStorage; } catch { return undefined; } };

export async function mountApplication(): Promise<void> {
  const { theme } = readSuiteConfig();
  if (theme) document.documentElement.dataset.theme = theme;
  const origin = window.location.origin;
  const identity = createSignIn({
    origin,
    foundationBaseUrl: import.meta.env.VITE_FOUNDATION_BASE_URL as string | undefined,
    membershipUrl: (import.meta.env.VITE_MEMBERSHIP_URL as string | undefined) || undefined,
    storage: tabStorage(),
    store: createMembershipStore(),
    fetch: window.fetch.bind(window),
    navigate: url => window.location.assign(url),
    identityReturn: takeCapturedIdentityReturn(),
    membershipReturn: takeCapturedMembershipReturn(),
  });
  // Callback handling commits or rejects OAuth before React can mount any UI.
  runtime = await createMatrixRuntime();
  void runtime; // retain lifecycle ownership for the mounted application.
  createRoot(document.getElementById('root')!).render(<StrictMode><App runtime={runtime} identity={identity} /></StrictMode>);
}
