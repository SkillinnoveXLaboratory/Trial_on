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
