import { readFileSync } from "node:fs";
import {
  escapeMarkdownInline,
  extractSectionByH2,
  loadLoopState,
  posixShellQuote,
  readArtifact,
  safeSliceUtf8,
} from "./_common.mjs";

function firstNonEmptyLine(text) {
  return (
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith("```")) || ""
  );
}

function marker(text, name) {
  const m = text.match(new RegExp(`^${name}\\s*:\\s*(.+)$`, "im"));
  return m ? m[1].trim() : "";
}

try {
  const payload = JSON.parse(readFileSync(0, "utf8").trim() || "{}");
  const order = readArtifact(payload, "order", { required: true });
  const implementation = readArtifact(payload, "implementation", { required: true });
  const proof = readArtifact(payload, "proof_report", { required: true });
  const risk = readArtifact(payload, "risk", { required: true });
  const reviewDecision = readArtifact(payload, "review_decision", { required: true });

  const proofStatus = firstNonEmptyLine(extractSectionByH2(proof, "Resultado da Prova"));
  if (!/^PROVED:/i.test(proofStatus)) {
    throw new Error(`Prova não confirmada em proof_report (encontrado: "${proofStatus || "vazio"}").`);
  }

  const scoreMatch = reviewDecision.match(/^SCORE\s*:\s*([1-5])\/5/im);
  if (!scoreMatch || scoreMatch[1] !== "5") {
    throw new Error("Revisão independente sem aprovação SCORE: 5/5 em review_decision.");
  }

  const title = (firstNonEmptyLine(extractSectionByH2(order, "Quero")) || payload.task || "Mudança da fábrica").replace(/^[-*]\s+/, "");
  const why = [
    extractSectionByH2(order, "Quem sofre") ? `Quem sofre: ${firstNonEmptyLine(extractSectionByH2(order, "Quem sofre"))}` : "",
    extractSectionByH2(order, "Agora") ? `Antes: ${firstNonEmptyLine(extractSectionByH2(order, "Agora"))}` : "",
    extractSectionByH2(order, "Quero") ? `Agora: ${firstNonEmptyLine(extractSectionByH2(order, "Quero"))}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const proofBefore = firstNonEmptyLine(extractSectionByH2(proof, "Antes (BASE_HEAD)")) || "(ver proof-report.md)";
  const proofAfter = firstNonEmptyLine(extractSectionByH2(proof, "Depois (HEAD)")) || "(ver proof-report.md)";
  const proofSuite = firstNonEmptyLine(extractSectionByH2(proof, "Suíte Completa")) || "(ver proof-report.md)";

  const riskLevel = marker(risk, "RISK_LEVEL") || "high";
  const riskReason = marker(risk, "RISK_REASON") || "classificação ausente";
  const whoLooks = marker(risk, "WHO_LOOKS") || "O dono";
  const filesChanged = marker(risk, "FILES_CHANGED") || "?";
  const linesAdded = marker(risk, "LINES_ADDED") || "0";
  const linesRemoved = marker(risk, "LINES_REMOVED") || "0";
  const evaluatedFiles = extractSectionByH2(risk, "Arquivos Avaliados") || "(ver risk.md)";

  const undoFull = extractSectionByH2(implementation, "Desfazer") || "git revert <commit>, nada mais para limpar.";
  const { state } = loadLoopState(payload.artifactsDir);
  const totalRounds = Math.max(state.proofRounds || 0, state.reviewRounds || 0, 1);
  const roundsNote = `${totalRounds} ${totalRounds === 1 ? "rodada" : "rodadas"}`;

  const cardPath = payload.outputTargets?.card || `${payload.artifactsDir || "."}/card.md`;
  const prTitle = title.replace(/[\r\n]+/g, " ").trim().slice(0, 72);

  const output = [
    `# ${escapeMarkdownInline(title)}`,
    "",
    "## Por quê",
    why || payload.task || "(ver order.md)",
    "",
    "## Prova",
    `- Status: ${proofStatus}`,
    `- Antes (BASE_HEAD): ${proofBefore}`,
    `- Depois (HEAD): ${proofAfter}`,
    `- Suíte completa: ${proofSuite}`,
    "",
    "## Nota da Revisão",
    `5 de 5, depois de ${roundsNote} (segundo leitor independente, somente leitura).`,
    "",
    "## Risco",
    `- Nível: **${riskLevel}** (${riskReason})`,
    `- Quem precisa olhar: ${whoLooks}`,
    `- Escopo: ${filesChanged} arquivo(s), +${linesAdded} -${linesRemoved} linha(s)`,
    "",
    "### Arquivos Alterados",
    evaluatedFiles,
    "",
    "## Desfazer",
    undoFull,
    "",
    "## Checklist Humano",
    "- [ ] O título faz sentido para um cliente",
    "- [ ] A prova mostra a coisa que eu pedi",
    "- [ ] Nenhum arquivo surpresa na lista",
    "- [ ] Eu sei como desfazer",
    "",
    "## Próximo Passo (manual · POSIX sh/bash)",
    "```sh",
    `gh pr create --title ${posixShellQuote(prTitle)} --body-file ${posixShellQuote(cardPath)}`,
    "```",
  ].join("\n");

  console.log(safeSliceUtf8(output, 240 * 1024).text);
} catch (error) {
  console.error("Falha ao gerar cartão de entrega:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
