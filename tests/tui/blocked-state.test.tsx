import React from "react";
import { render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UserInputPrompt } from "../../src/tui/components/UserInputPrompt.js";
import { ElicitationPrompt } from "../../src/tui/components/ElicitationPrompt.js";
import { waitFor } from "./wait.js";

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
  vi.restoreAllMocks();
});

const CTRL_B = "\x02";

describe("TUI: adiamento tipado (blocked) em UserInputPrompt e ElicitationPrompt", () => {
  it("UserInputPrompt emite deferred=true ao pressionar 'b' em escolhas e Ctrl+B em texto livre", async () => {
    const onResolveChoices = vi.fn();
    const app1 = render(
      <UserInputPrompt
        onResolve={onResolveChoices}
        request={{
          id: "u1",
          workflowId: "w",
          stageId: "s",
          stageTitle: "Refinar",
          agentId: "architect",
          attempt: 1,
          question: "Qual discriminador usar?",
          choices: ["A", "B"],
          allowFreeform: true,
        }}
      />,
    );
    unmount = () => app1.unmount();
    await waitFor(() => expect(app1.stdin.listenerCount("readable")).toBe(1));
    expect(app1.lastFrame()).toContain("[b] adiar");
    app1.stdin.write("b");
    await waitFor(() => expect(onResolveChoices).toHaveBeenCalledWith({ answer: "", wasFreeform: false, deferred: true }));
    app1.unmount();

    const onResolveFree = vi.fn();
    const app2 = render(
      <UserInputPrompt
        onResolve={onResolveFree}
        request={{
          id: "u2",
          workflowId: "w",
          stageId: "s",
          stageTitle: "Refinar",
          agentId: "architect",
          attempt: 1,
          question: "Informe o contrato:",
          allowFreeform: true,
        }}
      />,
    );
    unmount = () => app2.unmount();
    await waitFor(() => expect(app2.stdin.listenerCount("readable")).toBe(1));
    expect(app2.lastFrame()).toContain("Ctrl+B adiar");
    app2.stdin.write(CTRL_B);
    await waitFor(() => expect(onResolveFree).toHaveBeenCalledWith({ answer: "", wasFreeform: false, deferred: true }));
  });

  it("ElicitationPrompt exibe [Adiar] e emite action='defer' com Ctrl+B", async () => {
    const onResolve = vi.fn();
    const app = render(
      <ElicitationPrompt
        onResolve={onResolve}
        request={{
          id: "e1",
          workflowId: "w",
          stageId: "s",
          stageTitle: "Formulário",
          agentId: "architect",
          attempt: 1,
          message: "Preencha após falar com o PO",
          requestedSchema: {
            type: "object",
            properties: {
              motivo: { type: "string", title: "Motivo" },
            },
            required: ["motivo"],
          },
        }}
      />,
    );
    unmount = () => app.unmount();
    await waitFor(() => expect(app.stdin.listenerCount("readable")).toBe(1));
    expect(app.lastFrame()).toContain("[Adiar]");
    app.stdin.write(CTRL_B);
    await waitFor(() => expect(onResolve).toHaveBeenCalledWith({ action: "defer" }));
  });
});
