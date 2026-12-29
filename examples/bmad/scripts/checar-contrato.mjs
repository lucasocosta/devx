import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

async function safeProjectPath(relPath, label) {
  if (typeof relPath !== "string" || !relPath || path.isAbsolute(relPath) || relPath.includes("\\") || relPath.split("/").includes("..")) {
    throw new Error(`Caminho inválido ou ausente: ${label}`);
  }
  const root = await realpath(process.cwd());
  const abs = path.resolve(root, relPath);
  const rel = path.relative(root, abs);
  if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`Artefato fora do projeto: ${label}`);
  }
  return { root, abs };
}

async function content(data, key) {
  if (typeof data.artifacts?.[key] === "string" && data.artifacts[key].trim()) return data.artifacts[key];
  const file = data.artifactPaths?.[key];
  const { abs } = await safeProjectPath(file, key);
  const resolved = await realpath(abs);
  const root = await realpath(process.cwd());
  const relative = path.relative(root, resolved);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
    throw new Error("Artefato fora do projeto");
  return readFile(resolved, "utf8");
}

function visible(text) {
  let fence;
  const lines = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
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

async function intentGapCandidatePaths(data) {
  const dirs = [];
  const addDir = (d) => {
    if (typeof d !== "string") return;
    const norm = d.replace(/\\/g, "/").replace(/\/+$/, "");
    if (!norm || norm === "." || dirs.includes(norm)) return;
    dirs.push(norm);
  };
  addDir(data.artifactsDir);
  for (const p of Object.values(data.artifactPaths ?? {})) {
    if (typeof p === "string" && p.includes("/")) {
      addDir(path.posix.dirname(p.replace(/\\/g, "/")));
    }
  }
  const resolved = [];
  for (const dir of dirs) {
    try {
      const { abs } = await safeProjectPath(`${dir}/intent-gap.json`, "intent-gap.json");
      if (!resolved.includes(abs)) resolved.push(abs);
    } catch {
      // ignora caminhos inválidos
    }
  }
  return resolved;
}

async function loadIntentGap(data) {
  const paths = await intentGapCandidatePaths(data);
  const primary = paths[0] ?? null;
  let fallback = null;
  for (const abs of paths) {
    if (!existsSync(abs)) continue;
    try {
      const parsed = JSON.parse(await readFile(abs, "utf8"));
      if (parsed && typeof parsed === "object") {
        if (parsed.pending) return { paths, primary, found: abs, state: parsed };
        fallback ??= { paths, primary, found: abs, state: parsed };
      }
    } catch {
      return { paths, primary, found: abs, state: { pending: true, corrupted: true, keep: [] } };
    }
  }
  return fallback ?? { paths, primary, found: null, state: null };
}

function countEffectiveUserInputs(userInputs) {
  if (!Array.isArray(userInputs)) return 0;
  return userInputs.filter((u) => {
    if (!u || typeof u !== "object") return false;
    if (u.deferred === true || u.cancelled === true) return false;
    const action = typeof u.action === "string" ? u.action.toLowerCase() : "";
    if (action === "defer" || action === "cancel" || action === "cancelled" || action === "skip") return false;
    return typeof u.answer === "string" && u.answer.trim().length > 0;
  }).length;
}

async function saveIntentGap(paths, state) {
  const targets = Array.isArray(paths) ? paths : paths ? [paths] : [];
  for (const abs of targets) {
    if (!abs) continue;
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, JSON.stringify(state, null, 2) + "\n", "utf8");
  }
}

function extractKeepItems(text) {
  const clean = visible(text);
  const items = [];
  for (const line of clean.split("\n")) {
    const m = line.match(/^KEEP\s*:\s*(.+)$/i);
    if (m && m[1].trim()) items.push(m[1].trim());
  }
  return [...new Set(items)];
}

function extractNewHumanFeedback(rawFeedback, state) {
  let remaining = String(rawFeedback ?? "").replace(/\r\n/g, "\n").trim();
  if (!remaining) return "";
  if (typeof state?.jumpOutput === "string" && state.jumpOutput.trim()) {
    remaining = remaining.replaceAll(state.jumpOutput.replace(/\r\n/g, "\n").trim(), "");
  }
  const keptLines = [];
  for (const line of remaining.split("\n")) {
    const s = line.trim();
    if (!s) continue;
    if (/^A etapa "[^"]+" (?:retornou o veredito|falhou)/i.test(s)) continue;
    if (/^Hook (?:before|after) "[^"]+" falhou/i.test(s)) continue;
    if (/intent_gap pendente exige/i.test(s)) continue;
    if (/^O desenvolvedor solicitou ajustes\.?$/i.test(s)) continue;
    keptLines.push(s);
  }
  return keptLines.join("\n").trim();
}

