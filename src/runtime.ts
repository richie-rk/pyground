// Main-thread side of the Python worker: shared buffers, Stop, restart.

import {
  STDIN_CANCEL,
  STDIN_DATA_BYTES,
  STDIN_FLAG,
  STDIN_HEADER_BYTES,
  STDIN_LENGTH,
  STDIN_READY,
  type MainToWorker,
  type WorkerToMain,
} from "./protocol";
import PythonWorker from "./worker?worker";

export const isolated = typeof SharedArrayBuffer !== "undefined" && self.crossOriginIsolated === true;

const STOP_GRACE_MS = 2000;

export class Runtime {
  private worker!: Worker;
  private stdinBuffer: SharedArrayBuffer | null = null;
  private interruptBuffer: SharedArrayBuffer | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private awaitingInput = false;
  ready = false;
  running = false;

  constructor(private onMessage: (msg: WorkerToMain) => void, private onRestart: () => void) {
    this.start();
  }

  private start(): void {
    this.ready = false;
    this.running = false;
    this.awaitingInput = false;
    if (isolated) {
      this.stdinBuffer = new SharedArrayBuffer(STDIN_HEADER_BYTES + STDIN_DATA_BYTES);
      this.interruptBuffer = new SharedArrayBuffer(1);
    }
    this.worker = new PythonWorker();
    this.worker.onmessage = (e: MessageEvent<WorkerToMain>) => this.handle(e.data);
    this.worker.onerror = (e) => {
      this.onMessage({ type: "initError", error: e.message || "The Python worker failed to start." });
    };
    this.send({ type: "init", stdinBuffer: this.stdinBuffer, interruptBuffer: this.interruptBuffer });
  }

  private handle(msg: WorkerToMain): void {
    if (msg.type === "ready") this.ready = true;
    if (msg.type === "inputRequest") this.awaitingInput = true;
    if (msg.type === "runDone") {
      this.running = false;
      this.awaitingInput = false;
      if (this.stopTimer !== null) {
        clearTimeout(this.stopTimer);
        this.stopTimer = null;
      }
    }
    this.onMessage(msg);
  }

  private send(msg: MainToWorker): void {
    this.worker.postMessage(msg);
  }

  run(code: string): void {
    if (!this.ready || this.running) return;
    this.running = true;
    this.send({ type: "run", code });
  }

  install(pkg: string): void {
    if (this.ready) this.send({ type: "install", pkg });
  }

  checkImports(code: string, requestId: number): void {
    if (this.ready) this.send({ type: "checkImports", code, requestId });
  }

  /** Answer a pending input() call. `text === null` sends end of file. */
  provideInput(text: string | null): void {
    if (!this.stdinBuffer || !this.awaitingInput) return;
    this.awaitingInput = false;
    const flag = new Int32Array(this.stdinBuffer, 0, 2);
    const data = new Uint8Array(this.stdinBuffer, STDIN_HEADER_BYTES, STDIN_DATA_BYTES);
    let length = -1;
    if (text !== null) {
      const bytes = new TextEncoder().encode(text);
      length = Math.min(bytes.length, STDIN_DATA_BYTES);
      data.set(bytes.subarray(0, length));
    }
    Atomics.store(flag, STDIN_LENGTH, length);
    Atomics.store(flag, STDIN_FLAG, STDIN_READY);
    Atomics.notify(flag, STDIN_FLAG);
  }

  stop(): void {
    if (!this.running) return;
    if (!this.interruptBuffer) {
      this.restart();
      return;
    }
    new Uint8Array(this.interruptBuffer)[0] = 2; // SIGINT -> KeyboardInterrupt
    if (this.awaitingInput && this.stdinBuffer) {
      this.awaitingInput = false;
      const flag = new Int32Array(this.stdinBuffer, 0, 2);
      Atomics.store(flag, STDIN_FLAG, STDIN_CANCEL);
      Atomics.notify(flag, STDIN_FLAG);
    }
    if (this.stopTimer === null) {
      this.stopTimer = setTimeout(() => {
        this.stopTimer = null;
        if (this.running) this.restart();
      }, STOP_GRACE_MS);
    }
  }

  restart(): void {
    if (this.stopTimer !== null) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    this.worker.terminate();
    this.onRestart();
    this.start();
  }
}
