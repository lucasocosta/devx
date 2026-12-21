import { readFile, realpath } from "node:fs/promises";
import path from "node:path";

const data = JSON.parse(
  await new Promise((resolve, reject) => {
    let text = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (text += chunk));
    process.stdin.on("end", () => resolve(text));
    process.stdin.on("error", reject);
  }),
);

function visible(text, checklist = false) {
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
    if (checklist) {
      lines.push(line.trim());
      continue;
    }
    if (/^(?: {4}| {0,3}\t)/.test(line)) continue;
    let clean = line.trim().replace(/^[-*]\s+/, "").trim();
    while (/^(\*\*|__)(.+)\1$/.test(clean)) clean = clean.slice(2, -2).trim();
    lines.push(clean.replace(/^(\*\*|__)([a-zA-Z][a-zA-Z0-9_-]*:)\1/, "$2"));
  }
  return lines.join("\n");
}

async function artifact(key, optional = false) {
  const inline = data.artifacts?.[key];
  if (typeof inline === "string") {
    if (!inline.trim()) throw Error("Artefato vazio: " + key);
    return inline;
  }
  const file = data.artifactPaths?.[key];
  if (!file) {
    if (optional) return "";
    throw new Error(`Artefato obrigatório ausente: ${key}`);
  }
  if (typeof file !== "string" || path.isAbsolute(file) || /(^|[\\/])\.\.([\\/]|$)/.test(file)) {
    throw new Error("Caminho de artefato inválido");
  }
  const root = await realpath(process.cwd());
  const resolved = await realpath(path.resolve(root, file));
  const relative = path.relative(root, resolved);
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error("Artefato fora do projeto");
  }
  const text = await readFile(resolved, "utf8");
  if (!text.trim()) throw new Error(`Artefato vazio: ${key}`);
  return text;
}

function assertVerdict(text, allowed, label) {
  const matches = [...visible(text).matchAll(/^(?:\*\*|__)?VERDICT(?:\*\*|__)?[ \t]*:[ \t]*(?:\*\*|__)?([a-z0-9_-]+)(?:\*\*|__)?$/gim)];
  const last = matches.at(-1)?.[1]?.toLowerCase();
  if (!last || !allowed.includes(last)) {
    throw new Error(`${label} bloqueado (veredito obtido: "${last ?? "ausente"}", esperado: ${allowed.join(", ")}).`);
  }
}

function assertStatusPass(text, label) {
  const matches = [...visible(text).matchAll(/^(?:\*\*|__)?STATUS(?:\*\*|__)?[ \t]*:[ \t]*(?:\*\*|__)?(PASS|FAIL)(?:\*\*|__)?(?:[ \t]*(?:[-–—:(].*)?)?$/gim)];
  const last = matches.at(-1)?.[1]?.toUpperCase();
  if (last !== "PASS") {
    throw new Error(`${label} não comprova STATUS: PASS.`);
  }
}

function validateChecklist(rawChecklist) {
  const body = visible(rawChecklist, true);
  const items = new Map();
  const waived = new Set();
  for (const line of body.split("\n")) {
    if (/^[-*+]\s*\[/.test(line)) {
      const item = line.match(/^-\s+\[([ xX])\]\s+(CHK(?:00[1-9]|0[1-3]\d|040))\b\s+\S/);
      if (!item) throw Error("Item malformado ou sem ID CHK001..CHK040 e descrição.");
      const [, mark, id] = item;
      if (items.has(id)) throw Error("Checklist contém ID duplicado: " + id);
      items.set(id, mark);
    } else if (/^WAIVER\b/i.test(line)) {
      const waiver = line.match(/^WAIVER:\s*(CHK\d{3})\s*\|\s*([^|\s].*)$/);
      if (!waiver || waived.has(waiver[1])) throw Error("WAIVER inválido ou duplicado.");
      waived.add(waiver[1]);
    }
  }
  if (!items.size) throw Error("Checklist sem itens.");
  for (const id of waived) {
    if (items.get(id) !== " ") throw Error("WAIVER sem item pendente correspondente: " + id);
  }
  const blocked = [...items.keys()].filter(id => items.get(id) === " " && !waived.has(id));
  if (blocked.length > 0) {
    throw new Error(
      `Checklist pendente: ${blocked.join(", ")}. Avalie cada item ou registre WAIVER: CHKxxx | justificativa antes de implementar.`,
    );
  }
}

try {
  const mode = process.argv[2];
  if (mode === "preflight") {
    assertVerdict(await artifact("plan"), ["pass"], "Plano");
    const checklist = await artifact("checklist", true);
    if (checklist) validateChecklist(checklist);
    const analysis = await artifact("analysis", true);
    if (analysis) assertVerdict(analysis, ["pass"], "Análise");
  } else if (mode === "tests") {
    assertStatusPass(await artifact("test_report"), "Verificação");
  } else if (mode === "verdict") {
    const v = typeof data.verdict === "string" ? data.verdict.toLowerCase() : "";
    if (data.output !== undefined) assertVerdict(data.output, [v], "Convergência");
    if (!["convergido", "reverificar", "remediar", "escalonar"].includes(v)) {
      throw new Error(`Convergência sem veredito válido (obtido: "${v || "ausente"}").`);
    }
  } else {
    throw new Error("Modo de checagem desconhecido");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
