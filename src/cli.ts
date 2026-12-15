#!/usr/bin/env node
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as inputStream, stdout as outputStream } from "node:process";
import {
  createHarness,
  RecordReplayRuntime,
  CopilotSdkRuntime,
  MockAgentRuntime,
  type AgentRuntime,
  type GateDecision,
  type HumanApprovalRequest,
  type TaskComplexity,
} from "./index.js";
import { runHarnessTui } from "./tui/run-tui.js";

export interface ParsedCliArgs {
  command: "tui" | "run" | "list" | "validate" | "help";
  task?: string;
  workflowId?: string;
  complexity?: TaskComplexity;
  model?: string;
  cwd: string;
  mock: boolean;
  headless: boolean;
  autoApprove: boolean;
  recordPath?: string;
  replayPath?: string;
}

export function parseCliArgs(argv: string[], defaultCwd = process.cwd()): ParsedCliArgs {
  const result: ParsedCliArgs = {
    command: "tui",
    cwd: defaultCwd,
    mock: false,
    headless: false,
    autoApprove: false,
  };

  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--help" || token === "-h") {
      result.command = "help";
      return result;
    } else if (token === "--workflow" || token === "-w") {
      result.workflowId = argv[++i];
    } else if (token === "--complexity" || token === "-c") {
      const value = argv[++i];
      if (value === "simple" || value === "standard" || value === "complex") {
        result.complexity = value;
      } else {
        throw new Error(`Invalid --complexity "${value}". Expected simple, standard, or complex.`);
      }
    } else if (token === "--model" || token === "-m") {
      result.model = argv[++i];
    } else if (token === "--cwd") {
      result.cwd = path.resolve(argv[++i] ?? defaultCwd);
    } else if (token === "--mock") {
      result.mock = true;
    } else if (token === "--headless") {
      result.headless = true;
    } else if (token === "--auto-approve" || token === "-y") {
      result.autoApprove = true;
    } else if (token === "--record") {
      result.recordPath = argv[++i];
    } else if (token === "--replay") {
      result.replayPath = argv[++i];
    } else {
      positionals.push(token);
    }
  }

  if (positionals.length === 0) {
    return result;
  }

  const first = positionals[0]!;
  if (first === "list" || first === "validate" || first === "help") {
    result.command = first;
    return result;
  }

  if (first === "run") {
    result.command = "run";
    result.task = positionals.slice(1).join(" ").trim();
    return result;
  }

  result.command = "run";
  result.task = positionals.join(" ").trim();
  return result;
}

function printHelp(): void {
  console.log(`devx - AI Software Development Orchestration Harness (Copilot SDK 2.0 + TOML Workflows)

Usage:
  devx [options]              Launch the interactive Ink + React TUI directly
  devx run "<task>" [options] Launch TUI (or --headless) directly with a task
  devx "<task>" [options]     Shorthand for \`devx run "<task>"\`
  devx list [--cwd <dir>]     List discovered TOML workflows, agents, and skills
  devx validate [--cwd <dir>] Validate TOML workflows & cross-references

Options:
  -w, --workflow <id>         Explicit TOML workflow ID (default: adaptive routing)
  -c, --complexity <level>    Override complexity: simple | standard | complex
  -m, --model <model>         Override Copilot model for the run
      --cwd <dir>             Target repository working directory
      --mock                  Run with fast deterministic mock runtime (no LLM calls)
      --headless              Run without Ink TUI (plain structured console output)
  -y, --auto-approve          Automatically approve HITL gates (CI / scripting)
      --record <cassette.json> Record Copilot SDK session events for instant replay tests
      --replay <cassette.json> Replay a previously recorded cassette offline
  -h, --help                  Show this help message
`);
}

async function promptCliApproval(request: HumanApprovalRequest): Promise<GateDecision> {
  const rl = createInterface({ input: inputStream, output: outputStream });
  try {
    console.log(`\n=== Approval Gate: ${request.stageTitle} ===`);
    console.log(request.summary);
    console.log(request.output);
    const answer = (
      await rl.question("Action ([a]pprove / [r]evise / [s]kip / [q]uit): ")
    )
      .trim()
      .toLowerCase();

    if (answer === "r" || answer === "revise") {
      const feedback = await rl.question("Revision feedback: ");
      return { action: "revise", feedback };
    }
    if (answer === "s" || answer === "skip") {
      return { action: "skip" };
    }
    if (answer === "q" || answer === "quit" || answer === "abort") {
      return { action: "abort", feedback: "Aborted by user" };
    }
    return { action: "approve" };
  } finally {
    rl.close();
  }
}

