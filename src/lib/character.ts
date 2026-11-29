import type { Character } from '../lib/types'

/**
 * 空角色：项目不内置任何角色，名字/人设/风格全部由用户自己设定。
 * 首次打开时用它占位，用户填完之前不会发起聊天（服务端要求 persona 非空）。
 */
export const EMPTY_CHARACTER: Character = {
  id: '',
  name: '',
  avatar: '',
  accent: '#ff7aa8',
  persona: '',
  style: '',
}

/** 角色是否已经设定好（至少要有名字和人设） */
export function isCharacterReady(character: Character): boolean {
  return character.name.trim().length > 0 && character.persona.trim().length > 0
}

export const MOODS = ['平静', '开心', '害羞', '担心', '有点生气', '黏人'] as const

export function moodForScore(score: number): string {
  if (score >= 85) return '黏人'
  if (score >= 70) return '开心'
  if (score >= 55) return '害羞'
  if (score >= 40) return '平静'
  if (score >= 25) return '担心'
  return '有点生气'
}
