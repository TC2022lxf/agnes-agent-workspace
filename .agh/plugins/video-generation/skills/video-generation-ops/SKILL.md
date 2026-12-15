---
name: video-generation-ops
description: Use when the user asks to generate a short product video, animate an A+ or listing image, or turn a generated image into a clip with agnes-video-2.5.
---

# Video generation

`generate_video` calls the configured relay (the same openai-compatible account as image generation) with model `agnes-video-2.5`.

1. If the user wants a video of a picture that does not exist yet, call `generate_image` first and keep the workspace file it prints (`savedPath`, usually `generated-images/...`).
2. Call `generate_video` with that workspace path as `source_image`. Default `seconds` is `5`. The image becomes the opening frame.
3. Do not invent a public image URL. Prefer the workspace path. An `artifact://<sha256>` URI from this conversation also works when the host can resolve it.
4. The mp4 is saved under `generated-videos/` and shown in the conversation. Playback is the inline player, the enlarge action, or the deliverable preview. Do not call `present` or `ui_render` again.
