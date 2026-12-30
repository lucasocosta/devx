import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCliArgs, runCli } from "../../src/cli.js";
import { createEmptyUsageMetrics, SessionStore, type SessionRecord } from "../../src/index.js";

let projectDir: string;
let otherProjectDir: string;

beforeEach(async () => {
  projectDir = await mkdtemp(path.join(os.tmpdir(), "devx-cli-hist-a-"));
  otherProjectDir = await mkdtemp(path.join(os.tmpdir(), "devx-cli-hist-b-"));
});

afterEach(async () => {
  await rm(projectDir, { recursive: true, force: true });
  await rm(otherProjectDir, { recursive: true, force: true });
});

describe("CLI history and resume commands", () => {
  it("parses history, sessions alias, resume, and history flags cleanly", () => {
    const h = parseCliArgs(["history", "stats", "--all", "--days", "7", "--include-simulated", "--json"]);
    expect(h.command).toBe("history");
    expect(h.subArgs).toEqual(["stats"]);
    expect(h.all).toBe(true);
    expect(h.days).toBe(7);
    expect(h.includeSimulated).toBe(true);
    expect(h.json).toBe(true);

    const s = parseCliArgs(["sessions", "--limit", "5", "--status", "failed", "--real-only"]);
    expect(s.command).toBe("history");
    expect(s.limit).toBe(5);
    expect(s.statusFilter).toBe("failed");
    expect(s.realOnly).toBe(true);

    const r1 = parseCliArgs(["resume", "run-abc123", "--from-stage", "test", "--mock", "--headless", "-y"]);
    expect(r1.command).toBe("resume");
    expect(r1.resumeTarget).toBe("run-abc123");
    expect(r1.fromStage).toBe("test");
    expect(r1.mock).toBe(true);

    const r2 = parseCliArgs(["history", "resume", "run-xyz789", "--new-run"]);
    expect(r2.command).toBe("resume");
    expect(r2.resumeTarget).toBe("run-xyz789");
    expect(r2.newRun).toBe(true);
    expect(() => parseCliArgs(["run", "tarefa", "--new-run"])).toThrow();

    expect(() => parseCliArgs(["history", "--limit", "0"])).toThrow(/Valor inválido para --limit/);
    expect(() => parseCliArgs(["history", "--status", "bogus"])).toThrow(/Valor inválido para --status/);
  });

  it("records a headless run and inspects it via history list, show, stats, delete, and prune", async () => {
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
      logs.push(args.map(String).join(" "));
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      // 1. Execute a headless mock workflow
      const runCode = await runCli([
        "run",
        "Corrigir bug no parser",
        "--workflow",
        "quick-fix",
        "--mock",
        "--headless",
        "-y",
        "--cwd",
        projectDir,
      ]);
      expect(runCode).toBe(0);

      // 2. List project history
      logs.length = 0;
      const listCode = await runCli(["history", "--cwd", projectDir]);
      expect(listCode).toBe(0);
      const listOutput = logs.join("\n");
      expect(listOutput).toContain("Histórico de sessões");
      expect(listOutput).toContain("quick-fix");
      expect(listOutput).toContain("Corrigir bug no parser");
      expect(listOutput).toContain("[mock]");

      // 3. Get runId via JSON list
      logs.length = 0;
      expect(await runCli(["history", "list", "--cwd", projectDir, "--json"])).toBe(0);
      const summaries = JSON.parse(logs.join("\n")) as Array<{ runId: string; workflowId: string }>;
      expect(summaries).toHaveLength(1);
      const runId = summaries[0]!.runId;

      // 4. Show session details (both human and JSON via prefix)
      logs.length = 0;
      expect(await runCli(["history", "show", runId.slice(4, 10)])).toBe(0);
      const showText = logs.join("\n");
      expect(showText).toContain(`Sessão ${runId}`);
      expect(showText).toContain("Métricas de uso e gastos:");
      expect(showText).toContain("Passos executados");

      logs.length = 0;
      expect(await runCli(["history", "show", runId, "--json"])).toBe(0);
      const detail = JSON.parse(logs.join("\n")) as SessionRecord;
      expect(detail.runId).toBe(runId);
      expect(detail.usage.calls).toBeGreaterThan(0);

      // 5. Stats exclude simulated runs by default, include with --include-simulated
      logs.length = 0;
      expect(await runCli(["history", "stats", "--cwd", projectDir])).toBe(0);
      expect(logs.join("\n")).toContain("sessão simulada foi ignorada");

      logs.length = 0;
      expect(await runCli(["history", "stats", "--cwd", projectDir, "--include-simulated"])).toBe(0);
      const statsOutput = logs.join("\n");
      expect(statsOutput).toContain("Sessões:       1");
      expect(statsOutput).toContain("quick-fix");
      expect(statsOutput).toContain("Por modelo:");

      // 6. Other project sees empty history unless --all is passed
      logs.length = 0;
      expect(await runCli(["history", "--cwd", otherProjectDir])).toBe(0);
      expect(logs.join("\n")).toContain("(nenhuma sessão registrada)");

      logs.length = 0;
      expect(await runCli(["history", "--cwd", otherProjectDir, "--all"])).toBe(0);
      expect(logs.join("\n")).toContain(runId);

      // 7. Delete session
      logs.length = 0;
      expect(await runCli(["history", "delete", runId])).toBe(0);
      expect(logs.join("\n")).toContain(`Sessão "${runId}" removida`);
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it("resumes a failed session via `devx resume <runId>` starting from the failed stage", async () => {
    const store = new SessionStore();
    const failedSession: SessionRecord = {
      version: 1,
      runId: "run-fail9999",
      workingDirectory: projectDir,
      task: "Adicionar filtros na listagem",
      workflowId: "feature",
      workflowName: "Entrega de Funcionalidade",
      complexity: "standard",
      runtimeName: "mock",
      simulated: true,
      sandboxKind: "local",
      status: "failed",
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 12_000,
      usage: {
        aiCredits: 0.03,
        aiCreditsReportedCalls: 2,
        aiCreditsStatus: "complete",
        premiumCost: 0,
        inputTokens: 900,
        outputTokens: 300,
        cacheReadTokens: 0,
        reasoningTokens: 0,
        calls: 2,
      },
      modelsUsed: ["mock-model"],
      usageByModel: {},
      stages: [
        { id: "plan", title: "Analisar e Planejar", agent: "planner", gate: "approval", status: "completed" },
        { id: "implement", title: "Implementar", agent: "developer", gate: "none", status: "completed" },
        { id: "test", title: "Testar", agent: "tester", gate: "none", status: "failed" },
        { id: "review", title: "Revisar", agent: "reviewer", gate: "approval", status: "pending" },
      ],
      stageRuns: [],
      timeline: [],
      artifacts: {
        plan: "## Plano salvo anteriormente",
        implementation: "Implementação concluída anteriormente",
      },
      artifactRecords: {
        plan: { key: "plan", content: "## Plano salvo anteriormente", stageId: "plan", source: "stage-capture" },
        implementation: {
          key: "implementation",
          content: "Implementação concluída anteriormente",
          stageId: "implement",
          source: "stage-capture",
        },
      },
      loadedAgents: ["planner", "developer"],
      loadedSkills: [],
      interventions: [],
      decisions: [],
      error: "Testes falharam",
    };
    await store.save(failedSession);

    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
      logs.push(args.map(String).join(" "));
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const code = await runCli(["resume", "fail9999", "--mock", "--headless", "-y"]);
      expect(code).toBe(0);
      const output = logs.join("\n");
      expect(output).toContain('[retomada] sessão run-fail9999 → etapa "test"');
      expect(output).toContain("[etapa] test");
      expect(output).not.toContain("[etapa] plan (");
      expect(output).not.toContain("[etapa] implement (");
      expect(output).toContain("[fim] workflow concluído");

      const allAfter = await store.list({ workingDirectory: projectDir });
      expect(allAfter).toHaveLength(1);
      const resumed = allAfter.find((s) => s.runId === "run-fail9999");
      expect(resumed).toBeDefined();
      expect(resumed!.status).toBe("completed");
      expect(resumed!.resumeCount).toBe(1);
      logs.length = 0;
      expect(await runCli(["history", "show", "run-fail9999"])).toBe(0);
      const showResumed = logs.join("\n");
      expect(showResumed).toContain("Retomadas:  1 na mesma execução");
      expect(showResumed).toContain('── Retomando em "Testar e Verificar" (#1) ──');
      expect(showResumed.indexOf('── Retomando em "Testar e Verificar" (#1) ──')).toBeLessThan(
        showResumed.indexOf("✓ Testar e Verificar (test)"),
      );
      await rm(projectDir, { recursive: true, force: true });
      expect(await runCli(["resume", "fail9999", "--from-stage", "test", "--mock", "-y"])).toBe(1);
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("--cwd"));
      await mkdir(path.join(otherProjectDir, ".devx"));
      await writeFile(path.join(otherProjectDir, ".devx/config.toml"), '[project_context]\nfiles=["new.md"]');
      await writeFile(path.join(otherProjectDir, "new.md"), "Novas instruções");
      logs.length = 0;
      expect(await runCli(["resume", "fail9999", "--from-stage", "test", "--mock", "-y", "--cwd", otherProjectDir])).toBe(0);
      expect(await store.list({ workingDirectory: otherProjectDir })).toHaveLength(1);
      expect(logs.join("\n")).toContain("[contexto] new.md");
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
});

it("rejeita opções sem efeito ou conflitantes antes de executar o comando", () => {
  for (const args of [
    ["history", "prune", "--keep", "20", "--keep", "0"],
    ["history", "prune", "--status", "failed"], ["sessions", "clear", "--days", "2"],
    ["history", "show", "abc", "--all"], ["history", "delete", "abc", "--limit", "1"],
    ["history", "stats", "--real-only"], ["history", "--include-simulated"],
    ["history", "resume", "abc", "--json"], ["resume", "abc", "--keep", "2"],
    ["models", "--days", "3"], ["workflow", "list", "--json"], ["validate", "--all"],
    ["run", "teste", "--json"], ["--real-only"], ["--mock", "--replay", "teste"],
  ]) expect(() => parseCliArgs(args), args.join(" ")).toThrow();
});

it("o aviso da retomada lista só os artefatos que o motor carrega", async () => {
  const store = new SessionStore();
  const session = (runId: string, source: "stage-capture" | "preloaded", extra: Partial<SessionRecord>): SessionRecord => ({
    version: 1, runId, workingDirectory: projectDir, task: "t", workflowId: "feature", workflowName: "Feature", complexity: "standard",
    runtimeName: "mock-deterministic", simulated: true, sandboxKind: "local", status: "failed",
    startedAt: new Date().toISOString(), durationMs: 1, usage: createEmptyUsageMetrics(), modelsUsed: [], usageByModel: {},
    stages: ["plan", "implement", "test", "review"].map((id, idx) => ({ id, title: id, agent: "x", gate: "none" as const,
      status: idx < 2 ? "completed" as const : idx === 2 ? "failed" as const : "pending" as const })),
    stageRuns: [], timeline: [], artifacts: {},
    artifactRecords: Object.fromEntries([["plan", "plan"], ["implementation", "implement"]].map(([key, stageId]) =>
      [key!, { key: key!, content: `versão antiga de ${key}`, source, ...(source === "preloaded" ? {} : { stageId }) }])),
    loadedAgents: [], loadedSkills: [], interventions: [], decisions: [], ...extra,
  });
  await store.save(session("run-cadeia01", "stage-capture", {}));
  const second = session("run-cadeia02", "preloaded", { resumedFromRunId: "run-cadeia01" });
  second.artifactRecords.notas = { key: "notas", content: "do usuário", source: "preloaded" };
  await store.save(second);

  const logs: string[] = [];
  const spies = [vi.spyOn(console, "log").mockImplementation((...args) => { logs.push(args.map(String).join(" ")); }),
    vi.spyOn(console, "error").mockImplementation((...args) => { logs.push(args.map(String).join(" ")); })];
  const banner = async (...args: string[]) => {
    logs.length = 0;
    expect(await runCli(["resume", "run-cadeia02", "--new-run", ...args, "--mock", "--headless", "-y"]), logs.join("\n")).toBe(0);
    const line = logs.find(item => item.startsWith("[retomada] sessão"))!;
    const loaded = logs.filter(item => item.endsWith("(pré-carregado)")).map(item => item.trim().split(" ")[1]);
    expect(line.split("artefatos=")[1]!.split(", ").map(item => item.split("(")[0])).toEqual(loaded);
    return line;
  };
  try {
    expect(await runCli(["resume", "run-cadeia02", "--workflow", "quick-fix", "--mock", "--headless", "-y"])).toBe(0);
    const changed = (await store.list({ workingDirectory: projectDir })).find(item => item.workflowId === "quick-fix");
    expect(changed?.runId).not.toBe(second.runId);
    expect(changed?.resumedFromRunId).toBe(second.runId);
    expect((await store.get(second.runId))?.status).toBe("failed");
    expect(await banner("--from-stage", "plan"))
      .toBe('[retomada] sessão run-cadeia02 → etapa "plan" | artefatos=plan(histórico), notas(histórico)');
    expect(await banner())
      .toBe('[retomada] sessão run-cadeia02 → etapa "test" | artefatos=plan(histórico), implementation(histórico), notas(histórico)');
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});
