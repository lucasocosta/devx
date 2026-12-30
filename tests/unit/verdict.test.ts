import { describe, expect, it, vi } from "vitest";
import {
  WorkflowDefinitionSchema,
  CopilotSdkRuntime, type StageRunRequest,
  buildCopilotSessionOptions,
  chooseDefaultMockVerdict,
  extractLegacyStatus,
  extractStageVerdict,
  parseTomlString,
  SkillRegistry,
  resolveDefaultDirectories,
} from "../../src/index.js";

describe("P0.1: Parser seguro de STATUS e VERDICT", () => {
  it("ignora STATUS: FAIL citado em blocos de código, citações ou meio de frase e usa o último marcador isolado", () => {
    const quoted = [
      "Documentação do contrato:",
      "```markdown",
      "STATUS: FAIL",
      "```",
      "~~~txt",
      "STATUS: FAIL",
      "~~~",
      "> STATUS: FAIL",
      "A etapa deve encerrar com STATUS: FAIL somente quando houver bloqueio real.",
      "Tudo validado com evidências.",
    ].join("\n");
    expect(extractLegacyStatus(quoted)).toBeUndefined();

    const recovered = [
      "Na análise inicial considerei:",
      "STATUS: FAIL",
      "Mas após reexecutar todos os testes:",
      "**STATUS: PASS**",
    ].join("\n");
    expect(extractLegacyStatus(recovered)).toBe("PASS");

    const explicitFail = "Resumo dos erros.\n- **STATUS: FAIL**\n";
    expect(extractLegacyStatus(explicitFail)).toBe("FAIL");

    expect(extractLegacyStatus("STATUS: FAIL - CSV vazio sem cabeçalho")).toBe("FAIL");
    expect(extractLegacyStatus("STATUS: PASS (14/14 tests passed)")).toBe("PASS");
    expect(extractLegacyStatus("STATUS: PASS ou FAIL")).toBeUndefined();
  });

  it("extrai o último veredito válido fora de cercas e citações, com match case-insensitive", () => {
    const content = [
      "```toml",
      "VERDICT: bad_plan",
      "```",
      "> VERDICT: fail",
      "",
      "Achados analisados.",
      "**VERDICT: Patch**",
    ].join("\n");

    const res = extractStageVerdict(content, "VERDICT", ["pass", "patch", "bad_plan"]);
    expect(res).toEqual({ raw: "Patch", matched: "patch" });

    const unknown = extractStageVerdict("RESULTADO: desconhecido", "RESULTADO", ["ok", "erro"]);
    expect(unknown).toEqual({ raw: "desconhecido", matched: undefined });

    expect(chooseDefaultMockVerdict({ patch: "implement", pass: "next" })).toBe("pass");
    expect(chooseDefaultMockVerdict({ retry: "plan", revisar: "gate" })).toBe("revisar");
  });
});

