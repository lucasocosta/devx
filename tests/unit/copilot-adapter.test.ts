import { describe, expect, it, vi } from "vitest";
import type { CopilotClient, CreateSessionOptions, SessionEvent } from "@microsoft/copilot-sdk";
import {
  AgentRegistry,
  CopilotSdkRuntime,
  SkillRegistry,
  buildCopilotSessionOptions,
  resolveDefaultDirectories,
  type HarnessEvent,
  type StageRunRequest,
} from "../../src/index.js";

const REPO_ROOT = process.cwd();

describe("Copilot SDK 2.0 runtime contract adapter", () => {
  it("maps TOML agents, subagents, and scoped SkillProvider into exact SDK 2.0 CreateSessionOptions", async () => {
    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const agentRegistry = new AgentRegistry(dirs.agentDirs);
    const skillRegistry = new SkillRegistry(dirs.skillDirs);

    const developer = await agentRegistry.loadAgent("developer", { stageId: "implement" });
    const tester = await agentRegistry.loadAgent("tester", { stageId: "implement" });
    const tsSkill = await skillRegistry.loadSkill("typescript-engineering", {
      stageId: "implement",
      trigger: "stage-required",
    });

    const skillProvider = skillRegistry.createScopedCopilotSkillProvider({
      stageId: "implement",
      allowedSkillIds: ["typescript-engineering", "security-audit"],
    });

    const request: StageRunRequest = {
      workflowId: "architecture",
      stageId: "implement",
      attempt: 1,
      prompt: "Implement isolated sandbox interface",
      agent: developer,
      subagents: [tester],
      requiredSkills: [tsSkill],
      optionalSkillIds: ["security-audit"],
      skillProvider,
      sandbox: {
        kind: "local",
        sandboxId: "local-test",
        workingDirectory: REPO_ROOT,
        readonly: false,
      },
      model: "gpt-5.4",
      emit: () => {},
    };

    const options = buildCopilotSessionOptions(request);

    expect(options.clientName).toBe("devx-harness");
    expect(options.model).toBe("gpt-5.4");
    expect(options.workingDirectory).toBe(REPO_ROOT);
    expect(options.enableConfigDiscovery).toBe(false);
    expect(options.agents?.selected).toBe("developer");
    expect(options.agents?.includedBuiltinAgents).toEqual([]);
    expect(options.agents?.definitions?.map((a) => a.name)).toEqual(["developer", "tester"]);
    expect(options.agents?.definitions?.[0]?.skills).toEqual(["typescript-engineering"]);
    expect(options.skills?.enabled).toBe(true);
    expect(options.skills?.includedBuiltinSkills).toEqual([]);
    expect(options.skills?.provider).toBe(skillProvider);
    expect(options.permissions?.onRequest).toBeTypeOf("function");

    const listed = await options.skills!.provider!.listSkills({
      signal: new AbortController().signal,
    });
    expect(listed.map((d) => d.name).sort()).toEqual(["security-audit", "typescript-engineering"]);
  });

  it("translates real Copilot SDK 2.0 session events into HarnessEvents via injected client double", async () => {
    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const agentRegistry = new AgentRegistry(dirs.agentDirs);
    const skillRegistry = new SkillRegistry(dirs.skillDirs);

    const planner = await agentRegistry.loadAgent("planner", { stageId: "plan" });
    const repoSkill = await skillRegistry.loadSkill("repo-analysis", {
      stageId: "plan",
      trigger: "stage-required",
    });
    const skillProvider = skillRegistry.createScopedCopilotSkillProvider({
      stageId: "plan",
      allowedSkillIds: ["repo-analysis"],
    });

    let capturedSessionOptions: CreateSessionOptions | undefined;
    const disconnectSpy = vi.fn(async () => {});
    const stopSpy = vi.fn(async () => {});

    const fakeClient = {
      start: vi.fn(async () => {}),
      stop: stopSpy,
      createSession: vi.fn(async (opts: CreateSessionOptions) => {
        capturedSessionOptions = opts;
        let handler: ((event: SessionEvent) => void) | undefined;
        return {
          on: (fn: (event: SessionEvent) => void) => {
            handler = fn;
            return () => {
              handler = undefined;
            };
          },
          sendAndWait: async () => {
            const now = new Date().toISOString();
            handler?.({
              id: "1",
              parentId: null,
              timestamp: now,
              type: "skill.invoked",
              data: { name: "repo-analysis", path: "", content: "...", trigger: "context-load" },
            } as SessionEvent);
            handler?.({
              id: "2",
              parentId: "1",
              timestamp: now,
              type: "tool.execution_start",
              data: { toolCallId: "tc-1", toolName: "glob", arguments: { pattern: "src/**/*.ts" } },
            } as SessionEvent);
            handler?.({
              id: "3",
              parentId: "2",
              timestamp: now,
              type: "tool.execution_complete",
              data: { toolCallId: "tc-1", success: true },
            } as SessionEvent);
            handler?.({
              id: "4",
              parentId: "3",
              timestamp: now,
              type: "assistant.message_delta",
              data: { messageId: "m-1", deltaContent: "Plan: " },
            } as SessionEvent);
            handler?.({
              id: "5",
              parentId: "4",
              timestamp: now,
              type: "assistant.message_delta",
              data: { messageId: "m-1", deltaContent: "Add feature cleanly." },
            } as SessionEvent);

            return {
              type: "assistant.message",
              data: { content: "Plan: Add feature cleanly." },
            };
          },
          disconnect: disconnectSpy,
        };
      }),
    } as unknown as CopilotClient;

    const runtime = new CopilotSdkRuntime({
      clientFactory: () => fakeClient,
      defaultModel: "gpt-5.4",
    });

    const emitted: HarnessEvent[] = [];
    const response = await runtime.executeStage({
      workflowId: "feature",
      stageId: "plan",
      attempt: 1,
      prompt: "Create plan",
      agent: planner,
      subagents: [],
      requiredSkills: [repoSkill],
      optionalSkillIds: [],
      skillProvider,
      sandbox: {
        kind: "local",
        sandboxId: "local-1",
        workingDirectory: REPO_ROOT,
        readonly: false,
      },
      emit: (e) => emitted.push(e),
    });

    await runtime.stop();

    expect(capturedSessionOptions?.agents?.selected).toBe("planner");
    expect(response.status).toBe("passed");
    expect(response.output).toBe("Plan: Add feature cleanly.");
    expect(response.invokedSkills).toContain("repo-analysis");
    expect(emitted.map((e) => e.type)).toEqual([
      "skill.invoked",
      "tool.started",
      "tool.completed",
      "agent.delta",
      "agent.delta",
    ]);
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(stopSpy).toHaveBeenCalledTimes(1);
  });
});
