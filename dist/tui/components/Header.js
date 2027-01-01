import { jsxs as _jsxs, jsx as _jsx, Fragment as _Fragment } from "react/jsx-runtime";
import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
import { formatAttachmentBadge } from "../../core/attachments.js";
import { complexityLabels } from "../../core/labels.js";
import { formatAiCreditsBadgeWithBudget } from "../../core/usage.js";
import { getDevxVersion } from "../../core/version.js";
import { useTerminalSize } from "../input.js";
import { Box } from "ink";
import { Text } from "./Text.js";
export function formatDuration(seconds) {
    const safe = Math.max(0, Math.floor(seconds));
    const mins = Math.floor(safe / 60);
    const secs = safe % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}
function statusDisplay(status) {
    switch (status) {
        case "completed":
            return { icon: "✓", label: "CONCLUÍDO", color: "green" };
        case "blocked":
            return { icon: "⊘", label: "BLOQUEADO", color: "yellow" };
        case "failed":
            return { icon: "✗", label: "FALHOU", color: "red" };
        case "aborted":
            return { icon: "✗", label: "ABORTADO", color: "red" };
        case "awaiting_approval":
            return { icon: "?", label: "AGUARDANDO APROVAÇÃO", color: "yellow" };
        case "running":
            return { icon: "●", label: "EXECUTANDO", color: "cyan" };
        default:
            return { icon: "○", label: "PRONTO", color: "cyan" };
    }
}
export const Header = ({ cliName = "devx", appVersion = getDevxVersion(), workflowName, workflowId, complexity, runtimeName, modelName, reasoningEffort, sandboxKind, status, task, elapsedSeconds, usage, budget, attachmentsCount = 0, worktreeBranch, autopilotEnabled = false, attentionBlink = false, }) => {
    const badge = statusDisplay(status);
    const showTimer = typeof elapsedSeconds === "number" && status !== "idle";
    const credits = usage ? formatAiCreditsBadgeWithBudget(usage, budget) : undefined;
    const { columns } = useTerminalSize();
    const creditsLabel = credits && credits.length > (columns || 80) - 47
        ? credits.replace(" AI credits", " cr.").replace(" chamadas", " cham.")
        : credits;
    const attachmentBadge = formatAttachmentBadge(attachmentsCount);
    const versionTag = appVersion && appVersion !== "?" ? `v${appVersion}` : undefined;
    const versionOnTopLine = Boolean(versionTag && (!worktreeBranch || (columns || 80) >= 115));
    return (_jsxs(Box, { flexDirection: "column", flexShrink: 0, width: "100%", children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, width: "100%", paddingRight: creditsLabel ? 1 : 0, children: [_jsx(Box, { flexShrink: 100, minWidth: 8, children: _jsxs(Text, { wrap: "truncate-end", children: [_jsxs(Text, { bold: true, color: "cyan", children: ["\u25C6 ", cliName] }), versionOnTopLine ? _jsxs(Text, { dimColor: true, children: [" ", versionTag] }) : null, _jsx(Text, { dimColor: true, children: " \u00B7 " }), _jsx(Text, { bold: true, color: "white", children: workflowName }), complexity ? (_jsxs(Text, { color: "magenta", children: [" (", complexityLabels[complexity], ")"] })) : workflowId && workflowId !== "auto" ? (_jsxs(Text, { dimColor: true, children: [" (", workflowId, ")"] })) : null, _jsx(Text, { dimColor: true, children: " \u00B7 " }), _jsx(Text, { color: "blue", children: runtimeName }), modelName ? (_jsxs(_Fragment, { children: [_jsx(Text, { dimColor: true, children: " \u00B7 " }), _jsxs(Text, { color: "magenta", children: [modelName, reasoningEffort ? ` (${reasoningEffort})` : ""] })] })) : null, worktreeBranch ? (_jsxs(_Fragment, { children: [_jsx(Text, { dimColor: true, children: " \u00B7 " }), _jsxs(Text, { color: "green", bold: true, children: ["wt:", sanitizeTerminalDiffText(worktreeBranch)] })] })) : (_jsxs(Text, { dimColor: true, children: ["/", sandboxKind] }))] }) }), _jsxs(Box, { flexShrink: 1, gap: 1, children: [creditsLabel ? (_jsxs(Text, { color: "yellow", bold: true, wrap: "truncate-end", children: ["\u26A1 ", creditsLabel] })) : null, _jsx(Box, { flexShrink: 0, children: _jsxs(Text, { bold: true, color: badge.color, inverse: attentionBlink, children: [badge.icon, " ", badge.label, showTimer ? ` · ${formatDuration(elapsedSeconds)}` : ""] }) })] })] }), _jsxs(Box, { width: "100%", justifyContent: "space-between", gap: 1, children: [_jsxs(Text, { dimColor: true, wrap: "truncate-end", children: ["Tarefa: ", task.replace(/\s+/g, " ")] }), attachmentBadge ? (_jsx(Box, { flexShrink: 0, children: _jsx(Text, { color: "cyan", bold: true, children: attachmentBadge }) })) : null, autopilotEnabled ? (_jsx(Box, { flexShrink: 0, children: _jsx(Text, { color: "black", backgroundColor: "yellow", bold: true, children: " Piloto automático " }) })) : null, versionTag && !versionOnTopLine ? (_jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: versionTag }) })) : null] })] }));
};
//# sourceMappingURL=Header.js.map