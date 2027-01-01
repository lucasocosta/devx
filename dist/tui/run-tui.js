import { jsx as _jsx } from "react/jsx-runtime";
import { render } from "ink";
import { HarnessApp } from "./App.js";
import { clearTerminalTaskbarStateIfActive } from "./attention.js";
import { writeMouseTracking } from "./mouse.js";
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
            clearTerminalTaskbarStateIfActive(stdout);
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
export async function renderTui(view, fullScreen, exitOnCtrlC = true) {
    const restore = fullScreen ? enterFullScreen() : () => { };
    let instance;
    let timer;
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
    }
    finally {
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
export async function runHarnessTui(options) {
    const useFullScreen = options.fullScreen ?? Boolean(process.stdout.isTTY);
    const stayOpen = options.interactiveLoop ?? !options.runOptions.task;
    let resolvedState;
    let failure;
    let interrupted = false;
    let pendingRun;
    await renderTui((finish) => _jsx(HarnessApp, { engine: options.engine, sessionStore: options.sessionStore, mcpRegistry: options.mcpRegistry, cliName: options.cliName, appVersion: options.appVersion, runOptions: options.runOptions, runtimeName: options.runtimeName, sandboxKind: options.sandboxKind, availableWorkflows: options.availableWorkflows, availableAgentsCount: options.availableAgentsCount, availableSkillsCount: options.availableSkillsCount, availableMcpCount: options.availableMcpCount, availableModels: options.availableModels, loadModels: options.loadModels, onSaveDefaultModel: options.onSaveDefaultModel, onOpenUi: options.onOpenUi, uiServerUrl: options.uiServerUrl, resolveUiUrl: options.resolveUiUrl, resolveUiStatus: options.resolveUiStatus, interactiveLoop: stayOpen, fullScreen: useFullScreen, onRun: (pending) => { pendingRun = pending; }, onComplete: (state) => {
            failure = undefined;
            resolvedState = state;
            if (stayOpen)
                interrupted = false;
            else
                finish();
        }, onError: (err) => {
            failure = err;
            if (stayOpen)
                interrupted = false;
            else
                finish();
        }, onInterrupt: () => {
            // O resultado de uma tarefa anterior da mesma TUI não responde pela execução interrompida.
            failure = undefined;
            resolvedState = undefined;
            interrupted = true;
        } }), useFullScreen, false);
    // Desmontar o Ink aborta o motor. Aguarde a persistência e o flush antes de devolver o controle.
    const dispose = options.onUnmount?.();
    try {
        await pendingRun;
    }
    finally {
        dispose?.();
    }
    if (interrupted && resolvedState?.status !== "completed")
        process.exitCode ??= 130;
    if (failure)
        throw failure;
    return resolvedState;
}
//# sourceMappingURL=run-tui.js.map