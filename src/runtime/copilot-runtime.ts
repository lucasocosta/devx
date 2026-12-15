import {
  CopilotClient,
  approveAll,
  type CopilotClientOptions,
  type CreateSessionOptions,
  type CustomAgentConfig,
  type PermissionHandler,
  type SessionEvent,
} from "@microsoft/copilot-sdk";
import type { AgentDefinition } from "../core/schemas.js";
import type { AgentRuntime, StageRunRequest, StageRunResponse } from "./agent-runtime.js";

export interface CopilotSdkRuntimeOptions {
  clientOptions?: CopilotClientOptions;
  defaultModel?: string;
  permissionHandler?: PermissionHandler;
  stageTimeoutMs?: number;
  /**
   * Optional factory for injecting a test double client during contract tests.
   */
  clientFactory?: () => CopilotClient;
}

export function mapAgentToCopilotCustomAgent(
  agent: AgentDefinition,
  preloadSkillNames: string[],
): CustomAgentConfig {
  return {
    name: agent.id,
    displayName: agent.name,
    description: agent.description,
    prompt: agent.prompt,
    tools: agent.tools ?? null,
    skills: preloadSkillNames.length > 0 ? preloadSkillNames : undefined,
    model: agent.model,
    reasoningEffort: agent.reasoning_effort,
    maxToolTurns: agent.max_tool_turns,
  };
}

/**
 * Pure builder translating a workflow stage + lazily loaded agents/skills into
 * Microsoft Copilot SDK 2.0 CreateSessionOptions.
 *
 * Exported directly so unit/contract tests can verify exact SDK 2.0 option mapping
 * in milliseconds without spawning the CLI runtime.
 */
