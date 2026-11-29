import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { resolve } from 'node:path'
import { createApiServer } from './app.ts'
import { assertConfigured, config } from './config.ts'
import { currentConfig } from './settings.ts'
import { startMailScheduler } from './mail.ts'
import { startReadingScheduler } from './reading.ts'
import { startPulseScheduler } from './pulse.ts'
import { startTurnScheduler } from './turn.ts'
import { startJournalScheduler } from './journal.ts'
import { startGomokuScheduler } from './gomoku.ts'
import { startQuizScheduler } from './quiz.ts'
import { startLudoScheduler } from './ludo.ts'
import { startBattleshipScheduler } from './battleship.ts'
import { initPush } from './push.ts'
import { scanInbox } from './book-inbox.ts'

// data/ 整个被 gitignore，新 clone 下来不存在；各模块的 persist 只建自己的父目录，
// 但启动时就有几处会先写文件（日程兜底、推送密钥），所以这里统一建一次。
mkdirSync(resolve(process.cwd(), 'data'), { recursive: true })
warnIfDataTracked()

/**
 * data/settings.json 里是明文 API key。.gitignore 已经挡了 data/，但 `git add -f`
 * 能绕过它——一旦被提交，key 就跟着仓库走了。这里只在启动时问一次 git，代价可以忽略。
 * 没装 git、不在仓库里、git 报错，一律当「没问题」静默放过。
 */
function warnIfDataTracked() {
  let tracked: string
  try {
    tracked = execFileSync('git', ['ls-files', '--', 'data'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return
  }
  if (!tracked.trim()) return
  console.warn(
    [
      '',
      '  ┌──────────────────────────────────────────────────────────────┐',
      '  │  警告：data/ 里有文件被 git 跟踪了                            │',
      '  └──────────────────────────────────────────────────────────────┘',
      '',
      '  data/settings.json 存的是明文 API key，data/ 里还有聊天记录和记忆。',
      '  提交上去就等于把 key 和隐私一起公开了。',
      '',
      '  取消跟踪（本地文件不会删）：',
      '       git rm -r --cached data',
      '       git commit -m "stop tracking data/"',
      '',
      '  如果已经推送过，去服务商后台把那个 key 吊销重发。',
      '',
    ].join('\n'),
  )
}

/** 本机的局域网 IPv4 地址，用来在启动日志里直接给出手机能打开的 URL。 */
function lanAddresses(): string[] {
  const out: string[] = []
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address)
    }
  }
  return out
}

assertConfigured(currentConfig())
initPush()
startMailScheduler()
startReadingScheduler()
startPulseScheduler()
startTurnScheduler()
startJournalScheduler()
startGomokuScheduler()
startQuizScheduler()
startLudoScheduler()
startBattleshipScheduler()

// 拖进来的书：启动时扫一次，之后靠前端打开书房 / 点「扫描导入」触发
void scanInbox().catch((e: unknown) =>
  console.error('[inbox] 启动扫描失败：', e instanceof Error ? e.message : e),
)

const server = createApiServer()

// 端口被占时别甩一串 EADDRINUSE 堆栈，说清楚是谁占的、该怎么办
server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      [
        '',
        `  [server] 端口 ${config.port} 已经被占用了。`,
        '',
        '  可能是上一次的 NOCT OS 还没退干净，也可能是别的程序在用这个端口。',
        '  换个端口再起：',
        `       PORT=${config.port + 1} npm start`,
        '',
      ].join('\n'),
    )
    process.exit(1)
  }
  throw err
})

server.listen(config.port, config.host, () => {
  // 打实际生效的那份（设置页存的优先），别打 .env 默认值，不然看着像没配 key
  const runtime = currentConfig()
  console.log(`[server] http://localhost:${config.port}`)
  if (config.host !== '127.0.0.1' && config.host !== 'localhost') {
    console.log(`[server] 监听 ${config.host}，局域网内其他设备可用本机 IP 访问`)
    for (const ip of lanAddresses()) {
      console.log(`[server]   手机试试 http://${ip}:${config.port}`)
    }
    console.log('[server] 注意：应用没有认证，同网段的人都能以你的身份使用')
  }
  console.log(`[server] upstream: ${runtime.baseUrl}`)
  console.log(`[server] model: ${runtime.model}`)
  console.log(`[server] API key: ${runtime.apiKey ? '已配置' : '未配置'}`)
  if (config.serveStatic) {
    const index = resolve(config.staticDir, 'index.html')
    console.log(
      existsSync(index)
        ? `[server] 前端: ${config.staticDir}（打开 http://localhost:${config.port} 即可）`
        : `[server] 前端: 没找到 ${config.staticDir}/index.html，先跑 npm run build；现在只有 API 可用`,
    )
  } else {
    console.log('[server] 前端: 已关闭静态托管（SERVE_STATIC=0），只提供 API')
  }
})
