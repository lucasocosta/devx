/**
 * Renderiza a SPA autocontida do `devx ui` (sem dependências externas nem CDN).
 * Todo dado dinâmico é inserido via `textContent` para evitar XSS.
 */
export function renderUiPage() {
    return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>devx · Torre de Controle</title>
  <link id="favicon" rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Ccircle cx='16' cy='16' r='13' fill='%2358a6ff'/%3E%3Ctext x='16' y='21' text-anchor='middle' font-size='16' font-family='sans-serif' font-weight='bold' fill='%230d1117'%3ED%3C/text%3E%3C/svg%3E" />
  <style>
    :root {
      --bg: #0d1117;
      --surface: #161b22;
      --surface-2: #1c222b;
      --border: #30363d;
      --text: #e6edf3;
      --muted: #8b949e;
      --accent: #58a6ff;
      --green: #3fb950;
      --amber: #d29922;
      --red: #f85149;
      --purple: #bc8cff;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen, Ubuntu, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: var(--sans);
      font-size: 14px;
      line-height: 1.45;
    }
    button, input, select {
      font: inherit;
      color: var(--text);
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 6px 10px;
    }
    button { cursor: pointer; }
    button:hover { border-color: var(--accent); }
    button.primary { background: #1f6feb; border-color: #388bfd; }
    button.small { padding: 3px 8px; font-size: 12px; }

    header {
      position: sticky;
      top: 0;
      z-index: 20;
      background: rgba(13, 17, 23, 0.94);
      backdrop-filter: blur(8px);
      border-bottom: 1px solid var(--border);
      padding: 12px 20px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
      justify-content: space-between;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      font-weight: 600;
      font-size: 15px;
    }
    .dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--green);
      display: inline-block;
    }
    .dot.paused { background: var(--muted); }
    .dot.error { background: var(--red); }
    .dot.waiting {
      background: var(--amber);
      box-shadow: 0 0 0 0 rgba(210, 153, 34, 0.75);
      animation: devx-dot-pulse 1.2s infinite;
    }
    .kpi.warn.pulsing {
      animation: devx-card-pulse 1.4s ease-in-out infinite;
    }
    .attention-box.pulsing {
      animation: devx-box-pulse 1.6s ease-in-out infinite;
    }
    @keyframes devx-dot-pulse {
      0% { box-shadow: 0 0 0 0 rgba(210, 153, 34, 0.75); }
      70% { box-shadow: 0 0 0 8px rgba(210, 153, 34, 0); }
      100% { box-shadow: 0 0 0 0 rgba(210, 153, 34, 0); }
    }
    @keyframes devx-box-pulse {
      0%, 100% { border-color: rgba(210, 153, 34, 0.55); box-shadow: 0 0 0 0 rgba(210, 153, 34, 0); }
      50% { border-color: rgba(248, 81, 73, 0.85); box-shadow: 0 0 14px rgba(210, 153, 34, 0.28); }
    }
    @keyframes devx-card-pulse {
      0%, 100% { background: var(--surface); border-color: rgba(210, 153, 34, 0.6); }
      50% { background: rgba(210, 153, 34, 0.2); border-color: rgba(248, 81, 73, 0.85); }
    }
    @media (prefers-reduced-motion: reduce) {
      .dot.waiting, .kpi.warn.pulsing, .attention-box.pulsing { animation: none; }
    }
    button.notify-on {
      background: rgba(210, 153, 34, 0.16);
      border-color: rgba(210, 153, 34, 0.55);
      color: #f0c05a;
    }
    .kpis {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }
    .kpi {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 999px;
      padding: 3px 10px;
      font-size: 12px;
      color: var(--muted);
    }
    .kpi strong { color: var(--text); }
    .kpi.warn { border-color: rgba(210, 153, 34, 0.6); color: #f0c05a; }
    .kpi.warn strong { color: #f0c05a; }

    .toolbar {
      padding: 12px 20px;
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
      border-bottom: 1px solid var(--border);
      background: var(--surface);
    }
    .toolbar input[type="search"] { min-width: 220px; flex: 1; max-width: 360px; }
    .spacer { flex: 1; }

    .layout {
      display: grid;
      grid-template-columns: 1fr;
      min-height: calc(100vh - 110px);
    }
    .layout.with-drawer {
      grid-template-columns: minmax(420px, 1.15fr) minmax(360px, 0.85fr);
    }
    @media (max-width: 1024px) {
      .layout.with-drawer { grid-template-columns: 1fr; }
    }

    main { padding: 16px 20px 40px; overflow-y: auto; }
    .section-title {
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
      margin: 0 0 10px;
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .attention-box {
      margin-bottom: 20px;
      padding: 12px 14px;
      border-radius: 10px;
      border: 1px solid rgba(210, 153, 34, 0.55);
      background: rgba(210, 153, 34, 0.08);
    }
    .attention-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
      gap: 12px;
    }
    .attention-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-left: 3px solid var(--amber);
      border-radius: 8px;
      padding: 12px 14px;
    }
    .attention-card.clickable { cursor: pointer; }
    .attention-card.blocked { border-left-color: var(--red); }
    .attention-card.clickable:hover { border-color: var(--accent); }
    .inbox-preview {
      margin: 8px 0;
      padding: 8px 10px;
      border-radius: 6px;
      background: var(--bg);
      border: 1px solid var(--border);
      font-family: var(--mono);
      font-size: 11px;
      white-space: pre-wrap;
      max-height: 180px;
      overflow: auto;
    }
    .inbox-textarea, .inbox-input, .inbox-select {
      width: 100%;
      margin-top: 6px;
      background: var(--bg);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 7px 9px;
      font-size: 12px;
      font-family: var(--sans);
    }
    .inbox-textarea { min-height: 58px; resize: vertical; }
    .inbox-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 8px;
    }
    button.approve { background: rgba(63, 185, 80, 0.18); border-color: rgba(63, 185, 80, 0.55); color: #7ee787; }
    button.approve:hover { background: rgba(63, 185, 80, 0.28); }
    button.danger { background: rgba(248, 81, 73, 0.16); border-color: rgba(248, 81, 73, 0.5); color: #ff7b72; }
    button.danger:hover { background: rgba(248, 81, 73, 0.28); }
    button.warn-btn { background: rgba(210, 153, 34, 0.18); border-color: rgba(210, 153, 34, 0.55); color: #f0c05a; }
    button.choice-btn { width: 100%; text-align: left; justify-content: flex-start; margin-top: 5px; }
    .inbox-field { margin-top: 8px; }
    .inbox-field label { display: block; font-size: 12px; color: var(--text); font-weight: 500; margin-bottom: 2px; }
    .inbox-field-desc { font-size: 11px; color: var(--muted); }
    .inbox-msg { margin-top: 8px; font-size: 12px; padding: 6px 8px; border-radius: 6px; }
    .inbox-msg.ok { background: rgba(63, 185, 80, 0.14); color: #7ee787; }
    .inbox-msg.err { background: rgba(248, 81, 73, 0.14); color: #ff7b72; }
    .inbox-msg.warn { background: rgba(210, 153, 34, 0.14); color: #f0c05a; }

    .repo-group { margin-bottom: 22px; }
    .repo-header {
      display: flex;
      align-items: baseline;
      gap: 10px;
      margin-bottom: 8px;
      padding-bottom: 4px;
      border-bottom: 1px solid var(--border);
    }
    .repo-name { font-weight: 600; font-size: 15px; }
    .repo-path { font-family: var(--mono); font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    .run-list { display: flex; flex-direction: column; gap: 10px; }
    .run-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px 14px;
      cursor: pointer;
      transition: border-color 0.12s ease;
    }
    .run-card:hover { border-color: var(--accent); }
    .run-card.selected { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
    .run-card.live { border-left: 3px solid var(--accent); }
    .run-card.awaiting { border-left: 3px solid var(--amber); }
    .run-card.blocked { border-left: 3px solid var(--red); }

    .run-top {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-bottom: 6px;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid transparent;
    }
    .badge.running { background: rgba(88, 166, 255, 0.15); color: #79c0ff; border-color: rgba(88, 166, 255, 0.4); }
    .badge.awaiting_approval { background: rgba(210, 153, 34, 0.18); color: #f0c05a; border-color: rgba(210, 153, 34, 0.5); }
    .badge.blocked { background: rgba(248, 81, 73, 0.16); color: #ff7b72; border-color: rgba(248, 81, 73, 0.45); }
    .badge.completed { background: rgba(63, 185, 80, 0.16); color: #56d364; border-color: rgba(63, 185, 80, 0.4); }
    .badge.failed, .badge.aborted { background: rgba(248, 81, 73, 0.14); color: #ffa198; border-color: rgba(248, 81, 73, 0.35); }
    .badge.idle { background: rgba(139, 148, 158, 0.16); color: var(--muted); }
    .wf-tag { font-family: var(--mono); font-size: 12px; color: var(--purple); }
    .branch-tag {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--muted);
      background: var(--surface-2);
      border: 1px solid var(--border);
      padding: 1px 6px;
      border-radius: 4px;
    }
    .meta { font-size: 12px; color: var(--muted); margin-left: auto; display: flex; gap: 10px; }
    .task-text { margin: 0 0 10px; color: var(--text); font-size: 13px; }

    .stepper { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .step-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px;
      border-radius: 6px;
      font-size: 12px;
      font-family: var(--mono);
      background: var(--surface-2);
      border: 1px solid var(--border);
      color: var(--muted);
    }
    .step-pill.completed { color: #56d364; border-color: rgba(63, 185, 80, 0.4); }
    .step-pill.running { color: #79c0ff; border-color: rgba(88, 166, 255, 0.7); background: rgba(88, 166, 255, 0.12); }
    .step-pill.awaiting_approval { color: #f0c05a; border-color: rgba(210, 153, 34, 0.7); background: rgba(210, 153, 34, 0.14); }
    .step-pill.blocked, .step-pill.failed { color: #ff7b72; border-color: rgba(248, 81, 73, 0.6); background: rgba(248, 81, 73, 0.12); }
    .step-pill.skipped { opacity: 0.6; text-decoration: line-through; }

    .live-line {
      margin-top: 8px;
      font-size: 12px;
      color: var(--muted);
      font-family: var(--mono);
      display: flex;
      gap: 8px;
      align-items: center;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .ctx-tag {
      font-size: 11px;
      padding: 1px 5px;
      border-radius: 4px;
      background: var(--surface-2);
      border: 1px solid var(--border);
      color: var(--text);
    }

    aside.drawer {
      border-left: 1px solid var(--border);
      background: var(--surface);
      padding: 16px 18px 40px;
      overflow-y: auto;
      position: sticky;
      top: 56px;
      max-height: calc(100vh - 56px);
    }
    .drawer-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 12px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--border);
    }
    .drawer-title { font-weight: 600; font-size: 15px; margin: 0 0 4px; }
    .tabs {
      display: flex;
      gap: 6px;
      margin-bottom: 14px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 8px;
    }
    .tab-btn.active { background: #1f6feb; border-color: #388bfd; }

    .stage-row {
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 9px 11px;
      margin-bottom: 8px;
    }
    .stage-row-head { display: flex; justify-content: space-between; gap: 8px; align-items: center; font-weight: 600; font-size: 13px; }
    .stage-row-meta { font-size: 12px; color: var(--muted); font-family: var(--mono); margin-top: 4px; }
    .artifact-tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
    pre.code {
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
      font-family: var(--mono);
      font-size: 12px;
      overflow: auto;
      max-height: 60vh;
      white-space: pre-wrap;
      word-break: break-word;
      margin: 0;
    }
    .cmd-box {
      display: flex;
      align-items: center;
      gap: 8px;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 6px 8px;
      margin-top: 8px;
      font-family: var(--mono);
      font-size: 12px;
    }
    .cmd-box code { flex: 1; overflow-x: auto; white-space: nowrap; }
    .empty {
      padding: 40px 20px;
      text-align: center;
      color: var(--muted);
      border: 1px dashed var(--border);
      border-radius: 10px;
    }
    .auth-gate {
      max-width: 480px;
      margin: 80px auto;
      padding: 24px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
    }
    .auth-gate input { width: 100%; margin: 10px 0; font-family: var(--mono); }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <span id="status-dot" class="dot"></span>
      <span>devx · Torre de Controle</span>
    </div>
    <div class="kpis" id="kpis"></div>
  </header>

  <div class="toolbar">
    <select id="repo-filter"><option value="">Todos os repositórios</option></select>
    <select id="status-filter">
      <option value="all">Todos os status</option>
      <option value="active">Somente ativos</option>
      <option value="attention">Aguardando humano / Bloqueados</option>
      <option value="completed">Concluídos</option>
      <option value="failed">Falhas / Abortados</option>
    </select>
    <input id="search-input" type="search" placeholder="Filtrar por tarefa, workflow ou runId…" />
    <span class="spacer"></span>
    <span id="last-updated" style="font-size:12px;color:var(--muted);"></span>
    <button id="toggle-notify" class="small" title="Receber notificação do navegador quando um processo precisar de você">🔔 Alertas</button>
    <button id="toggle-poll" class="small">Pausar</button>
    <button id="refresh-now" class="small">Atualizar</button>
  </div>

  <div id="auth-container" style="display:none;"></div>
  <div id="layout" class="layout">
    <main id="main">
      <div id="attention-slot"></div>
      <div id="runs-slot"></div>
    </main>
    <aside id="drawer" class="drawer" style="display:none;"></aside>
  </div>

  <script>
    (function () {
      const ORIGIN_PROOF_KEY = "devx_ui_origin_proof";
      const NOTIFY_PREF_KEY = "devx_ui_notify";
      const BASE_TITLE = "devx · Torre de Controle";
      const FAVICON_IDLE = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Ccircle cx='16' cy='16' r='13' fill='%2358a6ff'/%3E%3Ctext x='16' y='21' text-anchor='middle' font-size='16' font-family='sans-serif' font-weight='bold' fill='%230d1117'%3ED%3C/text%3E%3C/svg%3E";
      const FAVICON_ALERT_ON = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Ccircle cx='16' cy='16' r='14' fill='%23f85149'/%3E%3Ctext x='16' y='22' text-anchor='middle' font-size='18' font-family='sans-serif' font-weight='bold' fill='%23ffffff'%3E!%3C/text%3E%3C/svg%3E";
      const FAVICON_ALERT_ALT = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Ccircle cx='16' cy='16' r='14' fill='%23d29922'/%3E%3Ctext x='16' y='22' text-anchor='middle' font-size='18' font-family='sans-serif' font-weight='bold' fill='%230d1117'%3E!%3C/text%3E%3C/svg%3E";
      let originProofMem = "";
      let authenticated = true;
      let authGeneration = 0;
      let authVisible = false;
      let paused = false;
      let pollTimer = null;
      let hiddenPollTick = 0;
      let refreshInFlight = false;
      let titleBlinkTimer = null;
      let titleBlinkPhase = false;
      let currentAttentionCount = 0;
      let notifyEnabled = false;
      let alertsBaselineReady = false;
      let knownAlertKeys = new Set();
      let overview = null;
      let selectedRunId = null;
      let selectedTab = "stages";
      let selectedArtifactKey = null;
      let runDetail = null;
      let detailSeq = 0;
      let artifactSeq = 0;
      let lastDrawerSignature = "";
      let wasSelectedLive = false;
      let artifactCache = new Map();
      let artifactErrors = new Map();
      let inFlightArtifacts = new Set();
      let staleArtifacts = new Set();
      let pendingArtifactRevalidate = new Set();
      let inboxDrafts = new Map();
      let inboxState = new Map();
      let lastAttentionSignature = "";

      const STATUS_LABEL = {
        running: "Rodando",
        awaiting_approval: "Aguardando humano",
        blocked: "Bloqueado",
        completed: "Concluído",
        failed: "Falhou",
        aborted: "Abortado",
        idle: "Ocioso",
        pending: "Pendente",
        skipped: "Pulado",
      };
      const STAGE_ICON = {
        completed: "✓",
        running: "⟳",
        awaiting_approval: "⏸",
        blocked: "⛔",
        failed: "✗",
        skipped: "↷",
        pending: "·",
      };
      const HUMAN_KIND_LABEL = {
        gate: "Aprovação (gate)",
        ask_user: "Pergunta do agente",
        elicitation: "Formulário do agente",
        permission: "Permissão solicitada",
        shell_auth: "Autenticação de shell",
      };

      function consumeAuthFragment() {
        const raw = (window.location.hash || "").replace(/^#/, "");
        if (!raw) return null;
        const params = new URLSearchParams(raw);
        const code = params.get("code");
        const token = params.get("token");
        if (code || token) {
          try { window.history.replaceState(null, "", window.location.pathname + window.location.search); } catch {}
          if (code && code.trim()) return { code: code.trim() };
          if (token && token.trim()) return { token: token.trim() };
        }
        return null;
      }

      function el(tag, attrs, ...children) {
        const node = document.createElement(tag);
        if (attrs) {
          for (const [k, v] of Object.entries(attrs)) {
            if (v === undefined || v === null || v === false) continue;
            if (k === "class") node.className = v;
            else if (k === "style") node.style.cssText = v;
            else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
            else node.setAttribute(k, String(v));
          }
        }
        for (const child of children.flat()) {
          if (child === undefined || child === null || child === false) continue;
          node.appendChild(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child);
        }
        return node;
      }

      function formatDuration(ms) {
        if (!Number.isFinite(ms) || ms < 0) return "—";
        if (ms < 1000) return ms + "ms";
        const s = Math.floor(ms / 1000);
        if (s < 60) return s + "s";
        const m = Math.floor(s / 60);
        const rem = s % 60;
        return m + "m" + (rem ? " " + rem + "s" : "");
      }

      function formatCredits(usage) {
        if (!usage || usage.aiCreditsStatus === "unavailable" || !Number.isFinite(usage.aiCredits)) return "—";
        const prefix = usage.aiCreditsStatus === "partial" ? "~" : "";
        return prefix + usage.aiCredits.toFixed(3) + " cr";
      }

      function repoNameOf(dir) {
        if (!dir) return "(desconhecido)";
        const clean = dir.replace(/[\\\\/]+$/, "");
        const parts = clean.split(/[\\\\/]/);
        return parts[parts.length - 1] || dir;
      }

      function hasSelectionInside(node) {
        const sel = window.getSelection && window.getSelection();
        if (!sel || sel.isCollapsed || !sel.rangeCount) return false;
        return node.contains(sel.anchorNode) || node.contains(sel.focusNode);
      }

      function getOriginProof() {
        try {
          const v = window.localStorage && window.localStorage.getItem(ORIGIN_PROOF_KEY);
          if (v) return v;
        } catch {}
        return originProofMem;
      }

      function setOriginProof(val) {
        originProofMem = val || "";
        try {
          if (window.localStorage) {
            if (val) window.localStorage.setItem(ORIGIN_PROOF_KEY, val);
            else window.localStorage.removeItem(ORIGIN_PROOF_KEY);
          }
        } catch {}
      }

      async function exchangeForCookie(cred) {
        if (!cred) return false;
        try {
          const headers = { "Content-Type": "application/json; charset=utf-8" };
          let body = "{}";
          if (cred.token) {
            headers.Authorization = "Bearer " + cred.token;
          } else if (cred.code) {
            body = JSON.stringify({ code: cred.code });
          } else {
            return false;
          }
          const res = await fetch("/api/auth", {
            method: "POST",
            credentials: "same-origin",
            headers,
            body,
            cache: "no-store",
          });
          if (!res.ok) return false;
          const data = await res.json().catch(() => null);
          if (!data || typeof data.originProof !== "string" || !data.originProof) return false;
          setOriginProof(data.originProof);
          return true;
        } catch {
          return false;
        }
      }

      async function apiFetch(url, retried) {
        const gen = authGeneration;
        const usedProof = getOriginProof();
        const headers = {};
        if (usedProof) headers["X-Devx-Ui-Proof"] = usedProof;
        const res = await fetch(url, {
          credentials: "same-origin",
          headers,
          cache: "no-store",
        });
        if (res.status === 401) {
          const currentProof = getOriginProof();
          // Só repete na mesma geração de autenticação (outra aba gravou prova nova durante o voo).
          // Se esta aba já reautenticou ou abriu auth-gate (gen !== authGeneration), nunca reenvia pedido antigo.
          if (!retried && gen === authGeneration && currentProof && currentProof !== usedProof) {
            return apiFetch(url, true);
          }
          if (gen === authGeneration) {
            if (!currentProof || currentProof === usedProof) {
              setOriginProof("");
            }
            authenticated = false;
            showAuthGate("Sessão não autenticada neste navegador. Rode devx ui ou cole o token de ~/.devx/ui.token.");
          }
          throw new Error("unauthorized");
        }
        if (gen !== authGeneration) throw new Error("unauthorized");
        if (!res.ok) throw new Error("HTTP " + res.status);
        const data = await res.json();
        if (gen !== authGeneration) throw new Error("unauthorized");
        authenticated = true;
        return data;
      }

      async function apiPostInbox(requestId, payload, retried) {
        const gen = authGeneration;
        const usedProof = getOriginProof();
        const headers = { "Content-Type": "application/json; charset=utf-8" };
        if (usedProof) headers["X-Devx-Ui-Proof"] = usedProof;
        const res = await fetch("/api/inbox/" + encodeURIComponent(requestId), {
          method: "POST",
          credentials: "same-origin",
          headers,
          body: JSON.stringify(payload),
          cache: "no-store",
        });
        if (res.status === 401) {
          const currentProof = getOriginProof();
          if (!retried && gen === authGeneration && currentProof && currentProof !== usedProof) {
            return apiPostInbox(requestId, payload, true);
          }
          if (gen === authGeneration) {
            if (!currentProof || currentProof === usedProof) setOriginProof("");
            authenticated = false;
            showAuthGate("Sessão não autenticada neste navegador. Rode devx ui ou cole o token de ~/.devx/ui.token.");
          }
          return { status: 401, data: { ok: false, error: "Sessão expirada." } };
        }
        if (gen !== authGeneration) {
          return { status: 401, data: { ok: false, error: "Sessão expirada." } };
        }
        const data = await res.json().catch(() => ({ ok: false, error: "Resposta inválida do servidor." }));
        if (gen !== authGeneration) {
          return { status: 401, data: { ok: false, error: "Sessão expirada." } };
        }
        return { status: res.status, data };
      }

      function showAuthGate(message) {
        authGeneration += 1;
        authenticated = false;
        overview = null;
        lastAttentionSignature = "";
        stopAttentionBlink();
        alertsBaselineReady = false;
        knownAlertKeys = new Set();
        const kpis = document.getElementById("kpis");
        if (kpis) kpis.replaceChildren();
        const attentionSlot = document.getElementById("attention-slot");
        if (attentionSlot) attentionSlot.replaceChildren();
        const runsSlot = document.getElementById("runs-slot");
        if (runsSlot) runsSlot.replaceChildren();
        const box = document.getElementById("auth-container");
        const layout = document.getElementById("layout");
        layout.style.display = "none";
        box.style.display = "block";
        updateStatusDot("paused");
        if (authVisible) {
          const msgNode = document.getElementById("auth-message");
          if (msgNode) msgNode.textContent = message;
          return;
        }
        authVisible = true;
        box.replaceChildren();
        const input = el("input", { type: "password", autocomplete: "off", placeholder: "Cole o token de ~/.devx/ui.token…" });
        const submit = async () => {
          const val = input.value.trim();
          input.value = "";
          if (!val) return;
          const ok = await exchangeForCookie({ token: val });
          if (!ok) {
            showAuthGate("Token inválido. Confira o conteúdo de ~/.devx/ui.token.");
            return;
          }
          authGeneration += 1;
          authenticated = true;
          authVisible = false;
          box.replaceChildren();
          box.style.display = "none";
          layout.style.display = "";
          void refreshAll();
        };
        input.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") void submit();
        });
        box.appendChild(
          el("div", { class: "auth-gate" },
            el("h3", { style: "margin-top:0" }, "Autenticação local (1ª vez neste navegador)"),
            el("p", { id: "auth-message", style: "color:var(--muted)" }, message),
            input,
            el("button", { class: "primary", onClick: () => { void submit(); } }, "Conectar"),
          ),
        );
      }

      function makeCopyCmd(cmd) {
        const btn = el("button", {
          class: "small",
          onClick: async (ev) => {
            ev.stopPropagation();
            try {
              await navigator.clipboard.writeText(cmd);
              btn.textContent = "Copiado!";
              setTimeout(() => { btn.textContent = "Copiar"; }, 1200);
            } catch {
              btn.textContent = "Selecione";
            }
          },
        }, "Copiar");
        return el("div", { class: "cmd-box" }, el("code", null, cmd), btn);
      }

      let currentFaviconHref = "";
      let faviconCache = null;

      function createTicker(intervalMs, onTick) {
        let stopped = false;
        let worker = null;
        let fallbackId = null;
        const startFallback = () => {
          if (stopped || fallbackId !== null) return;
          fallbackId = setInterval(() => {
            if (!stopped) onTick();
          }, intervalMs);
        };
        if (
          typeof Worker === "function" &&
          typeof Blob === "function" &&
          typeof URL === "function" &&
          typeof URL.createObjectURL === "function"
        ) {
          let blobUrl = "";
          try {
            const src = "setInterval(function(){postMessage(1);}," + Math.max(250, Math.floor(intervalMs)) + ");";
            blobUrl = URL.createObjectURL(new Blob([src], { type: "application/javascript" }));
            worker = new Worker(blobUrl);
            try { URL.revokeObjectURL(blobUrl); } catch {}
            worker.onmessage = () => {
              if (!stopped) onTick();
            };
            worker.onerror = () => {
              const w = worker;
              worker = null;
              if (w) {
                try { w.terminate(); } catch {}
              }
              startFallback();
            };
          } catch {
            if (blobUrl) {
              try { URL.revokeObjectURL(blobUrl); } catch {}
            }
            worker = null;
            startFallback();
          }
        } else {
          startFallback();
        }
        return {
          stop() {
            if (stopped) return;
            stopped = true;
            if (worker) {
              const w = worker;
              worker = null;
              try { w.terminate(); } catch {}
            }
            if (fallbackId !== null) {
              clearInterval(fallbackId);
              fallbackId = null;
            }
          },
        };
      }

      function renderFaviconPng(bg, fg, label) {
        try {
          const canvas = document.createElement("canvas");
          if (!canvas || typeof canvas.getContext !== "function") return null;
          canvas.width = 32;
          canvas.height = 32;
          const ctx = canvas.getContext("2d");
          if (!ctx) return null;
          ctx.clearRect(0, 0, 32, 32);
          ctx.fillStyle = bg;
          ctx.beginPath();
          ctx.arc(16, 16, 15, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = fg;
          ctx.font = "bold 20px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(label, 16, 17);
          return canvas.toDataURL("image/png");
        } catch {
          return null;
        }
      }

      function resolveFaviconAsset(kind) {
        if (!faviconCache) {
          const pngIdle = renderFaviconPng("#58a6ff", "#0d1117", "D");
          const pngOn = renderFaviconPng("#f85149", "#ffffff", "!");
          const pngAlt = renderFaviconPng("#f0c05a", "#0d1117", "!");
          faviconCache = {
            idle: pngIdle ? { href: pngIdle, type: "image/png" } : { href: FAVICON_IDLE, type: "image/svg+xml" },
            alert_on: pngOn ? { href: pngOn, type: "image/png" } : { href: FAVICON_ALERT_ON, type: "image/svg+xml" },
            alert_alt: pngAlt ? { href: pngAlt, type: "image/png" } : { href: FAVICON_ALERT_ALT, type: "image/svg+xml" },
          };
        }
        return faviconCache[kind] || faviconCache.idle;
      }

      function setFavicon(kind) {
        const asset = resolveFaviconAsset(kind);
        if (currentFaviconHref === asset.href) return;
        currentFaviconHref = asset.href;
        const oldLink = document.getElementById("favicon");
        // No Chrome/Edge, recriar o <link rel="icon"> no <head> força o redesenho imediato na aba.
        if (document.head && typeof document.head.appendChild === "function") {
          const nextLink = document.createElement("link");
          nextLink.setAttribute("id", "favicon");
          nextLink.setAttribute("rel", "icon");
          nextLink.setAttribute("type", asset.type);
          nextLink.setAttribute("href", asset.href);
          if (oldLink && oldLink.parentNode && typeof oldLink.parentNode.removeChild === "function") {
            oldLink.parentNode.removeChild(oldLink);
          }
          document.head.appendChild(nextLink);
          return;
        }
        if (oldLink) {
          oldLink.setAttribute("type", asset.type);
          oldLink.setAttribute("href", asset.href);
        }
      }

      function applyAttentionTitle() {
        if (currentAttentionCount <= 0) {
          document.title = BASE_TITLE;
          setFavicon("idle");
          return;
        }
        if (titleBlinkPhase) {
          document.title = "🔴 (" + currentAttentionCount + ") Aguardando você — devx";
          setFavicon("alert_on");
        } else {
          document.title = "⏸ (" + currentAttentionCount + ") " + BASE_TITLE;
          setFavicon("alert_alt");
        }
      }

      function stopAttentionBlink() {
        currentAttentionCount = 0;
        titleBlinkPhase = false;
        if (titleBlinkTimer) {
          titleBlinkTimer.stop();
          titleBlinkTimer = null;
        }
        applyAttentionTitle();
      }

      function syncAttentionBlink(count) {
        currentAttentionCount = count;
        if (count <= 0) {
          stopAttentionBlink();
          return;
        }
        if (!titleBlinkTimer) {
          titleBlinkPhase = true;
          applyAttentionTitle();
          titleBlinkTimer = createTicker(1000, () => {
            titleBlinkPhase = !titleBlinkPhase;
            applyAttentionTitle();
          });
        } else {
          applyAttentionTitle();
        }
      }

      function loadNotifyPref() {
        try {
          if (typeof Notification === "undefined") return false;
          return Notification.permission === "granted" && window.localStorage && window.localStorage.getItem(NOTIFY_PREF_KEY) === "1";
        } catch {
          return false;
        }
      }

      function syncNotifyButton() {
        const btn = document.getElementById("toggle-notify");
        if (!btn) return;
        if (typeof Notification === "undefined") {
          btn.style.display = "none";
          return;
        }
        if (notifyEnabled && Notification.permission === "granted") {
          btn.textContent = "🔔 Alertas: ON";
          btn.className = "small notify-on";
        } else if (Notification.permission === "denied") {
          btn.textContent = "🔕 Bloqueado";
          btn.className = "small";
        } else {
          btn.textContent = "🔔 Alertas";
          btn.className = "small";
        }
      }

      function dispatchDesktopNotifications(entries) {
        const nextKeys = new Set();
        for (const entry of entries) {
          nextKeys.add(entry.key);
          if (entry.publishCompatKey) nextKeys.add(entry.publishCompatKey);
        }
        if (!alertsBaselineReady) {
          alertsBaselineReady = true;
          knownAlertKeys = nextKeys;
          return;
        }
        if (notifyEnabled && typeof Notification !== "undefined" && Notification.permission === "granted") {
          for (const entry of entries) {
            if (knownAlertKeys.has(entry.key)) continue;
            if (entry.matchCompatKey && knownAlertKeys.has(entry.matchCompatKey)) continue;
            try {
              const n = new Notification(entry.title, {
                body: entry.body,
                tag: entry.key,
                requireInteraction: true,
              });
              n.onclick = () => {
                try { window.focus(); } catch {}
                if (entry.runId) selectRun(entry.runId, "stages");
                try { n.close(); } catch {}
              };
            } catch {}
          }
        }
        knownAlertKeys = nextKeys;
      }

      function updateStatusDot(state) {
        const dot = document.getElementById("status-dot");
        if (!dot) return;
        const effective = state === "ok" && currentAttentionCount > 0 ? "waiting" : state;
        dot.className = "dot" + (effective === "paused" ? " paused" : effective === "error" ? " error" : effective === "waiting" ? " waiting" : "");
      }

      function normalizeRun(item, isLive) {
        const effectiveStatus = item.pendingHuman ? "awaiting_approval" : item.status;
        const startedMs = Date.parse(item.startedAt || "");
        const durationMs = isLive
          ? (Number.isFinite(startedMs) ? Math.max(0, Date.now() - startedMs) : 0)
          : (item.durationMs || 0);
        return {
          isLive,
          runId: item.runId,
          workingDirectory: item.workingDirectory || "",
          repoName: item.repoName || repoNameOf(item.workingDirectory),
          workflowId: item.workflowId,
          workflowName: item.workflowName || item.workflowId,
          task: item.task || "",
          status: item.status,
          effectiveStatus,
          startedAt: item.startedAt,
          updatedAt: item.updatedAt || item.finishedAt || item.startedAt,
          durationMs,
          usage: item.usage,
          worktreeBranch: isLive ? item.worktreeBranch : (item.worktree && item.worktree.branch),
          stages: isLive ? (item.stages || []) : [],
          nestedStagesTruncated: isLive ? (item.nestedStagesTruncated || 0) : 0,
          totalStages: isLive ? (item.stages || []).length : (item.totalStages || 0),
          completedStages: isLive
            ? (item.stages || []).filter((s) => s.status === "completed").length
            : (item.completedStages || 0),
          pendingHuman: isLive ? item.pendingHuman : undefined,
          blocker: item.blocker,
          currentStageId: isLive ? item.currentStageId : undefined,
        };
      }

      function getAllRuns() {
        if (!overview) return [];
        return [
          ...(overview.active || []).map((r) => normalizeRun(r, true)),
          ...(overview.recent || []).map((r) => normalizeRun(r, false)),
        ];
      }

      function syncRepoFilter(runs) {
        const select = document.getElementById("repo-filter");
        const prev = select.value;
        const repos = Array.from(new Set(runs.map((r) => r.workingDirectory).filter(Boolean))).sort();
        const existingValues = Array.from(select.options).slice(1).map((o) => o.value);
        if (existingValues.length === repos.length && existingValues.every((v, i) => v === repos[i])) {
          return;
        }
        select.replaceChildren(el("option", { value: "" }, "Todos os repositórios (" + repos.length + ")"));
        for (const repo of repos) {
          select.appendChild(el("option", { value: repo }, repoNameOf(repo) + " — " + repo));
        }
        select.value = repos.includes(prev) ? prev : "";
      }

      function renderKpis(runs) {
        const kpis = document.getElementById("kpis");
        if (!kpis || !authenticated) return;
        const activeCount = runs.filter((r) => r.isLive).length;
        const inboxItems = (overview && overview.inbox) || [];
        const inboxRunIds = new Set(inboxItems.map((i) => i.runId));
        const extraPendingCount = runs.filter((r) => r.pendingHuman && (r.pendingHuman.kind === "shell_auth" || !inboxRunIds.has(r.runId))).length;
        const waitingCount = inboxItems.length + extraPendingCount;
        const blockedCount = runs.filter((r) => !r.pendingHuman && r.status === "blocked").length;
        const totalCredits = runs.reduce((acc, r) => acc + (r.usage && Number.isFinite(r.usage.aiCredits) ? r.usage.aiCredits : 0), 0);
        kpis.replaceChildren(
          el("span", { class: "kpi" }, el("strong", null, activeCount), " ativos"),
          el("span", { class: "kpi" + (waitingCount ? " warn pulsing" : "") }, el("strong", null, waitingCount), " aguardando você"),
          el("span", { class: "kpi" + (blockedCount ? " warn pulsing" : "") }, el("strong", null, blockedCount), " bloqueados"),
          el("span", { class: "kpi" }, "⚡ ", el("strong", null, totalCredits.toFixed(3)), " cr"),
        );
      }

      function getInboxDraft(requestId) {
        let d = inboxDrafts.get(requestId);
        if (!d) {
          d = { feedback: "", answer: "", form: {} };
          inboxDrafts.set(requestId, d);
        }
        return d;
      }

      async function submitInboxAction(item, payload) {
        if (!authenticated) return;
        const reqId = item.requestId;
        inboxState.set(reqId, { status: "submitting", message: "Enviando resposta…" });
        lastAttentionSignature = "";
        renderAttentionSlot(getAllRuns());
        try {
          const res = await apiPostInbox(reqId, payload);
          if (res.status === 401 || !authenticated) {
            inboxState.delete(reqId);
            return;
          }
          if (res.status === 202 && res.data && res.data.ok) {
            inboxDrafts.delete(reqId);
            inboxState.set(reqId, { status: "accepted", message: "✓ Resposta enviada — aguardando confirmação do processo…" });
            lastAttentionSignature = "";
            renderAttentionSlot(getAllRuns());
            setTimeout(() => { void refreshAll(); }, 180);
            return;
          }
          if (res.status === 409) {
            inboxDrafts.delete(reqId);
            inboxState.set(reqId, { status: "conflict", message: res.data.error || "Este pedido já foi respondido no terminal ou em outra aba." });
            lastAttentionSignature = "";
            renderAttentionSlot(getAllRuns());
            setTimeout(() => { void refreshAll(); }, 250);
            return;
          }
          if (res.status === 410) {
            inboxDrafts.delete(reqId);
            inboxState.set(reqId, { status: "gone", message: res.data.error || "Pedido expirado ou encerrado." });
            lastAttentionSignature = "";
            renderAttentionSlot(getAllRuns());
            setTimeout(() => { void refreshAll(); }, 250);
            return;
          }
          inboxState.set(reqId, { status: "error", message: (res.data && res.data.error) || ("Erro HTTP " + res.status) });
        } catch (err) {
          if (!authenticated) return;
          inboxState.set(reqId, { status: "error", message: (err && err.message) || "Falha de rede ao enviar resposta." });
        }
        if (!authenticated) return;
        lastAttentionSignature = "";
        renderAttentionSlot(getAllRuns());
      }

      function renderInteractiveInboxCard(item) {
        const st = inboxState.get(item.requestId);
        const busy = Boolean(st && (st.status === "submitting" || st.status === "accepted"));
        const draft = getInboxDraft(item.requestId);

        const kindTitle = item.kind === "gate"
          ? (item.gateKind === "optional_stage" ? "Etapa opcional" : "Aprovação (gate)")
          : item.kind === "ask_user"
            ? "Pergunta do agente"
            : item.kind === "elicitation"
              ? "Formulário do agente"
              : "Permissão (" + (item.categoryLabel || item.category) + ")";

        const head = el("div", { style: "display:flex;justify-content:space-between;gap:8px;align-items:center;margin-bottom:6px;" },
          el("span", { style: "font-weight:600;cursor:pointer;", onClick: () => selectRun(item.runId, "stages") },
            item.repoName + " · " + item.workflowId + " · " + item.stageId,
          ),
          el("span", { class: "badge awaiting_approval" }, kindTitle),
        );

        const parts = [head];

        if (item.webReplyBlocked) {
          parts.push(
            el("div", { style: "font-size:12px;color:var(--text);margin-bottom:6px;" }, item.summary || item.question || item.message || ""),
            el("div", { class: "inbox-msg warn" }, item.webReplyBlockedReason || "Este pedido exige resposta exclusivamente no terminal."),
          );
          return el("div", { class: "attention-card" }, ...parts);
        }

        if (item.kind === "gate") {
          parts.push(el("div", { style: "font-size:12px;color:var(--text);" }, item.summary));
          if (item.verdict) {
            parts.push(el("div", { class: "stage-row-meta", style: "margin-top:4px;" },
              "Veredito: " + item.verdict.field + "=" + item.verdict.value + " → " + item.verdict.target,
            ));
          }
          if (item.diffStat) {
            parts.push(el("pre", { class: "inbox-preview" }, item.diffStat));
          }
          if (item.outputPreview) {
            parts.push(el("details", { style: "margin-top:6px;" },
              el("summary", { style: "font-size:11px;color:var(--muted);cursor:pointer;" }, "Ver prévia da saída"),
              el("pre", { class: "inbox-preview" }, item.outputPreview),
            ));
          }
          const fb = el("textarea", {
            class: "inbox-textarea",
            placeholder: item.gateKind === "optional_stage"
              ? "Orientação opcional para executar a etapa…"
              : "Feedback / ajustes (obrigatório para Pedir revisão)…",
            disabled: busy,
            onInput: (ev) => { draft.feedback = ev.target.value; },
          });
          fb.value = draft.feedback || "";
          parts.push(fb);

          const actions = [];
          if (item.gateKind === "optional_stage") {
            actions.push(el("button", {
              class: "approve",
              disabled: busy,
              onClick: () => { void submitInboxAction(item, { action: "approve", ...(draft.feedback.trim() ? { feedback: draft.feedback.trim() } : {}) }); },
            }, "Executar"));
            actions.push(el("button", {
              disabled: busy,
              onClick: () => { void submitInboxAction(item, { action: "skip" }); },
            }, "Pular"));
            actions.push(el("button", {
              class: "danger",
              disabled: busy,
              onClick: () => { void submitInboxAction(item, { action: "abort" }); },
            }, "Abortar"));
          } else {
            actions.push(el("button", {
              class: "approve",
              disabled: busy,
              onClick: () => { void submitInboxAction(item, { action: "approve" }); },
            }, "Aprovar"));
            actions.push(el("button", {
              class: "warn-btn",
              disabled: busy,
              onClick: () => {
                if (!draft.feedback.trim()) {
                  inboxState.set(item.requestId, { status: "error", message: "Escreva o feedback antes de pedir revisão." });
                  lastAttentionSignature = "";
                  renderAttentionSlot(getAllRuns());
                  return;
                }
                void submitInboxAction(item, { action: "revise", feedback: draft.feedback.trim() });
              },
            }, "Pedir revisão"));
            if (item.allowedActions && item.allowedActions.includes("skip")) {
              actions.push(el("button", {
                disabled: busy,
                onClick: () => { void submitInboxAction(item, { action: "skip" }); },
              }, "Pular"));
            }
            actions.push(el("button", {
              class: "danger",
              disabled: busy,
              onClick: () => { void submitInboxAction(item, { action: "abort" }); },
            }, "Abortar"));
          }
          parts.push(el("div", { class: "inbox-actions" }, ...actions));
        } else if (item.kind === "ask_user") {
          parts.push(el("div", { style: "font-size:12px;color:var(--text);white-space:pre-wrap;" }, item.question));
          if (item.choices && item.choices.length) {
            parts.push(el("div", { style: "margin-top:6px;" },
              item.choices.map((ch, idx) =>
                el("button", {
                  class: "choice-btn",
                  disabled: busy,
                  onClick: () => { void submitInboxAction(item, { mode: "choice", choiceId: ch.id }); },
                }, (idx + 1) + ". " + ch.label),
              ),
            ));
          }
          if (item.allowFreeform) {
            const ans = el("textarea", {
              class: "inbox-textarea",
              placeholder: "Digite sua resposta…",
              disabled: busy,
              onInput: (ev) => { draft.answer = ev.target.value; },
            });
            ans.value = draft.answer || "";
            parts.push(ans);
          }
          const actions = [];
          if (item.allowFreeform) {
            actions.push(el("button", {
              class: "primary",
              disabled: busy,
              onClick: () => {
                if (!draft.answer.trim()) {
                  inboxState.set(item.requestId, { status: "error", message: "Digite uma resposta antes de enviar." });
                  lastAttentionSignature = "";
                  renderAttentionSlot(getAllRuns());
                  return;
                }
                void submitInboxAction(item, { mode: "freeform", answer: draft.answer.trim() });
              },
            }, "Enviar resposta"));
          }
          actions.push(el("button", {
            class: "warn-btn",
            disabled: busy,
            onClick: () => { void submitInboxAction(item, { mode: "defer" }); },
          }, "Adiar (pausar)"));
          parts.push(el("div", { class: "inbox-actions" }, ...actions));
        } else if (item.kind === "elicitation") {
          parts.push(el("div", { style: "font-size:12px;color:var(--text);white-space:pre-wrap;" }, item.message));
          const schema = item.requestedSchema || { properties: {}, required: [] };
          const reqSet = new Set(schema.required || []);
          for (const [key, field] of Object.entries(schema.properties || {})) {
            const isReq = reqSet.has(key);
            const label = (field.title || key) + (isReq ? " *" : "");
            if (!(key in draft.form) && field.default !== undefined) {
              draft.form[key] = Array.isArray(field.default) ? [...field.default] : field.default;
            }
            let inputNode;
            if (field.type === "boolean") {
              const sel = el("select", {
                class: "inbox-select",
                disabled: busy,
                onChange: (ev) => {
                  draft.form[key] = ev.target.value === "true" ? true : ev.target.value === "false" ? false : undefined;
                },
              },
                el("option", { value: "" }, "(selecione)"),
                el("option", { value: "true" }, "Sim"),
                el("option", { value: "false" }, "Não"),
              );
              sel.value = draft.form[key] === true ? "true" : draft.form[key] === false ? "false" : "";
              inputNode = sel;
            } else if (field.enum || field.oneOf) {
              const opts = field.oneOf
                ? field.oneOf.map((o) => ({ value: o.const, label: o.title || o.const }))
                : field.enum.map((v, i) => ({ value: v, label: (field.enumNames && field.enumNames[i]) || v }));
              const sel = el("select", {
                class: "inbox-select",
                disabled: busy,
                onChange: (ev) => { draft.form[key] = ev.target.value || undefined; },
              },
                el("option", { value: "" }, "(selecione)"),
                ...opts.map((o) => el("option", { value: o.value }, o.label)),
              );
              sel.value = typeof draft.form[key] === "string" ? draft.form[key] : "";
              inputNode = sel;
            } else if (field.type === "array" && field.items) {
              const opts = field.items.anyOf
                ? field.items.anyOf.map((o) => ({ value: o.const, label: o.title || o.const }))
                : (field.items.enum || []).map((v) => ({ value: v, label: v }));
              const current = Array.isArray(draft.form[key]) ? draft.form[key] : [];
              inputNode = el("div", { style: "display:flex;flex-wrap:wrap;gap:8px;margin-top:4px;" },
                opts.map((o) => {
                  const cb = el("input", {
                    type: "checkbox",
                    disabled: busy,
                    onChange: (ev) => {
                      const arr = Array.isArray(draft.form[key]) ? [...draft.form[key]] : [];
                      if (ev.target.checked && !arr.includes(o.value)) arr.push(o.value);
                      if (!ev.target.checked) {
                        const i = arr.indexOf(o.value);
                        if (i >= 0) arr.splice(i, 1);
                      }
                      if (arr.length === 0 && !isReq) {
                        delete draft.form[key];
                      } else {
                        draft.form[key] = arr;
                      }
                    },
                  });
                  cb.checked = current.includes(o.value);
                  return el("label", { style: "display:inline-flex;align-items:center;gap:4px;font-weight:400;" }, cb, o.label);
                }),
              );
            } else if (field.type === "number" || field.type === "integer") {
              const inp = el("input", {
                class: "inbox-input",
                type: "number",
                step: field.type === "integer" ? "1" : "any",
                disabled: busy,
                onInput: (ev) => {
                  const raw = ev.target.value.trim();
                  draft.form[key] = raw === "" ? undefined : Number(raw);
                },
              });
              inp.value = draft.form[key] !== undefined ? String(draft.form[key]) : "";
              inputNode = inp;
            } else {
              const inp = el("input", {
                class: "inbox-input",
                type: "text",
                disabled: busy,
                onInput: (ev) => { draft.form[key] = ev.target.value; },
              });
              inp.value = typeof draft.form[key] === "string" ? draft.form[key] : "";
              inputNode = inp;
            }
            parts.push(el("div", { class: "inbox-field" },
              el("label", null, label),
              field.description ? el("div", { class: "inbox-field-desc" }, field.description) : null,
              inputNode,
            ));
          }
          parts.push(el("div", { class: "inbox-actions" },
            el("button", {
              class: "primary",
              disabled: busy,
              onClick: () => { void submitInboxAction(item, { action: "accept", content: draft.form }); },
            }, "Enviar formulário"),
            el("button", {
              class: "warn-btn",
              disabled: busy,
              onClick: () => { void submitInboxAction(item, { action: "defer" }); },
            }, "Adiar"),
            el("button", {
              disabled: busy,
              onClick: () => { void submitInboxAction(item, { action: "decline" }); },
            }, "Recusar"),
            el("button", {
              class: "danger",
              disabled: busy,
              onClick: () => { void submitInboxAction(item, { action: "cancel" }); },
            }, "Cancelar"),
          ));
        } else if (item.kind === "permission") {
          parts.push(
            el("div", { style: "font-size:12px;color:var(--text);font-weight:500;" }, item.summary),
            item.target ? el("div", { class: "stage-row-meta", style: "margin-top:3px;font-family:var(--mono);" }, item.target) : null,
          );
          if (item.details && item.details.length) {
            parts.push(el("pre", { class: "inbox-preview" }, item.details.join("\\n")));
          }
          const actions = [
            el("button", {
              class: "approve",
              disabled: busy,
              onClick: () => { void submitInboxAction(item, { action: "approve_once" }); },
            }, "Aprovar uma vez"),
          ];
          if (item.allowedActions && item.allowedActions.includes("approve_session")) {
            actions.push(el("button", {
              class: "primary",
              disabled: busy,
              onClick: () => { void submitInboxAction(item, { action: "approve_session" }); },
            }, item.sessionRuleLabel ? "Sempre (" + item.sessionRuleLabel + ")" : "Sempre nesta sessão"));
          }
          actions.push(
            el("button", {
              class: "warn-btn",
              disabled: busy,
              onClick: () => { void submitInboxAction(item, { action: "deny" }); },
            }, "Negar"),
            el("button", {
              class: "danger",
              disabled: busy,
              onClick: () => { void submitInboxAction(item, { action: "abort" }); },
            }, "Abortar"),
          );
          parts.push(el("div", { class: "inbox-actions" }, ...actions));
        }

        if (st && st.message) {
          const cls = st.status === "accepted" ? "ok" : st.status === "conflict" || st.status === "gone" ? "warn" : "err";
          parts.push(el("div", { class: "inbox-msg " + cls }, st.message));
        }

        return el("div", { class: "attention-card" }, ...parts);
      }

      function renderAttentionSlot(runs) {
        const slot = document.getElementById("attention-slot");
        if (!slot || !authenticated) return;
        const inboxItems = (overview && overview.inbox) || [];
        const inboxRunIds = new Set(inboxItems.map((i) => i.runId));

        // Limpa estados/rascunhos de pedidos que já saíram da inbox
        const liveReqIds = new Set(inboxItems.map((i) => i.requestId));
        for (const key of Array.from(inboxDrafts.keys())) {
          if (!liveReqIds.has(key)) inboxDrafts.delete(key);
        }
        for (const key of Array.from(inboxState.keys())) {
          if (!liveReqIds.has(key)) inboxState.delete(key);
        }

        // Avisos somente leitura: shell_auth, pendências sem inbox (ex.: --headless sem inbox) e bloqueados
        const readOnlyItems = runs.filter((r) => {
          if (r.pendingHuman && r.pendingHuman.kind === "shell_auth") return true;
          if (r.pendingHuman && !inboxRunIds.has(r.runId)) return true;
          if (!r.pendingHuman && r.status === "blocked") return true;
          return false;
        });

        const total = inboxItems.length + readOnlyItems.length;
        syncAttentionBlink(total);
        updateStatusDot(paused ? "paused" : "ok");
        // Identidade por requestId para diferenciar pedidos consecutivos na mesma etapa,
        // com compatKey transitória ao promover pendingHuman (live) -> inbox sem duplicar Notification,
        // e corpo genérico sem texto livre em tela bloqueada.
        dispatchDesktopNotifications([
          ...inboxItems.map((i) => ({
            key: "inbox:" + i.requestId,
            matchCompatKey: "human:" + i.runId + ":" + i.kind + ":" + i.stageId,
            runId: i.runId,
            title: "devx · Aguardando você (" + i.repoName + ")",
            body: (HUMAN_KIND_LABEL[i.kind] || "Decisão pendente") + " na etapa " + i.stageId + ". Clique para responder.",
          })),
          ...readOnlyItems.map((r) => ({
            key: r.pendingHuman
              ? "pending:" + r.runId + ":" + r.pendingHuman.requestId
              : "blocked:" + r.runId,
            ...(r.pendingHuman
              ? { publishCompatKey: "human:" + r.runId + ":" + r.pendingHuman.kind + ":" + r.pendingHuman.stageId }
              : {}),
            runId: r.runId,
            title: "devx · " + (r.pendingHuman ? "Aguardando você" : "Bloqueado") + " (" + r.repoName + ")",
            body: r.pendingHuman
              ? (HUMAN_KIND_LABEL[r.pendingHuman.kind] || "Pendência") + " na etapa " + r.pendingHuman.stageId + ". Clique para ver."
              : "Execução bloqueada" + (r.blocker && r.blocker.stageId ? " na etapa " + r.blocker.stageId : "") + ". Clique para retomar.",
          })),
        ]);

        const canPromptWindowsAlerts =
          typeof Notification !== "undefined" &&
          Notification.permission !== "denied" &&
          !(notifyEnabled && Notification.permission === "granted");
        const sig = JSON.stringify({
          inbox: inboxItems.map((i) => [i.requestId, i.webReplyBlocked ? 1 : 0, inboxState.get(i.requestId) || null]),
          ro: readOnlyItems.map((r) => [r.runId, r.status, r.pendingHuman ? r.pendingHuman.requestId : ""]),
          promptAlerts: canPromptWindowsAlerts ? 1 : 0,
        });
        if (sig === lastAttentionSignature) return;
        lastAttentionSignature = sig;

        if (!total) {
          slot.replaceChildren();
          return;
        }

        const cards = [
          ...inboxItems.map((item) => renderInteractiveInboxCard(item)),
          ...readOnlyItems.map((run) => {
            const isBlocked = !run.pendingHuman && run.status === "blocked";
            const isShellAuth = Boolean(run.pendingHuman && run.pendingHuman.kind === "shell_auth");
            const title = run.pendingHuman
              ? (HUMAN_KIND_LABEL[run.pendingHuman.kind] || run.pendingHuman.kind) + " · " + run.pendingHuman.stageId
              : "Bloqueado" + (run.blocker && run.blocker.stageId ? " · " + run.blocker.stageId : "");
            const detail = run.pendingHuman
              ? run.pendingHuman.summary + (isShellAuth ? " (responda exclusivamente no terminal)" : "")
              : (run.blocker && run.blocker.reason) || "Aguardando decisão para retomada.";
            const resumeCmd = isBlocked ? 'devx resume ' + run.runId + ' --feedback "<decisão>"' : null;
            return el("div", {
              class: "attention-card clickable" + (isBlocked ? " blocked" : ""),
              onClick: () => selectRun(run.runId, "decisions"),
            },
              el("div", { style: "display:flex;justify-content:space-between;gap:8px;font-weight:600;margin-bottom:4px;" },
                el("span", null, run.repoName + " · " + run.workflowId),
                el("span", { class: "badge " + (isBlocked ? "blocked" : "awaiting_approval") }, title),
              ),
              el("div", { style: "font-size:12px;color:var(--text);" }, detail),
              resumeCmd ? makeCopyCmd(resumeCmd) : null,
            );
          }),
        ];

        slot.replaceChildren(
          el("section", { class: "attention-box pulsing" },
            el("div", { style: "display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;" },
              el("h2", { class: "section-title", style: "color:#f0c05a;margin:0;" }, "🔔 Aguardando você (" + total + ")"),
              canPromptWindowsAlerts
                ? el("button", {
                    class: "small warn-btn",
                    onClick: () => { void toggleDesktopNotifications(); },
                  }, "🔔 Ativar alertas na bandeja do Windows")
                : null,
            ),
            el("div", { class: "attention-grid" }, ...cards),
          ),
        );
      }

      function renderRunCard(run) {
        const activeStage = run.stages.find((s) => s.status === "running" || s.status === "awaiting_approval")
          || run.stages.find((s) => s.key === run.currentStageId);
        const cardClasses = [
          "run-card",
          run.isLive ? "live" : "",
          run.pendingHuman ? "awaiting" : "",
          run.status === "blocked" ? "blocked" : "",
          selectedRunId === run.runId ? "selected" : "",
        ].filter(Boolean).join(" ");

        const rootStages = run.stages.filter((s) => !s.isNested);
        const nestedCount = run.stages.filter((s) => s.isNested).length + (run.nestedStagesTruncated || 0);

        const stepper = run.isLive
          ? el("div", { class: "stepper" },
              rootStages.map((s) =>
                el("span", {
                  class: "step-pill " + s.status,
                  title: s.title + (s.agentId ? " (" + s.agentId + ")" : "") + (s.durationMs ? " · " + formatDuration(s.durationMs) : ""),
                  onClick: (ev) => { ev.stopPropagation(); selectRun(run.runId, "stages"); },
                },
                  STAGE_ICON[s.status] || "·",
                  " ",
                  s.id,
                  s.attempt > 1 ? " ×" + s.attempt : "",
                ),
              ),
              nestedCount ? el("span", { class: "step-pill" }, "+" + nestedCount + " sub") : null,
            )
          : el("div", { class: "stepper" },
              el("span", { class: "step-pill " + run.status }, run.completedStages + "/" + run.totalStages + " etapas concluídas"),
            );

        const liveLine = run.isLive && (activeStage || run.pendingHuman)
          ? el("div", { class: "live-line" },
              el("span", null, run.pendingHuman
                ? "⏸ " + (HUMAN_KIND_LABEL[run.pendingHuman.kind] || run.pendingHuman.kind) + ": " + run.pendingHuman.summary
                : "↳ " + (activeStage.id) + (activeStage.agentId ? " (" + activeStage.agentId + ")" : "") + ": " + (activeStage.currentAction || "executando…")),
              activeStage && Number.isFinite(activeStage.contextPercent)
                ? el("span", { class: "ctx-tag" }, activeStage.contextPercent + "% ctx")
                : null,
            )
          : null;

        return el("article", { class: cardClasses, onClick: () => selectRun(run.runId) },
          el("div", { class: "run-top" },
            el("span", { class: "badge " + run.effectiveStatus }, STATUS_LABEL[run.effectiveStatus] || run.effectiveStatus),
            el("span", { class: "wf-tag" }, run.workflowId),
            run.worktreeBranch ? el("span", { class: "branch-tag" }, "⎇ " + run.worktreeBranch) : null,
            el("span", { class: "meta" },
              el("span", null, run.runId),
              el("span", null, formatDuration(run.durationMs)),
              el("span", null, formatCredits(run.usage)),
            ),
          ),
          el("p", { class: "task-text" }, run.task || "(sem descrição)"),
          stepper,
          liveLine,
        );
      }

      function renderMain() {
        if (!authenticated) return;
        const runsSlot = document.getElementById("runs-slot") || document.getElementById("main");
        const runs = getAllRuns();
        renderKpis(runs);
        syncRepoFilter(runs);
        renderAttentionSlot(runs);

        const repoFilter = document.getElementById("repo-filter").value;
        const statusFilter = document.getElementById("status-filter").value;
        const query = document.getElementById("search-input").value.trim().toLowerCase();

        const filtered = runs.filter((r) => {
          if (repoFilter && r.workingDirectory !== repoFilter) return false;
          if (statusFilter === "active" && !r.isLive) return false;
          if (statusFilter === "attention" && !r.pendingHuman && r.status !== "blocked") return false;
          if (statusFilter === "completed" && r.status !== "completed") return false;
          if (statusFilter === "failed" && r.status !== "failed" && r.status !== "aborted") return false;
          if (query) {
            const hay = (r.task + " " + r.workflowId + " " + r.runId + " " + r.repoName).toLowerCase();
            if (!hay.includes(query)) return false;
          }
          return true;
        });

        const nodes = [];

        if (!filtered.length) {
          nodes.push(el("div", { class: "empty" },
            "Nenhuma execução encontrada para o filtro atual. Inicie um processo com devx ou devx run para acompanhar ao vivo.",
          ));
          runsSlot.replaceChildren(...nodes);
          return;
        }

        const byRepo = new Map();
        for (const run of filtered) {
          const key = run.workingDirectory || "(sem diretório)";
          if (!byRepo.has(key)) byRepo.set(key, []);
          byRepo.get(key).push(run);
        }

        const sortedRepos = Array.from(byRepo.entries()).sort((a, b) => {
          const aLive = a[1].some((r) => r.isLive) ? 1 : 0;
          const bLive = b[1].some((r) => r.isLive) ? 1 : 0;
          if (aLive !== bLive) return bLive - aLive;
          return repoNameOf(a[0]).localeCompare(repoNameOf(b[0]));
        });

        for (const [repoDir, groupRuns] of sortedRepos) {
          const liveInGroup = groupRuns.filter((r) => r.isLive).length;
          nodes.push(
            el("section", { class: "repo-group" },
              el("div", { class: "repo-header" },
                el("span", { class: "repo-name" }, repoNameOf(repoDir)),
                liveInGroup ? el("span", { class: "badge running" }, liveInGroup + " ativo" + (liveInGroup > 1 ? "s" : "")) : null,
                el("span", { class: "repo-path", title: repoDir }, repoDir),
              ),
              el("div", { class: "run-list" }, groupRuns.map(renderRunCard)),
            ),
          );
        }

        runsSlot.replaceChildren(...nodes);
      }

      function markRunArtifactsStale(runId) {
        const prefix = runId + "::";
        for (const key of artifactCache.keys()) {
          if (key.startsWith(prefix)) staleArtifacts.add(key);
        }
        for (const key of inFlightArtifacts.keys()) {
          if (key.startsWith(prefix)) {
            staleArtifacts.add(key);
            pendingArtifactRevalidate.add(key);
          }
        }
      }

      function selectRun(runId, tab) {
        const switching = selectedRunId !== runId;
        selectedRunId = runId;
        if (tab) selectedTab = tab;
        if (switching) {
          runDetail = null;
          selectedArtifactKey = null;
          wasSelectedLive = false;
          lastDrawerSignature = "";
          artifactSeq += 1;
          inFlightArtifacts.clear();
          pendingArtifactRevalidate.clear();
        }
        document.getElementById("layout").classList.add("with-drawer");
        const drawer = document.getElementById("drawer");
        drawer.style.display = "block";
        if (!runDetail) {
          drawer.replaceChildren(el("div", { class: "empty" }, "Carregando " + runId + "…"));
        }
        renderMain();
        return loadRunDetail();
      }

      function closeDrawer() {
        selectedRunId = null;
        runDetail = null;
        selectedArtifactKey = null;
        wasSelectedLive = false;
        lastDrawerSignature = "";
        detailSeq += 1;
        artifactSeq += 1;
        inFlightArtifacts.clear();
        pendingArtifactRevalidate.clear();
        document.getElementById("layout").classList.remove("with-drawer");
        document.getElementById("drawer").style.display = "none";
        renderMain();
      }

      async function loadRunDetail() {
        const targetRunId = selectedRunId;
        if (!targetRunId || !authenticated) return;
        const seq = ++detailSeq;
        try {
          const data = await apiFetch("/api/runs/" + encodeURIComponent(targetRunId));
          if (seq !== detailSeq || selectedRunId !== targetRunId || data.runId !== targetRunId) return;
          const isNowLive = Boolean(data.live);
          const transitionedToFinished = wasSelectedLive && !isNowLive;
          if (isNowLive || transitionedToFinished) {
            markRunArtifactsStale(targetRunId);
          }
          wasSelectedLive = isNowLive;
          runDetail = data;
          renderDrawer();
          if (selectedTab === "artifacts" && selectedArtifactKey && (isNowLive || transitionedToFinished)) {
            void loadArtifact(targetRunId, selectedArtifactKey, true);
          }
        } catch (err) {
          if (err && err.message === "unauthorized") return;
          if (seq !== detailSeq || selectedRunId !== targetRunId) return;
          lastDrawerSignature = "";
          const drawer = document.getElementById("drawer");
          drawer.replaceChildren(el("div", { class: "empty" }, "Não foi possível carregar detalhes de " + targetRunId));
        }
      }

      async function loadArtifact(runId, key, backgroundRevalidate) {
        selectedArtifactKey = key;
        const cacheKey = runId + "::" + key;
        const isLive = Boolean(runDetail && runDetail.live);
        const isStale = staleArtifacts.has(cacheKey);
        if (!backgroundRevalidate && !isLive && !isStale && artifactCache.has(cacheKey)) {
          renderDrawer(true);
          return;
        }
        if (inFlightArtifacts.has(cacheKey)) {
          if (backgroundRevalidate || isStale) pendingArtifactRevalidate.add(cacheKey);
          if (!backgroundRevalidate) renderDrawer(true);
          return;
        }
        inFlightArtifacts.add(cacheKey);
        const seq = ++artifactSeq;
        artifactErrors.delete(cacheKey);
        if (!artifactCache.has(cacheKey)) renderDrawer(true);
        try {
          const data = await apiFetch("/api/runs/" + encodeURIComponent(runId) + "/artifacts/" + encodeURIComponent(key));
          if (selectedRunId !== runId) return;
          artifactCache.set(cacheKey, data);
          artifactErrors.delete(cacheKey);
          if (!pendingArtifactRevalidate.has(cacheKey)) staleArtifacts.delete(cacheKey);
          if (selectedArtifactKey === key) renderDrawer();
        } catch (err) {
          if (err && err.message === "unauthorized") return;
          if (seq !== artifactSeq || selectedRunId !== runId || selectedArtifactKey !== key) return;
          if (!artifactCache.has(cacheKey)) {
            artifactErrors.set(cacheKey, "Artefato ainda não disponível ou falha ao carregar.");
            renderDrawer(true);
          }
        } finally {
          inFlightArtifacts.delete(cacheKey);
          if (pendingArtifactRevalidate.delete(cacheKey) && selectedRunId === runId && selectedArtifactKey === key) {
            void loadArtifact(runId, key, true);
          }
        }
      }

      function renderDrawer(force) {
        const drawer = document.getElementById("drawer");
        if (!selectedRunId || !runDetail || runDetail.runId !== selectedRunId) return;
        if (!force && hasSelectionInside(drawer)) return;

        const cacheKey = selectedArtifactKey ? selectedRunId + "::" + selectedArtifactKey : "";
        const cachedArt = cacheKey ? artifactCache.get(cacheKey) : undefined;
        const artError = cacheKey ? artifactErrors.get(cacheKey) : undefined;
        const signature = JSON.stringify({
          runId: runDetail.runId,
          tab: selectedTab,
          artKey: selectedArtifactKey,
          live: runDetail.live,
          session: runDetail.session,
          artifacts: runDetail.artifacts,
          cachedArt,
          artError,
        });
        if (!force && signature === lastDrawerSignature) return;
        lastDrawerSignature = signature;

        const prevDrawerScroll = drawer.scrollTop;
        const prevCodeNode = drawer.querySelector("pre.code");
        const prevCodeScroll = prevCodeNode ? prevCodeNode.scrollTop : 0;

        const detailRunId = runDetail.runId;
        const live = runDetail.live;
        const session = runDetail.session;
        const status = (live && live.pendingHuman ? "awaiting_approval" : (live && live.status)) || (session && session.status) || "idle";
        const workflowId = (live && live.workflowId) || (session && session.workflowId) || "";
        const workingDirectory = (live && live.workingDirectory) || (session && session.workingDirectory) || "";
        const task = (live && live.task) || (session && session.task) || "";
        const usage = (live && live.usage) || (session && session.usage);
        const worktree = session && session.worktree;

        const head = el("div", { class: "drawer-head" },
          el("div", null,
            el("h3", { class: "drawer-title" }, repoNameOf(workingDirectory) + " · " + workflowId),
            el("div", { style: "font-family:var(--mono);font-size:12px;color:var(--muted);" },
              detailRunId + " · " + formatCredits(usage) + (worktree ? " · ⎇ " + worktree.branch : ""),
            ),
            el("p", { style: "margin:8px 0 0;font-size:13px;" }, task),
          ),
          el("div", { style: "display:flex;gap:6px;align-items:center;" },
            el("span", { class: "badge " + status }, STATUS_LABEL[status] || status),
            el("button", { class: "small", onClick: closeDrawer }, "✕"),
          ),
        );

        const tabs = el("div", { class: "tabs" },
          ["stages", "artifacts", "decisions"].map((t) => {
            const labels = { stages: "Etapas", artifacts: "Artefatos", decisions: "Decisões & Bloqueios" };
            return el("button", {
              class: "small tab-btn" + (selectedTab === t ? " active" : ""),
              onClick: () => {
                selectedTab = t;
                renderDrawer(true);
                if (t === "artifacts" && selectedArtifactKey && staleArtifacts.has(detailRunId + "::" + selectedArtifactKey)) {
                  void loadArtifact(detailRunId, selectedArtifactKey, true);
                }
              },
            }, labels[t]);
          }),
        );

        let body;
        if (selectedTab === "stages") {
          const stages = (live && live.stages && live.stages.length)
            ? live.stages
            : (session && session.stages ? session.stages.map((s) => ({
                key: s.id, id: s.id, title: s.title, status: s.status, attempt: s.attempts || 0,
                agentId: s.agent, durationMs: s.durationMs,
              })) : []);
          const stageRuns = (session && session.stageRuns) || [];
          body = el("div", null,
            el("div", { class: "section-title" },
              "Pipeline (" + stages.length + ")" + (live && live.nestedStagesTruncated ? " · +" + live.nestedStagesTruncated + " sub-etapas omitidas" : ""),
            ),
            ...stages.map((s) =>
              el("div", { class: "stage-row" },
                el("div", { class: "stage-row-head" },
                  el("span", null, (STAGE_ICON[s.status] || "·") + " " + s.id + (s.title && s.title !== s.id ? " — " + s.title : "")),
                  el("span", { class: "badge " + s.status }, STATUS_LABEL[s.status] || s.status),
                ),
                el("div", { class: "stage-row-meta" },
                  [
                    s.agentId ? "agente=" + s.agentId : null,
                    s.model ? "modelo=" + s.model : null,
                    s.attempt ? "tentativa=" + s.attempt : null,
                    s.durationMs ? formatDuration(s.durationMs) : null,
                    s.verdict ? "veredito=" + s.verdict + (s.verdictTarget ? "→" + s.verdictTarget : "") : null,
                    Number.isFinite(s.contextPercent) ? "ctx=" + s.contextPercent + "%" : null,
                  ].filter(Boolean).join(" · ") || "—",
                ),
                s.currentAction ? el("div", { class: "stage-row-meta", style: "color:#79c0ff;" }, "↳ " + s.currentAction) : null,
                s.error ? el("div", { class: "stage-row-meta", style: "color:#ff7b72;" }, "Erro: " + s.error) : null,
              ),
            ),
            stageRuns.length
              ? el("div", { style: "margin-top:14px;" },
                  el("div", { class: "section-title" }, "Execuções registradas (" + stageRuns.length + ")"),
                  ...stageRuns.map((sr) =>
                    el("div", { class: "stage-row" },
                      el("div", { class: "stage-row-head" },
                        el("span", { style: "font-family:var(--mono);font-size:12px;" }, (sr.callPath || sr.stageId) + " #" + sr.attempt),
                        el("span", { class: "badge " + (sr.status === "passed" ? "completed" : sr.status) }, sr.status),
                      ),
                      el("div", { class: "stage-row-meta" },
                        [
                          sr.agentId,
                          sr.model,
                          formatDuration(sr.durationMs),
                          sr.verdict ? sr.verdict + (sr.verdictTarget ? "→" + sr.verdictTarget : "") : null,
                        ].filter(Boolean).join(" · "),
                      ),
                      sr.error ? el("div", { class: "stage-row-meta", style: "color:#ff7b72;" }, sr.error) : null,
                    ),
                  ),
                )
              : null,
          );
        } else if (selectedTab === "artifacts") {
          const artifacts = runDetail.artifacts || [];
          if (!artifacts.length) {
            body = el("div", { class: "empty" }, "Nenhum artefato persistido nesta execução ainda.");
          } else {
            if (!selectedArtifactKey || !artifacts.some((a) => a.key === selectedArtifactKey)) {
              selectedArtifactKey = artifacts[0].key;
              void loadArtifact(detailRunId, selectedArtifactKey, true);
            }
            const curKey = detailRunId + "::" + selectedArtifactKey;
            const cached = artifactCache.get(curKey);
            const errText = artifactErrors.get(curKey);
            const metaLine = cached
              ? [cached.relativePath || null, cached.truncated ? "(conteúdo truncado em 256 KiB)" : null].filter(Boolean).join(" · ")
              : "";
            body = el("div", null,
              el("div", { class: "artifact-tabs" },
                artifacts.map((a) =>
                  el("button", {
                    class: "small tab-btn" + (selectedArtifactKey === a.key ? " active" : ""),
                    onClick: () => loadArtifact(detailRunId, a.key, false),
                  }, a.key),
                ),
              ),
              errText
                ? el("div", { class: "empty" },
                    el("div", null, errText),
                    el("button", { class: "small", style: "margin-top:8px;", onClick: () => loadArtifact(detailRunId, selectedArtifactKey, true) }, "Tentar novamente"),
                  )
                : cached
                  ? el("div", null,
                      metaLine ? el("div", { class: "stage-row-meta", style: "margin-bottom:6px;" }, metaLine) : null,
                      el("pre", { class: "code" }, cached.content || "(vazio)"),
                    )
                  : el("div", { class: "empty" }, "Carregando artefato…"),
            );
          }
        } else {
          const pending = live && live.pendingHuman;
          const blocker = (live && live.blocker) || (session && session.blocker);
          const decisions = (session && session.decisions) || [];
          const userInputs = (session && session.userInputs) || [];
          body = el("div", null,
            pending
              ? el("div", { class: "stage-row", style: "border-left:3px solid var(--amber);" },
                  el("div", { class: "stage-row-head" }, el("span", null, "Pedido humano pendente (" + (HUMAN_KIND_LABEL[pending.kind] || pending.kind) + ")")),
                  el("div", { class: "stage-row-meta" }, "Etapa: " + pending.stageId),
                  el("p", { style: "margin:6px 0 0;font-size:13px;" }, pending.summary),
                )
              : null,
            blocker
              ? el("div", { class: "stage-row", style: "border-left:3px solid var(--red);" },
                  el("div", { class: "stage-row-head" }, el("span", null, "Bloqueio registrado")),
                  el("p", { style: "margin:6px 0 4px;font-size:13px;" }, blocker.reason),
                  blocker.actionRequired ? el("div", { class: "stage-row-meta" }, "Ação: " + blocker.actionRequired) : null,
                  makeCopyCmd('devx resume ' + detailRunId + ' --feedback "<decisão>"'),
                )
              : null,
            worktree
              ? el("div", { class: "stage-row" },
                  el("div", { class: "stage-row-head" }, el("span", null, "Worktree Git (" + worktree.status + ")")),
                  el("div", { class: "stage-row-meta" }, "Branch: " + worktree.branch),
                  makeCopyCmd("devx worktree diff " + detailRunId),
                )
              : null,
            el("div", { class: "section-title", style: "margin-top:14px;" }, "Perguntas respondidas (" + userInputs.length + ")"),
            userInputs.length
              ? el("div", null, userInputs.map((ui) =>
                  el("div", { class: "stage-row" },
                    el("div", { class: "stage-row-meta" }, ui.stageId),
                    el("div", { style: "font-size:13px;margin:4px 0;" }, "Q: " + ui.question),
                    el("div", { style: "font-size:12px;color:#56d364;" }, "R: " + ui.answer),
                  ),
                ))
              : el("div", { class: "stage-row-meta" }, "(nenhuma)"),
            el("div", { class: "section-title", style: "margin-top:14px;" }, "Decisões de gate (" + decisions.length + ")"),
            decisions.length
              ? el("div", null, decisions.map((d) =>
                  el("div", { class: "stage-row" },
                    el("div", { class: "stage-row-head" },
                      el("span", null, d.stageId),
                      el("span", { class: "badge completed" }, d.action),
                    ),
                    d.feedback ? el("div", { class: "stage-row-meta" }, "Feedback: " + d.feedback) : null,
                  ),
                ))
              : el("div", { class: "stage-row-meta" }, "(nenhuma)"),
          );
        }

        drawer.replaceChildren(head, tabs, body);
        drawer.scrollTop = prevDrawerScroll;
        const nextCodeNode = drawer.querySelector("pre.code");
        if (nextCodeNode) nextCodeNode.scrollTop = prevCodeScroll;
      }

      async function refreshAll() {
        if (!authenticated || refreshInFlight) return;
        refreshInFlight = true;
        const gen = authGeneration;
        try {
          const nextOverview = await apiFetch("/api/overview?limit=40");
          if (gen !== authGeneration || !authenticated) return;
          overview = nextOverview;
          updateStatusDot(paused ? "paused" : "ok");
          document.getElementById("last-updated").textContent = "Atualizado " + new Date().toLocaleTimeString("pt-BR");
          renderMain();
          if (selectedRunId) {
            await loadRunDetail();
          }
        } catch (err) {
          if (err && err.message === "unauthorized") return;
          if (gen !== authGeneration || !authenticated) return;
          updateStatusDot("error");
        } finally {
          refreshInFlight = false;
        }
      }

      function schedulePoll() {
        if (pollTimer) pollTimer.stop();
        pollTimer = createTicker(1000, () => {
          if (paused || !authenticated || refreshInFlight) return;
          if (document.hidden) {
            hiddenPollTick += 1;
            if (hiddenPollTick < 3) return;
          }
          hiddenPollTick = 0;
          void refreshAll();
        });
      }

      async function toggleDesktopNotifications() {
        if (typeof Notification === "undefined") return;
        if (notifyEnabled) {
          notifyEnabled = false;
          try { window.localStorage && window.localStorage.setItem(NOTIFY_PREF_KEY, "0"); } catch {}
          syncNotifyButton();
          lastAttentionSignature = "";
          renderAttentionSlot(getAllRuns());
          return;
        }
        let perm = Notification.permission;
        if (perm === "default") {
          try { perm = await Notification.requestPermission(); } catch {}
        }
        if (perm === "granted") {
          notifyEnabled = true;
          try { window.localStorage && window.localStorage.setItem(NOTIFY_PREF_KEY, "1"); } catch {}
        }
        syncNotifyButton();
        lastAttentionSignature = "";
        renderAttentionSlot(getAllRuns());
      }

      notifyEnabled = loadNotifyPref();
      syncNotifyButton();

      const notifyBtn = document.getElementById("toggle-notify");
      if (notifyBtn) {
        notifyBtn.addEventListener("click", () => { void toggleDesktopNotifications(); });
      }
      if (typeof window.addEventListener === "function") {
        window.addEventListener("beforeunload", () => {
          if (pollTimer) pollTimer.stop();
          if (titleBlinkTimer) titleBlinkTimer.stop();
        });
      }

      document.getElementById("repo-filter").addEventListener("change", renderMain);
      document.getElementById("status-filter").addEventListener("change", renderMain);
      document.getElementById("search-input").addEventListener("input", renderMain);
      document.getElementById("refresh-now").addEventListener("click", () => { void refreshAll(); });
      document.getElementById("toggle-poll").addEventListener("click", (ev) => {
        paused = !paused;
        ev.target.textContent = paused ? "Retomar" : "Pausar";
        updateStatusDot(paused ? "paused" : "ok");
        if (!paused) void refreshAll();
      });
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden && !paused && authenticated) {
          hiddenPollTick = 0;
          void refreshAll();
        }
      });
      document.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape" && selectedRunId) closeDrawer();
      });

      const initialCred = consumeAuthFragment();
      (async function boot() {
        if (initialCred) {
          const ok = await exchangeForCookie(initialCred);
          if (!ok) {
            authenticated = false;
            showAuthGate("Link de acesso expirado ou inválido. Rode devx ui novamente ou cole o token de ~/.devx/ui.token.");
            schedulePoll();
            return;
          }
          authGeneration += 1;
        }
        await refreshAll();
        schedulePoll();
      })();
    })();
  </script>
</body>
</html>
`;
}
//# sourceMappingURL=page.js.map