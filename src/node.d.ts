// The few Node built-ins src/notify.ts uses (it runs in Orca's Node plugin host). Types only, so the
// repo needs no @types/node. Same shapes as mail-orca's src/node.d.ts.
interface Buffer extends Uint8Array {
  toString(encoding?: 'utf8' | 'base64' | 'latin1' | 'hex'): string
}
declare const Buffer: {
  from(data: string | Uint8Array, encoding?: 'utf8' | 'base64' | 'latin1'): Buffer
}

declare const process: { platform: string }

declare module 'node:fs' {
  export const constants: { X_OK: number }
  export const promises: { access(path: string, mode: number): Promise<void> }
}

declare module 'node:url' {
  export function fileURLToPath(url: URL | string): string
}

declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: string[],
    options: { timeout?: number; maxBuffer?: number },
    done: (error: (Error & { code?: number | string; killed?: boolean; signal?: string | null }) | null, stdout: string, stderr: string) => void
  ): unknown
  export function spawn(
    file: string,
    args: string[],
    options: { stdio: ['ignore', 'pipe', 'ignore'] }
  ): {
    stdout: { on(event: 'data', listener: (chunk: Uint8Array) => void): void } | null
    on(event: 'error', listener: (error: Error) => void): void
    on(event: 'close', listener: (code: number | null) => void): void
    kill(): void
  }
}
