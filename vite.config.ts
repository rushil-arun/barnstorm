import { defineConfig } from 'vite';
export default defineConfig({
  server: { port: 5173, host: '127.0.0.1', proxy: { '/ws': { target: 'ws://127.0.0.1:8080', ws: true } } },
  build: {
    write: !process.env.CHECK_ONLY,
    outDir: 'dist/client',
    target: 'es2022',
    chunkSizeWarningLimit: 2500,
  },
});
