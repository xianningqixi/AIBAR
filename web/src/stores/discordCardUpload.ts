import { defineStore } from 'pinia'
import { ref, shallowRef, watch } from 'vue'
import { importCharacter } from '@/api/characters'
import { publishDiscordCommunityWork, type DiscordCommunitySource } from '@/api/community'
import { getApiErrorMessage } from '@/api/client'
import { isCardFile } from '@/lib/cardFiles'
import { useSessionStore } from '@/stores/session'

/** 溯源下载可能使用外部文件托管；上传文件仍走服务端解析、哈希去重及公开发布。 */
export const useDiscordCardUploadStore = defineStore('discordCardUpload', () => {
  const session = useSessionStore()
  const file = shallowRef<File | null>(null)
  const busy = ref(false)
  const error = ref('')
  const workId = ref('')
  const status = ref<'' | 'published' | 'duplicate'>('')
  let stagedAvatar = ''
  let stagedReused = false
  let sequence = 0

  function reset() {
    sequence += 1
    file.value = null
    busy.value = false
    error.value = ''
    workId.value = ''
    status.value = ''
    stagedAvatar = ''
    stagedReused = false
  }

  watch(() => [session.user?.handle, session.sessionEpoch], reset, { flush: 'sync' })

  function selectFile(next: File | null) {
    if (busy.value) return
    reset()
    if (!next) return
    if (!isCardFile(next)) {
      error.value = '请选择 PNG / JSON / CHARX / BYAF / YAML 角色卡文件'
    } else if (!next.size || next.size > 64 * 1024 * 1024) {
      error.value = '角色卡文件不能为空，且不能超过 64 MB'
    } else {
      file.value = next
    }
  }

  async function publish(source: DiscordCommunitySource) {
    if (busy.value || !file.value || !session.isAdmin) return
    const requestId = ++sequence
    const current = () => requestId === sequence
    const sourceSnapshot = { ...source, tags: [...source.tags] }
    busy.value = true
    error.value = ''
    workId.value = ''
    status.value = ''
    try {
      if (!stagedAvatar) {
        const imported = await importCharacter(file.value)
        if (!current()) return
        if (imported.error || !imported.file_name) throw new Error('未能解析出有效角色卡')
        stagedAvatar = `${imported.file_name}.png`
        stagedReused = Boolean(imported.reused || imported.deduped)
      }
      const result = await publishDiscordCommunityWork({
        sourceId: stagedAvatar,
        source: sourceSnapshot,
        cleanupStagedSource: !stagedReused,
      })
      if (!current()) return
      if (!['published', 'duplicate'].includes(result.status) || !result.work?.id) {
        throw new Error('服务器未返回公共作品，尚未完成发布')
      }
      workId.value = result.work.id
      status.value = result.status
      file.value = null
      stagedAvatar = ''
      stagedReused = false
    } catch (e: unknown) {
      if (current()) error.value = `发布失败：${getApiErrorMessage(e)}`
    } finally {
      if (current()) busy.value = false
    }
  }

  return { file, busy, error, workId, status, selectFile, publish, reset }
})
