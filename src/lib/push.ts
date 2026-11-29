import { getPulse, pushPublicKey, subscribePush, unsubscribePush } from './api'

/**
 * Web Push 订阅：拿 VAPID 公钥 -> 等 SW 就绪 -> PushManager.subscribe -> 订阅发给服务端。
 * 每一步的失败都带上具体原因返回给设置页展示，避免“开关打开了但其实没订阅上”却毫无线索。
 */

export interface PushResult {
  ok: boolean
  error?: string
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  const output = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i)
  return output
}

export function pushSupported(): boolean {
  return (
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    typeof Notification !== 'undefined'
  )
}

/** 当前浏览器通知权限：unsupported / denied / granted / default */
export function notificationPermission(): NotificationPermission | 'unsupported' {
  if (!pushSupported()) return 'unsupported'
  return Notification.permission
}

/** navigator.serviceWorker.ready 在 SW 没注册成功时会永远挂着，加超时换成可读的报错 */
async function swReady(timeoutMs = 8000): Promise<ServiceWorkerRegistration> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('sw-timeout')), timeoutMs)
  })
  try {
    return await Promise.race([navigator.serviceWorker.ready, timeout])
  } catch (e) {
    if (e instanceof Error && e.message === 'sw-timeout') {
      throw new Error('Service Worker 未就绪：请刷新页面重试；若是手机通过局域网 IP 访问，需要先信任开发证书（mkcert 根证书）')
    }
    throw e
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export async function enablePush(): Promise<PushResult> {
  if (!pushSupported()) {
    return { ok: false, error: '这台设备的浏览器不支持 Web Push（iOS 必须把网页“添加到主屏幕”后用 PWA 打开；Safari 标签页里不支持）' }
  }
  if (Notification.permission === 'denied') {
    return { ok: false, error: '通知权限被拒绝：请在浏览器/系统设置里允许本站通知后再打开开关' }
  }
  if (Notification.permission === 'default') {
    const result = await Notification.requestPermission()
    if (result !== 'granted') return { ok: false, error: '没有拿到通知权限（弹窗被忽略或拒绝了）' }
  }
  let key: string | null
  try {
    const r = await pushPublicKey()
    key = r.key
  } catch (e) {
    return { ok: false, error: `拿不到推送公钥（后端没连上？）：${describe(e)}` }
  }
  if (!key) return { ok: false, error: '后端还没有生成 VAPID 推送密钥（data/vapid.json）' }
  let reg: ServiceWorkerRegistration
  try {
    reg = await swReady()
  } catch (e) {
    return { ok: false, error: describe(e) }
  }
  try {
    const options: PushSubscriptionOptionsInit = {
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(key),
    }
    const existing = await reg.pushManager.getSubscription()
    let sub: PushSubscription
    if (existing && sameKey(existing.options.applicationServerKey, key)) {
      sub = existing
    } else {
      // 服务端换过 VAPID 密钥，旧订阅收不到消息，重建一个
      if (existing) await existing.unsubscribe()
      sub = await reg.pushManager.subscribe(options)
    }
    await subscribePush(sub.toJSON())
    return { ok: true }
  } catch (e) {
    return { ok: false, error: `订阅失败：${describe(e)}` }
  }
}

export async function disablePush(): Promise<PushResult> {
  if (!pushSupported()) return { ok: false, error: '这台设备的浏览器不支持 Web Push' }
  try {
    const reg = await swReady()
    const sub = await reg.pushManager.getSubscription()
    if (sub) {
      await unsubscribePush(sub.endpoint)
      await sub.unsubscribe()
    }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: `取消订阅失败：${describe(e)}` }
  }
}

/**
 * 启动自愈：服务端「推送开关」是开着的、但服务端一个订阅都没有
 * （比如旧订阅因 VAPID 密钥更换被服务端清理掉了），就静默重新订阅一次。
 * 只在通知权限已是 granted 时做，避免启动时弹权限框。
 */
export async function repairPush(): Promise<void> {
  if (!pushSupported()) return
  if (Notification.permission !== 'granted') return
  try {
    const s = await getPulse()
    if (!s.settings.pushEnabled) return
    if ((s.pushReady ?? 0) > 0) return
    const r = await enablePush()
    if (r.ok) console.log('[push] 已自愈：重新订阅成功')
  } catch {
    // 静默失败：设置页里还有手动开关可以兜底
  }
}

/** 浏览器保存的 applicationServerKey（ArrayBuffer）是否就是当前服务端公钥 */
function sameKey(saved: ArrayBuffer | null | undefined, base64Key: string): boolean {
  if (!saved) return false
  const bytes = new Uint8Array(saved)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  const encoded = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return encoded === base64Key
}
