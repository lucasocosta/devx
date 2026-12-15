import React from "react";
import { render } from "ink";
import type { WorkflowEngine, WorkflowRunOptions } from "../core/workflow-engine.js";
import type { WorkflowRunState } from "../core/types.js";
import { HarnessApp, type TuiWorkflowSummary } from "./App.js";

export async function runHarnessTui(options: {
  engine: WorkflowEngine;
  runOptions: Omit<WorkflowRunOptions, "approvalHandler" | "task"> & { task?: string };
  runtimeName: string;
  sandboxKind: string;
  availableWorkflows?: TuiWorkflowSummary[];
  availableAgentsCount?: number;
  availableSkillsCount?: number;
  interactiveLoop?: boolean;
}): Promise<WorkflowRunState | undefined> {
  return new Promise<WorkflowRunState | undefined>((resolve, reject) => {
    let resolvedState: WorkflowRunState | undefined;
    let failure: Error | undefined;
    const stayOpen = options.interactiveLoop ?? !options.runOptions.task;

    const instance = render(
      <HarnessApp
        engine={options.engine}
        runOptions={options.runOptions}
        runtimeName={options.runtimeName}
        sandboxKind={options.sandboxKind}
        availableWorkflows={options.availableWorkflows}
        availableAgentsCount={options.availableAgentsCount}
        availableSkillsCount={options.availableSkillsCount}
        interactiveLoop={stayOpen}
        onComplete={(state) => {
          resolvedState = state;
          if (!stayOpen) {
            setTimeout(() => instance.unmount(), 50);
          }
        }}
        onError={(err) => {
          failure = err;
          if (!stayOpen) {
            setTimeout(() => instance.unmount(), 50);
          }
        }}
      />,
    );

    instance.waitUntilExit().then(() => {
      if (failure && !stayOpen) {
        reject(failure);
      } else {
        resolve(resolvedState);
      }
    });
  });
}
