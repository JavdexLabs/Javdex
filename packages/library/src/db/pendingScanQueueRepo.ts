import type { PendingScanQueuePage, PendingScanQueueQuery, PendingScanQueueItem } from '@shared/libraryTypes'
import { getDb } from './database'

const queueSql = `WITH eligible AS (
  SELECT queue.id,queue.library_id,queue.updated_at,library.position FROM pending_scan_groups queue JOIN media_libraries library ON library.id=queue.library_id
  WHERE library.status='active' AND (? IS NULL OR library.id=?)
)`
function libraryScope(libraryId?: number): number | null {
  if (libraryId !== undefined && (!Number.isSafeInteger(libraryId) || libraryId < 1)) throw new Error('Invalid scan queue library')
  return libraryId ?? null
}
export function countPendingScanQueue(libraryId?: number): number {
  const scope=libraryScope(libraryId)
  return (getDb().prepare(`${queueSql} SELECT COUNT(*) AS n FROM eligible`).get(scope,scope) as {n:number}).n
}
function caption(value:string):string {
  const chars=Array.from(value)
  return chars.length>128 ? chars.slice(0,128).join('')+'…' : value
}

/** Order groups by library position, then by update time and id within each library. */
export function pagePendingScanQueue(query:PendingScanQueueQuery):PendingScanQueuePage {
  const scope=libraryScope(query.libraryId)
  const {limit=50,offset=0,anchor}=query
  if (!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0||
      (anchor && (anchor.kind!=='group'||!Number.isSafeInteger(anchor.id)||anchor.id<1))) throw new Error('Invalid scan queue page')
  const db=getDb()
  return db.transaction(()=>{
    const total=countPendingScanQueue(query.libraryId)
    let pageOffset=Math.min(offset,Math.max(0,Math.floor((total-1)/limit)*limit))
    if(anchor){
      const target=db.prepare(`${queueSql} SELECT position,library_id,updated_at,id FROM eligible WHERE id=?`)
        .get(scope,scope,anchor.id) as {position:number;library_id:number;updated_at:string;id:number}|undefined
      if(target){
        const before=db.prepare(`${queueSql} SELECT COUNT(*) AS n FROM eligible WHERE (position,library_id,updated_at,id)<(?,?,?,?)`)
          .get(scope,scope,target.position,target.library_id,target.updated_at,target.id) as {n:number}
        pageOffset=Math.floor(before.n/limit)*limit
      }
    }
    const rows=db.prepare(`${queueSql} SELECT id,library_id FROM eligible ORDER BY position,library_id,updated_at,id LIMIT ? OFFSET ?`)
      .all(scope,scope,limit,pageOffset) as Array<{id:number;library_id:number}>
    const group=db.prepare(`SELECT revision,substr(normalized_code,1,129) AS code,
      (SELECT COUNT(*) FROM pending_scan_resources WHERE library_id=g.library_id AND group_id=g.id) AS resourceCount
      FROM pending_scan_groups g WHERE library_id=? AND id=?`)
    const items:PendingScanQueueItem[]=rows.map(row=>{
      const value=group.get(row.library_id,row.id) as {revision:number;code:string;resourceCount:number}
      return {kind:'group',id:row.id,libraryId:row.library_id,revision:value.revision,label:caption(value.code),resourceCount:value.resourceCount}
    })
    return {items,total,offset:pageOffset}
  })()
}
