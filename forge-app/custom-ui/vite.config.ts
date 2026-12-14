import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom'],
          'vendor-xyflow': ['@xyflow/react'],
          'vendor-lucide': ['lucide-react'],
          'vendor-forge-bridge': ['@forge/bridge'],
        },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
