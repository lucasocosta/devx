import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  extractSectionByH2,
  loadLoopState,
  readArtifact,
  saveLoopState,
  stripFencesAndQuotes,
} from "./_common.mjs";

const ITEM_WITH_LOCATION_RE = /^[-*]\s+`?[^\s:`]+:\d+(?:-\d+)?`?\s*(?:—|--|-|:)\s*\S+/;

function countH2Sections(text, heading) {
  const target = heading.trim().toLowerCase();
  let count = 0;
  for (const line of stripFencesAndQuotes(text).split(/\r?\n/)) {
    const m = line.match(/^##\s+(.+?)\s*#*$/);
    if (m && m[1].trim().toLowerCase() === target) count += 1;
  }
  return count;
}

try {
  const payload = JSON.parse(readFileSync(0, "utf8").trim() || "{}");
  const reviewText = readArtifact(payload, "review", { required: true });
  const visible = stripFencesAndQuotes(reviewText);
  const resumeFeedback = typeof payload.feedback === "string" ? payload.feedback.trim() : "";

  // Bloqueio explícito pedido pelo revisor para decisão humana
  const blockHuman = visible.match(/^BLOCK_HUMAN\s*:\s*(.+)$/im)?.[1]?.trim();
  const blockAction = visible.match(/^ACAO\s*:\s*(.+)$/im)?.[1]?.trim();
  if (blockHuman) {
    if (resumeFeedback) {
      // Retomada com decisão humana via --feedback: encaminha ao revisor para reavaliar
      console.log(
        [
          "## Decisão da Revisão",
          "Decisão: retomada com decisão humana recebida — encaminhando para reavaliação em `revisar`.",
          `- Bloqueio original: ${blockHuman}`,
          `- Decisão humana registrada: ${resumeFeedback}`,
          "",
          "## Itens para Ação",
          `Incorpore a decisão humana acima e reavalie a mudança atribuindo nova nota SCORE: 1-5.`,
          "",
          "VERDICT: reavaliar",
        ].join("\n"),
      );
      process.exitCode = 0;
    } else {
      console.log(
        [
          "## Decisão da Revisão",
          "Decisão: bloqueado pelo revisor para escolha humana.",
          "",
          "## Itens para Ação",
          blockHuman,
          "",
          `MOTIVO: ${blockHuman}`,
          ...(blockAction ? [`ACAO: ${blockAction}`] : ["ACAO: Resolva o dilema apontado e retome com devx resume --feedback."]),
          "",
          "VERDICT: travado",
        ].join("\n"),
      );
      process.exitCode = 0;
    }
  } else {
    if (countH2Sections(reviewText, "Itens Obrigatórios") !== 1) {
      throw new Error('A revisão deve conter exatamente uma seção "## Itens Obrigatórios".');
    }

    // Exige exatamente UMA nota SCORE: 1-5
    const scoreMatches = [
      ...visible.matchAll(/^[-*\s]*(?:\*\*|__|`)?SCORE(?:\*\*|__)?\s*:\s*(?:\*\*|__)?([1-5])(?:\s*\/\s*5)?(?:\*\*|__|`)?\s*$/gim),
    ];
    if (scoreMatches.length === 0) {
      throw new Error('Falta uma linha isolada "SCORE: <1-5>" em ## Nota e Veredito.');
    }
    if (scoreMatches.length > 1) {
      throw new Error(`Encontradas ${scoreMatches.length} notas SCORE na revisão; informe exatamente uma.`);
    }
    const score = Number.parseInt(scoreMatches[0][1], 10);

    const itemsSection = extractSectionByH2(reviewText, "Itens Obrigatórios");
    const itemLines = itemsSection
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/^VERDICT\s*:/i.test(l));

    const isNone = itemLines.length === 1 && /^(?:-\s*)?nenhum\.?$/i.test(itemLines[0]);

    if (score === 5 && !isNone) {
      throw new Error(
        'Inconsistência: SCORE: 5 significa "nada bloqueante encontrado" e exige exatamente "Nenhum." em ## Itens Obrigatórios.',
      );
    }

    if (score < 5) {
      if (itemLines.length === 0 || isNone) {
        throw new Error(
          `Nota ${score}/5 exige listar ao menos um item obrigatório no formato "- <arquivo>:<linha> — <mudança>" em ## Itens Obrigatórios.`,
        );
      }
      const invalidItems = itemLines.filter((l) => !ITEM_WITH_LOCATION_RE.test(l));
      if (invalidItems.length > 0) {
        throw new Error(
          `Todos os itens abaixo de 5 devem indicar arquivo e linha no formato "- <caminho>:<linha> — <mudança obrigatória>". Inválido(s): ${invalidItems.slice(0, 3).join(" | ")}`,
        );
      }

      const { stateRel, state } = loadLoopState(payload.artifactsDir);
      state.reviewRounds = (state.reviewRounds ?? 0) + 1;
      state.lastReviewScore = score;

      const sig = createHash("sha256")
        .update(itemLines.map((l) => l.toLowerCase().replace(/\s+/g, " ")).sort().join("\n"))
        .digest("hex")
        .slice(0, 16);
      const repeated = state.seenReviewFailures.includes(sig);
      state.seenReviewFailures.push(sig);
      saveLoopState(stateRel, state);

      if (repeated) {
        console.log(
          [
            "## Decisão da Revisão",
            `SCORE: ${score}/5 · Rodada de revisão ${state.reviewRounds} · FREIO ACIONADO (mesma recusa repetida duas vezes)`,
            "",
            "## Itens para Ação",
            ...itemLines,
            "",
            `MOTIVO: Mesma recusa de revisão repetida duas vezes (freio da fábrica, nota ${score}/5).`,
            "ACAO: Pare o loop, revise o pedido e os achados pendentes antes de tentar novamente.",
            "",
            "VERDICT: travado",
          ].join("\n"),
        );
      } else {
        console.log(
          [
            "## Decisão da Revisão",
            `SCORE: ${score}/5 · Rodada de revisão ${state.reviewRounds} · Devolvido para construção`,
            "",
            "## Itens para Ação",
            ...itemLines,
            "",
            "VERDICT: ajustar",
          ].join("\n"),
        );
      }
    } else {
      const { stateRel, state } = loadLoopState(payload.artifactsDir);
      state.reviewRounds = (state.reviewRounds ?? 0) + 1;
      state.lastReviewScore = 5;
      saveLoopState(stateRel, state);

      console.log(
        [
          "## Decisão da Revisão",
          `SCORE: 5/5 · Rodada de revisão ${state.reviewRounds} · Aprovado`,
          "",
          "## Itens para Ação",
          "Nenhum.",
          "",
          "VERDICT: aprovado",
        ].join("\n"),
      );
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
