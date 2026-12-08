export function telegramChatTarget(avatar: unknown, chat: unknown, expectedAccount: string, currentAccount: string) {
  if (!expectedAccount || expectedAccount !== currentAccount || typeof avatar !== 'string' || !avatar) return null
  return {
    path: `/chat/${encodeURIComponent(avatar)}`,
    query: typeof chat === 'string' && chat ? { chat: chat.replace(/\.jsonl$/i, '') } : {},
  }
}