describe("P0.1 e P0.2: Validação de schema TOML para [stages.on], gate_allow_skip e ask_user", () => {
  it("aceita [stages.on], verdict_field, gate_allow_skip=false e ask_user=true válidos", () => {
    const wf = parseTomlString(
      `
id = "fluxo-veredito"
name = "Fluxo com Veredito"
description = "Valida roteamento simples e ask_user"

[[stages]]
id = "plan"
title = "Planejar"
agent = "planner"
ask_user = true
gate = "approval"
gate_allow_skip = false
prompt_template = "Planeje {{task}}"

[[stages]]
id = "implement"
title = "Implementar"
agent = "developer"
prompt_template = "Implemente {{task}} {{feedback}}"

[[stages]]
id = "review"
title = "Revisar"
agent = "reviewer"
gate_allow_skip = false
verdict_field = "RESULTADO"
prompt_template = "Revise {{task}}"

[stages.on]
pass = "next"
patch = "implement"
bad_plan = "plan"
intent_gap = "gate"
`,
      WorkflowDefinitionSchema,
      "valid-on.toml",
    );

    expect(wf.stages[0]?.ask_user).toBe(true);
    expect(wf.stages[0]?.gate_allow_skip).toBe(false);
    expect(wf.stages[2]?.verdict_field).toBe("RESULTADO");
    expect(wf.stages[2]?.on).toEqual({
      pass: "next",
      patch: "implement",
      bad_plan: "plan",
      intent_gap: "gate",
    });
  });

  it("rejeita configurações inválidas de on, verdict_field, gate_allow_skip e ask_user", () => {
    // 1. on vazio
    expect(() =>
      parseTomlString(
        `
id = "bad-1"
name = "Bad"
description = "Bad"
[[stages]]
id = "s1"
title = "S1"
agent = "planner"
prompt_template = "{{task}}"
[stages.on]
`,
        WorkflowDefinitionSchema,
        "bad-1.toml",
      ),
    ).toThrow(/ao menos um veredito/);

    // 2. verdict_field sem on
    expect(() =>
      parseTomlString(
        `
id = "bad-2"
name = "Bad"
description = "Bad"
[[stages]]
id = "s1"
title = "S1"
agent = "planner"
verdict_field = "RESULTADO"
prompt_template = "{{task}}"
`,
        WorkflowDefinitionSchema,
        "bad-2.toml",
      ),
    ).toThrow(/verdict_field/);

    // 3. destino desconhecido em on
    expect(() =>
      parseTomlString(
        `
id = "bad-3"
name = "Bad"
description = "Bad"
[[stages]]
id = "s1"
title = "S1"
agent = "planner"
prompt_template = "{{task}}"
[stages.on]
ok = "etapa-que-nao-existe"
`,
        WorkflowDefinitionSchema,
        "bad-3.toml",
      ),
    ).toThrow(/destino desconhecido/);

    // 4. ask_user em script
    expect(() =>
      parseTomlString(
        `
id = "bad-4"
name = "Bad"
description = "Bad"
[[stages]]
id = "s1"
title = "S1"
kind = "script"
command = ["echo", "ok"]
ask_user = true
`,
        WorkflowDefinitionSchema,
        "bad-4.toml",
      ),
    ).toThrow(/ask_user = true só é aceito/);

    // 5. gate_allow_skip = false sem gate
    expect(() =>
      parseTomlString(
        `
id = "bad-5"
name = "Bad"
description = "Bad"
[[stages]]
id = "s1"
title = "S1"
agent = "planner"
gate_allow_skip = false
prompt_template = "{{task}}"
`,
        WorkflowDefinitionSchema,
        "bad-5.toml",
      ),
    ).toThrow(/gate_allow_skip = false/);

    // 6. salto para frente pulando aprovação obrigatória
    expect(() =>
      parseTomlString(
        `
id = "bad-6"
name = "Bad"
description = "Bad"
[[stages]]
id = "s1"
title = "S1"
agent = "planner"
prompt_template = "{{task}}"
[stages.on]
atalho = "s3"
[[stages]]
id = "s2"
title = "S2"
agent = "architect"
gate = "approval"
gate_allow_skip = false
prompt_template = "{{task}}"
[[stages]]
id = "s3"
title = "S3"
agent = "developer"
prompt_template = "{{task}}"
`,
        WorkflowDefinitionSchema,
        "bad-6.toml",
      ),
    ).toThrow(/aprovação obrigatória/);
  });

  it("valida no workflow cada combinação de for_each e o salto que perde uma entrada obrigatória", () => {
    const call = { id: "revisar", title: "Revisar", kind: "workflow", workflow: "filho", outputs: [{ key: "review" }] };
    const parse = (stages: unknown[]) => WorkflowDefinitionSchema.parse({ id: "pai", name: "Pai", description: "Teste", stages });
    for (const fields of [{ on: { ok: "next" } }, { verdict_from: "review" }, { verdict_field: "RESULTADO" },
      { on: { ok: "next" }, verdict_from: "review", verdict_field: "RESULTADO" }]) {
      expect(() => parse([{ ...call, for_each: "itens", ...fields }])).toThrow(/for_each.*não suporta/);
    }
    for (const kind of ["agent", "script", "parallel"]) {
      expect(() => parse([{ ...call, kind, verdict_from: "review", on: { ok: "next" } }])).toThrow(/verdict_from.*só é aceito em etapas/);
    }
    const producer = { id: "meio", title: "Meio", agent: "developer", prompt_template: "x", outputs: [{ key: "dados" }] };
    const consumer = { id: "fim", title: "Fim", agent: "developer", prompt_template: "x", inputs: [{ key: "dados" }] };
    const jump = { ...call, on: { ok: "fim", revisar: "next" } };
    expect(() => parse([jump, producer, consumer])).toThrow(/pula a produção da entrada obrigatória/);
    expect(() => parse([jump, producer, { ...consumer, inputs: [{ key: "review" }] }])).not.toThrow();
  });

  it("aceita [stages.on], verdict_field e verdict_from em kind=\"workflow\" sem for_each e rejeita combinações inválidas", () => {
    const valid = parseTomlString(
      `
id = "wf-verdict-ok"
name = "Workflow Verdict OK"
description = "Sub-workflow com roteamento por veredito"

[dependencies]
revisor = "builtin:verify-and-test"

[[stages]]
id = "implementar"
title = "Implementar"
agent = "developer"
max_attempts = 3
prompt_template = "{{task}}"

[[stages]]
id = "revisar"
title = "Revisar"
kind = "workflow"
workflow = "revisor"
verdict_field = "PARECER"
verdict_from = "review_final"
gate_allow_skip = false
max_attempts = 3

[stages.on]
pass = "next"
fix = "implementar"
duvida = "gate"
bloquear = "block"
falhar = "fail"
encerrar = "complete"

[[stages.outputs]]
key = "review_final"
from = "test_report"
required = true

[[stages]]
id = "entregar"
title = "Entregar"
agent = "developer"
prompt_template = "{{task}}"
`,
      WorkflowDefinitionSchema,
      "wf-verdict-ok.toml",
    );
    expect(valid.stages[1]?.on).toEqual({
      pass: "next",
      fix: "implementar",
      duvida: "gate",
      bloquear: "block",
      falhar: "fail",
      encerrar: "complete",
    });
    expect(valid.stages[1]?.verdict_field).toBe("PARECER");
    expect(valid.stages[1]?.verdict_from).toBe("review_final");

    // 1. Rejeita on/verdict_field/verdict_from em workflow com for_each
    expect(() =>
      parseTomlString(
        `
id = "wf-foreach-on"
name = "Bad"
description = "Bad"
[dependencies]
sub = "builtin:verify-and-test"
[[stages]]
id = "lote"
title = "Lote"
kind = "workflow"
workflow = "sub"
for_each = "itens"
[stages.on]
ok = "next"
`,
        WorkflowDefinitionSchema,
        "wf-foreach-on.toml",
      ),
    ).toThrow(/for_each.*não suporta roteamento por veredito/);

    // 2. Rejeita verdict_from em agent ou script
    expect(() =>
      parseTomlString(
        `
id = "agent-verdict-from"
name = "Bad"
description = "Bad"
[[stages]]
id = "s1"
title = "S1"
agent = "reviewer"
verdict_from = "review"
prompt_template = "{{task}}"
[stages.on]
ok = "next"
[[stages.outputs]]
key = "review"
required = true
`,
        WorkflowDefinitionSchema,
        "agent-verdict-from.toml",
      ),
    ).toThrow(/verdict_from.*kind="workflow"/);

    // 3. Rejeita verdict_from sem on
    expect(() =>
      parseTomlString(
        `
id = "wf-verdict-from-no-on"
name = "Bad"
description = "Bad"
[dependencies]
sub = "builtin:verify-and-test"
[[stages]]
id = "s1"
title = "S1"
kind = "workflow"
workflow = "sub"
verdict_from = "review"
[[stages.outputs]]
key = "review"
from = "test_report"
required = true
`,
        WorkflowDefinitionSchema,
        "wf-verdict-from-no-on.toml",
      ),
    ).toThrow(/verdict_from.*tabela "on"/);

    // 4. Rejeita verdict_from apontando para chave não declarada em outputs
    expect(() =>
      parseTomlString(
        `
id = "wf-verdict-from-missing"
name = "Bad"
description = "Bad"
[dependencies]
sub = "builtin:verify-and-test"
[[stages]]
id = "s1"
title = "S1"
kind = "workflow"
workflow = "sub"
verdict_from = "inexistente"
[stages.on]
ok = "next"
[[stages.outputs]]
key = "review"
from = "test_report"
required = true
`,
        WorkflowDefinitionSchema,
        "wf-verdict-from-missing.toml",
      ),
    ).toThrow(/verdict_from.*stages\.outputs/);

    // 5. Rejeita verdict_from apontando para output opcional (required = false)
    expect(() =>
      parseTomlString(
        `
id = "wf-verdict-from-optional"
name = "Bad"
description = "Bad"
[dependencies]
sub = "builtin:verify-and-test"
[[stages]]
id = "s1"
title = "S1"
kind = "workflow"
workflow = "sub"
verdict_from = "review"
[stages.on]
ok = "next"
[[stages.outputs]]
key = "review"
from = "test_report"
required = false
`,
        WorkflowDefinitionSchema,
        "wf-verdict-from-optional.toml",
      ),
    ).toThrow(/required = false/);

    // 6. Rejeita salto para frente de sub-workflow pulando gate obrigatório
    expect(() =>
      parseTomlString(
        `
id = "wf-skip-mandatory"
name = "Bad"
description = "Bad"
[dependencies]
sub = "builtin:verify-and-test"
[[stages]]
id = "s1"
title = "S1"
kind = "workflow"
workflow = "sub"
[stages.on]
atalho = "s3"
[[stages]]
id = "s2"
title = "S2"
agent = "architect"
gate = "approval"
gate_allow_skip = false
prompt_template = "{{task}}"
[[stages]]
id = "s3"
title = "S3"
agent = "developer"
prompt_template = "{{task}}"
`,
        WorkflowDefinitionSchema,
        "wf-skip-mandatory.toml",
      ),
    ).toThrow(/aprovação obrigatória/);
  });
});

