import { defineConfig } from 'vite'; // own cache dir so it can run beside another dev server
export default defineConfig({
  cacheDir: 'node_modules/.vite-actors',
  server: { port: 5182, strictPort: true, host: '127.0.0.1', hmr: false },
  build: { target: 'es2022' },
});
