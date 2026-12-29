import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  escapeMarkdownInline,
  git,
  inspectGitWorkTree,
  isBaseTreeEmptyStrict,
  loadLoopState,
  optionalGit,
  parseBaseHeadStrict,
  readArtifact,
  safeSliceUtf8,
  safeWorkspacePath,
  saveLoopState,
  stripFencesAndQuotes,
  validateGreenfieldBaselineStrict,
} from "./_common.mjs";
import { checkWorkspaceLimits } from "./guarda-limites.mjs";

const ALLOWED_ORDER_BINS = new Set([
  "node",
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "vitest",
  "jest",
  "pytest",
  "python",
  "python3",
  "go",
  "cargo",
  "mvn",
  "gradle",
  "dotnet",
  "rspec",
  "phpunit",
  process.execPath,
]);

function resolveNpmOrNpxArgv(bin, args) {
  if (process.platform === "win32") {
    const cliName = bin === "npx" ? "npx-cli.js" : "npm-cli.js";
    const candidates = [
      join(dirname(process.execPath), "node_modules", "npm", "bin", cliName),
      process.env.APPDATA ? join(process.env.APPDATA, "npm", "node_modules", "npm", "bin", cliName) : "",
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return [process.execPath, candidate, ...args];
      }
    }
    return [bin === "npx" ? "npx.cmd" : "npm.cmd", ...args];
  }
  return [bin, ...args];
}

function canonicalizeScriptsMap(scripts) {
  if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return null;
  const entries = Object.entries(scripts)
    .filter(([, v]) => typeof v === "string")
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
}

function readBasePackageScripts(baseHead, prefix = "") {
  if (!baseHead || baseHead === "NONE" || baseHead === "UNBORN") return null;
  const pkgGitPath = prefix ? `${prefix.replace(/\/+$/, "")}/package.json` : "package.json";
  // cat-file -t usa sempre o caminho relativo à raiz do repositório (funciona igualmente em subpastas)
  if (optionalGit("cat-file", "-t", `${baseHead}:${pkgGitPath}`) !== "blob") return null;
  const pkg = JSON.parse(git("show", `${baseHead}:${pkgGitPath}`));
  const testScript = typeof pkg?.scripts?.test === "string" ? pkg.scripts.test.trim() : "";
  if (!testScript || /no test specified/i.test(testScript)) return null;
  return {
    testScript,
    scriptsFingerprint: canonicalizeScriptsMap(pkg.scripts),
  };
}

function readCurrentPackageScripts() {
  const pkgPath = resolve("package.json");
  if (!existsSync(pkgPath)) return null;
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const testScript = typeof pkg?.scripts?.test === "string" ? pkg.scripts.test.trim() : "";
  return {
    testScript: testScript || null,
    scriptsFingerprint: canonicalizeScriptsMap(pkg?.scripts),
  };
}

function hasTrustedUnmodifiedNpmTestScript(baseHead, prefix = "") {
  const baseInfo = readBasePackageScripts(baseHead, prefix);
  if (!baseInfo) return { usable: false, modified: false };
  const currentInfo = readCurrentPackageScripts();
  if (!currentInfo || currentInfo.scriptsFingerprint !== baseInfo.scriptsFingerprint) {
    return {
      usable: false,
      modified: true,
      baseScript: baseInfo.testScript,
      currentScript: currentInfo?.testScript ?? "(alterado/removido)",
    };
  }
  return { usable: true, modified: false, baseScript: baseInfo.testScript };
}

const RUNNER_PRESETS = {
  "node-test": (testFile, baseHead, prefix, { needTest = true, needSuite = true } = {}) => {
    let suiteArgv = null;
    if (needSuite) {
      const npmCheck = hasTrustedUnmodifiedNpmTestScript(baseHead, prefix);
      if (npmCheck.modified) {
        throw new Error(
          `package.json scripts (incluindo test/auxiliares/hooks) foi alterado em relação à base (${npmCheck.baseScript} -> ${npmCheck.currentScript}). Não altere scripts de teste sem aprovação explícita em SUITE_CMD no pedido.`,
        );
      }
      suiteArgv = npmCheck.usable
        ? resolveNpmOrNpxArgv("npm", ["test"])
        : [process.execPath, "--test", "--test-reporter=tap"];
    }
    return {
      testArgv: needTest ? [process.execPath, "--test", "--test-reporter=tap", testFile] : null,
      suiteArgv,
    };
  },
  "python-unittest": (testFile) => {
    const py = process.platform === "win32" ? "python" : "python3";
    return {
      testArgv: [py, "-m", "unittest", testFile],
      suiteArgv: existsSync(resolve("tests")) ? [py, "-m", "unittest", "discover", "-s", "tests", "-q"] : null,
    };
  },
  pytest: (testFile) => ({
    testArgv: ["pytest", "-q", testFile],
    suiteArgv: ["pytest", "-q"],
  }),
  vitest: (testFile) => ({
    testArgv: resolveNpmOrNpxArgv("npx", ["vitest", "run", testFile]),
    suiteArgv: resolveNpmOrNpxArgv("npx", ["vitest", "run"]),
  }),
  "npm-test": (testFile, baseHead, prefix, { needTest = true, needSuite = true } = {}) => {
    let npmCheck = { usable: false, modified: false };
    if (needTest || needSuite) {
      npmCheck = hasTrustedUnmodifiedNpmTestScript(baseHead, prefix);
      if (npmCheck.modified) {
        throw new Error(
          `package.json scripts (incluindo test/auxiliares/hooks) foi alterado em relação à base (${npmCheck.baseScript} -> ${npmCheck.currentScript}). Não altere scripts de teste sem aprovação explícita em SUITE_CMD no pedido.`,
        );
      }
    }
    return {
      testArgv: needTest
        ? npmCheck.usable
          ? resolveNpmOrNpxArgv("npm", ["test", "--", testFile])
          : [process.execPath, "--test", "--test-reporter=tap", testFile]
        : null,
      suiteArgv: needSuite
        ? npmCheck.usable
          ? resolveNpmOrNpxArgv("npm", ["test"])
          : [process.execPath, "--test", "--test-reporter=tap"]
        : null,
    };
  },
};

