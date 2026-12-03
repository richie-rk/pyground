import "./style.css";
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from "lz-string";
import type { PygroundEditor } from "./editor";
import { isolated, Runtime } from "./runtime";
import type { WorkerToMain } from "./protocol";

const CODE_KEY = "pyground:code";
const THEME_KEY = "pyground:theme";
const SPLIT_KEY = "pyground:split";
const SITE_URL = "https://pyground.richykoshy.dev/";
const LONG_LINK = 8000;
const MAX_OUTPUT_CHARS = 1_000_000;

const SAMPLE = `# Welcome to Pyground: Python in your browser.
# Press Run (Ctrl+Enter) and answer the question in the output.

name = input("What's your name? ")
print(f"Hi {name}, welcome to Pyground!")

squares = [n * n for n in range(1, 6)]
print("The first five squares:", squares)
`;

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

const runBtn = $<HTMLButtonElement>("#run");
const stopBtn = $<HTMLButtonElement>("#stop");
const clearBtn = $<HTMLButtonElement>("#clear");
const shareBtn = $<HTMLButtonElement>("#share");
const themeBtn = $<HTMLButtonElement>("#theme");
const statusEl = $<HTMLSpanElement>("#status");
const toastEl = $<HTMLSpanElement>("#toast");
const outputEl = $<HTMLDivElement>("#output");
const workspace = $<HTMLElement>("#workspace");
const divider = $<HTMLDivElement>("#divider");
const sharedBanner = $<HTMLDivElement>("#shared-banner");
const isolationBanner = $<HTMLDivElement>("#isolation-banner");
const editorHost = $<HTMLDivElement>("#editor");

/** Monaco is loaded lazily so the page and Python start downloading first. */
let pg: PygroundEditor | undefined;

// ---------------------------------------------------------------------------
// Storage helpers (localStorage can throw in some private modes).

function load(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function save(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable */
  }
}

// ---------------------------------------------------------------------------
// Initial code: shared link > saved code > sample.

function codeFromHash(): string | null {
  const match = /^#code=(.+)$/.exec(location.hash);
  if (!match) return null;
  const code = decompressFromEncodedURIComponent(match[1]);
  return code || null;
}

function clearHash(): void {
  history.replaceState(null, "", location.pathname + location.search);
}

let initialCode = codeFromHash();
if (initialCode !== null) {
  sharedBanner.hidden = false;
  clearHash();
} else {
  initialCode = load(CODE_KEY) ?? SAMPLE;
}

// ---------------------------------------------------------------------------
// Theme

let dark = document.documentElement.dataset.theme !== "light";

function applyTheme(): void {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  themeBtn.setAttribute("aria-label", dark ? "Switch to light theme" : "Switch to dark theme");
  themeBtn.setAttribute("aria-pressed", String(!dark));
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#0B0E1C" : "#F5F6FA");
}
applyTheme();

// ---------------------------------------------------------------------------
// Output pane

let pendingInput: HTMLInputElement | null = null;
let outputChars = 0;

function nearBottom(): boolean {
  return outputEl.scrollHeight - outputEl.scrollTop - outputEl.clientHeight < 40;
}

function trimOutput(): void {
  if (outputChars <= MAX_OUTPUT_CHARS) return;
  while (outputChars > MAX_OUTPUT_CHARS * 0.8 && outputEl.firstChild) {
    const node = outputEl.firstChild;
    outputChars -= node.textContent?.length ?? 0;
    node.remove();
  }
  if (!outputEl.firstChild || !(outputEl.firstChild as HTMLElement).classList?.contains("trimmed")) {
    const note = document.createElement("span");
    note.className = "out-info trimmed";
    note.textContent = "[Earlier output trimmed]\n";
    outputEl.prepend(note);
  }
}

function append(text: string, kind: "stdout" | "stderr" | "info" | "echo"): void {
  if (!text) return;
  const stick = nearBottom();
  const last = outputEl.lastChild as HTMLElement | null;
  if (last && last.nodeType === 1 && last.dataset.kind === kind && !last.classList.contains("trimmed")) {
    last.append(text);
  } else {
    const span = document.createElement("span");
    span.className = `out-${kind}`;
    span.dataset.kind = kind;
    span.textContent = text;
    outputEl.append(span);
  }
  outputChars += text.length;
  trimOutput();
  if (stick) outputEl.scrollTop = outputEl.scrollHeight;
}

/** Info lines always start on a fresh line. */
function appendInfo(text: string): void {
  const content = outputEl.textContent ?? "";
  const prefix = content && !content.endsWith("\n") ? "\n" : "";
  append(prefix + text + "\n", "info");
}

function appendImage(pngBase64: string): void {
  const stick = nearBottom();
  const img = document.createElement("img");
  img.src = `data:image/png;base64,${pngBase64}`;
  img.alt = "Figure produced by matplotlib";
  img.className = "out-image";
  img.decoding = "async";
  img.addEventListener("load", () => {
    if (stick) outputEl.scrollTop = outputEl.scrollHeight;
  });
  outputEl.append(img);
  if (stick) outputEl.scrollTop = outputEl.scrollHeight;
}

