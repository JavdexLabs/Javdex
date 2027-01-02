import { fromMarkdown } from 'mdast-util-from-markdown'
import { visit } from 'unist-util-visit'
import type { Definition } from 'mdast'

interface Span { from: number; to: number }

export function attachmentUses(body: string) {
  return imageUses(body, /^attachments\/([a-f\d-]{36})\.jpg$/i)
}

/** Image uses and destinations can have different source ranges for Markdown references. */
export function imageUses(body: string, destination: RegExp) {
  const uses: (Span & { id: string; destination: Span })[] = []
  if (!body.includes('![')) return uses
  const tree = fromMarkdown(body)
  const definitions = new Map<string, Definition>()
  visit(tree, 'definition', node => {
    if (!definitions.has(node.identifier)) definitions.set(node.identifier, node)
  })
  visit(tree, node => {
    if (node.type !== 'image' && node.type !== 'imageReference') return
    const target = node.type === 'image' ? node : definitions.get(node.identifier)
    const id = target?.url.match(destination)?.[1]
    const from = node.position?.start.offset
    const to = node.position?.end.offset
    const start = target?.position?.start.offset
    const end = target?.position?.end.offset
    if (!id || !target || from == null || to == null || start == null || end == null) return
    const raw = body.slice(start, end)
    const separator = target.type === 'image' ? '](' : ']:'
    const index = raw.indexOf(target.url, raw.indexOf(separator) + separator.length)
    if (index < 0) return
    const offset = start + index
    uses.push({ from, to, id, destination: { from: offset, to: offset + target.url.length } })
  })
  return uses
}

export function editSpans(text: string, edits: (Span & { value: string })[]) {
  let cursor = 0, result = ''
  for (const { from, to, value } of edits.sort((a, b) => a.from - b.from)) {
    if (from < cursor) continue // Multiple image uses may share a single definition.
    result += text.slice(cursor, from) + value
    cursor = to
  }
  return result + text.slice(cursor)
}
