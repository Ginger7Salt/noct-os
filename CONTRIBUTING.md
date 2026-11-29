# 参与贡献

谢谢你看这个项目。下面几条能让 PR 少来回几轮。

## 先开 issue 再动手

- **修 bug**：可以直接提 PR，但请在 PR 描述里写清楚复现步骤。
- **加功能 / 改交互 / 换视觉**：先开 issue 说一声。这个项目很多设计是「故意这样」的（比如后端没有鉴权、数据存明文 JSON），直接改可能被拒。
- **纯文档、错别字、注释**：直接提 PR，不用开 issue。

## 环境

需要 **Node.js 24 或更高**。后端直接跑 `.ts`，靠 Node 原生类型擦除，Node 18/20/22 会报语法错。

```bash
node -v          # 确认 >= 24
nvm use          # 装了 nvm 的话会读 .nvmrc
npm install
cp .env.example .env
# 编辑 .env，填 LLM_BASE_URL 和 LLM_API_KEY
npm run dev
```

提交前跑一遍：

```bash
npm run lint     # oxlint，不能有 error
npx tsc -b       # 类型检查
npm test         # node --test，全过
npm run build    # 构建
```

CI 会跑同样的四步，本地过了基本就过。

## 代码风格

- 前端 TypeScript + React 19，函数组件 + hooks，不写 class 组件。
- 后端只用 `node:` 内置模块，**不加运行时依赖**。`dependencies` 里现在只有 `fflate`、`react`、`react-dom`、`web-push`，加新的请先在 issue 里说明理由。
- 注释写「为什么」，不写「是什么」。代码本身能说清的事不用注释。
- 中文注释、中文 UI 文案，保持一致。
- 不要引入格式化工具（Prettier / ESLint 配置）—— 现在只有 `oxlint`，别顺手加。

## 数据相关的约定

这个项目对「数据放哪」很敏感，改之前请先看 `src/lib/storage.ts` 和 `server/sync.ts`。

- **前端 localStorage key 一律 `phone.` 前缀**，例如 `phone.chat.v1`。
- **新增要同步的块**，必须同时改三处：
  1. `src/lib/types.ts` 的 `SyncableState`
  2. `src/lib/api.ts` 的 `SyncDoc`
  3. `server/sync.ts` 的 `SYNC_SECTIONS` 和 `SyncDoc`
- **`data/` 目录、`.env`、`.certs/` 永远不要提交**。`.gitignore` 已经挡住了，别用 `git add -f` 绕过。
- **API key 只存服务端**（`data/settings.json`），不要下发到浏览器，也不要写进 localStorage。
- 新增 localStorage key 时，记得在 `src/lib/storage.ts` 的 `LOCAL_KEYS` 里登记，否则「导出备份」会漏掉它。

## 提交信息

用中文，格式 `类型: 一句话`，类型取 `feat` / `fix` / `chore` / `docs` / `refactor` / `test`。

```
feat: 加数据导出/导入
fix: 只改模型时不再清空已存的 key
docs: 补手机端证书排查步骤
```

一个 PR 一件事。顺手改的格式、重命名的变量，单独开一个 PR。

## 许可

提交 PR 即表示你同意你的代码以本仓库的 [PolyForm Noncommercial License 1.0.0](./LICENSE) 发布。

注意这**不是** OSI 开源许可：它禁止商业使用。如果你的用途是商业的，请先联系作者谈授权。
