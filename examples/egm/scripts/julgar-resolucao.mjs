import { readFileSync } from "node:fs";
import {
  extractSectionByH2,
  normalizeSeverity,
  readArtifactSafe,
  stripFencesAndQuotes,
} from "./_markdown.mjs";

function parseTraceabilityMatrix(consolidatedText) {
  const sec = extractSectionByH2(consolidatedText, ["Matriz de Rastreabilidade"]);
  if (!sec) {
    throw new Error("Seção obrigatória '## Matriz de Rastreabilidade' ausente ou vazia em consolidated_review_report.md.");
  }
  const entries = new Map();
  if (/^nenhum achado estruturado registrado\.?$/i.test(sec.trim())) return entries;

  for (const line of sec.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const cells = trimmed
      .slice(1, trimmed.endsWith("|") ? -1 : undefined)
      .split(/(?<!\\)\|/)
      .map((c) => c.replace(/\\\|/g, "|").trim());
    if (cells.length < 5) continue;
    const id = cells[0].toUpperCase();
    if (!/^F-\d{3,}$/.test(id)) continue;
    const severity = normalizeSeverity(cells[1]);
    if (!severity) {
      throw new Error(`Severidade inválida na Matriz de Rastreabilidade para ${id}: "${cells[1]}".`);
    }
    if (entries.has(id)) {
      throw new Error(`ID duplicado na Matriz de Rastreabilidade: ${id}.`);
    }
    const lens = cells[2];
    const scope = cells[3];
    const description = cells[4];
    entries.set(id, {
      id,
      severity,
      lens,
      scope,
      description,
      isComprehension: /estágio\s*6|teste de compreensão/i.test(lens),
    });
  }
  if (entries.size === 0) {
    throw new Error(
      "Matriz de Rastreabilidade em consolidated_review_report.md não contém linhas F-NNN válidas nem a declaração 'Nenhum achado estruturado registrado.'.",
    );
  }
  return entries;
}

function parseResolutionDecisions(reportText) {
  const evalSec = extractSectionByH2(reportText, ["Avaliação dos Achados"]) || reportText;
  const clean = stripFencesAndQuotes(evalSec);
  const decisions = new Map();
  const duplicateErrors = [];
  const lineRe =
    /^\s*(?:[-*]|\d+\.)\s+(?:\*\*|`)?(F-\d{3,})(?:\*\*|`)?\s*(?:\*\*|`)?\[([^\]]+)\](?:\*\*|`)?\s*(?:—|--|-|:)\s*(?:\*\*|`)?DECISION:?(?:\*\*|`)?\s*:?\s*(?:\*\*|`)?(CONTEST|ESCALATE|PROPOSE FIX|DECLINE)(?:\*\*|`)?\s*(?:—|--|-|:)?\s*(.+)$/i;

  for (const rawLine of clean.split("\n")) {
    const m = rawLine.match(lineRe);
    if (!m) continue;
    const id = m[1].toUpperCase();
    const severity = normalizeSeverity(m[2]);
    const decision = m[3].toUpperCase().replace(/\s+/g, " ");
    const detail = m[4].trim();
    if (decisions.has(id)) {
      duplicateErrors.push(`Achado ${id} recebeu múltiplas linhas DECISION em goldfish_review_report.md.`);
      continue;
    }
    decisions.set(id, { id, severity, decision, detail, rawLine: rawLine.trim() });
  }
  return { decisions, duplicateErrors };
}

