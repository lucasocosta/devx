import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  CopilotSdkRuntime,
  MockAgentRuntime,
  SkillRegistry,
  WorkflowDefinitionSchema,
  aggregateForEachOutputs,
  buildCopilotSessionOptions,
  createHarness,
  hashItemExports,
  parseAndOrderForEachItems,
  parseTomlString,
  redactSecretsInPayload,
  resolveDefaultDirectories,
  sha256Hex,
  type StageRunRequest,
} from "../../src/index.js";

describe("P1.2: Parser estrito e ordenação topológica de for_each", () => {
  it("aceita JSON puro ou bloco cercado único e aplica ordenação topológica estável", () => {
    const raw = [
      "```json",
      JSON.stringify([
        { id: "T3", title: "Integrar", depends_on: ["T1"] },
        { id: "T2", title: "Testar UI" },
        { id: "T1", title: "Criar API" },
      ]),
      "```",
    ].join("\n");

    const ordered = parseAndOrderForEachItems(raw, { artifactKey: "tasks_json", maxItems: 10 });
    expect(ordered.map((i) => i.id)).toEqual(["T2", "T1", "T3"]);

    const md = aggregateForEachOutputs(
      ordered.map((i) => ({ id: i.id, title: i.title, value: `Resultado ${i.id}` })),
    );
    expect(md).toContain("## [1/3] T2 — Testar UI");
    expect(md).toContain("## [3/3] T3 — Integrar");

    const jsonStr = aggregateForEachOutputs(
      ordered.map((i) => ({ id: i.id, title: i.title, value: `OK ${i.id}` })),
      { asJson: true },
    );
    expect(JSON.parse(jsonStr)).toHaveLength(3);
  });

  it("aceita crases dentro de strings do bloco json e continua rejeitando mais de um bloco", () => {
    const itens = [{ id: "T1", nota: "rode ```npm test``` e ```json\n[1]\n```" }, { id: "T2" }];
    for (const texto of [JSON.stringify(itens), JSON.stringify(itens, null, 2)]) {
      const ordered = parseAndOrderForEachItems(`\`\`\`json\n${texto}\n\`\`\``, { artifactKey: "tasks", maxItems: 5 });
      expect(ordered.map((i) => i.raw)).toEqual(itens);
    }
    expect(parseAndOrderForEachItems('```json\r\n["a"]```', { artifactKey: "tasks", maxItems: 5 })).toHaveLength(1);
    for (const [texto, erro] of [
      ['```json\n["a"]\n```\n\n```json\n["b"]\n```', /múltiplos blocos/],
      ['```json\n["a"]\n```\ntexto\n```', /array JSON estrito/],
      ['```json\n["a"]\n``` texto ```', /array JSON estrito/],
    ] as const) {
      expect(() => parseAndOrderForEachItems(texto, { artifactKey: "tasks", maxItems: 5 })).toThrow(erro);
    }
  });

  it("calcula o mesmo hash para os exports em memória, salvos uma vez ou salvos de novo", () => {
    const exports = {
      token: `use ghp_${"a1B2".repeat(8)}`,
      url: "https://ana:senha@exemplo.dev/x",
      vazio: "",
    };
    const salvo = redactSecretsInPayload(exports);
    expect(salvo).not.toEqual(exports);
    expect(hashItemExports(salvo)).toBe(hashItemExports(exports));
    expect(hashItemExports(redactSecretsInPayload(salvo))).toBe(hashItemExports(exports));
    expect(hashItemExports({ ...salvo, vazio: "x" })).not.toBe(hashItemExports(exports));
    // Sem segredo, o valor coincide com o gravado pelas versões anteriores.
    expect(hashItemExports({ res: "ok" })).toBe(sha256Hex(JSON.stringify({ res: "ok" })));
  });

  it("rejeita lista vazia, múltiplos blocos json, excesso de itens, ID inseguro/duplicado, dependência ausente e ciclo", () => {
    for (const invalid of ['texto ```json\n["x"]\n```', '```json\n["x"]\n``` lixo',
      '[{"id":"a","depends_on":null}]', '[{"id":" a "}]']) {
      expect(() => parseAndOrderForEachItems(invalid, { artifactKey: "tasks", maxItems: 5 })).toThrow();
    }
    expect(() => parseAndOrderForEachItems("[]", { artifactKey: "tasks", maxItems: 5 })).toThrow(/vazia/);
    expect(() =>
      parseAndOrderForEachItems("```json\n[1]\n```\n```json\n[2]\n```", { artifactKey: "tasks", maxItems: 5 }),
    ).toThrow(/múltiplos blocos/);
    expect(() =>
      parseAndOrderForEachItems('["a","b","c"]', { artifactKey: "tasks", maxItems: 2 }),
    ).toThrow(/max_items/);
    expect(() =>
      parseAndOrderForEachItems('[{"id":"../escape"}]', { artifactKey: "tasks", maxItems: 5 }),
    ).toThrow(/ID inválido/);
    expect(() =>
      parseAndOrderForEachItems('[{"id":"t1"},{"id":"t1"}]', { artifactKey: "tasks", maxItems: 5 }),
    ).toThrow(/duplicado/);
    expect(() =>
      parseAndOrderForEachItems('[{"id":"t1","depends_on":["t99"]}]', { artifactKey: "tasks", maxItems: 5 }),
    ).toThrow(/não existe/);
    expect(() =>
      parseAndOrderForEachItems(
        '[{"id":"a","depends_on":["b"]},{"id":"b","depends_on":["a"]}]',
        { artifactKey: "tasks", maxItems: 5 },
      ),
    ).toThrow(/cíclica/i);
  });
});

