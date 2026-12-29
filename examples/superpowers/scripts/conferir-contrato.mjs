import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

function visible(text) {
  let fence;
  const lines = [];
  for (const line of text.split(/\r?\n/)) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (marker && !fence) {
      fence = marker[1];
      continue;
    }
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (/^\s*>/.test(line)) continue;
    if (/^(?: {4}| {0,3}\t)/.test(line)) continue;
    let clean = line.trim().replace(/^[-*]\s+/, "").trim();
    while (/^(\*\*|__)(.+)\1$/.test(clean)) clean = clean.slice(2, -2).trim();
    lines.push(clean.replace(/^(\*\*|__)([a-zA-Z][a-zA-Z0-9_-]*:)\1/, "$2"));
  }
  return lines.join("\n");
}

function readArtifact(payload, key) {
  const inline = payload.artifacts?.[key];
  if (typeof inline === "string" && inline.trim()) return inline;
  const name = payload.artifactPaths?.[key];
  if (typeof name !== "string" || !name || isAbsolute(name) || name.includes("\\") || name.includes(":"))
    throw new Error(`Artefato ${key}: caminho relativo obrigatório.`);
  if (name.split("/").some((part) => part === ".." || part === "." || !part))
    throw new Error(`Artefato ${key}: caminho inválido.`);
  const root = realpathSync(process.cwd());
  const target = realpathSync(resolve(root, name));
  const rel = relative(root, target);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error(`Artefato ${key}: caminho fora do projeto.`);
  return readFileSync(target, "utf8");
}

