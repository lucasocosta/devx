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
      color-scheme:dark;
      --bg:#0b1019; --surface:#131c29; --surface-2:#1b2737; --border:#29384b;
      --text:#eef4fc; --muted:#a1b1c6; --accent:#7abaff; --green:#53dfb2;
      --amber:#ffc56c; --red:#ff898c; --purple:#bdabff;
      --mono:ui-monospace,Consolas,monospace;
      --gutter:clamp(14px,3vw,54px);
    }
    :root[data-theme=light] {
      color-scheme:light;
      --bg:#f1f5fa; --surface:#fff; --surface-2:#eaf0f7; --border:#d1dce9;
      --text:#17243b; --muted:#516581; --accent:#175fc6; --green:#007354;
      --amber:#965400; --red:#bc293c; --purple:#6940bb;
    }
    * {box-sizing:border-box;min-width:0}
    body {margin:0;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
    button,input,select,textarea {
      background:var(--surface);color:inherit;border:1px solid var(--border);border-radius:8px;
      padding:8px 12px;font:inherit;font-size:13px;max-width:100%;transition:background .16s,border-color .16s;
    }
    button,summary,.clickable,.run-card {cursor:pointer}
    button {font-weight:550}
    button:hover,.clickable:hover,.run-card:hover {border-color:var(--accent);background-color:var(--surface-2)}
    :focus-visible {outline:2px solid var(--accent);outline-offset:2px}
    button:disabled {opacity:.55;cursor:wait}
    button.small {font-size:12px;padding:6px 10px}
    header,.brand,.toolbar,.repo-header,.run-top,.meta,.live-line,.progress,.drawer-head,.stage-row-head,.tabs,.artifact-tabs,.inbox-actions,.cmd-box,.switch {
      display:flex;align-items:center;gap:8px;flex-wrap:wrap;
    }
    header {background:var(--surface);border-bottom:1px solid var(--border);padding:14px var(--gutter)}
    .brand {font-weight:650;font-size:17px;letter-spacing:-.4px;margin-right:auto;gap:12px}
    .brand b {font:800 19px var(--mono);color:var(--accent);letter-spacing:-1px}
    .brand b:before {content:"›_";display:inline-block;background:var(--accent);color:var(--bg);padding:4px 6px;border-radius:7px;margin-right:8px}
    .dot {width:8px;height:8px;border-radius:50%;background:currentColor;color:var(--green);box-shadow:0 0 0 4px color-mix(in srgb,currentColor 13%,transparent)}
    .paused {color:var(--muted)}
    .waiting,.warn,.awaiting_approval,.warn-btn,.notify-on {color:var(--amber)}
    .error,.err,.danger,.blocked,.failed,.aborted {color:var(--red)}
    .running {color:var(--accent)}
    .completed,.ok {color:var(--green)}
    #last-updated,.stage-row-meta,.repo-path,.meta,.inbox-field-desc,.empty,.progress {color:var(--muted);font-size:12px}
    #last-updated {margin-right:10px}
    .layout {display:grid;grid-template-columns:minmax(0,1fr)}
    .with-drawer {grid-template-columns:minmax(0,1fr) clamp(420px,36vw,720px)}
    main {width:100%;max-width:1800px;margin:auto;padding:24px var(--gutter) 64px}
    .kpis {display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:20px}
    .kpi {display:flex;align-items:center;text-align:left;gap:14px;border-radius:14px;padding:16px;color:var(--muted);font-size:12px}
    .kpi strong {display:block;color:var(--text);font-size:clamp(19px,1.9vw,30px);line-height:1.2;letter-spacing:-.7px}
    .kpi i {color:var(--tone);background:color-mix(in srgb,currentColor 11%,transparent);font:22px/42px system-ui;text-align:center;width:42px;border-radius:12px}
    .kpi[aria-pressed=true] {border-color:var(--tone);background:color-mix(in srgb,var(--tone) 8%,var(--surface))}
    .toolbar {margin-bottom:22px}
    .toolbar input {flex:1 1 180px}
    .toolbar select {max-width:min(100%,235px)}
    .switch,.tabs {background:var(--surface-2);border-radius:10px;padding:4px;gap:3px}
    .switch button,.tabs button {background:transparent;border-color:transparent;color:var(--muted)}
    .switch [aria-pressed=true],.tabs .active,.artifact-tabs .active {background:var(--surface);color:var(--accent);box-shadow:0 1px 4px #0002}
    .section-title,summary,.lane-title {font-size:13px;font-weight:650;letter-spacing:.06em;text-transform:uppercase;margin:18px 0 12px}
    .attention-box {padding:16px;border:1px solid color-mix(in srgb,var(--amber) 42%,var(--border));border-radius:16px;background:color-mix(in srgb,var(--amber) 5%,var(--bg));margin-bottom:22px}
    .attention-grid,.run-list {display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,385px),1fr));gap:12px;align-items:start}
    .attention-grid {grid-template-columns:repeat(auto-fit,minmax(min(100%,430px),1fr))}
    .attention-card,.run-card,.auth-gate,.stage-row {background:var(--surface);border:1px solid var(--border);border-radius:13px;padding:16px;box-shadow:0 3px 8px #00000008}
    .attention-card {border-top:3px solid var(--amber)}
    .attention-card.blocked {border-top-color:var(--red);color:var(--text)}
    .attention-card>div:first-child {flex-wrap:wrap}
    pre,.cmd-box {font:12px/1.65 var(--mono);padding:12px;background:var(--bg);border:1px solid var(--border);border-radius:8px;overflow:auto;white-space:pre-wrap;max-height:260px}
    .cmd-box {margin-top:10px;flex-wrap:nowrap}
    .cmd-box code {flex:1;overflow:auto;white-space:nowrap}
    .inbox-textarea,.inbox-select,.inbox-input,.auth-gate input,.choice-btn {width:100%;margin:8px 0;background:var(--bg);text-align:left}
    .inbox-textarea {min-height:74px;resize:vertical}
    .inbox-actions,.inbox-field,.artifact-tabs {margin-top:12px}
    .primary,.approve {background:#225fc8;border-color:transparent;color:white}
    .approve {background:#087655}
    .primary:hover,.approve:hover {background:#184ca5}
    .inbox-msg,.badge,.warn-btn,.danger,.notify-on {background:color-mix(in srgb,currentColor 9%,transparent)}
    .inbox-msg {padding:10px;border-radius:8px;margin-top:10px}
    #receipt:not(:empty) {position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:4;
      width:max-content;max-width:90vw;background:var(--surface);border:1px solid currentColor;
      box-shadow:0 8px 30px #0003;border-radius:10px;padding:12px 18px}
    .repo-group {margin-bottom:22px}
    .repo-header {margin-bottom:9px}
    .repo-name {font-weight:650;font-size:15px}
    .repo-path {overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;font-family:var(--mono)}
    .run-card {transition:border-color .18s,box-shadow .18s;scroll-margin:20px;color:var(--text)}
    .run-card.selected {border-color:var(--accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--accent) 25%,transparent)}
    .run-card.awaiting {border-left:3px solid var(--amber)}
    .run-card.blocked {border-left:3px solid var(--red)}
    .badge,.chip {display:inline-block;border-radius:6px;padding:3px 7px;font:12px/1.5 var(--mono);max-width:100%}
    .badge {border-radius:20px;font:600 12px/1.5 system-ui;padding:3px 10px}
    .chip {background:var(--surface-2)}
    .wf-tag {color:var(--purple)}
    .branch-tag {color:var(--muted)}
    .task-text {font-size:15px;font-weight:600;margin:13px 0}
    .meta {gap:6px;font-family:var(--mono)}
    .meta>span:first-child {flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
    .progress {margin-top:14px}
    .track {display:block;flex:1;height:5px;background:var(--border);border-radius:8px;overflow:hidden}
    .track i {display:block;height:100%;background:currentColor;border-radius:inherit}
    .stepper {display:flex;align-items:center;flex-wrap:wrap;row-gap:6px;margin-top:12px;color:var(--muted)}
    .step-pill {display:flex;align-items:center;font:11px var(--mono)}
    .step-pill+.step-pill:before {content:"";width:14px;border-top:1px solid var(--border);margin:0 5px}
    .node {display:inline-grid;place-items:center;width:21px;height:21px;border:1px solid currentColor;border-radius:50%;margin-right:4px;flex:none}
    .running .node,.dot.waiting {animation:pulse 1.6s ease-in-out infinite}
    .attention-box.pulsing {animation:attention-pulse 1.8s ease-in-out infinite}
    @keyframes pulse {50% {box-shadow:0 0 0 4px color-mix(in srgb,currentColor 20%,transparent)}}
    @keyframes attention-pulse {50% {border-color:var(--red);box-shadow:0 0 0 3px color-mix(in srgb,var(--amber) 24%,transparent)}}
    .live-line {font-size:13px;border-top:1px solid var(--border);margin-top:14px;padding-top:12px;color:var(--muted)}
    .live-line>span:first-child {flex:1 1 160px}
    .live-line b {color:var(--accent)}
    .ctx-tag {display:flex;align-items:center;gap:6px;width:118px;font:11px var(--mono)}
    .board {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}
    .lane {background:color-mix(in srgb,var(--surface-2) 40%,transparent);padding:10px;border-radius:14px}
    .lane-title {margin:3px 4px 14px;font-size:12px}
    details {margin-top:22px;border-top:1px solid var(--border)}
    .compact,.lane .run-list {grid-template-columns:1fr;gap:7px}
    .compact .run-card {padding:10px 14px;display:grid;grid-template-columns:1fr 1.25fr 1fr;align-items:center;gap:6px 14px}
    .compact .stepper {display:none}
    .compact .task-text,.compact .progress,.compact .live-line {margin:0;font-size:13px}
    .compact .live-line {grid-column:2/-1;border:0;padding:0}
    .drawer {position:sticky;top:0;align-self:start;height:100dvh;overflow:auto;background:var(--surface);border-left:1px solid var(--border);padding:20px;box-shadow:-8px 0 24px #0001}
    .drawer-head,.stage-row-head {align-items:flex-start;justify-content:space-between;font-weight:600}
    .drawer-head>div:first-child {flex:1 1 220px}
    .drawer-title {font-size:17px;margin:0 0 6px}
    .drawer-head p {font-weight:400}
    .tabs {margin:18px 0;position:sticky;top:0;z-index:1}
    .tabs button {flex:auto}
    .stage-row {margin:10px 0;padding:12px;background:var(--bg)}
    .timeline {border-left:1px solid var(--border);padding-left:20px;margin-left:12px}
    .timeline .stage-row {position:relative}
    .timeline .node {position:absolute;left:-32px;top:12px;background:var(--surface)}
    .timeline .nested {margin-left:24px}
    .timeline .nested:before {position:absolute;content:"";width:13px;left:-46px;top:22px;border-top:1px solid var(--border)}
    .stage-row-meta,.stage-row .ctx-tag {margin-top:7px}
    .stage-row-meta {font-family:var(--mono)}
    pre.code {max-height:60dvh;tab-size:2}
    pre.nowrap {white-space:pre}
    .empty {padding:24px;text-align:center;border:1px dashed var(--border);border-radius:12px}
    .auth-gate {max-width:480px;margin:10vh auto;padding:24px}
    @media(max-width:1200px) {
      .with-drawer {grid-template-columns:1fr}
      .drawer {position:fixed;right:0;width:min(100%,540px);z-index:3;box-shadow:-12px 0 40px #0004}
    }
    @media(max-width:900px) {
      .board,.compact .run-card {grid-template-columns:1fr}
      .compact .live-line {grid-column:auto}
      .kpi i {display:none}
      .kpi {padding:12px}
    }
    @media(max-width:640px) {
      .kpis {grid-template-columns:1fr 1fr;gap:8px}
      .brand {width:100%}
      .toolbar select {flex:1;max-width:48%}
      .toolbar input {flex-basis:100%}
      .drawer,.attention-box {padding:12px}
    }
    .flows {display:grid;gap:16px}
    .flow {container-type:inline-size;padding:18px;cursor:default}
    .flow:hover {background:var(--surface);border-color:var(--border)}
    .flow.selected:hover {border-color:var(--accent)}
    .flow .meta {margin-left:auto}
    .flow .meta>span:first-child {flex:auto;max-width:180px}
    .flow-heading,.flow-tools,.flow-label,.waypoints {display:flex;align-items:center;gap:8px;flex-wrap:wrap}
    .flow-heading {margin:12px 0;justify-content:space-between}
    .flow-heading .task-text {margin:0;flex:1 1 260px;font-size:16px}
    .flow-tools {justify-content:space-between}
    .flow-tools .progress {flex:1 1 140px;max-width:340px;margin:0}
    .position {font:600 13px/1.5 system-ui;letter-spacing:0}
    .rail {display:flex;gap:32px;overflow-x:auto;padding:16px 7px 12px;scrollbar-width:thin;scrollbar-color:var(--border) transparent}
    .station {flex:1 0 204px;position:relative}
    .flow-step,.human-link {width:100%;display:grid;gap:7px;text-align:left}
    .flow-step {padding:13px;background:var(--bg);border-radius:12px;color:var(--text);font-weight:450}
    .flow-label {justify-content:space-between;font-size:11px;color:var(--muted)}
    .kind-tag {padding:2px 6px;background:var(--surface-2);border-radius:5px;color:var(--text)}
    .flow-label b {color:var(--tone);font-size:10px;letter-spacing:.04em;text-transform:uppercase}
    .flow-name {display:flex;align-items:center;gap:5px;font-size:14px}
    .flow-name .node {color:var(--tone);font-size:12px}
    .flow-agent,.flow-action,.route {font-size:12px}
    .flow-agent {color:var(--muted);font-family:var(--mono)}
    .flow-action {border-top:1px solid var(--border);padding-top:7px}
    .route {color:var(--purple);justify-self:start}
    .station,.waypoint,.wire {--tone:var(--muted)}
    [data-state=running] {--tone:var(--accent)}
    [data-state=awaiting_approval] {--tone:var(--amber)}
    [data-state=completed] {--tone:var(--green)}
    [data-state=blocked],[data-state=failed],[data-state=aborted] {--tone:var(--red)}
    .here>.flow-step,.waypoint.here {border-color:var(--tone);background:color-mix(in srgb,var(--tone) 8%,var(--surface))}
    .here>.flow-step {box-shadow:0 0 0 3px color-mix(in srgb,var(--tone) 15%,transparent)}
    .here.live>.flow-step {animation:ring 2s ease-in-out infinite}
    @keyframes ring {50% {box-shadow:0 0 0 6px color-mix(in srgb,var(--tone) 22%,transparent)}}
    .wire {position:absolute;top:46px;left:-32px;width:32px;height:2px;background:var(--border);pointer-events:none}
    .wire:after {content:"";position:absolute;right:5px;top:-3px;width:6px;height:6px;transform:rotate(45deg);border:solid var(--tone);border-width:2px 2px 0 0}
    .wire.moving:before {content:"";position:absolute;top:-1px;width:6px;height:4px;border-radius:5px;background:var(--tone);animation:travel 1.2s linear infinite}
    @keyframes travel {to {transform:translateX(20px)}}
    .branches {margin:0 0 0 12px;padding-left:15px;border-left:1px solid var(--border)}
    .branches>.station {padding-top:16px}
    .branches .wire {width:15px;left:-16px;top:49px}
    .branches .moving:before {width:4px;animation-name:branch-travel}
    @keyframes branch-travel {to {transform:translateX(8px)}}
    .human-link {position:relative;margin-top:12px;color:var(--amber);border-color:currentColor;font-size:12px}
    .human-link:before {content:"";position:absolute;left:18px;top:-13px;height:12px;border-left:1px dashed currentColor}
    .locator {background:var(--bg);border-radius:10px;padding:12px;margin:12px 0}
    .locator .section-title {margin:0 0 6px;font-size:11px;color:var(--muted)}
    .waypoints {margin-top:10px;gap:5px}
    .waypoint {padding:5px 8px;font:12px var(--mono);color:var(--tone)}
    .waypoint[aria-pressed=true],.timeline .target {outline:2px solid var(--accent);outline-offset:2px}
    .timeline .target {background:color-mix(in srgb,var(--accent) 10%,var(--bg))}
    .activity-box {margin-top:14px;border:1px solid var(--border);border-radius:12px;background:var(--bg);padding:0 12px 10px}
    .activity-box>summary {margin:0;padding:10px 0;font-size:12px;display:flex;align-items:center;justify-content:space-between;gap:8px}
    .activity-list {display:grid;gap:6px;max-height:260px;overflow:auto;padding-top:4px}
    .activity-row {display:grid;grid-template-columns:auto auto minmax(0,1fr);align-items:baseline;gap:6px 8px;padding:6px 8px;border-radius:8px;background:var(--surface);border:1px solid var(--border);font-size:12px}
    .activity-time {font-family:var(--mono);font-size:11px;color:var(--muted);white-space:nowrap}
    .activity-tool {font-family:var(--mono);font-size:11px;padding:1px 6px;border-radius:5px;background:var(--surface-2);color:var(--accent);white-space:nowrap}
    .activity-label {font-family:var(--mono);font-size:12px;overflow-wrap:anywhere}
    .diff-bar {display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px}
    .diff-bar select {flex:1 1 200px}
    .diff-stats {display:flex;align-items:center;gap:6px;font:600 12px var(--mono)}
    .diff-add-count {color:var(--green)}
    .diff-del-count {color:var(--red)}
    .diff-notice {font-size:12px;padding:8px 10px;border-radius:8px;margin-bottom:10px;border:1px solid color-mix(in srgb,var(--amber) 45%,var(--border));background:color-mix(in srgb,var(--amber) 8%,var(--bg));color:var(--amber)}
    .diff-file {margin:10px 0;border:1px solid var(--border);border-radius:10px;background:var(--bg);overflow:hidden}
    .diff-file>summary {margin:0;padding:8px 12px;background:var(--surface-2);font:500 12px var(--mono);letter-spacing:0;text-transform:none;display:flex;align-items:center;gap:8px;justify-content:space-between}
    .diff-file-path {flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .diff-code {font:12px/1.55 var(--mono);overflow-x:auto;padding:4px 0;max-height:420px;overflow-y:auto}
    .diff-line {padding:1px 12px;white-space:pre;min-width:max-content}
    .diff-line.diff-add {background:color-mix(in srgb,var(--green) 14%,transparent);color:var(--green)}
    .diff-line.diff-del {background:color-mix(in srgb,var(--red) 14%,transparent);color:var(--red)}
    .diff-line.diff-hunk {background:color-mix(in srgb,var(--accent) 11%,transparent);color:var(--accent);font-weight:600}
    .diff-line.diff-meta {color:var(--muted)}
    .diff-line.diff-ctx {color:var(--text)}
    .steer-box {margin-top:16px;padding:12px;border:1px solid color-mix(in srgb,var(--accent) 40%,var(--border));border-radius:12px;background:var(--bg)}
    .steer-head {display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;font-size:12px;font-weight:600}
    .steer-box textarea {width:100%;min-height:64px;resize:vertical;margin:6px 0;background:var(--surface)}
    .steer-foot {display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
    .steer-status {font-size:12px;color:var(--muted)}
    .modal-backdrop {position:fixed;inset:0;z-index:10;background:color-mix(in srgb,var(--bg) 72%,transparent);backdrop-filter:blur(4px);display:grid;place-items:center;padding:16px}
    .modal-card {width:min(620px,100%);max-height:90dvh;overflow:auto;background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:20px;box-shadow:0 20px 60px #0006}
    .modal-head {display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:14px}
    .modal-head h3 {margin:0;font-size:17px}
    .field-group {margin:12px 0}
    .field-group label {display:block;font-size:12px;font-weight:600;color:var(--muted);margin-bottom:5px}
    .field-row {display:flex;gap:8px;align-items:center;flex-wrap:wrap}
    .field-row input,.field-row select {flex:1 1 220px}
    .modal-card textarea {width:100%;min-height:90px;resize:vertical;background:var(--bg)}
    .modal-card input[type=text],.modal-card select {width:100%;background:var(--bg)}
    .canonical-pill {font:12px var(--mono);padding:8px 10px;border-radius:8px;background:var(--bg);border:1px solid var(--border);margin-top:6px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
    .wt-panel,.resume-box {margin:12px 0;padding:12px;border:1px solid var(--border);border-radius:12px;background:var(--surface-2)}
    .wt-panel-head {display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;font-size:13px;font-weight:600}
    .wt-confirm-row {display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px}
    .wt-confirm-row input {flex:1 1 180px;background:var(--bg)}
    .job-banner {display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:10px 14px;border-radius:12px;background:color-mix(in srgb,var(--accent) 10%,var(--surface));border:1px solid color-mix(in srgb,var(--accent) 40%,var(--border));margin-bottom:14px;font-size:13px}
    @container (max-width:520px) {
      .rail {flex-direction:column;gap:26px}
      .station {flex:auto}
      .rail>.station>.wire {transform:rotate(90deg);top:-14px;left:8px;width:26px}
      .flow .meta {margin:0;width:100%}
    }
    @media(prefers-reduced-motion:reduce) {
      * {animation:none!important;transition:none!important}
    }
  </style>
</head>
<body>
  <header>
    <div class="brand"><b>devx</b> Torre de Controle</div>
    <button id="new-run-btn" class="small primary" title="Iniciar novo workflow pela Web UI">+ Nova execução</button>
    <span id="status-dot" class="dot"></span><span id="last-updated"></span>
    <button id="toggle-notify" class="small" title="Receber notificações do navegador">Alertas</button>
    <button id="toggle-poll" class="small">Pausar</button>
    <button id="refresh-now" class="small" title="Atualizar (R)">↻ Atualizar</button>
    <button id="theme" class="small" title="Alternar tema"></button>
  </header>
  <div id="launch-modal-root"></div>
  <div id="auth-container" style="display:none;"></div>
  <div id="layout" class="layout">
    <main id="main">
      <div class="kpis" id="kpis"></div>
      <div id="attention-slot"></div>
      <div id="receipt" role="status"></div>
      <div class="toolbar">
        <select id="repo-filter" aria-label="Repositório"><option value="">Todos os repositórios</option></select>
        <select id="status-filter" aria-label="Status">
          <option value="all">Todos os status</option>
          <option value="active">Somente ativos</option>
          <option value="attention">Aguardando ou bloqueados</option>
          <option value="waiting">Aguardando você</option>
          <option value="blocked">Bloqueados</option>
          <option value="credits">Com consumo de créditos</option>
          <option value="completed">Concluídos</option>
          <option value="failed">Falhas ou abortados</option>
        </select>
        <input id="search-input" type="search" aria-label="Buscar execuções" placeholder="Buscar tarefa, workflow, branch ou ID  /" />
        <div class="switch" id="views" role="group" aria-label="Visualização"></div>
      </div>
      <div id="runs-slot"></div>
      <div class="stage-row-meta">/ Buscar · J / K Navegar · R Atualizar · Esc Fechar</div>
    </main>
    <aside id="drawer" class="drawer" aria-label="Detalhes da execução" style="display:none;"></aside>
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
      let wrapArtifact = true;
      let runDetail = null;
      const historicalFlows = new Map();
      let selectedStage = null;
      let jumpToStage = false;
      let detailSeq = 0;
      let artifactSeq = 0;
      let lastDrawerSignature = "";
      let wasSelectedLive = false;
      let artifactCache = new Map();
      let artifactErrors = new Map();
      let inFlightArtifacts = new Set();
      let staleArtifacts = new Set();
      let pendingArtifactRevalidate = new Set();
      let activityExpanded = true;
      let diffCache = new Map();
      let diffErrors = new Map();
      let inFlightDiffs = new Map();
      let diffScopeByRun = new Map();
      let diffSeq = 0;
      let steerDrafts = new Map();
      let steerCommandIds = new Map();
      let steerUiState = new Map();
      let steerActiveToken = new Map();
      let steerTokenSeq = 0;
      let steerBoxKey = "";
      let abortConfirmRunId = null;
      let resumeDrafts = new Map();
      let resumeClientReqIds = new Map();
      let resumeBusy = new Set();
      let wtDiscardOpenFor = null;
      let wtDiscardInput = new Map();
      let wtActionBusy = new Set();
      let wtActionMessage = new Map();
      let launchModalOpen = false;
      let launchModalSeq = 0;
      let launchResolveSeq = 0;
      let launchCatalogProjects = [];
      let launchSelectedProject = null;
      let launchCustomCwd = "";
      let launchWorkflowId = "";
      let launchTask = "";
      let launchWorktree = true;
      let launchAutopilot = false;
      let catalogAutopilotAllowed = true;
      let launchClientReqId = "";
      let launchResolving = false;
      let launchSubmitting = false;
      let launchError = "";
      let launchLoading = false;
      let resumeAutopilot = new Map();
      let autopilotBusy = new Set();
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

      function generateUuidV4() {
        try {
          if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
            return crypto.randomUUID();
          }
          if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
            const bytes = new Uint8Array(16);
            crypto.getRandomValues(bytes);
            bytes[6] = (bytes[6] & 0x0f) | 0x40;
            bytes[8] = (bytes[8] & 0x3f) | 0x80;
            const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
            return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
          }
        } catch {}
        return "00000000-0000-4000-8000-" + String(Date.now()).padStart(12, "0").slice(-12);
      }

      async function apiPostSteer(runId, payload, retried) {
        const gen = authGeneration;
        const usedProof = getOriginProof();
        const headers = { "Content-Type": "application/json; charset=utf-8" };
        if (usedProof) headers["X-Devx-Ui-Proof"] = usedProof;
        const res = await fetch("/api/runs/" + encodeURIComponent(runId) + "/steer", {
          method: "POST",
          credentials: "same-origin",
          headers,
          body: JSON.stringify(payload),
          cache: "no-store",
        });
        if (res.status === 401) {
          const currentProof = getOriginProof();
          if (!retried && gen === authGeneration && currentProof && currentProof !== usedProof) {
            return apiPostSteer(runId, payload, true);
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

      async function apiPostJson(url, payload, retried) {
        const gen = authGeneration;
        const usedProof = getOriginProof();
        const headers = { "Content-Type": "application/json; charset=utf-8" };
        if (usedProof) headers["X-Devx-Ui-Proof"] = usedProof;
        const res = await fetch(url, {
          method: "POST",
          credentials: "same-origin",
          headers,
          body: JSON.stringify(payload || {}),
          cache: "no-store",
        });
        if (res.status === 401) {
          const currentProof = getOriginProof();
          if (!retried && gen === authGeneration && currentProof && currentProof !== usedProof) {
            return apiPostJson(url, payload, true);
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

      function closeLaunchModal() {
        launchModalSeq += 1;
        launchModalOpen = false;
        launchResolving = false;
        launchSubmitting = false;
        launchError = "";
        const root = document.getElementById("launch-modal-root");
        if (root) root.replaceChildren();
      }

      function applyLaunchProject(proj) {
        launchSelectedProject = proj;
        launchClientReqId = "";
        if (proj) {
          launchCustomCwd = proj.canonicalRoot;
          const wfs = proj.workflows || [];
          if (!wfs.some((w) => w.id === launchWorkflowId)) {
            const preferred = wfs.find((w) => w.id === "feature") || wfs[0];
            launchWorkflowId = preferred ? preferred.id : "";
          }
          launchWorktree = Boolean(proj.isGit && proj.isClean);
        }
      }

      async function openLaunchModal() {
        if (!authenticated) return;
        const modalSeq = ++launchModalSeq;
        launchModalOpen = true;
        launchError = "";
        launchLoading = true;
        launchClientReqId = "";
        renderLaunchModal();
        const gen = authGeneration;
        try {
          const data = await apiFetch("/api/catalog");
          if (!authenticated || gen !== authGeneration || !launchModalOpen || modalSeq !== launchModalSeq) return;
          launchCatalogProjects = Array.isArray(data.projects) ? data.projects : [];
          catalogAutopilotAllowed = data.autopilotAllowed !== false;
          if (!catalogAutopilotAllowed) launchAutopilot = false;
          if (!launchSelectedProject && launchCatalogProjects.length > 0) {
            applyLaunchProject(launchCatalogProjects[0]);
          } else if (launchSelectedProject) {
            const refreshed = launchCatalogProjects.find((p) => p.canonicalRoot === launchSelectedProject.canonicalRoot);
            if (refreshed) applyLaunchProject(refreshed);
          }
        } catch (err) {
          if (err && err.message === "unauthorized") return;
          if (modalSeq !== launchModalSeq) return;
          launchError = "Não foi possível carregar o catálogo de projetos.";
        } finally {
          if (modalSeq === launchModalSeq) {
            launchLoading = false;
            if (launchModalOpen) renderLaunchModal();
          }
        }
      }

      async function resolveCustomLaunchPath() {
        if (!authenticated || launchSubmitting || !launchCustomCwd.trim()) return;
        const modalSeq = launchModalSeq;
        const resolveSeq = ++launchResolveSeq;
        const gen = authGeneration;
        launchError = "";
        launchResolving = true;
        renderLaunchModal();
        try {
          const res = await apiPostJson("/api/catalog/resolve", { cwd: launchCustomCwd.trim() });
          if (
            res.status === 401 ||
            !authenticated ||
            gen !== authGeneration ||
            modalSeq !== launchModalSeq ||
            resolveSeq !== launchResolveSeq
          ) {
            return;
          }
          if (res.status === 200 && res.data && res.data.ok && res.data.project) {
            const proj = res.data.project;
            const idx = launchCatalogProjects.findIndex((p) => p.canonicalRoot === proj.canonicalRoot);
            if (idx >= 0) launchCatalogProjects[idx] = proj;
            else launchCatalogProjects.unshift(proj);
            applyLaunchProject(proj);
            launchError = "";
          } else {
            launchSelectedProject = null;
            launchError = (res.data && res.data.error) || "Não foi possível validar o diretório informado.";
          }
        } catch {
          if (modalSeq !== launchModalSeq || resolveSeq !== launchResolveSeq) return;
          launchError = "Falha de rede ao validar pasta.";
        } finally {
          if (modalSeq === launchModalSeq && resolveSeq === launchResolveSeq) {
            launchResolving = false;
            if (launchModalOpen) renderLaunchModal();
          }
        }
      }

      async function pollJobUntilStarted(jobId) {
        const gen = authGeneration;
        for (let i = 0; i < 20; i++) {
          await new Promise((r) => setTimeout(r, 350));
          if (!authenticated || gen !== authGeneration) return;
          try {
            const job = await apiFetch("/api/jobs/" + encodeURIComponent(jobId));
            if (!authenticated || gen !== authGeneration) return;
            // Verifica falhas primeiro (em resume, job.runId já vem preenchido enquanto status === "starting"!)
            if (job && (job.status === "failed" || job.status === "aborted")) {
              showReceipt({ status: "warn", message: "⚠ " + (job.error || "Execução falhou ao iniciar.") });
              await refreshAll();
              return;
            }
            if (job && job.runId && job.status && job.status !== "starting") {
              await refreshAll();
              selectRun(job.runId, "stages");
              return;
            }
          } catch (err) {
            if (err && err.message === "unauthorized") return;
          }
        }
        await refreshAll();
      }

      async function submitLaunchRun() {
        if (!authenticated || launchSubmitting || launchResolving || !launchSelectedProject) return;
        const wf = (launchSelectedProject.workflows || []).find((w) => w.id === launchWorkflowId);
        if (!wf) {
          launchError = "Selecione um workflow válido.";
          renderLaunchModal();
          return;
        }
        if (!launchTask.trim()) {
          launchError = "Descreva a tarefa a executar.";
          renderLaunchModal();
          return;
        }
        const modalSeq = launchModalSeq;
        const gen = authGeneration;
        const submittedRepoName = launchSelectedProject.repoName;
        if (!launchClientReqId) launchClientReqId = generateUuidV4();
        launchSubmitting = true;
        launchError = "";
        renderLaunchModal();
        try {
          const canWt = Boolean(launchSelectedProject.isGit && launchSelectedProject.isClean);
          const res = await apiPostJson("/api/runs", {
            catalogId: launchSelectedProject.catalogId,
            workflowId: wf.id,
            revision: wf.revision,
            task: launchTask.trim(),
            worktree: canWt && launchWorktree,
            autopilot: Boolean(catalogAutopilotAllowed && launchAutopilot),
            clientRequestId: launchClientReqId,
          });
          if (res.status === 401 || !authenticated || gen !== authGeneration) return;
          if ((res.status === 202 || res.status === 200) && res.data && res.data.ok && res.data.job) {
            const job = res.data.job;
            if (modalSeq === launchModalSeq) {
              launchTask = "";
              launchClientReqId = "";
              closeLaunchModal();
            }
            showReceipt({ status: "accepted", message: "▶ Execução iniciada (" + wf.id + " em " + submittedRepoName + ")…" });
            void refreshAll();
            void pollJobUntilStarted(job.jobId);
            return;
          }
          if (modalSeq !== launchModalSeq) return;
          const errMap = {
            max_concurrent_jobs_reached: "Limite global de execuções simultâneas atingido.",
            max_concurrent_project_jobs_reached: "Limite de execuções simultâneas neste projeto atingido.",
            project_busy_without_worktree: "Já existe uma execução ativa neste projeto sem worktree isolada.",
            workflow_revision_mismatch: "O workflow foi alterado em disco; clique em Validar pasta novamente.",
            git_tree_dirty: "O repositório Git tem alterações pendentes; desmarque --worktree ou faça commit.",
            not_a_git_repo: "A pasta não é um repositório Git para usar --worktree.",
            autopilot_blocked_by_governance: "Piloto automático bloqueado pela política de governança.",
          };
          const code = res.data && res.data.error;
          launchError = errMap[code] || (typeof code === "string" ? code : "Erro HTTP " + res.status);
        } catch {
          if (modalSeq !== launchModalSeq) return;
          launchError = "Falha de rede ao iniciar execução.";
        } finally {
          if (modalSeq === launchModalSeq) {
            launchSubmitting = false;
            if (launchModalOpen) renderLaunchModal();
          }
        }
      }

      function renderLaunchModal() {
        const root = document.getElementById("launch-modal-root");
        if (!root) return;
        if (!launchModalOpen) {
          root.replaceChildren();
          return;
        }
        const proj = launchSelectedProject;
        const wfs = (proj && proj.workflows) || [];
        const canWt = Boolean(proj && proj.isGit && proj.isClean);
        const card = el("div", { class: "modal-card", role: "dialog", "aria-modal": "true", "aria-label": "Nova execução" },
          el("div", { class: "modal-head" },
            el("h3", null, "Iniciar nova execução"),
            el("button", { class: "small", onClick: closeLaunchModal, "aria-label": "Fechar" }, "✕"),
          ),
          launchLoading
            ? el("div", { class: "empty" }, "Carregando projetos recentes…")
            : el("div", null,
                launchCatalogProjects.length
                  ? el("div", { class: "field-group" },
                      el("label", null, "Projetos recentes"),
                      el("select", {
                        disabled: launchSubmitting,
                        onChange: (ev) => {
                          const found = launchCatalogProjects.find((p) => p.catalogId === ev.target.value);
                          if (found) {
                            launchResolveSeq += 1;
                            launchResolving = false;
                            applyLaunchProject(found);
                            renderLaunchModal();
                          }
                        },
                      },
                        launchCatalogProjects.map((p) =>
                          el("option", {
                            value: p.catalogId,
                            selected: proj && proj.catalogId === p.catalogId ? "" : false,
                          }, p.repoName + " — " + p.canonicalRoot),
                        ),
                      ),
                    )
                  : null,
                el("div", { class: "field-group" },
                  el("label", null, "Ou informe o caminho absoluto de outra pasta local"),
                  el("div", { class: "field-row" },
                    el("input", {
                      type: "text",
                      value: launchCustomCwd,
                      disabled: launchSubmitting,
                      placeholder: "/caminho/absoluto/do/projeto",
                      onInput: (ev) => {
                        launchCustomCwd = ev.target.value;
                        launchClientReqId = "";
                        launchResolveSeq += 1;
                        if (launchResolving) {
                          launchResolving = false;
                          const valBtn = document.getElementById("launch-validate-btn");
                          if (valBtn && !launchSubmitting) valBtn.disabled = false;
                        }
                        if (launchSelectedProject && launchSelectedProject.canonicalRoot !== ev.target.value.trim()) {
                          launchSelectedProject = null;
                          const startBtn = document.getElementById("launch-submit-btn");
                          if (startBtn) startBtn.disabled = true;
                        }
                      },
                      onKeydown: (ev) => { if (ev.key === "Enter") { ev.preventDefault(); void resolveCustomLaunchPath(); } },
                    }),
                    el("button", { id: "launch-validate-btn", class: "small", disabled: launchResolving || launchSubmitting, onClick: () => { void resolveCustomLaunchPath(); } }, launchResolving ? "Validando…" : "Validar pasta"),
                  ),
                  proj
                    ? el("div", { class: "canonical-pill" },
                        el("span", null, "Raiz confirmada: " + proj.canonicalRoot),
                        el("span", { class: "badge " + (canWt ? "completed" : proj.isGit ? "awaiting_approval" : "paused") },
                          canWt ? "Git limpo" : proj.isGit ? "Git sujo" : "Sem Git",
                        ),
                      )
                    : null,
                ),
                proj
                  ? el("div", null,
                      el("div", { class: "field-group" },
                        el("label", null, "Workflow (" + wfs.length + " disponíveis)"),
                        el("select", {
                          onChange: (ev) => {
                            launchWorkflowId = ev.target.value;
                            launchClientReqId = "";
                          },
                        },
                          wfs.map((w) =>
                            el("option", {
                              value: w.id,
                              selected: w.id === launchWorkflowId ? "" : false,
                            }, w.id + " — " + w.name + " (" + w.stageCount + " etapas · " + w.sourceKind + ")"),
                          ),
                        ),
                      ),
                      el("div", { class: "field-group" },
                        el("label", null, "Tarefa"),
                        (() => {
                          const ta = el("textarea", {
                            placeholder: "Descreva o que os agentes devem implementar ou investigar…",
                            maxlength: "8192",
                            onInput: (ev) => {
                              launchTask = ev.target.value;
                              launchClientReqId = "";
                            },
                          });
                          ta.value = launchTask;
                          return ta;
                        })(),
                      ),
                      el("div", { class: "field-group" },
                        el("label", { style: "display:flex;align-items:center;gap:8px;cursor:pointer;color:var(--text);" },
                          (() => {
                            const cb = el("input", {
                              type: "checkbox",
                              disabled: !canWt,
                              onChange: (ev) => { launchWorktree = Boolean(ev.target.checked); },
                            });
                            cb.checked = canWt && launchWorktree;
                            return cb;
                          })(),
                          "Isolar em worktree Git (--worktree, mantém branch para revisão antes de aplicar)",
                        ),
                        !canWt
                          ? el("div", { class: "stage-row-meta" },
                              proj.isGit
                                ? "Worktree indisponível porque o repositório tem alterações não commitadas; será executado na árvore atual."
                                : "Pasta sem repositório Git; será executado localmente.",
                            )
                          : null,
                      ),
                      el("div", { class: "field-group" },
                        el("label", { style: "display:flex;align-items:center;gap:8px;cursor:pointer;color:var(--text);" },
                          (() => {
                            const cb = el("input", {
                              type: "checkbox",
                              disabled: !catalogAutopilotAllowed || launchSubmitting,
                              onChange: (ev) => {
                                launchAutopilot = Boolean(ev.target.checked);
                                launchClientReqId = "";
                              },
                            });
                            cb.checked = Boolean(catalogAutopilotAllowed && launchAutopilot);
                            return cb;
                          })(),
                          "⚡ Piloto automático (aprova permissões comuns automaticamente; gates e regras protegidas continuam exigindo aprovação)",
                        ),
                        !catalogAutopilotAllowed
                          ? el("div", { class: "stage-row-meta" }, "Bloqueado pela política de governança (approve-all desabilitado).")
                          : null,
                      ),
                    )
                  : el("div", { class: "stage-row-meta" }, "Informe uma pasta local e clique em Validar pasta para listar os workflows."),
                launchError ? el("div", { class: "inbox-msg warn" }, launchError) : null,
                el("div", { class: "inbox-actions", style: "justify-content:flex-end;" },
                  el("button", { class: "small", onClick: closeLaunchModal }, "Cancelar"),
                  el("button", {
                    id: "launch-submit-btn",
                    class: "small primary",
                    disabled: launchSubmitting || launchResolving || !proj || !wfs.length,
                    onClick: () => { void submitLaunchRun(); },
                  }, launchSubmitting ? "Iniciando…" : "▶ Iniciar execução"),
                ),
              ),
        );
        const backdrop = el("div", {
          class: "modal-backdrop",
          onClick: (ev) => { if (ev.target === backdrop) closeLaunchModal(); },
        }, card);
        root.replaceChildren(backdrop);
      }

      async function abortSupervisedRun(runId) {
        if (!authenticated) return;
        abortConfirmRunId = null;
        renderDrawer(true);
        try {
          const res = await apiPostJson("/api/runs/" + encodeURIComponent(runId) + "/abort", {});
          if (res.status === 401 || !authenticated) return;
          if (res.status === 202 && res.data && res.data.ok) {
            showReceipt({ status: "accepted", message: "⏹ Interrupção enviada ao processo supervisionado…" });
            void refreshAll();
          } else {
            showReceipt({
              status: "warn",
              message: "⚠ " + ((res.data && res.data.error === "not_supervised")
                ? "Esta execução foi iniciada no terminal e só pode ser interrompida lá (Ctrl+C)."
                : (res.data && res.data.error) || "Falha ao parar execução."),
            });
          }
        } catch {
          showReceipt({ status: "warn", message: "⚠ Falha de rede ao enviar parada." });
        }
      }

      async function toggleRunAutopilot(runId, nextEnabled) {
        if (!authenticated || autopilotBusy.has(runId)) return;
        autopilotBusy.add(runId);
        renderDrawer(true);
        try {
          const res = await apiPostJson("/api/runs/" + encodeURIComponent(runId) + "/autopilot", {
            enabled: Boolean(nextEnabled),
          });
          if (res.status === 401 || !authenticated) return;
          if (res.status === 200 && res.data && res.data.ok) {
            const actual = Boolean(res.data.autopilot);
            if (runDetail && runDetail.runId === runId && runDetail.live) {
              runDetail.live.autopilotEnabled = actual;
            }
            showReceipt({
              status: "accepted",
              message: actual
                ? "⚡ Piloto automático ativado — permissões comuns serão aprovadas automaticamente."
                : "Piloto automático desativado — voltando às regras de permissão.",
            });
            void refreshAll();
          } else {
            const code = res.data && res.data.error;
            const msg = code === "autopilot_blocked_by_governance"
              ? "Piloto automático bloqueado pela política de governança."
              : code === "not_supervised"
                ? "O piloto só pode ser alternado pela Web em execuções iniciadas pela Torre de Controle."
                : code || "Não foi possível alterar o piloto automático.";
            showReceipt({ status: "warn", message: "⚠ " + msg });
          }
        } catch {
          showReceipt({ status: "warn", message: "⚠ Falha de rede ao alterar piloto automático." });
        } finally {
          autopilotBusy.delete(runId);
          renderDrawer(true);
        }
      }

      async function resumeRunFromWeb(runId) {
        if (!authenticated || resumeBusy.has(runId)) return;
        resumeBusy.add(runId);
        renderDrawer(true);
        try {
          const feedback = (resumeDrafts.get(runId) || "").trim();
          const allowAuto = overview ? overview.autopilotAllowed !== false : true;
          const useAutopilot = Boolean(allowAuto && resumeAutopilot.get(runId));
          let clientRequestId = resumeClientReqIds.get(runId);
          if (!clientRequestId) {
            clientRequestId = generateUuidV4();
            resumeClientReqIds.set(runId, clientRequestId);
          }
          const res = await apiPostJson("/api/runs/" + encodeURIComponent(runId) + "/resume", {
            ...(feedback ? { feedback } : {}),
            ...(useAutopilot ? { autopilot: true } : {}),
            clientRequestId,
          });
          if (res.status === 401 || !authenticated) return;
          if ((res.status === 202 || res.status === 200) && res.data && res.data.ok && res.data.job) {
            resumeDrafts.delete(runId);
            resumeAutopilot.delete(runId);
            resumeClientReqIds.delete(runId);
            showReceipt({ status: "accepted", message: "▶ Retomada iniciada pela Web UI…" });
            void refreshAll();
            void pollJobUntilStarted(res.data.job.jobId);
          } else {
            if (res.status === 409 && res.data && res.data.error === "client_request_id_conflict") {
              resumeClientReqIds.delete(runId);
            }
            showReceipt({ status: "warn", message: "⚠ " + ((res.data && res.data.error) || "Não foi possível retomar esta execução.") });
          }
        } catch {
          showReceipt({ status: "warn", message: "⚠ Falha de rede ao retomar execução." });
        } finally {
          resumeBusy.delete(runId);
          renderDrawer(true);
        }
      }

      async function executeWorktreeActionFromWeb(runId, action, diffData) {
        if (!authenticated || wtActionBusy.has(runId) || !diffData || !diffData.headCommit) return;
        const payload = {
          action,
          expectedHeadCommit: diffData.headCommit,
          ...(action === "apply" && diffData.originalHeadCommit ? { expectedOriginalHead: diffData.originalHeadCommit } : {}),
          ...(action === "discard" ? { confirmationBranch: wtDiscardInput.get(runId) || "" } : {}),
        };
        wtActionBusy.add(runId);
        wtActionMessage.delete(runId);
        renderDrawer(true);
        try {
          const res = await apiPostJson("/api/runs/" + encodeURIComponent(runId) + "/worktree", payload);
          if (res.status === 401 || !authenticated) return;
          if (res.status === 200 && res.data && res.data.ok) {
            wtDiscardOpenFor = null;
            wtDiscardInput.delete(runId);
            wtActionMessage.set(runId, { status: "accepted", text: "✓ " + (res.data.message || "Worktree finalizada.") });
            showReceipt({ status: "accepted", message: "✓ " + (res.data.message || "Worktree finalizada.") });
            diffCache.clear();
            await refreshAll();
            if (selectedRunId === runId) {
              const pref = diffScopeByRun.get(runId) || { scope: "total" };
              void loadRunDiff(runId, pref.scope, pref.checkpointId, true);
            }
          } else {
            const detail = (res.data && (res.data.reason || res.data.error)) || ("Erro HTTP " + res.status);
            const conflicts = res.data && Array.isArray(res.data.conflicts) && res.data.conflicts.length
              ? " Conflitos: " + res.data.conflicts.join(", ")
              : "";
            wtActionMessage.set(runId, { status: "warn", text: detail + conflicts });
            showReceipt({ status: "warn", message: "⚠ " + detail });
          }
        } catch {
          wtActionMessage.set(runId, { status: "warn", text: "Falha de rede ao finalizar worktree." });
        } finally {
          wtActionBusy.delete(runId);
          renderDrawer(true);
        }
      }

      function showAuthGate(message) {
        authGeneration += 1;
        authenticated = false;
        overview = null;
        historicalFlows.clear();
        inFlightDiffs.clear();
        diffSeq += 1;
        steerBoxKey = "";
        abortConfirmRunId = null;
        wtDiscardOpenFor = null;
        closeLaunchModal();
        selectedStage = null;
        jumpToStage = false;
        document.getElementById("receipt")?.replaceChildren();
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
          stagesTruncated: item.stagesTruncated || 0,
          nestedStagesTruncated: isLive ? (item.nestedStagesTruncated || 0) : 0,
          totalStages: isLive ? (item.stages || []).length : (item.totalStages || 0),
          completedStages: isLive
            ? (item.stages || []).filter((s) => s.status === "completed").length
            : (item.completedStages || 0),
          pendingHuman: isLive ? item.pendingHuman : undefined,
          blocker: item.blocker,
          currentStageId: isLive ? item.currentStageId : undefined,
          autopilotEnabled: isLive ? Boolean(item.autopilotEnabled) : false,
          autopilotSupported: isLive ? Boolean(item.autopilotSupported) : false,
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
        const filter = document.getElementById("status-filter");
        const metrics = [
          ["active", "Ativos", activeCount, "▶", "accent"],
          ["waiting", "Aguardando você", waitingCount, "Ⅱ", "amber"],
          ["blocked", "Bloqueados", blockedCount, "⊘", "red"],
          ["credits", "Créditos totais", totalCredits.toFixed(3), "ϟ", "purple"],
        ];
        if (!kpis.children.length) {
          for (const [key, label, , icon, tone] of metrics) {
            kpis.appendChild(el("button", {
              class: "kpi", style: "--tone:var(--" + tone + ")",
              title: key === "credits" ? "Filtrar execuções com consumo de créditos" : "Filtrar · " + label,
              onClick: () => {
                filter.value = filter.value === key ? "all" : key;
                renderMain();
              },
            }, el("i", { "aria-hidden": "true" }, icon), el("span", null, el("strong"), label)));
          }
        }
        metrics.forEach(([key, , value], index) => {
          const button = kpis.children[index];
          button.setAttribute("aria-pressed", String(filter.value === key));
          button.children[1].children[0].textContent = String(value);
        });
      }

      function getInboxDraft(requestId) {
        let d = inboxDrafts.get(requestId);
        if (!d) {
          d = { feedback: "", answer: "", form: {} };
          inboxDrafts.set(requestId, d);
        }
        return d;
      }

      let receiptTimer;
      function showReceipt(state) {
        const receipt = document.getElementById("receipt");
        if (!receipt) return;
        clearTimeout(receiptTimer);
        receipt.className = state.status === "accepted" ? "ok" : "warn";
        receipt.textContent = state.message;
        receiptTimer = setTimeout(() => { receipt.textContent = ""; }, 4500);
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
            inboxState.set(reqId, { status: "accepted", message: "202 · ✓ Resposta enviada — aguardando confirmação do processo…" });
            lastAttentionSignature = "";
            renderAttentionSlot(getAllRuns());
            showReceipt(inboxState.get(reqId));
            setTimeout(() => { void refreshAll(); }, 180);
            return;
          }
          if (res.status === 409) {
            inboxDrafts.delete(reqId);
            inboxState.set(reqId, { status: "conflict", message: "409 · " + (res.data?.error || "Este pedido já foi respondido no terminal ou em outra aba.") });
            lastAttentionSignature = "";
            renderAttentionSlot(getAllRuns());
            showReceipt(inboxState.get(reqId));
            setTimeout(() => { void refreshAll(); }, 250);
            return;
          }
          if (res.status === 410) {
            inboxDrafts.delete(reqId);
            inboxState.set(reqId, { status: "gone", message: "410 · " + (res.data?.error || "Pedido expirado ou encerrado.") });
            lastAttentionSignature = "";
            renderAttentionSlot(getAllRuns());
            showReceipt(inboxState.get(reqId));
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
        const busy = Boolean(st && ["submitting", "accepted", "conflict", "gone"].includes(st.status));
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
          if (item.previewTruncated) {
            parts.push(el("div", { class: "inbox-msg warn", style: "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;" },
              el("span", null, "Prévia longa truncada — revise o conteúdo completo nas abas Artefatos ou Alterações antes de aprovar."),
              el("button", { class: "small", onClick: () => selectRun(item.runId, "artifacts") }, "Abrir Artefatos"),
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
          if (item.allowedActions && item.allowedActions.includes("approve_autopilot")) {
            actions.push(el("button", {
              class: "warn-btn",
              disabled: busy,
              onClick: () => { void submitInboxAction(item, { action: "approve_autopilot" }); },
            }, "⚡ Aprovar + Piloto"));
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
          const cls = st.status === "accepted" ? "ok" : st.status === "conflict" || st.status === "gone" || st.status === "submitting" ? "warn" : "err";
          parts.push(el("div", { role: "status", class: "inbox-msg " + cls }, st.message));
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
              el("h2", { class: "section-title", style: "color:var(--amber);margin:0;" }, "Central de Ação · Aguardando você (" + total + ")"),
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

      function meter(percent, tone) {
        const width = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
        return el("span", { class: "track", "aria-hidden": "true" },
          el("i", { style: "width:" + width + "%;color:var(--" + tone + ")" }));
      }

      function contextMeter(percent) {
        if (!Number.isFinite(percent)) return null;
        const tone = percent >= 90 ? "red" : percent >= 70 ? "amber" : "green";
        return el("span", { class: "ctx-tag", title: "Uso da janela de contexto", style: "color:var(--" + tone + ")" },
          meter(percent, tone), Math.round(percent) + "% ctx");
      }

      // As tentativas raiz compartilham o nó da etapa. Chamadas aninhadas
      // mantêm a chave opaca, inclusive quando dois itens têm o mesmo caminho sanitizado.
      function sessionStages(session) {
        const roots = new Map((session.stages || []).map((s) =>
          [s.id, { ...s, key: s.id, agentId: s.agent, routes: [] }]));
        const nested = [];
        for (const record of session.stageRuns || []) {
          const id = record.stageId;
          const isNested = Boolean(record.callPath?.includes("/"));
          const stage = isNested ? null : roots.get(id);
          const merged = {
            ...stage, id, isNested, key: isNested ? record.key : id,
            callPath: record.callPath, kind: record.stageKind || stage?.kind,
            agentId: record.agentId || stage?.agentId, model: record.model || stage?.model,
            status: stage?.status || (record.status === "passed" ? "completed" : record.status),
            attempt: record.attempt, durationMs: record.durationMs ?? stage?.durationMs,
            verdict: record.verdict, verdictTarget: record.verdictTarget, error: record.error,
            routes: stage?.routes || [],
          };
          if (record.verdict) merged.routes.push(record);
          if (isNested) nested.push(merged);
          else roots.set(id, merged);
        }
        return [...roots.values(), ...nested];
      }

      function pipeline(run, session) {
        const source = session && (run === session || !run.stages?.length)
          ? sessionStages(session) : run.stages || [];
        const stages = source.map((s, index) => ({ ...s, key: s.key || s.id, children: [], index }));
        const roots = stages.filter((s) => !s.isNested);
        const byRoot = new Map(roots.map((s) => [s.id, s]));
        const paths = new Map();
        const detached = [];
        for (const stage of stages) {
          if (!stage.isNested) continue;
          const parts = (stage.callPath || "").split("/");
          const root = byRoot.get(parts[0].split("#")[0]);
          parts.pop();
          let parent;
          while (parts.length && !parent) {
            parent = paths.get(parts.join("/"));
            parts.pop();
          }
          parent = parent || root;
          if (parent) parent.children.push(stage);
          else detached.push(stage);
          stage.root = root;
          if (stage.callPath) paths.set(stage.callPath, stage);
        }
        const ordered = [];
        function visit(stage) {
          ordered.push(stage);
          stage.children.forEach(visit);
        }
        roots.forEach(visit);
        detached.forEach(visit);
        const match = (key) => key && (stages.find((s) => s.key === key)
          || stages.find((s) => s.id === key && s.status === "awaiting_approval")
          || stages.find((s) => s.id === key && s.status === "running")
          || stages.find((s) => s.id === key));
        const pending = run.pendingHuman;
        const cursor = match(run.currentStageId);
        const last = (status) => stages.slice().reverse().find((s) => s.status === status);
        const waiting = pending || run.status === "awaiting_approval";
        let current;
        if (waiting) {
          current = (cursor && cursor.id === pending?.stageId ? cursor : match(pending?.stageId))
            || last("awaiting_approval") || (!pending ? cursor : null);
        } else if (run.status === "blocked") {
          current = stages.find((s) => run.blocker?.callPath && s.callPath === run.blocker.callPath)
            || match(run.blocker?.stageId) || last("blocked") || cursor;
        } else if (run.status === "failed" || run.status === "aborted") {
          const failure = session?.stageRuns?.slice().reverse().find((r) => r.status === "failed");
          current = match(failure?.key) || match(failure?.stageId) || last("failed") || cursor || last("running");
        } else if (run.status === "completed") {
          const end = session?.stageRuns?.slice().reverse().find((r) =>
            !r.callPath?.includes("/") && ["completed", "passed"].includes(r.status));
          current = match(end?.stageId) || roots.slice().reverse().find((s) => s.status === "completed");
        } else {
          current = cursor?.status === "running" ? cursor : last("running") || cursor;
        }
        const state = waiting ? "awaiting_approval" : run.status === "running" ? current?.status || "running" : run.status;
        const labels = { running: "Executando", awaiting_approval: "Pausado em", blocked: "Bloqueado em",
          completed: run.status === "completed" ? "Concluído em" : "Última etapa", failed: "Falhou em", aborted: "Abortado em" };
        const root = current?.root || current;
        const number = roots.indexOf(root) + 1;
        const position = current
          ? (number && !run.stagesTruncated ? "Etapa " + number + "/" + roots.length + " · " : "")
            + (labels[state] || "Etapa") + ": " + (current.root ? current.root.id + " › " : "") + current.id
            + (waiting ? " · Aguardando você" : "")
          : pending ? "Aguardando você · " + pending.stageId : "Posição indisponível";
        return { roots, detached, stages: ordered, current, root, position, state, pending };
      }

      function flowStation(stage, flow, run, connected) {
        const here = stage === flow.current;
        const state = here ? flow.state : stage.status;
        const live = run.isLive && (state === "running" || state === "awaiting_approval");
        const kind = { agent: "Agente", script: "Script", workflow: "Sub-workflow", parallel: "Paralelo" };
        const flag = { running: "Aqui · em execução", awaiting_approval: "Aguardando você",
          blocked: "Bloqueado aqui", failed: "Falhou aqui", aborted: "Abortado aqui", completed: run.status === "completed" ? "Fim" : "Última etapa" };
        const routes = stage.routes || (stage.verdict ? [stage] : []);
        const flowing = run.isLive && flow.state === "running" && (here || stage === flow.root || state === "running");
        return el("div", { class: "station" + (here ? " here" : "") + (live ? " live" : ""), "data-state": state },
          connected ? el("span", { class: "wire" + (flowing ? " moving" : ""), "data-state": state, "aria-hidden": "true" }) : null,
          el("button", {
            class: "flow-step", title: (stage.title || stage.id) + " · Ver etapa",
            "data-step": stage.key, onClick: () => selectRun(run.runId, "stages", stage.key),
          },
            el("span", { class: "flow-label" },
              el("span", { class: "kind-tag" }, kind[stage.kind] || (stage.agentId ? "Agente" : "Etapa")),
              el("b", null, here ? flag[state] || "Aqui" : STATUS_LABEL[state] || state)),
            el("strong", { class: "flow-name" }, el("span", { class: "node" }, STAGE_ICON[state] || "·"), stage.id),
            stage.title && stage.title !== stage.id ? el("span", null, stage.title) : null,
            stage.agentId || stage.model ? el("span", { class: "flow-agent" }, [stage.agentId, stage.model].filter(Boolean).join(" · ")) : null,
            stage.currentAction ? el("span", { class: "flow-action" }, stage.currentAction) : null,
            contextMeter(stage.contextPercent),
            stage.attempt || stage.durationMs != null ? el("span", { class: "flow-label" },
              stage.attempt ? el("span", null, "Tentativa ×" + stage.attempt) : null,
              stage.durationMs != null ? el("span", null, formatDuration(stage.durationMs)) : null) : null,
            routes.map((r) => {
              const target = flow.roots.find((s) => s.id === r.verdictTarget);
              const back = target && target.index <= (stage.root || stage).index;
              return el("span", { class: "badge route" },
                (routes.length > 1 ? "#" + r.attempt + " " : "") + r.verdict + (r.verdictTarget ? (back ? " ↶ " : " → ") + r.verdictTarget : ""));
            }),
            stage.error ? el("span", { class: "err" }, stage.error) : null,
          ),
          here && flow.pending ? el("button", { class: "human-link", onClick: () => selectRun(run.runId, "decisions") },
            (HUMAN_KIND_LABEL[flow.pending.kind] || "Decisão") + " →") : null,
          stage.children.length ? el("div", { class: "branches" }, stage.children.map((child) => flowStation(child, flow, run, true))) : null,
        );
      }

      function renderFlow(run) {
        const session = !run.isLive && historicalFlows.get(run.runId);
        const flow = pipeline(run, session);
        const total = flow.roots.length || run.totalStages;
        const done = flow.roots.length ? flow.roots.filter((s) => s.status === "completed").length : run.completedStages;
        return el("article", { class: "run-card flow" + (selectedRunId === run.runId ? " selected" : ""), "data-run": run.runId },
          el("div", { class: "run-top" },
            el("strong", { title: run.workingDirectory }, run.repoName),
            el("span", { class: "chip wf-tag" }, run.workflowId),
            run.worktreeBranch ? el("span", { class: "chip branch-tag" }, "⎇ " + run.worktreeBranch) : null,
            run.isLive && run.autopilotEnabled ? el("span", { class: "badge awaiting_approval", title: "Piloto automático de permissões ativo" }, "⚡ Piloto") : null,
            el("span", { class: "badge " + run.effectiveStatus }, STATUS_LABEL[run.effectiveStatus] || run.effectiveStatus),
            el("div", { class: "meta" }, el("span", { title: run.runId }, run.runId),
              el("span", { class: "chip" }, "◷ " + formatDuration(run.durationMs)),
              el("span", { class: "chip" }, formatCredits(run.usage)))),
          el("div", { class: "flow-heading" },
            el("p", { class: "task-text" }, run.task || "(sem descrição)"),
            flow.stages.length ? el("span", { class: "position badge " + flow.state }, flow.position) : null),
          el("div", { class: "flow-tools" },
            el("div", { class: "progress" }, meter(total ? done * 100 / total : 0, "green"), done + "/" + total + " etapas"),
            flow.pending && !flow.current ? el("button", { class: "small warn-btn", onClick: () => selectRun(run.runId, "decisions") },
              "Ver decisão · " + flow.pending.stageId) : null,
            el("button", { class: "small", onClick: () => selectRun(run.runId, "stages") },
              run.isLive || session ? "Ver detalhes →" : "Abrir fluxo →")),
          flow.roots.length ? el("div", { class: "rail", tabindex: "0", "aria-label": "Fluxo de etapas" },
            flow.roots.map((s, i) => flowStation(s, flow, run, i > 0))) : null,
          flow.detached.length ? el("div", null, el("div", { class: "stage-row-meta" }, "Subetapas sem vínculo disponível"),
            el("div", { class: "rail" }, flow.detached.map((s) => flowStation(s, flow, run, false)))) : null,
          run.nestedStagesTruncated ? el("div", { class: "stage-row-meta" }, "+" + run.nestedStagesTruncated + " subetapas omitidas") : null,
          run.stagesTruncated ? el("div", { class: "stage-row-meta" }, "+" + run.stagesTruncated + " etapas omitidas") : null,
        );
      }

      function renderRunCard(run) {
        const active = run.stages.find((s) => s.status === "running" && s.isNested)
          || run.stages.find((s) => s.status === "running" || s.status === "awaiting_approval")
          || run.stages.find((s) => run.currentStageId && (s.key === run.currentStageId || s.id === run.currentStageId));
        const roots = run.stages.filter((s) => !s.isNested);
        const nested = run.stages.length - roots.length + run.nestedStagesTruncated;
        const done = run.completedStages;
        const total = run.totalStages;
        const status = run.effectiveStatus;
        const classes = ["run-card", run.isLive && "live", run.pendingHuman && "awaiting",
          status === "blocked" && "blocked", selectedRunId === run.runId && "selected"];
        return el("article", {
          class: classes.filter(Boolean).join(" "), role: "button", tabindex: "0", "data-run": run.runId,
          onClick: () => selectRun(run.runId),
          onKeydown: (ev) => {
            if (ev.key === "Enter" || ev.key === " ") {
              ev.preventDefault();
              selectRun(run.runId);
            }
          },
        },
          el("div", { class: "run-top" },
            el("span", { class: "badge " + status }, STATUS_LABEL[status] || status),
            run.isLive && run.autopilotEnabled ? el("span", { class: "badge awaiting_approval", title: "Piloto automático de permissões ativo" }, "⚡ Piloto") : null,
            el("span", { class: "chip", title: run.workingDirectory }, run.repoName),
            el("span", { class: "chip wf-tag", title: run.workflowName }, run.workflowId),
            run.worktreeBranch ? el("span", { class: "chip branch-tag" }, "⎇ " + run.worktreeBranch) : null,
          ),
          el("p", { class: "task-text" }, run.task || "(sem descrição)"),
          el("div", { class: "meta" },
            el("span", { title: run.runId }, run.runId),
            el("span", { class: "chip" }, "◷ " + formatDuration(run.durationMs)),
            el("span", { class: "chip" }, formatCredits(run.usage))),
          el("div", { class: "progress" },
            meter(total ? 100 * done / total : 0, status === "completed" ? "green" : "accent"),
            done + "/" + total + " etapas"),
          roots.length ? el("div", { class: "stepper" },
            roots.map((s) => el("span", {
              class: "step-pill " + s.status,
              title: [s.title, STATUS_LABEL[s.status], s.agentId, formatDuration(s.durationMs)].filter(Boolean).join(" · "),
              onClick: (ev) => { ev.stopPropagation(); selectRun(run.runId, "stages"); },
            }, el("span", { class: "node" }, STAGE_ICON[s.status] || "·"), s.id, s.attempt > 1 ? " ×" + s.attempt : "")),
            nested ? el("span", { class: "step-pill" }, "+" + nested + " sub") : null) : null,
          run.isLive && (active || run.pendingHuman || run.blocker)
            ? el("div", { class: "live-line" },
                el("span", null, el("b", null, active?.agentId || active?.id || "Processo"), " · ",
                  run.pendingHuman?.summary || run.blocker?.reason || active?.currentAction || "Executando…"),
                contextMeter(active?.contextPercent)) : null,
        );
      }

      function groupRuns(runs) {
        if (view === "agentic") return el("div", { class: "flows" }, runs.map(renderFlow));
        if (view === "list") return el("div", { class: "run-list compact" }, runs.map(renderRunCard));
        const groups = new Map();
        for (const run of runs) {
          const dir = run.workingDirectory;
          if (!groups.has(dir)) groups.set(dir, []);
          groups.get(dir).push(run);
        }
        return el("div", null, Array.from(groups).sort(([a], [b]) => repoNameOf(a).localeCompare(repoNameOf(b)))
          .map(([dir, items]) => el("section", { class: "repo-group" },
            el("div", { class: "repo-header" },
              el("span", { class: "repo-name" }, items[0].repoName),
              el("span", { class: "chip" }, items.length),
              el("span", { class: "repo-path", title: dir }, dir)),
            el("div", { class: "run-list" }, items.map(renderRunCard)))));
      }

      function recentHistory(runs, expanded) {
        const history = el("details", null, el("summary", null, "Histórico recente · " + runs.length),
          view === "board" ? el("div", { class: "run-list" }, runs.map(renderRunCard)) : groupRuns(runs));
        history.open = expanded;
        return history;
      }

      let historyScope = "";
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

        const inboxIds = new Set((overview?.inbox || []).map((item) => item.runId));
        const waiting = (r) => Boolean(r.pendingHuman || inboxIds.has(r.runId) || r.status === "awaiting_approval");
        const filtered = runs.filter((r) => {
          if (repoFilter && r.workingDirectory !== repoFilter) return false;
          if (statusFilter === "active" && !r.isLive) return false;
          if (statusFilter === "waiting" && !waiting(r)) return false;
          if (statusFilter === "blocked" && (r.pendingHuman || r.status !== "blocked")) return false;
          if (statusFilter === "credits" && !(r.usage?.aiCredits > 0)) return false;
          if (statusFilter === "attention" && !waiting(r) && r.status !== "blocked") return false;
          if (statusFilter === "completed" && r.status !== "completed") return false;
          if (statusFilter === "failed" && r.status !== "failed" && r.status !== "aborted") return false;
          if (query) {
            const hay = (r.task + " " + r.workflowId + " " + r.runId + " " + r.repoName + " " + (r.worktreeBranch || "")).toLowerCase();
            if (!hay.includes(query)) return false;
          }
          return true;
        });

        const nodes = [];
        const activeIds = new Set((overview?.active || []).map((r) => r.runId));
        const startingJobs = (overview?.jobs || []).filter(
          (j) => (j.status === "starting" || j.status === "running") && (!j.runId || !activeIds.has(j.runId)),
        );
        for (const job of startingJobs) {
          nodes.push(
            el("div", { class: "job-banner" },
              el("span", null, "⟳ Iniciando " + job.workflowId + " em " + job.repoName + (job.worktree ? " (--worktree)" : "") + "…"),
              el("button", { class: "small danger", onClick: () => { void abortSupervisedRun(job.jobId); } }, "Cancelar"),
            ),
          );
        }

        if (!filtered.length) {
          if (!startingJobs.length) {
            nodes.push(el("div", { class: "empty" },
              "Nenhuma execução encontrada para o filtro atual. Clique em + Nova execução ou inicie pelo terminal com devx.",
            ));
          }
          runsSlot.replaceChildren(...nodes);
          return;
        }

        const active = filtered.filter((r) => r.isLive);
        const recent = filtered.filter((r) => !r.isLive);
        const previous = runsSlot.querySelector("details");
        const scope = JSON.stringify([view, repoFilter, statusFilter, query, Boolean(active.length)]);
        const expanded = previous && scope === historyScope ? previous.open :
          !active.length || view === "board" || Boolean(query) || statusFilter === "credits";
        historyScope = scope;
        const focused = document.activeElement?.getAttribute("data-run");
        if (active.length) nodes.push(el("h2", { class: "section-title" }, "Execuções ativas · " + active.length));
        if (view === "board") {
          const needsAction = (r) => waiting(r) || r.status === "blocked";
          const lane = (title, tone, items, history) => el("section", { class: "lane" },
            el("h3", { class: "lane-title " + tone }, title + " · " + items.length),
            !items.length ? el("div", { class: "empty" }, "Sem execuções") :
              history ? recentHistory(items, expanded) : el("div", { class: "run-list" }, items.map(renderRunCard)));
          nodes.push(el("div", { class: "board" },
            lane("Aguardando", "waiting", active.filter(needsAction)),
            lane("Rodando", "running", active.filter((r) => !needsAction(r))),
            lane("Concluídos / Falhas", "completed", recent, true)));
        } else {
          if (active.length) nodes.push(groupRuns(active));
          if (recent.length) nodes.push(recentHistory(recent, expanded));
        }
        const focusedStep = document.activeElement?.getAttribute("data-step");
        const focusedRun = focusedStep && document.activeElement.closest(".flow")?.dataset.run;
        const rails = new Map();
        if (view === "agentic") {
          for (const rail of runsSlot.querySelectorAll(".flow > .rail")) {
            rails.set(rail.parentElement.dataset.run, { left: rail.scrollLeft, step: rail.querySelector(".here > button")?.dataset.step });
          }
        }
        runsSlot.replaceChildren(...nodes);
        if (view === "agentic") {
          for (const rail of runsSlot.querySelectorAll(".flow > .rail")) {
            if (focusedRun && focusedRun === rail.parentElement.dataset.run) {
              const button = Array.from(rail.querySelectorAll(".flow-step")).find((b) => b.dataset.step === focusedStep);
              button?.focus({ preventScroll: true });
            }
            const old = rails.get(rail.parentElement.dataset.run);
            const step = rail.querySelector(".here > button");
            if (old && old.step === step?.dataset.step) rail.scrollLeft = old.left;
            else if (step && rail.scrollWidth > rail.clientWidth) {
              rail.scrollLeft = step.getBoundingClientRect().left - rail.getBoundingClientRect().left
                - (rail.clientWidth - step.clientWidth) / 2;
            }
          }
        }
        if (focused) {
          const card = Array.from(runsSlot.querySelectorAll(".run-card")).find((c) => c.dataset.run === focused);
          card?.focus({ preventScroll: true });
        }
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

      function selectRun(runId, tab, stageKey) {
        selectedStage = stageKey || null;
        jumpToStage = Boolean(stageKey);
        const switching = selectedRunId !== runId;
        selectedRunId = runId;
        if (tab) selectedTab = tab;
        if (switching) {
          runDetail = null;
          selectedArtifactKey = null;
          wasSelectedLive = false;
          lastDrawerSignature = "";
          steerBoxKey = "";
          artifactSeq += 1;
          diffSeq += 1;
          inFlightArtifacts.clear();
          pendingArtifactRevalidate.clear();
          inFlightDiffs.clear();
        }
        document.getElementById("layout").classList.add("with-drawer");
        const drawer = document.getElementById("drawer");
        drawer.style.display = "block";
        if (switching) drawer.scrollTop = 0;
        if (!runDetail) {
          drawer.replaceChildren(el("div", { class: "empty" }, "Carregando " + runId + "…"));
        }
        renderMain();
        if (runDetail && tab) renderDrawer(true);
        if (selectedTab === "diff") {
          const pref = diffScopeByRun.get(runId) || { scope: "total" };
          void loadRunDiff(runId, pref.scope, pref.checkpointId, false);
        }
        return loadRunDetail();
      }

      function closeDrawer() {
        selectedRunId = null;
        selectedStage = null;
        jumpToStage = false;
        runDetail = null;
        selectedArtifactKey = null;
        wasSelectedLive = false;
        lastDrawerSignature = "";
        steerBoxKey = "";
        detailSeq += 1;
        artifactSeq += 1;
        diffSeq += 1;
        inFlightArtifacts.clear();
        pendingArtifactRevalidate.clear();
        inFlightDiffs.clear();
        document.getElementById("layout").classList.remove("with-drawer");
        document.getElementById("drawer").style.display = "none";
        renderMain();
      }

      async function loadRunDetail() {
        const targetRunId = selectedRunId;
        if (!targetRunId || !authenticated) return;
        const seq = ++detailSeq;
        const generation = authGeneration;
        try {
          const data = await apiFetch("/api/runs/" + encodeURIComponent(targetRunId));
          if (!authenticated || generation !== authGeneration || seq !== detailSeq || selectedRunId !== targetRunId || data.runId !== targetRunId) return;
          const isNowLive = Boolean(data.live);
          const transitionedToFinished = wasSelectedLive && !isNowLive;
          if (isNowLive || transitionedToFinished) {
            markRunArtifactsStale(targetRunId);
          }
          wasSelectedLive = isNowLive;
          runDetail = data;
          if (!isNowLive && data.session) {
            const previous = historicalFlows.get(targetRunId);
            const { stages, stageRuns, status } = data.session;
            const snapshot = { stages, stageRuns, status };
            if (!previous || JSON.stringify(previous) !== JSON.stringify(snapshot)) {
              historicalFlows.set(targetRunId, snapshot);
              if (view === "agentic") renderMain();
            }
          } else historicalFlows.delete(targetRunId);
          renderDrawer();
          if (selectedTab === "artifacts" && selectedArtifactKey && (isNowLive || transitionedToFinished)) {
            void loadArtifact(targetRunId, selectedArtifactKey, true);
          }
          if (selectedTab === "diff" && transitionedToFinished) {
            const pref = diffScopeByRun.get(targetRunId) || { scope: "total" };
            void loadRunDiff(targetRunId, pref.scope, pref.checkpointId, true);
          }
        } catch (err) {
          if (err && err.message === "unauthorized") return;
          if (seq !== detailSeq || selectedRunId !== targetRunId) return;
          lastDrawerSignature = "";
          const drawer = document.getElementById("drawer");
          if (!runDetail) drawer.replaceChildren(el("button", { onClick: closeDrawer }, "Fechar"),
            el("div", { class: "empty" }, "Não foi possível carregar detalhes de " + targetRunId));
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

      function diffCacheKeyFor(runId, scope, checkpointId) {
        return runId + "::" + (scope || "total") + "::" + (scope === "checkpoint" && checkpointId ? checkpointId : "");
      }

      async function loadRunDiff(runId, scope, checkpointId, forceReload) {
        if (!authenticated || !runId) return;
        const effectiveScope = scope === "checkpoint" ? "checkpoint" : "total";
        const effectiveCp = effectiveScope === "checkpoint" ? checkpointId : undefined;
        diffScopeByRun.set(runId, { scope: effectiveScope, checkpointId: effectiveCp });
        const key = diffCacheKeyFor(runId, effectiveScope, effectiveCp);
        if (!forceReload && diffCache.has(key)) {
          renderDrawer(true);
          return;
        }
        if (inFlightDiffs.has(key)) return;
        const seq = ++diffSeq;
        inFlightDiffs.set(key, seq);
        const gen = authGeneration;
        diffErrors.delete(key);
        if (!diffCache.has(key)) renderDrawer(true);
        try {
          const qs = new URLSearchParams({ scope: effectiveScope });
          if (effectiveCp) qs.set("checkpointId", effectiveCp);
          const data = await apiFetch("/api/runs/" + encodeURIComponent(runId) + "/diff?" + qs.toString());
          if (!authenticated || gen !== authGeneration || seq !== diffSeq || selectedRunId !== runId) return;
          diffCache.set(key, data);
          diffErrors.delete(key);
          if (selectedTab === "diff") renderDrawer(true);
        } catch (err) {
          if (err && err.message === "unauthorized") return;
          if (seq !== diffSeq || selectedRunId !== runId) return;
          diffErrors.set(key, "Não foi possível carregar as alterações desta execução.");
          if (selectedTab === "diff") renderDrawer(true);
        } finally {
          if (inFlightDiffs.get(key) === seq) {
            inFlightDiffs.delete(key);
          }
        }
      }

      function formatSteerAckToast(ack) {
        if (!ack) return { status: "warn", message: "Orientação sem confirmação do processo." };
        if (ack.status === "immediate") {
          return { status: "accepted", message: "✓ Orientação entregue ao vivo" + (ack.stageId ? " (" + ack.stageId + ")" : "") };
        }
        if (ack.status === "queued") {
          return { status: "accepted", message: "✓ Orientação enfileirada para a próxima etapa elegível" };
        }
        if (ack.status === "expired") {
          return { status: "warn", message: "⚠ Orientação expirou antes de ser entregue." };
        }
        return { status: "warn", message: "⚠ " + (ack.reason || "Orientação recusada pelo processo.") };
      }

      async function pollSteerCommand(runId, commandId, token) {
        const gen = authGeneration;
        for (let i = 0; i < 14; i++) {
          await new Promise((r) => setTimeout(r, 320));
          if (!authenticated || gen !== authGeneration || steerActiveToken.get(runId) !== token) return;
          try {
            const st = await apiFetch("/api/commands/" + encodeURIComponent(commandId));
            if (!authenticated || gen !== authGeneration || steerActiveToken.get(runId) !== token) return;
            if (st && st.status && st.status !== "pending") {
              const toast = formatSteerAckToast(st);
              steerUiState.set(runId, { busy: false, status: toast.status, message: toast.message });
              showReceipt(toast);
              updateSteerFooterDom(runId);
              if (selectedRunId === runId) void loadRunDetail();
              return;
            }
          } catch (err) {
            if (err && err.message === "unauthorized") return;
          }
        }
        if (authenticated && gen === authGeneration && steerActiveToken.get(runId) === token) {
          const msg = { status: "warn", message: "Sem confirmação ainda — acompanhe em Atividade ou no terminal." };
          steerUiState.set(runId, { busy: false, status: "warn", message: msg.message });
          updateSteerFooterDom(runId);
        }
      }

      async function submitSteerForRun(runId, instanceId) {
        if (!authenticated) return;
        const message = (steerDrafts.get(runId) || "").trim();
        if (!message) return;
        const token = ++steerTokenSeq;
        steerActiveToken.set(runId, token);
        let commandId = steerCommandIds.get(runId);
        if (!commandId) {
          commandId = generateUuidV4();
          steerCommandIds.set(runId, commandId);
        }
        steerUiState.set(runId, { busy: true, status: "pending", message: "Enviando orientação…" });
        updateSteerFooterDom(runId);
        try {
          const res = await apiPostSteer(runId, { instanceId, commandId, message });
          if (res.status === 401 || !authenticated || steerActiveToken.get(runId) !== token) {
            if (steerActiveToken.get(runId) === token) steerUiState.delete(runId);
            return;
          }
          if ((res.status === 202 || res.status === 200) && res.data && res.data.ok) {
            steerDrafts.delete(runId);
            steerCommandIds.delete(runId);
            const ta = document.getElementById("drawer-steer-input");
            if (ta && selectedRunId === runId && ta.getAttribute("data-run-id") === runId) {
              ta.value = "";
            }
            if (res.data.ack) {
              const toast = formatSteerAckToast(res.data.ack);
              steerUiState.set(runId, { busy: false, status: toast.status, message: toast.message });
              showReceipt(toast);
              updateSteerFooterDom(runId);
            } else {
              steerUiState.set(runId, { busy: false, status: "accepted", message: "202 · Enviada — aguardando confirmação do agente…" });
              showReceipt({ status: "accepted", message: "202 · Orientação enviada ao agente…" });
              updateSteerFooterDom(runId);
              void pollSteerCommand(runId, res.data.commandId || commandId, token);
            }
            return;
          }
          const errCode = res.data && res.data.error;
          const errMap = {
            human_prompt_active: "Responda primeiro à pendência humana (gate/pergunta/permissão) antes de orientar.",
            run_not_active: "Esta execução já foi encerrada ou mudou de instância.",
            steering_unavailable: "Esta execução não habilitou orientação ao vivo pela Web.",
            command_id_conflict: "Conflito de comando; tente enviar novamente.",
            invalid_steer_payload: "Mensagem inválida ou acima do limite de 2 KiB.",
          };
          if (errCode === "command_id_conflict" || errCode === "run_not_active") {
            steerCommandIds.delete(runId);
          }
          const msg = errMap[errCode] || (typeof errCode === "string" ? errCode : "Erro HTTP " + res.status);
          steerUiState.set(runId, { busy: false, status: "warn", message: msg });
          showReceipt({ status: "warn", message: "⚠ " + msg });
          updateSteerFooterDom(runId);
        } catch {
          if (steerActiveToken.get(runId) !== token) return;
          steerUiState.set(runId, { busy: false, status: "warn", message: "Falha de rede ao enviar orientação. Tente novamente." });
          updateSteerFooterDom(runId);
        }
      }

      function updateSteerFooterDom(runId) {
        const host = document.getElementById("drawer-steer-host");
        if (!host || !runDetail || runDetail.runId !== runId) return;
        const live = runDetail.live;
        const canShow = Boolean(live && live.status === "running" && live.steeringEnabled);
        if (!canShow) {
          if (steerBoxKey !== "") {
            steerBoxKey = "";
            host.replaceChildren();
          }
          return;
        }
        const isSteerBlockedNow = () =>
          Boolean(
            runDetail &&
              runDetail.runId === runId &&
              runDetail.live &&
              (runDetail.live.pendingHuman || (runDetail.live.pendingHumans && runDetail.live.pendingHumans.length > 0)),
          );
        const blockedByHuman = isSteerBlockedNow();
        const uiSt = steerUiState.get(runId);
        const nextKey = runId + "::" + live.instanceId;
        if (steerBoxKey !== nextKey) {
          steerBoxKey = nextKey;
          const ta = el("textarea", {
            id: "drawer-steer-input",
            "data-run-id": runId,
            placeholder: "Envie uma orientação ao vivo para o agente (ex.: priorize testes de borda)…",
            maxlength: "2048",
            onInput: (ev) => {
              steerDrafts.set(runId, ev.target.value);
              steerCommandIds.delete(runId);
              const sendBtn = document.getElementById("drawer-steer-send");
              const curUi = steerUiState.get(runId);
              if (sendBtn) sendBtn.disabled = isSteerBlockedNow() || Boolean(curUi && curUi.busy) || !ev.target.value.trim();
            },
            onKeydown: (ev) => {
              if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
                ev.preventDefault();
                const curUi = steerUiState.get(runId);
                if (!isSteerBlockedNow() && !(curUi && curUi.busy)) {
                  void submitSteerForRun(runId, live.instanceId);
                }
              }
            },
          });
          ta.value = steerDrafts.get(runId) || "";
          const statusSpan = el("span", { id: "drawer-steer-status", class: "steer-status" }, "");
          const sendBtn = el("button", {
            id: "drawer-steer-send",
            class: "small primary",
            onClick: () => { void submitSteerForRun(runId, live.instanceId); },
          }, "Enviar orientação");
          host.replaceChildren(
            el("div", { class: "steer-box" },
              el("div", { class: "steer-head" },
                el("span", null, "Orientação ao vivo (Steering)"),
                el("span", { class: "stage-row-meta", style: "margin:0;" }, "Ctrl+Enter"),
              ),
              ta,
              el("div", { class: "steer-foot" }, statusSpan, sendBtn),
            ),
          );
        }
        const ta = document.getElementById("drawer-steer-input");
        const statusSpan = document.getElementById("drawer-steer-status");
        const sendBtn = document.getElementById("drawer-steer-send");
        if (ta) ta.disabled = blockedByHuman || Boolean(uiSt && uiSt.busy);
        if (sendBtn) {
          sendBtn.disabled = blockedByHuman || Boolean(uiSt && uiSt.busy) || !((steerDrafts.get(runId) || "").trim());
          sendBtn.textContent = uiSt && uiSt.busy ? "Enviando…" : "Enviar orientação";
        }
        if (statusSpan) {
          if (blockedByHuman) {
            statusSpan.textContent = "Responda primeiro à pendência humana acima para enviar orientação.";
            statusSpan.className = "steer-status warn";
          } else if (uiSt && uiSt.message) {
            statusSpan.textContent = uiSt.message;
            statusSpan.className = "steer-status " + (uiSt.status === "accepted" ? "ok" : uiSt.status === "warn" ? "warn" : "");
          } else {
            statusSpan.textContent = "Entregue ao vivo no turno atual ou enfileirada para a próxima etapa.";
            statusSpan.className = "steer-status";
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
        const diffPref = diffScopeByRun.get(selectedRunId) || { scope: "total" };
        const curDiffKey = diffCacheKeyFor(selectedRunId, diffPref.scope, diffPref.checkpointId);
        const cachedDiff = selectedTab === "diff" ? diffCache.get(curDiffKey) : undefined;
        const diffErr = selectedTab === "diff" ? diffErrors.get(curDiffKey) : undefined;
        const signature = JSON.stringify({
          runId: runDetail.runId,
          tab: selectedTab,
          stage: selectedStage,
          artKey: selectedArtifactKey,
          live: runDetail.live,
          session: runDetail.session,
          artifacts: runDetail.artifacts,
          cachedArt,
          artError,
          diffPref: selectedTab === "diff" ? diffPref : null,
          cachedDiff,
          diffErr,
          activityExpanded,
          autopilotBusy: autopilotBusy.has(runDetail.runId),
          autopilotAllowed: overview ? overview.autopilotAllowed !== false : true,
          resumeAuto: Boolean(resumeAutopilot.get(runDetail.runId)),
        });
        if (!force && signature === lastDrawerSignature) {
          updateSteerFooterDom(runDetail.runId);
          return;
        }
        lastDrawerSignature = signature;

        const prevDrawerScroll = drawer.scrollTop;
        const prevCodeNode = drawer.querySelector("pre.code");
        const sameArtifact = prevCodeNode && prevCodeNode.getAttribute("data-key") === cacheKey;
        const prevCodeScroll = sameArtifact ? prevCodeNode.scrollTop : 0;
        const prevCodeLeft = sameArtifact ? prevCodeNode.scrollLeft : 0;

        let mainHost = document.getElementById("drawer-main-host");
        let steerHost = document.getElementById("drawer-steer-host");
        if (!mainHost || !steerHost || !drawer.contains(mainHost) || !drawer.contains(steerHost)) {
          mainHost = el("div", { id: "drawer-main-host" });
          steerHost = el("div", { id: "drawer-steer-host" });
          steerBoxKey = "";
          drawer.replaceChildren(mainHost, steerHost);
        }

        const detailRunId = runDetail.runId;
        const live = runDetail.live;
        const session = runDetail.session;
        const status = (live && live.pendingHuman ? "awaiting_approval" : (live && live.status)) || (session && session.status) || "idle";
        const workflowId = (live && live.workflowId) || (session && session.workflowId) || "";
        const workingDirectory = (live && live.workingDirectory) || (session && session.workingDirectory) || "";
        const task = (live && live.task) || (session && session.task) || "";
        const usage = (live && live.usage) || (session && session.usage);
        const worktree = session && session.worktree;

        const branch = live?.worktreeBranch || worktree?.branch;
        const duration = live ? Date.now() - Date.parse(live.startedAt) : session?.durationMs;
        const model = live?.stages?.find((stage) => stage.status === "running" && stage.model)?.model
          || live?.stages?.find((stage) => stage.model)?.model
          || session?.stageRuns?.slice().reverse().find((stage) => stage.model)?.model;
        const head = el("div", { class: "drawer-head" },
          el("div", null,
            el("h3", { class: "drawer-title" }, repoNameOf(workingDirectory) + " · " + workflowId),
            el("div", { style: "font-family:var(--mono);font-size:12px;color:var(--muted);" },
              detailRunId,
            ),
            el("div", { class: "run-top", style: "margin-top:10px" },
              branch ? el("span", { class: "chip" }, "⎇ " + branch) : null,
              el("span", { class: "chip" }, "◷ " + formatDuration(duration)),
              el("span", { class: "chip" }, formatCredits(usage)),
              el("span", { class: "chip wf-tag" }, "Modelo · " + (model || "—")),
            ),
            el("p", { style: "margin:8px 0 0;font-size:13px;" }, task),
          ),
          el("div", { style: "display:flex;gap:6px;align-items:center;flex-wrap:wrap;" },
            el("span", { class: "badge " + status }, STATUS_LABEL[status] || status),
            live && live.autopilotSupported && (live.status === "running" || live.status === "awaiting_approval")
              ? el("button", {
                  class: "small " + (live.autopilotEnabled ? "warn-btn" : ""),
                  disabled: autopilotBusy.has(detailRunId),
                  title: live.autopilotEnabled
                    ? "Clique para desativar o Piloto automático de permissões"
                    : "Clique para ativar o Piloto automático (aprova permissões comuns automaticamente)",
                  onClick: () => { void toggleRunAutopilot(detailRunId, !live.autopilotEnabled); },
                }, autopilotBusy.has(detailRunId)
                  ? "⚡ Piloto…"
                  : (live.autopilotEnabled ? "⚡ Piloto: ON" : "⚡ Piloto: OFF"))
              : (live && live.autopilotEnabled
                  ? el("span", { class: "badge awaiting_approval", title: "Piloto automático ativo no terminal" }, "⚡ Piloto ON")
                  : null),
            live && live.supervised && (live.status === "running" || live.status === "awaiting_approval")
              ? (abortConfirmRunId === detailRunId
                  ? el("span", { style: "display:inline-flex;gap:4px;" },
                      el("button", { class: "small danger", onClick: () => { void abortSupervisedRun(detailRunId); } }, "Confirmar parada"),
                      el("button", { class: "small", onClick: () => { abortConfirmRunId = null; renderDrawer(true); } }, "Cancelar"),
                    )
                  : el("button", { class: "small danger", onClick: () => { abortConfirmRunId = detailRunId; renderDrawer(true); } }, "⏹ Parar"))
              : null,
            !live && session && ["blocked", "failed", "aborted"].includes(session.status)
              ? el("button", {
                  class: "small primary",
                  disabled: resumeBusy.has(detailRunId),
                  onClick: () => {
                    selectedTab = "decisions";
                    renderDrawer(true);
                  },
                }, "▶ Retomar")
              : null,
            el("button", { class: "small", "aria-label": "Fechar detalhes", onClick: closeDrawer }, "✕"),
          ),
        );

        const tabs = el("div", { class: "tabs" },
          ["stages", "diff", "artifacts", "decisions"].map((t) => {
            const labels = { stages: "Etapas", diff: "Alterações", artifacts: "Artefatos", decisions: "Decisões & Bloqueios" };
            return el("button", {
              class: "small tab-btn" + (selectedTab === t ? " active" : ""),
              onClick: () => {
                selectedTab = t;
                drawer.scrollTop = 0;
                renderDrawer(true);
                if (t === "artifacts" && selectedArtifactKey && staleArtifacts.has(detailRunId + "::" + selectedArtifactKey)) {
                  void loadArtifact(detailRunId, selectedArtifactKey, true);
                }
                if (t === "diff") {
                  const pref = diffScopeByRun.get(detailRunId) || { scope: "total" };
                  void loadRunDiff(detailRunId, pref.scope, pref.checkpointId, Boolean(live));
                }
              },
            }, labels[t]);
          }),
        );

        let body;
        if (selectedTab === "stages") {
          const flow = pipeline(live || session || {}, session);
          const stages = flow.stages.map((s) => s === flow.current ? { ...s, status: flow.state } : s);
          const current = stages.find((s) => s.key === flow.current?.key);
          const stageRuns = (session && session.stageRuns) || [];
          body = el("div", null,
            el("div", { class: "locator" },
              el("div", { class: "section-title" }, "Onde estamos"),
              el("span", { class: "position " + flow.state }, flow.position),
              el("div", { class: "waypoints" }, stages.map((s) =>
                el("button", {
                  class: "waypoint" + (s === current ? " here" : ""),
                  "data-state": s.status,
                  "aria-pressed": String(selectedStage === s.key),
                  title: s.callPath || s.title || s.id,
                  onClick: () => {
                    selectedStage = s.key;
                    jumpToStage = true;
                    renderDrawer(true);
                  },
                }, (s.isNested ? "↳ " : "") + (STAGE_ICON[s.status] || "·") + " " + s.id))),
            ),
            el("div", { class: "section-title" },
              "Pipeline (" + stages.length + ")" + (live && live.nestedStagesTruncated ? " · +" + live.nestedStagesTruncated + " sub-etapas omitidas" : ""),
            ),
            el("div", { class: "timeline" }, stages.map((s) =>
              el("div", { class: "stage-row" + (s.isNested ? " nested" : "") + (s.key === selectedStage ? " target" : ""),
                "data-stage": s.key, tabindex: "-1" },
                el("span", { class: s.status }, el("span", { class: "node" }, STAGE_ICON[s.status] || "·")),
                el("div", { class: "stage-row-head" },
                  el("span", null, s.id + (s.title && s.title !== s.id ? " — " + s.title : "")),
                  el("span", { class: "badge " + s.status }, STATUS_LABEL[s.status] || s.status),
                ),
                el("div", { class: "stage-row-meta" },
                  [
                    s.agentId ? "agente=" + s.agentId : null,
                    s.model ? "modelo=" + s.model : null,
                    s.attempt ? "tentativa=" + s.attempt : null,
                    s.durationMs ? formatDuration(s.durationMs) : null,
                    s.verdict ? "veredito=" + s.verdict + (s.verdictTarget ? "→" + s.verdictTarget : "") : null,
                  ].filter(Boolean).join(" · ") || "—",
                ),
                contextMeter(s.contextPercent),
                s.currentAction ? el("div", { class: "stage-row-meta", style: "color:var(--accent);" }, "↳ " + s.currentAction) : null,
                s.error ? el("div", { class: "stage-row-meta", style: "color:var(--red);" }, "Erro: " + s.error) : null,
              ),
            )),
            stageRuns.length
              ? el("div", { style: "margin-top:14px;" },
                  el("div", { class: "section-title" }, "Execuções registradas (" + stageRuns.length + ")"),
                  ...stageRuns.map((sr) =>
                    el("div", { class: "stage-row" },
                      el("div", { class: "stage-row-head" },
                        el("span", { style: "font-family:var(--mono);font-size:12px;" }, (sr.callPath || sr.stageId) + (sr.attempt ? " #" + sr.attempt : "")),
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
                      sr.error ? el("div", { class: "stage-row-meta", style: "color:var(--red);" }, sr.error) : null,
                    ),
                  ),
                )
              : null,
            live && Array.isArray(live.activity) && live.activity.length
              ? el("details", {
                  class: "activity-box",
                  open: activityExpanded ? "" : false,
                  onToggle: (ev) => { activityExpanded = Boolean(ev.currentTarget.open); },
                },
                  el("summary", null,
                    el("span", null, "Atividade ao vivo (" + live.activity.length + ")"),
                    el("span", { class: "stage-row-meta", style: "margin:0;" }, "seq #" + (live.activitySeq || live.activity.length)),
                  ),
                  el("div", { class: "activity-list" },
                    live.activity.slice().reverse().map((act) => {
                      const timeStr = act.at ? new Date(act.at).toLocaleTimeString("pt-BR") : "";
                      const statusIcon =
                        act.status === "completed" || act.status === "immediate" || act.status === "queued" ? "✓"
                        : act.status === "failed" || act.status === "blocked" ? "✗"
                        : act.status === "waiting" ? "⏸"
                        : act.status === "skipped" ? "↷"
                        : "⟳";
                      return el("div", { class: "activity-row" },
                        el("span", { class: "activity-time" }, timeStr),
                        el("span", { class: "activity-tool" }, statusIcon + " " + act.tool),
                        el("span", { class: "activity-label" },
                          (act.label || act.stageKey) + (act.stageKey ? " · " + act.stageKey : ""),
                        ),
                      );
                    }),
                  ),
                )
              : null,
          );
        } else if (selectedTab === "diff") {
          const pref = diffScopeByRun.get(detailRunId) || { scope: "total" };
          const dKey = diffCacheKeyFor(detailRunId, pref.scope, pref.checkpointId);
          const diffData = diffCache.get(dKey);
          const dErr = diffErrors.get(dKey);
          const loadingDiff = inFlightDiffs.has(dKey);
          if (!diffData && !dErr && !loadingDiff) {
            void loadRunDiff(detailRunId, pref.scope, pref.checkpointId, false);
          }
          const checkpoints = (diffData && Array.isArray(diffData.checkpoints)) ? diffData.checkpoints : [];
          const selector = el("select", {
            "aria-label": "Escopo das alterações",
            onChange: (ev) => {
              const val = ev.target.value;
              if (val === "total") {
                void loadRunDiff(detailRunId, "total", undefined, false);
              } else {
                void loadRunDiff(detailRunId, "checkpoint", val, false);
              }
            },
          },
            el("option", { value: "total", selected: pref.scope === "total" ? "" : false }, "Acumulado (base → último checkpoint)"),
            checkpoints.map((cp, idx) =>
              el("option", {
                value: cp.id,
                selected: pref.scope === "checkpoint" && pref.checkpointId === cp.id ? "" : false,
              }, "#" + (idx + 1) + " · " + cp.stageId + " (+" + (cp.insertions || 0) + " -" + (cp.deletions || 0) + ")"),
            ),
          );
          const diffSummary = (diffData && diffData.summary) || { filesChanged: 0, insertions: 0, deletions: 0 };
          const sensitiveCount = (diffData && Array.isArray(diffData.files))
            ? diffData.files.filter((f) => f.sensitive).length
            : 0;
          const binaryCount = (diffData && Array.isArray(diffData.files))
            ? diffData.files.filter((f) => f.binary && !f.sensitive).length
            : 0;
          const topBar = el("div", { class: "diff-bar" },
            selector,
            el("button", {
              class: "small",
              onClick: () => { void loadRunDiff(detailRunId, pref.scope, pref.checkpointId, true); },
            }, "↻ Recarregar"),
            diffData && diffData.available
              ? el("div", { class: "diff-stats" },
                  el("span", { class: "chip" }, diffSummary.filesChanged + " arq"),
                  el("span", { class: "diff-add-count" }, "+" + diffSummary.insertions),
                  el("span", { class: "diff-del-count" }, "-" + diffSummary.deletions),
                )
              : null,
          );
          const notices = [];
          if (diffData && diffData.truncated) {
            notices.push(el("div", { class: "diff-notice" }, "Diff truncado no limite seguro (128 KiB ou 100 arquivos). Use devx worktree diff " + detailRunId + " no terminal para inspeção completa."));
          }
          if (sensitiveCount > 0) {
            notices.push(el("div", { class: "diff-notice" }, sensitiveCount + " arquivo(s) sensível(is) omitido(s) por segurança."));
          }
          if (binaryCount > 0) {
            notices.push(el("div", { class: "diff-notice" }, binaryCount + " arquivo(s) binário(s) omitido(s)."));
          }
          let diffBody;
          if (dErr) {
            diffBody = el("div", { class: "empty" },
              el("div", null, dErr),
              el("button", { class: "small", style: "margin-top:8px;", onClick: () => { void loadRunDiff(detailRunId, pref.scope, pref.checkpointId, true); } }, "Tentar novamente"),
            );
          } else if (!diffData) {
            diffBody = el("div", { class: "empty" }, "Carregando alterações…");
          } else if (!diffData.available) {
            diffBody = el("div", { class: "empty" }, diffData.reason || "Alterações indisponíveis para esta execução.");
          } else if (!diffData.files || !diffData.files.length) {
            diffBody = el("div", { class: "empty" }, "Nenhuma alteração textual registrada neste escopo.");
          } else {
            const statusShort = { added: "A", modified: "M", deleted: "D", binary: "B" };
            const statusTone = { added: "completed", modified: "running", deleted: "failed", binary: "paused" };
            diffBody = el("div", null, diffData.files.map((file) =>
              el("details", { class: "diff-file", open: file.sensitive || file.binary ? false : "" },
                el("summary", null,
                  el("span", { class: "badge " + (statusTone[file.status] || "running") }, statusShort[file.status] || file.status),
                  el("span", { class: "diff-file-path", title: file.path }, file.path),
                  el("span", { class: "diff-stats" },
                    el("span", { class: "diff-add-count" }, "+" + (file.insertions || 0)),
                    el("span", { class: "diff-del-count" }, "-" + (file.deletions || 0)),
                  ),
                ),
                file.omittedReason
                  ? el("div", { class: "stage-row-meta", style: "padding:10px 12px;margin:0;" }, file.omittedReason)
                  : el("div", { class: "diff-code" },
                      (file.lines || []).map((ln) => el("div", { class: "diff-line diff-" + ln.kind }, ln.text)),
                    ),
              ),
            ));
          }
          const wtFinalizable = Boolean(
            !live &&
              diffData &&
              diffData.available &&
              diffData.headCommit &&
              (diffData.worktreeStatus === "active" || diffData.worktreeStatus === "kept"),
          );
          const wtMsg = wtActionMessage.get(detailRunId);
          const wtBusy = wtActionBusy.has(detailRunId);
          const wtPanel = wtFinalizable
            ? el("div", { class: "wt-panel" },
                el("div", { class: "wt-panel-head" },
                  el("span", null, "Finalizar worktree (" + (diffData.worktreeBranch || "branch") + " · " + diffData.headCommit.slice(0, 8) + ")"),
                  el("div", { style: "display:flex;gap:6px;flex-wrap:wrap;" },
                    el("button", {
                      class: "small approve",
                      disabled: wtBusy,
                      onClick: () => { void executeWorktreeActionFromWeb(detailRunId, "apply", diffData); },
                    }, wtBusy ? "Processando…" : "✓ Aplicar no repositório"),
                    el("button", {
                      class: "small danger",
                      disabled: wtBusy,
                      onClick: () => {
                        wtDiscardOpenFor = wtDiscardOpenFor === detailRunId ? null : detailRunId;
                        renderDrawer(true);
                      },
                    }, "🗑 Descartar worktree"),
                  ),
                ),
                wtDiscardOpenFor === detailRunId
                  ? el("div", { class: "wt-confirm-row" },
                      el("input", {
                        type: "text",
                        value: wtDiscardInput.get(detailRunId) || "",
                        placeholder: "Digite exatamente: " + (diffData.worktreeBranch || ""),
                        onInput: (ev) => {
                          wtDiscardInput.set(detailRunId, ev.target.value);
                          const btn = document.getElementById("wt-confirm-discard-btn");
                          if (btn) btn.disabled = wtBusy || ev.target.value !== (diffData.worktreeBranch || "");
                        },
                      }),
                      el("button", {
                        id: "wt-confirm-discard-btn",
                        class: "small danger",
                        disabled: wtBusy || (wtDiscardInput.get(detailRunId) || "") !== (diffData.worktreeBranch || ""),
                        onClick: () => { void executeWorktreeActionFromWeb(detailRunId, "discard", diffData); },
                      }, "Confirmar descarte"),
                    )
                  : null,
                wtMsg ? el("div", { class: "inbox-msg " + (wtMsg.status === "accepted" ? "ok" : "warn") }, wtMsg.text) : null,
              )
            : (wtMsg ? el("div", { class: "inbox-msg " + (wtMsg.status === "accepted" ? "ok" : "warn") }, wtMsg.text) : null);
          body = el("div", null, topBar, wtPanel, ...notices, diffBody);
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
                      el("div", { class: "inbox-actions" },
                        el("button", { class: "small", onClick: async (event) => {
                          const button = event.currentTarget;
                          try {
                            await navigator.clipboard.writeText(cached.content || "");
                            button.textContent = "✓ Copiado";
                          } catch {
                            button.textContent = "Falha ao copiar";
                          }
                          setTimeout(() => { button.textContent = "Copiar conteúdo"; }, 1600);
                        } }, "Copiar conteúdo"),
                        el("button", { class: "small", "aria-pressed": String(wrapArtifact), onClick: () => {
                          wrapArtifact = !wrapArtifact;
                          renderDrawer(true);
                        } }, wrapArtifact ? "Desativar quebra de linha" : "Ativar quebra de linha"),
                      ),
                      el("pre", { class: wrapArtifact ? "code" : "code nowrap", "data-key": curKey }, cached.content || "(vazio)"),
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
            !live && session && ["blocked", "failed", "aborted"].includes(session.status)
              ? el("div", { class: "resume-box" },
                  el("div", { class: "wt-panel-head" }, el("span", null, "Retomar execução pela Web UI")),
                  (() => {
                    const ta = el("textarea", {
                      class: "inbox-textarea",
                      placeholder: "Feedback ou decisão opcional para a retomada (equivalente a --feedback)…",
                      maxlength: "4096",
                      onInput: (ev) => {
                        resumeDrafts.set(detailRunId, ev.target.value);
                        resumeClientReqIds.delete(detailRunId);
                      },
                    });
                    ta.value = resumeDrafts.get(detailRunId) || "";
                    return ta;
                  })(),
                  (overview ? overview.autopilotAllowed !== false : true)
                    ? el("label", { style: "display:flex;align-items:center;gap:8px;cursor:pointer;color:var(--text);font-size:12px;margin:6px 0;" },
                        (() => {
                          const cb = el("input", {
                            type: "checkbox",
                            disabled: resumeBusy.has(detailRunId),
                            onChange: (ev) => {
                              resumeAutopilot.set(detailRunId, Boolean(ev.target.checked));
                              resumeClientReqIds.delete(detailRunId);
                            },
                          });
                          cb.checked = Boolean(resumeAutopilot.get(detailRunId));
                          return cb;
                        })(),
                        "⚡ Retomar com Piloto automático (aprova permissões comuns automaticamente)",
                      )
                    : null,
                  el("div", { class: "inbox-actions" },
                    el("button", {
                      class: "small primary",
                      disabled: resumeBusy.has(detailRunId),
                      onClick: () => { void resumeRunFromWeb(detailRunId); },
                    }, resumeBusy.has(detailRunId) ? "Retomando…" : "▶ Retomar agora"),
                  ),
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
                    el("div", { style: "font-size:12px;color:var(--green);" }, "R: " + ui.answer),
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

        mainHost.replaceChildren(head, tabs, body);
        updateSteerFooterDom(detailRunId);
        drawer.scrollTop = prevDrawerScroll;
        if (jumpToStage && selectedTab === "stages") {
          const target = drawer.querySelector(".timeline .target");
          if (target) {
            target.focus({ preventScroll: true });
            drawer.scrollTop += target.getBoundingClientRect().top - drawer.getBoundingClientRect().top - tabs.offsetHeight - 32;
            jumpToStage = false;
          }
        }
        const nextCodeNode = drawer.querySelector("pre.code");
        if (nextCodeNode) {
          nextCodeNode.scrollTop = prevCodeScroll;
          nextCodeNode.scrollLeft = prevCodeLeft;
        }
      }

      async function refreshAll() {
        if (!authenticated || refreshInFlight) return;
        refreshInFlight = true;
        const gen = authGeneration;
        try {
          const nextOverview = await apiFetch("/api/overview?limit=40");
          if (gen !== authGeneration || !authenticated) return;
          overview = nextOverview;
          const recentIds = new Set((overview.recent || []).map((run) => run.runId));
          for (const id of historicalFlows.keys()) if (!recentIds.has(id)) historicalFlows.delete(id);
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

      document.getElementById("new-run-btn")?.addEventListener("click", () => { void openLaunchModal(); });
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
      function preference(key, value) {
        try {
          if (value !== undefined) localStorage.setItem(key, value);
          else return localStorage.getItem(key);
        } catch {}
      }
      const themeButton = document.getElementById("theme");
      function setTheme(theme) {
        document.documentElement?.setAttribute("data-theme", theme);
        if (themeButton) themeButton.textContent = theme === "dark" ? "☀ Claro" : "☾ Escuro";
      }
      setTheme(preference("devx_ui_theme") === "light" ? "light" : "dark");
      themeButton?.addEventListener("click", () => {
        const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
        setTheme(next);
        preference("devx_ui_theme", next);
      });

      const modes = [["repo", "Por repositório"], ["agentic", "Fluxo agêntico"], ["board", "Quadro"], ["list", "Lista compacta"]];
      let view = modes.find(([key]) => key === preference("devx_ui_view"))?.[0] || "repo";
      const views = document.getElementById("views");
      for (const [key, label] of modes) {
        views?.appendChild(el("button", {
          class: "small", "aria-pressed": String(key === view),
          onClick: (event) => {
            view = key;
            preference("devx_ui_view", key);
            for (const button of views.children) button.setAttribute("aria-pressed", String(button === event.currentTarget));
            renderMain();
          },
        }, label));
      }

      document.addEventListener("keydown", (ev) => {
        if (!authenticated || ev.isComposing || ev.altKey || ev.ctrlKey || ev.metaKey) return;
        if (ev.key === "Escape" && launchModalOpen) {
          ev.preventDefault();
          closeLaunchModal();
          return;
        }
        if (ev.target?.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(ev.target?.tagName)) return;
        if (ev.key === "Escape" && selectedRunId) closeDrawer();
        if (ev.key === "/") {
          ev.preventDefault();
          document.getElementById("search-input").focus();
        }
        if (ev.key === "r") void refreshAll();
        if (ev.key === "j" || ev.key === "k") {
          const cards = Array.from(document.querySelectorAll(".run-card")).filter((c) => c.getClientRects().length);
          if (!cards.length) return;
          const index = cards.findIndex((c) => c.dataset.run === selectedRunId);
          const next = ev.key === "j" ? index + 1 : index < 0 ? cards.length - 1 : index - 1;
          selectRun(cards[(next + cards.length) % cards.length].dataset.run);
          document.querySelector(".run-card.selected")?.scrollIntoView({ block: "nearest" });
        }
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