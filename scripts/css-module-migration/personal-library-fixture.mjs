export function preparePersonalLibrary({ library, videos, videoDetail, definitions }) {
  const titles = ['海岸公路 · 秋日旅行记录', '湖边的早晨', '雪山徒步与日出', '林间小路', '夏日音乐会']
  Object.assign(library, {
    name: '旅行日记', productionType: 'personal', autoPersonalCover: true,
    roots: [{ id: 1, path: '/Volumes/Archive/旅行日记', state: 'active' }], rootCount: 1, activeRootCount: 1
  })
  for (const [index, video] of videos.entries()) {
    Object.assign(video, { personal: true, code: '', title: titles[index % titles.length],
      libraries: [{ ...video.libraries[0], name: library.name }], version_count: index % 3 ? 1 : 3,
      default_projection: index % 4 ? 'flat' : 'vr180' })
  }
  const template = videoDetail.resources[0]
  const resources = ['海岸公路 CD1.mp4', '海岸公路 CD2.mp4', '海岸公路 · 幕后花絮.mov', '海岸公路剪辑版.mp4']
    .map((name, i) => ({ ...template, id: i + 11, display_name: name,
      display_locator: library.roots[0].path + '/2026/海岸公路/' + name,
      version_key: i < 2 ? 'full' : 'cut' + i, version_label: ['完整版', '完整版', '幕后花絮', '剪辑版'][i],
      quality: i < 2 ? '4K' : '1080p', projection: i < 2 ? 'vr180' : 'flat', part_number: i < 2 ? i + 1 : null,
      is_primary: Number(i === 0), is_missing: Number(i === 3) }))
  Object.assign(videoDetail, videos[0], { resources, resource_count: resources.length, summary: null, external_stats: [] })
  let position = 60
  definitions.playback.coverFrame = async command => {
    if (['discard', 'close', 'pin'].includes(command.action)) return null
    if (command.action === 'open') position = 60
    if (command.action === 'seek') position = command.seconds
    if (command.action === 'next') position += 0.04
    if (command.action === 'previous') position -= 0.04
    const seconds = command.action === 'sample' ? command.seconds : position
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 360
    const ctx = canvas.getContext('2d')
    const sky = ctx.createLinearGradient(0, 0, 0, 360)
    sky.addColorStop(0, '#29568f')
    sky.addColorStop(0.65, '#f8c897')
    sky.addColorStop(1, '#237581')
    ctx.fillStyle = sky
    ctx.fillRect(0, 0, 640, 360)
    ctx.fillStyle = '#fff2cc'
    ctx.beginPath()
    ctx.arc(65 + seconds * 4, 175 - 65 * Math.sin(seconds / 40), 34, 0, 2 * Math.PI)
    ctx.fill()
    return { image: canvas.toDataURL(), seconds, duration: 120, version: { generation: 1, revision: 1 } }
  }
  definitions.videos.edit = async (id, fields) => {
    if (id !== videoDetail.id) throw new Error('Unexpected personal video edit')
    Object.assign(videoDetail, fields, { revision: videoDetail.revision + 1 })
    return true
  }
  for (const kind of ['directors', 'organizations', 'series']) definitions[kind].options = async () => []
  let running = false
  definitions.mediaLibraries.personalCovers = async ({ action }) => {
    if (action === 'start') running = true
    if (action === 'cancel') running = false
    return { total: running || action === 'preview' ? 24 : 0, running, saved: running ? 8 : 0,
      skipped: running ? 2 : 0, failed: running ? 1 : 0, cancelled: false, token: 'preview' }
  }
  definitions.playback.subtitleFiles = async () => ({
    files: ['海岸公路.zh.srt', '海岸公路.en.srt'].map((name, index) => ({
      name, path: library.roots[0].path + '/' + name, source: 'directory', available: index === 0, error: null
    })),
    error: null
  })
}