function extractH2(text, title) {
  const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  const target = title.trim().toLowerCase();
  let inside = false;
  const out = [];
  for (const line of lines) {
    const m = line.match(/^##\s+(.+?)\s*$/);
    if (m) {
      if (inside) break;
      if (m[1].trim().toLowerCase() === target) inside = true;
      continue;
    }
    if (inside) out.push(line);
  }
  return out.join("\n").trim();
}

const NONE_BODY_RE =
  /^(?:[-*]\s+)?(?:\*\*)?(?:nenhum|nenhuma|nada|none|n\/a|\(nenhum\)|sem\s+(?:itens?|pendências?|decisões?|exclusões?))\.?(?:\*\*)?$/i;

const STOP_WORDS = new Set([
  "para", "como", "mais", "sem", "com", "dos", "das", "nos", "nas", "pelo", "pela", "fora",
  "plano", "spec", "desenho", "item", "itens", "motivo", "decisao", "decisoes", "custo",
  "risco", "impacto", "consequencia", "aceito", "aceita", "mantido", "mantida", "errada",
  "errado", "deixado", "deixada", "julgamento", "revisao", "entrega", "nesta", "neste",
  "sobre", "entre", "quando", "caso", "pode", "podem", "nao", "uma", "por",
]);

function normalizeTokens(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
}

function extractExclusionId(line) {
  const m = line.match(/\bFJ-0*([1-9]\d*)\b/i);
  return m ? `FJ-${Number(m[1])}` : null;
}

function hasDecisionAndCost(line) {
  const norm = String(line ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  const costLabelRe = /(?:custo(?:\s+se\s+errad[ao])?|risco|consequencia|impacto|efeito)\s*:/i;
  const costMatch = norm.match(costLabelRe);
  if (!costMatch || costMatch.index === undefined) return false;
  const afterCost = norm.slice(costMatch.index + costMatch[0].length).replace(/[·|;.,:\-—\s]+/g, " ").trim();
  if (!/[a-z0-9]{2,}/.test(afterCost)) return false;

  const beforeCost = norm.slice(0, costMatch.index);
  const decLabelMatch = beforeCost.match(/\bdecis(?:ao|oes)\s*:/i);
  if (decLabelMatch && decLabelMatch.index !== undefined) {
    const afterDec = beforeCost
      .slice(decLabelMatch.index + decLabelMatch[0].length)
      .replace(/[·|;.,:\-—\s]+/g, " ")
      .trim();
    return /[a-z0-9]{2,}/.test(afterDec);
  }

  return /\b(?:aceit[ao]|mantid[ao]|descartad[ao]|reclassific|corrig|adiad[ao]|fora\s+de\s+escopo|escopo\s+futuro)\b/.test(
    beforeCost,
  );
}

function verifyExclusionsRuled(reviewText, deliveryText) {
  const declinedBody = extractH2(reviewText, "Fora do julgamento");
  const declinedLines = declinedBody
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => Boolean(l) && !/^###/.test(l) && !NONE_BODY_RE.test(l));
  if (declinedLines.length === 0) return;

  const decisionsBody = extractH2(deliveryText, "Decisões e pendências");
  const decisionLines = decisionsBody
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => Boolean(l) && !/^###/.test(l) && !NONE_BODY_RE.test(l));

  if (decisionLines.length === 0) {
    throw new Error(
      "A revisão listou itens em `## Fora do julgamento`, mas `## Decisões e pendências` não registrou decisão nem custo para cada exclusão.",
    );
  }

  // Rejeita IDs FJ-n duplicados nas decisões
  const seenDecisionIds = new Map();
  for (const line of decisionLines) {
    const id = extractExclusionId(line);
    if (id) {
      seenDecisionIds.set(id, (seenDecisionIds.get(id) ?? 0) + 1);
      if (seenDecisionIds.get(id) > 1) {
        throw new Error(`Decisão duplicada em \`## Decisões e pendências\` para a exclusão ${id}.`);
      }
    }
  }

  const usedDecisionIdx = new Set();
  const missing = [];
  for (let i = 0; i < declinedLines.length; i++) {
    const exclLine = declinedLines[i];
    const expectedId = extractExclusionId(exclLine) ?? `FJ-${i + 1}`;
    const exclTokens = [...new Set(normalizeTokens(exclLine))];

    let matchedIdx = -1;
    // 1. Correspondência explícita por ID FJ-n
    for (let j = 0; j < decisionLines.length; j++) {
      if (usedDecisionIdx.has(j)) continue;
      if (extractExclusionId(decisionLines[j]) === expectedId) {
        matchedIdx = j;
        break;
      }
    }
    // 2. Fallback por tokens significativos da exclusão (quando o revisor não colocou ID FJ-n)
    if (matchedIdx < 0 && !extractExclusionId(exclLine) && exclTokens.length > 0) {
      const minOverlap = exclTokens.length >= 2 ? 2 : 1;
      for (let j = 0; j < decisionLines.length; j++) {
        if (usedDecisionIdx.has(j)) continue;
        if (extractExclusionId(decisionLines[j])) continue;
        const decTokens = new Set(normalizeTokens(decisionLines[j]));
        const overlap = exclTokens.filter((t) => decTokens.has(t)).length;
        if (overlap >= minOverlap) {
          matchedIdx = j;
          break;
        }
      }
    }

    if (matchedIdx < 0) {
      missing.push(`${expectedId} ("${exclLine.slice(0, 80)}") — sem decisão correspondente`);
      continue;
    }
    usedDecisionIdx.add(matchedIdx);
    if (!hasDecisionAndCost(decisionLines[matchedIdx])) {
      missing.push(`${expectedId} ("${exclLine.slice(0, 80)}") — faltou explicitar decisão E custo se errada`);
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `Exclusões de \`## Fora do julgamento\` sem decisão completa (decisão + custo se errada) em \`## Decisões e pendências\`: ${missing.join("; ")}.`,
    );
  }
}

try {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  const mode = process.argv[2];
  if (mode === "candidate") {
    const draft = readArtifact(payload, "rascunho");
    if (Buffer.byteLength(draft) >= 256 * 1024 - 1) throw Error("Reduza o desenho antes da aprovação.");
    process.stdout.write(draft);
  } else if (mode === "design") {
    const spec = visible(readArtifact(payload, "spec"));
    if (!/^DECISOES:[ \t]*FECHADAS[ \t]*$/m.test(spec) || /^DECISOES:[ \t]*ABERTAS[ \t]*$/m.test(spec)) {
      throw new Error("Desenho tem decisões abertas: resolva as pendências e regenere com DECISOES: FECHADAS.");
    }
  } else if (mode === "delivery" || mode === "tests") {
    const testText = visible(readArtifact(payload, "test_report"));
    const lastStatus = [...testText.matchAll(/^(?:\*\*|__)?STATUS(?:\*\*|__)?[ \t]*:[ \t]*(?:\*\*|__)?(PASS|FAIL)(?:\*\*|__)?(?:[ \t]*(?:[-–—:(].*)?)?$/gim)].at(-1);
    if (!lastStatus || lastStatus[1].toUpperCase() !== "PASS") {
      throw new Error("test_report não comprova STATUS: PASS; corrija e verifique antes da entrega.");
    }
  } else if (mode === "exclusions") {
    let reviewText = "";
    if (payload.artifacts?.review || payload.artifactPaths?.review) {
      reviewText = readArtifact(payload, "review");
    } else if (typeof payload.artifactsDir === "string" && payload.artifactsDir.trim()) {
      reviewText = readArtifact(
        { artifactPaths: { review: `${payload.artifactsDir.replace(/\/+$/, "")}/review.md` } },
        "review",
      );
    }
    const deliveryText = typeof payload.output === "string" && payload.output.trim()
      ? payload.output
      : readArtifact(payload, "delivery");
    verifyExclusionsRuled(reviewText, deliveryText);
  } else {
    throw new Error("Modo desconhecido.");
  }
  if (mode === "delivery") {
    const reviewText = visible(readArtifact(payload, "review"));
    const lastVerdict = [...reviewText.matchAll(/^(?:\*\*|__)?VERDICT(?:\*\*|__)?[ \t]*:[ \t]*(?:\*\*|__)?([a-z0-9_-]+)(?:\*\*|__)?$/gim)].at(-1);
    if (!lastVerdict || !["pass", "decidir"].includes(lastVerdict[1].toLowerCase())) {
      throw new Error("review não comprova aprovação (VERDICT: pass ou decidir aprovado); corrija antes da entrega.");
    }
  }
  if (mode !== "candidate") console.log("Contrato conferido.");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
