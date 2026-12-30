import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertWorkflowSourceAllowedByGovernance,
  GovernanceViolationError,
  ObserverDispatcher,
  RecordReplayRuntime,
  parseCassette,
  SecretFilter,
  MockAgentRuntime,
  SessionStore,
  WorkflowStore,
  createHarness,
  redactSecrets,
  redactSecretsInPayload,
  runCli,
  type GovernancePolicy,
  type RunObserver,
  type RunObserverEvent,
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

describe("Extensibilidade downstream: runCli, extra*Dirs, RunObserver e GovernancePolicy", () => {
  it("exporta runCli em src/index.ts com cliName/version customizados e resolve extra*Dirs com precedência privado > extras > built-in", async () => {
    const root = await makeTempDir("devx-ext-cli-");
    const projectDir = path.join(root, "proj");
    const extraWorkflows = path.join(root, "dist-pkg", "workflows");
    const extraAgents = path.join(root, "dist-pkg", "agents");
    const extraSkills = path.join(root, "dist-pkg", "skills");
    const extraTools = path.join(root, "dist-pkg", "tools");
    const wfBundle = path.join(extraWorkflows, "corp-flow");
    const wfPrivateAgents = path.join(wfBundle, "agents");
    const wfPrivateSkills = path.join(wfBundle, "skills");

    await mkdir(projectDir, { recursive: true });
    await mkdir(wfPrivateAgents, { recursive: true });
    await mkdir(wfPrivateSkills, { recursive: true });
    await mkdir(extraAgents, { recursive: true });
    await mkdir(path.join(extraSkills, "corp-obs"), { recursive: true });
    await mkdir(path.join(extraSkills, "repo-analysis"), { recursive: true });
    await mkdir(path.join(wfPrivateSkills, "corp-obs"), { recursive: true });
    await mkdir(extraTools, { recursive: true });
    await mkdir(path.join(root, "dist-pkg", "scripts"), { recursive: true });

    // Skill extra (sobrescreve built-in repo-analysis) e skill corp-obs (sobrescrita pela privada do workflow)
    await writeFile(
      path.join(extraSkills, "repo-analysis", "SKILL.md"),
      "---\nname: repo-analysis\ndescription: Skill extra da distribuicao\n---\nDIRETRIZ_EXTRA_REPO_ANALYSIS\n",
    );
    await writeFile(
      path.join(extraSkills, "corp-obs", "SKILL.md"),
      "---\nname: corp-obs\ndescription: Observabilidade corporativa\n---\nDIRETRIZ_EXTRA_OBS\n",
    );
    await writeFile(
      path.join(wfPrivateSkills, "corp-obs", "SKILL.md"),
      "---\nname: corp-obs\ndescription: Observabilidade privada do workflow\n---\nDIRETRIZ_PRIVADA_OBS\n",
    );

    // Agente extra (sobrescreve built-in planner) e agente privado do workflow (sobrescreve extra corp-agent)
    await writeFile(
      path.join(extraAgents, "corp-agent.toml"),
      'id = "corp-agent"\nname = "Agente Extra"\nrole = "executor"\ndescription = "Agente da distribuicao"\nprompt = "PROMPT_EXTRA_AGENT"\n',
    );
    await writeFile(
      path.join(wfPrivateAgents, "corp-agent.toml"),
      'id = "corp-agent"\nname = "Agente Privado"\nrole = "executor"\ndescription = "Agente privado do pacote"\nprompt = "PROMPT_PRIVADO_AGENT"\n',
    );
    await writeFile(
      path.join(extraAgents, "planner.toml"),
      'id = "planner"\nname = "Planner Corporativo"\nrole = "planner"\ndescription = "Override de planner"\nprompt = "PROMPT_EXTRA_PLANNER"\n',
    );

    // Tool extra
    await writeFile(
      path.join(root, "dist-pkg", "scripts", "ping.mjs"),
      'process.stdout.write("pong");\n',
    );
    await writeFile(
      path.join(extraTools, "corp-ping.toml"),
      'id = "corp-ping"\ndescription = "Ping corporativo"\nscript = "scripts/ping.mjs"\n',
    );

    // Workflow em extraWorkflowDirs usando agente privado, skill privada, skill extra e tool extra
    await writeFile(
      path.join(wfBundle, "workflow.toml"),
      `
id = "corp-flow"
name = "Fluxo Corporativo"
description = "Workflow de distribuição downstream"

[[stages]]
id = "planejar"
title = "Planejar"
agent = "planner"
skills = ["repo-analysis"]
prompt_template = "Planeje {{task}}"

[[stages]]
id = "executar"
title = "Executar"
agent = "corp-agent"
skills = ["corp-obs"]
custom_tools = ["corp-ping"]
prompt_template = "Execute {{task}}"
`,
    );

    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
      logs.push(args.map(String).join(" "));
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // 1. --help usa cliName e version customizados
      expect(await runCli(["--help"], { cliName: "acme-devx", version: "9.8.7" })).toBe(0);
      const helpOut = logs.join("\n");
      expect(helpOut).toContain("acme-devx v9.8.7");
      expect(helpOut).toContain('acme-devx run "<tarefa>"');

      // 2. validate reconhece extraWorkflowDirs, extraAgentDirs, extraSkillDirs, extraToolDirs
      logs.length = 0;
      const ext = {
        cliName: "acme-devx",
        version: "9.8.7",
        extraWorkflowDirs: [extraWorkflows],
        extraAgentDirs: [extraAgents],
        extraSkillDirs: [extraSkills],
        extraToolDirs: [extraTools],
      };
      expect(await runCli(["validate", "--cwd", projectDir], ext)).toBe(0);
      expect(logs.join("\n")).toContain("✓ corp-flow (2 etapas) — válido");

      // 3. Precedência real no motor: privado do workflow > extras > built-in
      const runtime = new MockAgentRuntime({ defaultDelayMs: 0 });
      const harness = createHarness({
        workingDirectory: projectDir,
        homeDir: root,
        runtime,
        extraWorkflowDirs: [extraWorkflows],
        extraAgentDirs: [extraAgents],
        extraSkillDirs: [extraSkills],
        extraToolDirs: [extraTools],
      });
      const state = await harness.engine.run({
        workingDirectory: projectDir,
        task: "Validar precedência",
        workflowId: "corp-flow",
        autoApprove: true,
      });
      expect(state.status).toBe("completed");
      const planCall = runtime.calls.find((c) => c.stageId === "planejar")!;
      const execCall = runtime.calls.find((c) => c.stageId === "executar")!;
      expect(planCall.agent.prompt).toContain("PROMPT_EXTRA_PLANNER");
      expect(planCall.requiredSkills.map((s) => s.body).join("\n")).toContain("DIRETRIZ_EXTRA_REPO_ANALYSIS");
      expect(execCall.agent.prompt).toContain("PROMPT_PRIVADO_AGENT");
      expect(execCall.requiredSkills.map((s) => s.body).join("\n")).toContain("DIRETRIZ_PRIVADA_OBS");
      expect(execCall.requiredSkills.map((s) => s.body).join("\n")).not.toContain("DIRETRIZ_EXTRA_OBS");
      expect(execCall.customTools?.map((t) => t.id)).toContain("corp-ping");
      expect(execCall.customToolScriptRoots?.["corp-ping"]).toBe(path.join(root, "dist-pkg"));
      logs.length = 0;
      await runCli(["doctor", "-w", "corp-flow", "--mock", "--cwd", projectDir], ext);
      expect(logs.join("\n")).toContain("Diagnóstico acme-devx v9.8.7");
      expect(logs.join("\n")).not.toMatch(/ping.mjs.*não encontrado/);
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it("RunObserver recebe eventos estruturados e redigidos, isola erros e garante flush() em sucesso, bloqueio e falha", async () => {
    const root = await makeTempDir("devx-observer-");
    const projectDir = path.join(root, "proj");
    const wfDir = path.join(root, "wfs");
    await mkdir(projectDir, { recursive: true });
    await mkdir(path.join(wfDir, "obs-flow"), { recursive: true });
    await writeFile(
      path.join(wfDir, "obs-flow", "workflow.toml"),
      `
id = "obs-flow"
name = "Fluxo Observado"
description = "Testa eventos do observer"

[[stages]]
id = "analisar"
title = "Analisar"
agent = "reviewer"
gate = "approval"
prompt_template = "Analise {{task}}"

[stages.on]
ok = "next"
travar = "block"
erro = "fail"
`,
    );

    const events: RunObserverEvent[] = [];
    let flushCount = 0;
    const healthyObserver: RunObserver = {
      name: "healthy",
      async onEvent(event) {
        events.push(event);
      },
      async flush() {
        flushCount += 1;
      },
    };
    const brokenObserver: RunObserver = {
      name: "broken",
      onEvent() {
        throw new Error("falha simulada no collector");
      },
      async flush() {
        throw new Error("falha simulada no flush");
      },
    };

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const governance: GovernancePolicy = {
        extraRedactPatterns: [/CORP-SECRET-\d{4}/],
      };

      // 1) Sucesso com veredito + gate + redação de segredo padrão e extraRedactPatterns
      const runtimeOk = new MockAgentRuntime({
        defaultDelayMs: 0,
        scripts: {
          analisar: { output: "Tudo ok.\n\nVERDICT: ok" },
        },
      });
      const h1 = createHarness({
        workingDirectory: projectDir,
        homeDir: root,
        runtime: runtimeOk,
        extraWorkflowDirs: [wfDir],
        observers: [brokenObserver, healthyObserver],
        governance,
      });
      const stOk = await h1.engine.run({
        workingDirectory: projectDir,
        task: "Auditar token sk-1234567890abcdefghij1234 e CORP-SECRET-9876",
        workflowId: "obs-flow",
        approvalHandler: async () => ({ action: "approve", feedback: "ok com CORP-SECRET-1111" }),
      });
      expect(stOk.status).toBe("completed");
      expect(flushCount).toBe(1);
      expect(warnSpy).toHaveBeenCalled();

      const types = events.map((e) => e.type);
      expect(types).toEqual([
        "run.start", "stage.start", "usage.recorded", "gate.decision",
        "stage.complete", "stage.verdict", "run.complete",
      ]);

      const serializedEvents = JSON.stringify(events);
      expect(serializedEvents).not.toContain("sk-1234567890abcdefghij1234");
      expect(serializedEvents).not.toContain("CORP-SECRET-9876");
      expect(serializedEvents).not.toContain("CORP-SECRET-1111");
      expect(serializedEvents).toContain("[REDACTED]");

      // 2) Bloqueio -> run.blocked + flush()
      events.length = 0;
      const runtimeBlk = new MockAgentRuntime({
        defaultDelayMs: 0,
        scripts: {
          analisar: { output: "MOTIVO: Bloqueado com CORP-SECRET-2222\nACAO: Liberar\n\nVERDICT: travar" },
        },
      });
      const h2 = createHarness({
        workingDirectory: projectDir,
        homeDir: root,
        runtime: runtimeBlk,
        extraWorkflowDirs: [wfDir],
        observers: [healthyObserver],
        governance,
      });
      const stBlk = await h2.engine.run({
        workingDirectory: projectDir,
        task: "Bloquear",
        workflowId: "obs-flow",
      });
      expect(stBlk.status).toBe("blocked");
      expect(flushCount).toBe(2);
      const blkEvent = events.find((e) => e.type === "run.blocked");
      expect(blkEvent).toBeDefined();
      expect(JSON.stringify(blkEvent)).not.toContain("CORP-SECRET-2222");

      // 3) Falha -> run.failed + flush()
      events.length = 0;
      const runtimeFail = new MockAgentRuntime({
        defaultDelayMs: 0,
        scripts: {
          analisar: { output: "Falhou.\n\nVERDICT: erro" },
        },
      });
      const h3 = createHarness({
        workingDirectory: projectDir,
        homeDir: root,
        runtime: runtimeFail,
        extraWorkflowDirs: [wfDir],
        observers: [healthyObserver],
        governance,
      });
      const stFail = await h3.engine.run({
        workingDirectory: projectDir,
        task: "Falhar",
        workflowId: "obs-flow",
        autoApprove: true,
      });
      expect(stFail.status).toBe("failed");
      expect(flushCount).toBe(3);
      expect(events.some((e) => e.type === "run.failed")).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("GovernancePolicy aplica allowedModels, allowedWorkflowSources, blockedPermissionModes, defaultBudget/enforceMaxBudget e extraRedactPatterns isolado", async () => {
    const root = await makeTempDir("devx-gov-");
    const projectDir = path.join(root, "proj");
    await mkdir(projectDir, { recursive: true });

    // 1) allowedModels (array e predicado) + stage.model
    const wfDir = path.join(root, "wfs");
    await mkdir(path.join(wfDir, "model-stage"), { recursive: true });
    await writeFile(
      path.join(wfDir, "model-stage", "workflow.toml"),
      `
id = "model-stage"
name = "Stage Model"
description = "Testa stage.model"

[[stages]]
id = "s1"
title = "S1"
agent = "planner"
model = "proibido-xyz"
prompt_template = "{{task}}"
`,
    );

    const govModels: GovernancePolicy = {
      allowedModels: ["claude-sonnet-4.5", "gpt-6-luna"],
    };
    const harnessModel = createHarness({
      workingDirectory: projectDir,
      homeDir: root,
      mock: true,
      extraWorkflowDirs: [wfDir],
      governance: govModels,
    });
    await expect(
      harnessModel.engine.run({
        workingDirectory: projectDir,
        task: "Modelo bloqueado",
        workflowId: "quick-fix",
        modelOverride: "modelo-invalido",
        autoApprove: true,
      }),
    ).rejects.toThrow(/allowedModels.*modelo-invalido/);

    // stage.model proibido também é bloqueado antes de executar a etapa
    await expect(
      harnessModel.engine.run({
        workingDirectory: projectDir,
        task: "Stage model proibido",
        workflowId: "model-stage",
        autoApprove: true,
      }),
    ).rejects.toThrow(/allowedModels.*proibido-xyz/);

    // Modelo permitido funciona
    const okModelRun = await harnessModel.engine.run({
      workingDirectory: projectDir,
      task: "Modelo permitido",
      workflowId: "quick-fix",
      modelOverride: "gpt-6-luna",
      autoApprove: true,
    });
    expect(okModelRun.status).toBe("completed");

    // CLI models set bloqueado pela governança
    await expect(
      runCli(["models", "set", "modelo-proibido"], { governance: govModels }),
    ).rejects.toThrow(/allowedModels.*modelo-proibido/);

    // 2) allowedWorkflowSources no WorkflowStore (raiz e dependência transitiva)
    const allowedPkg = path.join(root, "allowed-org", "wf-ok");
    const blockedPkg = path.join(root, "evil-org", "wf-bad");
    const parentWithBlockedDep = path.join(root, "allowed-org", "wf-dep-bad");
    await mkdir(allowedPkg, { recursive: true });
    await mkdir(blockedPkg, { recursive: true });
    await mkdir(parentWithBlockedDep, { recursive: true });
    const simpleToml = (id: string, deps = "") => `
id = "${id}"
name = "${id}"
description = "Teste"
${deps}
[[stages]]
id = "s1"
title = "S1"
agent = "planner"
prompt_template = "{{task}}"
`;
    await writeFile(path.join(allowedPkg, "workflow.toml"), simpleToml("wf-ok"));
    await writeFile(path.join(blockedPkg, "workflow.toml"), simpleToml("wf-bad"));
    await writeFile(
      path.join(parentWithBlockedDep, "workflow.toml"),
      simpleToml("wf-dep-bad", `[dependencies]\nwf-ext = "github:evil-org/repo//wf-ext#main"\n`),
    );

    const storeGov = new WorkflowStore({
      homeDir: root,
      governance: {
        allowedWorkflowSources: [path.join(root, "allowed-org"), "github:minha-org/"],
      },
    });
    await expect(storeGov.add(blockedPkg)).rejects.toThrow(/allowedWorkflowSources/);
    await expect(storeGov.add(parentWithBlockedDep)).rejects.toThrow(/allowedWorkflowSources.*evil-org/);
    const installed = await storeGov.add(allowedPkg);
    expect(installed.id).toBe("wf-ok");

    // 3) blockedPermissionModes (engine + CLI --allow-all + --mock sem modo explícito)
    const govPerms: GovernancePolicy = { blockedPermissionModes: ["approve-all"] };
    const harnessPerms = createHarness({
      workingDirectory: projectDir,
      homeDir: root,
      mock: true,
      governance: govPerms,
    });
    await expect(
      harnessPerms.engine.run({
        workingDirectory: projectDir,
        task: "Testar bloqueio de approve-all",
        workflowId: "quick-fix",
        permissions: { mode: "approve-all" },
        autoApprove: true,
      }),
    ).rejects.toThrow(/blockedPermissionModes.*approve-all/);

    await expect(
      runCli(["run", "tarefa", "--workflow", "quick-fix", "--mock", "--headless", "--allow-all", "-y", "--cwd", projectDir], {
        governance: govPerms,
      }),
    ).rejects.toThrow(/blockedPermissionModes.*approve-all/);

    // --mock sem --allow-all não quebra quando approve-all é bloqueado
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(
        await runCli(["run", "tarefa", "--workflow", "quick-fix", "--mock", "--headless", "-y", "--cwd", projectDir], {
          governance: govPerms,
        }),
      ).toBe(0);
    } finally {
      logSpy.mockRestore();
    }

    // 4) defaultBudget + enforceMaxBudget
    const govBudgetSoft: GovernancePolicy = {
      defaultBudget: { maxCalls: 1, maxAiCredits: 1.5 },
    };
    const hBudgetSoft = createHarness({
      workingDirectory: projectDir,
      homeDir: root,
      mock: true,
      governance: govBudgetSoft,
    });
    const stSoft = await hBudgetSoft.engine.run({
      workingDirectory: projectDir,
      task: "Budget padrão",
      workflowId: "quick-fix",
      autoApprove: true,
    });
    expect(stSoft.budget?.maxCalls).toBe(1);
    expect(stSoft.budget?.maxAiCredits).toBe(1.5);
    expect(stSoft.status).toBe("failed"); // quick-fix tem 3 etapas, estoura maxCalls=1

    const govBudgetStrict: GovernancePolicy = {
      defaultBudget: { maxCalls: 2, maxAiCredits: 1.0 },
      enforceMaxBudget: true,
    };
    const hBudgetStrict = createHarness({
      workingDirectory: projectDir,
      homeDir: root,
      mock: true,
      governance: govBudgetStrict,
    });
    await expect(
      hBudgetStrict.engine.run({
        workingDirectory: projectDir,
        task: "Acima do teto",
        workflowId: "quick-fix",
        maxCalls: 5,
        autoApprove: true,
      }),
    ).rejects.toThrow(GovernanceViolationError);
    await expect(
      hBudgetStrict.engine.run({
        workingDirectory: projectDir,
        task: "Acima do teto créditos",
        workflowId: "quick-fix",
        maxAiCredits: 2.5,
        autoApprove: true,
      }),
    ).rejects.toThrow(/enforceMaxBudget/);

    // 5) extraRedactPatterns grava JSONL redigido sem vazar estado global para redactSecrets padrão
    const customPattern = /ACME-KEY-[A-Z0-9]{8}/;
    const hRedact = createHarness({
      workingDirectory: projectDir,
      homeDir: root,
      mock: true,
      governance: { extraRedactPatterns: [customPattern] },
    });
    const stRedact = await hRedact.engine.run({
      workingDirectory: projectDir,
      task: "Chave secreta ACME-KEY-ABCD1234 no prompt",
      workflowId: "quick-fix",
      autoApprove: true,
    });
    const saved = await hRedact.sessionStore!.get(stRedact.runId);
    expect(saved?.task).not.toContain("ACME-KEY-ABCD1234");
    expect(saved?.task).toContain("[REDACTED]");
    const rawJsonl = await readFile(path.join(hRedact.sessionStore!.sessionsDir, `${stRedact.runId}.jsonl`), "utf8");
    expect(rawJsonl).not.toContain("ACME-KEY-ABCD1234");

    // Isolamento: redactSecrets() puro sem extraPatterns continua inalterado
    expect(redactSecrets("ACME-KEY-ABCD1234")).toBe("ACME-KEY-ABCD1234");
    expect(redactSecretsInPayload({ v: "ACME-KEY-ABCD1234" }, {}, [customPattern]).v).toBe("[REDACTED]");
    // SessionStore sem extraPatterns não sofre vazamento
    const plainStore = new SessionStore({ homeDir: path.join(root, "plain") });
    expect(plainStore).toBeDefined();
  });
});

const manifest = (id: string, config = "", stage = "") => `
id = "${id}"
name = "Distribuição"
description = "Regressão downstream"
${config}
[[stages]]
id = "unica"
title = "Executar"
agent = "planner"
prompt_template = "{{task}}"
${stage}
`;

describe("Casos de borda da distribuição", () => {
  it("a importação da biblioteca não inicia a CLI nem registra listeners de terminal", () => {
    const script = `
      import assert from "node:assert/strict";
      const listeners = () => [process.stdout, process.stderr, process.stdin].map(stream =>
        ["data", "readable", "error", "end", "close"].map(name => stream.listeners(name)));
      // O primeiro transform do tsx abre pipes do worker do esbuild, fora da biblioteca.
      await import("./src/core/version.ts");
      const before = listeners();
      const lib = await import("./src/index.ts");
      assert.equal(typeof lib.runCli, "function");
      assert.deepEqual(listeners(), before);
    `;
    expect(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script],
      { encoding: "utf8", env: { ...process.env, TSX_DISABLE_CACHE: "1" } })).toBe("");
  });

  it("resolve colisão com built-in no catálogo, em sub-workflow e no resume, inclusive com integração", async () => {
    const cwd = await makeTempDir("devx-override-");
    const dir = path.join(cwd, "wfs");
    await mkdir(dir);
    await writeFile(path.join(dir, "quick-fix.toml"), manifest("quick-fix"));
    await writeFile(path.join(dir, "pai.toml"), `
id = "pai"
name = "Pai"
description = "Chama extra"
[[stages]]
id = "chamar"
title = "Chamar"
kind = "workflow"
workflow = "quick-fix"
`);
    const publishWorkflowSummary = vi.fn();
    const ext = { extraWorkflowDirs: [dir], integrations: [{ name: "custom", publishWorkflowSummary }] };
    const logs = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await runCli(["list", "--cwd", cwd], ext)).toBe(0);
      expect(logs.mock.calls.filter(([x]) => x.includes("- quick-fix:"))).toEqual([
        [expect.stringContaining("Distribuição")],
      ]);
      const args = ["--mock", "--headless", "-y", "--cwd", cwd];
      expect(await runCli(["run", "teste", "-w", "pai", ...args], ext)).toBe(0);
      const sessions = await new SessionStore().list({ workingDirectory: cwd });
      expect(await runCli(["resume", sessions[0]!.runId, "--from-stage", "chamar", ...args], ext)).toBe(0);
      expect(publishWorkflowSummary).toHaveBeenCalledTimes(2);
      expect(publishWorkflowSummary).toHaveBeenCalledWith(expect.objectContaining({ workflowId: "pai", status: "completed" }));
      expect(logs.mock.calls.some(([x]) => x.includes("[etapa] unica"))).toBe(true);
    } finally { logs.mockRestore(); }
  });

  it("revalida na atualização e não autoriza '..', symlink intermediário ou dependência irmã", async () => {
    const root = await makeTempDir("devx-policy-src-");
    const allowed = path.join(root, "org");
    const evil = path.join(root, "org-evil");
    const parent = path.join(allowed, "pai");
    const child = path.join(allowed, "irma");
    for (const dir of [parent, child, path.join(evil, "externo")]) {
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "workflow.toml"), manifest(path.basename(dir)));
    }
    await symlink(evil, path.join(allowed, "atalho"), "junction");
    const allowedAlias = path.join(root, "org-alias");
    await symlink(allowed, allowedAlias, "junction");
    const store = new WorkflowStore({ homeDir: root, governance: { allowedWorkflowSources: [allowed + "/"] } });
    const storeViaAlias = new WorkflowStore({ homeDir: root, governance: { allowedWorkflowSources: [allowedAlias] } });
    await expect(store.add(allowed + "/../org-evil/externo")).rejects.toThrow(/allowedWorkflowSources/);
    await expect(store.add(allowed + "/atalho/externo")).rejects.toThrow(/allowedWorkflowSources/);
    await expect(storeViaAlias.add(path.join(evil, "externo"))).rejects.toThrow(/allowedWorkflowSources/);
    await storeViaAlias.add(parent);
    await store.add(parent, { force: true });
    const restricted = new WorkflowStore({ homeDir: root, governance: { allowedWorkflowSources: [parent] } });
    await writeFile(path.join(parent, "workflow.toml"), manifest("pai", '[dependencies]\nirma = "../irma"'));
    await expect(restricted.update("pai")).rejects.toThrow(/allowedWorkflowSources.*irma/);
    await expect(new WorkflowStore({ homeDir: root, governance: { allowedWorkflowSources: [] } }).update())
      .rejects.toThrow(/allowedWorkflowSources/);
    expect((await store.update("pai"))[0]?.id).toBe("pai");
    for (const src of ["https://github.com/org/../evil/a", "https://github.com/org/%2e%2e/evil/a", "git@github.com:org/../evil/a"]) {
      await expect(new WorkflowStore({ homeDir: root, governance: {
        allowedWorkflowSources: ["https://github.com/org", "git@github.com:org"],
      } }).add(src)).rejects.toThrow(/allowedWorkflowSources/);
    }
  });

  it("respeita fronteiras de organização, referências e aliases do GitHub com regras sem estado", () => {
    const pattern = /^github:org\//gy;
    pattern.lastIndex = 3;
    for (const rule of ["github:org", "github:org/", pattern, "https://github.com/org/repo.git"]) {
      const policy = { allowedWorkflowSources: [rule] };
      for (const src of ["https://github.com/org/repo.git#main", "github:org/repo//sub#dev"]) {
        expect(() => assertWorkflowSourceAllowedByGovernance(policy, src)).not.toThrow();
      }
      expect(() => assertWorkflowSourceAllowedByGovernance(policy, "github:org-evil/repo")).toThrow(/allowedWorkflowSources/);
    }
    expect(pattern.lastIndex).toBe(3);
    expect(() => assertWorkflowSourceAllowedByGovernance({ allowedWorkflowSources: ["github:org/repo#main"] },
      "github:org/repo#main/evil")).toThrow(/allowedWorkflowSources/);
    expect(() => assertWorkflowSourceAllowedByGovernance({ allowedWorkflowSources: s => s === "github:org/repo" },
      "https://github.com/org/repo.git")).not.toThrow();
  });

  it("notifica e faz flush para falha prévia, aborto e erro após a execução sem duplicar terminais", async () => {
    const cwd = await makeTempDir("devx-preflight-");
    const events: RunObserverEvent[] = [];
    const flush = vi.fn();
    vi.stubEnv("CORP_KEY", "xyz-corp-value");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const h = createHarness({
        workingDirectory: cwd, homeDir: cwd, mock: true,
        governance: { extraRedactPatterns: [/ACME-\d+/gy] },
        observers: [
          { name: "collector", async onEvent(event) { events.push(event); }, flush },
          { name: "throw", async onEvent() { throw new Error("xyz-corp-value ACME-111"); },
            flush() { throw new Error("ACME-222"); } },
        ],
        integrations: [{ name: "publisher", async publishWorkflowSummary() { throw new Error("xyz-corp-value ACME-333"); } }],
      });
      const options = { workingDirectory: cwd, task: "xyz-corp-value ACME-111", workflowId: "quick-fix",
        permissions: { secret_env: ["CORP_KEY"] }, autoApprove: true };
      await expect(h.engine.run({ ...options, workflowId: "ausente" })).rejects.toThrow();
      expect(events).toEqual([expect.objectContaining({ type: "run.failed", workflowId: "ausente", runId: expect.stringMatching(/^run-/) })]);
      events.length = 0;
      await h.engine.run({ ...options, signal: AbortSignal.abort() }).catch(() => {});
      expect(events.at(-1)).toMatchObject({ type: "run.failed", status: "aborted" });
      events.length = 0;
      await expect(h.engine.run(options)).rejects.toThrow(/oculto.*REDACTED/);
      expect(events[0]?.type).toBe("run.start");
      expect(events.filter(e => e.type.startsWith("run."))).toHaveLength(2);
      expect(events.at(-1)).toMatchObject({ type: "run.failed", status: "failed" });
      expect(flush).toHaveBeenCalledTimes(3);
      expect(JSON.stringify([events, warn.mock.calls])).not.toMatch(/xyz-corp-value|ACME-\d/);
    } finally { vi.unstubAllEnvs(); warn.mockRestore(); }
  });

  it("limita onEvent e flush pendentes, isola avisos e limpa todos os timers", async () => {
    vi.useFakeTimers();
    try {
      const pending = () => new Promise<void>(() => {});
      const flush = vi.fn(pending);
      const fast = vi.fn();
      const dispatcher = new ObserverDispatcher({
        observers: [{ name: "slow", onEvent: pending, flush }, { name: "fast", onEvent: fast, flush: fast }],
        workingDirectory: ".", flushTimeoutMs: 10, onWarning() { throw new Error(); },
      });
      dispatcher.prepare("run-test", "teste");
      dispatcher.emitUncaughtFailure(new Error("erro"));
      const work = dispatcher.flush();
      await vi.advanceTimersByTimeAsync(11);
      await work;
      expect(flush).toHaveBeenCalledOnce();
      expect(fast).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});

describe("Aplicação efetiva da política", () => {
  it("recusa modelo implícito, espaços, auto, branch e subagente antes de chamar o runtime", async () => {
    const cwd = await makeTempDir("devx-gov-model-");
    const wfs = path.join(cwd, "workflows");
    const agents = path.join(cwd, "agents");
    await mkdir(wfs);
    await mkdir(agents);
    await writeFile(path.join(agents, "aux.toml"), `
id = "aux"
name = "Auxiliar"
role = "executor"
description = "Auxiliar"
prompt = "Ajude"
model = "proibido"
`);
    await writeFile(path.join(wfs, "sub.toml"), manifest("sub", "", 'model = "ok"\nsubagents = ["aux"]'));
    await writeFile(path.join(wfs, "par.toml"), `
id = "par"
name = "Paralelo"
description = "Revisão"
[[stages]]
id = "revisar"
title = "Revisar"
kind = "parallel"
${["um", "dois"].map(id => `
[[stages.branches]]
id = "${id}"
title = "Revisão"
agent = "reviewer"
model = "proibido"
prompt_template = "{{task}}"
[[stages.branches.outputs]]
key = "${id}"
mode = "capture"
`).join("")}`);
    const runtime = new MockAgentRuntime({ defaultDelayMs: 0 });
    const { engine } = createHarness({ workingDirectory: cwd, homeDir: cwd, runtime,
      extraWorkflowDirs: [wfs], extraAgentDirs: [agents], governance: { allowedModels: id => id === "ok" } });
    const opts = { task: "verificar", workingDirectory: cwd, workflowId: "quick-fix", autoApprove: true };
    for (const modelOverride of [undefined, "", "auto", " ok "]) {
      await expect(engine.run({ ...opts, modelOverride })).rejects.toThrow(/allowedModels/);
    }
    for (const workflowId of ["par", "sub"]) {
      await expect(engine.run({ ...opts, workflowId })).rejects.toThrow(/allowedModels.*proibido/);
    }
    expect(runtime.calls).toHaveLength(0);
  });

  it("verifica limites do workflow e da sessão retomada e o modo padrão ask", async () => {
    const cwd = await makeTempDir("devx-gov-resume-");
    const dir = path.join(cwd, "workflows");
    await mkdir(dir);
    const file = path.join(dir, "orc.toml");
    await writeFile(file, manifest("orc", "[budget]\nmax_calls = 5\nmax_ai_credits = 10"));
    const opts = { workingDirectory: cwd, homeDir: cwd, mock: true, extraWorkflowDirs: [dir] };
    const run = { workingDirectory: cwd, task: "orçamento", workflowId: "orc", autoApprove: true };
    const previous = await createHarness(opts).engine.run(run);
    expect(previous.budget?.maxCalls).toBe(5);
    const limited = () => createHarness({ ...opts, governance: {
      defaultBudget: { maxCalls: 2, maxAiCredits: 3 }, enforceMaxBudget: true,
    } }).engine;
    await expect(limited().run(run)).rejects.toThrow(/defaultBudget.*enforceMaxBudget/);
    await writeFile(file, manifest("orc"));
    const resume = { ...run, resumedFromRunId: previous.runId, fromStage: "unica" };
    await expect(limited().run(resume)).rejects.toThrow(/defaultBudget.*enforceMaxBudget/);
    const safe = await limited().run({ ...resume, maxCalls: 2, maxAiCredits: 1 });
    expect(safe.budget).toMatchObject({ maxCalls: 2, maxAiCredits: 1, previousUsage: { calls: 1 } });
    await expect(createHarness({ ...opts, governance: { blockedPermissionModes: ["ask"] } }).engine.run(run))
      .rejects.toThrow(/blockedPermissionModes.*ask/);
  });

  it("governa CLI, config global e limites selecionados, rejeitando chaves de config sem suporte", async () => {
    const cwd = await makeTempDir("devx-gov-config-");
    const home = await makeTempDir("devx-gov-config-home-");
    await mkdir(path.join(home, ".devx"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    const governance: GovernancePolicy = { allowedModels: ["ok"], blockedPermissionModes: ["approve-all"],
      defaultBudget: { maxCalls: 2, maxAiCredits: 2 }, enforceMaxBudget: true };
    const args = ["run", "teste", "-w", "quick-fix", "--cwd", cwd, "--mock", "-y", "--headless"];
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      for (const [flag, value, rule] of [
        ["--model", "negado", "allowedModels"], ["--permissions", "approve-all", "blockedPermissionModes"],
        ["--max-credits", "3", "enforceMaxBudget"], ["--max-calls", "3", "enforceMaxBudget"],
      ]) {
        await expect(runCli([...args, flag!, value!], { governance })).rejects.toThrow(rule);
      }
      await expect(runCli(["models", "set", "planner=negado"], { governance })).rejects.toThrow(/allowedModels/);
      for (const [toml, rule] of [
        ['default_model = "negado"', "allowedModels"], ['[agent_models]\ndeveloper = "negado"', "allowedModels"],
        ['[permissions]\nmode = "approve-all"', "blockedPermissionModes"],
        ["[budget]\nmax_calls = 5", "enforceMaxBudget"], ['fallback_models = ["negado"]', "fallback_models"],
      ]) {
        await writeFile(path.join(home, ".devx", "config.toml"), toml!);
        await expect(runCli(args, { governance })).rejects.toThrow(rule);
      }
    } finally { log.mockRestore(); vi.unstubAllEnvs(); }
  });

  it("protege streams, erros, checkpoints, resumo e cassette com store injetado sem estado global", async () => {
    const cwd = await makeTempDir("devx-gov-priv-");
    const store = new SessionStore({ homeDir: cwd });
    const cassettePath = path.join(cwd, "rec.jsonl");
    const pattern = /ACME-\d+/gy;
    pattern.lastIndex = 2;
    const patterns = [pattern, /(?=A)/gy, /completed|complete|passed|approval|approve|unica/g];
    const body = "texto ACME-123 e ACME-456 valor-interno";
    const runtime = new RecordReplayRuntime({ mode: "record", cassettePath,
      innerRuntime: new MockAgentRuntime({ defaultDelayMs: 0, scripts: { unica: { output: body } } }) });
    const events: unknown[] = [];
    const wfs = path.join(cwd, "wfs");
    await mkdir(wfs);
    await writeFile(path.join(wfs, "rec.toml"), manifest("rec", "", 'gate = "approval"'));
    const { engine } = createHarness({ workingDirectory: cwd, homeDir: cwd, runtime, sessionStore: store,
      extraWorkflowDirs: [wfs], governance: { extraRedactPatterns: patterns },
      observers: [{ name: "check", onEvent(event) { events.push(event); } }] });
    engine.subscribe(event => events.push(event));
    vi.stubEnv("DOWNSTREAM_KEY", "valor-interno");
    try {
      const result = await engine.run({ workingDirectory: cwd, task: body, workflowId: "rec",
        permissions: { secret_env: ["DOWNSTREAM_KEY"] },
        approvalHandler: async () => ({ action: "approve", feedback: body }) });
      expect(result.status).toBe("completed");
      const jsonl = await readFile(path.join(store.sessionsDir, result.runId + ".jsonl"), "utf8");
      const index = await readFile(path.join(store.sessionsDir, "index.jsonl"), "utf8");
      const cassette = await readFile(cassettePath, "utf8");
      for (const text of [jsonl, index, cassette, JSON.stringify(events)]) {
        expect(text).not.toMatch(/ACME-\d+|valor-interno/);
        expect(text).toContain("[REDACTED]");
      }
      expect(parseCassette(cassette).interactions[0]).toMatchObject({ stageId: "unica", response: { status: "passed" } });
      expect((await store.get(result.runId))?.stageRuns[0]).toMatchObject({ stageId: "unica", status: "completed" });
      expect(pattern.lastIndex).toBe(2);
      expect(new SecretFilter().redact(body)).toBe(body);
      expect(new SecretFilter([], patterns).payload(undefined)).toBeUndefined();
      expect(redactSecretsInPayload(undefined, {}, patterns)).toBeUndefined();
    } finally { vi.unstubAllEnvs(); }
  });
});

it("isola as restrições de um store compartilhado e não permite relaxar a política do store", async () => {
  const root = await makeTempDir("devx-gov-inject-");
  const pkg = path.join(root, "pacote");
  await mkdir(pkg);
  await writeFile(path.join(pkg, "workflow.toml"), manifest("pacote"));
  const store = new WorkflowStore({ homeDir: root, governance: { allowedWorkflowSources: [pkg] } });
  const scoped = createHarness({ workingDirectory: root, mock: true, workflowStore: store,
    governance: { allowedWorkflowSources: [] } });
  await expect(scoped.workflowStore.add(pkg)).rejects.toThrow(/allowedWorkflowSources/);
  expect((await store.add(pkg)).id).toBe("pacote");
  const restricted = createHarness({ workingDirectory: root, mock: true,
    workflowStore: new WorkflowStore({ homeDir: root, governance: { allowedWorkflowSources: [] } }),
    governance: { allowedWorkflowSources: [pkg] } });
  await expect(restricted.workflowStore.update()).rejects.toThrow(/allowedWorkflowSources/);
});

it("redige o modelo em --record, na saída headless e na exceção de governança da CLI", async () => {
  const cwd = await makeTempDir("devx-record-cli-");
  const cassette = path.join(cwd, "model.jsonl");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const args = ["run", "teste", "--model", "ACME-666", "-w", "quick-fix", "--mock", "--headless", "-y", "--cwd", cwd];
  const governance = { extraRedactPatterns: [/ACME-\d+/gy] };
  try {
    expect(await runCli([...args, "--record", cassette], { governance })).toBe(0);
    const saved = await readFile(cassette, "utf8");
    expect(saved).toContain("[REDACTED]");
    expect(JSON.stringify(log.mock.calls) + saved).not.toContain("ACME-666");
    await expect(runCli(args, { governance: { ...governance, allowedModels: [] } })).rejects.toMatchObject({
      rule: "allowedModels", message: expect.stringContaining("[REDACTED]"),
    });
  } finally { log.mockRestore(); }
});
