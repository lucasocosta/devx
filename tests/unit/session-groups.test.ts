import { expect, it, vi } from "vitest";
import { WorkflowDefinitionSchema, buildCopilotSessionOptions } from "../../src/index.js";

const stage = { id: "one", title: "One", agent: "developer", prompt_template: "Task" };
function workflow(stages: unknown[]) {
  return WorkflowDefinitionSchema.safeParse({ id: "wf", name: "WF", description: "Groups", stages });
}
it("accepts named groups on sequential stages using one agent", () => {
  expect(
    workflow([
      { ...stage, session_group: "main", read_only: true },
      { ...stage, id: "two", session_group: "main" },
    ]).success,
  ).toBe(true);
});
it.each([
  { session_group: "" },
  { session_group: "  " },
  { session_group: "../main" },
  { session_group: "main", reuse_session: true },
  { session_group: "main", reuse_session: false },
  { session_group: "main", isolated: true },
  { session_group: "main", kind: "script", command: ["true"] },
  { read_only: true, kind: "script", command: ["true"] },
  { read_only: "true" },
])("rejects invalid session contract %j", (extra) => {
  expect(workflow([{ ...stage, ...extra }]).success).toBe(false);
});
it("rejects a group shared by different agents", () => {
  expect(
    workflow([
      { ...stage, session_group: "main" },
      { ...stage, id: "two", agent: "reviewer", session_group: "main" },
    ]).success,
  ).toBe(false);
});
it("limits read only stages to reading and explicitly declared questions", async () => {
  const request = {
    workflowId: "wf",
    stageId: "one",
    attempt: 1,
    prompt: "Read",
    readOnlyStrict: true,
    readOnlyAllowAskUser: true,
    askUser: true,
    onUserInputRequest: vi.fn(async () => ({ answer: "yes", wasFreeform: true })),
    agent: {
      id: "generalist",
      name: "Generalist",
      role: "developer" as const,
      description: "Generalist",
      tools: ["view", "grep", "glob", "bash", "edit", "task"],
      custom_tools: [],
      mcp_servers: [],
      default_skills: [],
      prompt: "Work",
    },
    subagents: [],
    requiredSkills: [],
    optionalSkillIds: [],
    skillProvider: { listSkills: async () => [], loadSkill: async () => undefined } as never,
    sandbox: { workingDirectory: process.cwd(), kind: "local" as const },
    emit: () => {},
  };
  const opts = buildCopilotSessionOptions(request);
  expect(opts.tools?.availableTools).toEqual(["builtin:view", "builtin:grep", "builtin:glob", "builtin:ask_user"]);
  expect(opts.interaction?.onUserInputRequest).toBeDefined();
  for (const name of ["bash", "edit", "task", "some-mcp/tool", "skill"]) {
    const response = await opts.hooks!.handlers!.onPreToolUse!(
      { toolName: name, toolArgs: {}, timestamp: 0, cwd: process.cwd() } as never,
      { sessionId: "s" },
    );
    expect(response).toEqual({ permissionDecision: "deny" });
  }
  const search = {toolName: "rg", toolArgs: {}, timestamp: 0, cwd: process.cwd()} as never;
  expect(await opts.hooks!.handlers!.onPreToolUse!(search, {sessionId:"s"})).toBeUndefined();
  const viewOnly = buildCopilotSessionOptions({...request, agent:{...request.agent, tools:["view"]}});
  expect(await viewOnly.hooks!.handlers!.onPreToolUse!(search, {sessionId:"s"})).toEqual({permissionDecision:"deny"});
  const noQuestions = buildCopilotSessionOptions({ ...request, askUser: false, readOnlyAllowAskUser: false });
  expect(noQuestions.tools?.availableTools).not.toContain("builtin:ask_user");
  expect(noQuestions.interaction).toBeUndefined();
});
