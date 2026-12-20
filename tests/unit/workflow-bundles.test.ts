import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LocalScriptExecutor,
  ToolRegistry,
  resolveScriptInvocation,
  selectAutomaticWorkflow,
  WorkflowRegistry,
  buildCopilotSessionOptions,
  createHarness,
  resolveDefaultDirectories,
  type AgentRuntime,
  type StageRunRequest,
  type StageRunResponse,
} from "../../src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Fase 1 (v0.4.0): Workflows em pasta auto-contida, scriptRoot e catálogo global", () => {
  it("carrega os workflows embutidos como pastas auto-contidas e ignora overrides locais em <cwd>", async () => {
    const projectDir = await makeTempDir("devx-external-proj-");
    await mkdir(path.join(projectDir, "workflows", "quick-fix"), { recursive: true });
    await writeFile(path.join(projectDir, "workflows", "quick-fix", "workflow.toml"), "TOML inválido");
    await mkdir(path.join(projectDir, ".devx", "workflows"), { recursive: true });
    await writeFile(path.join(projectDir, ".devx", "workflows", "extra.toml"), "TOML inválido");

    const defaults = resolveDefaultDirectories(projectDir);
    expect(defaults.workflowDirs.every((d) => !d.startsWith(projectDir))).toBe(true);
    expect(defaults.agentDirs.every((d) => !d.startsWith(projectDir))).toBe(true);
    expect(defaults.skillDirs.every((d) => !d.startsWith(projectDir))).toBe(true);
    expect(defaults.toolDirs.every((d) => !d.startsWith(projectDir))).toBe(true);
    expect(defaults.mcpDirs).toEqual([]);

    const harness = createHarness({ workingDirectory: projectDir, mock: true });
    await harness.workflowRegistry.discover();

    const entries = harness.workflowRegistry.listEntries();
    expect(entries.map((e) => e.workflow.id)).toEqual([
      "architecture",
      "feature",
      "quick-fix",
      "sdd",
      "verify-and-test",
      "workflow-author",
    ]);
    for (const entry of entries) {
      expect(entry.isFolderBundle).toBe(true);
      expect(entry.sourceKind).toBe("builtin");
      expect(entry.filePath.endsWith(path.join("workflows", entry.workflow.id, "workflow.toml"))).toBe(true);
      expect(entry.scriptRoot).toBe(entry.rootDir);
    }
  });

  it("resolve agentes, skills, tools e scripts privados da pasta do workflow com cwd no projeto alvo e sem vazamento", async () => {
    const bundlesRoot = await makeTempDir("devx-bundles-");
    const projectDir = await makeTempDir("devx-target-proj-");

    // Cria um arquivo homônimo no projeto alvo para provar que scriptRoot do workflow prevalece
    await mkdir(path.join(projectDir, "scripts"), { recursive: true });
    await writeFile(path.join(projectDir, "scripts", "check.mjs"), 'console.log("WRONG_PROJECT_SCRIPT");', "utf8");
    await writeFile(path.join(projectDir, "marker.txt"), "PROJECT_MARKER", "utf8");

    const wfDir = path.join(bundlesRoot, "priv-flow");
    await Promise.all([
      mkdir(path.join(wfDir, "agents"), { recursive: true }),
      mkdir(path.join(wfDir, "skills", "priv-skill"), { recursive: true }),
      mkdir(path.join(wfDir, "tools"), { recursive: true }),
      mkdir(path.join(wfDir, "scripts"), { recursive: true }),
    ]);

    await writeFile(
      path.join(wfDir, "agents", "priv-agent.toml"),
      `id = "priv-agent"
name = "Agente Privado"
role = "specialist"
description = "Agente exclusivo do bundle"
prompt = "Você é o agente privado."
`,
      "utf8",
    );

    await writeFile(
      path.join(wfDir, "skills", "priv-skill", "SKILL.md"),
      `---
name: priv-skill
description: Skill privada do workflow
---
Instruções exclusivas do bundle.
`,
      "utf8",
    );

    await writeFile(
      path.join(wfDir, "tools", "bundle_tool.toml"),
      `id = "bundle_tool"
description = "Tool do bundle"
script = "scripts/tool.mjs"
`,
      "utf8",
    );

    await writeFile(
      path.join(wfDir, "scripts", "check.mjs"),
      `import { readFileSync } from "node:fs";
import path from "node:path";
const marker = readFileSync(path.join(process.cwd(), "marker.txt"), "utf8").trim();
console.log(JSON.stringify({ source: "BUNDLE_SCRIPT", cwd: process.cwd(), marker }));
`,
      "utf8",
    );

    await writeFile(
      path.join(wfDir, "scripts", "tool.mjs"),
      `import { readFileSync } from "node:fs";
import path from "node:path";
const marker = readFileSync(path.join(process.cwd(), "marker.txt"), "utf8").trim();
console.log("TOOL_FROM_BUNDLE:" + marker);
`,
      "utf8",
    );

    await writeFile(
      path.join(wfDir, "workflow.toml"),
      `id = "priv-flow"
name = "Workflow Privado"
description = "Bundle auto-contido"

[[stages]]
id = "pre-script"
kind = "script"
title = "Script do bundle"
script = "scripts/check.mjs"
artifact_key = "check_out"

[[stages]]
id = "work"
title = "Executar"
agent = "priv-agent"
skills = ["priv-skill"]
custom_tools = ["bundle_tool"]
prompt_template = "Saída: {{artifacts.check_out}}"

  [[stages.after]]
  name = "hook-bundle"
  script = "scripts/check.mjs"
`,
      "utf8",
    );

    // Workflow irmão NÃO deve enxergar priv-agent nem priv-skill
    const siblingDir = path.join(bundlesRoot, "sibling-flow");
    await mkdir(siblingDir, { recursive: true });
    await writeFile(
      path.join(siblingDir, "workflow.toml"),
      `id = "sibling-flow"
name = "Irmão"
description = "Tenta usar agente privado de outro workflow"

[[stages]]
id = "bad"
title = "Inválido"
agent = "priv-agent"
prompt_template = "{{task}}"
`,
      "utf8",
    );

    const captured: StageRunRequest[] = [];
    const runtime: AgentRuntime = {
      name: "spy",
      async executeStage(req): Promise<StageRunResponse> {
        captured.push(req);
        const opts = buildCopilotSessionOptions(req);
        const tool = opts.tools?.definitions?.[0];
        const toolResult = await tool?.handler?.({}, {
          sessionId: "s1",
          toolCallId: "c1",
          toolName: "bundle_tool",
          arguments: {},
        });
        return { status: "passed", output: String(toolResult), invokedSkills: [] };
      },
    };

    const harness = createHarness({
      workingDirectory: projectDir,
      workflowDirs: [bundlesRoot],
      runtime,
      scriptExecutor: new LocalScriptExecutor(),
    });

    await harness.workflowRegistry.discover();

    // Workflow manual (sem [routing]) não entra no roteamento automático
    await expect(
      harness.workflowRegistry.selectWorkflow("qualquer tarefa"),
    ).rejects.toThrow(/Nenhum workflow elegível/);

    // Workflow irmão falha validação pois priv-agent é isolado de priv-flow
    const siblingCheck = await harness.workflowRegistry.validateReferences(
      harness.workflowRegistry.get("sibling-flow")!,
      harness.agentRegistry,
      harness.skillRegistry,
      harness.toolRegistry,
      { validateToolDefinitions: true },
    );
    expect(siblingCheck.valid).toBe(false);
    expect(siblingCheck.errors.join("\n")).toContain("priv-agent");

    // priv-flow valida e executa completamente usando seus recursos privados + cwd do projeto!
    const privCheck = await harness.workflowRegistry.validateReferences(
      harness.workflowRegistry.get("priv-flow")!,
      harness.agentRegistry,
      harness.skillRegistry,
      harness.toolRegistry,
      { validateToolDefinitions: true },
    );
    expect(privCheck.valid).toBe(true);

    const state = await harness.engine.run({
      permissions: { mode: "approve-all" },
      task: "rodar bundle",
      workflowId: "priv-flow",
      workingDirectory: projectDir,
      autoApprove: true,
    });

    expect(state.status).toBe("completed");
    const checkJson = JSON.parse(state.artifacts["check_out"]!);
    expect(checkJson).toEqual({
      source: "BUNDLE_SCRIPT",
      cwd: projectDir,
      marker: "PROJECT_MARKER",
    });
    expect(captured).toHaveLength(1);
    expect(captured[0]?.agent.id).toBe("priv-agent");
    expect(captured[0]?.requiredSkills.map((s) => s.metadata.name)).toEqual(["priv-skill"]);
    expect(captured[0]?.customToolScriptRoots).toEqual({ bundle_tool: wfDir });
    expect(state.stageResults[1]?.output).toBe("TOOL_FROM_BUNDLE:PROJECT_MARKER");
  });

  it("rejeita pasta com ID diferente do manifesto e symlinks dentro do bundle", async () => {
    const root = await makeTempDir("devx-bad-bundle-");
    const mismatchDir = path.join(root, "pasta-a");
    await mkdir(mismatchDir, { recursive: true });
    await writeFile(
      path.join(mismatchDir, "workflow.toml"),
      `id = "pasta-b"
name = "Mismatch"
description = "ID diferente"
[[stages]]
id = "s"
kind = "script"
title = "S"
command = ["node", "-e", "console.log(1)"]
`,
      "utf8",
    );

    const reg = new WorkflowRegistry([root]);
    await expect(reg.discover()).rejects.toThrow(/Incompatibilidade de ID de workflow/);

    // Symlink em agents/ deve ser rejeitado
    const symRoot = await makeTempDir("devx-sym-bundle-");
    const symWf = path.join(symRoot, "sym-wf");
    const outsideAgents = await makeTempDir("devx-outside-agents-");
    await mkdir(symWf, { recursive: true });
    await writeFile(
      path.join(symWf, "workflow.toml"),
      `id = "sym-wf"
name = "Sym"
description = "Symlink"
[[stages]]
id = "s"
kind = "script"
title = "S"
command = ["node", "-e", "console.log(1)"]
`,
      "utf8",
    );
    await symlink(outsideAgents, path.join(symWf, "agents"), "junction");

    const symReg = new WorkflowRegistry([symRoot]);
    await expect(symReg.discover()).rejects.toThrow(/symlink/i);
  });
});