describe("P0.2: Exposição controlada de ask_user em buildCopilotSessionOptions", () => {
  it("adiciona apenas ask_user a um agente somente leitura sem abrir shell nem alterar subagentes", async () => {
    const dirs = resolveDefaultDirectories(process.cwd());
    const skillRegistry = new SkillRegistry(dirs.skillDirs);
    await skillRegistry.discover();
    const skillProvider = skillRegistry.createScopedCopilotSkillProvider({
      stageId: "clarify",
      allowedSkillIds: [],
    });

    const options = buildCopilotSessionOptions({
      workflowId: "wf",
      stageId: "clarify",
      attempt: 1,
      prompt: "Esclareça dúvidas",
      askUser: true,
      onUserInputRequest: async () => ({ answer: "PostgreSQL", wasFreeform: false }),
      agent: {
        id: "architect",
        name: "Arquiteto",
        role: "architect",
        description: "Somente leitura",
        tools: ["view", "grep", "glob"],
        custom_tools: [],
        mcp_servers: [],
        default_skills: [],
        prompt: "Analise o projeto",
      },
      subagents: [
        {
          id: "reviewer",
          name: "Revisor",
          role: "reviewer",
          description: "Somente leitura",
          tools: ["view", "grep", "glob"],
          custom_tools: [],
          mcp_servers: [],
          default_skills: [],
          prompt: "Revise",
        },
      ],
      requiredSkills: [],
      optionalSkillIds: [],
      skillProvider,
      sandbox: { workingDirectory: process.cwd(), kind: "local" },
      emit: () => {},
    });

    const primary = options.agents?.definitions?.[0];
    const sub = options.agents?.definitions?.[1];
    expect(primary?.tools).toEqual(["view", "grep", "glob", "ask_user"]);
    expect(primary?.tools).not.toContain("bash");
    expect(sub?.tools).toEqual(["view", "grep", "glob"]);
    expect(options.interaction?.askUserVariant).toBe("legacy");
    expect(typeof options.interaction?.onUserInputRequest).toBe("function");

    const answer = await options.interaction!.onUserInputRequest!(
      { question: "Qual banco?", choices: ["PostgreSQL", "SQLite"], allowFreeform: true },
      { sessionId: "s-1" },
    );
    expect(answer).toEqual({ answer: "PostgreSQL", wasFreeform: false });
  });
});

