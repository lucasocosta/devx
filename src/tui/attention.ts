import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

export const TERMINAL_BELL = "\x07";

export type TerminalTaskbarState = "clear" | "error" | "indeterminate" | "paused";

const TASKBAR_STATE_OSC: Record<TerminalTaskbarState, string> = {
  clear: "\x1b]9;4;0;0\x07",
  error: "\x1b]9;4;2;100\x07",
  indeterminate: "\x1b]9;4;3;0\x07",
  paused: "\x1b]9;4;4;100\x07",
};

const WINDOWS_FLASH_CSHARP = `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class DevxWinFlash {
  [StructLayout(LayoutKind.Sequential)]
  private struct FLASHWINFO {
    public uint cbSize;
    public IntPtr hwnd;
    public uint dwFlags;
    public uint uCount;
    public uint dwTimeout;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
  private struct PROCESSENTRY32 {
    public uint dwSize;
    public uint cntUsage;
    public uint th32ProcessID;
    public IntPtr th32DefaultHeapID;
    public uint th32ModuleID;
    public uint cntThreads;
    public uint th32ParentProcessID;
    public int pcPriClassBase;
    public uint dwFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
    public string szExeFile;
  }

  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool FlashWindowEx(ref FLASHWINFO pwfi);

  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  private static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);

  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool IsWindowVisible(IntPtr hwnd);

  [DllImport("kernel32.dll")]
  private static extern IntPtr GetConsoleWindow();

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Auto)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool Process32First(IntPtr hSnapshot, ref PROCESSENTRY32 lppe);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Auto)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool Process32Next(IntPtr hSnapshot, ref PROCESSENTRY32 lppe);

  [DllImport("kernel32.dll", SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool CloseHandle(IntPtr hObject);

  private static IntPtr FindHostWindow(int startPid) {
    var parentMap = new Dictionary<int, int>();
    IntPtr snap = CreateToolhelp32Snapshot(2, 0);
    if (snap != IntPtr.Zero && snap.ToInt64() != -1) {
      try {
        var pe = new PROCESSENTRY32();
        pe.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
        if (Process32First(snap, ref pe)) {
          do {
            parentMap[(int)pe.th32ProcessID] = (int)pe.th32ParentProcessID;
          } while (Process32Next(snap, ref pe));
        }
      } finally {
        CloseHandle(snap);
      }
    }
    int cur = startPid;
    var visited = new HashSet<int>();
    for (int depth = 0; depth < 12 && cur > 0 && visited.Add(cur); depth++) {
      try {
        using (var p = Process.GetProcessById(cur)) {
          IntPtr h = p.MainWindowHandle;
          if (h != IntPtr.Zero && IsWindowVisible(h)) return h;
        }
      } catch {}
      int next;
      if (!parentMap.TryGetValue(cur, out next)) break;
      cur = next;
    }
    IntPtr cw = GetConsoleWindow();
    if (cw != IntPtr.Zero) {
      IntPtr root = GetAncestor(cw, 3);
      if (root != IntPtr.Zero && IsWindowVisible(root)) return root;
      if (IsWindowVisible(cw)) return cw;
    }
    return IntPtr.Zero;
  }

  public static void SetFlash(int pid, bool active) {
    IntPtr hwnd = FindHostWindow(pid);
    if (hwnd == IntPtr.Zero) return;
    if (active && hwnd == GetForegroundWindow()) return;
    var fi = new FLASHWINFO();
    fi.cbSize = (uint)Marshal.SizeOf(typeof(FLASHWINFO));
    fi.hwnd = hwnd;
    fi.dwFlags = active ? 15u : 0u;
    fi.uCount = 0;
    fi.dwTimeout = 0;
    FlashWindowEx(ref fi);
  }
}
`.trim();

type SpawnFn = (command: string, args: readonly string[], options: SpawnOptions) => Pick<ChildProcess, "once" | "kill" | "unref">;

let winFlashActiveChild: { child: Pick<ChildProcess, "kill">; active: boolean; killer: ReturnType<typeof setTimeout> } | undefined;
let winFlashQueued: { active: boolean; pid: number; env: NodeJS.ProcessEnv; spawnFn: SpawnFn } | undefined;
let terminalTaskbarDirty = false;

