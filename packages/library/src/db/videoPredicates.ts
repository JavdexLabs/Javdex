/** SQL fragments for internal video table aliases. */
export function personalVideoSql(alias: string): string {
  return `EXISTS (
    SELECT 1 FROM library_video_memberships m
    JOIN media_libraries l ON l.id = m.library_id
    WHERE m.video_id = ${alias}.id AND l.production_type = 'personal'
  )`
}

export function pendingVideoScrapeSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM pending_video_scrapes pvs WHERE pvs.video_id = ${alias}.id)`
}

// Personal videos cannot have a code. Both the overview and the batch target
// query use this predicate before applying the requested scrape status.
export const BATCH_SCRAPE_ELIGIBLE_SQL = `v.code <> '' AND NOT ${pendingVideoScrapeSql('v')}`
