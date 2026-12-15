import assert from 'node:assert/strict'
import test from 'node:test'
import { buildVideoRequest, generateVideo, isMp4Bytes, shouldFallbackFromKeyframe } from '../lib/wire.mjs'

const mp4 = Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])

test('keyframe request sends the image as the opening frame', () => {
  const body = buildVideoRequest({
    prompt: 'the bottle catches the light',
    mode: 'keyframe',
    seconds: 5,
    imageData: 'data:image/png;base64,aaaa',
  })
  assert.equal(body.model, 'agnes-video-2.5')
  assert.equal(body.mode, 'keyframe')
  assert.equal(body.seconds, '5')
  assert.equal(body.size, '720P')
  assert.equal(body.aspect_ratio, undefined)
  assert.equal(body.first_frame, 'data:image/png;base64,aaaa')
  assert.equal(body.images, undefined)
})

test('reference request names the picture in the prompt', () => {
  const body = buildVideoRequest({
    prompt: 'slow push in',
    mode: 'reference',
    seconds: '5',
    imageData: 'data:image/png;base64,aaaa',
  })
  assert.match(body.prompt, /<Picture 1>/)
  assert.deepEqual(body.images, ['data:image/png;base64,aaaa'])
})

test('a rejected data-URI frame is uploaded on the relay and retried as a URL', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    const href = String(url)
    calls.push({ href, method: init?.method, body: init?.body })
    if (href.endsWith('/responses')) {
      const payload = JSON.parse(init.body)
      assert.equal(payload.model, 'pixverse-picture')
      assert.equal(typeof payload.input, 'string')
      return new Response(JSON.stringify({ Resp: { img_url: 'https://cdn.example/frame.jpg' } }), { status: 200 })
    }
    if (init?.method === 'POST') {
      const payload = JSON.parse(init.body)
      assert.equal(payload.mode, 'keyframe')
      if (String(payload.first_frame).startsWith('data:')) {
        return new Response(JSON.stringify({ error: { message: 'first_frame must be an http or https URL' } }), {
          status: 400,
        })
      }
      assert.equal(payload.first_frame, 'https://cdn.example/frame.jpg')
      return new Response(JSON.stringify({ id: 'task_abc123', status: 'queued' }), { status: 200 })
    }
    if (href.endsWith('/task_abc123')) {
      return new Response(
        JSON.stringify({ id: 'task_abc123', status: 'completed', url: 'https://cdn.example/clip.mp4' }),
        { status: 200 },
      )
    }
    assert.equal(href, 'https://cdn.example/clip.mp4')
    return new Response(mp4, { status: 200, headers: { 'content-type': 'video/mp4' } })
  }
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0])
  const video = await generateVideo({
    baseUrl: 'https://www.dmxapi.cn/v1',
    apiKey: 'test-key',
    prompt: 'morning light moves across the bottle',
    seconds: 5,
    image: { bytes: png, mimeType: 'image/png' },
    fetchImpl,
    pollIntervalMs: 1,
    timeoutMs: 5_000,
  })
  assert.equal(video.mode, 'keyframe')
  assert.equal(video.taskId, 'task_abc123')
  assert.equal(isMp4Bytes(video.bytes), true)
  assert.equal(calls.filter((call) => call.method === 'POST').length, 3)
})

test('keyframe fallback stays closed for auth failures', () => {
  const error = new Error('videos request failed (HTTP 401)')
  error.status = 401
  assert.equal(shouldFallbackFromKeyframe(error), false)
})
