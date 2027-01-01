import React from "react";
import { render } from "ink";
import type { WorkflowEngine, WorkflowRunOptions } from "../core/workflow-engine.js";
import type { McpRegistry } from "../core/mcp-registry.js";
import type { SessionStore } from "../core/session-store.js";
import type { WorkflowRunState } from "../core/types.js";
import type { RuntimeModelInfo } from "../runtime/agent-runtime.js";
import { HarnessApp, type HarnessAppProps, type TuiWorkflowSummary } from "./App.js";
import { clearTerminalTaskbarStateIfActive } from "./attention.js";
import { writeMouseTracking } from "./mouse.js";

const ENTER_ALT_SCREEN = "\x1b[?1049h\x1b[2J\x1b[H";
const EXIT_ALT_SCREEN = "\x1b[?1049l";

export function enterFullScreen(stdout: NodeJS.WriteStream = process.stdout): () => void {
  if (!stdout.isTTY) {
    return () => {};
  }

  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    try {
      clearTerminalTaskbarStateIfActive(stdout);
      stdout.write(EXIT_ALT_SCREEN);
    } catch {
      // Ignore write errors if stream is already closed
    }
    process.off("exit", restore);
  };

  stdout.write(ENTER_ALT_SCREEN);
  process.on("exit", restore);
  return restore;
}

export async function renderTui(view: (finish: () => void) => React.ReactElement, fullScreen: boolean, exitOnCtrlC = true) {
  const restore = fullScreen ? enterFullScreen() : () => {};
  let instance: ReturnType<typeof render> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = () => {
    timer ??= setTimeout(() => instance?.unmount(), 50);
  };
  const interrupt = () => {
    process.exitCode = 130;
    instance?.unmount();
  };
  const terminate = () => {
    process.exitCode = 143;
    instance?.unmount();
  };
  const hangup = () => {
    process.exitCode = 129;
    instance?.unmount();
  };
  try {
    instance = render(view(finish), { exitOnCtrlC });
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", terminate);
    process.on("SIGHUP", hangup);
    await instance.waitUntilExit();
  } finally {
    clearTimeout(timer);
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
    process.off("SIGHUP", hangup);
    if (fullScreen) {
      writeMouseTracking(false);
    }
    restore();
  }
}

export async function runHarnessTui(options: {
  engine: WorkflowEngine;
  sessionStore?: SessionStore;
  mcpRegistry?: McpRegistry;
  cliName?: string;
  appVersion?: string;
  runOptions: Omit<WorkflowRunOptions, "approvalHandler" | "task"> & { task?: string };
  runtimeName: string;
  sandboxKind: string;
  availableWorkflows?: TuiWorkflowSummary[];
  availableAgentsCount?: number;
  availableSkillsCount?: number;
  availableMcpCount?: number;
  availableModels?: RuntimeModelInfo[];
  loadModels?: () => Promise<RuntimeModelInfo[]>;
  onSaveDefaultModel?: HarnessAppProps["onSaveDefaultModel"];
  onOpenUi?: HarnessAppProps["onOpenUi"];
  uiServerUrl?: HarnessAppProps["uiServerUrl"];
  resolveUiUrl?: HarnessAppProps["resolveUiUrl"];
  resolveUiStatus?: HarnessAppProps["resolveUiStatus"];
  interactiveLoop?: boolean;
  onUnmount?: () => () => void;
  fullScreen?: boolean;
}): Promise<WorkflowRunState | undefined> {
  const useFullScreen = options.fullScreen ?? Boolean(process.stdout.isTTY);
  const stayOpen = options.interactiveLoop ?? !options.runOptions.task;
  let resolvedState: WorkflowRunState | undefined;
  let failure: Error | undefined;
  let interrupted = false;
  let pendingRun: Promise<void> | undefined;
  await renderTui(
    (finish) => <HarnessApp
      engine={options.engine}
      sessionStore={options.sessionStore}
      mcpRegistry={options.mcpRegistry}
      cliName={options.cliName}
      appVersion={options.appVersion}
      runOptions={options.runOptions}
      runtimeName={options.runtimeName}
      sandboxKind={options.sandboxKind}
      availableWorkflows={options.availableWorkflows}
      availableAgentsCount={options.availableAgentsCount}
      availableSkillsCount={options.availableSkillsCount}
      availableMcpCount={options.availableMcpCount}
      availableModels={options.availableModels}
      loadModels={options.loadModels}
      onSaveDefaultModel={options.onSaveDefaultModel}
      onOpenUi={options.onOpenUi}
      uiServerUrl={options.uiServerUrl}
      resolveUiUrl={options.resolveUiUrl}
      resolveUiStatus={options.resolveUiStatus}
      interactiveLoop={stayOpen}
      fullScreen={useFullScreen}
      onRun={(pending) => { pendingRun = pending; }}
      onComplete={(state) => {
        failure = undefined;
        resolvedState = state;
        if (stayOpen) interrupted = false;
        else finish();
      }}
      onError={(err) => {
        failure = err;
        if (stayOpen) interrupted = false;
        else finish();
      }}
      onInterrupt={() => {
        // O resultado de uma tarefa anterior da mesma TUI não responde pela execução interrompida.
        failure = undefined;
        resolvedState = undefined;
        interrupted = true;
      }}
    />,
    useFullScreen,
    false, // HarnessApp handles Ctrl+C so a credential prompt can cancel independently.
  );
  // Desmontar o Ink aborta o motor. Aguarde a persistência e o flush antes de devolver o controle.
  const dispose = options.onUnmount?.();
  try {
    await pendingRun;
  } finally {
    dispose?.();
  }
  if (interrupted && resolvedState?.status !== "completed") process.exitCode ??= 130;
  if (failure) throw failure;
  return resolvedState;
}
