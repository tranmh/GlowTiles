import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const server = `127.0.0.1:${process.env.GLOWTILES_PORT ?? 3839}`;

export default defineConfig({
  root: path('./src/web'),
  build: {
    outDir: path('./dist/web'),
    emptyOutDir: true,
    target: 'es2022',
  },
  worker: { format: 'es' },
  // `npm run dev:web`: Vite serves the page, the GlowTiles server (`npm run dev`) does the rest.
  server: {
    proxy: {
      '/api': `http://${server}`,
      '/mcp': `http://${server}`,
      '/ws': { target: `ws://${server}`, ws: true },
    },
  },
  test: {
    root: path('./'),
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
