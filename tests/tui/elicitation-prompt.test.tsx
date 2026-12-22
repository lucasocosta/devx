import React from "react";
import stringWidth from "string-width";
import { render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ElicitationPrompt } from "../../src/tui/components/ElicitationPrompt.js";
import type { ElicitationSchema } from "../../src/index.js";
import { waitFor } from "./wait.js";

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
  vi.restoreAllMocks();
});

const CTRL_S = "\x13";
const RIGHT = "\x1b[C";
const LEFT = "\x1b[D";

async function open(properties: ElicitationSchema["properties"], required: string[] = []) {
  const onResolve = vi.fn();
  const app = render(<ElicitationPrompt onResolve={onResolve} request={{
    id: "f1", requestId: "f1", workflowId: "w", stageId: "s", stageTitle: "Etapa", agentId: "dev", attempt: 1,
    message: "Preencha", requestedSchema: { type: "object", properties, required },
  } as never} />);
  unmount = () => app.unmount();
  await waitFor(() => expect(app.stdin.listenerCount("readable")).toBe(1));
  const type = async (...keys: string[]) => {
    for (const key of keys) {
      app.stdin.write(key);
      await new Promise((r) => setTimeout(r, 2));
    }
  };
  return { app, type, onResolve };
}

const enumField = { type: "string", title: "Ambiente", enum: ["prod", "dev", "teste"] } as const;
const boolField = { type: "boolean", title: "Apagar" } as const;
const listField = { type: "array", title: "Tags", minItems: 1, items: { type: "string", enum: ["a", "b"] } } as const;

describe("respostas do formulário na TUI", () => {
  it.each([["Ambiente", { x: enumField }], ["Apagar", { x: boolField }], ["Tags", { x: listField }]] as const)(
    "exige resposta explícita no campo obrigatório %s", async (label, properties) => {
      const { app, type, onResolve } = await open(properties as never, ["x"]);
      await type(CTRL_S);
      expect(onResolve).not.toHaveBeenCalled();
      expect(app.lastFrame()).toContain(`Campo obrigatório "${label}" não preenchido.`);
      if (label !== "Tags") expect(app.lastFrame()).toContain("(sem resposta)");
      expect(app.lastFrame()!.split("\n").every((line) => stringWidth(line) <= 100)).toBe(true);
    });

  it("omite campos opcionais que o usuário não tocou, inclusive lista com minItems", async () => {
    const { type, onResolve } = await open({ amb: enumField, apagar: boolField, tags: listField, texto: { type: "string" } } as never);
    await type(CTRL_S);
    expect(onResolve).toHaveBeenCalledWith({ action: "accept", content: {} });
  });

  it("envia os defaults do schema sem interação", async () => {
    const { type, onResolve } = await open({ amb: { ...enumField, default: "dev" }, apagar: { ...boolField, default: false },
      tags: { ...listField, default: ["b"] }, n: { type: "integer", default: 3 } } as never, ["amb", "apagar"]);
    await type(CTRL_S);
    expect(onResolve).toHaveBeenCalledWith({ action: "accept", content: { amb: "dev", apagar: false, tags: ["b"], n: 3 } });
  });

  it.each([
    ["Espaço escolhe a opção à mostra", [" "], [" "], { amb: "prod", apagar: true }],
    ["seta direita avança e responde sim", [RIGHT], [RIGHT], { amb: "dev", apagar: true }],
    ["seta esquerda volta e responde não", [LEFT], [LEFT], { amb: "teste", apagar: false }],
    ["depois da escolha, Espaço continua alternando", [" ", " "], [" ", " "], { amb: "dev", apagar: false }],
    ["Backspace desfaz a escolha opcional", [" ", "\x7f"], [" ", "\x7f"], {}],
  ])("%s", async (_name, first, second, content) => {
    const { type, onResolve } = await open({ amb: enumField, apagar: boolField } as never);
    await type(...first, "\t", ...second, CTRL_S);
    expect(onResolve).toHaveBeenCalledWith({ action: "accept", content });
  });

  it("omite a lista opcional com mínimo depois de desmarcar tudo e mantém o erro na obrigatória", async () => {
    const optional = await open({ tags: listField } as never);
    await optional.type(" ", " ", CTRL_S);
    expect(optional.onResolve).toHaveBeenCalledWith({ action: "accept", content: {} });
    optional.app.unmount();
    const required = await open({ tags: listField } as never, ["tags"]);
    await required.type(" ", " ", CTRL_S);
    expect(required.onResolve).not.toHaveBeenCalled();
    expect(required.app.lastFrame()).toContain("exige ao menos uma opção");
    await required.type(" ", CTRL_S);
    expect(required.onResolve).toHaveBeenCalledWith({ action: "accept", content: { tags: ["a"] } });
  });

  it("texto colado em um campo de escolha não recusa nem altera o formulário", async () => {
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    const { type, onResolve } = await open({ apagar: boolField } as never);
    await type("texto colado", "d", " ", "\x7f");
    expect(onResolve).not.toHaveBeenCalled();
    await type(CTRL_S);
    expect(onResolve).toHaveBeenCalledWith({ action: "accept", content: {} });
  });
});