const manifest = `id = "demo"
name = "Demo"
description = "Demo"
[[stages]]
id = "run"
title = "Run"
agent = "developer"
prompt_template = "{{task}}"
`;

it("publica apenas descobertas completas e rejeita IDs ambíguos na mesma raiz", async () => {
  const root = await makeTempDir("devx-scan-");
  await mkdir(path.join(root, "demo"));
  await mkdir(path.join(root, "empty"));
  await writeFile(path.join(root, "demo/workflow.toml"), manifest);
  const registry = new WorkflowRegistry([root]);
  const scan = registry.discover();
  expect(registry.discover()).toBe(scan);
  await Promise.all([scan, registry.ensureDiscovered()]);
  expect(registry.list()).toHaveLength(1);
  await writeFile(path.join(root, "demo.toml"), manifest);
  await expect(registry.discover()).rejects.toThrow(/duplicado/);
  await expect(registry.ensureDiscovered()).rejects.toThrow(/duplicado/);
  const builtins = new WorkflowRegistry([root], { builtinDirs: [root] });
  await builtins.discover();
  expect(builtins.getEntry("demo")?.isFolderBundle).toBe(true);
  await rm(path.join(root, "demo.toml"));
  await symlink(path.join(root, "demo"), path.join(root, "alias"), "junction");
  await expect(registry.ensureDiscovered()).rejects.toThrow(/symlink/i);
  await rm(path.join(root, "alias"));
  await mkdir(path.join(root, "empty/workflow.toml"));
  await expect(registry.ensureDiscovered()).rejects.toThrow(/Manifesto/);
});

