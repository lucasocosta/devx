import { access } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ExecutionSandbox, SandboxContext } from "./sandbox.js";

export interface LocalSandboxOptions {
  readonly?: boolean;
}

export class LocalSandbox implements ExecutionSandbox {
  readonly kind = "local" as const;
  private readonly readonlyMode: boolean;

  constructor(options: LocalSandboxOptions = {}) {
    this.readonlyMode = options.readonly ?? false;
  }

  async prepare(workingDirectory: string): Promise<SandboxContext> {
    const resolved = path.resolve(workingDirectory);
    await access(resolved);
    return {
      kind: "local",
      sandboxId: `local-${randomUUID().slice(0, 8)}`,
      workingDirectory: resolved,
      originalWorkingDirectory: resolved,
      readonly: this.readonlyMode,
      metadata: {
        platform: process.platform,
        nodeVersion: process.version,
      },
    };
  }

  async dispose(_context: SandboxContext): Promise<void> {
    // Local workspace persists on disk; nothing to tear down.
  }
}
