#!/usr/bin/env node
/**
 * 一条命令签好手机访问用的局域网 HTTPS 证书。
 *
 *   npm run cert
 *
 * 做的事：
 *   1. 检查 mkcert 装没装（没装就打印各平台的安装命令，不自动装）
 *   2. mkcert -install，让本机信任自己的 CA
 *   3. 用「mDNS 域名 + 当前局域网 IP + localhost」签 .certs/cert.pem + .certs/key.pem
 *   4. 把根 CA 公钥复制成 public/noct-os-rootCA.cer，供手机下载安装
 *
 * 为什么同时签域名和 IP：
 *   域名（xxx.local）由 mDNS 解析，路由器重新分配 IP 也不会失效，是首选；
 *   IP 只是兜底，因为部分 Android 设备 / 企业网络会屏蔽 mDNS。
 *   两者都签，手机用哪个地址都能连。
 *
 * 刻意不做的事：
 *   - 不自动装 mkcert（涉及 brew / 包管理器，交给用户决定）
 *   - 不重启 dev server（证书只在启动时读取，需要用户自己重启）
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CERT_DIR = join(ROOT, '.certs')
const KEY_FILE = join(CERT_DIR, 'key.pem')
const CERT_FILE = join(CERT_DIR, 'cert.pem')
const CA_OUT = join(ROOT, 'public', 'noct-os-rootCA.cer')

const isWindows = process.platform === 'win32'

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

const say = (line = '') => console.log(line)

/** 跑一个命令，返回 { ok, stdout, stderr }，不抛异常 */
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts })
  return {
    ok: r.status === 0,
    stdout: (r.stdout ?? '').trim(),
    stderr: (r.stderr ?? '').trim(),
    error: r.error,
  }
}

/** 本机所有非回环 IPv4 地址 */
function lanAddresses() {
  const out = []
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address)
    }
  }
  return out
}

/** mDNS 主机名（不含 .local）。拿不到就返回 null */
function mdnsHost() {
  if (process.platform === 'darwin') {
    const r = run('scutil', ['--get', 'LocalHostName'])
    return r.ok && r.stdout ? r.stdout : null
  }
  if (process.platform === 'linux') {
    const r = run('hostname', ['-s'])
    return r.ok && r.stdout ? r.stdout : null
  }
  if (process.platform === 'win32') {
    return process.env.COMPUTERNAME || null
  }
  return null
}

function fail(message, hint) {
  console.error()
  console.error(`  ${red('✗')} ${message}`)
  if (hint) {
    console.error()
    for (const line of hint.split('\n')) console.error(`    ${line}`)
  }
  console.error()
  process.exit(1)
}

// ---- 1. mkcert 在不在 ----

const version = run('mkcert', ['-version'])
if (!version.ok) {
  fail(
    '没找到 mkcert',
    [
      'mkcert 是签发本地可信证书的小工具，先装它：',
      '',
      '  macOS    brew install mkcert nss',
      '  Windows  choco install mkcert',
      '  Linux    sudo apt install libnss3-tools',
      '           curl -JLO "https://dl.filippo.io/mkcert/latest?for=linux/amd64"',
      '           chmod +x mkcert-linux-amd64 && sudo mv mkcert-linux-amd64 /usr/local/bin/mkcert',
      '',
      '装完重新跑 npm run cert。',
    ].join('\n'),
  )
}

// ---- 2. 让本机信任 mkcert 的 CA ----

// mkcert -install 在 macOS 上会顺带往 Java keystore 里装证书，没装 JDK 时
// keytool 那一步会失败并返回非 0，但系统信任库其实已经装好了。
// 所以这里不把退出码当唯一依据，而是看 CA 文件到底有没有生成。
const installed = run('mkcert', ['-install'])
const caRootProbe = run('mkcert', ['-CAROOT'])
const caPemProbe =
  caRootProbe.ok && caRootProbe.stdout ? join(caRootProbe.stdout, 'rootCA.pem') : null

if (!caPemProbe || !existsSync(caPemProbe)) {
  fail(
    'mkcert -install 失败',
    [
      '它需要把根 CA 写进系统信任库，通常要管理员权限。',
      '手动跑一次，按提示授权后再回来：',
      '',
      '  mkcert -install',
      '',
      installed.stderr || installed.stdout || '',
    ]
      .filter(Boolean)
      .join('\n'),
  )
}

// 系统信任库装好了，但 keytool 那步失败（没装 JDK）——只影响 Java 客户端，
// 浏览器和 Node 都不走 keystore，提示一下即可，不中断。
if (!installed.ok) {
  say(`  ${yellow('!')} 系统信任库已就绪，但 Java keystore 那步失败了（没装 JDK 时正常，可忽略）`)
}

// ---- 3. 签证书 ----

const host = mdnsHost()
const ips = lanAddresses()

// 域名优先（IP 变了也不失效），IP 兜底（部分 Android / 企业网络屏蔽 mDNS）
const names = [
  ...(host ? [`${host}.local`, host.toLowerCase() + '.local'] : []),
  ...ips,
  'localhost',
  '127.0.0.1',
  '::1',
]
const unique = [...new Set(names)]

mkdirSync(CERT_DIR, { recursive: true })

const signed = run('mkcert', [
  '-key-file',
  KEY_FILE,
  '-cert-file',
  CERT_FILE,
  ...unique,
])
if (!signed.ok) {
  fail(
    '签发证书失败',
    signed.stderr || signed.stdout || 'mkcert 没有输出错误信息，检查 .certs/ 目录权限。',
  )
}

// ---- 4. 导出根 CA 公钥给手机下载 ----

const caRoot = run('mkcert', ['-CAROOT'])
if (!caRoot.ok || !caRoot.stdout) {
  fail('拿不到 mkcert 的 CA 目录', caRoot.stderr || 'mkcert -CAROOT 没有输出。')
}

const caPem = join(caRoot.stdout, 'rootCA.pem')
if (!existsSync(caPem)) {
  fail(`CA 目录里没有 rootCA.pem：${caPem}`, '先跑一次 mkcert -install 生成根 CA。')
}

mkdirSync(dirname(CA_OUT), { recursive: true })
copyFileSync(caPem, CA_OUT)

// ---- 5. 打印结果 ----

say()
say(`  ${green('✓')} ${bold('证书签好了')}`)
say()
say(`  ${dim('证书')}  .certs/cert.pem`)
say(`  ${dim('私钥')}  .certs/key.pem`)
say(`  ${dim('根 CA')} public/noct-os-rootCA.cer`)
say()
say(`  ${bold('覆盖的地址')}`)
for (const name of unique) say(`    ${cyan(name)}`)
say()
say(`  ${bold('手机上打开')}（和电脑同一个 WiFi）`)
if (host) say(`    ${cyan(`https://${host}.local:5173/`)}   ${dim('← 推荐，IP 变了也不用重签')}`)
for (const ip of ips) say(`    ${cyan(`https://${ip}:5173/`)}`)
say()
say(`  ${bold('首次访问要装根 CA')}（只需一次）`)
say(`    手机浏览器打开 ${cyan(`https://${host ? `${host}.local` : ips[0] ?? 'localhost'}:5173/noct-os-rootCA.cer`)}`)
say(`    iPhone：设置 → 已下载描述文件 → 安装，`)
say(`            再去 设置 → 通用 → 关于本机 → 证书信任设置 打开开关`)
say(`    Android：设置 → 安全 → 加密与凭据 → 安装证书 → CA 证书`)
say()
say(`  ${yellow('注意')} 证书只在 dev server 启动时读取，${bold('重启 npm run dev 才会生效')}。`)
say()
