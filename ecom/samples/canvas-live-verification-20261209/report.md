# Canvas Studio 真实资产验证｜2026-12-09

在独立 Agnes Web 工作台，以两个不同的真实会话 ID 绑定同一份测试资产副本。浏览器请求分别归属各自的会话，记录了 14 和 20 次成功的画布服务请求。测试运行于 Node v24.20.0、pnpm 10.34.5、Chromium，视口为 1440×960。

## 会话 A · 商品图片

- 导入现有的陶瓷杯场景图与白底主图。缩略图实际解码尺寸为 720×538 和 720×720。
- 场景图 1,303,378 字节，通过三次响应传输。实测从导入动作返回到缩略图解码约 4.97 秒，白底图约 1.91 秒。早期五秒内截图仍显示加载，后续实测已完成加载。
- 选中图片打开属性面板，进入 1440×960 沉浸模式，放大场景图并检查原图尺寸 1200×896。下载文件与源 PNG 逐字节一致。两次 Esc 依次关闭放大层和退出沉浸模式。
- [图片交互 GIF](images-host-workflow.gif)

## 会话 B · Listing、Markdown 和图片

- 从资产选择器导入现有的 PeakStride Listing，检查 HTML iframe 文本包含 PeakStride，并使用 `sandbox="allow-same-origin"`。
- 通过本地文件选择器将现有 `listing-preview.md` 导入为笔记，检查可见内容。随后导入现有咖啡商品场景图，在同一画布展示三种资产。
- 重新加载工作台后选择原画布 ID，确认 HTML 预览及 Markdown 笔记仍可访问。
- [Listing 和文档交互 GIF](listing-host-workflow.gif)

## 复现项

- 创建新画布成功后，下拉框两次跳回旧画布。测试按创建响应中的 ID 手动切回新画布继续。画布仍可打开，两个会话均触发。应用代码未改动。
- 当前宿主 CSP 拦截了 Listing HTML 内联样式，文字能展示，原有排版有缺失。iframe 沙箱也按配置拦截脚本。
- 大图在浏览器收齐原图分片后生成缩略图。约五秒的加载时间来自本轮单张样本，不作为性能基准。

## Agent 与费用

真实 Agent 消息轮次 0，付费模型和付费工具调用 0，实际新增费用 ¥0。`agh doctor provider --json` 报告 `CONFIG_CREDENTIAL_UNREADABLE`，且无已选可用模型路由。诊断未联系提供商。本次尚未观察到付费流水，计费缺陷与逐轮金额均无法验证。待提供可用于独立测试且可计费核对的模型路由后，可按以下顺序补跑，每轮记录流水增量，生图须先核实独立计价。

1. 图片会话三轮。先选白底和场景图做对照分析，再承接上一轮完善构图与提示词，最后在费用可核对时生成一张变体并验证回填。
2. Listing 会话三轮。先选 HTML 与 Markdown 交叉核对规格，再结合第三张商品图检查图文对应关系，最后让 Agent 将修订建议写为画布笔记并刷新验证。

复现命令使用本机 mise 入口运行 `node tools/toolchain/run.mjs exec node ecom/samples/canvas-live-verification-20261209/capture-host.mjs`。服务请求及断言结果见 [host-result.json](host-result.json)。