export async function runCli(argv: string[]): Promise<number> {
  const parsed = parseCliArgs(argv);

  if (parsed.command === "help") {
    printHelp();
    return 0;
  }

  let runtime: AgentRuntime = parsed.mock
    ? new MockAgentRuntime({ defaultDelayMs: parsed.headless ? 0 : 30 })
    : new CopilotSdkRuntime({ defaultModel: parsed.model });

  if (parsed.replayPath) {
    runtime = new RecordReplayRuntime({
      mode: "replay",
      cassettePath: parsed.replayPath,
    });
  } else if (parsed.recordPath) {
    runtime = new RecordReplayRuntime({
      mode: "record",
      cassettePath: parsed.recordPath,
      innerRuntime: runtime,
    });
  }

  const harness = createHarness({
    workingDirectory: parsed.cwd,
    runtime,
  });

  if (parsed.command === "list") {
    await Promise.all([
      harness.workflowRegistry.discover(),
      harness.agentRegistry.discover(),
      harness.skillRegistry.discover(),
    ]);

    console.log("Workflows (TOML):");
    for (const wf of harness.workflowRegistry.list()) {
      console.log(
        `  - ${wf.id}: ${wf.name} [complexities: ${wf.routing.complexities.join(", ")}] (${wf.stages.length} stages)`,
      );
    }
    console.log("\nAgents (discovered lazily — 0 parsed yet):");
    console.log(`  ${harness.agentRegistry.listAvailableIds().join(", ")}`);
    console.log("\nSkills (discovered lazily — 0 bodies read yet):");
    console.log(`  ${harness.skillRegistry.listAvailableIds().join(", ")}`);
    return 0;
  }

  if (parsed.command === "validate") {
    await Promise.all([
      harness.workflowRegistry.discover(),
      harness.agentRegistry.discover(),
      harness.skillRegistry.discover(),
    ]);

    let hasErrors = false;
    for (const wf of harness.workflowRegistry.list()) {
      const check = await harness.workflowRegistry.validateReferences(
        wf,
        harness.agentRegistry,
        harness.skillRegistry,
      );
      if (check.valid) {
        console.log(`✓ ${wf.id} (${wf.stages.length} stages) — valid`);
      } else {
        hasErrors = true;
        console.error(`✗ ${wf.id} — invalid:\n  - ${check.errors.join("\n  - ")}`);
      }
    }
    return hasErrors ? 1 : 0;
  }

  if (parsed.command === "tui") {
    await Promise.all([
      harness.workflowRegistry.discover(),
      harness.agentRegistry.discover(),
      harness.skillRegistry.discover(),
    ]);

    if (parsed.headless || !process.stdout.isTTY) {
      printHelp();
      return 0;
    }

    const state = await runHarnessTui({
      engine: harness.engine,
      runOptions: {
        workingDirectory: parsed.cwd,
        workflowId: parsed.workflowId,
        complexityOverride: parsed.complexity,
        modelOverride: parsed.model,
        autoApprove: parsed.autoApprove,
      },
      runtimeName: harness.runtime.name,
      sandboxKind: harness.sandbox.kind,
      availableWorkflows: harness.workflowRegistry.list().map((w) => ({
        id: w.id,
        name: w.name,
        complexities: w.routing.complexities,
        stageCount: w.stages.length,
      })),
      availableAgentsCount: harness.agentRegistry.listAvailableIds().length,
      availableSkillsCount: harness.skillRegistry.listAvailableIds().length,
      interactiveLoop: true,
    });

    return state && state.status !== "completed" ? 1 : 0;
  }

  if (!parsed.task) {
    console.error("Missing task description. Run `devx --help` for usage.");
    return 1;
  }

  const useHeadless = parsed.headless || !process.stdout.isTTY;

  if (useHeadless) {
    harness.engine.subscribe((event) => {
      switch (event.type) {
        case "workflow.started":
          console.log(
            `[workflow] ${event.workflowName} (${event.workflowId}) | complexity=${event.complexity}`,
          );
          break;
        case "stage.started":
          console.log(
            `[stage] ${event.stageId} (agent=${event.agentId}, attempt=${event.attempt}, skills=[${event.requiredSkills.join(",")}])`,
          );
          break;
        case "resource.loaded":
          console.log(
            `  [on-demand] loaded ${event.resource.kind} "${event.resource.id}" (${event.resource.trigger})`,
          );
          break;
        case "skill.invoked":
          console.log(`  [skill] invoked "${event.skillName}" (${event.trigger})`);
          break;
        case "stage.completed":
          console.log(
            `[stage:${event.result.stageId}] ${event.result.status} (${event.result.durationMs}ms)`,
          );
          break;
        case "workflow.completed":
          console.log(`[done] workflow status=${event.state.status}`);
          break;
      }
    });

    const state = await harness.engine.run({
      task: parsed.task,
      workingDirectory: parsed.cwd,
      workflowId: parsed.workflowId,
      complexityOverride: parsed.complexity,
      modelOverride: parsed.model,
      autoApprove: parsed.autoApprove,
      approvalHandler: parsed.autoApprove ? undefined : promptCliApproval,
    });

    return state?.status === "completed" ? 0 : 1;
  }

  const state = await runHarnessTui({
    engine: harness.engine,
    runOptions: {
      task: parsed.task,
      workingDirectory: parsed.cwd,
      workflowId: parsed.workflowId,
      complexityOverride: parsed.complexity,
      modelOverride: parsed.model,
      autoApprove: parsed.autoApprove,
    },
    runtimeName: harness.runtime.name,
    sandboxKind: harness.sandbox.kind,
  });

  return state?.status === "completed" ? 0 : 1;
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(path.join("cli.ts")) ||
  (process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join("cli.js")));

if (isDirectExecution) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
