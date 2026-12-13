import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { include: ['tests/integration/m0b2.ts'], fileParallelism: false },
});
