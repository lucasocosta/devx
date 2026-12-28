import { readFileSync } from "node:fs";
import {
  extractFencedBlocks,
  extractSectionByH2,
  listH2Headings,
  readArtifactSafe,
} from "./_markdown.mjs";

const REQUIRED_GROUPS = [
  { label: "Visão Geral / Overview", aliases: ["Visão Geral", "Overview"] },
  { label: "O Problema / The Problem", aliases: ["O Problema", "The Problem"] },
  { label: "Objetivos / Goals", aliases: ["Objetivos", "Goals"] },
  { label: "Não-Objetivos / Non-Goals", aliases: ["Não-Objetivos", "Non-Goals"] },
  {
    label: "Jornadas Críticas (CUJs) / Critical User Journeys",
    aliases: ["Jornadas Críticas (CUJs)", "Critical User Journeys", "Critical User Journeys (CUJs)"],
  },
  { label: "Plano Técnico / Technical Plan", aliases: ["Plano Técnico", "Technical Plan"] },
  { label: "Alternativas Consideradas / Alternatives Considered", aliases: ["Alternativas Consideradas", "Alternatives Considered"] },
  {
    label: "Plano Detalhado de Implementação / Detailed Implementation Plan",
    aliases: ["Plano Detalhado de Implementação", "Detailed Implementation Plan"],
  },
  { label: "Plano de Verificação / Verification Plan", aliases: ["Plano de Verificação", "Verification Plan"] },
];

const PRODUCTION_LANGS = new Set([
  "js",
  "javascript",
  "mjs",
  "cjs",
  "ts",
  "typescript",
  "tsx",
  "jsx",
  "py",
  "python",
  "go",
  "golang",
  "rs",
  "rust",
  "java",
  "kt",
  "kotlin",
  "cs",
  "csharp",
  "cpp",
  "cc",
  "cxx",
  "c",
  "rb",
  "ruby",
  "php",
  "swift",
  "scala",
]);

try {
  const payload = JSON.parse(readFileSync(0, "utf8").trim() || "{}");
  const mode = process.argv[2];

  if (mode === "draft") {
    const draft = readArtifactSafe(payload, "design_draft") || payload.output || "";
    const headings = new Set(listH2Headings(draft).map((h) => h.toLowerCase()));
    const missing = REQUIRED_GROUPS.filter((g) => !g.aliases.some((alias) => headings.has(alias.toLowerCase())));
    if (missing.length > 0) {
      throw new Error(
        `Estrutura EGM incompleta em design_draft.md. Seções obrigatórias ausentes: ${missing.map((m) => m.label).join(", ")}.`,
      );
    }

    const alt = extractSectionByH2(draft, ["Alternativas Consideradas", "Alternatives Considered"]);
    if (alt.length < 30 || !/(?:rejeitad|rejected|descartad|trade-?off|motivo|rationale|porque|because)/i.test(alt)) {
      throw new Error(
        "Regra das Alternativas: ## Alternativas Consideradas precisa documentar ao menos uma alternativa viável rejeitada com justificativa técnica concreta (ex.: Rejeitada pelo autor: ...).",
      );
    }

    const implPlan = extractSectionByH2(draft, [
      "Plano Detalhado de Implementação",
      "Detailed Implementation Plan",
    ]);
    if (!/\b(?:Create|Modify|Delete)\b/.test(implPlan)) {
      throw new Error(
        "Regra de Decisão Zero: ## Plano Detalhado de Implementação precisa listar arquivos alvo com marcação explícita `Create`, `Modify` ou `Delete`.",
      );
    }

    // Guarda sem código de produção (cobre ``` e ~~~ e CRLF)
    for (const block of extractFencedBlocks(draft)) {
      if (!PRODUCTION_LANGS.has(block.lang)) continue;
      const lineCount = block.body.split("\n").filter((l) => l.trim()).length;
      if (lineCount > 45) {
        throw new Error(
          `Guarda EGM sem código de produção: bloco \`${block.lang}\` com ${lineCount} linhas em design_draft.md. Reduza a assinaturas, contratos ou pseudocódigo enxuto.`,
        );
      }
    }

    console.log("Rascunho EGM conferido.");
  } else if (mode === "comprehension") {
    const comp = readArtifactSafe(payload, "comprehension_report") || payload.output || "";
    const proposes = extractSectionByH2(comp, ["O que isto propõe", "What this proposes"]);
    const existing = extractSectionByH2(comp, [
      "Como o sistema atual funciona segundo este documento",
      "How the existing system works according to this document",
    ]);
    if (proposes.length < 25 || existing.length < 25) {
      throw new Error(
        "Estágio 6 (Compreensão): as seções obrigatórias de paráfrase (## O que isto propõe e ## Como o sistema atual funciona segundo este documento) precisam conter paráfrases substanciais (2-5 frases).",
      );
    }
    console.log("Paráfrase do Estágio 6 conferida.");
  } else {
    throw new Error(`Modo desconhecido em checar-egm.mjs: "${mode}".`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
