import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  LocalScriptExecutor,
  MockAgentRuntime,
  MockScriptExecutor,
  TomlValidationError,
  WorkflowDefinitionSchema,
  createHarness,
  parseTomlString,
} from "../../src/index.js";

describe("Fase 2: Stage Hooks (before / after validators)", () => {
  it("runs after validator before gate, retries automatically on failure with feedback, and revalidates manual gate edits", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-hooks-after-"));
    try {
      await mkdir(path.join(tmpDir, ".devx", "scripts"), { recursive: true });
      await mkdir(path.join(tmpDir, ".devx", "workflows"), { recursive: true });

      await writeFile(
        path.join(tmpDir, ".devx", "scripts", "validate-spec.mjs"),
        `import fs from "node:fs";
const input = JSON.parse(fs.readFileSync(0, "utf8"));
const spec = input.artifacts?.spec ?? input.output ?? "";
if (!spec.includes("RF-01")) {
  process.stderr.write("Spec precisa conter ao menos RF-01");
  process.exit(1);
}
process.stdout.write("Spec válida!");
`,
        "utf8",
      );

      await writeFile(
        path.join(tmpDir, ".devx", "workflows", "validated-spec.toml"),
        `
id = "validated-spec"
name = "Spec com Validador"
description = "Testa hook after substituindo/complementando validação de artefatos"

[artifacts]
dir = ".devx/specs/{{run_slug}}"

[routing]
complexities = ["simple"]

[[stages]]
id = "spec"
title = "Especificação"
agent = "planner"
gate = "approval"
max_attempts = 3
prompt_template = "Gere spec para {{task}}.\\n{{feedback}}"

[[stages.outputs]]
key = "spec"
path = "{{artifacts_dir}}/spec.md"
mode = "capture"

[[stages.after]]
name = "checar-rf"
script = ".devx/scripts/validate-spec.mjs"
`,
        "utf8",
      );

      const gateCalls: number[] = [];
      const runtime = new MockAgentRuntime({
        scripts: {
          "spec#1": { output: "## Objetivo\nSem código de requisito." },
          "spec#2": { output: "## Objetivo\nCom RF-01 válido." },
          "spec#3": { output: "## Objetivo\nCom RF-01 restaurado após edição inválida." },
        },
      });

      const { engine } = createHarness({
        workingDirectory: tmpDir,
        workflowDirs: [path.join(tmpDir, ".devx", "workflows")],
        runtime,
        scriptExecutor: new LocalScriptExecutor(),
      });

      const state = await engine.run({
        permissions: { mode: "approve-all" },
        task: "Testar hook after",
        workflowId: "validated-spec",
        workingDirectory: tmpDir,
        approvalHandler: async (req) => {
          gateCalls.push(req.attempt);
          if (req.attempt === 2 && req.producedArtifacts?.[0]?.path) {
            // Manual edit removes RF-01 -> post-gate revalidation must catch it and retry!
            await writeFile(req.producedArtifacts[0].path, "## Objetivo\nEdição sem código.", "utf8");
          }
          return { action: "approve" };
        },
      });

      expect(state.status).toBe("completed");
      // Attempt #1 failed after-hook BEFORE reaching gate -> gate was never called for attempt 1!
      expect(gateCalls).toEqual([2, 3]);
      expect(runtime.calls).toHaveLength(3);
      expect(runtime.calls[1]?.prompt).toContain("Spec precisa conter ao menos RF-01");
      expect(state.artifacts["spec"]).toContain("RF-01 restaurado");
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("runs before hook before agent execution and skips LLM call if before hook fails", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-hooks-before-"));
    try {
      await mkdir(path.join(tmpDir, ".devx", "scripts"), { recursive: true });
      await mkdir(path.join(tmpDir, ".devx", "workflows"), { recursive: true });

      await writeFile(
        path.join(tmpDir, ".devx", "scripts", "precheck.mjs"),
        `process.stderr.write("Pré-requisito ausente");
process.exit(1);
`,
        "utf8",
      );

      await writeFile(
        path.join(tmpDir, ".devx", "workflows", "before-fail.toml"),
        `
id = "before-fail"
name = "Before Fail"
description = "Testa falha no hook before"

[routing]
complexities = ["simple"]

[[stages]]
id = "implement"
title = "Implementar"
agent = "developer"
max_attempts = 1
prompt_template = "{{task}}"

[[stages.before]]
name = "precheck"
script = ".devx/scripts/precheck.mjs"
`,
        "utf8",
      );

      const runtime = Object.assign(new MockAgentRuntime(), { start: vi.fn(async () => {}) });
      const listModels = vi.spyOn(runtime, "listModels");
      const { engine } = createHarness({
        workingDirectory: tmpDir,
        workflowDirs: [path.join(tmpDir, ".devx", "workflows")],
        runtime,
        scriptExecutor: new LocalScriptExecutor(),
      });

      const state = await engine.run({
        permissions: { mode: "approve-all" },
        task: "Testar before",
        modelOverride: "test",
        reasoningEffortOverride: "high",
        workflowId: "before-fail",
        workingDirectory: tmpDir,
        autoApprove: true,
      });

      expect(state.status).toBe("failed");
      // Before hook failed -> agent executeStage was NEVER called!
      expect(runtime.calls).toHaveLength(0);
      expect(runtime.start).not.toHaveBeenCalled();
      expect(listModels).not.toHaveBeenCalled();
      expect(state.artifacts).toEqual({});
      expect(state.stageResults[0]?.error).toContain('Hook before "precheck" falhou');

      // Schema rejects hook without script/command
      expect(() =>
        parseTomlString(
          `
id = "bad-hook"
name = "Bad Hook"
description = "Bad"
[routing]
complexities = ["simple"]
[[stages]]
id = "s"
title = "S"
agent = "developer"
prompt_template = "{{task}}"
[[stages.after]]
name = "empty"
`,
          WorkflowDefinitionSchema,
        ),
      ).toThrow(TomlValidationError);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});

const header = `
id = "hooks"
name = "Hooks"
description = "Hooks"
[routing]
complexities = ["simple"]
[[stages]]
id = "generate"
kind = "script"
title = "Generate"
command = ["generate"]
`;

async function fixture(stage: string) {
  const workingDirectory = await mkdtemp(path.join(os.tmpdir(), "devx-hooks-"));
  const workflows = path.join(workingDirectory, ".devx", "workflows");
  await mkdir(workflows, { recursive: true });
  await writeFile(path.join(workflows, "hooks.toml"), header + stage);
  return {
    workingDirectory, workflowDirs: [workflows], workflowId: "hooks", task: "test",
    cleanup: () => rm(workingDirectory, { recursive: true, force: true }),
  };
}

const reportOutput = `
[[stages.outputs]]
key = "report"
mode = "file"
path = "report.md"
`;

it.each(["before", "after"])("rejects empty and duplicate trimmed names in %s", phase => {
  const hook = (name: string) => `[[stages.${phase}]]\nname = "${name}"\ncommand = ["test"]\n`;
  for (const hooks of [hook(" "), hook("lint") + hook(" lint ")]) {
    expect(() => parseTomlString(header + hooks, WorkflowDefinitionSchema)).toThrow(TomlValidationError);
  }
});

it("requires the script to update files prepared by before", async () => {
  const { cleanup, ...options } = await fixture('max_attempts = 1\n' + reportOutput + `
[[stages.before]]
name = "prepare"
command = ["prepare"]
`);
  try {
    const scriptExecutor = new MockScriptExecutor({
      prepare: async () => {
        await writeFile(path.join(options.workingDirectory, "report.md"), "template");
        return {};
      },
    });
    const { engine } = createHarness({ ...options, mock: true, scriptExecutor });
    const state = await engine.run(options);
    expect(state.stageResults[0]?.error).toContain("não foi atualizado");
    expect(state.artifacts).toEqual({});
  } finally { await cleanup(); }
});

it.each(["edit", "remove", "create"])("refreshes after hooks and rechecks optional files on gate %s", async action => {
  const { cleanup, ...options } = await fixture('gate = "approval"\n' + reportOutput + `
required = false
[[stages.after]]
name = "format"
command = ["format"]
[[stages.after]]
name = "check"
command = ["check"]
`);
  try {
    const report = path.join(options.workingDirectory, "report.md");
    const seen: unknown[] = [];
    const scriptExecutor = new MockScriptExecutor({
      generate: async () => {
        if (action !== "create") await writeFile(report, "draft");
        return { stdout: "diagnostic" };
      },
      format: async req => {
        if (JSON.parse(req.stdin!).artifacts.report === "draft") await writeFile(report, "formatted");
        return {};
      },
      check: req => {
        seen.push(JSON.parse(req.stdin!).artifacts);
        return {};
      },
    });
    const { engine } = createHarness({ ...options, mock: true, scriptExecutor });
    const state = await engine.run({ ...options, approvalHandler: async req => {
      expect(req.output).toBe(action === "create" ? "diagnostic" : "formatted");
      if (action === "remove") await rm(report);
      else await writeFile(report, "edited");
      return { action: "approve" };
    } });
    expect(state.status).toBe("completed");
    const expected = action === "remove" ? {} : { report: "edited" };
    expect(seen).toEqual([action === "create" ? {} : { report: "formatted" }, expected]);
    expect(state.artifacts).toEqual(expected);
    expect(state.stageResults[0]?.output).toBe("diagnostic");
  } finally { await cleanup(); }
});

it.each(["before", "after"])("passes %s failure to on_fail and stops at max_attempts without publication", async phase => {
  const { cleanup, ...options } = await fixture(`
[[stages]]
id = "review"
title = "Review"
agent = "planner"
prompt_template = "{{task}}"
gate = "approval"
on_fail = "generate"
max_attempts = 2
[[stages.outputs]]
key = "review"
mode = "capture"
path = "review.md"
[[stages.${phase}]]
name = "check"
command = ["check"]
`);
  try {
    const scriptExecutor = new MockScriptExecutor({ check: { exitCode: 1, stderr: "fix report" } });
    const { engine } = createHarness({ ...options, mock: true, scriptExecutor });
    const events: string[] = [];
    engine.subscribe(ev => {
      if (ev.type === "artifact.saved" || ev.type === "gate.requested") events.push(ev.type);
    });
    const state = await engine.run({ ...options, autoApprove: true });
    expect(state.status).toBe("failed");
    expect(state.stageResults.map(r => r.stageId)).toEqual(["generate", "review", "generate", "review"]);
    const retry = scriptExecutor.calls.find(req => req.label === "generate#2")!;
    expect(JSON.parse(retry.stdin!).feedback).toContain(`Hook ${phase} "check" falhou`);
    expect(JSON.parse(retry.stdin!).feedback).toContain("fix report");
    expect(state.artifacts).toEqual({});
    expect(events).toEqual([]);
  } finally { await cleanup(); }
});

it("rejects a capture when after removes a required section before approval", async () => {
  const { cleanup, ...options } = await fixture(`
max_attempts = 1
gate = "approval"
[[stages.outputs]]
key = "report"
mode = "capture"
path = "report.md"
required_sections = ["## Data"]
[[stages.after]]
name = "format"
command = ["format"]
`);
  try {
    const scriptExecutor = new MockScriptExecutor({
      generate: { stdout: "## Data\nDraft" },
      format: async () => {
        await writeFile(path.join(options.workingDirectory, "report.md"), "No heading");
        return {};
      },
    });
    const { engine } = createHarness({ ...options, mock: true, scriptExecutor });
    const events: string[] = [];
    engine.subscribe(ev => events.push(ev.type));
    const state = await engine.run({ ...options, autoApprove: true });
    expect(state.status).toBe("failed");
    expect(state.stageResults[0]?.error).toContain("## Data");
    expect(state.artifacts).toEqual({});
    expect(events).not.toContain("gate.requested");
    expect(events).not.toContain("artifact.saved");
  } finally { await cleanup(); }
});