describe("P1.2 e P1.3: Schema TOML para for_each, parallel e reuse_session", () => {
  it("aceita for_each, kind=parallel somente leitura e reuse_session=true válidos", () => {
    const wf = parseTomlString(
      `
id = "fluxo-p1"
name = "Fluxo P1"
description = "Testa P1.2 e P1.3"

[[stages]]
id = "plan"
title = "Planejar"
agent = "planner"
prompt_template = "Planeje {{task}}"
[[stages.outputs]]
key = "tasks_json"
mode = "capture"

[[stages]]
id = "run-items"
title = "Executar itens"
kind = "workflow"
workflow = "verify-and-test"
for_each = "tasks_json"
max_items = 10
max_item_steps = 6
[[stages.inputs]]
key = "tasks_json"
[[stages.outputs]]
key = "relatorio"
from = "test_report"

[[stages]]
id = "impl"
title = "Ajustar"
agent = "developer"
reuse_session = true
prompt_template = "Ajuste {{task}}"

[[stages]]
id = "lentes"
title = "Revisão paralela"
kind = "parallel"
concurrency = 2

[[stages.branches]]
id = "lente-a"
title = "Lente A"
agent = "reviewer"
prompt_template = "Revise {{artifacts.relatorio}}"
[[stages.branches.inputs]]
key = "relatorio"
[[stages.branches.outputs]]
key = "parecer_a"
mode = "capture"

[[stages.branches]]
id = "lente-b"
title = "Lente B"
agent = "reviewer"
prompt_template = "Revise {{artifacts.tasks_json}}"
[[stages.branches.inputs]]
key = "tasks_json"
[[stages.branches.outputs]]
key = "parecer_b"
mode = "capture"
`,
      WorkflowDefinitionSchema,
      "valid-p1.toml",
    );

    expect(wf.stages[1]?.for_each).toBe("tasks_json");
    expect(wf.stages[2]?.reuse_session).toBe(true);
    expect(wf.stages[3]?.kind).toBe("parallel");
    expect(wf.stages[3]?.branches).toHaveLength(2);
    for (const patch of [{ ask_user: true }, { custom_tools: ["write"] }, { mcp_servers: ["any"] },
      { subagents: ["developer"] }, { before: [{ name: "shell", command: ["node", "-v"] }] }]) {
      expect(WorkflowDefinitionSchema.safeParse({ ...wf, stages: [{ ...wf.stages[3], ...patch }] }).success).toBe(false);
    }
  });

  it("rejeita combinações inválidas em for_each, parallel e reuse_session", () => {
    // reuse_session em script
    expect(() =>
      parseTomlString(
        `
id = "bad-reuse"
name = "Bad"
description = "Bad"
[[stages]]
id = "s1"
title = "S1"
kind = "script"
command = ["node", "-v"]
reuse_session = true
`,
        WorkflowDefinitionSchema,
      ),
    ).toThrow(/reuse_session/);

    // parallel com menos de 2 branches
    expect(() =>
      parseTomlString(
        `
id = "bad-par-1"
name = "Bad"
description = "Bad"
[[stages]]
id = "p"
title = "P"
kind = "parallel"
[[stages.branches]]
id = "a"
title = "A"
agent = "reviewer"
prompt_template = "x"
[[stages.branches.outputs]]
key = "out_a"
`,
        WorkflowDefinitionSchema,
      ),
    ).toThrow(/ao menos 2 branches/);

    // parallel com mode="file" ou chaves/caminhos colidentes
    expect(() =>
      parseTomlString(
        `
id = "bad-par-2"
name = "Bad"
description = "Bad"
[[stages]]
id = "p"
title = "P"
kind = "parallel"
[[stages.branches]]
id = "a"
title = "A"
agent = "reviewer"
prompt_template = "x"
[[stages.branches.outputs]]
key = "same_key"
mode = "capture"
[[stages.branches]]
id = "b"
title = "B"
agent = "reviewer"
prompt_template = "y"
[[stages.branches.outputs]]
key = "same_key"
mode = "capture"
`,
        WorkflowDefinitionSchema,
      ),
    ).toThrow(/duplicada/);

    expect(() =>
      parseTomlString(
        `
id = "bad-par-3"
name = "Bad"
description = "Bad"
[[stages]]
id = "p"
title = "P"
kind = "parallel"
[[stages.branches]]
id = "a"
title = "A"
agent = "reviewer"
prompt_template = "x"
[[stages.branches.outputs]]
key = "out_a"
mode = "file"
[[stages.branches]]
id = "b"
title = "B"
agent = "reviewer"
prompt_template = "y"
[[stages.branches.outputs]]
key = "out_b"
mode = "capture"
`,
        WorkflowDefinitionSchema,
      ),
    ).toThrow(/mode="capture"/);
  });
});

