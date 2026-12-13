/** Match the catalog response for a single-resource playback version. */
export function standaloneVersion(id, position = 1) {
  return {
    versionGroupId: id,
    versionTitle: `版本 ${position}`,
    versionTags: [],
    partNumber: null,
    nextPartId: null
  }
}