it("ignora código indentado e cercas longas, reconhece ênfase e normaliza destinos", () => {
  expect(extractLegacyStatus("STATUS: PASS\n    STATUS: FAIL")).toBe("PASS");
  expect(extractStageVerdict("VERDICT: __ok__\n~~~~\n~~~\nVERDICT: erro\n~~~~")).toEqual({ raw: "ok", matched: "ok" });
  expect(chooseDefaultMockVerdict({ erro: "fail", ok: " next " })).toBe("ok");
});

it("valida caminhos por complexidade, inclusive saltos encadeados e produtores após o destino", () => {
  const stage = (id: string, extra = {}) => ({ id, title: id, agent: "planner", prompt_template: "{{task}}", ...extra });
  const producer = (id: string, extra = {}) => stage(id, { artifact_key: "doc", ...extra });
  const check = (...stages: unknown[]) => WorkflowDefinitionSchema.safeParse({
    id: "route", name: "Route", description: "Route", stages: [...stages, stage("end", { inputs: [{ key: "doc" }] })],
  }).success;
  const start = stage("start", { on: { ok: "dest" }, when_complexity: ["simple"] });
  expect(check(start, producer("one"), producer("dest"))).toBe(true);
  expect(check(producer("early", { when_complexity: ["simple"] }), start, producer("one"), stage("dest"))).toBe(true);
  expect(check(start, producer("one"), producer("dest", { optional: true }))).toBe(false);
  expect(check(stage("first", { on: { ok: "start" } }), producer("early"), start, producer("one"), stage("dest"))).toBe(false);
  expect(check(start, stage("review", { on: { ok: "gate" }, gate_allow_skip: false }), producer("dest"))).toBe(false);
});