try {
  process.stdin.setEncoding("utf8");
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  const data = JSON.parse(raw);
  const mode = process.argv[2];

  if (mode === "pre-plan") {
    const { paths, found, state } = await loadIntentGap(data);
    if (state?.pending) {
      const humanFb = extractNewHumanFeedback(data.feedback, state);
      if (humanFb) {
        state.humanFeedbackProvided = true;
        state.lastHumanFeedback = humanFb;
        await saveIntentGap(found ? [found, ...paths] : paths, state);
      }
    }
  } else if (mode === "plan") {
    const planRaw = await content(data, "plan");
    const text = visible(planRaw.replace(/<!--[\s\S]*?(?:-->|$)/g, ""));
    if (
      (text.match(/^PRONTO:[ \t]*SIM[ \t]*$/gm) ?? []).length !== 1 ||
      (text.match(/^PENDENCIAS:[ \t]*0[ \t]*$/gm) ?? []).length !== 1 ||
      /^PRONTO:[ \t]*NAO[ \t]*$/m.test(text) ||
      /^PENDENCIAS:[ \t]*[1-9]/m.test(text)
    ) {
      throw new Error("Plano bloqueado: resolva as pendências no plano (PRONTO: SIM e PENDENCIAS: 0) antes de implementar.");
    }

    const { paths, found, state } = await loadIntentGap(data);
    if (state?.pending) {
      if (state.corrupted) {
        throw new Error("Estado de intent_gap corrompido: replaneje em planejar com decisão humana explícita.");
      }
      const planDec = data.stageDecisions?.planejar;
      const planHumanApproved = Boolean(
        planDec &&
          planDec.status === "passed" &&
          planDec.gateAction === "approve" &&
          planDec.autoApproved === false,
      );
      if (!planHumanApproved) {
        throw new Error(
          "intent_gap pendente exige aprovação humana interativa em planejar (não aceita aprovação automática/-y ou pulo).",
        );
      }
      const userInputsCount = countEffectiveUserInputs(data.userInputs);
      const hadNewUserInput = userInputsCount > (Number(state.userInputsBefore) || 0);
      const hadHumanDecision = Boolean(state.humanFeedbackProvided || hadNewUserInput);
      if (!hadHumanDecision) {
        throw new Error(
          "intent_gap pendente exige decisão humana explícita (resposta via ask_user, revisão no gate ou --feedback na retomada em planejar) antes de reimplementar.",
        );
      }
      const missingKeep = (Array.isArray(state.keep) ? state.keep : []).filter((k) => !planRaw.includes(k));
      if (missingKeep.length > 0) {
        throw new Error(
          `Plano revisado após intent_gap omitiu instrução(ões) KEEP obrigatória(s): ${missingKeep.join("; ")}.`,
        );
      }
      state.pending = false;
      state.resolvedAt = new Date().toISOString();
      await saveIntentGap(found ? [found, ...paths] : paths, state);
    }
  } else if (mode === "tests") {
    const testText = visible(await content(data, "test_report"));
    const lastStatus = [...testText.matchAll(/^(?:\*\*|__)?STATUS(?:\*\*|__)?[ \t]*:[ \t]*(?:\*\*|__)?(PASS|FAIL)(?:\*\*|__)?(?:[ \t]*(?:[-–—:(].*)?)?$/gim)].at(-1);
    if (!lastStatus || lastStatus[1].toUpperCase() !== "PASS") {
      throw new Error("test_report não comprova STATUS: PASS; corrija e verifique antes da entrega.");
    }
  } else if (mode === "pre-review") {
    const { state } = await loadIntentGap(data);
    if (state?.pending) {
      throw new Error(
        "Há intent_gap pendente sem replanejamento humano aprovado em planejar. Retome a partir de planejar (`--from-stage planejar --feedback \"<decisão>\"`) antes de revisar novamente.",
      );
    }
  } else if (mode === "review") {
    const allowed = new Set(["pass", "reverificar", "patch", "bad_plan", "intent_gap", "defer"]);
    const verdict = typeof data.verdict === "string" ? data.verdict.toLowerCase() : "";
    const last = [...visible(data.output ?? "").matchAll(/^(?:\*\*|__)?VERDICT(?:\*\*|__)?[ \t]*:[ \t]*(?:\*\*|__)?([a-z0-9_-]+)(?:\*\*|__)?$/gim)].at(-1);
    if (!allowed.has(verdict) || (data.output !== undefined && last?.[1].toLowerCase() !== verdict)) {
      throw new Error(`Veredito de triagem inválido ou ausente ("${verdict || "nenhum"}").`);
    }
    if (verdict === "intent_gap") {
      const paths = await intentGapCandidatePaths(data);
      const keep = extractKeepItems(data.output ?? "");
      const motivoMatch = visible(data.output ?? "").match(/^MOTIVO\s*:\s*(.+)$/im);
      await saveIntentGap(paths, {
        pending: true,
        reason: motivoMatch?.[1]?.trim() || "Lacuna de intenção reportada na triagem.",
        keep,
        jumpOutput: String(data.output ?? "").replace(/\r\n/g, "\n").trim(),
        replanStartAttempt: Number(data.stageDecisions?.planejar?.attempt) || 1,
        userInputsBefore: countEffectiveUserInputs(data.userInputs),
        humanFeedbackProvided: false,
      });
    }
  } else {
    throw new Error("Modo desconhecido");
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
