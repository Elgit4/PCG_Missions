import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    // Cloudflare Pages was intermittently publishing an incomplete set of
    // hashed lazy chunks: the app entry loaded, but a nested dashboard chunk
    // resolved to the SPA HTML fallback and blanked the workspace. Keep the
    // production app as one JS bundle and one CSS bundle so a release cannot
    // mix independently deployed chunks.
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
