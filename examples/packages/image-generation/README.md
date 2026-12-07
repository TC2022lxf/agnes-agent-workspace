# `@agnes-examples/image-generation`

可安装的独立 Cordis 插件示例，为通用助手（`agnes.default@1.0.0`）提供完整的图像生成能力，并在会话中直接内嵌展示生成结果与交付物卡片。

## 功能特性

- **文生图（Text-to-Image）**：传入 `prompt`、`aspect_ratio` / `size`、`model`、`quality`、`seed` 生成单张图片。
- **图生图 / 参考图编辑（Image-to-Image）**：传入 `reference_images`（支持 1–4 张，可传本会话已生成的 `artifact://<sha256>` URI 或工作区内相对路径图片）；Gemini 系列模型优先调用原生 `/v1beta/models/<model>:generateContent`（`inlineData`），其他 OpenAI 兼容模型调用 `/images/edits`（并在仅支持多模态对话的网关上自动回退至 `/chat/completions`）。
- **批量多张（Batch）**：
  - 同提示词多变体：传入 `prompt` + `count`（`2..4`）；
  - 多提示词套图：传入 `prompts` 数组（1–4 条独立提示词，例如电商多角度主图/场景图）。
- **工作区落盘与对话流原位交错预览**：
  - 自动写入工作区 `<workspaceRoot>/generated-images/`（可通过 `output_dir` / `output_path` 覆盖，严格限制在工作区边界内，拒绝绝对路径和 `..` 越界）；
  - 通过 `response_mode`（`image_only` / `with_text`）在 Step 1 显式区分纯生图与复合分析任务，工具返回值仅保留精简客观事实；
  - `tool.call.toolview` 在对话时间流中原位直接展示高清大图画廊（支持「文本 → 图片 → 文本 → 图片」按真实顺序交错排版），并带悬浮放大与一键下载；
  - 同时写入会话 `artifacts` 并通过 `ui_render`（`workbench` placement）将所有生成资产统一汇总到右侧 Workbench「交付物」侧边栏集中精审，不在对话底部重复堆叠文件条。

## 配置与凭据解析顺序

默认模型为 `gemini-nano-banana-2.1`，运行时按以下优先级解析服务地址与 API Key（不向仓库写入任何密钥，错误信息自动脱敏）：

1. 环境变量：`AGNES_IMAGE_BASE_URL`、`AGNES_IMAGE_API_KEY`（或 `OPENAI_API_KEY`）、`AGNES_IMAGE_MODEL`；
2. 插件配置（`agnes.plugins[].config`）：`baseUrl`、`defaultModel`、`accountLabel`、`profile`、`aghHome`、`outputDir`、`timeoutMs`、`maxImagesPerCall`；
3. 自动复用当前 AGH 配置档中已启用的 `openai-compatible` 账号（读取 `<AGH_HOME>/profiles/<profile>/configuration.json` 及其 `secret://` 凭据文件）。

## 安装与历史会话迁移

```sh
# 1. 检查、安装、信任并启用插件
agh plugins inspect file:./examples/packages/image-generation
agh plugins install file:./examples/packages/image-generation
agh plugins trust @agnes-examples/image-generation
agh plugins enable @agnes-examples/image-generation

# 2. 若需在已有历史会话中使用新装插件，先迁移该会话的运行时 generation
agh sessions migrate <session-id> --json
```

## 测试

```sh
mise exec -- node tools/toolchain/run.mjs exec vitest run examples/packages/image-generation.test.ts --maxWorkers=1
```
