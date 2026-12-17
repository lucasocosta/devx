#!/usr/bin/env node
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as inputStream, stdout as outputStream } from "node:process";
import { createHarness, formatUsageDetails, AgentIdSchema, ArtifactKeySchema, ModelIdSchema, ReasoningEffortSchema, loadDevxConfig, saveDevxConfig, WorkflowStore, WorkflowIdSchema, FALLBACK_COPILOT_MODELS, RecordReplayRuntime, CopilotSdkRuntime, MockAgentRuntime, } from "./index.js";
import { statusLabels, complexityLabels, triggerLabel } from "./core/labels.js";
import { runHarnessTui } from "./tui/run-tui.js";
export function parseCliArgs(argv, defaultCwd = process.cwd()) {
    const result = {
        command: "tui",
        cwd: defaultCwd,
        mock: false,
        headless: false,
        autoApprove: false,
        force: false,
    };
    const positionals = [];
    const flags = new Set();
    for (let i = 0; i < argv.length; i++) {
        const token = argv[i];
        const valueFor = () => {
            const value = argv[++i]?.trim();
            if (!value || value.startsWith("-"))
                throw new Error(`Falta o valor de ${token}.`);
            return value;
        };
        if (token === "--") {
            positionals.push(...argv.slice(i + 1));
            break;
        }
        if (token.startsWith("-"))
            flags.add(token);
        if (token === "--help" || token === "-h") {
            result.command = "help";
            return result;
        }
        else if (token === "--workflow" || token === "-w") {
            result.workflowId = valueFor();
        }
        else if (token === "--complexity" || token === "-c") {
            const value = valueFor();
            if (value === "simple" || value === "standard" || value === "complex") {
                result.complexity = value;
            }
            else {
                throw new Error(`Valor inválido para --complexity: "${value}". Use simple, standard ou complex.`);
            }
        }
        else if (token === "--model" || token === "-m") {
            result.model = ModelIdSchema.parse(valueFor());
        }
        else if (token === "--effort" || token === "-e") {
            const effort = valueFor();
            if (effort !== "auto" && !ReasoningEffortSchema.safeParse(effort).success) {
                throw new Error("Valor inválido para --effort. Use auto, low, medium, high ou xhigh.");
            }
            result.effort = effort === "auto" ? effort : ReasoningEffortSchema.parse(effort);
        }
        else if (token === "--cwd") {
            result.cwd = path.resolve(defaultCwd, valueFor());
        }
        else if (token === "--mock") {
            result.mock = true;
        }
        else if (token === "--headless") {
            result.headless = true;
        }
        else if (token === "--auto-approve" || token === "-y") {
            result.autoApprove = true;
        }
        else if (token === "--force" || token === "-f") {
            result.force = true;
        }
        else if (token === "--artifact" || token === "-a") {
            const raw = valueFor();
            const eqIdx = raw.indexOf("=");
            if (eqIdx <= 0 || eqIdx === raw.length - 1) {
                throw new Error('Formato inválido para --artifact. Use --artifact <chave>=<caminho> (ex: -a spec=.devx/specs/csv/spec.md).');
            }
            const key = raw.slice(0, eqIdx).trim();
            const filePath = raw.slice(eqIdx + 1).trim();
            if (!ArtifactKeySchema.safeParse(key).success || !filePath) {
                throw new Error(`Chave ou caminho inválido em --artifact "${raw}".`);
            }
            result.initialArtifacts ??= {};
            if (Object.hasOwn(result.initialArtifacts, key))
                throw new Error(`--artifact duplicado: "${key}".`);
            result.initialArtifacts[key] = filePath;
        }
        else if (token === "--from-stage") {
            result.fromStage = valueFor();
            if (!/^[a-z0-9-]+$/.test(result.fromStage))
                throw new Error("ID inválido para --from-stage.");
        }
        else if (token === "--record") {
            result.recordPath = valueFor();
        }
        else if (token === "--replay") {
            result.replayPath = valueFor();
        }
        else if (token.startsWith("-")) {
            throw new Error(`Opção desconhecida: ${token}.`);
        }
        else {
            positionals.push(token);
        }
    }
    if (result.force && (positionals[0] !== "workflow" || positionals[1] !== "add")) {
        throw new Error("Use --force apenas com devx workflow add.");
    }
    if (positionals[0] === "workflow") {
        for (const flag of flags) {
            if (!["--cwd", "--force", "-f"].includes(flag))
                throw new Error(`Opção inválida para devx workflow: ${flag}.`);
        }
    }
    if (result.recordPath && result.replayPath)
        throw new Error("Use apenas --record ou --replay.");
    if (positionals.length === 0) {
        return result;
    }
    const first = positionals[0];
    if (first === "list" || first === "validate" || first === "help") {
        result.command = first;
        return result;
    }
    if (first === "models") {
        result.command = "models";
        result.subArgs = positionals.slice(1);
        return result;
    }
    if (first === "workflow") {
        result.command = "workflow";
        result.subArgs = positionals.slice(1);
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
function printHelp() {
    console.log(`devx - Orquestrador CLI/TUI para desenvolvimento assistido por IA (Copilot SDK 2.0 + TOML)

Uso:
  devx [opções]                        Abre a TUI interativa (Ink + React)
  devx run "<tarefa>" [opções]         Executa uma tarefa na TUI (ou --headless)
  devx "<tarefa>" [opções]             Atalho para \`devx run "<tarefa>"\`
  devx models [--mock]                 Lista modelos disponíveis na conta Copilot e config atual
  devx models set <modelo>             Salva o modelo padrão em .devx/config.toml
  devx models set <agente>=<modelo>    Define modelo específico por agente (ex: planner=claude-opus-4.5)
  devx models effort [agente=]<nível>  Salva o nível de raciocínio ou remove com auto
  devx models effort reset [agente]    Remove o nível local
  devx models reset [agente]           Remove o modelo local e herda a configuração global
  devx workflow add <origem> [--force] Instala workflow globalmente em ~/.devx/ (Git ou pasta local)
  devx workflow list                   Lista workflows instalados e dependências com versão e origem
  devx workflow update [id]            Atualiza um workflow instalado (ou todos) e suas dependências
  devx workflow remove <id>            Remove um workflow instalado e limpa órfãos do store
  devx list [--cwd <dir>]              Lista workflows, agentes, skills, ferramentas e servidores MCP
  devx validate [--cwd <dir>]          Valida workflows TOML e referências cruzadas

Opções:
  -w, --workflow <id>                  Workflow TOML explícito (padrão: roteamento adaptativo)
  -c, --complexity <nível>             Força complexidade: simple | standard | complex
  -e, --effort <nível>                 Raciocínio nesta execução (auto, low, medium, high, xhigh)
  -m, --model <modelo>                 Modelo explícito para a execução atual
      --cwd <dir>                      Diretório alvo do repositório
      --mock                           Usa runtime mock determinístico (sem chamadas LLM)
      --headless                       Executa sem TUI (saída estruturada em texto)
  -y, --auto-approve                   Aprova etapas automaticamente (CI / scripts)
  -f, --force                          Sobrescreve origem ao instalar workflow com o mesmo ID
  -a, --artifact <chave>=<caminho>     Pré-carrega artefato existente (repetível; ex: -a spec=spec.md)
      --from-stage <etapa>             Inicia o workflow diretamente a partir desta etapa
      --record <cassette.json>         Grava eventos do Copilot SDK para replay offline
      --replay <cassette.json>         Reproduz uma gravação local
  -h, --help                           Exibe esta ajuda
`);
}
function createApprovalPrompt() {
    let rl;
    let lines;
    async function read(prompt) {
        if (!rl) {
            rl = createInterface({ input: inputStream, output: outputStream });
            rl.on("SIGINT", () => rl?.close());
            lines = rl[Symbol.asyncIterator]();
        }
        outputStream.write(prompt);
        const line = await lines.next();
        return line.done ? undefined : line.value.trim();
    }
    return {
        close: () => rl?.close(),
        async ask(request) {
            console.log(`\n=== Aprovação: ${request.stageTitle} ===`);
            console.log(request.summary);
            console.log(request.output);
            const answer = (await read("[a] Aprovar / [r] Revisar / [s] Pular / [q] Abortar: "))?.toLowerCase();
            if (answer === "a" || answer === "aprovar" || answer === "approve")
                return { action: "approve" };
            if (answer === "r" || answer === "revisar" || answer === "revise") {
                const feedback = await read("Ajustes solicitados: ");
                if (feedback !== undefined)
                    return { action: "revise", feedback };
            }
            if (answer === "s" || answer === "pular" || answer === "skip")
                return { action: "skip" };
            return { action: "abort", feedback: "Execução encerrada sem aprovação." };
        },
    };
}
export async function runCli(argv) {
    const parsed = parseCliArgs(argv);
    if (parsed.command === "help") {
        printHelp();
        return 0;
    }
    // Handle global workflow store subcommands BEFORE loading project config/runtime
    // so a broken project .devx/config.toml never blocks managing global workflows.
    if (parsed.command === "workflow") {
        const sub = parsed.subArgs ?? [];
        const action = sub[0];
        const store = new WorkflowStore();
        if (action === "add") {
            if (sub.length !== 2 || !sub[1]?.trim()) {
                console.error("Uso: devx workflow add <origem> [--force]");
                return 1;
            }
            const installed = await store.add(sub[1], {
                baseDir: parsed.cwd,
                force: parsed.force,
            });
            const refSuffix = installed.commit
                ? ` @ ${installed.commit.slice(0, 12)}`
                : installed.ref
                    ? ` #${installed.ref}`
                    : "";
            console.log(`✓ Workflow "${installed.id}" (v${installed.version}) instalado em ${installed.storePath}`);
            console.log(`  Origem: ${installed.source}${refSuffix}`);
            const depEntries = Object.entries(installed.dependencies);
            if (depEntries.length > 0) {
                console.log(`  Dependências: ${depEntries.map(([k, v]) => `${k} -> ${v}`).join(", ")}`);
            }
            if (installed.requiredMcpServers.length > 0) {
                console.log(`  Servidores MCP requeridos: ${installed.requiredMcpServers.join(", ")} (configure em ~/.devx/config.toml ou .devx/config.toml)`);
            }
            return 0;
        }
        if (action === "list") {
            if (sub.length !== 1) {
                console.error("Uso: devx workflow list");
                return 1;
            }
            const entries = await store.list();
            const roots = entries.filter((e) => e.isRoot);
            const transitives = entries.filter((e) => !e.isRoot);
            console.log(`Workflows instalados em ${store.devxHomeDir}:`);
            if (roots.length === 0) {
                console.log("  (nenhum workflow instalado — use `devx workflow add <origem>`)");
            }
            else {
                for (const item of roots) {
                    const rev = item.commit ? item.commit.slice(0, 12) : item.sourceKind;
                    const status = item.missing ? " [AUSENTE OU ADULTERADO NO STORE]" : "";
                    console.log(`  - ${item.id} (v${item.version}) · ${item.source}${item.ref ? `#${item.ref}` : ""} [${rev}]${status}`);
                    const depKeys = Object.entries(item.deps);
                    if (depKeys.length > 0) {
                        console.log(`      deps: ${depKeys.map(([k, v]) => `${k} -> ${v}`).join(", ")}`);
                    }
                }
            }
            if (transitives.length > 0) {
                console.log("\nDependências transitivas no store:");
                for (const dep of transitives) {
                    const status = dep.missing ? " [AUSENTE OU ADULTERADO NO STORE]" : "";
                    console.log(`  - ${dep.nodeKey} (v${dep.version}) · ${dep.source}${status}`);
                }
            }
            return 0;
        }
        if (action === "update") {
            if (sub.length > 2) {
                console.error("Uso: devx workflow update [id]");
                return 1;
            }
            const targetId = sub[1]?.trim();
            if (targetId !== undefined && !WorkflowIdSchema.safeParse(targetId).success) {
                console.error(`ID de workflow inválido: "${targetId}".`);
                return 1;
            }
            const updated = await store.update(targetId);
            if (updated.length === 0) {
                console.log("Nenhum workflow instalado para atualizar.");
                return 0;
            }
            for (const item of updated) {
                const rev = item.commit ? item.commit.slice(0, 12) : item.sourceKind;
                console.log(`✓ ${item.id} (v${item.version}) atualizado [${rev}] (${item.nodeKey})`);
            }
            return 0;
        }
        if (action === "remove") {
            if (sub.length !== 2 || !sub[1]?.trim() || !WorkflowIdSchema.safeParse(sub[1].trim()).success) {
                console.error("Uso: devx workflow remove <id>");
                return 1;
            }
            const res = await store.remove(sub[1].trim());
            console.log(`✓ Workflow "${res.removedId}" removido dos workflows ativos.`);
            if (res.stillReferencedBy.length > 0) {
                console.log(`  Nota: mantido no store porque ainda é dependência de: ${res.stillReferencedBy.join(", ")}.`);
            }
            else if (res.prunedStoreDirs.length > 0) {
                console.log(`  Store limpo: ${res.prunedStoreDirs.join(", ")}`);
            }
            return 0;
        }
        console.error("Uso: devx workflow <add <origem> | list | update [id] | remove <id>>");
        return 1;
    }
    const loadedConfig = await loadDevxConfig(parsed.cwd);
    const devxConfig = loadedConfig.config;
    const modelOptions = {
        modelOverride: parsed.model === "auto" ? undefined : parsed.model,
        defaultModel: parsed.model === "auto" ? undefined : devxConfig.default_model,
        agentModelOverrides: devxConfig.agent_models,
        reasoningEffortOverride: parsed.effort,
        defaultReasoningEffort: devxConfig.default_reasoning_effort,
        agentEffortOverrides: devxConfig.agent_efforts,
    };
    let runtime = parsed.mock
        ? new MockAgentRuntime({ defaultDelayMs: parsed.headless ? 0 : 30 })
        : new CopilotSdkRuntime();
    if (parsed.replayPath) {
        runtime = new RecordReplayRuntime({
            mode: "replay",
            cassettePath: parsed.replayPath,
        });
    }
    else if (parsed.recordPath) {
        runtime = new RecordReplayRuntime({
            mode: "record",
            cassettePath: parsed.recordPath,
            innerRuntime: runtime,
        });
    }
    if (parsed.command === "models") {
        const sub = parsed.subArgs ?? [];
        const action = sub[0];
        if (action === "effort") {
            const reset = sub[1] === "reset";
            const parts = sub[1]?.split("=") ?? [];
            const agent = (reset ? sub[2] : parts.length > 1 ? parts[0] : undefined)?.trim();
            const level = reset ? "auto" : parts.at(-1)?.trim();
            const parsedLevel = ReasoningEffortSchema.safeParse(level);
            if ((reset ? sub.length > 3 : sub.length !== 2 || parts.length > 2) ||
                (agent !== undefined && !AgentIdSchema.safeParse(agent).success) ||
                (level !== "auto" && !parsedLevel.success)) {
                console.error("Uso: devx models effort [agente=]<auto|low|medium|high|xhigh> ou reset [agente]");
                return 1;
            }
            const effort = parsedLevel.data ?? null;
            const saved = await saveDevxConfig(parsed.cwd, agent
                ? { agent_efforts: { [agent]: effort } }
                : { default_reasoning_effort: effort });
            console.log(`✓ Effort ${agent ?? "padrão"}: ${effort ?? "padrão local removido"} em ${saved.filePath}`);
            return 0;
        }
        if (action === "set") {
            const arg = sub[1]?.trim();
            if (!arg || sub.length !== 2) {
                console.error("Uso: devx models set <modelo> ou devx models set <agente>=<modelo>");
                return 1;
            }
            if (arg.includes("=")) {
                const [agentId, modelId, extra] = arg.split("=");
                if (extra !== undefined || !agentId || !modelId || !AgentIdSchema.safeParse(agentId.trim()).success || !ModelIdSchema.safeParse(modelId).success) {
                    console.error("Formato inválido. Exemplo: devx models set planner=claude-opus-4.5");
                    return 1;
                }
                const saved = await saveDevxConfig(parsed.cwd, {
                    agent_models: { [agentId.trim()]: modelId.trim() === "auto" ? null : modelId.trim() },
                });
                console.log(`✓ Modelo do agente "${agentId.trim()}" salvo como "${modelId.trim()}" em ${saved.filePath}`);
                return 0;
            }
            if (!ModelIdSchema.safeParse(arg).success) {
                console.error("ID de modelo inválido.");
                return 1;
            }
            const saved = await saveDevxConfig(parsed.cwd, {
                default_model: arg === "auto" ? null : arg.trim(),
            });
            console.log(arg === "auto"
                ? `✓ Modelo padrão local removido de ${saved.filePath}`
                : `✓ Modelo padrão salvo como "${arg.trim()}" em ${saved.filePath}`);
            return 0;
        }
        if (action === "reset") {
            const targetAgent = sub[1]?.trim();
            if (sub.length > 2 || (sub.length === 2 && !AgentIdSchema.safeParse(targetAgent).success)) {
                console.error("Uso: devx models reset [agente]");
                return 1;
            }
            if (targetAgent) {
                const saved = await saveDevxConfig(parsed.cwd, {
                    agent_models: { [targetAgent]: null },
                });
                console.log(`✓ Modelo específico do agente "${targetAgent}" removido em ${saved.filePath}`);
                return 0;
            }
            const saved = await saveDevxConfig(parsed.cwd, { default_model: null });
            console.log(`✓ Modelo padrão local removido de ${saved.filePath}`);
            return 0;
        }
        if (action !== undefined) {
            console.error("Uso: devx models [set <modelo> | effort [agente=]<nível> | reset [agente]]");
            return 1;
        }
        let models = [];
        let fromFallback = false;
        try {
            models = (await runtime.listModels?.()) ?? [];
        }
        catch (err) {
            fromFallback = true;
            models = FALLBACK_COPILOT_MODELS;
            const reason = err instanceof Error ? err.message : String(err);
            console.error(`Aviso: não foi possível consultar listModels() no Copilot SDK (${reason}).`);
            console.error("Exibindo lista de referência local:\n");
        }
        finally {
            await runtime.stop?.();
        }
        console.log(`Modelos disponíveis (${fromFallback ? "referência local" : runtime.name}):`);
        for (const m of models) {
            const isDefault = devxConfig.default_model === m.id;
            const marker = isDefault ? "★ " : "  ";
            const vendor = m.vendor ? ` [${m.vendor}]` : "";
            const reasoning = m.supportsReasoningEffort || m.supportedReasoningEfforts?.length
                ? ` · raciocínio: ${m.supportedReasoningEfforts?.join(", ") || "níveis não informados"}` +
                    (m.defaultReasoningEffort ? ` (padrão: ${m.defaultReasoningEffort})` : "")
                : " · raciocínio: n/a";
            console.log(`${marker}${m.id.padEnd(26)} ${m.name}${vendor}${reasoning}`);
        }
        console.log(`\nModelo padrão atual: ${devxConfig.default_model ?? "auto (padrão do agente / Copilot)"}`);
        console.log(`Effort padrão atual: ${devxConfig.default_reasoning_effort ?? "auto"}`);
        for (const [agent, effort] of Object.entries(devxConfig.agent_efforts)) {
            console.log(`  - Effort de ${agent}: ${effort}`);
        }
        const agentEntries = Object.entries(devxConfig.agent_models);
        if (agentEntries.length > 0) {
            console.log("Modelos por agente (.devx/config.toml):");
            for (const [agentId, modelId] of agentEntries) {
                console.log(`  - ${agentId}: ${modelId}`);
            }
        }
        console.log('\nDicas: use `devx models set <id>`, `devx models set planner=<id>`, `devx --model <id>` ou `[Ctrl+P]` na TUI.');
        return 0;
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
            harness.toolRegistry.discover(),
            harness.mcpRegistry.discover(),
        ]);
        console.log("Workflows (TOML):");
        for (const entry of harness.workflowRegistry.listEntries()) {
            const wf = entry.workflow;
            const routeLabel = wf.routing && wf.routing.complexities.length > 0
                ? `complexidades: ${wf.routing.complexities.map((c) => complexityLabels[c]).join(", ")}`
                : "manual";
            const sourceLabel = entry.sourceKind === "installed" ? ` · instalado v${wf.version}` : "";
            console.log(`  - ${wf.id}: ${wf.name} [${routeLabel}${sourceLabel}] (${wf.stages.length} ${wf.stages.length === 1 ? "etapa" : "etapas"})`);
        }
        console.log("\nAgentes base (sob demanda, nenhum arquivo lido):");
        console.log(`  ${harness.agentRegistry.listAvailableIds().join(", ")}`);
        console.log("\nSkills base (sob demanda, nenhum conteúdo lido):");
        console.log(`  ${harness.skillRegistry.listAvailableIds().join(", ")}`);
        for (const error of harness.toolRegistry.getDiscoveryErrors())
            console.warn(error);
        const toolIds = harness.toolRegistry.listAvailableIds();
        console.log("\nTools base (sob demanda, nenhum arquivo lido):");
        console.log(`  ${toolIds.length > 0 ? toolIds.join(", ") : "(nenhuma)"}`);
        for (const error of harness.mcpRegistry.getDiscoveryErrors())
            console.warn(error);
        const mcpIds = harness.mcpRegistry.listAvailableIds();
        console.log("\nServidores MCP (config.toml):");
        console.log(`  ${mcpIds.length > 0 ? mcpIds.join(", ") : "(nenhum)"}`);
        return 0;
    }
    if (parsed.command === "validate") {
        await Promise.all([
            harness.workflowRegistry.discover(),
            harness.agentRegistry.discover(),
            harness.skillRegistry.discover(),
            harness.toolRegistry.discover(),
            harness.mcpRegistry.discover(),
        ]);
        const discoveryErrors = [
            ...harness.toolRegistry.getDiscoveryErrors(),
            ...harness.mcpRegistry.getDiscoveryErrors(),
        ];
        for (const error of discoveryErrors)
            console.error(error);
        let hasErrors = discoveryErrors.length > 0;
        for (const wf of harness.workflowRegistry.list()) {
            const check = await harness.workflowRegistry.validateReferences(wf, harness.agentRegistry, harness.skillRegistry, harness.toolRegistry, {
                validateToolDefinitions: true,
                mcpRegistry: harness.mcpRegistry,
                validateMcpDefinitions: true,
            });
            if (check.valid) {
                console.log(`✓ ${wf.id} (${wf.stages.length} ${wf.stages.length === 1 ? "etapa" : "etapas"}) — válido`);
            }
            else {
                hasErrors = true;
                console.error(`✗ ${wf.id} — inválido:\n  - ${check.errors.join("\n  - ")}`);
            }
        }
        return hasErrors ? 1 : 0;
    }
    if (parsed.command === "tui") {
        await Promise.all([
            harness.workflowRegistry.discover(),
            harness.agentRegistry.discover(),
            harness.skillRegistry.discover(),
            harness.toolRegistry.discover(),
            harness.mcpRegistry.discover(),
        ]);
        if (parsed.headless || !process.stdout.isTTY || !process.stdin.isTTY) {
            printHelp();
            return 0;
        }
        const state = await runHarnessTui({
            engine: harness.engine,
            runOptions: {
                workingDirectory: parsed.cwd,
                workflowId: parsed.workflowId,
                complexityOverride: parsed.complexity,
                ...modelOptions,
                initialArtifacts: parsed.initialArtifacts,
                fromStage: parsed.fromStage,
                autoApprove: parsed.autoApprove,
            },
            runtimeName: harness.runtime.name,
            sandboxKind: harness.sandbox.kind,
            availableWorkflows: harness.workflowRegistry.list().map((w) => ({
                id: w.id,
                name: w.name,
                complexities: w.routing?.complexities ?? [],
                priority: w.routing?.priority,
                keywords: w.routing?.keywords,
                stageCount: w.stages.length,
                stages: w.stages.map((s) => ({
                    id: s.id,
                    title: s.title,
                    gate: s.gate,
                })),
            })),
            availableAgentsCount: harness.agentRegistry.listAvailableIds().length,
            availableSkillsCount: harness.skillRegistry.listAvailableIds().length,
            availableModels: parsed.mock ? await runtime.listModels?.() : undefined,
            loadModels: parsed.mock
                ? undefined
                : async () => {
                    try {
                        const live = await runtime.listModels?.();
                        return live && live.length > 0 ? live : FALLBACK_COPILOT_MODELS;
                    }
                    catch {
                        return FALLBACK_COPILOT_MODELS;
                    }
                },
            onSaveDefaultModel: async (modelId, effort) => {
                await saveDevxConfig(parsed.cwd, { default_model: modelId, default_reasoning_effort: effort ?? null });
                const { config } = await loadDevxConfig(parsed.cwd);
                return { defaultModel: config.default_model, defaultReasoningEffort: config.default_reasoning_effort };
            },
            interactiveLoop: true,
        }).finally(() => runtime.stop?.());
        return state && state.status !== "completed" ? 1 : 0;
    }
    if (!parsed.task) {
        console.error("Informe a tarefa. Consulte `devx --help`.");
        return 1;
    }
    const useHeadless = parsed.headless || !process.stdout.isTTY || !process.stdin.isTTY;
    if (useHeadless) {
        const unsubscribe = harness.engine.subscribe((event) => {
            const indent = "callPath" in event && event.callPath ? "  ".repeat(Math.floor(event.callPath.split("/").length / 2)) : "";
            switch (event.type) {
                case "workflow.started":
                    console.log(`[workflow] ${event.workflowName} (${event.workflowId}) | complexidade=${complexityLabels[event.complexity]}`);
                    break;
                case "stage.started": {
                    if (event.stageKind === "script") {
                        console.log(`${indent}[etapa] ${event.stageId} (script, tentativa=${event.attempt})`);
                    }
                    else if (event.stageKind === "workflow") {
                        console.log(`${indent}[etapa] ${event.stageId} (workflow=${event.childWorkflowId ?? event.agentId}, tentativa=${event.attempt})`);
                    }
                    else {
                        console.log(`${indent}[etapa] ${event.stageId} (agente=${event.agentId}, modelo=${event.model ?? "auto"}, effort=${event.reasoningEffort ?? "auto"}, tentativa=${event.attempt}, skills=[${event.requiredSkills.join(",")}])`);
                    }
                    break;
                }
                case "resource.loaded": {
                    const kindLabel = event.resource.kind === "agent"
                        ? "agente"
                        : event.resource.kind === "tool"
                            ? "tool"
                            : event.resource.kind === "mcp"
                                ? "mcp"
                                : "skill";
                    console.log(`${indent}  [sob demanda] ${kindLabel} "${event.resource.id}" (${triggerLabel(event.resource.trigger)})`);
                    break;
                }
                case "skill.invoked":
                    console.log(`${indent}  [skill] invocada "${event.skillName}" (${triggerLabel(event.trigger)})`);
                    break;
                case "artifact.saved":
                    console.log(`  [artefato] ${event.key}${event.relativePath ? ` -> ${event.relativePath}` : ""}${event.source === "preloaded" ? " (pré-carregado)" : ""}`);
                    break;
                case "stage.completed":
                    console.log(`${indent}[etapa:${event.result.stageId}] ${statusLabels[event.result.status]} (${event.result.durationMs}ms)`);
                    if (event.result.error)
                        console.error(event.result.error);
                    break;
                case "workflow.completed":
                    console.log(`[fim] workflow ${statusLabels[event.state.status]}`);
                    if (event.state.usage && event.state.usage.calls > 0) {
                        console.log(`[uso] ${formatUsageDetails(event.state.usage)}`);
                    }
                    break;
            }
        });
        const approval = createApprovalPrompt();
        const state = await harness.engine.run({
            task: parsed.task,
            workingDirectory: parsed.cwd,
            workflowId: parsed.workflowId,
            complexityOverride: parsed.complexity,
            ...modelOptions,
            initialArtifacts: parsed.initialArtifacts,
            fromStage: parsed.fromStage,
            autoApprove: parsed.autoApprove,
            approvalHandler: parsed.autoApprove ? undefined : approval.ask,
        }).finally(() => {
            unsubscribe();
            approval.close();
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
            ...modelOptions,
            initialArtifacts: parsed.initialArtifacts,
            fromStage: parsed.fromStage,
            autoApprove: parsed.autoApprove,
        },
        runtimeName: harness.runtime.name,
        sandboxKind: harness.sandbox.kind,
    });
    return state?.status === "completed" ? 0 : 1;
}
const isDirectExecution = Boolean(process.argv[1]) &&
    existsSync(process.argv[1]) &&
    realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url));
if (isDirectExecution) {
    runCli(process.argv.slice(2))
        .then((code) => {
        process.exitCode ??= code;
    })
        .catch((err) => {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    });
}
//# sourceMappingURL=cli.js.map