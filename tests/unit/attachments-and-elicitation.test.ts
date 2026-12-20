import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildCopilotSessionOptions,
  CopilotSdkRuntime,
  detectImageMimeFromMagicBytes,
  MAX_ATTACHMENTS_PER_RUN,
  MAX_BLOB_BYTES,
  normalizeElicitationSchema, parseAttachmentSpec, verifyAttachments,
  resolveRunAttachment,
  resolveRunAttachments,
  toAttachmentMetadata,
  toSdkAttachments,
  validateElicitationResponse,
  WorkflowDefinitionSchema,
  type AgentDefinition,
  type ElicitationSchema,
  type StageRunRequest,
} from "../../src/index.js";
import { parseCliArgs } from "../../src/cli.js";

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const VALID_GIF = Buffer.from("GIF89a\x01\x00\x01\x00", "binary");
const VALID_WEBP = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

const baseAgent: AgentDefinition = {
  id: "architect",
  name: "Arquiteto",
  description: "Analisa requisitos",
  prompt: "Você é o arquiteto.",
  tools: ["view", "grep", "glob"],
  default_skills: [],
  tags: [],
};

function makeStageRequest(overrides: Partial<StageRunRequest> = {}): StageRunRequest {
  return {
    workflowId: "wf-test",
    stageId: "clarify",
    attempt: 1,
    prompt: "Analise o pedido",
    agent: baseAgent,
    subagents: [],
    requiredSkills: [],
    optionalSkillIds: [],
    skillProvider: {
      listSkills: async () => [],
      readSkill: async () => null,
    },
    sandbox: { kind: "local", workingDirectory: "/tmp/repo" },
    emit: () => {},
    ...overrides,
  };
}

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), "devx-p3-unit-"));
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe("Pacote 3 (unit): Anexos Nativos", () => {
  it("preserva a unidade Windows e aceita nomes de um caractere", () => {
    const file = String.raw`C:\dir\file.ts`;
    expect(parseAttachmentSpec(file)).toEqual({ rawPath: file });
    expect(parseAttachmentSpec(file + ":10-20")).toEqual({ rawPath: file, lineRange: { start: 10, end: 20 } });
    expect(parseAttachmentSpec("a:1-1").lineRange).toEqual({ start: 1, end: 1 });
    expect(() => parseAttachmentSpec("a\x1b[2J")).toThrow(/controle/);
    for (const value of ["", "--attach"]) {
      expect(() => parseCliArgs(["run", "x", "--attach", value], tmpDir)).toThrow(/valor/);
    }
    expect(parseCliArgs(["run", "x", "--non-interactive"], tmpDir)).toMatchObject({ nonInteractive: true, headless: true });
  });

  it("bloqueia escapes, diretórios com segredos, binários, alterações e excesso total", async () => {
    const root = path.join(tmpDir, "repo");
    await mkdir(path.join(root, "pasta"), { recursive: true });
    await writeFile(path.join(root, "pasta/.env"), "segredo");
    await writeFile(path.join(tmpDir, "fora"), "privado");
    if (process.platform !== "win32") await symlink(path.join(tmpDir, "fora"), path.join(root, "link"));
    const invalidPaths = ["../fora", "pasta", ".", ...(process.platform !== "win32" ? ["link"] : [])];
    for (const name of invalidPaths) await expect(resolveRunAttachment(name, root)).rejects.toThrow();
    const file = path.join(root, "a");
    await writeFile(file, Buffer.from([0xff, 0xfe]));
    await expect(resolveRunAttachment("a:1-1", root)).rejects.toThrow(/binário/);
    const original = await resolveRunAttachments(["a"], root);
    await writeFile(file, "02");
    await expect(verifyAttachments(original, root)).rejects.toThrow(/alterado/);
    await writeFile(file, Buffer.alloc(MAX_BLOB_BYTES));
    await expect(resolveRunAttachments(Array(5).fill("a"), root)).rejects.toThrow(/20 MiB/);
    await rm(file);
    await expect(verifyAttachments(original, root)).rejects.toThrow(/não encontrado/);
  });

  it.skipIf(process.platform === "win32")("recusa FIFO sem abrir para leitura", async () => {
    execFileSync("mkfifo", [path.join(tmpDir, "fifo")]);
    await expect(resolveRunAttachment("fifo", tmpDir)).rejects.toThrow(/FIFO/);
  });

  it("recusa esquemas inválidos, formatos incorretos e opções duplicadas", () => {
    for (const properties of [
      { x: { type: "string", enum: [1] } }, { x: { type: "boolean", default: 1 } },
      { x: { type: "integer", minimum: 2, maximum: 1 } }, { x: { type: "array", items: { anyOf: [] } } },
      { constructor: { type: "string" } }, { x: null },
      Object.fromEntries(Array.from({ length: 33 }, (_, i) => [String(i), { type: "string" }])),
    ]) expect(() => normalizeElicitationSchema({ type: "object", properties } as ElicitationSchema)).toThrow(/inválido/);
    const schema = normalizeElicitationSchema({ type: "object", properties: {
      a: { type: "array", items: { type: "string", enum: ["a", "b"] } },
      b: { type: "string", format: "date" },
      c: { type: "string", oneOf: [{ const: "ok", title: "Sim" }] },
    } });
    for (const content of [{ a: ["b", "b"] }, { b: "2026-02-30" }, { c: "no" }]) {
      expect(validateElicitationResponse(schema, { action: "accept", content }).ok).toBe(false);
    }
  });

  it("detecta magic bytes de PNG, JPEG, GIF e WEBP", () => {
    expect(detectImageMimeFromMagicBytes(VALID_PNG)).toBe("image/png");
    expect(detectImageMimeFromMagicBytes(VALID_JPEG)).toBe("image/jpeg");
    expect(detectImageMimeFromMagicBytes(VALID_GIF)).toBe("image/gif");
    expect(detectImageMimeFromMagicBytes(VALID_WEBP)).toBe("image/webp");
    expect(detectImageMimeFromMagicBytes(Buffer.from("plain text"))).toBeNull();
  });

  it("resolve file, directory, selection e blob (imagem) e converte para SDK e metadados sem base64", async () => {
    await mkdir(path.join(tmpDir, "docs"), { recursive: true });
    await writeFile(path.join(tmpDir, "app.ts"), "linha1\nlinha2\nlinha3\nlinha4\n", "utf8");
    await writeFile(path.join(tmpDir, "print.png"), VALID_PNG);

    const attachments = await resolveRunAttachments(
      ["app.ts", "app.ts:2-3", "docs", "print.png"],
      tmpDir,
    );

    expect(attachments).toHaveLength(4);
    expect(attachments[0]!.kind).toBe("file");
    expect(attachments[1]).toMatchObject({
      kind: "selection",
      displayName: "app.ts:2-3",
      lineRange: { start: 2, end: 3 },
      text: "linha2\nlinha3",
    });
    expect(attachments[2]!.kind).toBe("directory");
    expect(attachments[3]).toMatchObject({
      kind: "blob",
      mimeType: "image/png",
      data: VALID_PNG.toString("base64"),
      bytes: VALID_PNG.length,
    });

    const blob = attachments[3]!;
    if (blob.kind === "blob") expect(() => toSdkAttachments([{ ...blob, data: blob.data + "!" }])).toThrow(/inválidos/);
    const sdk = toSdkAttachments(attachments);
    expect(sdk[0]).toMatchObject({ type: "file", displayName: "app.ts" });
    expect(sdk[1]).toMatchObject({
      type: "selection",
      displayName: "app.ts:2-3",
      selection: { start: { line: 1, character: 0 }, end: { line: 2, character: 6 } },
      text: "linha2\nlinha3",
    });
    expect(sdk[2]).toMatchObject({ type: "directory", displayName: "docs" });
    expect(sdk[3]).toMatchObject({
      type: "blob",
      mimeType: "image/png",
      data: VALID_PNG.toString("base64"),
    });

    const meta = attachments.map(toAttachmentMetadata);
    expect(JSON.stringify(meta)).not.toContain(VALID_PNG.toString("base64"));
    expect(meta[3]).toEqual({
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      kind: "blob",
      displayName: "print.png",
      relativePath: "print.png",
      mimeType: "image/png",
      bytes: VALID_PNG.length,
    });
  });

  it("recusa arquivo inexistente, vazio, imagem falsa, acima do limite, linha inválida, symlink quebrado, segredo e excesso de anexos", async () => {
    await writeFile(path.join(tmpDir, "vazio.txt"), "", "utf8");
    await writeFile(path.join(tmpDir, "falso.png"), "isto não é png", "utf8");
    await writeFile(path.join(tmpDir, "curto.ts"), "a\nb\n", "utf8");
    await writeFile(path.join(tmpDir, ".env"), "SECRET=123\n", "utf8");
    if (process.platform !== "win32") {
      await symlink(path.join(tmpDir, "nao-existe.txt"), path.join(tmpDir, "link-quebrado.txt"));
    }

    await expect(resolveRunAttachment("inexistente.ts", tmpDir)).rejects.toThrow(/não encontrado/i);
    await expect(resolveRunAttachment("vazio.txt", tmpDir)).rejects.toThrow(/vazio/i);
    await expect(resolveRunAttachment("falso.png", tmpDir)).rejects.toThrow(/bytes iniciais/i);
    await expect(resolveRunAttachment("curto.ts:0-2", tmpDir)).rejects.toThrow(/Intervalo de linhas inválido/i);
    await expect(resolveRunAttachment("curto.ts:3-2", tmpDir)).rejects.toThrow(/Intervalo de linhas inválido/i);
    await expect(resolveRunAttachment("curto.ts:1-5", tmpDir)).rejects.toThrow(/fora do arquivo/i);
    if (process.platform !== "win32") {
      await expect(resolveRunAttachment("link-quebrado.txt", tmpDir)).rejects.toThrow(/Symlink inválido/i);
    }
    await expect(resolveRunAttachment(".env", tmpDir)).rejects.toThrow(/sensível\/segredo/i);

    const bigPng = Buffer.alloc(MAX_BLOB_BYTES + 16);
    VALID_PNG.copy(bigPng);
    await writeFile(path.join(tmpDir, "gigante.png"), bigPng);
    await expect(resolveRunAttachment("gigante.png", tmpDir)).rejects.toThrow(/limite máximo/i);

    const many = Array.from({ length: MAX_ATTACHMENTS_PER_RUN + 1 }, () => "curto.ts");
    await expect(resolveRunAttachments(many, tmpDir)).rejects.toThrow(/Limite máximo de 10 anexos/i);
  });

  it("parseCliArgs aceita --attach repetível em run, tui e resume e rejeita em list", () => {
    const runParsed = parseCliArgs(["run", "Corrigir bug", "--attach", "a.ts", "--attach", "b.ts:1-5"], tmpDir);
    expect(runParsed.attachSpecs).toEqual(["a.ts", "b.ts:1-5"]);

    const tuiParsed = parseCliArgs(["tui", "--attach", "print.png"], tmpDir);
    expect(tuiParsed.attachSpecs).toEqual(["print.png"]);

    const resumeParsed = parseCliArgs(["resume", "run-1234", "--attach", "docs"], tmpDir);
    expect(resumeParsed.attachSpecs).toEqual(["docs"]);

    expect(() => parseCliArgs(["list", "--attach", "a.ts"], tmpDir)).toThrow(/Opção inválida/i);
  });
});

