import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('/node_modules/')) return undefined;
          if (id.includes('/lucide-react/')) return 'vendor-icons';
          if (id.includes('/@codemirror/lang-') || id.includes('/@lezer/')) return 'vendor-codemirror-languages';
          if (id.includes('/@codemirror/')) return 'vendor-codemirror-core';
          return undefined;
        },
      },
    },
  },
});
