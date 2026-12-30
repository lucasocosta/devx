import { sanitizeTerminalDiffText } from "../sandbox/git-worktree-sandbox.js";
import path from "node:path";
import { formatAttachmentSummary } from "./attachments.js";
import { formatElicitationActionLabel } from "./elicitation.js";
import { complexityLabels, decisionLabels, optionalDecisionLabels, statusLabels } from "./labels.js";
import { permissionCategoryLabel, permissionDecisionLabel } from "./permissions.js";
import { budgetUsage, formatAiCreditsBadge, formatAiCreditsBadgeWithBudget, formatBudgetLimit, formatCompactTokens, formatUsageDetails } from "./usage.js";
export function formatSessionDuration(ms) {
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0)
        return "-";
    if (ms < 1_000)
        return `${Math.round(ms)}ms`;
    const totalSeconds = Math.round(ms / 1_000);
    if (totalSeconds < 60) {
        const tenths = Math.round(ms / 100) / 10;
        return `${String(tenths).replace(".", ",")}s`;
    }
    const hours = Math.floor(totalSeconds / 3_600);
    const mins = Math.floor((totalSeconds % 3_600) / 60);
    const secs = totalSeconds % 60;
    if (hours > 0) {
        return `${hours}h${String(mins).padStart(2, "0")}m`;
    }
    return `${mins}m${String(secs).padStart(2, "0")}s`;
}
export function formatSessionShortDate(iso) {
    if (!iso)
        return "--/-- --:--";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime()))
        return "--/-- --:--";
    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    return `${dd}/${mm} ${hh}:${min}`;
}
export function formatSessionFullDate(iso) {
    if (!iso)
        return "-";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime()))
        return iso;
    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const yyyy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    const ss = String(d.getSeconds()).padStart(2, "0");
    return `${dd}/${mm}/${yyyy} ${hh}:${min}:${ss}`;
}
export function sessionStatusIcon(status) {
    switch (status) {
        case "completed":
        case "passed":
            return "✓";
        case "blocked":
            return "⊘";
        case "failed":
        case "aborted":
            return "✗";
        case "running":
            return "●";
        case "awaiting_approval":
            return "?";
        case "skipped":
            return "↷";
        default:
            return "○";
    }
}
export function truncateSingleLine(text, maxLen) {
    const clean = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "").replace(/\s+/g, " ").trim();
    if (clean.length <= maxLen)
        return clean;
    return `${clean.slice(0, Math.max(1, maxLen - 3))}...`;
}
function terminalLines(lines) {
    return lines.join("\n").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");
}
export function formatSessionListCli(sessions, options) {
    const lines = [`Histórico de sessões (${options.scopeLabel}):`];
    if (sessions.length === 0) {
        lines.push("  (nenhuma sessão registrada)");
        return terminalLines(lines);
    }
    for (const s of sessions) {
        const icon = sessionStatusIcon(s.status);
        const statusText = statusLabels[s.status] ?? s.status;
        const when = formatSessionShortDate(s.startedAt);
        const stagesText = `${s.completedStages}/${s.totalStages} etapas`;
        const dur = formatSessionDuration(s.durationMs);
        const cost = formatAiCreditsBadgeWithBudget(s.usage, s.budget);
        const tags = [];
        if (s.simulated)
            tags.push(s.runtimeName.startsWith("mock") ? "mock" : "replay");
        if (s.worktree) {
            const wtStatusMap = {
                active: "ativa",
                applied: "aplicada",
                kept: "mantida",
                discarded: "descartada",
            };
            tags.push(`wt:${sanitizeTerminalDiffText(s.worktree.branch)} (${wtStatusMap[s.worktree.status] ?? s.worktree.status})`);
        }
        if (s.resumableFromStage)
            tags.push(`retomável:${s.resumableFromStage}`);
        if (s.resumeCount)
            tags.push(`retomada:${s.resumeCount}x`);
        if (s.resumedFromRunId)
            tags.push(`de:${s.resumedFromRunId}`);
        const tagStr = tags.length > 0 ? ` [${tags.join(" · ")}]` : "";
        const projectStr = options.showProject ? ` · ${path.basename(s.workingDirectory)}` : "";
        lines.push(`  ${icon} ${s.runId}  ${when}  ${s.workflowId.padEnd(15)} ${statusText.padEnd(10)} ${stagesText.padEnd(12)} ${dur.padEnd(8)} ${cost}${projectStr}${tagStr}`);
        lines.push(`      ${truncateSingleLine(s.task, 100)}`);
        if (s.status === "blocked" && s.blocker?.reason) {
            lines.push(`      bloqueio (${s.blocker.callPath ?? s.blocker.stageId}): ${truncateSingleLine(s.blocker.reason, 95)}`);
        }
    }
    return terminalLines(lines);
}
export function formatSessionDetailCli(session) {
    const lines = [];
    const icon = sessionStatusIcon(session.status);
    const statusText = statusLabels[session.status] ?? session.status;
    lines.push(`Sessão ${session.runId} — ${icon} ${statusText}`);
    lines.push(`  Workflow:   ${session.workflowName} (${session.workflowId}) · complexidade ${complexityLabels[session.complexity]}`);
    lines.push(`  Projeto:    ${session.workingDirectory}`);
    lines.push(`  Runtime:    ${session.runtimeName}/${session.sandboxKind}${session.simulated ? " (simulado)" : ""}`);
    if (session.worktree?.enabled) {
        const wtStatusMap = {
            active: "ativa",
            applied: "aplicada",
            kept: "mantida",
            discarded: "descartada",
        };
        lines.push(`  Worktree:   ${sanitizeTerminalDiffText(session.worktree.branch)} (${wtStatusMap[session.worktree.status] ?? session.worktree.status}) · base ${session.worktree.baseCommit.slice(0, 8)} → ${session.worktree.headCommit.slice(0, 8)}`);
        lines.push(`  Caminho WT: ${sanitizeTerminalDiffText(session.worktree.worktreePath)}`);
        if (session.worktree.checkpoints.length > 0) {
            lines.push(`  Checkpoints: ${session.worktree.checkpoints.length} etapa(s)`);
        }
        if (session.worktree.finalDiffSummary) {
            const d = session.worktree.finalDiffSummary;
            lines.push(`  Diff final: ${d.filesChanged} arquivo(s), +${d.insertions} -${d.deletions}`);
        }
    }
    if (session.resumeCount)
        lines.push(`  Retomadas:  ${session.resumeCount} na mesma execução`);
    if (session.resumedFromRunId) {
        lines.push(`  Retomada:   a partir de ${session.resumedFromRunId}`);
    }
    lines.push(`  Período:    ${formatSessionFullDate(session.startedAt)} → ${formatSessionFullDate(session.finishedAt)} (${formatSessionDuration(session.durationMs)})`);
    lines.push(`  Tarefa:     ${truncateSingleLine(session.task, 240)}`);
    if (session.blocker) {
        lines.push(`  Bloqueio:   ${truncateSingleLine(session.blocker.reason, 240)}`);
        lines.push(`  Origem:     ${session.blocker.callPath ?? session.blocker.stageId} (${session.blocker.source === "verdict" ? `veredito${session.blocker.verdict ? `=${session.blocker.verdict}` : ""}` : "ask_user adiado"})`);
        if (session.blocker.actionRequired) {
            lines.push(`  Desbloqueio: ${truncateSingleLine(session.blocker.actionRequired, 240)}`);
        }
        if (session.blocker.diagnosticPaths?.length) {
            lines.push(`  Diagnóstico: ${session.blocker.diagnosticPaths.join(", ")}`);
        }
        lines.push(`  Retomar:    devx resume ${session.runId} --feedback "<decisão>"`);
    }
    if (session.attachments && session.attachments.length > 0) {
        const attText = session.attachments.map((a) => formatAttachmentSummary(a)).join(", ");
        lines.push(`  Anexos:     ${attText}`);
    }
    if (session.projectContextSources && session.projectContextSources.length > 0) {
        const ctxText = session.projectContextSources
            .map((s) => `${s.relativePath} (${s.chars} chars${s.truncated ? ", truncado" : ""})`)
            .join(", ");
        lines.push(`  Contexto:   ${ctxText}`);
    }
    lines.push("\nMétricas de uso e gastos:");
    lines.push(`  Total:      ${formatUsageDetails(session.usage)}`);
    const budgetText = formatBudgetLimit(session.budget);
    if (budgetText) {
        lines.push(`  Orçamento:  limite de ${budgetText}`);
        if (session.budget?.previousUsage) {
            lines.push(`  Acumulado:  ${formatUsageDetails(budgetUsage(session.usage, session.budget))}`);
        }
    }
    if (session.modelsUsed.length > 0) {
        lines.push(`  Modelos:    ${session.modelsUsed.join(", ")}`);
    }
    const modelEntries = Object.entries(session.usageByModel);
    if (modelEntries.length > 0) {
        lines.push("  Por modelo:");
        for (const [model, usage] of modelEntries) {
            lines.push(`    - ${model}: ${formatUsageDetails(usage)}`);
        }
    }
    lines.push(`\nPassos executados (${session.stageRuns.length}):`);
    if (session.stageRuns.length === 0) {
        lines.push("  (nenhum passo executado)");
    }
    else {
        const resumesBeforeStage = new Map();
        const trailingResumes = [];
        for (const item of session.timeline ?? []) {
            if (item.kind === "event" && item.label === "retomada") {
                trailingResumes.push(item.detail);
            }
            else if (item.kind === "stage" && trailingResumes.length > 0) {
                const list = resumesBeforeStage.get(item.stageKey) ?? [];
                list.push(...trailingResumes);
                resumesBeforeStage.set(item.stageKey, list);
                trailingResumes.length = 0;
            }
        }
        for (const st of session.stageRuns) {
            const resumes = resumesBeforeStage.get(st.key);
            if (resumes) {
                for (const detail of resumes) {
                    lines.push(`  ── ${truncateSingleLine(detail, 140)} ──`);
                }
                resumesBeforeStage.delete(st.key);
            }
            const stIcon = sessionStatusIcon(st.status);
            const stStatus = statusLabels[st.status] ?? st.status;
            const dur = formatSessionDuration(st.durationMs);
            const meta = [];
            if (st.stageKind && st.stageKind !== "agent")
                meta.push(st.stageKind);
            else
                meta.push(`agente=${st.agentId}`);
            if (st.model)
                meta.push(`modelo=${st.model}${st.reasoningEffort ? ` (${st.reasoningEffort})` : ""}`);
            if (st.verdict)
                meta.push(`veredito=${st.verdict}${st.verdictTarget ? ` -> ${st.verdictTarget}` : ""}`);
            if (st.attempt > 1)
                meta.push(`tentativa ${st.attempt}`);
            if (st.usage.calls > 0)
                meta.push(formatAiCreditsBadge(st.usage));
            if (st.toolCounts.total > 0) {
                meta.push(`${st.toolCounts.total} ${st.toolCounts.total === 1 ? "ferramenta" : "ferramentas"}${st.toolCounts.error > 0 ? ` (${st.toolCounts.error} erro)` : ""}`);
            }
            if (st.contextWindow && st.contextWindow.tokenLimit > 0) {
                const pct = Math.round((st.contextWindow.currentTokens / st.contextWindow.tokenLimit) * 100);
                meta.push(`ctx ${pct}%`);
            }
            if (st.compactions && st.compactions > 0) {
                meta.push(`${st.compactions} compactações`);
            }
            const indent = st.parentStageKey ? "    " : "  ";
            lines.push(`${indent}${stIcon} ${st.stageTitle} (${st.stageId}) · ${stStatus} · ${dur}`);
            lines.push(`${indent}    ${meta.join(" · ")}`);
            if (st.loadedSkills.length > 0 || st.invokedSkills.length > 0) {
                const skills = Array.from(new Set([...st.loadedSkills.map((s) => s.id), ...st.invokedSkills]));
                lines.push(`${indent}    skills: ${skills.join(", ")}`);
            }
            if (st.sessionMode && st.sessionMode !== "fresh") {
                const modeLabel = st.sessionMode === "resumed"
                    ? "sessão retomada"
                    : `fallback para sessão nova${st.sessionFallbackReason ? ` (${truncateSingleLine(st.sessionFallbackReason, 80)})` : ""}`;
                lines.push(`${indent}    sessão: ${modeLabel}`);
            }
            if (st.deliveredInputs && st.deliveredInputs.length > 0) {
                lines.push(`${indent}    entradas entregues: ${st.deliveredInputs.join(", ")}`);
            }
            if (st.forEachProgress) {
                lines.push(`${indent}    itens for_each: ${st.forEachProgress.completed}/${st.forEachProgress.total}` +
                    (st.forEachProgress.reused > 0 ? ` (${st.forEachProgress.reused} reaproveitados)` : "") +
                    (st.forEachProgress.blockedItemId
                        ? ` · bloqueado em ${st.forEachProgress.blockedItemId}`
                        : st.forEachProgress.failedItemId
                            ? ` · falhou em ${st.forEachProgress.failedItemId}`
                            : ""));
            }
            if (st.parallelBranches && st.parallelBranches.length > 0) {
                const summary = st.parallelBranches
                    .map((b) => `${b.id}:${b.status}${b.deliveredInputs?.length ? `[${b.deliveredInputs.join(",")}]` : ""}`)
                    .join(", ");
                lines.push(`${indent}    branches paralelos: ${summary}`);
            }
            if (st.tools.length > 0) {
                const previewTools = st.tools.slice(0, 8);
                for (const tool of previewTools) {
                    const tIcon = tool.status === "ok" ? "✓" : tool.status === "error" ? "✗" : "●";
                    const target = tool.displayCommand ?? tool.argsSummary ?? "";
                    const tDur = tool.durationMs !== undefined ? ` (${formatSessionDuration(tool.durationMs)})` : "";
                    lines.push(`${indent}    ${tIcon} ${tool.toolName}${target ? `: ${truncateSingleLine(target, 70)}` : ""}${tDur}`);
                }
                const hidden = st.tools.length - previewTools.length + (st.omittedTools ?? 0);
                if (hidden > 0) {
                    lines.push(`${indent}    ... +${hidden} chamadas de ferramentas`);
                }
            }
            if (st.error) {
                lines.push(`${indent}    Erro: ${truncateSingleLine(st.error, 140)}`);
            }
            else if (st.outputSummary) {
                lines.push(`${indent}    Saída: ${st.outputSummary}`);
            }
        }
        for (const detail of trailingResumes) {
            lines.push(`  ── ${truncateSingleLine(detail, 140)} ──`);
        }
    }
    if (session.decisions.length > 0) {
        lines.push(`\nDecisões de aprovação (${session.decisions.length}):`);
        for (const d of session.decisions) {
            const isOptional = d.kind === "optional_stage";
            const label = isOptional
                ? (optionalDecisionLabels[d.action] ?? d.action)
                : (decisionLabels[d.action] ?? d.action);
            lines.push(`  - ${d.callPath ?? d.stageId}${isOptional ? " [opcional]" : ""}: ${label}${d.feedback ? ` (${truncateSingleLine(d.feedback, 80)})` : ""}`);
        }
    }
    if (session.userInputs && session.userInputs.length > 0) {
        lines.push(`\nPerguntas ao usuário (${session.userInputs.length}):`);
        for (const qa of session.userInputs) {
            const modeTag = qa.mode === "elicitation"
                ? ` [formulário${qa.action ? ` · ${formatElicitationActionLabel(qa.action)}` : ""}]`
                : "";
            lines.push(`  - [${qa.callPath ?? qa.stageId}]${modeTag} ${truncateSingleLine(qa.question, 90)} -> ${truncateSingleLine(qa.answer, 90)}`);
        }
    }
    if (session.permissionDecisions && session.permissionDecisions.length > 0) {
        lines.push(`\nDecisões de permissão (${session.permissionDecisions.length}):`);
        for (const perm of session.permissionDecisions) {
            lines.push(`  - [${perm.callPath ?? perm.stageId}] ${permissionCategoryLabel(perm.category)}: ${truncateSingleLine(perm.target, 90)} -> ${permissionDecisionLabel(perm.decision)}${perm.reason ? ` (${truncateSingleLine(perm.reason, 80)})` : ""}`);
        }
    }
    if (session.interventions.length > 0) {
        lines.push(`\nIntervenções do desenvolvedor (${session.interventions.length}):`);
        for (const iv of session.interventions) {
            const deliveryTag = iv.delivery === "immediate" ? "[ao vivo] " : iv.delivery === "queued" ? "[enfileirado] " : "";
            lines.push(`  - ${deliveryTag}${iv.stageId ? `[${iv.stageId}] ` : ""}${truncateSingleLine(iv.message, 120)}`);
        }
    }
    const artifactEntries = Object.values(session.artifactRecords);
    if (artifactEntries.length > 0) {
        lines.push(`\nArtefatos (${artifactEntries.length}):`);
        for (const a of artifactEntries) {
            const loc = a.relativePath ?? a.path ?? "(em memória)";
            lines.push(`  - ${a.key}: ${loc} [${a.source}]`);
        }
    }
    if (session.error) {
        lines.push(`\nErro final: ${session.error}`);
    }
    if (session.resumePoint) {
        lines.push(`\nRetomada disponível: ${session.resumePoint.reason} → execute \`devx resume ${session.runId}\``);
    }
    return terminalLines(lines);
}
export function formatSessionStatsCli(stats, scopeLabel) {
    const lines = [`Métricas de sessões (${scopeLabel}):`];
    if (stats.totalSessions === 0) {
        lines.push("  Nenhuma sessão encontrada para os filtros informados.");
        if (stats.excludedSimulatedCount > 0) {
            lines.push(`  Nota: ${stats.excludedSimulatedCount} ${stats.excludedSimulatedCount === 1 ? "sessão simulada foi ignorada" : "sessões simuladas foram ignoradas"} (--mock / --replay). Use --include-simulated para incluí-las.`);
        }
        return terminalLines(lines);
    }
    const completed = stats.byStatus.completed ?? 0;
    const blocked = stats.byStatus.blocked ?? 0;
    const failed = stats.byStatus.failed ?? 0;
    const aborted = stats.byStatus.aborted ?? 0;
    const running = (stats.byStatus.running ?? 0) + (stats.byStatus.awaiting_approval ?? 0);
    lines.push(`  Sessões:       ${stats.totalSessions} (✓ ${completed} concluídas${blocked > 0 ? ` · ⊘ ${blocked} bloqueadas` : ""} · ✗ ${failed} falharam · ✗ ${aborted} abortadas${running > 0 ? ` · ● ${running} em andamento` : ""})`);
    lines.push(`  Taxa de êxito:  ${String(stats.successRate).replace(".", ",")}%`);
    lines.push(`  Tempo total:   ${formatSessionDuration(stats.totalDurationMs)} (média ${formatSessionDuration(stats.averageDurationMs)}/sessão)`);
    lines.push(`  Atividade:     ${stats.totalSteps} etapas · ${stats.totalToolCalls} ferramentas${stats.failedToolCalls > 0 ? ` (${stats.failedToolCalls} erros)` : ""}`);
    lines.push(`  Gastos totais: ${formatUsageDetails(stats.usage)}`);
    if (stats.byWorkflow.length > 0) {
        lines.push("\nPor workflow:");
        for (const wf of stats.byWorkflow) {
            const finished = wf.completed + wf.failed + wf.aborted;
            const rate = finished > 0 ? Math.round((wf.completed / finished) * 100) : 0;
            const blockedSuffix = wf.blocked > 0 ? ` · ${wf.blocked} bloq.` : "";
            lines.push(`  - ${wf.workflowId.padEnd(16)} ${String(wf.sessions).padStart(3)} sessões · ${rate}% ok${blockedSuffix} · ${formatSessionDuration(wf.durationMs).padEnd(8)} · ${formatAiCreditsBadge(wf.usage)}`);
        }
    }
    if (stats.byModel.length > 0) {
        lines.push("\nPor modelo:");
        for (const m of stats.byModel) {
            const totalTok = m.usage.inputTokens + m.usage.outputTokens;
            lines.push(`  - ${m.model.padEnd(24)} ${String(m.usage.calls).padStart(4)} chamadas · ${formatAiCreditsBadge(m.usage)} · ${formatCompactTokens(totalTok)} tok`);
        }
    }
    if (stats.excludedSimulatedCount > 0) {
        lines.push(`\nNota: ${stats.excludedSimulatedCount} ${stats.excludedSimulatedCount === 1 ? "sessão simulada ignorada" : "sessões simuladas ignoradas"} (--mock / --replay). Use --include-simulated para incluí-las.`);
    }
    return terminalLines(lines);
}
//# sourceMappingURL=session-format.js.map