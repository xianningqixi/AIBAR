import type { Character } from '@/api/types'

function lastChat(character: Character): number {
  const value = character.date_last_chat
  return typeof value === 'number' ? value : Date.parse(value || '') || 0
}

/** Merge only verified identical card bodies in browse; keep every file in the store. */
export function uniqueBrowseCharacters(characters: Character[]): Character[] {
  const groups = new Map<string, Character[]>()
  for (const character of characters) {
    const key = character.content_hash ? `hash:${character.content_hash}` : `avatar:${character.avatar}`
    const group = groups.get(key) || []
    group.push(character)
    groups.set(key, group)
  }
  return [...groups.values()].map(group => {
    if (group.length === 1) return group[0]
    const ordered = [...group].sort((a, b) =>
      Number(b.fav === 'true') - Number(a.fav === 'true')
      || lastChat(b) - lastChat(a)
      || Number(b.chat_size || 0) - Number(a.chat_size || 0)
      || a.avatar.localeCompare(b.avatar),
    )
    return {
      ...ordered[0],
      chat_size: group.reduce((total, card) => total + Number(card.chat_size || 0), 0),
      date_last_chat: Math.max(...group.map(lastChat)),
    }
  })
}