it("invalida o escopo ao redescobrir e não substitui recursos privados quebrados pelos globais", async () => {
  const root = await makeTempDir("devx-private-");
  const baseTools = await makeTempDir("devx-base-");
  const bundle = path.join(root, "demo");
  await mkdir(path.join(bundle, "agents"), { recursive: true });
  await mkdir(path.join(bundle, "tools"));
  await writeFile(path.join(bundle, "workflow.toml"), manifest + 'custom_tools = ["lookup"]\n');
  await writeFile(path.join(baseTools, "lookup.toml"), 'id="lookup"\ndescription="ok"\nscript="ok.mjs"');
  const agent = path.join(bundle, "agents/developer.toml");
  const tool = path.join(bundle, "tools/lookup.toml");
  await writeFile(agent, "[broken");
  await writeFile(tool, "[broken");
  await writeFile(path.join(bundle, "tools/view.toml"), "");
  const harness = createHarness({ mock: true, workingDirectory: root, workflowDirs: [root], toolDirs: [baseTools] });
  const registry = harness.workflowRegistry;
  const validate = () => registry.validateReferences(registry.get("demo")!, harness.agentRegistry,
    harness.skillRegistry, harness.toolRegistry, { validateToolDefinitions: true });
  await registry.discover();
  const check = await validate();
  expect(check.valid).toBe(false);
  for (const file of ["developer.toml", "lookup.toml", "view.toml"]) {
    expect(check.errors.join("\n")).toContain(file);
  }
  await Promise.all([rm(agent), rm(tool), rm(path.join(bundle, "tools/view.toml"))]);
  await registry.discover();
  expect((await validate()).errors).toEqual([]);
  const scoped = registry.resolveScopedRegistries(registry.getEntry("demo"), harness);
  expect(scoped.toolRegistry?.getScriptRoot("lookup")).toBeUndefined();
  const other = registry.resolveScopedRegistries(registry.getEntry("demo"), {
    ...harness, toolRegistry: new ToolRegistry([baseTools], { [baseTools]: root }),
  });
  await other.toolRegistry?.ensureDiscovered();
  expect(other.toolRegistry?.getScriptRoot("lookup")).toBe(root);
  // Links de arquivos exigem privilégio extra no Windows.
  if (process.platform !== "win32") {
    await symlink(path.join(baseTools, "lookup.toml"), tool);
    await registry.discover();
    await expect(validate()).rejects.toThrow(/inseguro/);
  }
});

