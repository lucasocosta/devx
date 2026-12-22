import React from "react";
import { Box } from "ink";
import stringWidth from "string-width";
import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { Header } from "../../src/tui/components/Header.js";
import { ApprovalPrompt } from "../../src/tui/components/ApprovalPrompt.js";
import { WorktreeFinalizePrompt } from "../../src/tui/components/WorktreeFinalizePrompt.js";
import type { GateDecision, HumanApprovalRequest, WorktreeFinalizeDecision, WorktreeFinalizeRequest } from "../../src/core/types.js";
import { waitFor, waitForFrame, waitForKeyboard } from "./wait.js";

function assertFitsWidth(frame: string, maxCols = 80) {
  const lines = frame.split("\n");
  expect(lines.length).toBeLessThanOrEqual(24);
  const overflowing = lines.filter((line) => stringWidth(line) > maxCols);
  expect(overflowing).toEqual([]);
}

describe("TUI Worktree & Diff components (80x24)", () => {
  it("renderiza badge de worktree no Header cabendo em 80 colunas", () => {
    const { lastFrame, unmount } = render(
      <Box width={80}>
        <Header
          workflowName="Feature"
          workflowId="feature"
          complexity="standard"
          runtimeName="mock"
          sandboxKind="git-worktree"
          worktreeBranch="devx/feature-abc123"
          status="running"
          task="Implementar worktree isolada"
          elapsedSeconds={12}
        />
      </Box>,
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("wt:devx/feature-abc123");
    assertFitsWidth(frame, 80);
    unmount();
  });

  it("exibe resumo de diff, alterna visualização com [d] e permite [x] Rejeitar e reverter no ApprovalPrompt", async () => {
    const resolved: GateDecision[] = [];
    const request: HumanApprovalRequest = {
      workflowId: "feature",
      stageId: "implement",
      stageTitle: "Implementar",
      agentId: "developer",
      attempt: 1,
      summary: "Revise as alterações da etapa.",
      output: "Implementação concluída com sucesso.",
      loadedSkills: [],
      worktreeBranch: "devx/feature-123",
      canRevertStage: true,
      diffSummary: {
        filesChanged: 2,
        insertions: 14,
        deletions: 3,
        statText: " src/app.ts | 17 ++++++++++++++---\n 1 file changed, 14 insertions(+), 3 deletions(-)",
        files: [{ path: "src/app.ts", status: "modified", insertions: 14, deletions: 3 }],
        patch: "diff --git a/src/app.ts b/src/app.ts\n+const ok = true;",
      },
      cumulativeDiffSummary: {
        filesChanged: 3,
        insertions: 25,
        deletions: 5,
        statText: " 3 files changed",
        files: [],
      },
    };

    const { lastFrame, stdin, unmount } = render(
      <Box width={80}>
        <ApprovalPrompt
          request={request}
          maxPreviewLines={8}
          onResolve={(d) => resolved.push(d)}
        />
      </Box>,
    );

    let frame = lastFrame() ?? "";
    expect(frame).toContain("Diff etapa: +14 -3 em 2 arq");
    expect(frame).toContain("[x] Rejeitar e reverter");
    assertFitsWidth(frame, 80);

    // Alterna para visualização do diff com 'd'
    await waitForKeyboard({ stdin });
    stdin.write("d");
    frame = await waitForFrame(lastFrame, (f) => f.includes("# Diff da etapa"));
    expect(frame).toContain("# Diff da etapa");
    expect(frame).toContain("src/app.ts");
    assertFitsWidth(frame, 80);

    // Pressiona 'x' para rejeitar e reverter, digita feedback e envia Enter
    stdin.write("x");
    frame = await waitForFrame(lastFrame, (f) => f.includes("Rejeitar e reverter etapa"));
    expect(frame).toContain("Rejeitar e reverter etapa");
    stdin.write("Refazer limpo");
    await waitForFrame(lastFrame, (f) => f.includes("Refazer limpo"));
    stdin.write("\r");
    await waitFor(() => expect(resolved).toEqual([
      { action: "revise", feedback: "Refazer limpo", revertChanges: true },
    ]));
    unmount();
  });

  it("renderiza WorktreeFinalizePrompt com erro de conflito e confirmação de descarte em 80x24", async () => {
    const decisions: WorktreeFinalizeDecision[] = [];
    const onResolve = vi.fn((d: WorktreeFinalizeDecision) => decisions.push(d));

    const request: WorktreeFinalizeRequest = {
      runId: "run-wt-01",
      workflowId: "feature",
      workflowName: "Feature",
      originalRoot: "/repo",
      worktreePath: "/home/.devx/worktrees/abc/run-wt-01",
      branch: "devx/feature-wt01",
      baseCommit: "11111111",
      headCommit: "22222222",
      diffSummary: {
        filesChanged: 2,
        insertions: 10,
        deletions: 2,
        statText: " src/index.ts | 12 ++++++++++--",
        files: [{ path: "src/index.ts", status: "modified", insertions: 10, deletions: 2 }],
      },
      lastApplyError: {
        applied: false,
        reason: "Conflito ao aplicar patch no repositório original.",
        conflicts: ["\x1b]0;ataque\x07src/index.ts"],
      },
    };

    const { lastFrame, stdin, unmount } = render(
      <Box width={80}>
        <WorktreeFinalizePrompt
          request={request}
          maxPreviewLines={6}
          onResolve={onResolve}
        />
      </Box>,
    );

    let frame = lastFrame() ?? "";
    expect(frame).toContain("FINALIZAR WORKTREE");
    expect(frame).toContain("devx/feature-wt01");
    expect(frame).not.toContain("ataque");
    expect(frame).toContain("Conflitos: src/index.ts");
    assertFitsWidth(frame, 80);

    // Pressiona '3' (descartar) -> exige confirmação explícita
    await waitForKeyboard({ stdin });
    stdin.write("3");
    frame = await waitForFrame(lastFrame, (f) => f.includes("Confirmar descarte"));
    expect(frame).toContain("Confirmar descarte");
    expect(decisions).toHaveLength(0);

    // Cancela com 'n' e escolhe manter com '2'
    stdin.write("n");
    await waitForFrame(lastFrame, (f) => !f.includes("Confirmar descarte"));
    stdin.write("2");
    await waitFor(() => expect(decisions).toEqual([{ action: "keep" }]));
    unmount();
  });

  it.each([80, 40])("mostra todo o motivo de não aplicar, por rolagem se preciso, em %i colunas", async (columns) => {
    const reason = "Repositório Git aninhado na worktree: vendor/lib. O devx não aplica repositórios internos nem os remove, " +
      "para não perder o conteúdo. Remova a pasta .git interna para incluir os arquivos ou mova o repositório para fora da worktree.";
    const { lastFrame, stdin, stdout, unmount } = render(
      <Box width={columns}>
        <WorktreeFinalizePrompt
          maxPreviewLines={5}
          onResolve={() => {}}
          request={{
            runId: "r", branch: "devx/x", lastApplyError: { applied: false, reason, conflicts: ["vendor/lib"] },
            diffSummary: { filesChanged: 1, insertions: 1, deletions: 0, statText: "a.ts | +1 -0", files: [] },
          } as unknown as WorktreeFinalizeRequest}
        />
      </Box>,
    );
    try {
      await waitFor(() => expect(stdout.listenerCount("resize")).toBeGreaterThan(0));
      Object.defineProperty(stdout, "columns", { value: columns, configurable: true });
      stdout.emit("resize");
      const height = lastFrame()!.split("\n").length;
      const seen: string[] = [];
      await waitFor(() => {
        const frame = lastFrame()!;
        assertFitsWidth(frame, columns);
        expect(frame.split("\n")).toHaveLength(height);
        for (const line of frame.split("\n").slice(3, -5)) {
          const text = line.replace(/^│ {0,2}|\s*│$/g, "");
          if (text && !seen.includes(text)) seen.push(text);
        }
        if (!frame.includes("a.ts | +1 -0")) {
          stdin.write("\x1b[B");
          throw new Error("ainda há linhas abaixo");
        }
      });
      expect(seen.join("").replaceAll(" ", "")).toContain(reason.replaceAll(" ", ""));
      expect(seen.join("")).toContain("Conflitos: vendor/lib");
    } finally {
      unmount();
    }
  });
});
