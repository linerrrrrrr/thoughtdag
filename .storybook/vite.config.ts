import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// The application Vite config mounts the local database during development.
// The workbench renders its own fixtures on a separate origin.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  envDir: false,
  publicDir: false,
  resolve: {
    alias: [{
      find: /^(?:\.\.\/|\.\/)+(?:lib\/)?agents\/host$/,
      replacement: fileURLToPath(new URL('./agent-host.fixture.ts', import.meta.url)),
    }],
  },
  define: {
    __THOUGHTDAG_DISK_STORAGE_REQUIRED__: false,
    'import.meta.env.VITE_API_BASE': JSON.stringify(''),
  },
});
