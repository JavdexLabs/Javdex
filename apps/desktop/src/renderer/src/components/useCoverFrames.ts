import { useEffect, useRef, useState } from 'react'
import type { CoverFrame, CoverFrameCommand } from '@shared/desktop/playback'
import { api } from '../api'

export const positions = [10, 20, 35, 50, 65, 80, 90]
type Move = 'play' | 'pause' | 'previous' | 'next' | number
interface Controller {
  move: (action: Move) => void
  pin: () => Promise<string>
}

export function discardFrame(id: string): void {
  void api.playback.coverFrame({ action: 'discard', id }).catch(() => {})
}

export function useCoverFrames(libraryId: number, videoId: number, resourceId: number) {
  const controller = useRef<Controller | null>(null)
  const [frame, setFrame] = useState<CoverFrame>()
  const [samples, setSamples] = useState<Record<number, CoverFrame>>({})
  const [playing, setPlaying] = useState(false)
  const [pending, setPending] = useState(true)
  const [cursor, setCursor] = useState<number>()
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const id = crypto.randomUUID()
    let disposed = false
    let pinned = false
    let running = false
    let revision = 0
    let timer: number
    let selected: CoverFrame | undefined
    let tail = Promise.resolve()
    const remaining = positions.filter(value => value !== 50)
    const fail = (): void => {
      if (disposed) return
      window.clearTimeout(timer)
      setPlaying(false)
      setError(true)
      setPending(false)
    }
    // Only one request in flight. New slider input supersedes queued reads,
    // and suggestions run only while the user is idle.
    const enqueue = (command: CoverFrameCommand, percent?: number): void => {
      const current = revision
      tail = tail.then(async () => {
        if (disposed || current !== revision) return
        const result = await api.playback.coverFrame(command)
        if (disposed) return
        if (!result) return fail()
        if (percent !== undefined) {
          setSamples(old => ({ ...old, [percent]: result }))
          if (remaining[0] === percent) remaining.shift()
        }
        if (current !== revision) return
        if (command.action !== 'sample') {
          selected = result
          setFrame(result)
          setCursor(undefined)
          setPending(false)
          if (result.seconds >= result.duration) running = false
          setPlaying(running)
        }
        const next = remaining[0]
        if (running) timer = window.setTimeout(() => enqueue({ id, action: 'read' }), 60)
        else if (next && selected) {
          const seconds = selected.duration * next / 100
          timer = window.setTimeout(() => enqueue({ id, action: 'sample', seconds }, next), 160)
        }
      }).catch(() => { if (current === revision) fail() })
    }

    setFrame(undefined)
    setCursor(undefined)
    setSamples({})
    setError(false)
    setPending(true)
    setPlaying(false)
    controller.current = {
      move(action) {
        window.clearTimeout(timer)
        revision++
        running = action === 'play'
        setPending(true)
        if (typeof action === 'number') {
          setCursor(action)
          timer = window.setTimeout(() => enqueue({ id, action: 'seek', seconds: action }), 90)
        } else enqueue({ id, action })
      },
      async pin() {
        window.clearTimeout(timer)
        revision++
        if (disposed || !selected) throw new Error('请重新选择画面')
        await api.playback.coverFrame({ id, action: 'pin' })
        pinned = true
        return id
      }
    }
    enqueue({ id, action: 'open', target: { libraryId, videoId, resourceId } }, 50)
    return () => {
      disposed = true
      controller.current = null
      window.clearTimeout(timer)
      if (!pinned) discardFrame(id)
    }
  }, [libraryId, videoId, resourceId, attempt])

  return { frame, playing, pending, samples, error, cursor, controller, retry: () => setAttempt(value => value + 1) }
}
