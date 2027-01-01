import { chmod, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LIVE_SNAPSHOT_VERSION,
  LOCAL_PID_SPACE,
  LiveRunPublisher,
  LiveRunReader,
  type LiveRunSnapshot,
} from "../../src/core/live-state.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devx-live-state-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("LiveRunPublisher & LiveRunReader", () => {
  it("sanitiza segredos ANTES de truncar/normalizar (inclusive PEM, branch e modelo) e remove arquivo no close()", async () => {
    const dir = await makeTempDir();
    const liveDir = path.join(dir, "live");
    const repoDir = path.join(dir, "billing-api");

    const publisher = new LiveRunPublisher({
      liveDir,
      workingDirectory: repoDir,
      runtimeName: "mock",
      sandboxKind: "git-worktree",
      worktreeBranch: "feat/ghp_123456789012345678901234567890",
      debounceMs: 10,
      heartbeatMs: 0,
      redactText: (t) => t.replaceAll("SEGREDOLOCAL", "[oculto]"),
    });

    const now = new Date().toISOString();
    const pemSecret = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtoken123\n-----END RSA PRIVATE KEY-----";
    // Segredo posicionado na fronteira de 240 chars para garantir que redação ocorre ANTES do corte
    const prefix = "a".repeat(225);
    publisher.onEvent({
      type: "workflow.started",
      timestamp: now,
      runId: "run-live1",
      workflowId: "software-factory",
      workflowName: "Fábrica",
      complexity: "standard",
      task: `${prefix} ghp_987654321098765432109876543210 SEGREDOLOCAL ${pemSecret}`,
      stages: [
        { id: "pedido", title: "Pedido", agent: "especificador-fabrica", gate: "approval" },
        { id: "construir", title: "Construir", agent: "construtor-fabrica", gate: "none" },
      ],
    });

    publisher.onEvent({
      type: "stage.started",
      timestamp: now,
      stageId: "construir",
      stageTitle: "Construir",
      stageKind: "agent",
      agentId: "construtor-fabrica",
      model: "model-sk-123456789012345678901234567890",
      attempt: 1,
      requiredSkills: [],
      optionalSkills: [],
      subagents: [],
    });

    publisher.onEvent({
      type: "tool.started",
      timestamp: now,
      stageId: "construir",
      agentId: "construtor-fabrica",
      toolCallId: "tc-1",
      toolName: "shell",
      displayCommand: `curl -H 'Authorization: Bearer my-secret-token-value' https://api.local ${pemSecret}`,
    });

    publisher.onEvent({
      type: "context.updated",
      timestamp: now,
      stageId: "construir",
      agentId: "construtor-fabrica",
      currentTokens: 42_000,
      tokenLimit: 100_000,
    });

    publisher.onEvent({
      type: "user_input.requested",
      timestamp: now,
      request: {
        id: "ui-1",
        workflowId: "software-factory",
        stageId: "construir",
        stageTitle: "Construir",
        agentId: "construtor-fabrica",
        attempt: 1,
        question: "Qual opção para sk-123456789012345678901234567890?",
        choices: ["Opção A", "Opção B"],
        allowFreeform: true,
      },
    });

    publisher.onEvent({
      type: "artifact.saved",
      timestamp: now,
      stageId: "construir",
      key: "implementation",
      relativePath: ".devx/specs/x/implementation.md",
      source: "stage",
      content: "CONTEUDO BRUTO QUE NAO DEVE ENTRAR NO LIVE SNAPSHOT",
    });

    await publisher.flush();

    const reader = new LiveRunReader({ liveDir, staleMs: 60_000 });
    const active = await reader.listActive();
    expect(active).toHaveLength(1);
    const snap = active[0]!;
    expect(snap.version).toBe(LIVE_SNAPSHOT_VERSION);
    expect(snap.runId).toBe("run-live1");
    expect(snap.repoName).toBe("billing-api");
    expect(snap.worktreeBranch).not.toContain("ghp_123456789012345678901234567890");
    expect(snap.task).not.toContain("ghp_9876543210");
    expect(snap.task).not.toContain("SEGREDOLOCAL");
    expect(snap.task).not.toContain("MIIEowIBAAKCAQEAtoken123");
    expect(snap.pendingHuman?.kind).toBe("ask_user");
    expect(snap.pendingHuman?.summary).not.toContain("sk-123456789012345678901234567890");

    const stage = snap.stages.find((s) => s.id === "construir")!;
    expect(stage.model).not.toContain("sk-123456789012345678901234567890");
    expect(stage.contextPercent).toBe(42);
    expect(stage.currentAction).not.toContain("my-secret-token-value");
    expect(stage.currentAction).not.toContain("MIIEowIBAAKCAQEAtoken123");

    const targetFile = publisher.filePath!;
    const rawDisk = await readFile(targetFile, "utf8");
    expect(rawDisk).not.toContain("CONTEUDO BRUTO");

    await publisher.close();
    expect(await reader.listActive()).toHaveLength(0);
    expect(await readdir(liveDir)).toEqual([]);
  });

  it("isola arquivos por instância (sem TOCTOU entre instâncias concorrentes do mesmo runId)", async () => {
    const dir = await makeTempDir();
    const liveDir = path.join(dir, "live");
    const t1 = new Date(Date.now() - 1_000).toISOString();
    const t2 = new Date().toISOString();

    const p1 = new LiveRunPublisher({ liveDir, workingDirectory: dir, debounceMs: 5, heartbeatMs: 0 });
    const p2 = new LiveRunPublisher({ liveDir, workingDirectory: dir, debounceMs: 5, heartbeatMs: 0 });

    p1.onEvent({
      type: "workflow.started",
      timestamp: t1,
      runId: "run-same",
      workflowId: "quick-fix",
      workflowName: "Quick Fix",
      complexity: "simple",
      task: "Primeira instância",
      stages: [],
    });
    p2.onEvent({
      type: "workflow.started",
      timestamp: t2,
      runId: "run-same",
      workflowId: "quick-fix",
      workflowName: "Quick Fix",
      complexity: "simple",
      task: "Segunda instância",
      stages: [],
    });
    await Promise.all([p1.flush(), p2.flush()]);
    expect(p1.filePath).not.toBe(p2.filePath);

    await p1.close();
    const reader = new LiveRunReader({ liveDir, staleMs: 60_000 });
    const active = await reader.listActive();
    expect(active).toHaveLength(1);
    expect(active[0]!.instanceId).toBe(p2.instanceId);

    await p2.close();
    expect(await reader.listActive()).toHaveLength(0);
    expect(await readdir(liveDir)).toEqual([]);
  });

  it("preserva initialStageStatuses e uso anterior na retomada, isola transições de sub-workflow e limpa campos no retry", async () => {
    const dir = await makeTempDir();
    const liveDir = path.join(dir, "live");
    const now = new Date().toISOString();

    const publisher = new LiveRunPublisher({ liveDir, workingDirectory: dir, debounceMs: 5, heartbeatMs: 0 });
    publisher.seedUsage({
      aiCredits: 0.75,
      aiCreditsReportedCalls: 2,
      aiCreditsStatus: "complete",
      premiumCost: 0,
      inputTokens: 3000,
      outputTokens: 800,
      cacheReadTokens: 0,
      reasoningTokens: 0,
      calls: 2,
    });
    publisher.onEvent({
      type: "workflow.started",
      timestamp: now,
      runId: "run-resumed",
      resumedInPlace: true,
      initialStageStatuses: { plan: "completed", implement: "pending" },
      workflowId: "feature",
      workflowName: "Feature",
      complexity: "standard",
      task: "Retomar",
      stages: [
        { id: "plan", title: "Plan", agent: "planner", gate: "approval" },
        { id: "implement", title: "Implement", agent: "developer", gate: "none" },
      ],
    });

    // Sub-etapa homônima `plan#1` com transition não pode sobrescrever `plan` raiz, mas atualiza a filha do mesmo frame
    publisher.onEvent({
      type: "stage.started",
      timestamp: now,
      callPath: "implement#1/child/plan#1",
      stageId: "plan",
      stageTitle: "Child Plan",
      agentId: "planner",
      attempt: 1,
      requiredSkills: [],
      optionalSkills: [],
      subagents: [],
    });
    publisher.onEvent({
      type: "stage.completed",
      timestamp: now,
      callPath: "implement#1/child/plan#1",
      transition: { statuses: { plan: "pending" }, invalidated: ["plan"], feedback: "retry", target: "plan" },
      result: {
        stageId: "plan",
        callPath: "implement#1/child/plan#1",
        agentId: "planner",
        status: "failed",
        output: "",
        attempt: 1,
        loadedAgents: [],
        loadedSkills: [],
        invokedSkills: [],
        durationMs: 10,
      },
    });

    // Retry em implement limpa verdict e contextPercent anteriores
    publisher.onEvent({
      type: "stage.started",
      timestamp: now,
      stageId: "implement",
      stageTitle: "Implement",
      agentId: "developer",
      attempt: 1,
      requiredSkills: [],
      optionalSkills: [],
      subagents: [],
    });
    publisher.onEvent({
      type: "context.updated",
      timestamp: now,
      stageId: "implement",
      agentId: "developer",
      currentTokens: 50_000,
      tokenLimit: 100_000,
    });
    publisher.onEvent({
      type: "stage.completed",
      timestamp: now,
      result: {
        stageId: "implement",
        agentId: "developer",
        status: "passed",
        output: "",
        attempt: 1,
        loadedAgents: [],
        loadedSkills: [],
        invokedSkills: [],
        durationMs: 20,
        verdict: "ajustar",
        verdictTarget: "implement",
      },
    });
    publisher.onEvent({
      type: "stage.started",
      timestamp: now,
      stageId: "implement",
      stageTitle: "Implement",
      agentId: "developer",
      attempt: 2,
      requiredSkills: [],
      optionalSkills: [],
      subagents: [],
    });

    // Sinalização de shell_auth sem conteúdo sensível
    publisher.setShellAuthPending({ requestId: "auth-1", stageId: "implement", stageTitle: "Implement", program: "sudo" });
    expect(publisher.currentSnapshot?.pendingHuman?.kind).toBe("shell_auth");
    publisher.clearShellAuthPending("auth-1");
    expect(publisher.currentSnapshot?.pendingHuman).toBeUndefined();

    await publisher.flush();
    const snap = publisher.currentSnapshot!;
    expect(snap.usage.aiCredits).toBeCloseTo(0.75, 4);
    expect(snap.stages.find((s) => s.key === "plan")?.status).toBe("completed");
    expect(snap.stages.find((s) => s.isNested && s.id === "plan")?.status).toBe("pending");
    const impl = snap.stages.find((s) => s.key === "implement")!;
    expect(impl.attempt).toBe(2);
    expect(impl.verdict).toBeUndefined();
    expect(impl.contextPercent).toBeUndefined();

    await publisher.close();
  });

  it("nunca vaza segredo de item.id em callPath (for_each) nem em currentStageId, key ou gate requestId", async () => {
    const dir = await makeTempDir();
    const liveDir = path.join(dir, "live");
    const now = new Date().toISOString();
    const secretItemId = "ghp_123456789012345678901234567890";
    const publisher = new LiveRunPublisher({ liveDir, workingDirectory: dir, debounceMs: 5, heartbeatMs: 0 });
    publisher.onEvent({
      type: "workflow.started",
      timestamp: now,
      runId: "run-secret-cp",
      workflowId: "batch",
      workflowName: "Batch",
      complexity: "standard",
      task: "Lote",
      stages: [{ id: "batch", title: "Batch", agent: "developer", gate: "none" }],
    });
    const cp = `batch#1/${secretItemId}/step#1`;
    publisher.onEvent({
      type: "stage.started",
      timestamp: now,
      callPath: cp,
      stageId: "step",
      stageTitle: "Step",
      agentId: "developer",
      attempt: 1,
      requiredSkills: [],
      optionalSkills: [],
      subagents: [],
    });
    publisher.onEvent({
      type: "gate.requested",
      timestamp: now,
      callPath: cp,
      request: {
        workflowId: "batch",
        stageId: "step",
        stageTitle: "Step",
        agentId: "developer",
        attempt: 1,
        callPath: cp,
        summary: "Aprovar etapa",
        output: "",
        loadedSkills: [],
      },
    });
    await publisher.flush();
    const rawDisk = await readFile(publisher.filePath!, "utf8");
    expect(rawDisk).not.toContain(secretItemId);
    expect(rawDisk).not.toContain("ghp_1234567890");
    await publisher.close();
  });

  it("impõe teto de 256 KiB mesmo com muitas etapas raiz (fallback mínimo legível)", async () => {
    const dir = await makeTempDir();
    const liveDir = path.join(dir, "live");
    const now = new Date().toISOString();
    const publisher = new LiveRunPublisher({ liveDir, workingDirectory: dir, debounceMs: 5, heartbeatMs: 0 });
    const manyStages = Array.from({ length: 2_200 }, (_, i) => ({
      id: `stage-${i}`,
      title: `Etapa muito longa ${i} ` + "x".repeat(100),
      agent: "developer",
      gate: "none" as const,
    }));
    publisher.onEvent({
      type: "workflow.started",
      timestamp: now,
      runId: "run-huge",
      workflowId: "huge",
      workflowName: "Huge",
      complexity: "complex",
      task: "Muitas etapas",
      stages: manyStages,
    });
    await publisher.flush();
    const rawDisk = await readFile(publisher.filePath!, "utf8");
    expect(Buffer.byteLength(rawDisk, "utf8")).toBeLessThanOrEqual(256 * 1024);
    const reader = new LiveRunReader({ liveDir, staleMs: 60_000 });
    const active = await reader.listActive();
    expect(active).toHaveLength(1);
    expect(active[0]!.stagesTruncated).toBeGreaterThan(0);
    await publisher.close();
  });

  it("limita sub-etapas aninhadas sem exceder 256 KiB e sinaliza nestedStagesTruncated", async () => {
    const dir = await makeTempDir();
    const liveDir = path.join(dir, "live");
    const now = new Date().toISOString();
    const publisher = new LiveRunPublisher({ liveDir, workingDirectory: dir, debounceMs: 5, heartbeatMs: 0 });
    publisher.onEvent({
      type: "workflow.started",
      timestamp: now,
      runId: "run-many",
      workflowId: "batch",
      workflowName: "Batch",
      complexity: "complex",
      task: "Lote grande",
      stages: [{ id: "batch", title: "Batch", agent: "developer", gate: "none" }],
    });
    for (let i = 0; i < 80; i++) {
      const cp = `batch#1/item-${i}/step`;
      publisher.onEvent({
        type: "stage.started",
        timestamp: now,
        callPath: cp,
        stageId: "step",
        stageTitle: `Item ${i}`,
        agentId: "developer",
        attempt: 1,
        requiredSkills: [],
        optionalSkills: [],
        subagents: [],
      });
      publisher.onEvent({
        type: "stage.completed",
        timestamp: now,
        callPath: cp,
        result: {
          stageId: "step",
          callPath: cp,
          agentId: "developer",
          status: "passed",
          output: "",
          attempt: 1,
          loadedAgents: [],
          loadedSkills: [],
          invokedSkills: [],
          durationMs: 5,
        },
      });
    }
    await publisher.flush();
    const reader = new LiveRunReader({ liveDir, staleMs: 60_000 });
    const active = await reader.listActive();
    expect(active).toHaveLength(1);
    expect(active[0]!.nestedStagesTruncated).toBeGreaterThan(0);
    await publisher.close();
  });

  it("filtra heartbeat expirado/PID morto sem gravar quando pruneStale=false, ignora symlinks e rejeita dir 0o777 no POSIX", async () => {
    const dir = await makeTempDir();
    const liveDir = path.join(dir, "live");
    const now = Date.now();

    const makeSnap = (overrides: Partial<LiveRunSnapshot>): LiveRunSnapshot => ({
      version: LIVE_SNAPSHOT_VERSION,
      runId: "run-ok",
      instanceId: "inst-1",
      pid: process.pid,
      host: os.hostname(),
      startedAt: new Date(now - 5_000).toISOString(),
      updatedAt: new Date(now - 1_000).toISOString(),
      heartbeatAt: new Date(now - 1_000).toISOString(),
      workingDirectory: dir,
      repoName: "repo",
      workflowId: "feature",
      workflowName: "Feature",
      task: "Tarefa",
      complexity: "standard",
      status: "running",
      stages: [],
      usage: { aiCredits: 0, aiCreditsStatus: "unavailable", calls: 0, inputTokens: 0, outputTokens: 0 },
      artifacts: [],
      ...overrides,
    });

    const p = new LiveRunPublisher({ liveDir, workingDirectory: dir, heartbeatMs: 0 });
    p.onEvent({
      type: "workflow.started",
      timestamp: new Date(now).toISOString(),
      runId: "run-fresh",
      workflowId: "feature",
      workflowName: "Feature",
      complexity: "standard",
      task: "Ativo",
      stages: [],
    });
    await p.flush();

    const staleFile = path.join(liveDir, "run-stale--inst.json");
    await writeFile(
      staleFile,
      JSON.stringify(makeSnap({ runId: "run-stale", heartbeatAt: new Date(now - 60_000).toISOString() })),
      { encoding: "utf8", mode: 0o600 },
    );
    // PID morto no mesmo pidSpace local deve ser filtrado; em pidSpace distinto com heartbeat fresco é mantido
    const deadLocalFile = path.join(liveDir, "run-dead-local--inst.json");
    await writeFile(
      deadLocalFile,
      JSON.stringify(makeSnap({ runId: "run-dead-local", pid: 999_999_999, pidSpace: LOCAL_PID_SPACE })),
      { encoding: "utf8", mode: 0o600 },
    );
    const deadRemoteNsFile = path.join(liveDir, "run-remote-ns--inst.json");
    await writeFile(
      deadRemoteNsFile,
      JSON.stringify(makeSnap({ runId: "run-remote-ns", pid: 999_999_999, pidSpace: "other-container/ns" })),
      { encoding: "utf8", mode: 0o600 },
    );
    const outsideTarget = path.join(dir, "outside.json");
    await writeFile(outsideTarget, JSON.stringify(makeSnap({ runId: "run-sym" })), { encoding: "utf8", mode: 0o600 });
    try {
      await symlink(outsideTarget, path.join(liveDir, "run-sym--inst.json"));
    } catch {
      // Windows sem privilégio de symlink.
    }

    // Por padrão pruneStale=false: filtra sem apagar
    const roReader = new LiveRunReader({ liveDir, staleMs: 10_000 });
    expect((await roReader.listActive(now)).map((s) => s.runId).sort()).toEqual(["run-fresh", "run-remote-ns"]);
    expect(await readdir(liveDir)).toContain("run-stale--inst.json");
    expect(await readdir(liveDir)).toContain("run-dead-local--inst.json");

    // Com pruneStale=true: remove stale e PID morto local
    const rwReader = new LiveRunReader({ liveDir, staleMs: 10_000, pruneStale: true });
    expect((await rwReader.listActive(now)).map((s) => s.runId).sort()).toEqual(["run-fresh", "run-remote-ns"]);
    expect(await readdir(liveDir)).not.toContain("run-stale--inst.json");
    expect(await readdir(liveDir)).not.toContain("run-dead-local--inst.json");

    if (process.platform !== "win32") {
      await chmod(liveDir, 0o777);
      expect(await roReader.listActive(now)).toEqual([]);
      await chmod(liveDir, 0o700);
    }

    await p.close();
  });
});
