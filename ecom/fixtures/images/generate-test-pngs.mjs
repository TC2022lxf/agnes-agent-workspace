import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))

const crcTable = new Uint32Array(256)
for (let n = 0; n < 256; n += 1) {
  let c = n
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  crcTable[n] = c >>> 0
}

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([typeBuf, data])
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([lenBuf, body, crcBuf])
}

export function encodeRgbPng(width, height, pixelFn) {
  const stride = 1 + width * 3
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride
    raw[rowStart] = 0 // filter 0
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixelFn(x, y, width, height)
      const off = rowStart + 1 + x * 3
      raw[off] = r
      raw[off + 1] = g
      raw[off + 2] = b
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  const compressed = deflateSync(raw, { level: 6 })
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function writeTestPngs() {
  // 1200x1200 pure white background with centered olive bottle rectangle
  const whiteMain = encodeRgbPng(1200, 1200, (x, y, w, h) => {
    const inBody = x >= w * 0.35 && x <= w * 0.65 && y >= h * 0.2 && y <= h * 0.85
    const inCap = x >= w * 0.43 && x <= w * 0.57 && y >= h * 0.14 && y < h * 0.2
    if (inCap) return [42, 48, 52]
    if (inBody) return [84, 108, 72]
    return [255, 255, 255]
  })
  writeFileSync(join(here, 'main-white-1200.png'), whiteMain)

  // 1200x1200 non-white outdoor sky/slate background (violates pure white border rule)
  const coloredMain = encodeRgbPng(1200, 1200, (x, y, w, h) => {
    const inBody = x >= w * 0.35 && x <= w * 0.65 && y >= h * 0.2 && y <= h * 0.85
    if (inBody) return [60, 95, 130]
    return [185, 210, 232]
  })
  writeFileSync(join(here, 'main-colored-1200.png'), coloredMain)

  // 500x500 low-res white background (violates >= 1000px longest side)
  const lowRes = encodeRgbPng(500, 500, (x, y, w, h) => {
    const inBody = x >= w * 0.35 && x <= w * 0.65 && y >= h * 0.25 && y <= h * 0.8
    return inBody ? [90, 105, 80] : [255, 255, 255]
  })
  writeFileSync(join(here, 'lowres-500.png'), lowRes)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeTestPngs()
  console.log('Generated test PNG fixtures under', here)
}
