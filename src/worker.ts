/// <reference lib="webworker" />
// Runs all Python code. Pyodide is loaded from the jsDelivr CDN, never bundled.

import type { loadPyodide as LoadPyodide } from "pyodide";
import {
  PYODIDE_INDEX_URL,
  STDIN_CANCEL,
  STDIN_DATA_BYTES,
  STDIN_FLAG,
  STDIN_HEADER_BYTES,
  STDIN_IDLE,
  STDIN_LENGTH,
  type MainToWorker,
  type WorkerToMain,
} from "./protocol";

type Pyodide = Awaited<ReturnType<typeof LoadPyodide>>;

declare const self: DedicatedWorkerGlobalScope;

let pyodide: Pyodide | null = null;
let stdinFlag: Int32Array | null = null;
let stdinData: Uint8Array | null = null;
let interrupt: Uint8Array | null = null;
let micropipLoaded = false;
/** Serialises runs, installs and import checks so they never interleave. */
let queue: Promise<unknown> = Promise.resolve();

function post(msg: WorkerToMain): void {
  self.postMessage(msg);
}

// ---------------------------------------------------------------------------
// Batched stdout / stderr: flush every ~16 ms or 4 KB.
// Timers cannot fire while Python runs synchronously, so the time check also
// happens on every write.

const FLUSH_MS = 16;
const FLUSH_BYTES = 4096;

class Stream {
  private buf = "";
  private last = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private decoder = new TextDecoder();
  /** Text after the last newline, used as the input() prompt. */
  tail = "";

  constructor(private kind: "stdout" | "stderr") {}

  write = (bytes: Uint8Array): number => {
    // Keep the other stream in order with this one.
    (this.kind === "stdout" ? stderr : stdout).flush();
    const text = this.decoder.decode(bytes, { stream: true });
    this.buf += text;
    const nl = text.lastIndexOf("\n");
    this.tail = nl === -1 ? this.tail + text : text.slice(nl + 1);
    const now = performance.now();
    if (this.buf.length >= FLUSH_BYTES || now - this.last >= FLUSH_MS) {
      this.flush();
    } else if (this.timer === null) {
      this.timer = setTimeout(() => this.flush(), FLUSH_MS);
    }
    return bytes.length;
  };

  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.last = performance.now();
    if (!this.buf) return;
    post({ type: this.kind, text: this.buf });
    this.buf = "";
  }
}

const stdout = new Stream("stdout");
const stderr = new Stream("stderr");

function flushAll(): void {
  stdout.flush();
  stderr.flush();
}

// ---------------------------------------------------------------------------
// input(): block on the shared stdin buffer until the main thread answers.

function readStdin(): string | null {
  flushAll();
  if (!stdinFlag || !stdinData) {
    post({ type: "stderr", text: "input() needs cross-origin isolation, which this page does not have.\n" });
    return null;
  }
  Atomics.store(stdinFlag, STDIN_FLAG, STDIN_IDLE);
  post({ type: "inputRequest", prompt: stdout.tail });
  while (Atomics.load(stdinFlag, STDIN_FLAG) === STDIN_IDLE) {
    Atomics.wait(stdinFlag, STDIN_FLAG, STDIN_IDLE, 500);
  }
  const flag = Atomics.load(stdinFlag, STDIN_FLAG);
  const length = Atomics.load(stdinFlag, STDIN_LENGTH);
  Atomics.store(stdinFlag, STDIN_FLAG, STDIN_IDLE);
  stdout.tail = "";
  if (flag === STDIN_CANCEL) {
    // The main thread has already written SIGINT to the interrupt buffer.
    pyodide!.checkInterrupt();
    return null;
  }
  if (length < 0) return null; // Ctrl+D: end of file
  const text = new TextDecoder().decode(stdinData.slice(0, length));
  return text + "\n";
}

// ---------------------------------------------------------------------------
// Python-side helpers. Kept out of the user's namespace.

const PY_HELPERS = String.raw`
import sys, io, ast, base64, importlib.util

def _missing_imports(code, known):
    from pyodide.code import find_imports
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return [], []
    try:
        names = set(find_imports(code))
    except Exception:
        names = set()
    lines = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                lines.setdefault(alias.name.split(".")[0], []).append(node.lineno)
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            lines.setdefault(node.module.split(".")[0], []).append(node.lineno)
    out = []
    for name in sorted(names):
        if name in known or name in sys.modules or name in sys.stdlib_module_names:
            continue
        try:
            if importlib.util.find_spec(name) is not None:
                continue
        except Exception:
            pass
        out.append(name)
    return out, [sorted(set(lines.get(n, []))) for n in out]

def _flush_figures():
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is None:
        return
    from _pyground import post_image
    for num in plt.get_fignums():
        fig = plt.figure(num)
        buf = io.BytesIO()
        fig.savefig(buf, format="png", dpi=110, bbox_inches="tight")
        post_image(base64.b64encode(buf.getvalue()).decode("ascii"))
    plt.close("all")

def _prepare_matplotlib():
    if "matplotlib" not in sys.modules and importlib.util.find_spec("matplotlib") is None:
        return
    import matplotlib
    matplotlib.use("Agg", force=True)
    import matplotlib.pyplot as plt
    if getattr(plt.show, "_pyground", False):
        return
    def show(*args, **kwargs):
        _flush_figures()
    show._pyground = True
    plt.show = show
`;

let helpers: { missing: any; flushFigures: any; prepareMpl: any } | null = null;
let knownImports: any = null;

