/**
 * 回复命中登记（阶段 4 通用化）：回复落地后，各来源自己回看这轮回复、
 * 给自己注入过的内容加分续命（共同记忆的 hits、以后备忘录的已读回执…）。
 *
 * 装配层只负责把内容送进 prompt；「他到底提没提」是来源自己的事，
 * 所以这里只是注册表：来源在模块加载时 registerHitScanner，app.ts 在
 * 回复落库后统一调 noteHits。新功能接命中只需注册一个扫描器，app.ts 不用改。
 *
 * 零依赖模块：扫描器实现放在各自来源里，这里只做分发。
 */

export type HitScanner = (reply: string, now: number) => void

const scanners = new Map<string, HitScanner>()

/** 注册（同 kind 重复注册视为替换，测试隔离/热替换用）。 */
export function registerHitScanner(kind: string, scan: HitScanner) {
  scanners.set(kind, scan)
}

export function unregisterHitScanner(kind: string) {
  scanners.delete(kind)
}

/** 回复落地后的统一入口：逐个扫描器执行，单个出错不影响其他来源。 */
export function noteHits(reply: string, now = Date.now()) {
  const text = (reply ?? '').trim()
  if (!text) return
  for (const scan of scanners.values()) {
    try {
      scan(text, now)
    } catch {
      // 命中加分是锦上添花，坏了不能拖垮聊天主流程
    }
  }
}
