import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

// Each test file and its CLI children get an empty global config directory.
const home = await mkdtemp(path.join(os.tmpdir(), "devx-test-home-"));
const originalHome = process.env.HOME;
const originalProfile = process.env.USERPROFILE;
process.env.HOME = process.env.USERPROFILE = home;
afterAll(async () => {
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  if (originalProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = originalProfile;
  await rm(home, { recursive: true, force: true });
});
