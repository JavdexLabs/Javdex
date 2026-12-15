import Button from './Button'
import TextInput from './TextInput'
import TextArea from './TextArea'
import { coverSources, VideoCoverPicker, type SelectedCover } from './VideoCoverPicker'
import { discardFrame } from './useCoverFrames'
import { useEffect, useMemo, useState } from 'react'
import { isIsoDate, toDateInputValue, actressMergeGenderGroup } from '@shared/actressProfileOptions'
import type { Actress } from '@shared/actressTypes'
import type { VideoDetail, VideoEditInput } from '@shared/videoTypes'
import { api, assetUrl } from '../api'
import MetadataListInput, { type MetadataListOption } from './MetadataListInput'
import { metadataListValues } from './metadataListDraft'
import EditFieldAiTranslate from './EditFieldAiTranslate'
import ExternalRatingsEditor from './ExternalRatingsEditor'
import { createExternalRatingsDraft, externalRatingsDraftErrors, externalRatingsFromDraft } from './externalRatingsDraft'
import { EditForm, EditFormField, EditFormFields, EditFormHint, EditFormLabelNote, EditFormSection } from './FormPrimitives'
import ImageImportField from './ImageImportField'
import Modal from './Modal'
import { useTheme } from './ThemeProvider'
import OrganizationPickerField from './OrganizationPickerField'
import DirectorPickerField from './DirectorPickerField'
import SeriesPickerField from './SeriesPickerField'
import RelatedLinksEditor, { relatedLinksFromDraft } from './RelatedLinksEditor'
import type { RelatedLinkInput } from '@shared/relatedLinkTypes'
import type {
  DirectorAssignmentInput,
  OrganizationAssignmentInput,
  SeriesAssignmentInput
} from '@shared/classificationTypes'

interface Props {
  video: VideoDetail
  onCancel: () => void
  onSave: (input: VideoEditInput) => Promise<void>
}

function castNamesByGender(actresses: Actress[], gender: 'female' | 'male'): string[] {
  return actresses
    .filter((item) => actressMergeGenderGroup(item.gender) === gender)
    .map((item) => item.main_name)
}

async function searchActors(query: string, gender: 'female' | 'male'): Promise<MetadataListOption[]> {
  const page = await api.actresses.listPage({ search: query, gender, limit: 12, offset: 0 })
  return page.items.map(actor => ({ key: String(actor.id), name: actor.main_name }))
}
const searchFemaleActors = (query: string): Promise<MetadataListOption[]> => searchActors(query, 'female')
const searchMaleActors = (query: string): Promise<MetadataListOption[]> => searchActors(query, 'male')
async function searchScrapedTags(query: string): Promise<MetadataListOption[]> {
  const page = await api.tags.filterOptions({ search: query, limit: 12, offset: 0 })
  return page.items.map(tag => {
    const truncated = [...tag.label].length === 129 && tag.label.endsWith('…')
    return {
      key: String(tag.id), name: tag.label,
      // The options endpoint returns display labels. Never save a truncated label as a name.
      disabled: truncated,
      description: truncated ? '请粘贴完整名称添加' : undefined
    }
  })
}

