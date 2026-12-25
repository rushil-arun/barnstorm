import { defineConfig } from 'vite'; // own cache dir so it can run beside another dev server
export default defineConfig({
  cacheDir: 'node_modules/.vite-env',
  server: { port: 5183, strictPort: true, host: '127.0.0.1', hmr: false },
  build: { target: 'es2022' },
});
