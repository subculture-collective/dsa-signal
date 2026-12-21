import { captureInstalledOAuthCallback } from './auth/oauth-callback';
import { captureInstalledIdentityReturn } from './auth/identity-handoff';

// Non-secret identity used by the optional local browser gate to reject an
// image built without its expected source marker.
document.documentElement.dataset.buildMarker = import.meta.env.VITE_BUILD_MARKER ?? 'development';
const browser = { location: window.location, history: window.history, hardNavigate: (url: string) => window.location.replace(url) };
// The Foundation return (`/?code&state`) is scrubbed first, so the Matrix preflight sees a clean `/`.
captureInstalledIdentityReturn(browser);
captureInstalledOAuthCallback(browser);
void import('./app-entry').then(({ mountApplication }) => mountApplication());