describe("P1.2 e P1.3: Enforcement readOnlyStrict e resumeSession no CopilotSdkRuntime", () => {
  it("readOnlyStrict restringe tools.availableTools, nega permissões não-read e bloqueia tools extras em onPreToolUse", async () => {
    const dirs = resolveDefaultDirectories(process.cwd());
    const skillRegistry = new SkillRegistry(dirs.skillDirs);
    await skillRegistry.discover();
    const skillProvider = skillRegistry.createScopedCopilotSkillProvider({
      stageId: "lente",
      allowedSkillIds: [],
    });

    const opts = buildCopilotSessionOptions({
      workflowId: "wf",
      stageId: "lente",
      attempt: 1,
      prompt: "Revise",
      readOnlyStrict: true,
      askUser: true,
      onUserInputRequest: async () => ({ answer: "x", wasFreeform: true }),
      agent: {
        id: "reviewer",
        name: "Revisor",
        role: "reviewer",
        description: "Leitura",
        tools: ["view", "grep", "glob", "bash"],
        custom_tools: [],
        mcp_servers: [],
        default_skills: [],
        prompt: "Revise",
      },
      subagents: [],
      requiredSkills: [],
      optionalSkillIds: [],
      skillProvider,
      sandbox: { workingDirectory: process.cwd(), kind: "local" },
      emit: () => {},
    });

    expect(opts.tools?.availableTools).toEqual(["builtin:view", "builtin:grep", "builtin:glob"]);
    expect(opts.interaction).toBeUndefined();
    expect(opts.agents?.definitions?.[0]?.tools).toEqual(["view", "grep", "glob"]);

    const permRead = await opts.permissions!.onRequest!(
      { kind: "read", path: "README.md" } as Parameters<NonNullable<NonNullable<typeof opts.permissions>["onRequest"]>>[0],
      { sessionId: "s1" },
    );
    expect(permRead).toEqual({ kind: "approved" });

    const permWrite = await opts.permissions!.onRequest!(
      { kind: "write" } as Parameters<NonNullable<NonNullable<typeof opts.permissions>["onRequest"]>>[0],
      { sessionId: "s1" },
    );
    expect(permWrite).toEqual({ kind: "reject" });

    const preBash = await opts.hooks!.handlers!.onPreToolUse!(
      { toolName: "bash", toolArgs: {}, timestamp: Date.now(), cwd: process.cwd() } as Parameters<
        NonNullable<NonNullable<NonNullable<typeof opts.hooks>["handlers"]>["onPreToolUse"]>
      >[0],
      { sessionId: "s1" },
    );
    expect(preBash).toEqual({ permissionDecision: "deny" });
  });

  it("CopilotSdkRuntime retoma sessão via resumeSession, faz fallback antes de sendAndWait e reporta sessionDetached", async () => {
    const dirs = resolveDefaultDirectories(process.cwd());
    const skillRegistry = new SkillRegistry(dirs.skillDirs);
    await skillRegistry.discover();
    const skillProvider = skillRegistry.createScopedCopilotSkillProvider({
      stageId: "impl",
      allowedSkillIds: [],
    });

    const makeFakeSession = (id: string, failDisconnect = false) => ({
      sessionId: id,
      on: vi.fn(() => () => {}),
      sendAndWait: vi.fn(async () => ({ data: { content: `Resposta de ${id}` } })),
      disconnect: vi.fn(async () => {
        if (failDisconnect) throw new Error("disconnect falhou");
      }),
      abort: vi.fn(async () => {}),
    });

    const resumedSession = makeFakeSession("sdk-sess-1");
    const createdSession = makeFakeSession("sdk-sess-2", true);
    const fakeClient = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => []),
      listModels: vi.fn(async () => []),
      resumeSession: vi.fn(async (id: string) => {
        if (id === "sdk-sess-1") return resumedSession;
        throw new Error("Sessão expirada no servidor");
      }),
      createSession: vi.fn(async () => createdSession),
    };

    const runtime = new CopilotSdkRuntime();
    (runtime as unknown as { client: Promise<unknown> }).client = Promise.resolve(fakeClient);

    const baseReq = {
      workflowId: "wf",
      stageId: "impl",
      attempt: 2,
      prompt: "Corrija o bug",
      agent: {
        id: "developer",
        name: "Dev",
        role: "developer",
        description: "Dev",
        custom_tools: [],
        mcp_servers: [],
        default_skills: [],
        prompt: "Dev",
      },
      subagents: [],
      requiredSkills: [],
      optionalSkillIds: [],
      skillProvider,
      sandbox: { workingDirectory: process.cwd(), kind: "local" as const },
      emit: () => {},
    };

    for (const tools of [[], ["bash"], ["ask_user"]]) {
      expect(() => buildCopilotSessionOptions({
        ...baseReq, readOnlyStrict: true, agent: { ...baseReq.agent, tools },
      })).toThrow(/leitura/);
    }
    // 1) Resume bem-sucedido
    const res1 = await runtime.executeStage({ ...baseReq, resumeSessionId: "sdk-sess-1" });
    expect(fakeClient.resumeSession).toHaveBeenCalledWith(
      "sdk-sess-1",
      expect.objectContaining({
        continuePendingWork: false, workingDirectory: process.cwd(), agents: expect.any(Object),
        permissions: expect.any(Object), skills: expect.any(Object), enableConfigDiscovery: false,
      }),
    );
    expect(res1.status).toBe("passed");
    expect(res1.sdkSessionId).toBe("sdk-sess-1");
    expect(res1.sessionMode).toBe("resumed");
    expect(res1.sessionDetached).toBe(true);

    resumedSession.sendAndWait.mockRejectedValueOnce(new Error("envio incerto"));
    expect((await runtime.executeStage({ ...baseReq, resumeSessionId: "sdk-sess-1" })).status).toBe("failed");
    expect(fakeClient.createSession).not.toHaveBeenCalled();
    // 2) Resume falha antes de sendAndWait -> fallback para createSession; disconnect falha -> sessionDetached=false
    const res2 = await runtime.executeStage({ ...baseReq, resumeSessionId: "sdk-sess-missing" });
    expect(fakeClient.createSession).toHaveBeenCalledTimes(1);
    expect(res2.status).toBe("passed");
    expect(res2.sdkSessionId).toBe("sdk-sess-2");
    expect(res2.sessionMode).toBe("resumed_fallback");
    expect(res2.sessionFallbackReason).toContain("Sessão expirada");
    expect(res2.sessionDetached).toBe(false);
  });

  it("aplica isolated=true por branch e por etapa kind='parallel' (com override por branch)", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-parallel-isolated-"));
    try {
      await mkdir(path.join(tmpDir, ".devx", "workflows"), { recursive: true });
      const sentinel = "PARALLEL_ISOLATION_SENTINEL_771";
      await writeFile(path.join(tmpDir, "AGENTS.md"), `# Regras\n${sentinel}\n`, "utf8");
      await writeFile(
        path.join(tmpDir, ".devx", "workflows", "par-iso.toml"),
        `
id = "par-iso"
name = "Paralelo Isolado"
description = "Testa isolated em branches paralelos"

[[stages]]
id = "revisao"
title = "Revisão"
kind = "parallel"
isolated = true

[[stages.branches]]
id = "herda-isolado"
title = "Herda isolado"
agent = "reviewer"
prompt_template = "Revise {{task}}"

[[stages.branches.outputs]]
key = "out_a"
mode = "capture"

[[stages.branches]]
id = "opt-out"
title = "Opt-out"
agent = "reviewer"
isolated = false
prompt_template = "Revise {{task}}"

[[stages.branches.outputs]]
key = "out_b"
mode = "capture"

[[stages]]
id = "revisao-mista"
title = "Revisão mista"
kind = "parallel"

[[stages.branches]]
id = "so-este-isolado"
title = "Só este isolado"
agent = "reviewer"
isolated = true
prompt_template = "Revise {{task}}"

[[stages.branches.outputs]]
key = "out_c"
mode = "capture"

[[stages.branches]]
id = "padrao-com-contexto"
title = "Padrão com contexto"
agent = "reviewer"
prompt_template = "Revise {{task}}"

[[stages.branches.outputs]]
key = "out_d"
mode = "capture"
`,
        "utf8",
      );

      const seenContext = new Map<string, boolean>();
      const runtime = new MockAgentRuntime({
        defaultDelayMs: 0,
        scripts: {
          "herda-isolado": (req: StageRunRequest) => {
            seenContext.set(req.stageId, Boolean(req.projectContext?.promptBlock?.includes(sentinel)));
            return { output: "OK A" };
          },
          "opt-out": (req: StageRunRequest) => {
            seenContext.set(req.stageId, Boolean(req.projectContext?.promptBlock?.includes(sentinel)));
            return { output: "OK B" };
          },
          "so-este-isolado": (req: StageRunRequest) => {
            seenContext.set(req.stageId, Boolean(req.projectContext?.promptBlock?.includes(sentinel)));
            return { output: "OK C" };
          },
          "padrao-com-contexto": (req: StageRunRequest) => {
            seenContext.set(req.stageId, Boolean(req.projectContext?.promptBlock?.includes(sentinel)));
            return { output: "OK D" };
          },
        },
      });

      const { engine } = createHarness({
        workingDirectory: tmpDir,
        workflowDirs: [path.join(tmpDir, ".devx", "workflows")],
        runtime,
      });

      const state = await engine.run({
        task: "Validar isolamento paralelo",
        workingDirectory: tmpDir,
        workflowId: "par-iso",
      });

      expect(state.status).toBe("completed");
      expect(seenContext.get("herda-isolado")).toBe(false);
      expect(seenContext.get("opt-out")).toBe(true);
      expect(seenContext.get("so-este-isolado")).toBe(false);
      expect(seenContext.get("padrao-com-contexto")).toBe(true);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
