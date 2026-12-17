import { ImageManipulator, SaveFormat } from 'expo-image-manipulator'
import * as MediaLibrary from 'expo-media-library'
import * as Sharing from 'expo-sharing'
import { File, Paths } from 'expo-file-system'

// Resize + compress a local photo and return a JPEG data URL for the API.
export async function toJpeg(uri, { width = 960, mirror = false, quality = 0.85 } = {}) {
  const ctx = ImageManipulator.manipulate(uri)
  ctx.resize({ width })
  if (mirror) ctx.flip('horizontal')
  const img = await ctx.renderAsync()
  const out = await img.saveAsync({ base64: true, compress: quality, format: SaveFormat.JPEG })
  return { uri: out.uri, width: out.width, height: out.height, dataUrl: `data:image/jpeg;base64,${out.base64}` }
}

// Small thumbnail data URL for the on-device looks history.
export async function thumbDataUrl(uri, width = 520) {
  const img = await ImageManipulator.manipulate(uri).resize({ width }).renderAsync()
  const out = await img.saveAsync({ base64: true, compress: 0.75, format: SaveFormat.JPEG })
  return `data:image/jpeg;base64,${out.base64}`
}

// Writes a data URL image (the AI result) to a local file for gallery / share / thumbnails.
export async function dataUrlToFile(dataUrl) {
  const m = /^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/s.exec(dataUrl || '')
  if (!m) throw new Error('The image could not be saved.')
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1]
  const file = new File(Paths.cache, `drape-look-${Date.now()}.${ext}`)
  file.create({ overwrite: true })
  file.write(m[2], { encoding: 'base64' })
  return file.uri
}

export async function downloadToCache(url, ext = 'mp4') {
  const file = await File.downloadFileAsync(url, new File(Paths.cache, `drape-${Date.now()}.${ext}`), { idempotent: true })
  return file.uri
}

export async function saveToGallery(localUri) {
  const perm = await MediaLibrary.requestPermissionsAsync(true)
  if (!perm.granted) throw new Error('Allow photo access in Settings to save looks to your gallery.')
  await MediaLibrary.Asset.create(localUri)
}

export async function shareFile(localUri, mimeType) {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device.')
  await Sharing.shareAsync(localUri, { mimeType, dialogTitle: 'Share my Drape look' })
}
