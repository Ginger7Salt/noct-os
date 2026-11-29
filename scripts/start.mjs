#!/usr/bin/env node
/**
 * 一键启动器：双击 启动.command（macOS）/ 启动.bat（Windows）就会跑到这里。
 *
 * 它只做「让一个没读过 README 的人也能把手机连上」这件事：
 *   1. 检查 Node 版本（后端直接跑 .ts，要 24+）
 *   2. 缺依赖就 npm install，缺前端产物就 npm run build
 *   3. 挑一个没被占的端口，先探一下是不是已经有一份自己在跑
 *   4. 起后端，等它真的能响应了再打印地址
 *   5. 打印本机地址 + 局域网地址 + 手机怎么装到主屏幕
 *
 * 刻意不做的事：
 *   - 不打印二维码（用户明确不要）
 *   - 不自动改 .env、不自动装证书（手机端信任 CA 必须人手点，脚本做不到）
 *   - 不杀任何进程（端口被占就换下一个，不碰别人的东西）
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { Socket } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_PORT = 8787
const PORT_SCAN = 20
const APP_ID = 'noct-os'
const CA_ROUTE = '/noct-os-rootCA.cer'

const isWindows = process.platform === 'win32'

/** 终端里能不能用颜色：Windows 老 conhost 和重定向到文件时都不行 */
const color = (() => {
  if (process.env.NO_COLOR) return false
  if (!process.stdout.isTTY) return false
  if (isWindows && !process.env.WT_SESSION) return false
  return true
})()

const paint = (code, text) => (color ? `\u001b[${code}m${text}\u001b[0m` : text)
const bold = (t) => paint('1', t)
const dim = (t) => paint('2', t)
const cyan = (t) => paint('36', t)
const green = (t) => paint('32', t)
const yellow = (t) => paint('33', t)
const red = (t) => paint('31', t)

function say(line = '') {
  console.log(line)
}

function fail(message, hint) {
  say()
  say(`  ${red('✗')} ${message}`)
  if (hint) say(`    ${dim(hint)}`)
  say()
  process.exit(1)
}

function nodeVersion() {
  const [major, minor] = process.versions.node.split('.').map(Number)
  return { major, minor }
}

function checkNode() {
  const { major } = nodeVersion()
  if (major >= 24) return
  fail(
    `Node.js 版本太旧了：现在是 ${process.version}，需要 24 或更高。`,
    '后端直接运行 .ts 文件，靠的是 Node 24 的原生类型擦除；旧版本会直接报语法错。',
  )
}

function run(command, args, label) {
  say(`  ${dim('→')} ${label}`)
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: isWindows,
  })
  if (result.status !== 0) {
    fail(`${label} 失败了。`, '把上面那段报错发出来，通常能直接看出缺了什么。')
  }
}

function ensureDeps() {
  if (existsSync(join(ROOT, 'node_modules'))) return
  say()
  say(`  ${yellow('第一次运行，先装依赖（大概一两分钟）')}`)
  run('npm', ['install'], 'npm install')
}

function ensureBuild() {
  if (existsSync(join(ROOT, 'dist', 'index.html'))) return
  say()
  say(`  ${yellow('还没有前端产物，先构建一次（大概十几秒）')}`)
  run('npm', ['run', 'build'], 'npm run build')
}

/** 端口上有没有东西在听。只做 TCP 连接，不发 HTTP。 */
function portInUse(port) {
  return new Promise((done) => {
    const socket = new Socket()
    const finish = (value) => {
      socket.destroy()
      done(value)
    }
    socket.setTimeout(400)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
    socket.connect(port, '127.0.0.1')
  })
}