it.each(["answer", "timeout", "active", "cancel", "throw", "abort"])("SDK pausa o relógio e encerra a sessão (%s)", async (mode) => {
  vi.useFakeTimers();
  try {
    const controller = new AbortController();
    let signal: AbortSignal | undefined;
    const abort = vi.fn(async () => {});
    const disconnect = vi.fn(async () => {});
    const runtime = new CopilotSdkRuntime({
      clientFactory: () => ({
        start: async () => {},
        stop: async () => [],
        createSession: async (options: ReturnType<typeof buildCopilotSessionOptions>) => ({
          on: () => () => {},
          abort, disconnect,
          sendAndWait: async () => {
            await new Promise(resolve => setTimeout(resolve, 7));
            await options.interaction!.onUserInputRequest!({ question: "Qual?" }, { sessionId: "s" }).catch(() => {});
            if (mode !== "answer") await new Promise(() => {});
            return { data: { content: "OK" } };
          },
        }),
      }) as never,
    });
    const run = runtime.executeStage({
      workflowId: "wf", stageId: "test", attempt: 1, prompt: "test",
      agent: { id: "planner", prompt: "test" }, requiredSkills: [], optionalSkillIds: [], subagents: [],
      sandbox: { workingDirectory: process.cwd() }, emit: () => {},
      signal: controller.signal, askUser: true, timeoutMs: 10, userInputTimeoutMs: 100,
      onUserInputRequest: async (request) => {
        signal = request.signal;
        if (mode === "throw") throw new Error("erro humano");
        if (mode === "abort") controller.abort();
        if (mode === "timeout") await new Promise(() => {});
        await new Promise(resolve => setTimeout(resolve, 50));
        return { answer: "ok", wasFreeform: true, cancelled: mode === "cancel" };
      },
    } as StageRunRequest);
    await vi.advanceTimersByTimeAsync(mode === "active" ? 61 : 120);
    const result = await run;
    expect(result.status).toBe(mode === "answer" ? "passed" : "failed");
    if (mode === "timeout") expect(result.error).toMatch(/espera por resposta humana/);
    if (mode === "active") expect(result.error).toContain("10 ms");
    if (mode === "cancel") expect(result.userInputFailure).toBe("cancelled");
    if (mode === "throw") expect(result.error).toBe("erro humano");
    expect(signal?.aborted).toBe(true);
    expect(abort).toHaveBeenCalledTimes(mode === "answer" ? 0 : 1);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    await runtime.stop();
  } finally {
    vi.useRealTimers();
  }
});