export function isTerminalBellEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.DEVX_NO_BELL === "1" || env.DEVX_NO_BELL === "true") return false;
  if (env.CI && !["0", "false"].includes(env.CI)) return false;
  return true;
}

/**
 * Resolve o caminho absoluto confiável do Windows PowerShell em `%SystemRoot%\System32\...`
 * para nunca depender de busca no diretório de trabalho atual (CWD) ou PATH no Windows.
 */
export function resolveTrustedWindowsPowerShellPath(env: NodeJS.ProcessEnv = process.env): string {
  const rawRoot = (env.SystemRoot || env.SYSTEMROOT || "C:\\Windows").trim();
  const safeRoot = /^[a-zA-Z]:\\[^<>|"?*]+$/.test(rawRoot) ? rawRoot : "C:\\Windows";
  return path.win32.join(safeRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/**
 * Formata uma sequência OSC 0 (`ESC ] 0 ; <título> BEL`) segura para atualizar o título
 * da aba/janela do terminal, removendo caracteres de controle que possam injetar sequências ANSI.
 */
export function formatOscWindowTitle(title: string): string {
  const safe = stripVTControlCharacters(title)
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return `\x1b]0;${safe}\x07`;
}

/**
 * Formata sequência OSC 9;4 (ConEmu / Windows Terminal / WezTerm / Ghostty / Konsole)
 * para acender ou limpar o indicador de atenção no ícone da barra de tarefas do Windows.
 */
export function formatOscTaskbarState(state: TerminalTaskbarState): string {
  return TASKBAR_STATE_OSC[state];
}

export function writeTerminalBell(
  stdout: Pick<NodeJS.WriteStream, "isTTY" | "write"> = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!stdout.isTTY || !isTerminalBellEnabled(env)) return false;
  try {
    stdout.write(TERMINAL_BELL);
    return true;
  } catch {
    return false;
  }
}

export function writeTerminalTitle(
  title: string,
  stdout: Pick<NodeJS.WriteStream, "isTTY" | "write"> = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!stdout.isTTY || !isTerminalBellEnabled(env)) return false;
  try {
    stdout.write(formatOscWindowTitle(title));
    return true;
  } catch {
    return false;
  }
}

export function writeTerminalTaskbarState(
  state: TerminalTaskbarState,
  stdout: Pick<NodeJS.WriteStream, "isTTY" | "write"> = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!stdout.isTTY || !isTerminalBellEnabled(env)) return false;
  try {
    stdout.write(formatOscTaskbarState(state));
    terminalTaskbarDirty = state !== "clear";
    return true;
  } catch {
    return false;
  }
}

export function clearTerminalTaskbarStateIfActive(
  stdout: Pick<NodeJS.WriteStream, "isTTY" | "write"> = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!terminalTaskbarDirty) return false;
  return writeTerminalTaskbarState("clear", stdout, env);
}

function buildWindowsFlashEncodedCommand(pid: number, active: boolean): string {
  const safePid = Math.max(1, Math.floor(pid));
  const psScript = `Add-Type -TypeDefinition @'\n${WINDOWS_FLASH_CSHARP}\n'@ -ErrorAction SilentlyContinue; [DevxWinFlash]::SetFlash(${safePid}, ${active ? "$true" : "$false"})`;
  return Buffer.from(psScript, "utf16le").toString("base64");
}

