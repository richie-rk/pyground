// Monaco, trimmed to the editor core, the contributions Pyground uses and Python.

import * as monaco from "@monaco/editor/editor.api.js";
import "@monaco/editor/contrib/bracketMatching/browser/bracketMatching.js";
import "@monaco/editor/contrib/clipboard/browser/clipboard.js";
import "@monaco/editor/contrib/codeAction/browser/codeActionContributions.js";
import "@monaco/editor/contrib/comment/browser/comment.js";
import "@monaco/editor/contrib/contextmenu/browser/contextmenu.js";
import "@monaco/editor/contrib/cursorUndo/browser/cursorUndo.js";
import "@monaco/editor/contrib/find/browser/findController.js";
import "@monaco/editor/contrib/folding/browser/folding.js";
import "@monaco/editor/contrib/gotoError/browser/gotoError.js";
import "@monaco/editor/contrib/hover/browser/hoverContribution.js";
import "@monaco/editor/contrib/indentation/browser/indentation.js";
import "@monaco/editor/contrib/lineSelection/browser/lineSelection.js";
import "@monaco/editor/contrib/linesOperations/browser/linesOperations.js";
import "@monaco/editor/contrib/multicursor/browser/multicursor.js";
import "@monaco/editor/contrib/suggest/browser/suggestController.js";
import "@monaco/editor/contrib/wordHighlighter/browser/wordHighlighter.js";
import "@monaco/editor/contrib/wordOperations/browser/wordOperations.js";
import "@monaco/editor/browser/coreCommands.js";
import "@monaco/editor/common/standaloneStrings.js";
import "@monaco/base/browser/ui/codicons/codicon/codicon.css";
import "@monaco/base/browser/ui/codicons/codicon/codicon-modifiers.css";
import "@monaco/languages/definitions/python/register.js";
import EditorWorker from "@monaco/editor/editor.worker.start.js?worker";

import { packageForImport } from "./protocol";

(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

const MARKER_OWNER = "pyground-imports";
const INSTALL_COMMAND = "pyground.installPackage";

export interface PygroundEditor {
  editor: monaco.editor.IStandaloneCodeEditor;
  setTheme(dark: boolean): void;
  setMissingImports(names: string[], lines: number[][]): void;
}

export function createEditor(
  host: HTMLElement,
  initialCode: string,
  opts: { dark: boolean; onRun: () => void; onInstall: (pkg: string) => void },
): PygroundEditor {
  const editor = monaco.editor.create(host, {
    value: initialCode,
    language: "python",
    theme: opts.dark ? "vs-dark" : "vs",
    automaticLayout: true,
    fontFamily: '"IBM Plex Mono", "Plex Mono Fallback", ui-monospace, monospace',
    fontSize: 14,
    lineHeight: 22,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    tabSize: 4,
    insertSpaces: true,
    renderLineHighlight: "line",
    padding: { top: 12, bottom: 12 },
    fixedOverflowWidgets: true,
    lightbulb: { enabled: monaco.editor.ShowLightbulbIconMode.OnCode },
    ariaLabel: "Python code editor",
  });

  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, opts.onRun);

  monaco.editor.registerCommand(INSTALL_COMMAND, (_accessor, pkg: string) => opts.onInstall(pkg));

  // The marker message names the import; Monaco passes back only the marker data.
  const NOT_INSTALLED = /^'([^']+)' is not installed\./;
  const markerFor = (m: monaco.editor.IMarkerData) => NOT_INSTALLED.test(m.message);
  const pkgFromMarker = (m: monaco.editor.IMarkerData) => packageForImport(NOT_INSTALLED.exec(m.message)![1]);

  monaco.languages.registerCodeActionProvider("python", {
    provideCodeActions(_model, _range, context) {
      const actions: monaco.languages.CodeAction[] = context.markers.filter(markerFor).map((m) => {
        const pkg = pkgFromMarker(m);
        return {
          title: `pip install ${pkg}`,
          kind: "quickfix",
          diagnostics: [m],
          isPreferred: true,
          command: { id: INSTALL_COMMAND, title: `Install ${pkg}`, arguments: [pkg] },
        };
      });
      return { actions, dispose() {} };
    },
  });

  monaco.languages.registerHoverProvider("python", {
    provideHover(model, position) {
      const markers = monaco.editor
        .getModelMarkers({ owner: MARKER_OWNER, resource: model.uri })
        .filter((m) => m.startLineNumber === position.lineNumber);
      if (!markers.length) return null;
      return {
        range: new monaco.Range(position.lineNumber, 1, position.lineNumber, model.getLineMaxColumn(position.lineNumber)),
        contents: markers.map((m) => {
          const pkg = pkgFromMarker(m);
          const args = encodeURIComponent(JSON.stringify([pkg]));
          return {
            value: `[Install \`${pkg}\` from PyPI](command:${INSTALL_COMMAND}?${args})`,
            isTrusted: true,
          };
        }),
      };
    },
  });

  return {
    editor,
    setTheme(dark) {
      monaco.editor.setTheme(dark ? "vs-dark" : "vs");
    },
    setMissingImports(names, lines) {
      const model = editor.getModel();
      if (!model) return;
      const markers: monaco.editor.IMarkerData[] = [];
      names.forEach((name, i) => {
        const pkg = packageForImport(name);
        for (const line of lines[i] ?? []) {
          if (line < 1 || line > model.getLineCount()) continue;
          const text = model.getLineContent(line);
          const col = text.indexOf(name);
          const startColumn = col >= 0 ? col + 1 : model.getLineFirstNonWhitespaceColumn(line) || 1;
          const endColumn = col >= 0 ? col + 1 + name.length : model.getLineMaxColumn(line);
          markers.push({
            severity: monaco.MarkerSeverity.Warning,
            message:
              pkg === name
                ? `'${name}' is not installed. Click to install from PyPI.`
                : `'${name}' is not installed. Click to install '${pkg}' from PyPI.`,
            startLineNumber: line,
            endLineNumber: line,
            startColumn,
            endColumn,
          });
        }
      });
      monaco.editor.setModelMarkers(model, MARKER_OWNER, markers);
    },
  };
}
