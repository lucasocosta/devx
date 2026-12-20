import { jsxs as _jsxs, jsx as _jsx } from "react/jsx-runtime";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box, Text } from "ink";
import wrapAnsi from "wrap-ansi";
import { useModalInput, useTerminalSize } from "../input.js";
import { permissionCategoryLabel } from "../../core/permissions.js";
export const PermissionPrompt = ({ request, modalInput, onResolve, }) => {
    const options = useMemo(() => {
        const list = [
            { key: "a", action: "approve_once", label: "[a] Aprovar uma vez", color: "green" },
        ];
        if (!request.managedApprovalRequired) {
            list.push({
                key: "s",
                action: "approve_session",
                label: `[s] Sempre nesta sessão (${request.sessionRuleLabel})`,
                color: "cyan",
            });
        }
        list.push({ key: "n", action: "deny", label: "[n] Negar", color: "yellow" }, { key: "q", action: "abort", label: "[q] Abortar execução", color: "red" });
        return list;
    }, [request.managedApprovalRequired, request.sessionRuleLabel]);
    const [selectedIndex, setSelectedIndex] = useState(0);
    const selectedRef = useRef(0);
    selectedRef.current = selectedIndex;
    const optionsRef = useRef(options);
    optionsRef.current = options;
    const onResolveRef = useRef(onResolve);
    onResolveRef.current = onResolve;
    useLayoutEffect(() => {
        setSelectedIndex(0);
        selectedRef.current = 0;
    }, [request.id]);
    const { columns } = useTerminalSize();
    const width = Math.max(24, (columns || 80) - 8);
    const summaryLines = useMemo(() => wrapAnsi(request.summary, width, { hard: true, trim: false }).split("\n").slice(0, 3), [request.summary, width]);
    const detailLines = useMemo(() => {
        if (!request.details?.length)
            return [];
        return request.details
            .flatMap((line) => wrapAnsi(line, width, { hard: true, trim: false }).split("\n"))
            .slice(0, 3);
    }, [request.details, width]);
    const handleInput = useCallback((input, key) => {
        if (key.ctrl && input.toLowerCase() === "c") {
            onResolveRef.current({ action: "abort" });
            return;
        }
        if (!key.escape && (key.ctrl || key.meta))
            return;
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
            if (chosen)
                onResolveRef.current({ action: chosen.action });
            return;
        }
        const lower = input.toLowerCase();
        const matched = currentOptions.find((opt) => opt.key === lower);
        if (matched) {
            onResolveRef.current({ action: matched.action });
        }
    }, []);
    useModalInput(handleInput, modalInput);
    return (_jsx(Box, { flexDirection: "column", marginTop: 1, children: _jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: "yellow", paddingX: 2, paddingY: 0, children: [_jsxs(Box, { justifyContent: "space-between", gap: 2, children: [_jsxs(Text, { bold: true, color: "yellow", wrap: "truncate", children: ["PERMISS\u00C3O \u00B7 ", permissionCategoryLabel(request.category), " \u00B7 ", request.stageTitle] }), _jsx(Box, { flexShrink: 0, children: _jsx(Text, { dimColor: true, children: request.source === "sdk" ? "SDK" : "devx" }) })] }), _jsxs(Box, { flexDirection: "column", marginTop: 1, children: [summaryLines.map((line, idx) => (_jsx(Text, { color: "white", bold: idx === 0, wrap: "truncate", children: line || " " }, `perm-sum-${idx}`))), detailLines.map((line, idx) => (_jsx(Text, { dimColor: true, wrap: "truncate", children: line }, `perm-det-${idx}`)))] }), _jsx(Box, { flexDirection: "column", marginTop: 1, children: options.map((opt, idx) => {
                        const selected = idx === selectedIndex;
                        return (_jsx(Text, { wrap: "truncate", children: _jsx(Text, { color: selected ? "black" : opt.color, backgroundColor: selected ? "yellow" : undefined, bold: selected, children: selected ? ` ❯ ${opt.label} ` : `   ${opt.label}` }) }, opt.action));
                    }) }), _jsx(Box, { marginTop: 1, children: _jsx(Text, { dimColor: true, children: "[a/s/n/q] escolher \u00B7 [\u2191/\u2193 + Enter] confirmar \u00B7 [Esc] abortar" }) })] }) }));
};
//# sourceMappingURL=PermissionPrompt.js.map