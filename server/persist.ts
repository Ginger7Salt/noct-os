import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * data/ 下的文件可能含明文 API key（settings.json）、VAPID 私钥（vapid.json）、
 * 聊天记录和记忆。默认权限是 0644，同一台机器上的其他用户都能读，所以落盘时收紧。
 *
 * Windows 上 chmod 只影响只读位，没有 ACL 语义，失败也无所谓——那边靠用户目录的
 * 默认 ACL 隔离，所以这里一律吞掉异常，绝不因为改权限把写入搞挂。
 */
function restrict(file: string) {
  try {
    chmodSync(file, 0o600)
  } catch {
    // Windows / 不支持 chmod 的文件系统：忽略
  }
}

/** 写 JSON 数据文件：建父目录 + 写 + 收紧权限 */
export function writePrivate(file: string, data: string): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, data, 'utf8')
  restrict(file)
}