function clearOutput(): void {
  removeInputBox();
  outputEl.replaceChildren();
  outputChars = 0;
}

function showInputBox(): void {
  removeInputBox();
  const stick = nearBottom();
  const input = document.createElement("input");
  input.type = "text";
  input.className = "stdin";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("autocapitalize", "off");
  input.setAttribute("aria-label", "Program input. Press Enter to send, Ctrl+D for end of file.");
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const value = input.value;
      removeInputBox();
      append(value + "\n", "echo");
      runtime.provideInput(value);
      setStatus("Running...", "busy");
    } else if (e.key === "d" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      removeInputBox();
      append("\n", "echo");
      runtime.provideInput(null);
      setStatus("Running...", "busy");
    }
  });
  outputEl.append(input);
  pendingInput = input;
  input.focus({ preventScroll: true });
  if (stick) outputEl.scrollTop = outputEl.scrollHeight;
}

function removeInputBox(): void {
  pendingInput?.remove();
  pendingInput = null;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

// ---------------------------------------------------------------------------
// Status and toolbar state

function setStatus(text: string, state: "loading" | "ready" | "busy" | "error"): void {
  statusEl.textContent = text;
  statusEl.dataset.state = state;
}

function syncButtons(): void {
  runBtn.disabled = !pg || !runtime.ready || runtime.running;
  stopBtn.disabled = !runtime.running;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
function toast(text: string, ms = 2500): void {
  toastEl.textContent = text;
  toastEl.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
    toastEl.textContent = "";
  }, ms);
}

// ---------------------------------------------------------------------------
// Runtime

let readyLabel = "Ready";
let stopRequested = false;
let importCheckId = 0;

function handle(msg: WorkerToMain): void {
  switch (msg.type) {
    case "ready":
      readyLabel = msg.version;
      setStatus(readyLabel, "ready");
      syncButtons();
      scheduleImportCheck(0);
      break;
    case "initError":
      setStatus("Python failed to load", "error");
      appendInfo(`Python could not be loaded: ${msg.error}\nCheck your connection and reload the page.`);
      break;
    case "stdout":
      append(msg.text, "stdout");
      break;
    case "stderr":
      append(msg.text, "stderr");
      break;
    case "info":
      appendInfo(msg.text);
      break;
    case "inputRequest":
      setStatus("Waiting for input", "busy");
      showInputBox();
      break;
    case "image":
      appendImage(msg.pngBase64);
      break;
    case "missingImports":
      if (msg.requestId === importCheckId) pg?.setMissingImports(msg.names, msg.lines);
      break;
    case "installDone":
      if (msg.ok) {
        appendInfo(`Installed ${msg.pkg}. It stays available until you close or reload this tab.`);
      } else {
        append(`Could not install ${msg.pkg}:\n${msg.error ?? "unknown error"}\n`, "stderr");
        appendInfo(
          "Pyground can only install pure-Python packages from PyPI, or packages built for Pyodide.",
        );
      }
      scheduleImportCheck(0);
      break;
    case "runDone": {
      removeInputBox();
      const how = stopRequested ? "Stopped" : msg.ok ? "Finished" : "Exited with an error";
      appendInfo(`[${how} in ${formatDuration(msg.durationMs)}]`);
      stopRequested = false;
      setStatus(readyLabel, "ready");
      syncButtons();
      break;
    }
  }
}

const runtime = new Runtime(handle, () => {
  removeInputBox();
  appendInfo("Runtime restarted");
  stopRequested = false;
  setStatus("Loading Python...", "loading");
  // The new worker starts without any packages installed this session.
  pg?.setMissingImports([], []);
  queueMicrotask(syncButtons);
});

if (!isolated) isolationBanner.hidden = false;

// ---------------------------------------------------------------------------
// Editor

// Paint the code straight away; Monaco replaces this when it arrives.
const placeholder = document.createElement("pre");
placeholder.className = "editor-placeholder";
placeholder.textContent = initialCode;
editorHost.append(placeholder);

function run(): void {
  if (!pg || !runtime.ready || runtime.running) return;
  clearOutput();
  stopRequested = false;
  runtime.run(pg.editor.getValue());
  setStatus("Running...", "busy");
  syncButtons();
}

function install(pkg: string): void {
  if (!runtime.ready) {
    toast("Python is still loading");
    return;
  }
  appendInfo(`Installing ${pkg} from PyPI...`);
  runtime.install(pkg);
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let importTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleImportCheck(delay = 600): void {
  if (importTimer) clearTimeout(importTimer);
  importTimer = setTimeout(() => {
    if (!pg) return;
    importCheckId += 1;
    runtime.checkImports(pg.editor.getValue(), importCheckId);
  }, delay);
}

const { createEditor } = await import("./editor");
placeholder.remove();
pg = createEditor(editorHost, initialCode, {
  dark,
  onRun: () => run(),
  onInstall: (pkg) => install(pkg),
});
const editor = pg.editor;
syncButtons();
scheduleImportCheck(0);

editor.onDidChangeModelContent(() => {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => save(CODE_KEY, editor.getValue()), 500);
  scheduleImportCheck();
});