function hasVerifiableCitation(detail) {
  if (!detail || detail.length < 12) return false;
  const bareIntentional = /\b(?:foi intencional|was intentional)\b/i.test(detail);
  const hasRef =
    /`[^`]+`/.test(detail) ||
    /(?:seção|section|##\s*\S+|linha\s+\d+|line\s+\d+|:\d+\b)/i.test(detail) ||
    /\b[\w.-]+\/[\w./-]+\b/.test(detail) ||
    /\b[\w-]+\.(?:md|ts|tsx|js|mjs|cjs|py|go|rs|java|json|toml|yaml|yml)\b/i.test(detail);
  if (bareIntentional && !hasRef) return false;
  return hasRef;
}

function hasUnresolvedEscalationText(escSec) {
  const compact = escSec.replace(/\s+/g, " ").trim();
  if (!compact) return false;
  return !/^(?:[-*]\s*)?(?:nenhum\.?|nenhum item escalado\.?|sem itens escalados\.?|none\.?)$/i.test(compact);
}

try {
  const payload = JSON.parse(readFileSync(0, "utf8").trim() || "{}");
  const consolidated = readArtifactSafe(payload, "consolidated_review_report");
  const report = readArtifactSafe(payload, "goldfish_review_report");
  const draft = readArtifactSafe(payload, "design_draft");
  const resumeFeedback = typeof payload.feedback === "string" ? payload.feedback.trim() : "";

  if (!consolidated.trim()) {
    throw new Error("consolidated_review_report ausente em julgar-resolucao.");
  }
  if (!report.trim()) {
    throw new Error("goldfish_review_report ausente em julgar-resolucao.");
  }

  const matrix = parseTraceabilityMatrix(consolidated);
  const { decisions, duplicateErrors } = parseResolutionDecisions(report);
  const escSec = extractSectionByH2(report, ["Itens Escalados (ESCALATE)"]);
  const errors = [...duplicateErrors];

  for (const [id, finding] of matrix.entries()) {
    const entry = decisions.get(id);
    if (!entry) {
      errors.push(`Achado ${id} (${finding.severity} · ${finding.scope}) não foi classificado com 'DECISION: CONTEST|ESCALATE|PROPOSE FIX|DECLINE'.`);
      continue;
    }
    if (!entry.severity || entry.severity !== finding.severity) {
      errors.push(
        `Achado ${id} teve severidade alterada ou inválida: esperado [${finding.severity}], recebido [${entry.severity ?? "?"}]. A severidade do revisor é imutável.`,
      );
    }
    if (entry.decision === "DECLINE" && finding.severity !== "Nit") {
      errors.push(
        `Achado ${id} [${finding.severity}] não pode receber DECLINE (DECLINE é permitido apenas para Nit).`,
      );
    }
    if (entry.decision === "CONTEST" && finding.isComprehension) {
      errors.push(
        `Achado ${id} é uma lacuna de compreensão do Estágio 6 e NUNCA pode ser CONTEST. Use PROPOSE FIX ou ESCALATE.`,
      );
    }
    if (entry.decision === "CONTEST" && !hasVerifiableCitation(entry.detail)) {
      errors.push(
        `Achado ${id} com CONTEST exige evidência verificável (arquivo/símbolo entre crases, caminho ou seção/linha do documento).`,
      );
    }
    if (entry.decision === "PROPOSE FIX" && entry.detail.length < 12) {
      errors.push(`Achado ${id} com PROPOSE FIX precisa especificar a seção e a correção concreta.`);
    }
    if (entry.decision === "ESCALATE" && !new RegExp(`\\b${id}\\b`, "i").test(escSec)) {
      errors.push(
        `Achado ${id} foi marcado como ESCALATE, mas não foi listado em ## Itens Escalados (ESCALATE).`,
      );
    }
  }

  for (const id of decisions.keys()) {
    if (!matrix.has(id)) {
      errors.push(`ID desconhecido ${id} citado em goldfish_review_report.md (não existe na Matriz de Rastreabilidade).`);
    }
  }

  const escalated = [...decisions.values()].filter((d) => d.decision === "ESCALATE");
  const proposeFixes = [...decisions.values()].filter((d) => d.decision === "PROPOSE FIX");
  const contested = [...decisions.values()].filter((d) => d.decision === "CONTEST");
  const declined = [...decisions.values()].filter((d) => d.decision === "DECLINE");
  const extraEscalation = hasUnresolvedEscalationText(escSec);

  if (extraEscalation && escalated.length === 0 && matrix.size > 0) {
    errors.push(
      "## Itens Escalados (ESCALATE) contém texto pendente, mas nenhum achado da matriz recebeu DECISION: ESCALATE.",
    );
  }

  if (errors.length > 0) {
    throw new Error(`Falha na reconciliação de egm-resolve:\n- ${errors.join("\n- ")}`);
  }

  // Retomada após bloqueio por ESCALATE com decisão humana em --feedback: encaminha para resolver reavaliar
  if ((escalated.length > 0 || extraEscalation) && resumeFeedback) {
    const ids = escalated.map((e) => e.id).join(", ") || "escalonamento registrado";
    const lines = [
      "## Decisão da Resolução",
      `- Retomada recebida com decisão humana para os itens escalados (${ids}).`,
      `- Resposta humana registrada: ${resumeFeedback}`,
      "- Roteamento determinístico: retornar para `resolver` para incorporar a decisão humana e reclassificar os itens escalados.",
      "",
      "## Alterações Aprovadas (PROPOSE FIX)",
      ...(proposeFixes.length > 0
        ? proposeFixes.map((p) => `- **${p.id}** [${p.severity}]: ${p.detail}`)
        : ["Nenhuma alteração pendente ainda; reclassifique os itens escalados com base na decisão humana."]),
      "",
      "## Documento Anterior Preservado",
      draft.trim() || "(rascunho anterior indisponível)",
      "",
      "VERDICT: reavaliar",
    ];
    console.log(lines.join("\n"));
  } else if (escalated.length > 0 || extraEscalation) {
    const ids = escalated.map((e) => e.id).join(", ") || "escalonamento registrado";
    const lines = [
      "## Decisão da Resolução",
      `- Total de achados reconciliados: ${matrix.size}`,
      `- ESCALATE: ${escalated.length} | PROPOSE FIX: ${proposeFixes.length} | CONTEST: ${contested.length} | DECLINE: ${declined.length}`,
      `- Roteamento determinístico: bloqueado por escalonamento externo (${ids}).`,
      "",
      "## Alterações Aprovadas (PROPOSE FIX)",
      ...(proposeFixes.length > 0
        ? proposeFixes.map((p) => `- **${p.id}** [${p.severity}]: ${p.detail}`)
        : ["Nenhum item PROPOSE FIX pendente antes do escalonamento."]),
      "",
      "## Documento Anterior Preservado",
      "(Preservado em `design_draft.md` no diretório de artefatos enquanto aguarda decisão externa.)",
      "",
      `MOTIVO: Itens ESCALATE aguardam decisão externa do autor (${ids}).`,
      "ACAO: Responda às decisões em ## Itens Escalados (ESCALATE) via devx resume --feedback para retomar.",
      "",
      "VERDICT: escalar",
    ];
    console.log(lines.join("\n"));
  } else if (proposeFixes.length > 0) {
    const headerLines = [
      "## Decisão da Resolução",
      `- Total de achados reconciliados: ${matrix.size}`,
      `- ESCALATE: 0 | PROPOSE FIX: ${proposeFixes.length} | CONTEST: ${contested.length} | DECLINE: ${declined.length}`,
      "- Roteamento determinístico: retornar para `rascunho` para aplicar os itens PROPOSE FIX aprovados.",
      "",
      "## Alterações Aprovadas (PROPOSE FIX)",
      ...proposeFixes.map((p) => `- **${p.id}** [${p.severity}]: ${p.detail}`),
      "",
      "## Documento Anterior Preservado",
    ];
    const draftBody = draft.trim() || "(rascunho anterior indisponível)";
    const fullText = [...headerLines, "Abaixo está o snapshot integral do `design_draft.md` anterior (preservado no retorno para `rascunho` mesmo sem `reuse_session`):", "", draftBody, "", "VERDICT: revisar"].join("\n");
    if (Buffer.byteLength(fullText, "utf8") <= 230 * 1024) {
      console.log(fullText);
    } else {
      const refPath = payload.artifactPaths?.design_draft ?? "design_draft.md";
      console.log(
        [
          ...headerLines,
          `O documento anterior excede o limite inline seguro (230 KiB); consulte-o diretamente em \`${refPath}\` sem perder os itens PROPOSE FIX listados acima.`,
          "",
          "VERDICT: revisar",
        ].join("\n"),
      );
    }
  } else {
    const lines = [
      "## Decisão da Resolução",
      `- Total de achados reconciliados: ${matrix.size}`,
      `- ESCALATE: 0 | PROPOSE FIX: 0 | CONTEST: ${contested.length} | DECLINE: ${declined.length}`,
      "- Roteamento determinístico: resolução aprovada sem pendências de escalonamento ou correção.",
      "",
      "## Alterações Aprovadas (PROPOSE FIX)",
      "Nenhuma.",
      "",
      "## Documento Anterior Preservado",
      "Sem retorno necessário — `design_draft.md` aprovado como versão final.",
      "",
      "VERDICT: aprovado",
    ];
    console.log(lines.join("\n"));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
