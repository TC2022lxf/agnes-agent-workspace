import { useState } from 'react'
import { createPortal } from 'react-dom'
import { uploadFileInChunks } from './media-cache.js'

const CATEGORY_PRESETS = {
  image: [
    ['product', '商品场景'],
    ['model', '模特出图'],
    ['festival-marketing', '节庆营销'],
    ['poster-kv', '海报与主视觉'],
    ['custom', '自定义'],
  ],
  video: [
    ['product', '商品视频'],
    ['sale', '带货视频'],
    ['cinema-vfx', '电影与特效'],
    ['creative-ads', '创意广告'],
    ['custom', '自定义'],
  ],
}

export function AddMaterialModal({ open, callEffect, onClose, onCreated }) {
  const [kind, setKind] = useState('image')
  const [title, setTitle] = useState('')
  const [category, setCategory] = useState('product')
  const [ratioLabel, setRatioLabel] = useState('1:1')
  const [durationSec, setDurationSec] = useState(5)
  const [resolution, setResolution] = useState('720p')
  const [prompt, setPrompt] = useState('')
  const [tagsText, setTagsText] = useState('')
  const [coverFile, setCoverFile] = useState(null)
  const [videoFile, setVideoFile] = useState(null)
  const [refFiles, setRefFiles] = useState([])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  if (!open) return null

  const categories = CATEGORY_PRESETS[kind] || CATEGORY_PRESETS.image

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (!title.trim()) {
      setError('请填写素材名称')
      return
    }
    if (!coverFile && !(kind === 'video' && videoFile)) {
      setError('请至少上传封面图或视频文件')
      return
    }
    if (kind === 'video' && !videoFile) {
      setError('视频素材需要上传视频文件（mp4/mov/webm）')
      return
    }

    setError('')
    setSubmitting(true)
    try {
      let coverUploadPath
      if (coverFile) {
        const res = await uploadFileInChunks(callEffect, coverFile)
        coverUploadPath = res?.path
      }
      let videoUploadPath
      if (kind === 'video' && videoFile) {
        const res = await uploadFileInChunks(callEffect, videoFile)
        videoUploadPath = res?.path
      }
      const referenceUploadPaths = []
      for (const rf of refFiles.slice(0, 4)) {
        const res = await uploadFileInChunks(callEffect, rf)
        if (res?.path) referenceUploadPaths.push(res.path)
      }

      const catEntry = categories.find(([id]) => id === category)
      const tags = tagsText
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)

      const result = await callEffect('materials.create', {
        kind,
        title: title.trim(),
        titleZh: title.trim(),
        category,
        categoryLabel: catEntry ? catEntry[1] : '自定义',
        ratioLabel,
        ...(kind === 'video' ? { durationSec: Number(durationSec) || 5, resolution } : {}),
        prompt: prompt.trim(),
        promptZh: prompt.trim(),
        tags,
        ...(coverUploadPath ? { coverUploadPath } : {}),
        ...(videoUploadPath ? { videoUploadPath } : {}),
        ...(referenceUploadPaths.length > 0 ? { referenceUploadPaths } : {}),
      })

      setTitle('')
      setPrompt('')
      setTagsText('')
      setCoverFile(null)
      setVideoFile(null)
      setRefFiles([])
      onCreated?.(result)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return createPortal(
    <div
      className="ml-modal-backdrop"
      data-testid="ml-add-modal"
      role="dialog"
      aria-modal="true"
      aria-label="新增素材"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose()
      }}
    >
      <form className="ml-modal" onSubmit={handleSubmit}>
        <div className="ml-modal-head">
          <div>
            <h3>新增标准化素材</h3>
            <p>自动按规范写入 materials/{kind === 'video' ? 'videos' : 'images'}/&lt;id&gt;/material.json</p>
          </div>
          <button type="button" className="ml-lightbox-icon-btn" onClick={onClose} disabled={submitting}>
            ×
          </button>
        </div>

        <div className="ml-modal-body">
          <div className="ml-form-row">
            <label className="ml-form-field">
              <span>素材类型</span>
              <div className="ml-seg">
                <button
                  type="button"
                  data-testid="ml-add-kind-image"
                  data-active={kind === 'image' ? 'true' : undefined}
                  onClick={() => {
                    setKind('image')
                    setCategory('product')
                    setRatioLabel('1:1')
                  }}
                >
                  图片素材
                </button>
                <button
                  type="button"
                  data-testid="ml-add-kind-video"
                  data-active={kind === 'video' ? 'true' : undefined}
                  onClick={() => {
                    setKind('video')
                    setCategory('product')
                    setRatioLabel('16:9')
                  }}
                >
                  视频素材
                </button>
              </div>
            </label>

            <label className="ml-form-field">
              <span>画面比例</span>
              <select value={ratioLabel} onChange={(e) => setRatioLabel(e.target.value)}>
                <option value="1:1">1:1</option>
                <option value="3:4">3:4</option>
                <option value="4:3">4:3</option>
                <option value="9:16">9:16</option>
                <option value="16:9">16:9</option>
              </select>
            </label>
          </div>

          <div className="ml-form-row">
            <label className="ml-form-field ml-form-field--grow">
              <span>素材标题</span>
              <input
                data-testid="ml-add-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：极简暖光香薰主图"
                required
              />
            </label>

            <label className="ml-form-field">
              <span>分类</span>
              <select value={category} onChange={(e) => setCategory(e.target.value)}>
                {categories.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {kind === 'video' && (
            <div className="ml-form-row">
              <label className="ml-form-field">
                <span>视频时长 (秒)</span>
                <input
                  type="number"
                  min={4}
                  max={30}
                  value={durationSec}
                  onChange={(e) => setDurationSec(Number(e.target.value) || 5)}
                />
              </label>
              <label className="ml-form-field">
                <span>分辨率</span>
                <select value={resolution} onChange={(e) => setResolution(e.target.value)}>
                  <option value="480p">480p</option>
                  <option value="720p">720p</option>
                  <option value="1080p">1080p</option>
                </select>
              </label>
            </div>
          )}

          <label className="ml-form-field">
            <span>提示词 / 输入指令（做同款时自动填充）</span>
            <textarea
              data-testid="ml-add-prompt"
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="描述主体、场景、光影、镜头或风格要求…"
            />
          </label>

          <label className="ml-form-field">
            <span>标签（逗号或空格分隔）</span>
            <input
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="例如：跨境电商, 主图, 暖光"
            />
          </label>

          <div className="ml-form-files">
            <label className="ml-file-box">
              <span>{coverFile ? `封面：${coverFile.name}` : '选择封面图（png / jpg / webp）'}</span>
              <input
                data-testid="ml-add-cover"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/avif"
                onChange={(e) => setCoverFile(e.target.files?.[0] || null)}
              />
            </label>

            {kind === 'video' && (
              <label className="ml-file-box">
                <span>{videoFile ? `视频：${videoFile.name}` : '选择视频文件（mp4 / mov / webm）'}</span>
                <input
                  data-testid="ml-add-video"
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm"
                  onChange={(e) => setVideoFile(e.target.files?.[0] || null)}
                />
              </label>
            )}

            <label className="ml-file-box">
              <span>{refFiles.length ? `已选 ${refFiles.length} 张参考图` : '可选：输入参考图（最多 4 张）'}</span>
              <input
                data-testid="ml-add-refs"
                type="file"
                multiple
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => setRefFiles([...(e.target.files || [])].slice(0, 4))}
              />
            </label>
          </div>

          {error && <div className="ml-form-error" role="alert">{error}</div>}
        </div>

        <div className="ml-modal-foot">
          <button type="button" className="ml-btn" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button type="submit" className="ml-btn ml-btn--primary" data-testid="ml-add-submit" disabled={submitting}>
            {submitting ? '正在保存…' : '保存素材'}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  )
}
