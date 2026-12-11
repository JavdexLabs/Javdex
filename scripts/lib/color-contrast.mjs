function luminance(rgb) {
  const [r, g, b] = Array.from(rgb, value => {
    const s = value / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrast(foreground, background) {
  const text = luminance(foreground)
  const bg = luminance(background)
  return (Math.max(text, bg) + 0.05) / (Math.min(text, bg) + 0.05)
}
