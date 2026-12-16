import { jsx as _jsx } from "react/jsx-runtime";
import { render } from "ink";
import { HarnessApp } from "./App.js";
const ENTER_ALT_SCREEN = "\x1b[?1049h\x1b[2J\x1b[H";
const EXIT_ALT_SCREEN = "\x1b[?1049l";
export function enterFullScreen(stdout = process.stdout) {
    if (!stdout.isTTY) {
        return () => { };
    }
    let restored = false;
    const restore = () => {
        if (restored)
            return;
        restored = true;
        try {
            stdout.write(EXIT_ALT_SCREEN);
        }
        catch {
            // Ignore write errors if stream is already closed
        }
        process.off("exit", restore);
    };
    stdout.write(ENTER_ALT_SCREEN);
    process.on("exit", restore);
    return restore;
}
export async function runHarnessTui(options) {
    const useFullScreen = options.fullScreen ?? Boolean(process.stdout.isTTY);
    const restoreScreen = useFullScreen ? enterFullScreen(process.stdout) : () => { };
    return new Promise((resolve, reject) => {
        let resolvedState;
        let failure;
        const stayOpen = options.interactiveLoop ?? !options.runOptions.task;
        let timer;
        const finish = () => {
            if (!stayOpen)
                timer = setTimeout(() => instance.unmount(), 50);
        };
        const instance = render(_jsx(HarnessApp, { engine: options.engine, runOptions: options.runOptions, runtimeName: options.runtimeName, sandboxKind: options.sandboxKind, availableWorkflows: options.availableWorkflows, availableAgentsCount: options.availableAgentsCount, availableSkillsCount: options.availableSkillsCount, availableModels: options.availableModels, loadModels: options.loadModels, onSaveDefaultModel: options.onSaveDefaultModel, interactiveLoop: stayOpen, fullScreen: useFullScreen, onComplete: (state) => {
                failure = undefined;
                resolvedState = state;
                finish();
            }, onError: (err) => {
                failure = err;
                finish();
            } }));
        instance
            .waitUntilExit()
            .then(() => {
            if (failure) {
                reject(failure);
            }
            else {
                resolve(resolvedState);
            }
        }, reject)
            .finally(() => {
            clearTimeout(timer);
            restoreScreen();
        });
    });
}
//# sourceMappingURL=run-tui.js.map