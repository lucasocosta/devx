import { jsxs as _jsxs, jsx as _jsx } from "react/jsx-runtime";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box } from "ink";
import { Text } from "./Text.js";
import { sanitizeTerminalDiffText } from "../../sandbox/git-worktree-sandbox.js";
import wrapAnsi from "wrap-ansi";
import { useModalInput, usePasteGuard, useTerminalSize } from "../input.js";
import { permissionCategoryLabel } from "../../core/permissions.js";
export const PermissionPrompt = ({ request, modalInput, onResolve, onEnableAutopilot, }) => {
    const options = useMemo(() => {
        const list = [
            { key: "a", action: "approve_once", label: "[a] Aprovar uma vez", color: "green" },
        ];
        if (!request.managedApprovalRequired && !request.noSession) {
            list.push({
                key: "s",
                action: "approve_session",
                label: `[s] Sempre nesta sessão (${request.sessionRuleLabel})`,
                color: "cyan",
            });
        }
        if (!request.managedApprovalRequired && onEnableAutopilot) {
            list.push({
                key: "p",
                action: "approve_autopilot",
                label: "[p] Piloto automático (aprovar permissões nesta sessão)",
                color: "yellow",
            });
        }
        list.push({ key: "n", action: "deny", label: "[n] Negar", color: "yellow" }, { key: "q", action: "abort", label: "[q] Abortar execução", color: "red" });
        return list;
    }, [onEnableAutopilot, request.noSession, request.managedApprovalRequired, request.sessionRuleLabel]);
    const [selectedIndex, setSelectedIndex] = useState(0);
    const selectedRef = useRef(0);
    selectedRef.current = selectedIndex;
    const optionsRef = useRef(options);
    optionsRef.current = options;
    const onResolveRef = useRef(onResolve);
    onResolveRef.current = onResolve;
    const onEnableAutopilotRef = useRef(onEnableAutopilot);
    onEnableAutopilotRef.current = onEnableAutopilot;
    useLayoutEffect(() => {
        setSelectedIndex(0);
        selectedRef.current = 0;
    }, [request.id]);
    const { columns } = useTerminalSize();
    const width = Math.max(24, (columns || 80) - 8);
    const lines = useMemo(() => [request.summary, ...(request.details ?? [])].flatMap((text, index) => wrapAnsi(sanitizeTerminalDiffText(text).replaceAll("\t", "    "), width, { hard: true, trim: false }).split("\n")
        .map(line => ({ line, detail: index > 0 }))), [request.summary, request.details, width]);
    const pageSize = 6;
    const [page, setPage] = useState(0);
    const pageCount = Math.ceil(lines.length / pageSize);
    useLayoutEffect(() => setPage(0), [request.id, width]);
    const isPaste = usePasteGuard();
    const handleInput = useCallback((input, key) => {
        if (key.ctrl && input.toLowerCase() === "c") {
            onResolveRef.current({ action: "abort" });
            return;
        }
        if (key.ctrl && input.toLowerCase() === "y" && onEnableAutopilotRef.current) {
            onEnableAutopilotRef.current();
            return;
        }
        if (!key.escape && (key.ctrl || key.meta))
            return;
        if (isPaste(input, key))
            return;
        if (key.pageUp || key.pageDown) {
            setPage(current => Math.max(0, Math.min(pageCount - 1, current + (key.pageUp ? -1 : 1))));
            return;
        }
        const currentOptions = optionsRef.current;
        if (key.upArrow) {
            selectedRef.current = (selectedRef.current + currentOptions.length - 1) % currentOptions.length;
            setSelectedIndex(selectedRef.current);
            return;
        }
        if (key.downArrow) {
            selectedRef.current = (selectedRef.current + 1) % currentOptions.length;
            setSelectedIndex(selectedRef.current);
            return;
        }
        if (key.escape) {
            onResolveRef.current({ action: "abort" });
            return;
        }
        if (key.return) {
            const chosen = currentOptions[selectedRef.current];
            if (chosen) {
                if (chosen.action === "approve_autopilot" && onEnableAutopilotRef.current) {
                    onEnableAutopilotRef.current();
                }
                else {
                    onResolveRef.current({ action: chosen.action });
                }
            }
            return;
        }
        const lower = input.toLowerCase();
        const matched = currentOptions.find((opt) => opt.key === lower);
        if (matched) {
            if (matched.action === "approve_autopilot" && onEnableAutopilotRef.current) {
                onEnableAutopilotRef.current();
            }
            else {
                onResolveRef.current({ action: matched.action });
            }
        }
    }, [isPaste, pageCount]);
    useModalInput(handleInput, modalInput);
    return (_jsx(Box, { flexDirection: "column", marginTop: 1, children: _jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: "yellow", paddingX: 2, paddingY: 0, children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, children: [_jsxs(Text, { bold: true, color: "yellow", wrap: "truncate", children: ["PERMISS\u00C3O \u00B7 ", permissionCategoryLabel(request.category), " \u00B7 ", request.stageTitle] }), _jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: request.source === "sdk" ? "SDK" : "devx" }) })] }), _jsx(Box, { flexDirection: "column", marginTop: 1, children: lines.slice(page * pageSize, (page + 1) * pageSize).map(({ line, detail }, idx) => (_jsx(Text, { dimColor: detail, bold: !detail && idx === 0, wrap: "truncate", children: line || " " }, idx))) }), _jsx(Box, { flexDirection: "column", marginTop: 1, children: options.map((opt, idx) => {
                        const selected = idx === selectedIndex;
                        return (_jsx(Text, { wrap: "truncate", children: _jsx(Text, { color: selected ? "black" : opt.color, backgroundColor: selected ? "yellow" : undefined, bold: selected, children: selected ? ` ❯ ${opt.label} ` : `   ${opt.label}` }) }, opt.action));
                    }) }), _jsx(Box, { marginTop: 1, children: _jsxs(Text, { dimColor: true, wrap: "truncate-end", children: ["[", options.map(option => option.key).join("/"), "]", " ", pageCount > 1 ? `[PgUp/PgDn] ${page + 1}/${pageCount}` : "escolher", " \u00B7 [\u2191/\u2193 + Enter] \u00B7 [Esc] abortar"] }) })] }) }));
};
//# sourceMappingURL=PermissionPrompt.js.map