export function buildCopilotSessionOptions(
  request: StageRunRequest,
  options: {
    defaultModel?: string;
    permissionHandler?: PermissionHandler;
  } = {},
): CreateSessionOptions {
  const requiredSkillNames = request.requiredSkills.map((s) => s.metadata.name);

  const primaryAgentConfig = mapAgentToCopilotCustomAgent(request.agent, requiredSkillNames);
  const subagentConfigs = request.subagents.map((sub) =>
    mapAgentToCopilotCustomAgent(sub, sub.default_skills),
  );

  const effectiveModel = request.model ?? request.agent.model ?? options.defaultModel;

  return {
    clientName: "devx-harness",
    model: effectiveModel,
    workingDirectory: request.sandbox.workingDirectory,
    enableConfigDiscovery: false,
    agents: {
      definitions: [primaryAgentConfig, ...subagentConfigs],
      selected: request.agent.id,
      includedBuiltinAgents: [],
    },
    skills: {
      enabled: true,
      includedBuiltinSkills: [],
      provider: request.skillProvider,
    },
    permissions: {
      onRequest: options.permissionHandler ?? approveAll,
    },
    systemMessage: {
      mode: "append",
      content: [
        `You are executing stage "${request.stageId}" of workflow "${request.workflowId}" (attempt ${request.attempt}).`,
        requiredSkillNames.length > 0
          ? `Stage skills preloaded on demand: ${requiredSkillNames.join(", ")}.`
          : "No preloaded skills for this stage.",
        request.optionalSkillIds.length > 0
          ? `Additional optional skills available on demand via the skill tool: ${request.optionalSkillIds.join(", ")}.`
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
    },
  };
}

export class CopilotSdkRuntime implements AgentRuntime {
  readonly name = "copilot-sdk-2.0";
  private readonly options: CopilotSdkRuntimeOptions;
  private client: CopilotClient | null = null;

  constructor(options: CopilotSdkRuntimeOptions = {}) {
    this.options = options;
  }

  async start(): Promise<void> {
    if (this.client) return;
    this.client = this.options.clientFactory
      ? this.options.clientFactory()
      : new CopilotClient(this.options.clientOptions ?? { mode: "coding-agent" });
    await this.client.start();
  }

  async executeStage(request: StageRunRequest): Promise<StageRunResponse> {
    if (!this.client) {
      await this.start();
    }
    const client = this.client!;

    const sessionOptions = buildCopilotSessionOptions(request, {
      defaultModel: this.options.defaultModel,
      permissionHandler: this.options.permissionHandler,
    });

    const session = await client.createSession(sessionOptions);
    const invokedSkills = new Set<string>(request.requiredSkills.map((s) => s.metadata.name));
    let streamedOutput = "";
    let sessionError: string | undefined;

    const unsubscribe = session.on((event: SessionEvent) => {
      const now = event.timestamp || new Date().toISOString();
      switch (event.type) {
        case "assistant.message_delta": {
          const chunk = event.data.deltaContent;
          streamedOutput += chunk;
          request.emit({
            type: "agent.delta",
            timestamp: now,
            stageId: request.stageId,
            agentId: request.agent.id,
            content: chunk,
          });
          break;
        }
        case "assistant.message": {
          request.emit({
            type: "agent.message",
            timestamp: now,
            stageId: request.stageId,
            agentId: request.agent.id,
            content: event.data.content,
          });
          break;
        }
        case "tool.execution_start": {
          request.emit({
            type: "tool.started",
            timestamp: now,
            stageId: request.stageId,
            agentId: request.agent.id,
            toolCallId: event.data.toolCallId,
            toolName: event.data.toolName,
            argsSummary:
              event.data.arguments !== undefined
                ? summarizeArgs(event.data.arguments)
                : undefined,
          });
          break;
        }
        case "tool.execution_complete": {
          request.emit({
            type: "tool.completed",
            timestamp: now,
            stageId: request.stageId,
            agentId: request.agent.id,
            toolCallId: event.data.toolCallId,
            toolName: "tool",
            success: event.data.success,
            error: event.data.error?.message,
          });
          break;
        }
        case "skill.invoked": {
          invokedSkills.add(event.data.name);
          request.emit({
            type: "skill.invoked",
            timestamp: now,
            stageId: request.stageId,
            skillName: event.data.name,
            trigger: event.data.trigger ?? "agent-invoked",
          });
          break;
        }
        case "subagent.started": {
          request.emit({
            type: "subagent.started",
            timestamp: now,
            stageId: request.stageId,
            agentName: event.data.agentName,
            displayName: event.data.agentDisplayName,
          });
          break;
        }
        case "subagent.completed": {
          request.emit({
            type: "subagent.completed",
            timestamp: now,
            stageId: request.stageId,
            agentName: event.data.agentName,
            success: !event.data.cancelled,
          });
          break;
        }
        case "session.error": {
          sessionError = event.data.message;
          break;
        }
        default:
          break;
      }
    });

    try {
      const timeoutMs = request.timeoutMs ?? this.options.stageTimeoutMs ?? 120_000;
      const response = await session.sendAndWait({ prompt: request.prompt }, timeoutMs);
      const finalContent = response?.data.content ?? streamedOutput;

      if (sessionError) {
        return {
          status: "failed",
          output: finalContent,
          invokedSkills: Array.from(invokedSkills),
          error: sessionError,
        };
      }

      const explicitFail = /\bSTATUS:\s*FAIL\b/i.test(finalContent);
      return {
        status: explicitFail ? "failed" : "passed",
        output: finalContent,
        invokedSkills: Array.from(invokedSkills),
        error: explicitFail ? "Agent reported stage failure (STATUS: FAIL)" : undefined,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        status: "failed",
        output: streamedOutput,
        invokedSkills: Array.from(invokedSkills),
        error: message,
      };
    } finally {
      unsubscribe();
      await session.disconnect().catch(() => {});
    }
  }

  async stop(): Promise<void> {
    if (!this.client) return;
    const client = this.client;
    this.client = null;
    await client.stop();
  }
}

function summarizeArgs(args: unknown): string {
  try {
    const raw = JSON.stringify(args);
    return raw.length > 90 ? `${raw.slice(0, 87)}...` : raw;
  } catch {
    return "[args]";
  }
}
