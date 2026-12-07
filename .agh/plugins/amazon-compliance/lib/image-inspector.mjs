import { inflateSync } from 'node:zlib'

function paethPredictor(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function unfilterPngScanlines(raw, width, height, bpp) {
  const stride = width * bpp
  const out = Buffer.alloc(height * stride)
  let inPos = 0
  for (let y = 0; y < height; y += 1) {
    const filter = raw[inPos++]
    const rowOut = y * stride
    const prevOut = (y - 1) * stride
    for (let x = 0; x < stride; x += 1) {
      const val = raw[inPos++]
      const a = x >= bpp ? out[rowOut + x - bpp] : 0
      const b = y > 0 ? out[prevOut + x] : 0
      const c = y > 0 && x >= bpp ? out[prevOut + x - bpp] : 0
      let recon
      if (filter === 0) recon = val
      else if (filter === 1) recon = (val + a) & 0xff
      else if (filter === 2) recon = (val + b) & 0xff
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff
      else if (filter === 4) recon = (val + paethPredictor(a, b, c)) & 0xff
      else throw new Error(`Unsupported PNG filter type ${filter}`)
      out[rowOut + x] = recon
    }
  }
  return out
}

export function inspectPngBytes(bytes, whiteRgbThreshold = 245) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (buf.length < 33 || !buf.subarray(0, 8).equals(sig)) {
    throw new Error('CORRUPT_PNG: invalid PNG signature')
  }
  let pos = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const idatParts = []

  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.subarray(pos + 4, pos + 8).toString('ascii')
    const dataStart = pos + 8
    const dataEnd = dataStart + len
    if (dataEnd + 4 > buf.length) throw new Error('CORRUPT_PNG: truncated chunk')
    const data = buf.subarray(dataStart, dataEnd)
    if (type === 'IHDR') {
      if (len < 13) throw new Error('CORRUPT_PNG: invalid IHDR length')
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
    } else if (type === 'IDAT') {
      idatParts.push(data)
    } else if (type === 'IEND') {
      break
    }
    pos = dataEnd + 4
  }

  if (width <= 0 || height <= 0 || idatParts.length === 0) {
    throw new Error('CORRUPT_PNG: missing IHDR dimensions or IDAT payload')
  }

  let whiteBorderRatio = null
  if (bitDepth === 8 && (colorType === 2 || colorType === 6)) {
    const bpp = colorType === 2 ? 3 : 4
    const inflated = inflateSync(Buffer.concat(idatParts))
    const pixels = unfilterPngScanlines(inflated, width, height, bpp)
    const borderDepth = Math.max(2, Math.floor(Math.min(width, height) * 0.03))
    let borderChecked = 0
    let borderWhite = 0

    const isWhiteAt = (x, y) => {
      const idx = (y * width + x) * bpp
      const r = pixels[idx]
      const g = pixels[idx + 1]
      const b = pixels[idx + 2]
      const a = bpp === 4 ? pixels[idx + 3] : 255
      if (a < 245) return false
      return r >= whiteRgbThreshold && g >= whiteRgbThreshold && b >= whiteRgbThreshold
    }

    const step = Math.max(1, Math.floor(Math.min(width, height) / 200))
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const onBorder =
          x < borderDepth || x >= width - borderDepth || y < borderDepth || y >= height - borderDepth
        if (!onBorder) continue
        borderChecked += 1
        if (isWhiteAt(x, y)) borderWhite += 1
      }
    }
    whiteBorderRatio = borderChecked > 0 ? Number((borderWhite / borderChecked).toFixed(4)) : 1
  }

  return {
    format: 'png',
    width,
    height,
    aspectRatio: Number((width / height).toFixed(4)),
    whiteBorderRatio,
  }
}

export function inspectJpegDimensions(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new Error('CORRUPT_JPEG: invalid JPEG header')
  }
  let pos = 2
  while (pos + 4 < buf.length) {
    if (buf[pos] !== 0xff) {
      pos += 1
      continue
    }
    const marker = buf[pos + 1]
    if (marker === 0xd8 || marker === 0xd9) {
      pos += 2
      continue
    }
    const segLen = buf.readUInt16BE(pos + 2)
    if (marker >= 0xc0 && marker <= 0xc3 && pos + 9 < buf.length) {
      const height = buf.readUInt16BE(pos + 5)
      const width = buf.readUInt16BE(pos + 7)
      return {
        format: 'jpeg',
        width,
        height,
        aspectRatio: Number((width / height).toFixed(4)),
        whiteBorderRatio: null,
      }
    }
    pos += 2 + Math.max(2, segLen)
  }
  throw new Error('CORRUPT_JPEG: SOF dimension marker not found')
}

export function inspectImageBytes(bytes, whiteRgbThreshold = 245) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return inspectPngBytes(buf, whiteRgbThreshold)
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    return inspectJpegDimensions(buf)
  }
  throw new Error('UNSUPPORTED_IMAGE_FORMAT: only PNG and JPEG bytes are supported.')
}

const BANNED_PROMPT_TERMS = [
  'best seller',
  '#1',
  'free shipping',
  'sale badge',
  'promo sticker',
  'watermark',
  'discount tag',
  '100% guarantee',
  'amazon choice',
]

export function checkPlannedImagePrompt(imageSlot) {
  const findings = []
  const promptText = `${imageSlot.prompt ?? ''} ${imageSlot.alt ?? ''} ${imageSlot.requirements ?? ''}`.toLowerCase()
  const isMain = imageSlot.role === 'main' || imageSlot.slot === 1
  for (const term of BANNED_PROMPT_TERMS) {
    if (promptText.includes(term)) {
      findings.push({
        ruleId: 'US_IMAGE_PROMPT_BANNED_ELEMENT',
        target: `images[${(imageSlot.slot ?? 1) - 1}]`,
        category: 'image_spec',
        severity: 'blocker',
        message: `Image slot ${imageSlot.slot ?? 1} prompt/alt includes banned promotional/watermark element "${term}".`,
        evidence: term,
      })
    }
  }
  if (isMain) {
    const mentionsNonWhite = /\b(outdoor background|wooden table|kitchen counter|colorful background|lifestyle scene|forest background|sky background)\b/i.test(
      promptText,
    )
    const mentionsWhite = /\b(white|pure white|#ffffff)\b/i.test(promptText)
    if (mentionsNonWhite && !mentionsWhite) {
      findings.push({
        ruleId: 'US_MAIN_IMAGE_PROMPT_WHITE_BG',
        target: `images[${(imageSlot.slot ?? 1) - 1}]`,
        category: 'image_spec',
        severity: 'blocker',
        message: 'Main image prompt describes a non-white scene; Amazon US main images require a pure white (#FFFFFF) background.',
        evidence: imageSlot.prompt ?? imageSlot.alt ?? '',
      })
    }
  }
  return findings
}
