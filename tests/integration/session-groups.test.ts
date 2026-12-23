import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { buildCopilotSessionOptions, createHarness, MockAgentRuntime, WorkflowStore, type StageRunRequest } from "../../src/index.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function fixture(toml: string, id = "groups", files: Record<string, string> = {}) {
  const base = await mkdtemp(path.join(os.tmpdir(), "devx-groups-"));
  dirs.push(base);
  const homeDir = path.join(base, "home");
  const workingDirectory = path.join(base, "project");
  const pkg = path.join(base, id);
  await Promise.all([mkdir(pkg, { recursive: true }), mkdir(workingDirectory, { recursive: true })]);
  await writeFile(
    path.join(pkg, "workflow.toml"),
    `id = "${id}"\nname = "Groups"\ndescription = "Session isolation"\n${toml}`,
  );
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(pkg, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  await new WorkflowStore({ homeDir }).add(pkg);
  return { homeDir, workingDirectory, workflowId: id, task: "Exercise groups" };
}
function stage(id: string, extra = "") {
  return `\n[[stages]]\nid = "${id}"\ntitle = "${id}"\nagent = "developer"\nprompt_template = "{{task}} {{feedback}}"\n${extra}\n`;
}

it("shares a group across stages, questions, skills and read/write transitions while independent stages keep their own sessions", async () => {
  const options = await fixture(
    stage("draw", 'session_group = "main"\nread_only = true\nask_user = true\nskills = ["repo-analysis"]') +
      stage("main", "reuse_session = true") +
      stage("plan", 'session_group = "main"\nread_only = true\nskills = ["implementation-planning"]') +
      stage("write", 'session_group = "main"') +
      stage("deliver", 'session_group = "main"\nread_only = true'),
  );
  const runtime = new MockAgentRuntime();
  const harness = createHarness({ ...options, runtime });
  const state = await harness.engine.run(options);
  expect(state.status).toBe("completed");
  const [draw, independent, plan, write, deliver] = runtime.calls;
  expect(draw?.resumeSessionId).toBeUndefined();
  expect(independent?.resumeSessionId).toBeUndefined();
  expect(plan?.resumeSessionId).toBeTruthy();
  expect(write?.resumeSessionId).toBe(plan?.resumeSessionId);
  expect(deliver?.resumeSessionId).toBe(plan?.resumeSessionId);
  expect(draw?.readOnlyStrict).toBe(true);
  expect(draw?.readOnlyAllowAskUser).toBe(true);
  expect(plan?.readOnlyAllowAskUser).toBe(false);
  expect(write?.readOnlyStrict).toBeUndefined();
  expect(plan?.agent.tools).toEqual(["view", "grep", "glob"]);
  expect(plan?.optionalSkillIds).toEqual([]);
  expect(plan?.prompt).toContain("Etapa atual: plan");
  expect(plan?.prompt).toContain(plan!.requiredSkills[0]!.body);
  expect(state.stageResults.map((s) => s.sessionMode)).toEqual([
    "fresh",
    "fresh",
    "resumed",
    "resumed",
    "resumed",
  ]);
  expect(Object.keys(state.reusableSessions!)).toContain("main");

  // Group handles from a historical execution must not cross the run boundary.
  runtime.calls.splice(0);
  const again = await harness.engine.run({ ...options, initialReusableSessions: state.reusableSessions });
  expect(again.status).toBe("completed");
  expect(runtime.calls[0]?.resumeSessionId).toBeUndefined();
});

it.each(["model", "detach", "failure", "rollback"])("discards the prior group session after %s", async (kind) => {
  const opts = await fixture(
    stage("one", 'session_group = "main"\nmax_attempts = 1' + (kind === "rollback" ? '\ngate = "approval"' : "")) +
      stage("two", 'session_group = "main"' + (kind === "model" ? '\nmodel = "another-model"' : "")),
  );
  const calls: StageRunRequest[] = [];
  const runtime = {
    name: "group-lifecycle",
    scriptMode: "mock" as const,
    async executeStage(req: StageRunRequest) {
      calls.push(req);
      return {
        status: kind === "failure" && req.stageId === "one" ? ("failed" as const) : ("passed" as const),
        output: "Ready",
        invokedSkills: [],
        sdkSessionId: "private-session",
        sessionDetached: kind !== "detach",
      };
    },
  };
  const harness = createHarness({ ...opts, runtime });
  const result = await harness.engine.run({
    ...opts,
    approvalHandler: async () => ({ action: "revise" as const, revertChanges: true }),
  });
  if (kind === "rollback" || kind === "failure") {
    expect(result.status).toBe("failed");
    expect(Object.keys(result.reusableSessions ?? {})).toHaveLength(0);
  } else {
    expect(result.status).toBe("completed");
    expect(calls[1]?.resumeSessionId).toBeUndefined();
  }
});

