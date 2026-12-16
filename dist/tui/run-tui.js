import { jsx as _jsx } from "react/jsx-runtime";
import { render } from "ink";
import { HarnessApp } from "./App.js";
export async function runHarnessTui(options) {
    return new Promise((resolve, reject) => {
        let resolvedState;
        let failure;
        const stayOpen = options.interactiveLoop ?? !options.runOptions.task;
        let timer;
        const finish = () => {
            if (!stayOpen)
                timer = setTimeout(() => instance.unmount(), 50);
        };
        const instance = render(_jsx(HarnessApp, { engine: options.engine, runOptions: options.runOptions, runtimeName: options.runtimeName, sandboxKind: options.sandboxKind, availableWorkflows: options.availableWorkflows, availableAgentsCount: options.availableAgentsCount, availableSkillsCount: options.availableSkillsCount, availableModels: options.availableModels, loadModels: options.loadModels, onSaveDefaultModel: options.onSaveDefaultModel, interactiveLoop: stayOpen, onComplete: (state) => {
                failure = undefined;
                resolvedState = state;
                finish();
            }, onError: (err) => {
                failure = err;
                finish();
            } }));
        instance.waitUntilExit().then(() => {
            if (failure) {
                reject(failure);
            }
            else {
                resolve(resolvedState);
            }
        }, reject).finally(() => clearTimeout(timer));
    });
}
//# sourceMappingURL=run-tui.js.map