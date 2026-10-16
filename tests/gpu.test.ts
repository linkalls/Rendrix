import { test, expect } from "bun:test";
test.skipIf(process.env.RENDRIX_HARDWARE_GPU !== "1")("hardware GPU: shared CPU/compute/hybrid visual comparison", async () => {
  // Do not permit the software-only QA override in a hardware acceptance test.
  const env = { ...process.env };
  delete env.RENDRIX_ALLOW_SOFTWARE_GPU;
  delete env.RENDRIX_TEST_GPU_FAILURE;
  const child = Bun.spawn(["cargo","run","--features","gpu","--example","compare"], {env,stdout:"inherit",stderr:"inherit"});
  expect(await child.exited).toBe(0);
},120000);
