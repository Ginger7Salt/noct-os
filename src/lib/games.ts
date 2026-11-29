import type { GameAppId } from './types'

/** 游戏文件夹的成员清单；加新游戏只改这里 */
export const GAME_META: {
  id: GameAppId
  label: string
  desc: string
  /** 文件夹图标的主色（取自各自游戏界面的配色） */
  tint: string
}[] = [
  { id: 'gomoku', label: '五子棋', desc: '和他异步下一盘，他醒来才落子。', tint: '#d9a95f' },
  { id: 'quiz', label: '了解度问答', desc: '他出题考你——题目全是你自己说过的话。', tint: '#34c759' },
  { id: 'ludo', label: '飞行棋', desc: '骰子他掷，飞机你开，一局可以摆好几天。', tint: '#6d5893' },
  { id: 'battleship', label: '海战棋', desc: '一轮四发炮弹，他睡醒了才回击。', tint: '#4a90b8' },
  { id: 'roleplay', label: 'AU短篇', desc: '抽取世界、关系和类型，和他演完一段短篇。', tint: '#b58bd7' },
]