it("reconhece a cerca aberta na linha de um item de lista", () => {
  for (const list of [
    "- ```bash\n  npm test\n  ```", "1. ```\n   npm test\n   ```\n2. ```\n   npm run lint\n   ```", "10) ~~~\n    npm test\n    ~~~",
    "- a\n  - ```\n    npm test\n    ```", "- ```\n  npm test", "* ```npm test```",
  ]) {
    expect(extractLegacyStatus(`${list}\nSTATUS: FAIL`), list).toBe("FAIL");
    expect(extractLegacyStatus(`${list}\r\n\r\nSTATUS: FAIL`.replaceAll(/\r?\n/g, "\r\n")), list).toBe("FAIL");
  }
  expect(extractLegacyStatus("- ```\n  STATUS: FAIL\n\n  STATUS: FAIL\n  ```\nSTATUS: PASS")).toBe("PASS");
});

describe("cerca não encerrada dentro de um item de lista", () => {
  it("termina com o item, pelas regras de CommonMark", () => {
    for (const list of [
      "- Testes:\n\n  ```bash\n  npm test\n",
      "- Testes:\n  ~~~\n  npm test",
      "1. Testes:\n   ```\n   npm test\n\n2. Lint: ok",
      "10) Testes:\n\n    ```\n    npm test\n",
      "- a\n  - b\n\n    ```bash\n    npm test\n  - c",
      "-\tTestes:\n\n\t```\n\tnpm test\n",
      // "b" continua o parágrafo do item, então a cerca ainda pertence a ele.
      "- a\nb\n  ```\n  npm test",
    ]) {
      for (const end of ["\n", "\r\n"]) {
        const text = `${list}\nSTATUS: FAIL\nVERDICT: patch`.replaceAll("\n", end);
        expect(extractLegacyStatus(text), text).toBe("FAIL");
        expect(extractStageVerdict(text)?.matched, text).toBe("patch");
      }
    }
  });

  it("não encerra blocos que não pertencem ao item", () => {
    for (const list of [
      "- a\n\nTexto:\n  ```\n  npm test", "2024. fim\n\n  ```\n  npm test", "- a\n***\n  ```\n  npm test", "-a\n  ```\n  npm test",
    ]) {
      expect(extractLegacyStatus(`${list}\nSTATUS: FAIL\n  \`\`\`\nSTATUS: PASS`), list).toBe("PASS");
    }
    // Uma cerca completa no item continua ocultando exemplos.
    expect(extractLegacyStatus("- Exemplo:\n\n  ```\n  STATUS: FAIL\n\n  STATUS: FAIL\n  ```\n\nSTATUS: PASS")).toBe("PASS");
  });

  it("não perde uma falha quando o conteúdo do bloco está sem o recuo do item", () => {
    const loose = (end: string) => `1. Rodei:\n   \`\`\`\nnpm test\n   \`\`\`\n${end}`;
    expect(extractLegacyStatus(loose("STATUS: FAIL"))).toBe("FAIL");
    expect(extractLegacyStatus(`${loose("2. Rodei:")}\n   \`\`\`\nnpm run lint\n   \`\`\`\nSTATUS: FAIL`)).toBe("FAIL");
    expect(extractLegacyStatus("- ```\nnpm test\n```\nSTATUS: FAIL")).toBe("FAIL");
    expect(extractLegacyStatus("- a\n  ```\n  npm test\nSTATUS: FAIL\n```\nfim")).toBe("FAIL");
    expect(extractLegacyStatus("- a\n    ```\n    npm test\n  STATUS: FAIL")).toBe("FAIL");
  });

  it("não perde uma falha quando o conteúdo sem recuo tem outra cerca", () => {
    for (const inner of ["~~~", "```diff"]) {
      expect(extractLegacyStatus(`1. Rodei:\n   \`\`\`\nnpm test\n${inner}\n   \`\`\`\nSTATUS: FAIL`), inner).toBe("FAIL");
    }
    expect(extractLegacyStatus("- a\n  ```\n  npm test\n\n~~~\nSTATUS: FAIL\n~~~\n\nSTATUS: PASS")).toBe("PASS");
  });

  it("reconhece a cerca na linha de um item numerado logo abaixo de um parágrafo", () => {
    for (const fence of ["```", "~~~"]) {
      const text = `1. Rodei os testes:\n${fence}bash\nnpm test\n${fence}\nDois falharam.\n2. ${fence}bash\n   npm run lint\n   ${fence}\n\nSTATUS: FAIL\nVERDICT: patch`;
      expect(extractLegacyStatus(text)).toBe("FAIL");
      expect(extractStageVerdict(text)?.matched).toBe("patch");
      expect(extractLegacyStatus(`Exemplo:\n2. ${fence}\n   STATUS: FAIL\n   ${fence}\nSTATUS: PASS`)).toBe("PASS");
    }
    // Sem cerca, a linha continua o parágrafo e não abre um item.
    expect(extractLegacyStatus("Lançado em\n2024. fim\n  ```\n  npm test\nSTATUS: FAIL\n  ```\nSTATUS: PASS")).toBe("PASS");
  });

  it("aceita o veredito depois de um bloco do item fechado sem recuo", () => {
    const text = (verdict: string) => `- Testes:\n  \`\`\`bash\n  npm test\n\`\`\`\n\n${verdict}`;
    expect(extractStageVerdict(text("VERDICT: pass"))?.matched).toBe("pass");
    expect(extractStageVerdict(text("VERDICT: patch"))?.matched).toBe("patch");
    // Sem outra leitura que feche o bloco, o veredito continua sendo código.
    expect(extractStageVerdict("- Testes:\n  ```bash\n  VERDICT: pass")).toBeUndefined();
    expect(extractStageVerdict(text("VERDICT: patch\n\n```\nVERDICT: pass\n```"))).toBeUndefined();
  });

  it("recusa o veredito quando as leituras possíveis divergem", () => {
    // O autor pode ter citado o veredito como saída de um comando.
    expect(extractStageVerdict("1. Saída:\n   ```\nVERDICT: pass\n   ```\nNão aprovado.")).toBeUndefined();
    // Com os blocos seguintes completos, só a leitura de CommonMark faz sentido.
    expect(extractStageVerdict("- a\n  ```bash\n  npm test\n\n## Log\n```\nlog\n```\n\nVERDICT: patch")?.matched).toBe("patch");
  });
});

