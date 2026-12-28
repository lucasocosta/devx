import { existsSync, readFileSync } from "node:fs";
import {
  loadLoopState,
  readArtifact,
  safeReadTextFile,
  safeWorkspacePath,
  safeWriteTextAtomic,
} from "./_common.mjs";

function csvCell(value) {
  const s = String(value ?? "");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function marker(text, name, fallback = "") {
  const m = text.match(new RegExp(`^${name}\\s*:\\s*(.+)$`, "im"));
  return m ? m[1].trim() : fallback;
}

function formatCost(usage) {
  if (!usage || typeof usage !== "object" || typeof usage.aiCredits !== "number" || !Number.isFinite(usage.aiCredits)) {
    return "pending";
  }
  if ((usage.calls ?? 0) <= 0 || usage.aiCreditsStatus === "unavailable") {
    return "pending";
  }
  const formatted = usage.aiCredits.toFixed(4);
  return usage.aiCreditsStatus === "partial" ? `~${formatted}` : formatted;
}

try {
  const payload = JSON.parse(readFileSync(0, "utf8").trim() || "{}");
  const risk = readArtifact(payload, "risk", { required: true });
  const reviewDecision = readArtifact(payload, "review_decision", { required: true });
  const { state } = loadLoopState(payload.artifactsDir);

  const slug = (payload.artifactsDir ? payload.artifactsDir.replace(/\/+$/, "").split("/").pop() : "run") || "run";
  const runId =
    (typeof payload.runId === "string" && payload.runId.trim()) ||
    (typeof process.env.DEVX_RUN_ID === "string" && process.env.DEVX_RUN_ID.trim()) ||
    slug;
  const cost = formatCost(payload.usage);
  const riskLevel = marker(risk, "RISK_LEVEL", "medium");
  const proofRounds = state.proofRounds || 1;
  const reviewRounds = state.reviewRounds || 1;
  const score = reviewDecision.match(/^SCORE\s*:\s*([1-5])\/5/im)?.[1] ?? "5";

  // Idempotente por runId: substitui a linha se já existir, nunca duplica no log.csv
  const header = "id,cost,merged,reviewed,human_approved,proof_rounds,review_rounds,risk,undone";
  const newRow = [runId, cost, "pending", "yes", "yes", String(proofRounds), String(reviewRounds), riskLevel, "no"]
    .map(csvCell)
    .join(",");

  let csvPathDisplay = "(em memória — sem artifactsDir)";
  if (payload.artifactsDir) {
    const csvRel = `${payload.artifactsDir.replace(/\/+$/, "")}/log.csv`;
    const { abs } = safeWorkspacePath(csvRel, "log.csv", { mustExist: false });
    const rows = [header];
    if (existsSync(abs)) {
      const existingLines = safeReadTextFile(csvRel, "log.csv").replace(/\r\n/g, "\n").split("\n").filter(Boolean);
      for (const line of existingLines.slice(1)) {
        const firstCol = line.split(",")[0]?.replace(/^"|"$/g, "");
        if (firstCol && firstCol !== runId) rows.push(line);
      }
    }
    rows.push(newRow);
    safeWriteTextAtomic(csvRel, rows.join("\n") + "\n", "log.csv");
    csvPathDisplay = csvRel;
  }

  console.log(
    [
      "## Placar Registrado",
      `- Arquivo: \`${csvPathDisplay}\``,
      `- Registro: \`${newRow}\``,
      `- Execução: \`${runId}\` · Custo acumulado (AI credits): \`${cost}\` · Nota final: ${score}/5 · Rodadas de prova: ${proofRounds} · Rodadas de revisão: ${reviewRounds} · Risco: ${riskLevel}`,
      `- Próximo passo pós-run: atualize \`merged\`/\`undone\` após o merge (ou consulte \`devx history show ${runId} --json\` para detalhamento completo).`,
    ].join("\n"),
  );
} catch (error) {
  console.error("Falha ao registrar placar:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