window.addEventListener("beforeunload", () => {
  if (saveTimer) {
    clearTimeout(saveTimer);
    save(CODE_KEY, editor.getValue());
  }
});

function setEditorCode(code: string): void {
  const model = editor.getModel();
  if (!model) return;
  editor.pushUndoStop();
  editor.executeEdits("pyground", [{ range: model.getFullModelRange(), text: code }]);
  editor.pushUndoStop();
  editor.setPosition({ lineNumber: 1, column: 1 });
  editor.revealLine(1);
}

window.addEventListener("hashchange", () => {
  const code = codeFromHash();
  if (code === null) return;
  clearHash();
  setEditorCode(code);
  sharedBanner.hidden = false;
});

// ---------------------------------------------------------------------------
// Toolbar

runBtn.addEventListener("click", run);
stopBtn.addEventListener("click", () => {
  if (!runtime.running) return;
  stopRequested = true;
  setStatus("Stopping...", "busy");
  runtime.stop();
});
clearBtn.addEventListener("click", clearOutput);

themeBtn.addEventListener("click", () => {
  dark = !dark;
  save(THEME_KEY, dark ? "dark" : "light");
  applyTheme();
  pg?.setTheme(dark);
});

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

shareBtn.addEventListener("click", async () => {
  const base = import.meta.env.DEV ? `${location.origin}/` : SITE_URL;
  const url = `${base}#code=${compressToEncodedURIComponent(editor.getValue())}`;
  const ok = await copyText(url);
  if (!ok) {
    toast("Could not copy the link");
    return;
  }
  if (url.length > LONG_LINK) {
    toast(`Link copied, but it is ${url.length.toLocaleString()} characters long and may be too big for some apps`, 6000);
  } else {
    toast("Link copied");
  }
});

document.querySelectorAll<HTMLButtonElement>("[data-dismiss]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = btn.closest<HTMLElement>(".banner");
    if (target) target.hidden = true;
  });
});

// Ctrl/Cmd+Enter runs from anywhere on the page, not just the editor.
document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !editor.hasTextFocus()) {
    e.preventDefault();
    run();
  }
});

// Example snippets in the about section.
document.querySelectorAll<HTMLButtonElement>("[data-example]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const code = document.getElementById(btn.dataset.example!)?.textContent ?? "";
    setEditorCode(code.replace(/^\n/, ""));
    workspace.scrollIntoView({ behavior: "smooth", block: "start" });
    editor.focus();
  });
});

// ---------------------------------------------------------------------------
// Draggable divider (side-by-side layout only).

const stacked = window.matchMedia("(max-width: 767.98px)");

function setSplit(percent: number): void {
  const clamped = Math.min(80, Math.max(20, percent));
  workspace.style.setProperty("--split", `${clamped}%`);
  divider.setAttribute("aria-valuenow", String(Math.round(clamped)));
}

const savedSplit = Number(load(SPLIT_KEY));
setSplit(savedSplit >= 20 && savedSplit <= 80 ? savedSplit : 55);

divider.addEventListener("pointerdown", (e) => {
  if (stacked.matches) return;
  e.preventDefault();
  divider.setPointerCapture(e.pointerId);
  workspace.classList.add("dragging");
  const rect = workspace.getBoundingClientRect();
  const move = (ev: PointerEvent) => setSplit(((ev.clientX - rect.left) / rect.width) * 100);
  const up = () => {
    divider.removeEventListener("pointermove", move);
    divider.removeEventListener("pointerup", up);
    divider.removeEventListener("pointercancel", up);
    workspace.classList.remove("dragging");
    save(SPLIT_KEY, divider.getAttribute("aria-valuenow") ?? "55");
  };
  divider.addEventListener("pointermove", move);
  divider.addEventListener("pointerup", up);
  divider.addEventListener("pointercancel", up);
});

divider.addEventListener("keydown", (e) => {
  const current = Number(divider.getAttribute("aria-valuenow"));
  const step = e.shiftKey ? 10 : 2;
  if (e.key === "ArrowLeft") setSplit(current - step);
  else if (e.key === "ArrowRight") setSplit(current + step);
  else return;
  e.preventDefault();
  save(SPLIT_KEY, divider.getAttribute("aria-valuenow") ?? "55");
});


// Keep the workspace exactly one screen tall below the toolbar and any banners.
const chrome = [document.querySelector(".toolbar")!, sharedBanner, isolationBanner];
const measureChrome = () => {
  const h = chrome.reduce((sum, el) => sum + (el as HTMLElement).offsetHeight, 0);
  document.documentElement.style.setProperty("--header-h", `${h}px`);
};
const chromeObserver = new ResizeObserver(measureChrome);
chrome.forEach((el) => chromeObserver.observe(el));
measureChrome();