it("não trata código inline de três crases como abertura de cerca", () => {
  const body = (command: string) => `${command}\n2 testes falharam.\nSTATUS: FAIL\nVERDICT: patch`;
  for (const command of ["```npm test```", "   ````npm test```` agora", "``` a ` b"]) {
    expect(extractLegacyStatus(body(command)), command).toBe("FAIL");
    expect(extractStageVerdict(body(command))?.matched, command).toBe("patch");
  }
  // Cercas reais, inclusive a de tis com crases na info string, continuam ocultando o conteúdo.
  for (const opening of ["```", "```txt", "~~~", "~~~ a`b```"]) {
    expect(extractLegacyStatus(body(opening)), opening).toBeUndefined();
    expect(extractStageVerdict(body(opening)), opening).toBeUndefined();
  }
  // Dentro de um bloco aberto, a linha inline é conteúdo e não o encerra.
  expect(extractLegacyStatus("```\n```npm test```\nSTATUS: FAIL\n```\nSTATUS: PASS")).toBe("PASS");
});

describe("linha sem \">\" que continua uma citação", () => {
  const verdict = (text: string) => extractStageVerdict(text)?.matched;

  it("não vale como veredito nem escolhe entre leituras diferentes", () => {
    for (const quote of [
      "> Exemplo de aprovação", ">Exemplo", "> > Exemplo", ">> Exemplo\n> ainda nela", "> - Exemplo", "> 2) Exemplo\n> texto", "- > Exemplo", "1. Lista\n   > Exemplo",
      "> Exemplo\ncontinua", "> Exemplo\n\u00a0", "> ```\n> código\n> ```\n> Exemplo", "> - a\n>\n>   Exemplo", ">\tExemplo", "> `texto`", "> 1.5 texto", "> Exemplo\n===",
    ]) {
      for (const end of ["\n", "\r\n"]) {
        const text = (...parts: string[]) => parts.join("\n").replaceAll("\n", end);
        expect(verdict(text(quote, "VERDICT: go")), quote).toBeUndefined();
        expect(verdict(text("VERDICT: block", "", quote, "VERDICT: go")), quote).toBeUndefined();
        expect(verdict(text("VERDICT: go", "", quote, "**VERDICT: block**")), quote).toBeUndefined();
        // As duas leituras concordam, ou o último marcador está fora da citação.
        expect(verdict(text("VERDICT: go", "", quote, "VERDICT: Go")), quote).toBe("go");
        expect(verdict(text(quote, "VERDICT: go", "", "VERDICT: block")), quote).toBe("block");
        expect(verdict(text(quote, "", "VERDICT: go")), quote).toBe("go");

        expect(extractLegacyStatus(text(quote, "STATUS: PASS")), quote).toBeUndefined();
        expect(extractLegacyStatus(text(quote, "STATUS: FAIL")), quote).toBe("FAIL");
        expect(extractLegacyStatus(text("STATUS: FAIL", "", quote, "STATUS: PASS")), quote).toBe("FAIL");
        expect(extractLegacyStatus(text("STATUS: PASS", "", quote, "STATUS: FAIL")), quote).toBe("FAIL");
        expect(extractLegacyStatus(text(quote, "STATUS: FAIL", "", "STATUS: PASS")), quote).toBe("PASS");
      }
    }
  });

  it("aceita o marcador quando a citação já terminou", () => {
    for (const quote of [
      "> Exemplo\n>", "> Exemplo\n> ", "> # Título", "> Título\n> ===", "> ***", "> ```\n> código", "> ```\n> código\n> ```", "> ~~~\n> a\n>\n> b", ">     código", "> -", ">",
      "> Exemplo\n# Título", "> Exemplo\n***", "> Exemplo\n---", "> Exemplo\n```\ncódigo\n```", "- > Exemplo\n  >", "> > Exemplo\n> >", "> > Exemplo\n>",
    ]) {
      expect(verdict(`VERDICT: block\n\n${quote}\nVERDICT: go`), quote).toBe("go");
      expect(extractLegacyStatus(`STATUS: FAIL\n\n${quote}\nSTATUS: PASS`), quote).toBe("PASS");
    }
    for (const marker of ["-", "*"]) expect(verdict(`> Exemplo\n${marker} VERDICT: go`), marker).toBe("go");
    // O item encerra a citação, mesmo com outro número inicial, e o marcador continua o texto do item.
    expect(verdict("> Exemplo\n2024) texto\nVERDICT: go")).toBe("go");
  });

  it("lê citações muito aninhadas sem estourar a pilha e na dúvida recusa", () => {
    expect(verdict(`${">".repeat(100_000)} a\nVERDICT: go`)).toBeUndefined();
    expect(verdict(`${"> - ".repeat(20_000)} a\nVERDICT: go`)).toBeUndefined();
  });
});