/** 这个端口上跑的是不是 NOCT OS？是的话返回它的 pid。 */
async function probeNoct(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/healthz`, {
      signal: AbortSignal.timeout(1200),
    })
    if (!res.ok) return null
    const body = await res.json()
    if (body?.app !== APP_ID) return null
    return { pid: body.pid, port: body.port }
  } catch {
    return null
  }
}

/** 等后端真的能应答 /api/healthz 再打印地址，不然用户点进去是「无法连接」 */
async function waitForReady(port, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await probeNoct(port)) return true
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

function lanAddresses() {
  const out = []
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address)
    }
  }
  return out
}

function hasLocalCert() {
  return existsSync(join(ROOT, '.certs', 'cert.pem')) && existsSync(join(ROOT, '.certs', 'key.pem'))
}

function hasRootCa() {
  return existsSync(join(ROOT, 'public', 'noct-os-rootCA.cer'))
}

function readEnvPort() {
  const raw = process.env.PORT
  if (!raw) return null
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null
}

function printBanner() {
  say()
  say(`  ${bold(cyan('心动小手机 · NOCT OS'))}`)
  say(`  ${dim('本机后端 + 手机浏览器，同一个 WiFi 就能用')}`)
  say()
}

function printReady(port, reused) {
  const lan = lanAddresses()
  say()
  say(`  ${green('✓')} ${bold(reused ? '已经在跑了' : '起来了')}`)
  say()
  say(`  ${bold('电脑上打开')}`)
  say(`    ${cyan(`http://localhost:${port}`)}`)
  say()
  if (lan.length === 0) {
    say(`  ${yellow('没找到局域网地址')}：这台机器现在没连 WiFi / 网线，手机暂时连不上。`)
    say()
  } else {
    say(`  ${bold('手机上打开')}（和电脑连同一个 WiFi）`)
    for (const ip of lan) say(`    ${cyan(`http://${ip}:${port}`)}`)
    say()
  }

  say(`  ${bold('装到主屏幕')}`)
  say(`    iPhone：Safari 打开 → 分享 → 添加到主屏幕`)
  say(`    Android：Chrome 打开 → 右上角菜单 → 安装应用 / 添加到主屏幕`)
  say()

  // 后端只跑 http。https 是 Vite dev server 的事（npm run dev），
  // 所以这里只提示「证书有没有、根 CA 有没有导出」，不假装自己是 https。
  if (!hasLocalCert()) {
    say(`  ${dim('想装成真正的 PWA（离线、推送、全屏）需要 https：')}`)
    say(`  ${dim('按 docs/手机访问与HTTPS.md 生成一次证书，然后改用 npm run dev。')}`)
    say()
  } else if (!hasRootCa()) {
    say(`  ${yellow('有证书，但还没导出根 CA')}：手机第一次打开会提示不安全。`)
    say(`  ${dim('按 docs/手机访问与HTTPS.md 把 rootCA.pem 复制成 public/noct-os-rootCA.cer，')}`)
    say(`  ${dim(`之后手机访问 http://<电脑IP>:${port}${CA_ROUTE} 就能直接下载安装。`)}`)
    say()
  } else {
    say(`  ${dim('手机第一次访问 https 会提示证书不受信任，这是正常的：')}`)
    say(`  ${dim(`先在手机上打开 http://<电脑IP>:${port}${CA_ROUTE} 装好根证书，再回来。`)}`)
    say()
  }

  say(`  ${dim('按 Ctrl+C 停止。关掉这个窗口手机就连不上了。')}`)
  say()
}

async function main() {
  printBanner()
  checkNode()
  ensureDeps()
  ensureBuild()

  const preferred = readEnvPort() ?? DEFAULT_PORT

  // 先看默认端口上是不是已经有一份自己在跑——重复双击启动器很常见，
  // 这时候再起一个只会撞端口，不如直接把地址再打一遍。
  const existing = await probeNoct(preferred)
  if (existing) {
    printReady(existing.port, true)
    return
  }

  let port = null
  for (let i = 0; i < PORT_SCAN; i++) {
    const candidate = preferred + i
    if (candidate > 65535) break
    if (!(await portInUse(candidate))) {
      port = candidate
      break
    }
    // 端口被占，但占它的可能就是 NOCT OS（比如 PORT 被改过、或者上一份还没退干净）
    const found = await probeNoct(candidate)
    if (found) {
      printReady(found.port, true)
      return
    }
  }

  if (port === null) {
    fail(
      `从 ${preferred} 开始的 ${PORT_SCAN} 个端口都被占了。`,
      `换个端口再试：PORT=9000 npm start（或者直接改 .env 里的 PORT）`,
    )
  }

  if (port !== preferred) {
    say(`  ${yellow(`端口 ${preferred} 被别的程序占着，改用 ${port}`)}`)
    say()
  }

  // 手机要连，必须绑所有网卡。后端启动时会自己打一行「同网段的人都能用」的警告。
  const host = process.env.HOST ?? '0.0.0.0'

  const child = spawn(process.execPath, [join(ROOT, 'server', 'index.ts')], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, PORT: String(port), HOST: host },
  })

  // Ctrl+C 只转发给后端，自己别退：后端要收尾（关 SSE、落盘），
  // 退完再由下面的 exit 回调把退出码带出去。
  const stop = (signal) => {
    if (child.exitCode !== null) return
    child.kill(signal)
    // 后端要是卡住不退，别让这个窗口变成关不掉的僵尸
    setTimeout(() => child.kill('SIGKILL'), 5000).unref()
  }
  process.on('SIGINT', () => stop('SIGINT'))
  process.on('SIGTERM', () => stop('SIGTERM'))

  child.on('exit', (code, signal) => {
    if (signal) process.exit(0)
    process.exit(code ?? 0)
  })

  // 后端自己会打一堆启动日志，这里只补一句「窗口别关」，免得用户以为跑完了
  await waitForReady(port)
  printReady(port, false)
}

main().catch((e) => {
  fail(e instanceof Error ? e.message : String(e))
})
