# 更新日志

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.1.0] - 2025-11-29

第一个公开版本。

### 新增

- **手机 OS 外壳**：桌面壁纸、小组件、App 图标网格、底部 Tab；桌面端显示拟物机身，移动端自动全屏
- **App**：消息、相册、备忘录、日历、设置，窗口 `×` 或 Home indicator 上滑返回
- **桌面小组件**：时钟日期、在一起天数、最近一条消息预览
- **聊天**：OpenAI 兼容接口，流式输出，TTS（`speechSynthesis`）与 STT（`SpeechRecognition`）
- **长期记忆**：只带最近 20 条消息给模型，超过 40 条时自动把旧对话压缩成 ≤300 字摘要
- **好感度 / 心情**：0-100 分映射到六种情绪，写进 system prompt 影响语气
- **主动消息**：设置间隔后角色会主动开口，触发系统通知
- **三层记忆**：事实库、世界书、记忆循环
- **动作 DSL**：角色可以在回复里触发界面动作
- **邮箱**：角色写信、回信，草稿 / 已发送 / 回收站
- **小游戏**：五子棋、问答、战舰
- **阅读器**：导入 epub，阅读进度与排版设置
- **主题**：`src/themes/` 下可换皮肤
- **本地优先 + 服务端镜像**：数据先落 localStorage，再防抖镜像到 `data/sync.json`；聊天消息按 ID 合并，SSE 通知其它设备刷新
- **数据备份**：设置 → 数据管理，一键导出 / 导入整机备份 JSON
- **PWA**：可安装到主屏，Service Worker 离线缓存，Web Push 推送
- **局域网 HTTPS**：`npm run cert` 一条命令签证书并导出根 CA，手机扫码安装后即可用 PWA
- **一键启动**：`启动.command`（macOS）/ `启动.bat`（Windows），自动找空闲端口并打印手机访问地址

### 已知限制

- 后端没有鉴权，只适合在自己机器 / 可信局域网里跑
- 数据以明文 JSON 存在 `data/` 下
- 需要 Node.js 24 或更高（后端直接跑 `.ts`）
- 手机端必须走 HTTPS 才能安装 PWA 和收推送

[Unreleased]: https://github.com/rkny6/noct-os/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/rkny6/noct-os/releases/tag/v0.1.0
