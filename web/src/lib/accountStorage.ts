export const DISCORD_IMPORT_GUILD_ID = '1380075940285124724'
export const DISCORD_IMPORT_CHANNEL_ID = '1478612237869519021'

const LEGACY_DISCORD_IMPORT_QUEUE_STORAGE_KEY =
  `aibar.discord-import.${DISCORD_IMPORT_GUILD_ID}.${DISCORD_IMPORT_CHANNEL_ID}.v1`
const LEGACY_BOT_TOKEN_PREFIX = 'aibar-telegram-bot-admin-token'

function resolveStorage(storage: Storage | null | undefined): Storage | null {
  if (storage !== undefined) return storage
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

export function getChatDraftKey(handle: string, avatar: string): string {
  const account = encodeURIComponent(handle.trim() || 'anonymous')
  return `aibar.chat-draft.${account}.${encodeURIComponent(avatar)}`
}

export function getDiscordImportQueueStorageKey(handle: string): string {
  const account = encodeURIComponent(handle.trim() || 'anonymous')
  return `${LEGACY_DISCORD_IMPORT_QUEUE_STORAGE_KEY}.${account}`
}

export function clearLegacyDiscordImportQueue(storage?: Storage | null): boolean {
  const target = resolveStorage(storage)
  if (!target) return false
  try {
    target.removeItem(LEGACY_DISCORD_IMPORT_QUEUE_STORAGE_KEY)
    target.removeItem(LEGACY_BOT_TOKEN_PREFIX)
    return true
  } catch {
    return false
  }
}