function extractSingleMarker(text, name) {
  const clean = stripFencesAndQuotes(text);
  const re = new RegExp(`^[-*\\t ]*(?:\\*\\*|__)?${name}(?:\\*\\*|__)?[ \\t]*:[ \\t]*([^\\r\\n]*)$`, "gim");
  const values = [];
  for (const m of clean.matchAll(re)) {
    const val = m[1].trim().replace(/^`(.+)`$/, "$1").trim();
    if (val) values.push(val);
  }
  const unique = [...new Set(values)];
  if (unique.length > 1) {
    throw new Error(`Marcador ${name} duplicado com valores conflitantes (${unique.join(" vs ")}). Declare exatamente um.`);
  }
  return unique[0] ?? "";
}

function splitTrustedCommand(cmdLine) {
  const tokens = [];
  let cur = "";
  let quote = null;
  let hasToken = false;
  for (let i = 0; i < cmdLine.length; i++) {
    const ch = cmdLine[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
    } else if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(cur);
        cur = "";
        hasToken = false;
      }
    } else if (/[;|&<>`$\\]/.test(ch)) {
      throw new Error(`Metacaractere de shell não permitido em comando de prova: "${ch}"`);
    } else {
      cur += ch;
      hasToken = true;
    }
  }
  if (quote) throw new Error("Aspas não fechadas no comando de prova.");
  if (hasToken) tokens.push(cur);
  if (tokens.length === 0 || !tokens[0]) throw new Error("Comando de prova vazio.");
  if (tokens[0] !== process.execPath && /[\\/]/.test(tokens[0])) {
    throw new Error(`Executável com caminho arbitrário não permitido em comando de prova: "${tokens[0]}". Use apenas o nome do binário permitido ou factory/prove.json na base.`);
  }
  if (!ALLOWED_ORDER_BINS.has(tokens[0])) {
    throw new Error(`Executável não permitido em comando de prova: "${tokens[0]}". Use um executor de testes confiável ou factory/prove.json na base.`);
  }
  // Recusa flags de avaliação inline em interpretadores (-e, -c, --eval, -r, --require, --import)
  if (["node", "python", "python3", process.execPath].includes(tokens[0])) {
    if (tokens.some((t) => ["-e", "--eval", "-p", "--print", "-c", "-r", "--require", "--import"].includes(t))) {
      throw new Error(`Flag de execução arbitrária proibida no comando de prova: ${tokens.join(" ")}`);
    }
  }
  if (tokens[0] === "npm" || tokens[0] === "npx") {
    return resolveNpmOrNpxArgv(tokens[0], tokens.slice(1));
  }
  return tokens;
}

function loadProvePolicyFromBase(baseHead) {
  for (const candidate of ["factory/prove.json", ".factory-prove.json"]) {
    const existsInBase =
      optionalGit("cat-file", "-e", `${baseHead}:${candidate}`) === "" &&
      Boolean(optionalGit("ls-tree", "--name-only", baseHead, "--", candidate));
    if (!existsInBase) continue;

    const raw = git("show", `${baseHead}:${candidate}`);
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(`Política de prova inválida (JSON corrompido) em ${baseHead.slice(0, 8)}:${candidate}.`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`Política de prova inválida em ${candidate}.`);
    }
    return { source: `git show ${baseHead.slice(0, 8)}:${candidate}`, policy: parsed };
  }
  return null;
}

function resolveTrustedCommands(baseHead, testFileRel, orderText, implText, prefix = "", { pedidoHumanApproved = false } = {}) {
  const basePolicy = loadProvePolicyFromBase(baseHead);
  if (basePolicy) {
    const p = basePolicy.policy;
    if (!Array.isArray(p.test_argv) || !p.test_argv.length || !p.test_argv.every((x) => typeof x === "string")) {
      throw new Error(`Política ${basePolicy.source} exige test_argv (array de strings).`);
    }
    if (!Array.isArray(p.suite_argv) || !p.suite_argv.length || !p.suite_argv.every((x) => typeof x === "string")) {
      throw new Error(`Política ${basePolicy.source} exige suite_argv (array de strings).`);
    }
    const testArgv = p.test_argv.map((arg) => (arg === "{{test_file}}" ? testFileRel : arg));
    if (!testArgv.includes(testFileRel)) testArgv.push(testFileRel);
    return { testArgv, suiteArgv: p.suite_argv, source: basePolicy.source };
  }

  // Ordem de confiança: pedido aprovado interativamente pelo humano > preset seguro inferido.
  // NUNCA aceita TEST_CMD/SUITE_CMD arbitrários de implementation.md, nem de order.md sem aprovação humana verificável!
  const orderTestCmd = extractSingleMarker(orderText, "TEST_CMD");
  const orderSuiteCmd = extractSingleMarker(orderText, "SUITE_CMD");
  if ((orderTestCmd || orderSuiteCmd) && !pedidoHumanApproved) {
    throw new Error(
      "TEST_CMD/SUITE_CMD em order.md exigem aprovação humana interativa na etapa pedido nesta execução (não aceita -y/autoApprove, skip, pré-carga ou retomada sem reconfirmar pedido). Reconfirme pedido interativamente ou versione os comandos em factory/prove.json na BASE_HEAD.",
    );
  }
  const presetName = (extractSingleMarker(orderText, "RUNNER") || extractSingleMarker(implText, "RUNNER")).toLowerCase();

  let testArgv = orderTestCmd ? splitTrustedCommand(orderTestCmd) : null;
  let suiteArgv = orderSuiteCmd ? splitTrustedCommand(orderSuiteCmd) : null;

  if (testArgv && !testArgv.some((arg) => arg === testFileRel || arg.endsWith(`/${testFileRel}`))) {
    throw new Error(`TEST_CMD aprovado no pedido deve referenciar explicitamente TEST_FILE (${testFileRel}).`);
  }

  if (presetName) {
    if (!Object.hasOwn(RUNNER_PRESETS, presetName)) {
      throw new Error(`RUNNER desconhecido "${presetName}". Permitidos: ${Object.keys(RUNNER_PRESETS).join(", ")}.`);
    }
    const preset = RUNNER_PRESETS[presetName](testFileRel, baseHead, prefix, {
      needTest: !testArgv,
      needSuite: !suiteArgv,
    });
    testArgv ??= preset.testArgv;
    suiteArgv ??= preset.suiteArgv;
  }

  if (!testArgv) {
    if (/\.(?:mjs|js|cjs)$/i.test(testFileRel)) {
      testArgv = [process.execPath, "--test", "--test-reporter=tap", testFileRel];
    } else if (/\.py$/i.test(testFileRel)) {
      testArgv = [process.platform === "win32" ? "python" : "python3", "-m", "unittest", testFileRel];
    }
  }
  if (!suiteArgv) {
    const npmCheck = hasTrustedUnmodifiedNpmTestScript(baseHead, prefix);
    if (npmCheck.modified) {
      throw new Error(
        `package.json scripts (incluindo test/auxiliares/hooks) foi alterado em relação à base (${npmCheck.baseScript} -> ${npmCheck.currentScript}). Não altere scripts de teste sem aprovação explícita em SUITE_CMD no pedido.`,
      );
    }
    if (npmCheck.usable) {
      suiteArgv = resolveNpmOrNpxArgv("npm", ["test"]);
    } else if (/\.(?:mjs|js|cjs)$/i.test(testFileRel)) {
      suiteArgv = [process.execPath, "--test", "--test-reporter=tap"];
    } else if (existsSync(resolve("tests")) && /\.py$/i.test(testFileRel)) {
      suiteArgv = [process.platform === "win32" ? "python" : "python3", "-m", "unittest", "discover", "-s", "tests", "-q"];
    }
  }

  return { testArgv, suiteArgv, source: orderTestCmd || orderSuiteCmd ? "pedido aprovado (order.md)" : "preset seguro" };
}

function runCommand(argv, cwd) {
  const [bin, ...args] = argv;
  const res = spawnSync(bin, args, {
    cwd,
    shell: false,
    encoding: "utf8",
    timeout: 85_000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, CI: "1", GIT_TERMINAL_PROMPT: "0" },
  });
  const combined = [res.stdout ?? "", res.stderr ?? ""].filter(Boolean).join("\n").trim();
  const timedOut = res.error?.code === "ETIMEDOUT";
  const spawnFailed = Boolean(res.error && !timedOut);
  const exitCode = res.error ? 127 : (res.status ?? 1);
  return {
    exitCode,
    signal: res.signal ?? null,
    timedOut,
    spawnFailed,
    output: res.error ? `${res.error.message}\n${combined}`.trim() : combined,
  };
}

function parseNodeTestCounts(out) {
  // Suporta tanto TAP (# tests N / # pass N / # fail N / # skipped N / # todo N) quanto spec (ℹ tests N ...)
  const num = (label) => {
    const matches = [...out.matchAll(new RegExp(`^[#ℹ]\\s*${label}\\s+(\\d+)\\b`, "gm"))];
    return matches.length > 0 ? Number.parseInt(matches.at(-1)[1], 10) : null;
  };
  const tests = num("tests");
  const pass = num("pass");
  const fail = num("fail");
  const skipped = num("skipped");
  const todo = num("todo");
  if (tests === null && pass === null && fail === null) return null;
  return { tests, pass, fail, skipped: skipped ?? 0, todo: todo ?? 0 };
}

function isSyntheticFileLabel(label, testFileRel, cwd) {
  const cleaned = label.trim().replace(/\\/g, "/");
  if (!cleaned) return true;
  if (testFileRel) {
    const normRel = testFileRel.replace(/\\/g, "/");
    const normAbs = resolve(cwd, testFileRel).replace(/\\/g, "/");
    if (
      cleaned === normRel ||
      cleaned === normAbs ||
      cleaned.endsWith(`/${normRel}`)
    ) {
      return true;
    }
  }
  // Em descoberta de suíte, Node 22 emite o próprio caminho do arquivo vazio como "ok N - <arquivo.test.mjs>"
  if (/\.(?:mjs|js|cjs|ts|mts|cts)$/i.test(cleaned)) {
    const candidate = resolve(cwd, cleaned);
    if (existsSync(candidate) && lstatSync(candidate).isFile()) return true;
  }
  return false;
}

function countRealTapPassCases(out, testFileRel, cwd) {
  const lines = out.replace(/\r\n/g, "\n").split("\n");
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)ok\s+\d+\s*-\s*(.+)$/);
    if (!m) continue;
    const rawLabel = m[2].trim();
    if (/#\s*(?:SKIP|TODO)\b/i.test(rawLabel)) continue;
    // Inspeciona bloco YAML imediato (--- ... ...) para ignorar sumários de suite
    let isSuite = false;
    let j = i + 1;
    if (j < lines.length && /^\s*---\s*$/.test(lines[j])) {
      j += 1;
      while (j < lines.length && !/^\s*\.\.\.\s*$/.test(lines[j])) {
        if (/^\s*type:\s*['"]?suite['"]?\s*$/i.test(lines[j])) isSuite = true;
        j += 1;
      }
    }
    if (isSuite) continue;
    if (isSyntheticFileLabel(rawLabel, testFileRel, cwd)) continue;
    count += 1;
  }
  return count;
}

function detectPositiveTestPass(out, testFileRel, cwd) {
  const isTap = /^TAP version 13$/m.test(out) || /^\s*ok\s+\d+\s*-\s*/m.test(out);
  if (isTap) {
    return { recognized: true, passed: countRealTapPassCases(out, testFileRel, cwd), runner: "tap" };
  }
  // Node spec reporter (ex.: npm test rodando "node --test" sem --test-reporter=tap)
  const nodeCounts = parseNodeTestCounts(out);
  if (nodeCounts !== null) {
    const checkMarks = [...out.matchAll(/^\s*[✔✓]\s+(.+?)(?:\s+\(\d+(?:\.\d+)?m?s\))?\s*$/gm)]
      .map((m) => m[1].trim())
      .filter((label) => !isSyntheticFileLabel(label, testFileRel, cwd));
    if (checkMarks.length > 0) {
      return { recognized: true, passed: checkMarks.length, runner: "node-spec" };
    }
    // Se houve sinais ✔ mas todos eram nomes sintéticos de arquivo vazio, 0 casos reais
    if (/^\s*[✔✓]\s+/m.test(out)) {
      return { recognized: true, passed: 0, runner: "node-spec" };
    }
    return { recognized: true, passed: nodeCounts.pass ?? 0, runner: "node-spec" };
  }
  // Python unittest: desconta skipped, expected failures e unexpected successes
  const pyRan = out.match(/^Ran\s+(\d+)\s+tests?\b/m);
  if (pyRan) {
    const total = Number.parseInt(pyRan[1], 10);
    const okLine = /^OK(?:\s|$)/m.test(out);
    if (!okLine) return { recognized: true, passed: 0, runner: "unittest" };
    const skipMatch = out.match(/\bskipped=(\d+)\b/i);
    const expFailMatch = out.match(/\bexpected failures=(\d+)\b/i);
    const unexpPassMatch = out.match(/\bunexpected successes=(\d+)\b/i);
    const nonPassing =
      (skipMatch ? Number.parseInt(skipMatch[1], 10) : 0) +
      (expFailMatch ? Number.parseInt(expFailMatch[1], 10) : 0) +
      (unexpPassMatch ? Number.parseInt(unexpPassMatch[1], 10) : 0);
    return { recognized: true, passed: Math.max(0, total - nonPassing), runner: "unittest" };
  }
  // Pytest / Vitest / Jest
  const passedMatch = out.match(/\b(\d+)\s+passed\b/i);
  if (passedMatch) {
    return { recognized: true, passed: Number.parseInt(passedMatch[1], 10), runner: "generic" };
  }
  // Go test
  const goPasses = [...out.matchAll(/^---\s+PASS:\s+/gm)];
  if (goPasses.length > 0) {
    return { recognized: true, passed: goPasses.length, runner: "go" };
  }
  // Cargo test
  const cargoMatch = out.match(/test result:\s*ok\.\s*(\d+)\s+passed/i);
  if (cargoMatch) {
    return { recognized: true, passed: Number.parseInt(cargoMatch[1], 10), runner: "cargo" };
  }
  return { recognized: false, passed: 0, runner: "unknown" };
}

// unittest também conta asserções de fixtures como failures. Cada FAIL precisa
// passar pelo corpo indicado no cabeçalho, inclusive em subTest e falhas mistas.
// Isso cobre aliases de setUp e callbacks de addCleanup sem nome especial.
function hasOnlyUnittestBodyFailures(out) {
  const summary = out.match(/^FAILED\s*\(([^)]+)\)/m)?.[1] ?? "";
  const count = Number(summary.match(/(?:^|,\s*)failures=(\d+)\b/)?.[1]);
  if (!count || /(?:errors|unexpected successes)=[1-9]/.test(summary)) return false;
  const failures = out.split(/^FAIL: /m).slice(1);
  return failures.length === count && failures.every((failure) => {
    const method = failure.match(/^([^\s(]+)/)?.[1];
    const frames = failure.matchAll(/^\s*File "[^\r\n]+", line \d+, in (\S+)\s*$/gm);
    return Array.from(frames).some((frame) => frame[1] === method);
  });
}

function analyzeTestExecution(res, phase, { testFileRel = "", cwd = process.cwd(), unittest = false } = {}) {
  if (res.timedOut) return { ok: false, infraError: `Tempo limite excedido (${phase}).` };
  if (res.spawnFailed || res.exitCode === 127) return { ok: false, infraError: `Falha ao iniciar executor (${phase}): ${lastLines(res.output, 5)}` };
  if (res.signal) return { ok: false, infraError: `Processo encerrado por sinal ${res.signal} (${phase}).` };

  const out = stripVTControlCharacters(res.output);
  const nodeCounts = parseNodeTestCounts(out);

  // Detecta ausência de dependências / erro de sintaxe / módulo inexistente / ENOENT / FileNotFoundError / falha em setUp/tearDown na base (falso vermelho!)
  const infraBeforeFailure =
    /(?:ERR_MODULE_NOT_FOUND|Cannot find module|Cannot find package|ModuleNotFoundError|ImportError|SyntaxError:|ENOENT:\s*no such file or directory|FileNotFoundError:|IsADirectoryError:|PermissionError:)/i.test(out) ||
    /^(?:ERROR: |[ \t]*File "[^\r\n]+", line \d+, in )(?:async)?(?:setUp|tearDown)(?:Class|Module)?\b/m.test(out);
  if (phase === "before" && res.exitCode !== 0 && infraBeforeFailure) {
    return {
      ok: false,
      infraError:
        "O teste falhou na base por erro de sintaxe, preparação (setUp), fixture ou módulo/dependência ausente (não por falha funcional da asserção). Garanta que o teste de prova seja autossuficiente ou use apenas APIs e fixtures já existentes na base.",
    };
  }

  // Detecta 0 testes executados
  const nodeZero = nodeCounts !== null && nodeCounts.tests === 0;
  const pyZero = /^Ran\s+0\s+tests\b/m.test(out);
  const pytestZero = /collected\s+0\s+items|no\s+tests\s+ran/i.test(out);
  if (nodeZero || pyZero || pytestZero) {
    return { ok: false, infraError: `Nenhum teste foi executado (${phase}). Um arquivo sem testes não prova nada.` };
  }

  if (phase === "before") {
    if (res.exitCode === 0) return { ok: false, reason: "REFUSED: test passes without your change" };
    if (nodeCounts !== null && nodeCounts.fail === 0) {
      return {
        ok: false,
        infraError:
          "O arquivo de teste encerrou com erro na base sem registrar falha de caso de teste (# fail 0). Corrija erros de inicialização/setup fora das asserções.",
      };
    }
    const isUnittestOutput = /^Ran\s+[1-9]\d*\s+tests?\s+in\b/m.test(out) && /^FAILED\s*\(/m.test(out);
    if ((unittest && !isUnittestOutput) || (isUnittestOutput && !hasOnlyUnittestBodyFailures(out))) {
      return {
        ok: false,
        infraError:
          "O unittest não comprovou falha limpa de asserção no corpo de cada teste. Confira o traceback e corrija erros de preparação, fixtures ou limpeza.",
      };
    }
    return { ok: true };
  }

  // phase === "after" ou "suite"
  if (res.exitCode !== 0) {
    return {
      ok: false,
      reason: phase === "suite" ? "REFUSED: you broke another test" : "REFUSED: test still fails",
    };
  }
  const nodeZeroPass = nodeCounts !== null && (nodeCounts.pass === 0 || (nodeCounts.pass !== null && nodeCounts.pass < 1));
  // Para unittest, detectPositiveTestPass desconta os skips do total.
  // "OK (skipped=1)" também ocorre quando outros casos passaram.
  const pytestSkippedAll = /\b\d+\s+skipped\b/i.test(out) && !/\b[1-9]\d*\s+passed\b/i.test(out);
  if (nodeZeroPass || pytestSkippedAll) {
    return {
      ok: false,
      infraError: `Nenhum caso de teste passou de verdade em ${phase} (pass=0 ou todos os testes foram pulados com skip/todo).`,
    };
  }

  const positive = detectPositiveTestPass(out, phase === "after" ? testFileRel : "", cwd);
  if (!positive.recognized) {
    return {
      ok: false,
      infraError: `A saída do executor em ${phase} não comprova nenhum caso de teste real executado (use um executor reconhecido como node:test/TAP, unittest, pytest, vitest, jest, go ou cargo).`,
    };
  }
  if (positive.passed < 1) {
    return {
      ok: false,
      infraError: `Nenhum caso de teste real (test/it) passou em ${phase} (arquivo vazio ou sem asserções executadas).`,
    };
  }
  return { ok: true };
}

function lastLines(text, maxLines = 20, maxBytes = 4000) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const tail = lines.slice(-maxLines).join("\n");
  return safeSliceUtf8(tail, maxBytes, "").text;
}

function failureSignature(reason, detail) {
  const normalized = `${reason}\n${lastLines(detail, 12, 1200)}`
    .replace(/\bduration_ms\s*[:=]?\s*\d+(?:\.\d+)?/gi, "duration_ms <time>")
    .replace(/\(\d+(?:\.\d+)?\s*m?s\)/gi, "(<time>)")
    .replace(/\b\d+(?:\.\d+)?\s*m?s\b/gi, "<time>")
    .replace(/\/(?:tmp|var\/folders)[^\s"')]+devx-factory-prove-[^\s"')]+/g, "<tmp>")
    .replace(/\bpid\s*[:=]?\s*\d+/gi, "pid <pid>")
    .trim();
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

function emitReport({ statusLine, beforeSummary, afterSummary, suiteSummary, reason, detail, verdict, motivo, acao }) {
  const parts = [
    "## Resultado da Prova",
    statusLine,
    "## Antes (BASE_HEAD)",
    beforeSummary || "(não executado)",
    "## Depois (HEAD)",
    afterSummary || "(não executado)",
    "## Suíte Completa",
    suiteSummary || "(não executada)",
  ];
  if (reason) {
    parts.push(
      "## Recusa (últimas 20 linhas)",
      `Recusa: ${reason}`,
      detail ? "```text\n" + lastLines(detail, 20) + "\n```" : "(sem saída)",
    );
  }
  if (motivo) parts.push(`MOTIVO: ${motivo}`);
  if (acao) parts.push(`ACAO: ${acao}`);
  parts.push("", `VERDICT: ${verdict}`);
  const output = parts.join("\n\n");
  if (Buffer.byteLength(output, "utf8") >= 256 * 1024 - 1) {
    throw new Error("Relatório de prova excedeu o limite de 256 KiB.");
  }
  console.log(output);
}

try {
  const payload = JSON.parse(readFileSync(0, "utf8").trim() || "{}");
  const baselineText = readArtifact(payload, "baseline", { required: true });
  const orderText = readArtifact(payload, "order", { required: true });
  const implText = readArtifact(payload, "implementation", { required: true });
  const { stateRel, state } = loadLoopState(payload.artifactsDir);
  state.proofRounds = (state.proofRounds ?? 0) + 1;

  const baseHead = parseBaseHeadStrict(baselineText);
  if (!baseHead || baseHead === "NONE" || baseHead === "UNBORN" || optionalGit("cat-file", "-t", baseHead) !== "commit") {
    saveLoopState(stateRel, state);
    emitReport({
      statusLine: "REFUSED: git base commit required",
      beforeSummary: "Repositório sem commit base Git válido (BASE_HEAD indisponível).",
      afterSummary: "Não executado.",
      suiteSummary: "Não executada.",
      verdict: "travado",
      motivo: "A prova vermelho-antes/verde-depois exige repositório Git com commit base (BASE_HEAD).",
      acao: "Inicialize o repositório Git com um commit base e execute o workflow novamente.",
    });
    process.exit(0);
  }

  const preViolations = checkWorkspaceLimits(baseHead);
  if (preViolations.length > 0) {
    saveLoopState(stateRel, state);
    emitReport({
      statusLine: "REFUSED: protected paths modified",
      beforeSummary: "Não executado (guarda de limites violada).",
      afterSummary: "Não executado.",
      suiteSummary: "Não executada.",
      reason: "REFUSED: protected paths modified",
      detail: preViolations.join("\n"),
      verdict: "falhou",
    });
    process.exit(0);
  }

  const refuseWithBrake = (reason, detail, beforeSummary, afterSummary, suiteSummary) => {
    const sig = failureSignature(reason, detail);
    const repeated = state.seenProofFailures.includes(sig);
    state.seenProofFailures.push(sig);
    saveLoopState(stateRel, state);
    emitReport({
      statusLine: reason,
      beforeSummary,
      afterSummary,
      suiteSummary,
      reason,
      detail,
      verdict: repeated ? "travado" : "falhou",
      ...(repeated
        ? {
            motivo: `Mesmo problema repetido duas vezes (freio da fábrica): ${reason}.`,
            acao: "Pare o loop, revise o pedido/prova e comece em uma cópia limpa.",
          }
        : {}),
    });
  };

  const testFileRaw = extractSingleMarker(orderText, "TEST_FILE") || extractSingleMarker(implText, "TEST_FILE");
  if (!testFileRaw) {
    refuseWithBrake(
      "REFUSED: missing TEST_FILE marker",
      'Declare "TEST_FILE: <caminho/relativo>" na seção "## Teste de Prova" de implementation.md.',
      "Não executado (TEST_FILE ausente).",
      "Não executado.",
      "Não executada.",
    );
    process.exit(0);
  }

  const { abs: testFileAbs, rel: testFileRel } = safeWorkspacePath(testFileRaw, "TEST_FILE", { mustExist: false });
  if (!existsSync(testFileAbs) || !lstatSync(testFileAbs).isFile()) {
    refuseWithBrake(
      `REFUSED: TEST_FILE not found (${escapeMarkdownInline(testFileRel)})`,
      `Crie o arquivo de teste "${testFileRel}" antes de prosseguir.`,
      `Arquivo de teste não encontrado: ${escapeMarkdownInline(testFileRel)}`,
      "Não executado.",
      "Não executada.",
    );
    process.exit(0);
  }

  const gitState = inspectGitWorkTree();
  if (gitState.kind !== "git") {
    saveLoopState(stateRel, state);
    emitReport({
      statusLine: "REFUSED: git repository required",
      beforeSummary: "Repositório Git indisponível.",
      afterSummary: "Não executado.",
      suiteSummary: "Não executada.",
      verdict: "travado",
      motivo: "A prova exige um repositório Git válido com commit base (BASE_HEAD).",
      acao: "Inicialize ou restaure o repositório Git e execute novamente.",
    });
    process.exit(0);
  }

  const pedidoDecision = payload.stageDecisions?.pedido;
  const pedidoHumanApproved = Boolean(
    pedidoDecision &&
      pedidoDecision.status === "passed" &&
      pedidoDecision.gateAction === "approve" &&
      pedidoDecision.autoApproved === false,
  );

  let resolved;
  try {
    resolved = resolveTrustedCommands(baseHead, testFileRel, orderText, implText, gitState.prefix, {
      pedidoHumanApproved,
    });
  } catch (err) {
    saveLoopState(stateRel, state);
    emitReport({
      statusLine: "REFUSED: untrusted or invalid test command",
      beforeSummary: err instanceof Error ? err.message : String(err),
      afterSummary: "Não executado.",
      suiteSummary: "Não executada.",
      verdict: "travado",
      motivo: err instanceof Error ? err.message : String(err),
      acao: "Aprove TEST_CMD/SUITE_CMD no pedido (order.md) ou configure factory/prove.json na base.",
    });
    process.exit(0);
  }

  const { testArgv, suiteArgv, source: cmdSource } = resolved;
  if (!testArgv || !suiteArgv) {
    saveLoopState(stateRel, state);
    emitReport({
      statusLine: "REFUSED: missing trusted TEST_CMD or SUITE_CMD",
      beforeSummary: `Não foi possível resolver executor confiável de teste e suíte completa para "${escapeMarkdownInline(testFileRel)}".`,
      afterSummary: "Não executado.",
      suiteSummary: "Não executada.",
      verdict: "travado",
      motivo: `Falta suíte confiável (SUITE_CMD) ou executor (TEST_CMD) para "${testFileRel}".`,
      acao: "Declare TEST_CMD e SUITE_CMD no pedido (order.md) ou configure factory/prove.json na base.",
    });
    process.exit(0);
  }

  const baseTreeEmpty = isBaseTreeEmptyStrict(baseHead);
  const currentHead = git("rev-parse", "--verify", "HEAD").trim();
  const greenfieldCheck = baseTreeEmpty ? validateGreenfieldBaselineStrict(baselineText) : { ok: true };
  if (baseTreeEmpty && (gitState.prefix || currentHead !== baseHead || !greenfieldCheck.ok)) {
    saveLoopState(stateRel, state);
    emitReport({
      statusLine: "REFUSED: invalid greenfield base",
      beforeSummary: `BASE_HEAD=${baseHead.slice(0, 8)} possui árvore vazia, mas ${gitState.prefix ? `a execução está em subpasta (${gitState.prefix})` : !greenfieldCheck.ok ? `baseline inválida para greenfield (${greenfieldCheck.reason})` : `HEAD atual (${currentHead.slice(0, 8)}) diverge da baseline vazia`}.`,
      afterSummary: "Não executado.",
      suiteSummary: "Não executada.",
      verdict: "travado",
      motivo: "Modo greenfield (árvore vazia) só é permitido na raiz de uma pasta vazia com baseline íntegra cujo HEAD atual coincide com o commit base vazio.",
      acao: "Faça commit dos arquivos/índice pré-existentes e recapture a baseline na raiz (`devx resume <runId> --from-stage capturar-baseline`).",
    });
    process.exit(0);
  }

  const greenfield = baseTreeEmpty;
  let beforeSummary;
  let afterRes;

  if (greenfield) {
    beforeSummary = `Modo greenfield (árvore vazia em \`${baseHead.slice(0, 8)}\`): prova vermelho-antes dispensada; exigida prova funcional verde no HEAD (\`pass >= 1\`) + suíte completa.`;
    afterRes = runCommand(testArgv, process.cwd());
  } else {
    const oldDir = mkdtempSync(join(tmpdir(), "devx-factory-prove-"));
    const oldWorkDir = gitState.prefix ? join(oldDir, gitState.prefix) : oldDir;
    let beforeRes;
    let cleanupError = "";
    try {
      git("worktree", "add", "-q", "--detach", oldDir, baseHead);
      // Valida destino na worktree temporária para não seguir symlinks do commit base
      mkdirSync(oldWorkDir, { recursive: true });
      const { abs: destAbs } = safeWorkspacePath(testFileRel, "destino TEST_FILE na base", {
        rootDir: oldWorkDir,
        mustExist: false,
      });
      mkdirSync(dirname(destAbs), { recursive: true });
      copyFileSync(testFileAbs, destAbs);

      beforeRes = runCommand(testArgv, oldWorkDir);
      afterRes = runCommand(testArgv, process.cwd());
    } finally {
      try {
        git("worktree", "remove", "--force", oldDir);
      } catch (err) {
        cleanupError = err instanceof Error ? err.message : String(err);
      }
      rmSync(oldDir, { recursive: true, force: true });
    }

    if (cleanupError) {
      saveLoopState(stateRel, state);
      emitReport({
        statusLine: "REFUSED: failed to clean temporary worktree",
        beforeSummary: cleanupError,
        afterSummary: "Não validado.",
        suiteSummary: "Não executada.",
        verdict: "travado",
        motivo: `Falha ao limpar worktree temporária da prova: ${cleanupError}`,
        acao: "Execute `git worktree prune` e tente novamente.",
      });
      process.exit(0);
    }

    beforeSummary = `Origem: ${cmdSource} · Comando: \`${testArgv.join(" ")}\` em \`${baseHead.slice(0, 8)}\` · exit=${beforeRes.exitCode}\n\`\`\`text\n${lastLines(beforeRes.output, 20) || "(sem saída)"}\n\`\`\``;
    const beforeCheck = analyzeTestExecution(beforeRes, "before", {
      testFileRel,
      cwd: oldWorkDir,
      unittest: testArgv[1] === "-m" && testArgv[2] === "unittest",
    });
    if (!beforeCheck.ok) {
      const afterSummaryEarly = `Comando: \`${testArgv.join(" ")}\` no código atual · exit=${afterRes.exitCode}\n\`\`\`text\n${lastLines(afterRes.output, 20) || "(sem saída)"}\n\`\`\``;
      refuseWithBrake(
        beforeCheck.reason || `REFUSED: invalid base failure — ${beforeCheck.infraError}`,
        beforeRes.output || beforeCheck.infraError,
        beforeSummary,
        afterSummaryEarly,
        "Não executada (porta 1 recusou).",
      );
      process.exit(0);
    }
  }

  const afterSummary = `Origem: ${cmdSource} · Comando: \`${testArgv.join(" ")}\` no código atual · exit=${afterRes.exitCode}\n\`\`\`text\n${lastLines(afterRes.output, 20) || "(sem saída)"}\n\`\`\``;

  const afterCheck = analyzeTestExecution(afterRes, "after", { testFileRel, cwd: process.cwd() });
  if (!afterCheck.ok) {
    refuseWithBrake(
      afterCheck.reason || `REFUSED: invalid test execution on HEAD — ${afterCheck.infraError}`,
      afterRes.output || afterCheck.infraError,
      beforeSummary,
      afterSummary,
      "Não executada (porta 2 recusou).",
    );
    process.exit(0);
  }

  const suiteRes = runCommand(suiteArgv, process.cwd());
  const suiteSummary = `Comando: \`${suiteArgv.join(" ")}\` · exit=${suiteRes.exitCode}\n\`\`\`text\n${lastLines(suiteRes.output, 20) || "(sem saída)"}\n\`\`\``;
  const suiteCheck = analyzeTestExecution(suiteRes, "suite", { cwd: process.cwd() });
  if (!suiteCheck.ok) {
    refuseWithBrake(
      suiteCheck.reason || `REFUSED: invalid suite execution — ${suiteCheck.infraError}`,
      suiteRes.output || suiteCheck.infraError,
      beforeSummary,
      afterSummary,
      suiteSummary,
    );
    process.exit(0);
  }

  // Revalida limites após a suíte (garante que os testes não adulteraram caminhos protegidos)
  const postViolations = checkWorkspaceLimits(baseHead);
  if (postViolations.length > 0) {
    refuseWithBrake(
      "REFUSED: protected paths modified during proof",
      postViolations.join("\n"),
      beforeSummary,
      afterSummary,
      suiteSummary,
    );
    process.exit(0);
  }

  saveLoopState(stateRel, state);
  emitReport({
    statusLine: greenfield
      ? `PROVED: greenfield (green after + full suite, rodada ${state.proofRounds})`
      : `PROVED: red before, green after (rodada ${state.proofRounds})`,
    beforeSummary,
    afterSummary,
    suiteSummary,
    verdict: "provado",
  });
} catch (error) {
  console.error("Falha ao executar prova:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
