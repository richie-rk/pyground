// Typed messages between the main thread and the Python worker.

export const PYODIDE_VERSION = "314.0.8";
export const PYODIDE_INDEX_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

/** Layout of the stdin SharedArrayBuffer: Int32 flag, Int32 byte length, then the data region. */
export const STDIN_HEADER_BYTES = 8;
export const STDIN_DATA_BYTES = 64 * 1024;
export const STDIN_FLAG = 0;
export const STDIN_LENGTH = 1;
export const STDIN_IDLE = 0;
export const STDIN_READY = 1;
export const STDIN_CANCEL = 2;

export interface InitMessage {
  type: "init";
  stdinBuffer: SharedArrayBuffer | null;
  interruptBuffer: SharedArrayBuffer | null;
}

export type MainToWorker =
  | InitMessage
  | { type: "run"; code: string }
  | { type: "install"; pkg: string }
  | { type: "checkImports"; code: string; requestId: number };

export type WorkerToMain =
  | { type: "ready"; version: string }
  | { type: "initError"; error: string }
  | { type: "stdout"; text: string }
  | { type: "stderr"; text: string }
  | { type: "info"; text: string }
  | { type: "inputRequest"; prompt: string }
  | { type: "image"; pngBase64: string }
  | { type: "missingImports"; names: string[]; lines: number[][]; requestId: number }
  | { type: "installDone"; pkg: string; ok: boolean; error?: string }
  | { type: "runDone"; ok: boolean; durationMs: number };

/** Import names whose PyPI distribution has a different name. */
export const IMPORT_TO_PACKAGE: Record<string, string> = {
  sklearn: "scikit-learn",
  PIL: "pillow",
  bs4: "beautifulsoup4",
  yaml: "pyyaml",
  cv2: "opencv-python",
  dateutil: "python-dateutil",
  dotenv: "python-dotenv",
  skimage: "scikit-image",
  attr: "attrs",
  Crypto: "pycryptodome",
  jwt: "pyjwt",
  magic: "python-magic",
  docx: "python-docx",
  pptx: "python-pptx",
  serial: "pyserial",
  usb: "pyusb",
  google: "protobuf",
  OpenSSL: "pyopenssl",
  slugify: "python-slugify",
  Levenshtein: "python-levenshtein",
  multipart: "python-multipart",
  frontmatter: "python-frontmatter",
  fitz: "pymupdf",
  git: "gitpython",
  ruamel: "ruamel.yaml",
};

export function packageForImport(name: string): string {
  return IMPORT_TO_PACKAGE[name] ?? name;
}
