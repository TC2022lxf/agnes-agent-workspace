const messages: Record<string, [string, string]> = {
  title: ['Design View', '设计视图'],
  noSession: ['Open a conversation first.', '请先打开或进入会话。'],
  emptyTitle: ['Design View', '设计视图'],
  emptyDescription: [
    'Generate or receive an image in the conversation, or click "Edit" on an image to start annotating.',
    '在对话中生成或上传图片，或点击图片右上角「编辑」即可在此标注并修改。',
  ],
  modeLabel: ['Annotation tool', '标注方式'],
  modePin: ['Pin', '落点标记'],
  modeBox: ['Box', '框选区域'],
  undo: ['Undo', '撤销'],
  clear: ['Clear', '清空'],
  compare: ['Compare', '对比'],
  compareActive: ['Back to edit', '返回标注'],
  compareBefore: ['Compare target', '对比图'],
  compareCurrent: ['Editing target', '当前编辑图'],
  stageHintPin: [
    'Click on the image to place a numbered pin (#1, #2).',
    '点击图片任意位置放置编号图钉（#1、#2）。',
  ],
  stageHintBox: ['Drag on the image to draw a rectangular region box.', '在图片上拖拽以框选需要修改的区域。'],
  marksHeading: ['Annotations', '标注指令'],
  markNotePlaceholder: ['Describe the change for this spot…', '输入此处的修改说明…'],
  overallLabel: ['Additional notes (optional)', '整体补充说明（可选）'],
  overallPlaceholder: [
    'Overall style, lighting, or details to adjust…',
    '补充整体风格、光线或无需定位的改动说明…',
  ],
  referencesHeading: ['Reference images (optional)', '参考图（可选）'],
  addUpload: ['Upload image', '上传参考图'],
  addFromSession: ['From session', '从会话添加'],
  removeMark: ['Remove mark', '删除标记'],
  removeReference: ['Remove reference', '移除参考图'],
  send: ['Send edit to agent', '发送修改给主 Agent'],
  sending: ['Sending…', '发送中…'],
  sentNotice: [
    'Edit request sent to the main agent. Watch the conversation for the updated image.',
    '已将标注修改请求发送给主 Agent，请在对话流中查看新版本结果。',
  ],
  sessionStrip: ['Session images', '当前会话图片'],
  loadingImage: ['Loading image preview…', '正在加载图片预览…'],
  needInstruction: [
    'Add at least one annotation note, overall note, or reference image before sending.',
    '请至少填写一条标注说明、整体补充说明，或附加一张参考图后再发送。',
  ],
}

export const designViewCatalog = {
  en: Object.fromEntries(Object.entries(messages).map(([k, [en]]) => [`design-view.${k}`, en])),
  'zh-CN': Object.fromEntries(Object.entries(messages).map(([k, [, zh]]) => [`design-view.${k}`, zh])),
}