it("rejeita raiz simbólica e caminhos que saem da pasta de scripts", async () => {
  const workingDirectory = await makeTempDir("devx-script-");
  const scriptRoot = path.join(workingDirectory, "bundle");
  await mkdir(scriptRoot);
  await writeFile(path.join(workingDirectory, "outside.mjs"), "");
  await symlink(workingDirectory, path.join(workingDirectory, "link"), "junction");
  for (const script of ["../outside.mjs", "..\\outside.mjs", path.join(workingDirectory, "outside.mjs")]) {
    await expect(resolveScriptInvocation({ workingDirectory, scriptRoot, script })).rejects.toThrow(/inválido/);
  }
  await expect(resolveScriptInvocation({
    workingDirectory, scriptRoot: path.join(workingDirectory, "link"), script: "outside.mjs",
  })).rejects.toThrow(/inseguro/);
});

it("usa a mesma classificação sem prévia e desempata pelo ID, excluindo rotas manuais", () => {
  const manual = [{ id: "a" }, { id: "b", routing: { complexities: [] } }];
  expect(selectAutomaticWorkflow(manual, "").selected).toBeUndefined();
  const candidates = [
    ...manual,
    { id: "z", routing: { complexities: ["standard" as const] } },
    { id: "c", routing: { complexities: ["simple" as const] } },
    { id: "d", routing: { complexities: ["standard" as const] } },
  ];
  expect(selectAutomaticWorkflow(candidates, "   ").selected?.id).toBe("d");
  expect(selectAutomaticWorkflow(candidates, "fix typo").selected?.id).toBe("c");
});
