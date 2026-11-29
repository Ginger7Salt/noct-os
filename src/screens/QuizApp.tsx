import { useCallback, useEffect, useState } from 'react'
import { getQuiz, quizAnswer, quizGiveup, startQuiz } from '../lib/api'
import type { QuizGameItem, QuizView } from '../lib/api'
import { AppBackButton } from '../components/AppBackButton'
import { onEvent } from '../lib/events'

interface Props {
  onBack: () => void
}

interface Feedback {
  qIndex: number
  choice: number
  correct: boolean
}

/** 他写评论的预告：一小时内给分钟数，更远就说“忙完” */
function waitText(commentAt: number | null): string {
  if (commentAt == null) return '他在想怎么评价你…'
  const mins = Math.max(0, Math.round((commentAt - Date.now()) / 60_000))
  if (mins <= 60) return `他在想怎么评价你，大约 ${Math.max(1, mins)} 分钟后发过来`
  return '他在忙，忙完会来吐槽你'
}

function resultText(g: QuizGameItem): string {
  const score = `${g.score}/${g.total}`
  switch (g.result) {
    case 'win':
      return `${score}，他出的题快被你答完了`
    case 'draw':
      return `${score}，一半一半，他不太服`
    case 'lose':
      return `${score}，他损你的素材有了`
    default:
      return '这局你走了，他记着呢'
  }
}

/**
 * 了解度问答：他从关于她的真实记录里出题，她答，服务端判分。
 * 答完他不立刻说话 —— 评论挂他的作息送过来（同五子棋的节奏），
 * 所以 waiting 状态要轮询，收到评论后推通知。
 */
export function QuizApp({ onBack }: Props) {
  const [view, setView] = useState<QuizView | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)

  const apply = useCallback((v: QuizView) => {
    setView(v)
    setError('')
  }, [])

  const refresh = useCallback(() => {
    getQuiz()
      .then(apply)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : '加载失败'))
  }, [apply])

  useEffect(() => {
    refresh()
  }, [refresh])

  // 等他评论：服务端写完会推 'quiz'，这里只管去取；回到前台补一次
  const waiting = view?.game?.status === 'waiting'
  useEffect(() => {
    if (!waiting) return
    const off = onEvent('quiz', refresh)
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      off()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [waiting, refresh])

  const run = useCallback(
    async (fn: () => Promise<QuizView>) => {
      setBusy(true)
      try {
        apply(await fn())
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : '操作失败')
      } finally {
        setBusy(false)
      }
    },
    [apply],
  )

  const answer = useCallback(
    async (qIndex: number, choice: number) => {
      setBusy(true)
      try {
        const v = await quizAnswer(qIndex, choice)
        const just = v.game?.answers.find((a) => a.qIndex === qIndex)
        if (just) setFeedback({ qIndex: just.qIndex, choice: just.choice, correct: just.correct })
        apply(v)
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : '操作失败')
      } finally {
        setBusy(false)
      }
    },
    [apply],
  )

  const game = view?.game ?? null
  // 刚答完一题：即使服务端已切到 waiting（最后一题），也先把这题的对错展示完
  const fb =
    feedback && game?.answers.some((a) => a.qIndex === feedback.qIndex) ? feedback : null

  let body: React.ReactNode
  if (!game) {
    body = (
      <div className="quiz-intro">
        <p>
          他翻一遍关于你的记录，出几道考你的题：你的喜好、你说过的事、你们的约定。
          答不上来会被他笑，答得太好他反而得意。
        </p>
        <button type="button" className="gomoku-btn gomoku-btn--primary" disabled={busy} onClick={() => void run(startQuiz)}>
          {busy ? '他在翻笔记出题…' : '开始'}
        </button>
      </div>
    )
  } else if (game.status === 'playing' || (fb && game.status !== 'quit')) {
    const qIndex = fb ? fb.qIndex : game.current
    const q = game.questions[qIndex]
    body = (
      <div className="quiz-round">
        <div className="quiz-progress">
          第 {qIndex + 1} / {game.total} 题
        </div>
        <div className="quiz-question">{q.prompt}</div>
        <div className="quiz-options">
          {q.options.map((opt, i) => {
            let cls = 'quiz-option'
            if (fb) {
              if (i === fb.choice) cls += fb.correct ? ' quiz-option--right' : ' quiz-option--wrong'
            }
            return (
              <button
                key={i}
                type="button"
                className={cls}
                disabled={busy || !!fb}
                onClick={() => void answer(qIndex, i)}
              >
                {opt}
              </button>
            )
          })}
        </div>
        {fb ? (
          <div className={`quiz-feedback${fb.correct ? ' quiz-feedback--right' : ''}`}>
            {fb.correct ? '答对了。他挑了挑眉。' : '答错了。他记下了。'}
          </div>
        ) : null}
        <div className="quiz-actions">
          {fb ? (
            <button
              type="button"
              className="gomoku-btn gomoku-btn--primary"
              onClick={() => setFeedback(null)}
            >
              {game.current >= game.total ? '看结果' : '下一题'}
            </button>
          ) : (
            <button type="button" className="gomoku-btn" disabled={busy} onClick={() => void run(quizGiveup)}>
              不答了
            </button>
          )}
        </div>
      </div>
    )
  } else if (game.status === 'waiting') {
    body = (
      <div className="quiz-result">
        <div className="quiz-score">{game.score} / {game.total}</div>
        <p className="quiz-waiting">{waitText(game.commentAt)}</p>
      </div>
    )
  } else {
    body = (
      <div className="quiz-result">
        <div className="quiz-score">{game.score} / {game.total}</div>
        <div className="quiz-result-line">{resultText(game)}</div>
        {game.comment ? <div className="quiz-comment">{game.comment}</div> : null}
        <div className="quiz-actions">
          <button type="button" className="gomoku-btn gomoku-btn--primary" disabled={busy} onClick={() => void run(startQuiz)}>
            再来一轮
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="app-body quiz-app">
      <div className="app-toolbar">
        <AppBackButton onBack={onBack} />
        <span className="app-toolbar-title">了解度问答</span>
        <span className="app-toolbar-leading" />
      </div>
      {body}
      {error ? <div className="gomoku-error">{error}</div> : null}
    </div>
  )
}