it("shares only within one workflow invocation and item", async () => {
  const opts = await fixture(
    stage("one", 'session_group = "main"') + stage("two", 'session_group = "main"'),
    "child",
  );
  const parent = path.join(path.dirname(opts.workingDirectory), "parent");
  await mkdir(parent);
  await writeFile(
    path.join(parent, "workflow.toml"),
    `id = "parent"\nname = "Parent"\ndescription = "Items"\n[dependencies]\nchild = "../child"\n[[stages]]\nid = "batch"\ntitle = "Batch"\nkind = "workflow"\nworkflow = "child"\nfor_each = "tasks"\n`,
  );
  await new WorkflowStore({ homeDir: opts.homeDir }).add(parent);
  const runtime = new MockAgentRuntime();
  const harness = createHarness({ ...opts, runtime });
  const state = await harness.engine.run({
    ...opts,
    workflowId: "parent",
    initialArtifacts: { tasks: { content: '["first", "second"]' } },
  });
  expect(state.status).toBe("completed");
  expect(runtime.calls).toHaveLength(4);
  expect(runtime.calls[0]?.resumeSessionId).toBeUndefined();
  expect(runtime.calls[1]?.resumeSessionId).toBeTruthy();
  expect(runtime.calls[2]?.resumeSessionId).toBeUndefined();
  expect(runtime.calls[3]?.resumeSessionId).toBeTruthy();
  expect(runtime.calls[3]?.resumeSessionId).not.toBe(runtime.calls[1]?.resumeSessionId);
});

it("keeps a normal correction in the group and recovers an expired session before sending", async () => {
  const opts = await fixture(
    stage("write", 'session_group = "main"\nmax_attempts = 3') +
      stage("review", 'max_attempts = 3\n[stages.on]\nfix = "write"\npass = "next"'),
  );
  let reviews = 0;
  const runtime = new MockAgentRuntime({
    scripts: {
      write: (req) => ({
        output: "Implemented",
        ...(req.attempt === 3 ? { failResume: "Session unavailable" } : {}),
      }),
      review: () => ({ output: ++reviews < 3 ? "Repair required\nVERDICT: fix" : "Approved\nVERDICT: pass" }),
    },
  });
  const state = await createHarness({ ...opts, runtime }).engine.run(opts);
  expect(state.status).toBe("completed");
  expect(state.stageResults.filter((s) => s.stageId === "write").map((s) => s.sessionMode)).toEqual([
    "fresh",
    "resumed",
    "resumed_fallback",
  ]);
  expect(state.stageResults.find((s) => s.sessionMode === "resumed_fallback")?.sessionFallbackReason).toContain(
    "Session unavailable",
  );
});

it("discards the group after reverting a later stage", async () => {
  const opts = await fixture(
    stage("one", 'session_group = "main"') + stage("two", 'session_group = "main"\ngate = "approval"'),
  );
  const runtime = new MockAgentRuntime();
  const state = await createHarness({ ...opts, runtime }).engine.run({
    ...opts,
    approvalHandler: async (req) =>
      req.attempt === 1 ? { action: "revise", revertChanges: true } : { action: "approve" },
  });
  expect(state.status).toBe("completed");
  expect(runtime.calls).toHaveLength(3);
  expect(runtime.calls[1]?.resumeSessionId).toBeTruthy();
  expect(runtime.calls[2]?.resumeSessionId).toBeUndefined();
});

it("usa o catálogo nos prompts de etapas, subagentes e branches preservando IDs na telemetria", async () => {
  const branch = (id: string) => `
[[stages.branches]]
id = "${id}"
title = "${id}"
agent = "reviewer"
prompt_template = "{{task}}"
skills = ["first", "second"]
optional_skills = ["opt"]
[[stages.branches.outputs]]
key = "${id}"
path = "{{artifacts_dir}}/${id}.md"
mode = "capture"
`;
  const opts = await fixture(
    stage("optional", 'optional_skills = ["opt"]') +
    stage("readonly", 'read_only = true\nskills = ["first", "second"]') +
    stage("grouped", 'session_group = "main"\nskills = ["first", "second"]\nsubagents = ["helper"]') +
    `[[stages]]
id = "parallel"
title = "Parallel"
kind = "parallel"
concurrency = 2
${branch("left")}${branch("right")}`, "catalog", {
      "skills/first/SKILL.md": "---\nname: alias\n---\nA",
      "skills/second/SKILL.md": "---\nname: ALIAS\n---\nB",
      "skills/opt/SKILL.md": "---\nname: invoke-me\n---\nC",
      "agents/helper.toml": 'id = "helper"\nname = "Helper"\nrole = "helper"\ndescription = "Help"\nprompt = "Help"\ndefault_skills = ["opt"]',
    },
  );
  const runtime = new MockAgentRuntime({ scripts: { optional: { invokeSkills: ["invoke-me"] } } });
  const state = await createHarness({ ...opts, runtime }).engine.run(opts);
  expect(state.status).toBe("completed");
  const [optional, readonly, grouped, left, right] = runtime.calls;
  for (const call of [optional!, left!, right!]) {
    expect(call.optionalSkillIds).toEqual(["invoke-me"]);
    expect(buildCopilotSessionOptions(call, {}).systemMessage?.content).toContain("skill: invoke-me.");
  }
  for (const call of [readonly!, grouped!, left!, right!]) {
    expect(call.requiredSkills.map(skill => skill.metadata.name)).toEqual(["alias", "second"]);
  }
  for (const call of [readonly!, grouped!]) expect(call.prompt).toContain("Skill obrigatória second:\nB");
  expect(grouped!.subagents[0]!.default_skills).toEqual(["invoke-me"]);
  expect(new Set(state.loadHistory.filter(e => e.kind === "skill").map(e => e.id))).toEqual(new Set(["first", "second", "opt"]));
});
