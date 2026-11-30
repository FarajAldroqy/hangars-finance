export {}

declare global {
  interface Window {
    api: {
      invoke: (channel: string, ...args: unknown[]) => Promise<{ ok: boolean; data?: unknown; error?: string }>
      onUpdate: (cb: (state: unknown) => void) => () => void
    }
  }
}
