import { useMemo } from 'react'
import { api } from '../api'

export function useSubtitleInspection() {
  return useMemo(() => {
    let current: string | undefined
    const cancel = () => {
      if (current) void api.playback.cancelSubtitleInspection(current).catch(() => {})
      current = undefined
    }
    return {
      cancel,
      async run<T>(read: (requestId: string) => Promise<T>): Promise<T | undefined> {
        cancel()
        const id = crypto.randomUUID()
        current = id
        try {
          const result = await read(id)
          if (current === id) return result
        } catch (error) {
          if (current === id) throw error
        } finally { if (current === id) current = undefined }
      }
    }
  }, [])
}