describe("Pacote 3 (unit): Schema, validação e CopilotSdkRuntime para elicitation e anexos", () => {
  it("valida ask_user_mode no schema TOML mantendo retrocompatibilidade de ask_user", () => {
    const legacyOk = WorkflowDefinitionSchema.safeParse({
      id: "wf-legacy",
      name: "Legacy",
      description: "Teste",
      stages: [
        { id: "s1", title: "S1", agent: "architect", ask_user: true, prompt_template: "{{task}}" },
      ],
    });
    expect(legacyOk.success).toBe(true);

    const elicitationOk = WorkflowDefinitionSchema.safeParse({
      id: "wf-el",
      name: "Elicitation",
      description: "Teste",
      stages: [
        {
          id: "s1",
          title: "S1",
          agent: "architect",
          ask_user: true,
          ask_user_mode: "elicitation",
          prompt_template: "{{task}}",
        },
      ],
    });
    expect(elicitationOk.success).toBe(true);

    const withoutAskUser = WorkflowDefinitionSchema.safeParse({
      id: "wf-bad",
      name: "Bad",
      description: "Teste",
      stages: [
        {
          id: "s1",
          title: "S1",
          agent: "architect",
          ask_user: false,
          ask_user_mode: "elicitation",
          prompt_template: "{{task}}",
        },
      ],
    });
    expect(withoutAskUser.success).toBe(false);
  });

  it("valida campos tipados (string, enum, boolean, number, integer, required) em validateElicitationResponse", () => {
    const schema: ElicitationSchema = {
      type: "object",
      properties: {
        ambiente: { type: "string", title: "Ambiente", enum: ["dev", "staging", "prod"] },
        nome: { type: "string", title: "Nome" },
        confirmar: { type: "boolean", title: "Confirmar" },
        replicas: { type: "integer", title: "Réplicas", minimum: 1, maximum: 10 },
      },
      required: ["ambiente", "nome", "confirmar", "replicas"],
    };

    expect(
      validateElicitationResponse(schema, {
        action: "accept",
        content: { ambiente: "staging", nome: "api-pagamentos", confirmar: true, replicas: 3 },
      }),
    ).toEqual({
      ok: true,
      action: "accept",
      content: { ambiente: "staging", nome: "api-pagamentos", confirmar: true, replicas: 3 },
    });

    // String obrigatória vazia recusada
    expect(
      validateElicitationResponse(schema, {
        action: "accept",
        content: { ambiente: "staging", nome: "   ", confirmar: true, replicas: 3 },
      }).ok,
    ).toBe(false);

    // Enum inválido
    expect(
      validateElicitationResponse(schema, {
        action: "accept",
        content: { ambiente: "qa", nome: "api", confirmar: true, replicas: 3 },
      }).ok,
    ).toBe(false);

    // Integer com decimal
    expect(
      validateElicitationResponse(schema, {
        action: "accept",
        content: { ambiente: "dev", nome: "api", confirmar: false, replicas: 2.5 },
      }).ok,
    ).toBe(false);

    // Decline e cancel
    expect(validateElicitationResponse(schema, { action: "decline" })).toEqual({ ok: true, action: "decline" });
    expect(validateElicitationResponse(schema, { action: "cancel" })).toEqual({ ok: true, action: "cancel" });
  });

  it("configura interaction.askUserVariant='elicitation' e onElicitationRequest em buildCopilotSessionOptions", async () => {
    const onElicitation = vi.fn(async () => ({ action: "accept" as const, content: { ok: true } }));
    const opts = buildCopilotSessionOptions(
      makeStageRequest({
        askUser: true,
        askUserMode: "elicitation",
        onElicitationRequest: onElicitation,
      }),
    );

    expect(opts.interaction?.askUserVariant).toBe("elicitation");
    expect(typeof opts.interaction?.onElicitationRequest).toBe("function");
    expect(opts.agents?.definitions?.[0]?.tools).toContain("ask_user");

    // Subagente não pode usar ask_user
    const preDecision = opts.hooks?.handlers?.onPreToolUse?.(
      { toolName: "ask_user", agentId: "sub1", sessionId: "s1" } as never,
      { sessionId: "s1" } as never,
    );
    expect(preDecision).toEqual({ permissionDecision: "deny" });

    // Invoca handler e verifica repasse
    const res = await opts.interaction!.onElicitationRequest!({
      sessionId: "s1",
      message: "Preencha",
      requestedSchema: { type: "object", properties: { ok: { type: "boolean" } } },
    });
    expect(res).toEqual({ action: "accept", content: { ok: true } });
    expect(await opts.interaction!.onElicitationRequest!({
      sessionId: "s1", mode: "url", message: "Abrir", url: "https://segredo@exemplo.test",
    })).toEqual({ action: "decline" });
    expect(onElicitation).toHaveBeenCalledTimes(1);
    const disabled = buildCopilotSessionOptions(makeStageRequest({ askUser: false, askUserMode: "elicitation", onElicitationRequest: onElicitation }));
    expect(disabled.interaction).toBeUndefined();
    expect(disabled.tools?.excludedTools).toContain("builtin:ask_user");

    // Em readOnlyStrict, elicitation não é exposto
    const roOpts = buildCopilotSessionOptions(
      makeStageRequest({
        readOnlyStrict: true,
        askUser: true,
        askUserMode: "elicitation",
        onElicitationRequest: onElicitation,
      }),
    );
    expect(roOpts.interaction).toBeUndefined();
  });

  it("mantém interaction ao retomar e interrompe espera humana sem aceitar resposta tardia", async () => {
    let signal: AbortSignal | undefined;
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const client = {
      start: async () => {}, stop: async () => [],
      resumeSession: async (_id: string, opts: ReturnType<typeof buildCopilotSessionOptions>) => ({
        sessionId: "sessao", on: () => () => {}, disconnect: async () => {},
        sendAndWait: async () => {
          expect(opts.interaction?.askUserVariant).toBe("elicitation");
          await opts.interaction!.onElicitationRequest!({
            sessionId: "sessao", message: "Confirmar?", requestedSchema: { type: "object", properties: { ok: { type: "boolean" } } },
          });
          return { data: { content: "ok" } };
        },
      }),
    };
    const runtime = new CopilotSdkRuntime({ clientFactory: () => client as never });
    const result = await runtime.executeStage(makeStageRequest({
      resumeSessionId: "sessao", askUser: true, askUserMode: "elicitation", userInputTimeoutMs: 25,
      onElicitationRequest: async req => {
        signal = req.signal;
        await pending;
        return { action: "accept", content: { ok: true } };
      },
    }));
    expect(signal?.aborted).toBe(true);
    expect(result.userInputFailure).toBe("failed");
    expect(result.error).toContain("espera por resposta humana");
    finish();
    await runtime.stop();
  });

  it("CopilotSdkRuntime repassa attachments em sendAndWait e pausa timer ativo durante elicitation", async () => {
    await writeFile(path.join(tmpDir, "print.png"), VALID_PNG);
    const attachments = await resolveRunAttachments(["print.png"], tmpDir);

    let capturedSendArgs: unknown;
    let capturedCreateOpts: ReturnType<typeof buildCopilotSessionOptions> | undefined;

    const fakeClient = {
      start: async () => {},
      stop: async () => [],
      createSession: async (opts: ReturnType<typeof buildCopilotSessionOptions>) => {
        capturedCreateOpts = opts;
        return {
          sessionId: "sdk-sess-1",
          on: () => () => {},
          sendAndWait: async (msg: unknown) => {
            capturedSendArgs = msg;
            // Dispara elicitation que demora 80ms (> timeout ativo de 50ms) para provar pausa do timer!
            await opts.interaction!.onElicitationRequest!({
              sessionId: "sdk-sess-1",
              message: "Confirmar deploy com segredo MY_SUPER_SECRET?",
              requestedSchema: {
                type: "object",
                properties: { confirmar: { type: "boolean", title: "Confirmar" } },
                required: ["confirmar"],
              },
            });
            return { data: { content: "Etapa concluída com anexo e formulário." } };
          },
          disconnect: async () => {},
        };
      },
    };

    const runtime = new CopilotSdkRuntime({
      clientFactory: () => fakeClient as never,
    });

    let seenMessage = "";
    const prevEnv = process.env.DEVX_TEST_ELICITATION_SECRET;
    process.env.DEVX_TEST_ELICITATION_SECRET = "MY_SUPER_SECRET";
    try {
      const response = await runtime.executeStage(
        makeStageRequest({
          askUser: true,
          askUserMode: "elicitation",
          attachments,
          timeoutMs: 50,
          userInputTimeoutMs: 5_000,
          customTools: [
            {
              id: "dummy_tool",
              description: "Dummy",
              command: ["node", "-e", "console.log('ok')"],
              args: [],
              env: ["DEVX_TEST_ELICITATION_SECRET"],
              parameters: {},
              read_only: true,
              timeout_ms: 5000,
            },
          ],
          onElicitationRequest: async (req) => {
            seenMessage = req.message;
            await new Promise((r) => setTimeout(r, 80));
            return { action: "accept", content: { confirmar: true } };
          },
        }),
      );

      expect(response.status).toBe("passed");
      expect(capturedCreateOpts?.interaction?.askUserVariant).toBe("elicitation");
      expect(seenMessage).toContain("[oculto]");
      expect(seenMessage).not.toContain("MY_SUPER_SECRET");
      expect(capturedSendArgs).toMatchObject({
        prompt: "Analise o pedido",
        attachments: [
          {
            type: "blob",
            mimeType: "image/png",
            data: VALID_PNG.toString("base64"),
            displayName: "print.png",
          },
        ],
      });
    } finally {
      if (prevEnv === undefined) delete process.env.DEVX_TEST_ELICITATION_SECRET;
      else process.env.DEVX_TEST_ELICITATION_SECRET = prevEnv;
      await runtime.stop();
    }
  });
});
