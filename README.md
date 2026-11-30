# noct · noctOS

打开 PWA 就像打开一台真手机：桌面壁纸、小组件、App 图标网格、底部 Tab，点图标进入对应 App。可安装到主屏当独立 App 用。

前后端**严格分离**：前端只认 `VITE_API_BASE`，后端是独立的 Node 进程，key 永远不出服务端。换皮肤只改 `src/themes/`。

> [!WARNING]
> **仅限成年人使用。** 角色对话、主动消息、语音等内容由你自行配置的第三方大语言模型生成，
> 可能不准确、不适当或令人不适。本项目**不构成**医疗、心理、法律、财务或投资建议，
> **不能替代**医生、心理咨询师或其他专业人士。完整条款见 [免责声明](#免责声明)。

## 快速开始

**需要 Node.js 24 或更高版本**（后端直接跑 `.ts`，依赖 Node 原生类型擦除；Node 18/20/22 会报语法错）。

```bash
node -v          # 确认 >= 24
nvm use          # 如果装了 nvm，会读 .nvmrc 切到 24
```

```bash
cp .env.example .env
# 编辑 .env，填入你的中转站地址和 key
npm install
npm run dev
```

`npm run dev` 会同时起两个进程：

- 后端 API：http://localhost:8787
- 前端：http://localhost:5173（`/api` 自动代理到 8787）

> 若启动后后端反复崩溃、日志里出现 `EADDRINUSE`，说明 8787 端口已被其他进程占用（例如之前没关掉的 dev 服务）。先 `lsof -i :8787` 找到并结束它，或改用 `PORT=8788 npm run dev`。

> **只想在电脑上跑**：上面四步就够了，`http://localhost:5173` 直接能用。
> **想在手机上装成 App**：继续看下一节。手机端必须走 HTTPS，需要额外签一张局域网证书（`npm run cert`，一条命令）。

> **只想在电脑上用？** 跳过这一节，`http://localhost:5173` 已经能用了。
> 下面这些是为了把 noctOS 装到手机上当 App 用，需要额外签证书、手动信任 CA，
> 大概 10–20 分钟。不想折腾就先在电脑上玩。

## 在手机上运行

手机和电脑连**同一个 WiFi**，保持电脑上的 `npm run dev` 一直开着即可。手机访问的是电脑上的 dev 服务器（后端由 Vite 通过 `/api` 代理转发，不需要单独开端口）。

### 1. 找到电脑的访问地址

推荐用 mDNS 域名（IP 变了也不用重签证书）：

```bash
$(scutil --get LocalHostName).local    # 例如 my-mac.local，iPhone/Mac 原生支持
ipconfig getifaddr en0    # 备用：局域网 IP
```

### 2. 用 HTTPS 访问（安装 PWA 必须 HTTPS）

PWA 安装和 Service Worker 只在安全上下文（HTTPS / localhost）下可用，所以手机必须走 HTTPS。项目已配好 mkcert 本地证书：检测到 `.certs/cert.pem` + `.certs/key.pem` 时 Vite 自动启用 HTTPS。

```bash
brew install mkcert nss   # nss 让 Firefox 也信任；只装 mkcert 也行
npm run cert              # 签证书 + 导出根 CA 公钥，一条命令搞定
npm run dev
```

`npm run cert` 做的事（想手动执行也可以）：

```bash
mkcert -install                                    # 让本机信任自己的 CA
mkdir -p .certs
mkcert -key-file .certs/key.pem -cert-file .certs/cert.pem \
  $(scutil --get LocalHostName).local $(ipconfig getifaddr en0) localhost 127.0.0.1 ::1
cp "$(mkcert -CAROOT)/rootCA.pem" public/noct-os-rootCA.cer   # 给手机下载的是公钥，已在 .gitignore，勿提交
```

它会把 **mDNS 域名和当前局域网 IP 一起签进证书**：域名优先（IP 变了也不用重签），IP 兜底（部分 Android / 企业网络会屏蔽 mDNS）。

终端会打印 `Local: https://xxxx.local:5173/`，手机用这个域名访问。

> 证书只在 dev server **启动时**读取。重签之后必须重启 `npm run dev`，否则 Vite 还在用旧证书。

### 3. 手机信任本地 CA（只需做一次）

手机浏览器打开 `https://<电脑的 mDNS 域名>.local:5173/noct-os-rootCA.cer` 下载描述文件（用 IP 也行）：

- **iPhone**：设置 → 已下载描述文件 → 安装；然后 **设置 → 通用 → 关于本机 → 证书信任设置**，把该 CA 的开关打开（这一步最容易漏）。
- **Android**：设置 → 安全 → 加密与凭据 → 安装证书 → CA 证书。Chrome 可能仍拦截，可换 Firefox。

之后访问 `https://<电脑的 mDNS 域名>.local:5173` 不再报警告。

> 装 CA 之前点「继续前往」只是临时跳过，**Service Worker 和推送会被浏览器拒绝注册**。
> 装完 CA 才算真正的 PWA（全屏、离线缓存、推送都能用）。

### 4. 添加到主屏幕

- **iPhone**：Safari 打开 → 分享 → **添加到主屏幕**
- **Android**：Chrome → 菜单 → **安装应用**

> 改过 `index.html` 的 viewport/meta 后，要删掉旧图标重新添加一次（iOS 在添加那一刻固定全屏设置）。

### 常见问题

- **手机显示「已丢失网络连接」/「无法访问此网站」/「证书无效」**：九成是证书 SAN 里没有你当前访问的地址。
  Chrome 对「证书域名不匹配」是**硬拦截**，不给「继续前往」按钮，所以看起来像断网，很容易误判成 Wi-Fi 或防火墙问题。
  先确认地址对不对：

  ```bash
  openssl x509 -in .certs/cert.pem -noout -ext subjectAltName
  ```

  输出里必须包含你手机地址栏里的那个域名或 IP。没有就重跑 `npm run cert` 并**重启 `npm run dev`**。
  推荐直接用 `https://$(scutil --get LocalHostName).local:5173/`，IP 变了也不用重签；手机上装的 CA 不用重装。

- **手机下载根 CA 时拿到的是网页 / 404**：说明 `public/noct-os-rootCA.cer` 不存在（它被 `.gitignore` 忽略，clone 下来没有）。
  跑一次 `npm run cert` 就会生成；也可以手动 `cp "$(mkcert -CAROOT)/rootCA.pem" public/noct-os-rootCA.cer`。
- **聊天、来信没有回复**：确认电脑上的后端在跑（`curl http://localhost:8787/api/config` 有 JSON 返回）。API 地址和 key 在 App 的「设置」里配置，保存在服务端 `data/settings.json`，不会下发到浏览器。
- **定时来信**：由后端调度器生成，电脑后端关机的时间段不会产生新信。
- 完整原理与安全说明见 [docs/手机访问与HTTPS.md](docs/手机访问与HTTPS.md)。

## 环境变量

### 后端（只在服务端读取）

| 变量 | 说明 |
| --- | --- |
| `LLM_BASE_URL` | OpenAI 兼容接口的 base url，**要带 `/v1`** |
| `LLM_API_KEY` | 你的 key |
| `LLM_MODEL` | 默认模型名（也可在 App 设置里改） |
| `PORT` | 后端端口，默认 8787 |
| `HOST` | 监听地址，默认 `127.0.0.1`（只有本机能连）。想让手机访问设 `0.0.0.0` |
| `LAN` | `HOST` 的简写开关，`LAN=1` 等价于 `HOST=0.0.0.0` |
| `CORS_ORIGIN` | 允许的跨域来源，默认 `*` |

### 前端（构建时注入）

| 变量 | 说明 |
| --- | --- |
| `VITE_API_BASE` | 后端地址。留空 = 同源（生产环境推荐） |
| `VITE_DEV_API_TARGET` | 开发期代理目标，默认 `http://localhost:8787` |

### 关于 `data/settings.json` 里的 key

在 App 设置页填的 key 会存进 `data/settings.json`，**是明文**（`.env` 里的 `LLM_API_KEY` 也一样）。
key 必须留在服务端：主动消息、日记、来信这些调度器在你关掉网页之后还要调模型，放浏览器里就全废了。

所以：

- `data/` 已经在 `.gitignore` 里，正常 `git add` 不会带上它。但 `git add -f data/` 能绕过，别这么干。
- 服务启动时会检查一次 `data/` 有没有被 git 跟踪，被跟踪了会打一段警告。
- 备份、打包、发给朋友之前，删掉 `data/settings.json`（或至少把 `apiKey` 字段清空）。
- 落盘权限是 `600`（只有你自己能读）。Windows 上 `chmod` 没有意义，靠用户目录的默认 ACL。
- 真要更严：用系统钥匙串/密码管理器托管 key，或者给 `data/` 单独做磁盘加密。

## 前后端分离

```
浏览器 ──► src/lib/api.ts ──► VITE_API_BASE（或同源 /api）
                                      │
                                      ▼
                          server/app.ts（node:http，零依赖）
                                      │
                                      ▼
                          server/llm.ts ──► 中转站 /chat/completions
```

- 前端唯一后端入口是 [src/lib/api.ts](src/lib/api.ts)，换后端只改 `VITE_API_BASE`
- 后端路由全在 [server/app.ts](server/app.ts)：`GET /api/health`、`POST /api/chat`、`POST /api/summarize`，以及下面的时间感知 / 主动消息 / 推送 / 回信相关接口
- key 只在 [server/config.ts](server/config.ts) 里出现，前端拿不到
- 生产部署：`npm run build` 出静态文件，`npm start` 起后端，用 Nginx / Caddy 把 `/api` 反代到后端端口

## 时间感知与主动消息

所有「时间 / 状态」判断都在**服务端**完成（后端和手机同一时区部署即可），前端只负责展示。相关模块：

- [server/time.ts](server/time.ts)：时段（清晨/上午/午后/傍晚/深夜…）、日期、间隔计算
- [server/agent.ts](server/agent.ts)：持久化到 `data/agent.json` 的角色状态——好感度、**未闭合话题（open loops）**、**当日生活计划（dayPlan）**、待发消息、活跃时间
- [server/prompt.ts](server/prompt.ts)：把当前时间、时段、未闭合话题、时间戳化的历史注入 system prompt；对话后抽取新话题/待跟进事件
- [server/pulse.ts](server/pulse.ts)：主动消息调度器，按理由加权挑时机，带节流（最少间隔、每天上限）、安静时段、离线判断
- [server/push.ts](server/push.ts)：Web Push 通道，页面关着也能送达

行为要点：

- **过时即弃**：open loop 有 TTL，第二天不会还在催睡觉 / 催吃饭；`dayPlan` 每天重新生成
- **不连环催**：上一条你没回时，他不会连着发（`idleAfterMinutes` / 待回复判断）
- **凌晨静默**：安静时段生成的消息 `deliverAt` 会压到早上再发
- 好感度由 `/api/chat` 返回并写回，服务端为准

### 相关接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/agent` | 角色状态快照（好感度 / loops / dayPlan / pulse / pending） |
| `POST` | `/api/agent/heartbeat` | 前端可见时上报「用户在」 |
| `POST` | `/api/agent/timeline` | 同步纪念日 / 在一起时间 |
| `GET` | `/api/pulse` | 主动消息设置与状态 |
| `POST` | `/api/pulse/settings` | 修改主动消息设置 |
| `POST` | `/api/pulse/poke` | 「让他现在说一句」 |
| `GET` | `/api/pulse/pending` | 拉取到点的主动消息（读后即删） |
| `GET` | `/api/push/publickey` | VAPID 公钥 |
| `POST` | `/api/push/subscribe` | 登记推送订阅 |
| `POST` | `/api/push/unsubscribe` | 注销推送订阅 |
| `POST` | `/api/mail/reply` | 回信 |
| `POST` | `/api/mail/reply/generate` | 让他回信 |

### 开启推送通知

1. 后端首次启动会自动生成 VAPID 密钥到 `data/vapid.json`（也可用 `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` 指定）
2. App「设置 → 让他主动找你说话」里打开总开关，再勾选「推送通知」并允许浏览器通知权限
3. 需 HTTPS（或 localhost）；iOS 需先「添加到主屏幕」再从主屏 App 内开启

> `VAPID_SUBJECT` 别填 `localhost` 或 `.test` / `.local` 这类保留域名，Apple 的推送服务会当成非法令牌拒掉（`403 BadJwtToken`）；留空用的默认值 `mailto:noct-os@example.com` 就可以。

> 主动消息和推送都依赖后端进程常驻。电脑后端关机期间不会产生新消息 / 推送。

## 三层记忆（事实库）

长期记忆不再是一段越写越糊的摘要，而是服务端 `data/facts.json` 里一条条可增删改的**事实**（借鉴 mem0 的思路，零依赖实现）：

- [server/facts.ts](server/facts.ts)：事实存储。分类 `identity / pref / person / work / health / promise / other`，上限 150 条，按「最久没被用到」淘汰（身份和重要的人永不淘汰）
- [server/retriever.ts](server/retriever.ts)：注入前挑相关事实——少于 40 条全量注入；多了按「分类权重 + 新鲜度 + 与最近对话的字面重合」分层挑选（常驻层 / 热层 / 匹配层），零额外调用
- [server/extract.ts](server/extract.ts)：抽取**寄生**在聊天流程里——攒够 8 条新用户消息（或距上次超 24 小时且有新消息）才后台跑一次 LLM 调用，模型对着带编号的事实目录输出 `A|分类|内容` / `U|编号|内容` / `D|编号` 操作行，顺带产出旧的 `<<<EVENTS>>>` 时效事件（进 open loops）。不阻塞回复，失败等下次

行为要点：

- **记得准**：「戒咖啡了」会 U/D 掉「喜欢拿铁」，而不是和旧喜好并存打架
- **用得省**：注入时按当前话题挑相关事实分组注入（【关于TA】【喜好】【重要的人】…），不是整段摘要全塞
- **不额外花钱**：抽取复用聊天触发，可用 `EXTRACT_MODEL` 指定便宜模型；首次启动会把旧的整段摘要自动拆成事实（一次性迁移）
- **预留升级**：`Fact.embedding` 字段与 `FactRetriever` 接口已就位，配好 `EMBED_MODEL`（同一个中转站的 `/embeddings`）即可换 embedding 检索，失败自动退回启发式

前端不再做记忆压缩；`/api/summarize` 仅为兼容旧客户端保留，内部也走事实抽取。


## 动作 DSL（他能动这台手机）

模型可以在回复正文之后追加一个「动作块」，表示它想对用户手机做点什么（记备忘录、加日程、记事实…）。协议与 `<<<OPS>>>` 抽取一致：尾部块 + 竖线分隔。

```
今天路过一家花店，想起你了
<<<ACTIONS>>>
memo_write|记得周五早点回来
calendar_add|一起吃饭|at=2026-10-30T19:30
```

- [server/actions.ts](server/actions.ts)：解析 + 校验 + 幂等 id。字段表在 `SPEC` 里，新增动作类型只改这张表和 `validatePayload`
- [server/apply.ts](server/apply.ts)：服务端这一半的落地。`fact_write` / `loop_close` 改的是服务端自己的记忆（`facts.json` / `agent.json`），当场落并把 `applied` 回传；匹配不到心结时什么都不做，绝不悄悄关掉一条他还惦记的事
- [src/lib/actions.ts](src/lib/actions.ts)：前端注册表。**谁存谁落**——`OsState`（备忘录、日历）存在浏览器里，服务端碰不到，由这里落；`available:false` 且服务端也没落的动作只留一条灰色留痕（`photo` 目前是占位）
- [server/events.ts](server/events.ts)：`data/events.jsonl` 追加式事件流，动作落地会记一行，将来的成就册 / 日记 / 梦都读它

铁律：

- **只增不删**：`SPEC` 里没有 delete，他永远不能删你的东西
- **静默失败**：任何一条校验不过就整条丢弃（只写日志），模型的格式错误绝不暴露给用户；正文永远完整
- **顺序敏感**：解析必须在 `cleanReply` / `observeExchange` / 事实抽取**之前**，否则 `memo_write|...` 会被当成人话喂进记忆
- **有预算**：每轮最多 2 条、每天 12 条，且连着几条同一种动作会被反重复丢掉——天天「记在备忘录了」比不记还假
- **幂等**：`id = sha1(轮次种子|类型|序号)`，前端 `phone.appliedActions.v1` 去重，补发/刷新不会记两遍

当前状态：**落地已接通**（Phase 2）。`memo_write` / `calendar_add` 由前端写进 `OsState`，`fact_write` / `loop_close` 由服务端当场写进记忆；真的改到了东西的留痕字体会亮一档（`.trace-landed`），没落地的仍是灰字——「他说他记了」和「他真的记了」看得出来。`photo` 仍是占位。


## 换皮肤

一套皮肤 = 一组 CSS 变量 + 少量结构参数，定义在 `src/themes/`：

```ts
// src/themes/mySkin.ts
import type { Theme } from './types'

export const mySkin: Theme = {
  id: 'my-skin',
  name: '我的皮肤',
  vars: {
    '--bg': '#...',
    '--panel': '#...',
    '--titlebar': '#...',
    '--text': '#...',
    '--bubble-mine': '#...',
    // 完整变量列表见 src/themes/noctOs.ts
  },
  shape: {
    radius: '4px',
    radiusSm: '3px',
    borderWidth: '1px',
    mono: true,
    shadow: '0 2px 0 rgba(74,64,90,0.35)',
  },
}
```

然后在 [src/themes/index.ts](src/themes/index.ts) 的 `THEMES` 数组里注册，App 设置页会自动出现这个皮肤，点击即时切换（`applyTheme()` 把变量写到 `:root`）。

内置两套：**noct**（noctOS，淡紫灰 + 方角 + 等宽字体）、**深夜**（深色玻璃 + 圆角）。

## 功能

- **手机 OS 外壳**：桌面壁纸 + 小组件 + App 图标网格 + 底部 Tab；桌面端显示拟物机身，移动端自动全屏
- **App 路由**：聊天 / 相册 / 邮箱 / 备忘 / 日历 / 书房 / 他的日记 / 游戏 / 设置，点图标进入，窗口 `×` 或 Home indicator 上滑返回
- **桌面小组件**：时钟日期、在一起天数、最近一条消息预览
- **角色卡**：设置页里填名字、人设、说话风格、主题色、头像；项目不内置任何角色，`src/lib/character.ts` 只提供空角色占位
  - 也支持导入 SillyTavern 的 `.json` / `.png` 角色卡和世界书，但**该功能尚未完整测试**，可能有 bug，导入前请先备份。
    格式说明和已知限制见 [docs/角色卡与世界书格式.md](docs/角色卡与世界书格式.md)。
- **长期记忆**：只带最近 20 条消息给模型；消息超过 40 条时自动把旧对话压缩成 ≤300 字摘要存进 `memory`
- **好感度 / 心情**：0-100 分映射到 平静 / 开心 / 害羞 / 担心 / 有点生气 / 黏人，会写进 system prompt 影响语气
- **主动发消息**：设置里填间隔（分钟），空闲超过该时长后角色会主动开口，并触发系统通知
- **语音**：TTS 用浏览器 `speechSynthesis`，STT 用 `SpeechRecognition`（Chrome / Safari 支持）
- **本地持久化 + 服务端镜像**：聊天记录、OS 数据（相册/备忘）、设置、角色卡、邮箱草稿、动作账本先落 localStorage，再防抖镜像到服务端 `data/sync.json`（`GET/POST /api/sync`）。聊天消息按 ID 合并，并通过 SSE 通知其它设备刷新；其它镜像数据仍按本机优先/首次启动恢复处理

## 目录

```
server/         后端（独立进程，零依赖）
  config.ts       .env 解析 + 配置
  llm.ts          OpenAI 兼容调用
  prompt.ts       system prompt 组装
  app.ts          路由与错误处理
  sync.ts         手机端数据的服务端镜像（data/sync.json）
  index.ts        入口
src/
  lib/          types / storage / api / sync / llm / speech / useClock / character（角色卡）
                actions / bubbles / calendar / events / games / mailbox / push / readerSettings / backup
  themes/       皮肤包（noctOs / noctGlass / midnight）
  components/   Window / Widgets / AppShell / AppBackButton / ChatHeader / MessageBubble / Composer
                GameChat / ActionCard / PixelArt
  screens/      HomeScreen / ChatScreen / PhotosApp / NotesApp / CalendarApp / SettingsApp
                MailApp / BookApp / ReaderView / JournalApp / GamesFolder
                GomokuApp / QuizApp / LudoApp / BattleshipApp / RoleplayApp
  App.tsx       手机壳外框 + App 路由 + 主题应用
```

## 一键启动（不想敲命令的话）

装好 Node.js 24+ 之后，直接双击仓库根目录里的启动器：

| 系统 | 文件 |
| --- | --- |
| macOS | `启动.command` |
| Windows | `启动.bat` |

它会自己做完这些事，然后打印出**电脑上打开哪个地址、手机上打开哪个地址**：

1. 检查 Node 版本（低于 24 直接告诉你为什么不行）
2. 缺 `node_modules` 就 `npm install`，缺 `dist/` 就 `npm run build`
3. 从 8787 往上找一个没被占的端口（不会杀任何进程）
4. 如果发现这个端口上已经有一份 noctOS 在跑，就不重复启动，直接把地址再打一遍
5. 绑 `0.0.0.0` 起后端，等它真的能应答了再打印地址

> macOS 第一次双击可能提示「无法打开，因为来自身份不明的开发者」，
> 右键 → 打开 即可（或者 `chmod +x 启动.command`）。

**启动器做不到的事**：手机端信任本地 CA 必须人手点。它只会把
[docs/手机访问与HTTPS.md](docs/手机访问与HTTPS.md) 的步骤和证书下载地址打出来，
装证书那几步还得你自己在手机上完成。另外它**不打印二维码**——地址是纯文本，自己敲或者复制。

## 构建与部署

```bash
npm run build     # 前端静态文件到 dist/
npm start         # 起后端（生产），同时托管 dist/
```

`npm start` 之后**一个进程就是完整应用**：后端会自己把 `dist/` 里的前端发出去，
直接开 `http://localhost:8787` 就能用，不需要另配 Nginx。

- 前端路由（`/chat` 之类）回落到 `index.html`，刷新不会 404
- `/assets/` 下带 hash 的产物长缓存，`index.html` / `sw.js` / `manifest` 每次回源
- 没跑过 `npm run build` 时只提供 API，启动日志会提示

### 部署到 VPS

```bash
git clone <repo> && cd <repo>
npm ci
cp .env.example .env      # 填 LLM_BASE_URL / LLM_API_KEY
npm run build
npm start                 # 默认 8787
```

想让它常驻、开机自启，用 systemd / pm2 / Docker 都行，跑的就是 `npm start` 这一条命令。
前面套一层 Nginx / Caddy 做 HTTPS 反代到 8787 即可（PWA 和 Web Push 都要求 HTTPS）。

> 注意：这个应用是**单人本地应用**，没有账号体系——它假设「能连上端口的人就是你本人」。
> 默认只监听 `127.0.0.1`，只有本机能连，不需要任何额外配置。
> 但如果你把它部署到公网 VPS，请在 Nginx / Caddy 上加 Basic Auth 或 IP 白名单，
> 否则任何扫到这个端口的人都会直接以你的身份使用它（读你的记忆和聊天、花你的 API key）。

### 让手机访问

后端默认只绑回环地址，手机连不上。要开放给同一 Wi-Fi 下的手机：

```bash
LAN=1 npm start        # 等价于 HOST=0.0.0.0
```

启动日志会打印 `监听 0.0.0.0` 的提示，并直接列出本机的局域网地址（形如
`手机试试 http://192.168.1.23:8787`），照着敲到手机浏览器里就行。

此时**同一网段内的任何设备**都能打开 `http://<你的电脑 IP>:8787` 并以你的身份使用，
所以只在可信网络（家里 / 自己的热点）里开。

手机端要装 PWA 还需要 HTTPS，见 [docs/手机访问与HTTPS.md](docs/手机访问与HTTPS.md)。
装好证书后，根 CA 可以直接从后端下载，不用再翻文件：

```
http://<你的电脑 IP>:8787/noct-os-rootCA.cer
```

（这个路径读的是 `public/noct-os-rootCA.cer`，开发期和生产期都能用；
文件不存在时返回 404 并提示怎么生成。）

### 前后端分开部署

不想让后端托管前端（比如前端丢 CDN / 对象存储）就关掉静态托管：

```bash
SERVE_STATIC=0 npm start
```

然后构建时把 `VITE_API_BASE` 指到后端地址，`npm run build`，把 `dist/` 单独发出去。

## 备份与迁移

设置 → 数据管理 → **导出备份**，会下载一个 `noct-backup-YYYYMMDD-HHmm.json`，
里面是聊天记录、设置、相册 / 备忘 / 纪念日、角色卡、邮箱、动作账本、阅读器设置。

换手机、换浏览器、换域名（origin 变了 localStorage 就读不到）时，在新设备上
**导入备份** 就能整包恢复，同时会覆盖服务端的 `data/sync.json`。

几点说明：

- 备份是**明文 JSON**，相册里的图片是 base64 内嵌的，所以文件可能不小。别随手传网盘或发给别人。
- 不含 API key —— key 只存在服务端 `data/settings.json`，换设备后要重新填。
- 不含 `phone.sync.meta.v1`（纯本机同步元数据），导入后会自动重建。
- 导入是**整包覆盖**，不是合并。导入前会弹确认框，显示备份时间和各块条数。

## 关于"小组件"

现在的小组件是**应用内桌面**上的卡片（PWA 内部实现），不是系统桌面小组件。

真正的 iOS 桌面小组件是 WidgetKit，必须原生开发，PWA 做不到。如果以后想要：

1. **Android 真小组件**：套一层 Capacitor / Tauri 原生壳，写 AppWidgetProvider
2. **iOS 真小组件**：需要 Swift + WidgetKit，PWA 只能作为数据源
3. **通知推送**：已实现，主动消息会触发系统通知，效果接近"他来找你"

## 许可

本项目采用 [PolyForm Noncommercial License 1.0.0](./LICENSE)，版权归 rkny6 所有。

简单说：

- **可以**：个人使用、自己改、自己部署、分享给别人、写博客/录视频/做教程、用于学习研究、非营利组织与学校等机构使用
- **不可以**：拿去卖、卖改过的版本、打包进商业产品或付费服务、在公司里用于商业目的

因为限制了商业使用，这**不是** OSI 定义的开源（open source），而是 **source-available**（源码可见）。

想商用请单独联系作者谈授权。

## 免责声明

> 本节与 [LICENSE](./LICENSE) 共同构成完整的担保免除与责任限制条款。
> 若你不同意其中任何内容，请**立即停止使用并删除本项目**。

### 1. 仅限成年人使用

**本项目仅限成年人使用。使用者必须年满 18 周岁；如所在地区的法定成年年龄更高，则必须达到该年龄。
未成年人不得使用、部署或分发本项目。**

本项目包含拟人化的 AI 角色对话、情感陪伴、好感度 / 心情等模拟机制，以及可能由模型生成的
亲密或情绪化表达。这些内容**不是真实的人际关系**，也不应被用来替代现实中的人际交往。
请自行评估使用它对自身心理状态的影响。

### 2. 内容由 AI 生成

角色对话、主动消息、记忆摘要、语音、以及部分界面文案，均由**你自行配置的第三方大语言模型**
自动生成。作者**未审阅、未验证**，也**不对**这些内容的准确性、完整性、适当性或无害性负责。

模型可能生成：

- 事实错误、虚构信息或前后矛盾的表述
- 带有偏见、刻板印象或冒犯性的内容
- 与你设定的角色人设不符的内容
- 情绪化、诱导性或令人不适的内容

**不要把 AI 生成的内容当作事实、建议或决策依据。** 涉及健康、法律、财务、安全等事项时，
请咨询具备资质的专业人士。

### 3. 不构成专业建议，不能替代医生或心理咨询师

本项目**不是**医疗设备，**不提供**任何形式的诊断、治疗或医疗服务。

本项目**不构成**医疗、心理、精神健康、法律、财务或投资建议，也**不能替代**医生、
心理咨询师、精神科医师、律师或其他专业人士。

如果你或你身边的人正处于心理危机、情绪困扰或有自伤 / 伤人倾向，**请立即联系当地的专业机构、
心理援助热线或紧急服务**，不要依赖本项目。AI 角色无法真正理解你的处境，也无法提供危机干预。

### 4. 第三方 AI 服务与费用

本项目**不自带** AI 服务。你需要自行准备 API 地址与密钥，并自行承担该服务的费用、
服务条款与隐私政策。你发送给第三方接口的内容受该服务商约束，**不受本项目控制**。

API key 以明文形式保存在服务端 `data/settings.json`（权限 0600）或 `.env` 中。
请勿在共享设备、公共仓库或不可信环境中部署。

### 5. 数据与隐私

聊天记录、相册、备忘、日历等数据保存在**浏览器 localStorage** 和**服务端 `data/` 目录**中，
均为**明文**，未做端到端加密。导出备份也是明文 JSON。

- 请自行备份 `data/` 目录。因软件缺陷、系统升级、磁盘故障、浏览器清理缓存或你误删数据
  导致的丢失，作者不承担责任。
- 本项目**没有**账号体系与访问控制。一旦绑定到 `0.0.0.0` 或部署到公网，**任何能访问该地址的人
  都能读取和修改你的全部数据**。请自行做好网络隔离与访问控制。
- 清除浏览器数据、更换域名（origin 变化）都会导致前端读不到原有 localStorage。

### 6. 按"现状"提供

本项目按**"现状"**和**"可用"**状态提供，**不含任何明示或默示的担保**，包括但不限于对适销性、
特定用途适用性、无侵权、以及运行不中断或无错误的担保。

### 7. 责任限制

在法律允许的最大范围内，作者**不对**任何直接、间接、附带、特殊、惩戒性或后果性损失承担责任，
包括但不限于数据丢失、设备损坏、利润损失、业务中断、信息泄露、以及因使用本项目内容而产生的
任何心理或人身影响，**无论是否已被告知该等损失的可能性**。

你使用本项目的风险由你自行承担。
