import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import { readSuiteConfig } from './suite';
import { createMatrixRuntime } from './matrix';
import { beginIdentitySignIn, completeIdentityReturn, takeCapturedIdentityReturn, type HandoffStorage, type IdentitySignInPort } from './auth/identity-handoff';

let runtime: Awaited<ReturnType<typeof createMatrixRuntime>> | undefined;

const tabStorage = (): HandoffStorage | undefined => { try { return window.sessionStorage; } catch { return undefined; } };

export async function mountApplication(): Promise<void> {
  const { theme } = readSuiteConfig();
  if (theme) document.documentElement.dataset.theme = theme;
  const storage = tabStorage();
  const origin = window.location.origin;
  const foundationBaseUrl = import.meta.env.VITE_FOUNDATION_BASE_URL as string | undefined;
  const identity: IdentitySignInPort = {
    // Settles the Foundation return captured by main and always clears the pending handoff.
    outcome: completeIdentityReturn({ callback: takeCapturedIdentityReturn(), storage, origin, fetch: window.fetch.bind(window) }),
    start: async handle => { window.location.assign(await beginIdentitySignIn({ handle, origin, foundationBaseUrl, storage })); },
  };
  // Callback handling commits or rejects OAuth before React can mount any UI.
  runtime = await createMatrixRuntime();
  void runtime; // retain lifecycle ownership for the mounted application.
  createRoot(document.getElementById('root')!).render(<StrictMode><App runtime={runtime} identity={identity} /></StrictMode>);
}
