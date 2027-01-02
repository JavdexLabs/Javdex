/** A single display-sized copy bridges the new stream's first frame and hidden GPU probe. */
export function holdClipFrame(canvas: HTMLCanvasElement, video: HTMLVideoElement): void {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight || video.style.opacity === '0') return
  const scale = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight))
  try {
    canvas.width = Math.round(video.videoWidth * scale)
    canvas.height = Math.round(video.videoHeight * scale)
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) return
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    canvas.hidden = false
  } catch { canvas.width = canvas.height = 0 }
}

export function releaseOnPlayback(canvas: HTMLCanvasElement, video: HTMLVideoElement) {
  if (canvas.hidden) return
  const clear = () => {
    clearTimeout(timeout)
    video.cancelVideoFrameCallback(callback)
    canvas.hidden = true
    canvas.width = canvas.height = 0
  }
  const presented = () => {
    if (video.style.opacity === '0') callback = video.requestVideoFrameCallback(presented)
    else clear()
  }
  let callback = video.requestVideoFrameCallback(presented)
  const timeout = setTimeout(clear, 500)
  return clear
}
