import { useNavigate, useSearchParams } from 'react-router-dom'
import { SegmentedControl, SegmentedOption } from '../components/SegmentedControl'
import { LIST_PARAM as P, patchSearchParams } from '../listView/listQueryParams'
import NoteDrafts, { useNoteDrafts } from '../notes/NoteDrafts'
import NotesPage from '../notes/NotesPage'
import { taskCenterPath } from './taskCenterRoutes'
import styles from './TaskCenter.module.css'

const issues = [['', '全部问题'], ['detached', '失去关联'], ['missing', '来源缺失'], ['review', '位置待确认']] as const

export default function NoteTasks({ catalogId, attentionCount }: { catalogId: string; attentionCount?: number }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const status = params.get(P.status)
  const showingDrafts = status === 'drafts'
  const issue = issues.find(([value]) => value === status)?.[0] ?? ''
  const drafts = useNoteDrafts(catalogId)
  return <>
    <div className={`${styles.filterBar} ${styles.noteFilters}`}>
      <SegmentedControl aria-label="笔记任务">
        <SegmentedOption selected={!showingDrafts} onClick={() => showingDrafts && navigate(taskCenterPath('notes'))}>
          需要处理{attentionCount != null && ` ${attentionCount}`}
        </SegmentedOption>
        <SegmentedOption selected={showingDrafts} onClick={() => !showingDrafts && navigate(taskCenterPath('notes', 'drafts'))}>
          未完成草稿{drafts.data && ` ${drafts.data.rows.length}`}
        </SegmentedOption>
      </SegmentedControl>
      {!showingDrafts && <SegmentedControl aria-label="问题类型" variant="subtle">
        {issues.map(([key, label]) => <SegmentedOption key={key} selected={issue === key}
          onClick={() => setParams(prev => patchSearchParams(prev, { [P.status]: key || null, [P.noteOffset]: null }), { replace: true })}>
          {label}
        </SegmentedOption>)}
      </SegmentedControl>}
    </div>
    {showingDrafts ? <NoteDrafts catalogId={catalogId} query={drafts} />
      : <NotesPage catalogId={catalogId} section={issue === 'detached' ? 'detached' : 'attention'} />}
  </>
}
