import { readFileSync } from "node:fs";
import {
  countSectionsByH2,
  escapeMarkdownCell,
  extractSectionByH2,
  parseLensFindingsStrict,
  readArtifactSafe,
  safeSliceUtf8,
} from "./_markdown.mjs";

const MAX_OUTPUT_BYTES = 240 * 1024;
const SEVERITY_ORDER = { Blocker: 0, Major: 1, Nit: 2 };

try {
  const payload = JSON.parse(readFileSync(0, "utf8").trim() || "{}");

  const lenses = [
    { key: "zoom_out_report", stage: 5, verdict: "corrigir_zoom_out", label: "Estágio 5 · Zoom Out (Arquiteto Cético)" },
    { key: "inventive_report", stage: 5, verdict: "corrigir_zoom_out", label: "Estágio 5 · Catalisador Inventivo (TRIZ)" },
    { key: "comprehension_report", stage: 6, verdict: "corrigir_compreensao", label: "Estágio 6 · Teste de Compreensão" },
    { key: "critic_design", stage: 7, verdict: "corrigir_critica", label: "Estágio 7 · Crítico de Design" },
    { key: "critic_structural", stage: 7, verdict: "corrigir_critica", label: "Estágio 7 · Validador Estrutural" },
    { key: "critic_style", stage: 7, verdict: "corrigir_critica", label: "Estágio 7 · Editor de Estilo" },
    { key: "intermediate_zoom_out", stage: 8, verdict: "corrigir_zoom_intermediario", label: "Estágio 8 · Zoom Out Intermediário", optional: true },
    { key: "readiness_plan", stage: 9, verdict: "corrigir_prontidao", label: "Estágio 9 · Prontidão de Implementação" },
    { key: "readiness_codebase", stage: 9, verdict: "corrigir_prontidao", label: "Estágio 9 · Detalhes do Codebase" },
    { key: "readiness_style", stage: 9, verdict: "corrigir_prontidao", label: "Estágio 9 · Estilo (Plano)" },
  ];

  const comprehension = readArtifactSafe(payload, "comprehension_report");
  const proposes = extractSectionByH2(comprehension, ["O que isto propõe", "What this proposes"]) || "(paráfrase ausente)";
  const existingSystem =
    extractSectionByH2(comprehension, [
      "Como o sistema atual funciona segundo este documento",
      "How the existing system works according to this document",
    ]) || "(paráfrase ausente)";

  const summaryRows = [];
  const appendixBlocks = [];
  const dedupeMap = new Map();
  const formatErrors = [];
  let totalBlocker = 0;
  let totalMajor = 0;
  let totalNit = 0;

  for (const lens of lenses) {
    const content = readArtifactSafe(payload, lens.key);
    if (!content.trim()) {
      if (!lens.optional) {
        formatErrors.push({
          stage: lens.stage,
          verdict: lens.verdict,
          label: lens.label,
          details: ["Artefato obrigatório da lente ausente ou vazio."],
        });
        summaryRows.push(`| ${lens.label} | 0 | 0 | 0 | ausente (erro) |`);
      }
      continue;
    }

    const achadosNames = ["Achados", "Achados de Compreensão", "Findings"];
    const sectionCount = countSectionsByH2(content, achadosNames);
    if (sectionCount > 1) {
      formatErrors.push({
        stage: lens.stage,
        verdict: lens.verdict,
        label: lens.label,
        details: [
          `Seção de achados duplicada (${sectionCount} ocorrências de \`## Achados\` / equivalentes). Consolide todos os achados em uma única seção \`## Achados\`.`,
        ],
      });
      summaryRows.push(`| ${lens.label} | 0 | 0 | 0 | seção duplicada |`);
      continue;
    }

    const findingsBody = extractSectionByH2(content, achadosNames);
    if (!findingsBody) {
      formatErrors.push({
        stage: lens.stage,
        verdict: lens.verdict,
        label: lens.label,
        details: ["Seção obrigatória `## Achados` ausente ou vazia."],
      });
      summaryRows.push(`| ${lens.label} | 0 | 0 | 0 | formato inválido |`);
      continue;
    }

    const strict = parseLensFindingsStrict(findingsBody);
    if (strict.malformedLines.length > 0 || strict.missingDeclaration) {
      const details = [];
      if (strict.missingDeclaration) {
        details.push("`## Achados` sem achados estruturados e sem declaração explícita de ausência.");
      }
      for (const bad of strict.malformedLines) {
        details.push(`Linha fora do contrato: ${bad}`);
      }
      formatErrors.push({
        stage: lens.stage,
        verdict: lens.verdict,
        label: lens.label,
        details,
      });
      summaryRows.push(`| ${lens.label} | 0 | 0 | 0 | formato inválido |`);
      continue;
    }

    let b = 0;
    let m = 0;
    let n = 0;

    for (const item of strict.findings) {
      if (item.severity === "Blocker") b += 1;
      else if (item.severity === "Major") m += 1;
      else if (item.severity === "Nit") n += 1;

      const dedupeKey = `${item.severity}|${item.scope.toLowerCase()}|${item.description.toLowerCase()}`;
      const existing = dedupeMap.get(dedupeKey);
      if (existing) {
        if (!existing.lenses.includes(lens.label)) existing.lenses.push(lens.label);
        if (lens.stage === 6) existing.isComprehension = true;
      } else {
        dedupeMap.set(dedupeKey, {
          severity: item.severity,
          scope: item.scope,
          description: item.description,
          lenses: [lens.label],
          stageOrder: lens.stage,
          isComprehension: lens.stage === 6,
        });
      }
    }

    totalBlocker += b;
    totalMajor += m;
    totalNit += n;
    const pathRef = payload.artifactPaths?.[lens.key] ?? lens.key;
    summaryRows.push(`| ${lens.label} | ${b} | ${m} | ${n} | \`${escapeMarkdownCell(pathRef)}\` |`);
    appendixBlocks.push({
      label: lens.label,
      pathRef,
      body: `### ${lens.label}\n\n${content.trim()}`,
    });
  }

  if (formatErrors.length > 0) {
    const firstError = formatErrors[0];
    const errorLines = formatErrors.flatMap((err) => [
      `### ${err.label}`,
      ...err.details.map((d) => `- ${d}`),
      "",
    ]);
    const report = [
      "# Relatório Consolidado de Revisão Goldfish (EGM) — Recusado por Formato",
      "",
      "## Verificação de Intenção (Intent Check)",
      "### O que isto propõe",
      proposes,
      "",
      "### Como o sistema atual funciona segundo este documento",
      existingSystem,
      "",
      "## Resumo de Severidade",
      "| Lente Goldfish | 🔴 Blocker | 🟡 Major | 🟢 Nit | Origem |",
      "| --- | ---: | ---: | ---: | --- |",
      ...summaryRows,
      "",
      "## Matriz de Rastreabilidade",
      "Consolidação recusada: uma ou mais lentes emitiram achados fora do formato obrigatório `- [Blocker|Major|Nit] (<seção/citação ou evidência não verificada>): <descrição>` ou omitiram declaração explícita de ausência.",
      "",
      "## Achados Consolidados por Lente",
      ...errorLines,
      `VERDICT: ${firstError.verdict}`,
    ].join("\n");
    process.stdout.write(report);
    process.exit(0);
  }

  const orderedFindings = [...dedupeMap.values()].sort((a, b) => {
    const sev = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sev !== 0) return sev;
    if (a.stageOrder !== b.stageOrder) return a.stageOrder - b.stageOrder;
    return a.scope.localeCompare(b.scope, "pt-BR");
  });

  const matrixRows = orderedFindings.map((item, idx) => {
    const id = `F-${String(idx + 1).padStart(3, "0")}`;
    return `| ${id} | ${item.severity} | ${escapeMarkdownCell(item.lenses.join("; "))} | ${escapeMarkdownCell(item.scope)} | ${escapeMarkdownCell(item.description)} |`;
  });

  const corePart = [
    "# Relatório Consolidado de Revisão Goldfish (EGM)",
    "",
    "## Verificação de Intenção (Intent Check)",
    "*(Paráfrase literal do Estágio 6 — compare com a intenção real; uma paráfrase incorreta é um achado.)*",
    "",
    "### O que isto propõe",
    proposes,
    "",
    "### Como o sistema atual funciona segundo este documento",
    existingSystem,
    "",
    "## Resumo de Severidade",
    "| Lente Goldfish | 🔴 Blocker | 🟡 Major | 🟢 Nit | Origem |",
    "| --- | ---: | ---: | ---: | --- |",
    ...summaryRows,
    `| **Total estruturado** | **${totalBlocker}** | **${totalMajor}** | **${totalNit}** | **${orderedFindings.length} únicos** |`,
    "",
    "## Matriz de Rastreabilidade",
    ...(matrixRows.length > 0
      ? [
          "| ID | Severidade | Lente | Escopo | Descrição |",
          "| --- | --- | --- | --- | --- |",
          ...matrixRows,
        ]
      : ["Nenhum achado estruturado registrado."]),
    "",
    "## Achados Consolidados por Lente",
  ].join("\n");

  const coreBytes = Buffer.byteLength(corePart, "utf8");
  if (coreBytes > MAX_OUTPUT_BYTES - 1024) {
    throw new Error(
      `Relatório consolidado excedeu o limite seguro (${coreBytes} bytes) antes mesmo dos anexos por lente; reduza o tamanho do rascunho ou divida o escopo em vez de truncar achados críticos.`,
    );
  }

  const verdictLine = "\n\nVERDICT: ok";
  const fullAppendix = appendixBlocks.map((b) => b.body).join("\n\n---\n\n") || "(nenhum achado registrado)";
  const combined = `${corePart}\n${fullAppendix}${verdictLine}`;
  if (Buffer.byteLength(combined, "utf8") <= MAX_OUTPUT_BYTES) {
    process.stdout.write(combined);
  } else {
    const budget = MAX_OUTPUT_BYTES - coreBytes - Buffer.byteLength(verdictLine, "utf8") - 256;
    const clipped = safeSliceUtf8(fullAppendix, Math.max(0, budget)).text;
    const refs = appendixBlocks.map((b) => `- ${b.label}: \`${b.pathRef}\``).join("\n");
    process.stdout.write(
      `${corePart}\n${clipped}\n\n### Referências integrais das lentes\n${refs}${verdictLine}`,
    );
  }
} catch (error) {
  console.error("Falha ao consolidar revisão Goldfish:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
