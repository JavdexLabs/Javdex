import type { OnlineCandidate, OnlineSubtitleContext, SubtitleVariant } from '@shared/desktop/onlineSubtitles'

export const emptyFilters = { provider: '', language: '', format: '' }

export function filteredResults(rows: OnlineCandidate[], context: OnlineSubtitleContext, filters: typeof emptyFilters) {
  const { provider, language, format } = filters
  const compatible = (file: SubtitleVariant) => (!language || file.languages.some(key => key === language)) && (!format || format === file.format)
  const rank = (row: OnlineCandidate) => {
    const zh = row.variants?.some(file => file.languages.includes('zh-CN')) ? 0 : row.variants?.some(file => file.languages.includes('zh-TW')) ? 1 : 2
    return [row.codeMatch === true ? 0 : row.codeMatch === null ? 1 : 2,
      !context.disc || row.disc === context.disc ? 0 : row.disc == null ? 1 : 2, zh,
      context.duration && row.duration ? Math.abs(row.duration - context.duration) : Infinity]
  }
  return rows.filter(row => !provider || row.provider === provider)
    .map(row => ({ row, files: row.variants?.filter(compatible), rank: rank(row),
      otherDisc: !!(context.disc && row.disc && row.disc !== context.disc) }))
    .filter(entry => entry.files == null || entry.files.length || (!language && !format))
    .sort((a, b) => {
      for (let i = 0; i < a.rank.length; i++) if (a.rank[i] !== b.rank[i]) return a.rank[i] - b.rank[i]
      return 0
    })
}
