import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';


export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Fonts stay files served from this origin; an inlined data: URL is blocked by a font-src 'self' policy.
  build: { assetsInlineLimit: (file) => file.endsWith('.woff2') ? false : undefined },
});
