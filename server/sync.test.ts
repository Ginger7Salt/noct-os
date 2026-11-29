import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 镜像 store 的两条关键语义：
// 1) mergeSyncDoc 只覆盖请求带上来的块（客户端没写过的块不能拿默认值盖掉服务端）
// 2) clearSyncDoc 之后各块都空掉，但 rev 继续递增，方便排查是谁把数据清了
const sandbox = mkdtempSync(join(tmpdir(), 'noct-os-sync-'))
process.chdir(sandbox)

// 用模板字符串 import（和 memo.test.ts 一样），避免 tsc 把带 query 的路径当模块解析
const mod = await import(`./sync.ts?case=${'merge'}`)

test('mergeSyncDoc 只覆盖带上来的块', () => {
  mod.mergeSyncDoc({ chat: { messages: [{ id: 1 }] } })
  const afterChat = mod.getSyncDoc()
  assert.equal(afterChat.rev, 1)
  assert.ok(afterChat.updatedAt > 0)
  assert.deepEqual((afterChat.chat as { messages: unknown[] }).messages, [{ id: 1 }])
  assert.equal(afterChat.os, undefined)

  mod.mergeSyncDoc({ os: { photos: ['a'] } })
  const after = mod.getSyncDoc()
  assert.equal(after.rev, 2)
  assert.deepEqual((after.os as { photos: unknown[] }).photos, ['a'])
  // 上一次写的 chat 不该被这次推送抹掉
  assert.deepEqual((after.chat as { messages: unknown[] }).messages, [{ id: 1 }])
})

test('mergeSyncDoc 忽略未知字段', () => {
  mod.mergeSyncDoc({ chat: { messages: [] }, nope: 1 } as Record<string, unknown>)
  assert.equal('nope' in mod.getSyncDoc(), false)
})

test('聊天快照合并两端新增消息、按 ID 去重并保留撤回', () => {
  mod.clearSyncDoc()
  mod.mergeSyncDoc({
    chat: {
      lastActiveAt: 10,
      messages: [
        { id: 'shared', role: 'user', content: '原文', createdAt: 1 },
        { id: 'recalled', role: 'assistant', content: '旧消息', createdAt: 2 },
      ],
    },
  })

  mod.mergeSyncDoc({
    chat: {
      lastActiveAt: 20,
      messages: [
        { id: 'shared', role: 'user', content: '原文', createdAt: 1 },
        { id: 'phone', role: 'user', content: '手机消息', createdAt: 3 },
        {
          id: 'recall-action',
          role: 'assistant',
          content: '已撤回',
          createdAt: 4,
          actions: [
            {
              id: 'recall',
              kind: 'recall',
              applied: true,
              payload: { id: 'recalled' },
            },
          ],
        },
      ],
    },
  })

  const chat = mod.getSyncDoc().chat as { messages: { id: string }[]; lastActiveAt: number }
  assert.deepEqual(chat.messages.map((message) => message.id), ['shared', 'phone', 'recall-action'])
  assert.equal(chat.lastActiveAt, 20)
})

test('clearSyncDoc 清空各块但保留 rev 递增', () => {
  const before = mod.getSyncDoc().rev
  const cleared = mod.clearSyncDoc()
  assert.equal(cleared.rev, before + 1)
  for (const key of mod.SYNC_SECTIONS) assert.equal(cleared[key], undefined)
  assert.equal(mod.getSyncDoc().chat, undefined)
})

test('replaceSyncDoc 整包覆盖，不按消息 ID 合并', () => {
  mod.clearSyncDoc()
  mod.mergeSyncDoc({
    chat: { messages: [{ id: 'old', role: 'user', content: '旧', createdAt: 1 }] },
    os: { photos: ['旧照片'] },
  })
  const before = mod.getSyncDoc().rev

  const replaced = mod.replaceSyncDoc({
    chat: { messages: [{ id: 'new', role: 'user', content: '新', createdAt: 2 }] },
    reader: { fontSize: 20 },
    nope: 1,
  })

  const chat = replaced.chat as { messages: { id: string }[] }
  assert.deepEqual(chat.messages.map((message) => message.id), ['new'])
  // 没带上来的块跟着清掉，而不是保留旧值
  assert.equal(replaced.os, undefined)
  assert.deepEqual(replaced.reader, { fontSize: 20 })
  assert.equal('nope' in replaced, false)
  assert.equal(replaced.rev, before + 1)
})