/** Modal form for manually editing a video's metadata. */
export default function EditMetadataModal({ video, onCancel, onSave }: Props): JSX.Element {
  const { privacyMode } = useTheme()
  const personal = video.personal === true
  const [title, setTitle] = useState(video.title ?? '')
  const [releaseDate, setReleaseDate] = useState(toDateInputValue(video.release_date))
  const [director, setDirector] = useState(video.director ?? '')
  const [directorAssignment, setDirectorAssignment] = useState<DirectorAssignmentInput | null>(
    video.director_id ? { directorId: video.director_id } : null
  )
  const [maker, setMaker] = useState(video.maker ?? '')
  const [publisher, setPublisher] = useState(video.publisher ?? '')
  const [makerOrganization, setMakerOrganization] = useState<OrganizationAssignmentInput | null>(
    video.maker_organization_id ? { organizationId: video.maker_organization_id } : null
  )
  const [publisherOrganization, setPublisherOrganization] =
    useState<OrganizationAssignmentInput | null>(
      video.publisher_organization_id
        ? { organizationId: video.publisher_organization_id }
        : null
    )
  const [series, setSeries] = useState(video.series ?? '')
  const [seriesAssignment, setSeriesAssignment] = useState<SeriesAssignmentInput | null>(
    video.series_id ? { seriesId: video.series_id } : null
  )
  const [summary, setSummary] = useState(video.summary ?? '')
  const [tags, setTags] = useState({ values: video.tags
      .filter((t) => t.origin === 'scraped')
      .map((t) => t.name), input: '' })
  const initialActressesFemale = useMemo(
    () => castNamesByGender(video.actresses, 'female'),
    [video.actresses]
  )
  const initialActressesMale = useMemo(
    () => castNamesByGender(video.actresses, 'male'),
    [video.actresses]
  )
  const [actressesFemale, setActressesFemale] = useState({ values: initialActressesFemale, input: '' })
  const [actressesMale, setActressesMale] = useState({ values: initialActressesMale, input: '' })
  const [picking, setPicking] = useState(false)
  const [draft, setDraft] = useState<SelectedCover>()
  const sources = useMemo(() => personal ? coverSources(video) : [], [personal, video])
  useEffect(() => () => { if (draft) discardFrame(draft.id) }, [draft])
  const [removeCover, setRemoveCover] = useState(false)
  const [coverSourcePath, setCoverSourcePath] = useState<string | null>(null)
  const [links, setLinks] = useState<RelatedLinkInput[]>(
    (video.links ?? []).map(({ label, url }) => ({ label, url }))
  )
  const [saving, setSaving] = useState(false)
  const [externalRatings, setExternalRatings] = useState(() => createExternalRatingsDraft(video.external_stats))
  const [ratingsChanged, setRatingsChanged] = useState(false)
  const metadataLocked = Boolean(video.has_pending_scrape)
  const mediaEditorsHidden =
    privacyMode.privacyModeEnabled &&
    privacyMode.privacyModeScopes.includes('mediaEditors')

  const handleSave = async (): Promise<void> => {
    setSaving(true)
    try {
      const relatedLinks = relatedLinksFromDraft(links)
      if (metadataLocked) {
        await onSave({ links: relatedLinks })
        return
      }
      const fields: VideoEditInput = {
        title: title.trim() || null,
        summary: summary.trim() || null,
        links: relatedLinks,
        ...(removeCover && !mediaEditorsHidden ? { removeCover: true } : {}),
        ...(draft && !removeCover && !coverSourcePath && !mediaEditorsHidden ? { coverFrameId: draft.id } : {}),
        ...(coverSourcePath && !mediaEditorsHidden ? { coverSourcePath } : {})
      }
      // A partial date imported from NFO cannot be represented by a date input.
      if (!personal || releaseDate !== toDateInputValue(video.release_date)) {
        fields.release_date = releaseDate || null
      }
      if (personal) {
        await onSave(fields)
        return
      }
      await onSave({
        ...fields,
        makerOrganization,
        publisherOrganization,
        seriesAssignment,
        directorAssignment,
        tags: metadataListValues(tags),
        actressesFemale: metadataListValues(actressesFemale),
        actressesMale: metadataListValues(actressesMale),
        ...(ratingsChanged ? { externalRatings: externalRatingsFromDraft(externalRatings) } : {})
      })
    } finally {
      setSaving(false)
    }
  }

  const displayTitle = title.trim() || video.title?.trim() || video.code
  const releaseDateInvalid = releaseDate !== '' && !isIsoDate(releaseDate)
  const invalid = !metadataLocked && (releaseDateInvalid ||
    (personal ? !title.trim() : externalRatingsDraftErrors(externalRatings).size > 0))

  return (
    <>
    <Modal
      title="编辑影片资料"
      subtitle={personal ? '个人拍摄' : video.code || video.title || undefined}
      size={personal ? 'md' : 'xl'}
      layout="form"
      busy={saving}
      confirmText="保存"
      confirmDisabled={saving || invalid}
      onCancel={onCancel}
      onConfirm={handleSave}
    >
      <EditForm>
        {metadataLocked ? (
          <EditFormHint as="p">{personal ? '这部影片有待确认的资料，目前只能编辑相关链接。' : '这部影片有待确认刮削结果，目前只能编辑相关链接。'}</EditFormHint>
        ) : (
          <>
        {!mediaEditorsHidden ? (
          <EditFormSection title="封面" variant="media">
            <ImageImportField
              key={draft?.id}
              label="封面"
              hideLabel
              layout="inline"
              hint={removeCover
                ? '保存后将清空封面，并取消这部影片待执行的自动补图。'
                : draft && !coverSourcePath ? '已选取视频画面，保存后生效。'
                : sources.length ? '可选取视频画面或本地图片，保存后生效。'
                : '从本地选择图片替换封面，保存后生效。支持 JPG、PNG、WebP。'}
              extraActions={personal && <>
                {sources.length > 0 && <Button size="sm" disabled={saving} onClick={() => setPicking(true)}>从视频选取</Button>}
                {draft && !coverSourcePath && !removeCover && <Button size="sm" variant="ghost" disabled={saving}
                  onClick={() => setDraft(undefined)}>撤销选帧</Button>}
                {!coverSourcePath && (
                  <Button size="sm" variant={removeCover ? 'ghost' : 'dangerGhost'}
                    disabled={saving} onClick={() => setRemoveCover(value => !value)}>
                    {removeCover ? '撤销清空' : '清空封面'}
                  </Button>
                )}
              </>}
              currentUrl={removeCover ? null : draft?.image ?? assetUrl(video.cover_path)}
              onSourcePathChange={path => {
                setCoverSourcePath(path)
                if (path) setRemoveCover(false)
              }}
            />
          </EditFormSection>
        ) : null}

        <EditFormSection title="基本信息">
          <EditFormFields>
            <EditFormField
              label="标题"
              htmlFor="video-edit-title"
              span={personal ? 1 : 2}
              labelExtra={personal ? <EditFormLabelNote>必填</EditFormLabelNote> :
                <EditFieldAiTranslate text={title} disabled={saving} onTranslated={setTitle} />
              }
            >
              <TextInput
                id="video-edit-title"
                required={personal}
                density="workspace"
                value={title}
                placeholder={personal ? '输入影片标题' : displayTitle}
                onChange={(e) => setTitle(e.target.value)}
              />
            </EditFormField>

            <EditFormField label={personal ? '拍摄日期' : '发行日期'} htmlFor="video-edit-release-date">
              <TextInput
                id="video-edit-release-date"
                density="workspace"
                type="date"
                value={releaseDate}
                onChange={(e) => setReleaseDate(e.target.value)}
              />
            </EditFormField>

            {!personal && <EditFormField label="导演" htmlFor="video-edit-director">
              <DirectorPickerField
                id="video-edit-director"
                value={director}
                selectedId={
                  directorAssignment && 'directorId' in directorAssignment
                    ? directorAssignment.directorId
                    : null
                }
                onChange={(value, assignment) => {
                  setDirector(value)
                  setDirectorAssignment(assignment)
                }}
              />
            </EditFormField>}

            <EditFormField
              label={personal ? '简介' : '剧情简介'}
              htmlFor="video-edit-summary"
              span={2}
              labelExtra={!personal &&
                <EditFieldAiTranslate text={summary} disabled={saving} onTranslated={setSummary} />
              }
            >
              <TextArea
                id="video-edit-summary"
                density="workspace"
                rows={4}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
              />
            </EditFormField>
          </EditFormFields>
        </EditFormSection>

        {!personal && <EditFormSection title="出品信息">
          <EditFormFields>
            <EditFormField
              label="制作商"
              htmlFor="video-edit-maker"
              hint="搜索已有制作商；输入新名称会在保存时创建。"
            >
              <OrganizationPickerField
                id="video-edit-maker"
                role="maker"
                value={maker}
                onChange={setMaker}
                onAssignmentChange={setMakerOrganization}
              />
            </EditFormField>

            <EditFormField
              label="发行商"
              htmlFor="video-edit-publisher"
              hint="搜索已有发行商；输入新名称会在保存时创建。"
            >
              <OrganizationPickerField
                id="video-edit-publisher"
                role="publisher"
                value={publisher}
                onChange={setPublisher}
                onAssignmentChange={setPublisherOrganization}
              />
            </EditFormField>

            <EditFormField
              label="系列"
              htmlFor="video-edit-series"
              hint="搜索已有系列；保留未选择的输入会新建未归属系列"
              span={2}
            >
              <SeriesPickerField
                id="video-edit-series"
                value={series}
                selectedId={
                  seriesAssignment && 'seriesId' in seriesAssignment
                    ? seriesAssignment.seriesId
                    : null
                }
                onChange={(value, assignment) => {
                  setSeries(value)
                  setSeriesAssignment(assignment)
                }}
              />
            </EditFormField>
          </EditFormFields>
        </EditFormSection>}

        {!personal && <EditFormSection title="演职员与标签">
          <EditFormFields>
            <EditFormField
              label="女优"
              htmlFor="video-edit-actresses-female"
            >
              <MetadataListInput
                id="video-edit-actresses-female"
                label="女优"
                value={actressesFemale}
                onChange={setActressesFemale}
                search={searchFemaleActors}
                disabled={saving}
              />
            </EditFormField>

            <EditFormField
              label="男优"
              htmlFor="video-edit-actresses-male"
            >
              <MetadataListInput
                id="video-edit-actresses-male"
                label="男优"
                value={actressesMale}
                onChange={setActressesMale}
                search={searchMaleActors}
                disabled={saving}
              />
            </EditFormField>

            <EditFormField
              label="刮削标签"
              htmlFor="video-edit-tags"
              span={2}
              hint="不影响自定义标签"
            >
              <MetadataListInput
                id="video-edit-tags"
                label="刮削标签"
                value={tags}
                onChange={setTags}
                search={searchScrapedTags}
                disabled={saving}
              />
            </EditFormField>
          </EditFormFields>
        </EditFormSection>}
          </>
        )}
        {!personal && !metadataLocked && <ExternalRatingsEditor
          value={externalRatings}
          disabled={saving}
          onChange={(value) => { setExternalRatings(value); setRatingsChanged(true) }}
        />}
        <RelatedLinksEditor
          disabled={saving}
          links={links}
          hint={personal ? '支持 HTTP/HTTPS 地址，相关链接不计入播放资源。' : undefined}
          onChange={setLinks}
        />
      </EditForm>
    </Modal>
    {picking && !mediaEditorsHidden && !metadataLocked && sources.length > 0 &&
      <VideoCoverPicker sources={sources} onCancel={() => setPicking(false)}
        onSelect={frame => {
          setDraft(frame)
          setCoverSourcePath(null)
          setRemoveCover(false)
          setPicking(false)
        }} />}
    </>
  )
}
