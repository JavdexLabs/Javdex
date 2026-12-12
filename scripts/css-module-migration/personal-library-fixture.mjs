export function preparePersonalLibrary({ library, videos, videoDetail, definitions }) {
  const titles = ['海岸公路 · 秋日旅行记录', '湖边的早晨', '雪山徒步与日出', '林间小路', '夏日音乐会']
  Object.assign(library, {
    name: '旅行日记', productionType: 'personal', reviewPersonal: true, autoPersonalCover: true,
    roots: [{ id: 1, path: '/Volumes/Archive/旅行日记', state: 'active' }], rootCount: 1, activeRootCount: 1,
    personalCandidates: ['海岸公路 CD1.mp4', '海岸公路 CD2.mp4', '海岸公路 · 幕后花絮.mov', '2026年夏天的第一场音乐会.mp4']
      .map((name, i) => ({ id: i + 1, name, rootId: 1, directory: i < 3 ? '2026/海岸公路' : '现场', size: 2345678901 + i * 120000000 }))
  })
  for (const [index, video] of videos.entries()) {
    Object.assign(video, { personal: true, code: '', title: titles[index % titles.length],
      libraries: [{ ...video.libraries[0], name: library.name }], version_count: index % 3 ? 1 : 3,
      default_projection: index % 4 ? 'flat' : 'vr' })
  }
  const template = videoDetail.resources[0]
  const resources = ['海岸公路 CD1.mp4', '海岸公路 CD2.mp4', '海岸公路 · 幕后花絮.mov', '海岸公路剪辑版.mp4']
    .map((name, i) => ({ ...template, id: i + 11, display_name: name,
      display_locator: library.roots[0].path + '/2026/海岸公路/' + name,
      version_key: i < 2 ? 'full' : 'cut' + i, version_label: ['完整版', '完整版', '幕后花絮', '剪辑版'][i],
      quality: i < 2 ? '4K' : '1080p', projection: i < 2 ? 'vr' : 'flat', part_number: i < 2 ? i + 1 : null,
      is_primary: Number(i === 0), is_missing: Number(i === 3) }))
  Object.assign(videoDetail, videos[0], { resources, resource_count: resources.length, summary: null, external_stats: [] })
  for (const kind of ['directors', 'organizations', 'series']) definitions[kind].options = async () => []
  let running = false
  definitions.mediaLibraries.personalCovers = async ({ action }) => {
    if (action === 'start') running = true
    if (action === 'cancel') running = false
    return { total: running || action === 'preview' ? 24 : 0, running, saved: running ? 8 : 0,
      skipped: running ? 2 : 0, failed: running ? 1 : 0, cancelled: false, token: 'preview' }
  }
  definitions.playback.subtitleFiles = async () => ({
    files: [{ available: true, name: '海岸公路.zh.srt' }, { available: false, name: '海岸公路.en.srt' }], error: null
  })
}
