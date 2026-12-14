/** A dialog owns only its preview, never a submitted job or another dialog's reader. */
export function createSubtitleInspections() {
  const pending = new Map<string, AbortController>()
  return {
    async run<T>(id: string, inspect: (signal: AbortSignal) => Promise<T>): Promise<T> {
      if (pending.has(id)) throw new Error('音轨检查请求重复')
      const controller = new AbortController()
      pending.set(id, controller)
      try {
        const result = await inspect(controller.signal)
        controller.signal.throwIfAborted()
        return result
      } finally { pending.delete(id) }
    },
    cancel(id: string): void { pending.get(id)?.abort() },
    clear(): void { for (const controller of pending.values()) controller.abort() }
  }
}