// ---------------------------------------------------------------------------

async function init(stdinBuffer: SharedArrayBuffer | null, interruptBuffer: SharedArrayBuffer | null) {
  if (stdinBuffer) {
    stdinFlag = new Int32Array(stdinBuffer, 0, 2);
    stdinData = new Uint8Array(stdinBuffer, STDIN_HEADER_BYTES, STDIN_DATA_BYTES);
  }
  const mod = (await import(/* @vite-ignore */ `${PYODIDE_INDEX_URL}pyodide.mjs`)) as {
    loadPyodide: typeof LoadPyodide;
  };
  const py = await mod.loadPyodide({ indexURL: PYODIDE_INDEX_URL });
  py.setStdout({ write: stdout.write, isatty: false });
  py.setStderr({ write: stderr.write, isatty: false });
  py.setStdin({ stdin: readStdin, isatty: false });
  if (interruptBuffer) {
    interrupt = new Uint8Array(interruptBuffer);
    py.setInterruptBuffer(interrupt);
  }
  py.registerJsModule("_pyground", {
    post_image(pngBase64: string) {
      flushAll();
      post({ type: "image", pngBase64 });
    },
  });
  const ns = py.globals.get("dict")();
  py.runPython(PY_HELPERS, { globals: ns });
  helpers = {
    missing: ns.get("_missing_imports"),
    flushFigures: ns.get("_flush_figures"),
    prepareMpl: ns.get("_prepare_matplotlib"),
  };
  const known = new Set<string>();
  for (const pkg of Object.values(py.lockfile.packages)) {
    for (const name of pkg.imports ?? []) known.add(name);
  }
  knownImports = py.toPy(known);
  pyodide = py;
  const python = py.runPython("import sys; sys.version.split()[0]") as string;
  post({ type: "ready", version: `Python ${python} · Pyodide ${py.version}` });
}

/** Drop Pyodide's own frames from the top of a traceback. */
function cleanTraceback(message: string): string {
  const lines = message.split("\n");
  const first = lines.findIndex((l) => /^ {2}File "main\.py"/.test(l));
  if (lines[0]?.startsWith("Traceback") && first > 1) {
    return [lines[0], ...lines.slice(first)].join("\n");
  }
  return message;
}

function errorText(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) return String((err as Error).message);
  return String(err);
}

async function run(code: string) {
  const py = pyodide!;
  const start = performance.now();
  let ok = true;
  if (interrupt) interrupt[0] = 0;
  try {
    await py.loadPackagesFromImports(code, {
      messageCallback: (msg: string) => {
        if (/^Loading /.test(msg)) post({ type: "info", text: msg.replace(/\.*$/, "...") });
      },
      errorCallback: (msg: string) => post({ type: "stderr", text: msg + "\n" }),
    });
    helpers!.prepareMpl();
    const globals = py.toPy({ __name__: "__main__" });
    try {
      await py.runPythonAsync(code, { globals, filename: "main.py" });
      helpers!.flushFigures();
    } finally {
      globals.destroy();
    }
  } catch (err) {
    ok = false;
    flushAll();
    const text = cleanTraceback(errorText(err));
    post({ type: "stderr", text: text.endsWith("\n") ? text : text + "\n" });
    const missing = /ModuleNotFoundError: No module named '([^'.]+)/.exec(text);
    if (missing) {
      post({
        type: "info",
        text: `Tip: hover the underlined import in the editor to install '${missing[1]}' from PyPI.`,
      });
    }
    try {
      helpers!.flushFigures();
    } catch {
      /* ignore */
    }
  }
  flushAll();
  if (interrupt) interrupt[0] = 0;
  post({ type: "runDone", ok, durationMs: performance.now() - start });
}

async function install(pkg: string) {
  const py = pyodide!;
  try {
    if (!micropipLoaded) {
      await py.loadPackage("micropip", { messageCallback: () => {} });
      micropipLoaded = true;
    }
    const micropip = py.pyimport("micropip");
    try {
      await micropip.install(pkg);
    } finally {
      micropip.destroy();
    }
    py.runPython("import importlib; importlib.invalidate_caches()");
    post({ type: "installDone", pkg, ok: true });
  } catch (err) {
    // micropip's traceback is noise here; keep the final exception and its notes.
    const text = errorText(err).trimEnd();
    const lines = text.split("\n");
    let last = -1;
    lines.forEach((l, i) => {
      if (/^[A-Za-z_][\w.]*(Error|Exception)\b/.test(l)) last = i;
    });
    post({ type: "installDone", pkg, ok: false, error: last >= 0 ? lines.slice(last).join("\n") : text });
  }
}

function checkImports(code: string, requestId: number) {
  try {
    const result = helpers!.missing(code, knownImports);
    const [names, lines] = result.toJs() as [string[], number[][]];
    result.destroy();
    post({ type: "missingImports", names, lines, requestId });
  } catch {
    post({ type: "missingImports", names: [], lines: [], requestId });
  }
}

self.onmessage = (event: MessageEvent<MainToWorker>) => {
  const msg = event.data;
  if (msg.type === "init") {
    init(msg.stdinBuffer, msg.interruptBuffer).catch((err) =>
      post({ type: "initError", error: errorText(err) }),
    );
    return;
  }
  queue = queue.then(() => {
    if (!pyodide) return;
    switch (msg.type) {
      case "run":
        return run(msg.code);
      case "install":
        return install(msg.pkg);
      case "checkImports":
        return checkImports(msg.code, msg.requestId);
    }
  });
};
