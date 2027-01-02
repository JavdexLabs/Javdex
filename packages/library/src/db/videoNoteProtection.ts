import { structuredError } from '@shared/protocol/errors'
import type { NoteRemovalPlan, NoteRemovalTarget } from '@shared/videoNotes'
import { digestRequest } from '../catalog/catalogSecrets'
import type Database from 'better-sqlite3'

export function protectsMissingSource(db: Database.Database, videoId: number, resourceId: number, personal: boolean): boolean {
  return !!db.prepare(`SELECT 1 FROM video_notes n WHERE n.video_id = ?
    AND (n.resource_id = ? OR (? AND n.start_ms IS NULL AND NOT EXISTS (
      SELECT 1 FROM video_resources r WHERE r.video_id = n.video_id AND r.id <> ?
    ))) LIMIT 1`).get(videoId, resourceId, Number(personal), resourceId)
}

export function previewNoteRemoval(db: Database.Database, target: NoteRemovalTarget) {
  const notes = db.prepare(
    'SELECT id, generation, revision FROM video_notes WHERE video_id = ? AND resource_id = ? ORDER BY generation'
  ).all(target.videoId, target.resourceId)
  return { count: notes.length, token: digestRequest({ target, notes }) }
}

export function prepareNoteRemoval(db: Database.Database, target: NoteRemovalTarget, plan?: NoteRemovalPlan) {
  const preview = previewNoteRemoval(db, target)
  if (plan ? plan.token !== preview.token : preview.count > 0) {
    throw structuredError('VERSION_CONFLICT', '受影响的笔记有变化，请重新预览后再删除')
  }
  if (plan?.action === 'purge') {
    db.prepare('DELETE FROM video_notes WHERE video_id = ? AND resource_id = ?').run(target.videoId, target.resourceId)
  }
}
