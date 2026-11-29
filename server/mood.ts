/** 服务端心情：和 src/data/character.ts 的档位保持一致，另外考虑「多久没联系了」。 */

export const MOODS = ['平静', '开心', '害羞', '担心', '有点生气', '黏人'] as const

export function moodForScore(score: number, idleMs = 0): string {
  // 晾太久，好感度再高也会转成担心/生气
  const hours = idleMs / 3_600_000
  if (hours > 72 && score < 70) return '有点生气'
  if (hours > 36 && score < 85) return '担心'
  if (score >= 85) return '黏人'
  if (score >= 70) return '开心'
  if (score >= 55) return '害羞'
  if (score >= 40) return '平静'
  if (score >= 25) return '担心'
  return '有点生气'
}
