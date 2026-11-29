import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import webpush from 'web-push'
import { addPushSub, pushSubs, removePushSub, markPushed } from './agent.ts'
import { writePrivate } from './persist.ts'
import type { PendingMessage, PushSubscriptionJson } from './agent.ts'

/**
 * Web Push：页面没打开时也能把主动消息送到通知栏。
 * 密钥在 data/vapid.json，第一次启动自动生成；公钥通过 /api/push/publickey 给前端。
 * 没装 web-push 或没有浏览器订阅时，整条链路静默跳过，不影响其它功能。
 */

const KEY_FILE = resolve(process.cwd(), 'data', 'vapid.json')

/**
 * Apple 的推送服务会校验 VAPID 令牌里的 sub：域名属于保留/特殊用途的（localhost、
 * .test、.local 这类）一律 403 BadJwtToken。web-push 源码里写了这条提醒，但它只判断
 * hostname 是否为 localhost，而 mailto: 地址解析不出 hostname，所以一直没吭声。
 * example.com 是 RFC 2606 保留域名，不会指向真实邮箱，Apple 认它。
 */
const DEFAULT_SUBJECT = 'mailto:noct-os@example.com'

interface VapidKeys {
  publicKey: string
  privateKey: string
}

let keys: VapidKeys | null = null
let ready = false

function resolveSubject(): string {
  const raw = (process.env.VAPID_SUBJECT ?? '').trim() || DEFAULT_SUBJECT
  if (/localhost|127\.0\.0\.1|::1|\.(test|local|invalid|localdomain)$/i.test(raw)) {
    console.warn(`[push] VAPID_SUBJECT「${raw}」用的是保留域名，Apple 会拒收（403 BadJwtToken），改用 ${DEFAULT_SUBJECT}`)
    return DEFAULT_SUBJECT
  }
  return raw
}

function loadKeys(): VapidKeys | null {
  if (keys) return keys
  // .env 里的 VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY 优先，方便换机器或多端共用一套密钥
  const envPublic = (process.env.VAPID_PUBLIC_KEY ?? '').trim()
  const envPrivate = (process.env.VAPID_PRIVATE_KEY ?? '').trim()
  if (envPublic && envPrivate) {
    keys = { publicKey: envPublic, privateKey: envPrivate }
    return keys
  }
  try {
    if (existsSync(KEY_FILE)) {
      const raw = JSON.parse(readFileSync(KEY_FILE, 'utf8')) as VapidKeys
      if (raw.publicKey && raw.privateKey) {
        keys = raw
        return keys
      }
    }
    const generated = webpush.generateVAPIDKeys()
    keys = { publicKey: generated.publicKey, privateKey: generated.privateKey }
    writePrivate(KEY_FILE, JSON.stringify(keys, null, 2))
    console.log('[push] 已生成 VAPID 密钥：data/vapid.json')
    return keys
  } catch (e) {
    console.error('[push] VAPID 密钥准备失败：', e instanceof Error ? e.message : e)
    return null
  }
}

export function initPush() {
  const k = loadKeys()
  if (!k) return
  webpush.setVapidDetails(resolveSubject(), k.publicKey, k.privateKey)
  ready = true
  console.log(`[push] Web Push 就绪（subject ${resolveSubject()}），已有 ${pushSubs().length} 个订阅`)
}

export function vapidPublicKey(): string | null {
  return ready ? loadKeys()?.publicKey ?? null : null
}

export function subscribe(sub: PushSubscriptionJson): number {
  return addPushSub(sub)
}

export function unsubscribe(endpoint: string): number {
  return removePushSub(endpoint)
}

async function send(sub: PushSubscriptionJson, payload: string) {
  await webpush.sendNotification(
    { endpoint: sub.endpoint, keys: sub.keys } as never,
    payload,
    { TTL: 12 * 3600 },
  )
}

export interface NotifyPayload {
  title?: string
  body: string
  tag?: string
  url?: string
}

/** 给所有订阅设备发一条任意内容的通知，返回成功的设备数 */
export async function notify(payload: NotifyPayload): Promise<number> {
  if (!ready) return 0
  const subs = pushSubs()
  if (!subs.length) return 0
  const body = JSON.stringify({
    title: payload.title ?? 'TA',
    body: payload.body,
    tag: payload.tag ?? 'pulse',
    url: payload.url ?? '/',
  })
  let ok = 0
  for (const sub of subs) {
    try {
      await send(sub, body)
      ok += 1
    } catch (e) {
      const status = (e as { statusCode?: number })?.statusCode
      const body = String((e as { body?: unknown })?.body ?? '')
      console.error(`[push] 发送失败 ${status ?? ''}`, body || (e instanceof Error ? e.message : e))
      // 只有 404/410 才是订阅真的失效。403 BadJwtToken 是服务端自己的 VAPID 配置问题
      // （subject 里带了 localhost 就会被 Apple 拒），订阅本身没毛病，删了反而把好设备弄丢。
      if (status === 403 && body.includes('BadJwtToken')) {
        console.warn('[push] Apple 拒绝了 VAPID 令牌，检查 VAPID_SUBJECT（不能用 localhost / .test 等保留域名）与 data/vapid.json 密钥是否成对；订阅已保留')
        continue
      }
      if (status === 404 || status === 410) {
        removePushSub(sub.endpoint)
      }
    }
  }
  return ok
}

/** 把一条待投递消息推给所有订阅者 */
export async function pushPending(msg: PendingMessage) {
  const ok = await notify({ body: msg.content, tag: msg.id, url: '/?open=chat' })
  if (ok) {
    markPushed(msg.id)
    console.log(`[push] 已推送 ${ok} 台设备：${msg.content.slice(0, 30)}`)
  }
}
