import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  MockAgentRuntime,
  WorkflowStore,
  buildResumePlan,
  createHarness,
  type GateDecision,
  type CreateHarnessOptions,
  type MockAgentRuntimeOptions,
} from "../../src/index.js";

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length > 0) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

async function setup(workflows: Record<string, string>, options: Partial<CreateHarnessOptions> = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "devx-gates-"));
  tempDirs.push(root);
  const homeDir = path.join(root, "home");
  const workingDirectory = path.join(root, "proj");
  await mkdir(workingDirectory, { recursive: true });
  for (const [id, body] of Object.entries(workflows)) {
    await mkdir(path.join(root, id));
    await writeFile(path.join(root, id, "workflow.toml"), `id = "${id}"\nname = "${id}"\ndescription = "teste"\n${body}`);
  }
  const store = new WorkflowStore({ homeDir });
  for (const id of Object.keys(workflows)) await store.add(path.join(root, id));
  const scripts: NonNullable<MockAgentRuntimeOptions["scripts"]> = {};
  const runtime = new MockAgentRuntime({ scripts });
  const harness = createHarness({ homeDir, workingDirectory, runtime, ...options });
  return { root, homeDir, workingDirectory, scripts, runtime, ...harness };
}

const stage = (id: string, extra = "") =>
  `[[stages]]\nid = "${id}"\ntitle = "${id}"\nagent = "developer"\nprompt_template = "${id}|{{interventions}}|{{feedback}}"\n${extra}\n`;

/** Responde aos gates na ordem informada e aprova os demais. */
const answers = (...decisions: GateDecision[]) => async () => decisions.shift() ?? { action: "approve" as const };

it.each([
  ["revise", 'gate = "approval"\non_reject = "implement"\nmax_attempts = 5', "PARECER-2"],
  ["on_fail", 'on_fail = "implement"\nmax_attempts = 5', "DEFEITO na revisão"],
])("leva à retomada o motivo de %s quando o destino esgotou as tentativas", async (kind, extra, expected) => {
  const { engine, runtime, scripts, sessionStore, workingDirectory } = await setup({
    p: stage("implement", "max_attempts = 2") + stage("review", extra),
  });
  let failing = kind === "on_fail";
  scripts.review = () => failing ? { status: "failed", output: "", error: "DEFEITO na revisão" } : { output: "ok" };
  const state = await engine.run({ workingDirectory, task: "t", workflowId: "p",
    approvalHandler: answers({ action: "revise", feedback: "PARECER-1" }, { action: "revise", feedback: "PARECER-2" }) });
  expect(state.status).toBe("failed");
  expect(state.stopReason).toContain('Etapa "implement" atingiu o limite de tentativas (2/2)');
  expect(state.stageStatuses.review).toBe("failed");

  const plan = await buildResumePlan((await sessionStore!.get(state.runId))!);
  expect(plan.fromStage).toBe("implement");
  expect(plan.initialFeedback).toContain(expected);

  failing = false;
  runtime.calls.length = 0;
  const resumed = await engine.run({ ...plan, approvalHandler: answers() });
  expect(resumed.status).toBe("completed");
  expect(runtime.calls[0]).toMatchObject({ stageId: "implement", attempt: 1 });
  expect(runtime.calls[0]?.prompt).toContain(expected);
});

it("leva à retomada o parecer de uma etapa que rejeita a si mesma ou esgota o limite global", async () => {
  const { engine, sessionStore, workingDirectory } = await setup({ p: stage("review", 'gate = "approval"\nmax_attempts = 2') });
  for (const maxTotalSteps of [1, 9]) {
    const state = await engine.run({ workingDirectory, task: "t", workflowId: "p", maxTotalSteps,
      approvalHandler: () => ({ action: "revise", feedback: "REFAZER" }) });
    expect(state.status).toBe("failed");
    const plan = await buildResumePlan((await sessionStore!.get(state.runId))!);
    expect(plan).toMatchObject({ fromStage: "review", initialFeedback: "REFAZER" });
  }
});
