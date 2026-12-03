<div align="center">

[![Pyground](https://github.com/richie-rk/pyground/raw/main/docs/pyground_header.png)](https://pyground.richykoshy.dev)

A free, ad-free online Python interpreter that runs entirely in your browser. Real CPython compiled to WebAssembly, with `input()`, inline matplotlib plots, and pip packages from PyPI. No backend, no accounts, no tracking.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT) [![Python 3.14](https://img.shields.io/badge/Python-3.14-blue.svg)](https://pyodide.org/) [![Pyodide](https://img.shields.io/badge/Pyodide-314.0.8-6c5ce7.svg)](https://pyodide.org/) [![CI & Deploy](https://github.com/richie-rk/pyground/actions/workflows/ci-deploy.yml/badge.svg)](https://github.com/richie-rk/pyground/actions/workflows/ci-deploy.yml) [![Live site](https://img.shields.io/badge/Live-pyground.richykoshy.dev-5FD4B0.svg)](https://pyground.richykoshy.dev)

</div>

[![Pyground running a matplotlib plot](https://github.com/richie-rk/pyground/raw/main/docs/screenshots/01_matplotlib.png)](https://pyground.richykoshy.dev)

## Why I built this

Most free online Python interpreters are covered in ads, ask you to sign up, or send your code to a server to run it. I wanted one I could point anyone to that does none of that: open the page, write some Python, press Run.

Browsers can now run real CPython through [Pyodide](https://pyodide.org/), so there is no need for a server at all. Your code runs on your own machine, inside the page, and never leaves it. That's what Pyground is.

## Table of Contents

- [Overview](#overview)
- [Screenshots](#screenshots)
- [Features](#features)
- [Installation](#installation)
- [Usage](#usage)
- [Configuration](#configuration)
- [Deployment](#deployment)
- [How It Works](#how-it-works)
- [Contributing](#contributing)
- [Acknowledgements](#acknowledgements)

## Overview

Pyground is a static site: one HTML page, a Monaco code editor, and a Web Worker that runs Python with Pyodide. Python and its scientific packages load from the jsDelivr CDN, and anything else can be installed from PyPI with one click.

It is built with Vite and plain TypeScript (no framework) and is deployed to Cloudflare Pages at [pyground.richykoshy.dev](https://pyground.richykoshy.dev).

## Screenshots

### Interactive input

Programs that call `input()` pause and wait for you. You answer inline at the end of the output, just like in a terminal.

[![input() support](https://github.com/richie-rk/pyground/raw/main/docs/screenshots/02_input.png)](docs/screenshots/02_input.png)

### Install packages from PyPI

Import a package that isn't installed and Pyground underlines it. Use the quick fix (Ctrl+.) or the link in the hover to install it with micropip.

[![Quick fix to install a package](https://github.com/richie-rk/pyground/raw/main/docs/screenshots/03_quick_fix.png)](docs/screenshots/03_quick_fix.png)

[![Package installed and code run](https://github.com/richie-rk/pyground/raw/main/docs/screenshots/04_installed.png)](docs/screenshots/04_installed.png)

### On a phone

Below 768 px wide the editor stacks above the output.

<img src="https://github.com/richie-rk/pyground/raw/main/docs/screenshots/05_phone.png" alt="Pyground on a phone-width screen" width="300">

## Features

- Real CPython 3.14 in the browser via Pyodide, running in a Web Worker so the page never freezes
- `input()` works: programs ask questions and you answer inline in the output
- Stop button that raises `KeyboardInterrupt`, even while a program is waiting for input, and restarts Python if it doesn't stop within 2 seconds
- numpy, pandas, scipy, matplotlib and other Pyodide packages load automatically when you import them
- Missing imports are underlined as you type, with a one-click install from PyPI (common name differences such as `sklearn` to `scikit-learn` or `PIL` to `pillow` are handled)
- matplotlib figures appear inline at the point where `plt.show()` is called
- Full Python tracebacks, stderr in red, and the run time after each run
- Autosave to local storage, so your code is still there when you come back
- Share links that carry the code inside the URL itself, so no server stores anything
- Dark and light themes, a draggable editor/output divider, and a layout that works on phones
- No cookies, no analytics, no ads, no accounts

## Installation

### Prerequisites

- Node.js 20.19+ (CI uses Node 24)
- npm
- A modern browser (Chrome, Edge, Firefox or Safari)

### Setup

Clone the repository:

```bash
git clone https://github.com/richie-rk/pyground.git
cd pyground
```

Install dependencies:

```bash
npm install
```

Verify the build:

```bash
npm run build
```

## Usage

### Development server

```bash
npm run dev
```

Then open <http://localhost:5173>. The dev server sends the cross-origin isolation headers, so `input()` and Stop work locally too.

### Production build

```bash
npm run build    # type-check with tsc, then build to dist/
npm run preview  # serve dist/ at http://localhost:4173 with the same headers
```

### Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+Enter` / `Cmd+Enter` | Run |
| `Ctrl+.` | Quick fix (install a missing package) |
| `Enter` in the input box | Send a line to `input()` |
| `Ctrl+D` in the input box | Send end of file |

## Configuration

| Setting | Where | Notes |
| --- | --- | --- |
| Pyodide version | `src/protocol.ts` (`PYODIDE_VERSION`) | Also bump the `pyodide` dev dependency, which is used only for types |
| Import to PyPI name map | `src/protocol.ts` (`IMPORT_TO_PACKAGE`) | e.g. `cv2` to `opencv-python` |
| Response headers | `public/_headers` | COOP/COEP for cross-origin isolation, plus caching |
| Theme colours and fonts | `src/style.css` | CSS variables matching [richykoshy.dev](https://richykoshy.dev) |

Browser storage keys:

| Key | Holds |
| --- | --- |
| `pyground:code` | The editor contents |
| `pyground:theme` | `dark` or `light` |
| `pyground:split` | The editor/output divider position |

## Deployment

Pyground deploys to Cloudflare Pages from GitHub Actions (`.github/workflows/ci-deploy.yml`):

1. Every push and pull request installs dependencies, type-checks, builds, and checks that `dist/_headers` has the isolation headers.
2. Pushes to `main` deploy to production at [pyground.richykoshy.dev](https://pyground.richykoshy.dev). Pull requests from this repository get a preview deployment.
3. After deploying, the workflow checks that the live page is served with `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy`.

The workflow needs two repository secrets:

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | An API token with the **Cloudflare Pages: Edit** permission |
| `CLOUDFLARE_ACCOUNT_ID` | The Cloudflare account ID |

## How It Works

| Piece | How | Where |
| --- | --- | --- |
| Python runtime | Pyodide loaded from jsDelivr in a module Web Worker, never bundled | `src/worker.ts` |
| Worker protocol | Typed messages: `run`, `install`, `checkImports` in; `ready`, `stdout`, `stderr`, `inputRequest`, `image`, `missingImports`, `installDone`, `runDone` out | `src/protocol.ts` |
| Output | stdout/stderr batched every 16 ms or 4 KB, so print-heavy loops don't flood the page | `src/worker.ts` |
| `input()` | A `SharedArrayBuffer` (status flag, length, 64 KB data). The worker blocks with `Atomics.wait` until the page writes the reply | `src/runtime.ts`, `src/worker.ts` |
| Stop | `pyodide.setInterruptBuffer` with a shared byte; writing `2` (SIGINT) raises `KeyboardInterrupt`. After 2 s the worker is replaced | `src/runtime.ts` |
| Packages | `loadPackagesFromImports` before each run; `pyodide.code.find_imports` while editing to flag imports that aren't installed or in the Pyodide lockfile; `micropip.install` for the rest | `src/worker.ts`, `src/editor.ts` |
| matplotlib | `Agg` backend, `plt.show()` replaced with a function that sends each figure as a PNG | `src/worker.ts` |
| Sharing | `lz-string` `compressToEncodedURIComponent` into `#code=...` | `src/main.ts` |
| Cross-origin isolation | `public/_headers` sets COOP `same-origin` and COEP `require-corp`; jsDelivr serves files with CORS and CORP headers, so Pyodide still loads | `public/_headers` |

`SharedArrayBuffer` needs a cross-origin isolated page. If the page is ever served without the headers, Pyground shows a warning: plain runs still work, `input()` is unavailable, and Stop restarts Python instead of interrupting it.

## Contributing

Contributions are welcome, whether it's a bug fix, a new feature, or a better default. Here's the flow I'd like you to follow.

1. Fork the repository and clone your fork locally.
2. Before you write any code, open an issue. If it's a bug, describe how to reproduce it (the code you ran, your browser, and what you saw). If it's a feature, explain what you want to add and why. This gives us a place to agree on the approach before any work happens, and it saves you from building something that ends up not fitting the project.
3. Create a branch for your change off `main`.
4. Make your change and run `npm run build` before you push. It type-checks the project and fails on errors.
5. Open a pull request and link it to the issue (for example, "Closes #12"). That keeps the bug or feature and the work that fixed it tied together.

If you're not sure whether something is worth doing, open an issue anyway and ask. I'd rather talk it through early than have you spend time on something I can't merge.

## Acknowledgements

- [Pyodide](https://pyodide.org/), which makes CPython and its scientific stack run in the browser.
- [Monaco Editor](https://microsoft.github.io/monaco-editor/), the editor behind VS Code.
- [lz-string](https://github.com/pieroxy/lz-string) for compact share links.
- Built with [Vite](https://vite.dev/) and [TypeScript](https://www.typescriptlang.org/), hosted on [Cloudflare Pages](https://pages.cloudflare.com/), with Python files served by [jsDelivr](https://www.jsdelivr.com/).
- Set in [IBM Plex](https://www.ibm.com/plex/).

Built by [Richy Koshy](https://richykoshy.dev) as a free, ad-free place to run Python.
