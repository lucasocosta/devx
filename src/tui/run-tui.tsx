import React from "react";
import { render } from "ink";
import type { WorkflowEngine, WorkflowRunOptions } from "../core/workflow-engine.js";
import type { WorkflowRunState } from "../core/types.js";
import type { RuntimeModelInfo } from "../runtime/agent-runtime.js";
import { HarnessApp, type TuiWorkflowSummary } from "./App.js";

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
  onSaveDefaultModel?: (modelId: string | null) => Promise<void | { defaultModel?: string }> | void;
  interactiveLoop?: boolean;
}): Promise<WorkflowRunState | undefined> {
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

    instance.waitUntilExit().then(() => {
      if (failure) {
        reject(failure);
      } else {
        resolve(resolvedState);
      }
    }, reject).finally(() => clearTimeout(timer));
  });
}
