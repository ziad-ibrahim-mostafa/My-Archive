import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    environment: 'node',
    fileParallelism: false,
    env: {
      DATABASE_PATH: './data/db/test-archive.db',
    },
  },
});
