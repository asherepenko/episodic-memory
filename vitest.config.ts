import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/setup-env.ts'],
    // 120s default for test and hook alike: sync and embedding tests pass
    // in seconds alone but exceed 30s under full-suite load. Raise further via
    // EPISODIC_MEMORY_TEST_TIMEOUT_MS for cold-cache / first-install runs
    // (see test/test-utils.ts#testTimeoutMs).
    testTimeout: Math.max(Number(process.env.EPISODIC_MEMORY_TEST_TIMEOUT_MS) || 0, 120000),
    hookTimeout: Math.max(Number(process.env.EPISODIC_MEMORY_TEST_TIMEOUT_MS) || 0, 120000),
    // Native ONNX sessions are memory-heavy. Parallel test files create many
    // independent sessions and make otherwise passing embedding tests time out.
    fileParallelism: false,
  },
});