function runWindowsFlashChild(pid: number, active: boolean, env: NodeJS.ProcessEnv, spawnFn: SpawnFn): void {
  let finished = false;
  let currentEntry: typeof winFlashActiveChild;
  const finish = () => {
    if (finished) return;
    finished = true;
    if (currentEntry) clearTimeout(currentEntry.killer);
    if (winFlashActiveChild !== currentEntry) {
      return;
    }
    winFlashActiveChild = undefined;
    const next = winFlashQueued;
    winFlashQueued = undefined;
    if (next) {
      runWindowsFlashChild(next.pid, next.active, next.env, next.spawnFn);
    }
  };
  try {
    const psPath = resolveTrustedWindowsPowerShellPath(env);
    const encoded = buildWindowsFlashEncodedCommand(pid, active);
    const child = spawnFn(
      psPath,
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
      { stdio: "ignore", windowsHide: true, cwd: path.win32.dirname(psPath) },
    );
    const killer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish();
    }, 4_000);
    killer.unref?.();
    currentEntry = { child, active, killer };
    winFlashActiveChild = currentEntry;
    child.once("error", finish);
    child.once("exit", finish);
    child.unref?.();
  } catch {
    finish();
  }
}

/**
 * No Windows nativo (`win32`), chama `user32.dll::FlashWindowEx(FLASHW_ALL | FLASHW_TIMERNOFG)`
 * na janela do terminal/editor pai via PowerShell por caminho absoluto confiável.
 * Assíncrono, não bloqueante, coalescido (single-flight) e silencioso se indisponível.
 */
export function flashWindowsTaskbar(
  active: boolean,
  options: {
    stdout?: Pick<NodeJS.WriteStream, "isTTY">;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    pid?: number;
    spawnFn?: SpawnFn;
  } = {},
): boolean {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const stdout = options.stdout ?? process.stdout;
  if (platform !== "win32") return false;
  if (!stdout.isTTY || !isTerminalBellEnabled(env)) return false;
  if (env.DEVX_NO_TASKBAR_FLASH === "1" || env.DEVX_NO_TASKBAR_FLASH === "true") return false;
  if (env.VITEST === "true" && !options.spawnFn) return false;
  const pid = options.pid ?? process.pid;
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  const spawnFn: SpawnFn = options.spawnFn ?? spawn;

  if (winFlashActiveChild) {
    // Se estamos desligando (active=false) enquanto um pedido anterior de ativação ainda está rodando,
    // cancela imediatamente o filho antigo e envia FLASHW_STOP sem depender da fila antes de sair.
    if (!active && winFlashActiveChild.active) {
      const stale = winFlashActiveChild;
      winFlashActiveChild = undefined;
      winFlashQueued = undefined;
      clearTimeout(stale.killer);
      try { stale.child.kill(); } catch {}
      runWindowsFlashChild(pid, false, env, spawnFn);
      return true;
    }
    winFlashQueued = { active, pid, env, spawnFn };
    return true;
  }
  runWindowsFlashChild(pid, active, env, spawnFn);
  return true;
}

/**
 * Inicia alerta piscante no terminal (BEL único + título OSC 0 + barra de tarefas OSC 9;4 + FlashWindowEx)
 * para prompts interativos fora da TUI (`devx run --no-tui`), garantindo limpeza inclusive em `process.exit`.
 */
export function startCliPromptAttention(
  label: string,
  baseTitle: string,
  stdout: Pick<NodeJS.WriteStream, "isTTY" | "write"> = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
): () => void {
  if (!stdout.isTTY || !isTerminalBellEnabled(env)) return () => {};
  let stopped = false;
  let phase = true;
  writeTerminalBell(stdout, env);
  flashWindowsTaskbar(true, { stdout, env });
  const tick = () => {
    const icon = phase ? "🔴" : "⚠️";
    writeTerminalTitle(`${icon} ${label} · ${baseTitle}`, stdout, env);
    writeTerminalTaskbarState(phase ? "error" : "clear", stdout, env);
  };
  tick();
  const timer = setInterval(() => {
    if (stopped) return;
    phase = !phase;
    tick();
  }, 850);
  timer.unref?.();

  const onProcessExit = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    writeTerminalTaskbarState("clear", stdout, env);
    writeTerminalTitle(baseTitle, stdout, env);
  };
  process.once("exit", onProcessExit);

  return () => {
    if (stopped) return;
    stopped = true;
    process.off("exit", onProcessExit);
    clearInterval(timer);
    writeTerminalTaskbarState("clear", stdout, env);
    writeTerminalTitle(baseTitle, stdout, env);
    flashWindowsTaskbar(false, { stdout, env });
  };
}
