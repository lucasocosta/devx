import React from "react";
import { render } from "ink";
import type { WorkflowEngine, WorkflowRunOptions } from "../core/workflow-engine.js";
import type { WorkflowRunState } from "../core/types.js";
import type { RuntimeModelInfo } from "../runtime/agent-runtime.js";
import { HarnessApp, type HarnessAppProps, type TuiWorkflowSummary } from "./App.js";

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

export async function runHarnessTui(options: {
  engine: WorkflowEngine;
  runOptions: Omit<WorkflowRunOptions, "approvalHandler" | "task"> & { task?: string };
  runtimeName: string;
  sandboxKind: string;
  availableWorkflows?: TuiWorkflowSummary[];
  availableAgentsCount?: number;
  availableSkillsCount?: number;
  availableModels?: RuntimeModelInfo[];
  loadModels?: () => Promise<RuntimeModelInfo[]>;
  onSaveDefaultModel?: HarnessAppProps["onSaveDefaultModel"];
  interactiveLoop?: boolean;
  fullScreen?: boolean;
}): Promise<WorkflowRunState | undefined> {
  const useFullScreen = options.fullScreen ?? Boolean(process.stdout.isTTY);
  const restoreScreen = useFullScreen ? enterFullScreen(process.stdout) : () => {};

  return new Promise<WorkflowRunState | undefined>((resolve, reject) => {
    let resolvedState: WorkflowRunState | undefined;
    let failure: Error | undefined;
    const stayOpen = options.interactiveLoop ?? !options.runOptions.task;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (!stayOpen) timer = setTimeout(() => instance.unmount(), 50);
    };
    const instance = render(
      <HarnessApp
        engine={options.engine}
        runOptions={options.runOptions}
        runtimeName={options.runtimeName}
        sandboxKind={options.sandboxKind}
        availableWorkflows={options.availableWorkflows}
        availableAgentsCount={options.availableAgentsCount}
        availableSkillsCount={options.availableSkillsCount}
        availableModels={options.availableModels}
        loadModels={options.loadModels}
        onSaveDefaultModel={options.onSaveDefaultModel}
        interactiveLoop={stayOpen}
        fullScreen={useFullScreen}
        onComplete={(state) => {
          failure = undefined;
          resolvedState = state;
          finish();
        }}
        onError={(err) => {
          failure = err;
          finish();
        }}
      />,
    );

    instance
      .waitUntilExit()
      .then(() => {
        if (failure) {
          reject(failure);
        } else {
          resolve(resolvedState);
        }
      }, reject)
      .finally(() => {
        clearTimeout(timer);
        restoreScreen();
      });
  });
}
