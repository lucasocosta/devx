import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AgentRegistry,
  SkillRegistry,
  TomlValidationError,
  WorkflowDefinitionSchema,
  WorkflowRegistry,
  parseTomlString,
  resolveDefaultDirectories,
} from "../../src/index.js";

const REPO_ROOT = process.cwd();

describe("TOML workflow parsing & validation", () => {
  it("loads and validates all built-in TOML workflows and their agent/skill references", async () => {
    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const workflowRegistry = new WorkflowRegistry(dirs.workflowDirs);
    const agentRegistry = new AgentRegistry(dirs.agentDirs);
    const skillRegistry = new SkillRegistry(dirs.skillDirs);

    await Promise.all([
      workflowRegistry.discover(),
      agentRegistry.discover(),
      skillRegistry.discover(),
    ]);

    const workflows = workflowRegistry.list();
    expect(workflows.map((w) => w.id)).toEqual(["architecture", "feature", "quick-fix", "sdd"]);

    for (const wf of workflows) {
      const check = await workflowRegistry.validateReferences(wf, agentRegistry, skillRegistry);
      expect(check.errors).toEqual([]);
      expect(check.valid).toBe(true);
    }
  });

  it("rejects invalid TOML syntax with TomlValidationError", () => {
    expect(() =>
      parseTomlString(`id = "broken\nname = 123`, WorkflowDefinitionSchema, "broken.toml"),
    ).toThrow(TomlValidationError);
  });

  it("rejects duplicate stage IDs and unknown on_fail / on_reject targets", () => {
    const duplicateToml = `
id = "dup-test"
name = "Duplicate"
description = "Invalid duplicate stages"

[routing]
complexities = ["simple"]

[[stages]]
id = "step-1"
title = "Step 1"
agent = "developer"
prompt_template = "{{task}}"

[[stages]]
id = "step-1"
title = "Step 1 Duplicate"
agent = "tester"
on_fail = "missing-stage"
on_reject = "also-missing"
prompt_template = "{{task}}"
`;

    try {
      parseTomlString(duplicateToml, WorkflowDefinitionSchema);
      expect.fail("Expected TomlValidationError");
    } catch (err) {
      expect(err).toBeInstanceOf(TomlValidationError);
      const validationErr = err as TomlValidationError;
      expect(validationErr.issues.some((m) => m.includes("ID de etapa duplicado"))).toBe(true);
      expect(validationErr.issues.some((m) => m.includes("missing-stage"))).toBe(true);
      expect(validationErr.issues.some((m) => m.includes("also-missing"))).toBe(true);
    }
  });

  it("validates declarative stage inputs/outputs and rejects duplicate output keys or multiple capture outputs", () => {
    const invalidOutputsToml = `
id = "bad-outputs"
name = "Invalid Outputs"
description = "Duplicate output key and multiple capture outputs"

[routing]
complexities = ["simple"]

[[stages]]
id = "spec"
title = "Spec"
agent = "planner"
prompt_template = "{{task}}"

[[stages.outputs]]
key = "spec"
mode = "capture"

[[stages.outputs]]
key = "spec"
mode = "capture"
`;
    try {
      parseTomlString(invalidOutputsToml, WorkflowDefinitionSchema);
      expect.fail("Expected TomlValidationError");
    } catch (err) {
      expect(err).toBeInstanceOf(TomlValidationError);
      const validationErr = err as TomlValidationError;
      expect(validationErr.issues.some((m) => m.includes("saída duplicada"))).toBe(true);
      expect(validationErr.issues.some((m) => m.includes('mode="capture"'))).toBe(true);
    }
  });

  it("allows project-local .devx/workflows to override built-in TOML workflows", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-wf-override-"));
    try {
      const overrideDir = path.join(tmpDir, ".devx", "workflows");
      await mkdir(overrideDir, { recursive: true });
      await writeFile(
        path.join(overrideDir, "quick-fix.toml"),
        `
id = "quick-fix"
name = "Custom Project Quick Fix"
description = "Overridden locally"

[routing]
complexities = ["simple"]
priority = 20

[[stages]]
id = "implement"
title = "Fast Local Fix"
agent = "developer"
skills = ["typescript-engineering"]
prompt_template = "{{task}}"
`,
        "utf8",
      );

      const dirs = resolveDefaultDirectories(tmpDir);
      const registry = new WorkflowRegistry(dirs.workflowDirs);
      await registry.discover();

      const wf = registry.get("quick-fix");
      expect(wf?.name).toBe("Custom Project Quick Fix");
      expect(wf?.stages).toHaveLength(1);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
