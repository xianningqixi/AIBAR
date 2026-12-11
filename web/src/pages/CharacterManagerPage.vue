<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useCharactersStore } from '@/stores/characters'
import { useRecentChatsStore } from '@/stores/recentChats'
import { useChatFilesStore } from '@/stores/chatFiles'
import { useStoriesStore } from '@/stores/stories'
import { useUiStore } from '@/stores/ui'
import {
  createCharacter,
  deduplicateCharacters,
  deleteCharacter,
  editCharacterAvatar,
  exportCharacter,
  importCharacter,
  mergeAttributes,
} from '@/api/characters'
import type { Character } from '@/api/types'
import { getApiErrorMessage } from '@/api/client'
import { parseTags } from '@/lib/format'
import { zhCollator } from '@/lib/browseCharacters'
import { CARD_FILE_ACCEPT, isCardFile } from '@/lib/cardFiles'
import { mapLimit } from '@/lib/mapLimit'
import { confirmDialog, promptDialog } from '@/composables/useDialog'
import { useStCompatibilityGate } from '@/composables/useStCompatibilityGate'
import LibrarySubNav from '@/components/layout/LibrarySubNav.vue'
import StCompatibilityDialog from '@/components/chat/StCompatibilityDialog.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppCard from '@/components/ui/AppCard.vue'
import AppCheckbox from '@/components/ui/AppCheckbox.vue'
import AppSelect from '@/components/ui/AppSelect.vue'
import AppPageHeader from '@/components/ui/AppPageHeader.vue'
import AppEmpty from '@/components/ui/AppEmpty.vue'
import AppSpinner from '@/components/ui/AppSpinner.vue'
import SearchInput from '@/components/ui/SearchInput.vue'

type ManagerFilter = 'all' | 'favorites' | 'duplicates' | 'noChat'
type ManagerSort = 'imported' | 'recentChat' | 'name' | 'size'

const router = useRouter()
const route = useRoute()
const chars = useCharactersStore()
chars.hydrateFromCache()
const ui = useUiStore()

const filter = ref(typeof route.query.q === 'string' ? route.query.q : '')
const debouncedFilter = ref(filter.value)
let filterDebounceTimer: ReturnType<typeof setTimeout> | null = null

const activeFilter = ref<ManagerFilter>('all')
const sortBy = ref<ManagerSort>('imported')
const PAGE_BATCH = 60
const visibleLimit = ref(PAGE_BATCH)
const brokenAvatars = ref<Record<string, boolean>>({})
const selectedAvatars = ref<string[]>([])
const batchDeleting = ref(false)
const deduplicating = ref(false)
const compatGate = useStCompatibilityGate()

watch(filter, (next) => {
  visibleLimit.value = PAGE_BATCH
  if (filterDebounceTimer) clearTimeout(filterDebounceTimer)
  if (!next.trim()) {
    debouncedFilter.value = ''
    return
  }
  filterDebounceTimer = setTimeout(() => {
    debouncedFilter.value = next
  }, 150)
})

watch([activeFilter, sortBy], () => {
  visibleLimit.value = PAGE_BATCH
})

function toMs(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function formatBytes(bytes?: number): string {
  const n = Number(bytes || 0)
  if (n <= 0) return '0 B'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(2)} MB`
}

function formatChatFootprint(bytes?: number): string {
  const n = Number(bytes || 0)
  if (n <= 0) return '尚无对话'
  return `已对话 · ${formatBytes(n)}`
}

function cleanCardPreview(c: Character): string {
  const raw = c.browse_summary || c.creator_notes || c.data?.creator_notes || c.scenario || c.data?.scenario || c.description || c.data?.description || ''
  const stripped = String(raw).replace(/<START>[\s\S]*$/i, '').replace(/\s+/g, ' ').trim()
  return stripped || '暂无角色简介'
}

// 行内溢出菜单：一次只展开一行，按 avatar 记录
const openMenu = ref('')

function toggleMenu(avatar: string) {
  openMenu.value = openMenu.value === avatar ? '' : avatar
}

function runMenuAction(action: () => void) {
  openMenu.value = ''
  action()
}

function onMenuKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') openMenu.value = ''
}

const favoriteCount = computed(() => chars.characters.filter((c) => c.fav === 'true').length)
const noChatCount = computed(() => chars.characters.filter((c) => Number(c.chat_size || 0) <= 0).length)

const duplicateInfo = computed(() => {
  const groups = new Map<string, Character[]>()
  for (const c of chars.characters) {
    if (!c.content_hash) continue
    const list = groups.get(c.content_hash) || []
    list.push(c)
    groups.set(c.content_hash, list)
  }
  const duplicateAvatars = new Set<string>()
  const redundantAvatars = new Set<string>()
  let duplicateGroupCount = 0
  let redundantCount = 0

  for (const group of groups.values()) {
    if (group.length < 2) continue
    duplicateGroupCount += 1
    redundantCount += group.length - 1
    const ordered = [...group].sort((a, b) => (
      Number(b.fav === 'true') - Number(a.fav === 'true')
      || toMs(b.date_last_chat) - toMs(a.date_last_chat)
      || Number(b.chat_size || 0) - Number(a.chat_size || 0)
      || zhCollator.compare(a.avatar, b.avatar)
    ))
    ordered.forEach((card, idx) => {
      duplicateAvatars.add(card.avatar)
      if (idx > 0) redundantAvatars.add(card.avatar)
    })
  }

  return {
    duplicateGroupCount,
    redundantCount,
    duplicateAvatars,
    redundantAvatars,
  }
})

const filtered = computed(() => {
  let list = chars.characters

  if (activeFilter.value === 'favorites') {
    list = list.filter((c) => c.fav === 'true')
  } else if (activeFilter.value === 'duplicates') {
    list = list.filter((c) => duplicateInfo.value.duplicateAvatars.has(c.avatar))
  } else if (activeFilter.value === 'noChat') {
    list = list.filter((c) => Number(c.chat_size || 0) <= 0)
  }

  const q = debouncedFilter.value.trim().toLowerCase()
  if (q) {
    list = list.filter((c) => {
      const tags = c.tags?.length ? c.tags : c.data?.tags || []
      const fields = [
        c.name,
        c.avatar,
        c.browse_summary,
        c.creator_notes,
        c.data?.creator_notes,
        c.scenario,
        c.data?.scenario,
        c.description,
        c.data?.description,
        c.data?.creator,
      ]
      return (
        fields.some((f) => (f || '').toLowerCase().includes(q))
        || tags.some((t) => String(t).toLowerCase().includes(q))
      )
    })
  }

  const sorted = [...list]
  if (sortBy.value === 'name') {
    sorted.sort((a, b) => zhCollator.compare(a.name, b.name))
  } else if (sortBy.value === 'recentChat') {
    sorted.sort((a, b) => toMs(b.date_last_chat) - toMs(a.date_last_chat) || zhCollator.compare(a.name, b.name))
  } else if (sortBy.value === 'size') {
    sorted.sort((a, b) => (
      (Number(b.data_size || 0) + Number(b.chat_size || 0))
      - (Number(a.data_size || 0) + Number(a.chat_size || 0))
      || zhCollator.compare(a.name, b.name)
    ))
  } else {
    sorted.sort((a, b) => (
      toMs(b.date_added || b.create_date) - toMs(a.date_added || a.create_date)
      || zhCollator.compare(a.name, b.name)
    ))
  }

  return sorted
})

const visibleCharacters = computed(() => filtered.value.slice(0, visibleLimit.value))

const selectedSet = computed(() => new Set(selectedAvatars.value))
const allVisibleSelected = computed(() => (
  visibleCharacters.value.length > 0
  && visibleCharacters.value.every((c) => selectedSet.value.has(c.avatar))
))

function toggleSelectAvatar(avatar: string, checked: boolean) {
  if (checked) {
    if (!selectedSet.value.has(avatar)) {
      selectedAvatars.value = [...selectedAvatars.value, avatar]
    }
  } else {
    selectedAvatars.value = selectedAvatars.value.filter((item) => item !== avatar)
  }
}

function toggleSelectAllVisible() {
  if (allVisibleSelected.value) {
    const visibleIds = new Set(visibleCharacters.value.map((c) => c.avatar))
    selectedAvatars.value = selectedAvatars.value.filter((av) => !visibleIds.has(av))
  } else {
    const merged = new Set(selectedAvatars.value)
    for (const c of visibleCharacters.value) merged.add(c.avatar)
    selectedAvatars.value = [...merged]
  }
}

async function batchDeleteSelected() {
  const targets = [...selectedAvatars.value]
  if (!targets.length || batchDeleting.value) return
  const ok = await confirmDialog({
    title: '批量删除角色',
    message: `确定永久删除选中的 ${targets.length} 张角色卡及其关联对话存档吗？此操作无法撤销。`,
    danger: true,
    confirmText: `删除 ${targets.length} 张角色卡`,
  })
  if (!ok) return

  batchDeleting.value = true
  try {
    const results = await mapLimit(targets, 4, (av) => deleteCharacter(av))
    const succeeded: string[] = []
    let failedCount = 0
    results.forEach((res, idx) => {
      if (res.ok) succeeded.push(targets[idx])
      else failedCount += 1
    })

    if (succeeded.length) {
      chars.removeCharactersLocally(succeeded)
      const removedSet = new Set(succeeded)
      selectedAvatars.value = selectedAvatars.value.filter((av) => !removedSet.has(av))
      useRecentChatsStore().reset()
      useChatFilesStore().reset()
      useStoriesStore().invalidate()
      ui.addToast(`已删除 ${succeeded.length} 张角色卡`, 'success')
    }
    if (failedCount > 0) {
      ui.addToast(`有 ${failedCount} 张角色卡删除失败，请重试`, 'warning')
    }
  } finally {
    batchDeleting.value = false
  }
}

async function handleMergeDuplicates() {
  if (deduplicating.value) return
  deduplicating.value = true
  try {
    const preview = await deduplicateCharacters(true)
    if (!preview.redundantFiles) {
      ui.addToast('未检测到需要合并的重复角色卡', 'info')
      return
    }
    const mb = (preview.reclaimedBytes / (1024 * 1024)).toFixed(2)
    const confirmed = await confirmDialog({
      title: '合并重复角色卡副本',
      message: `检测到 ${preview.duplicateGroups} 组共 ${preview.redundantFiles} 份重复角色卡（可释放 ${mb} MB），所有历史对话存档将无损合并到主卡，是否立即合并？`,
      confirmText: '立即无损合并',
    })
    if (!confirmed) return

    const result = await deduplicateCharacters(false)
    selectedAvatars.value = []
    if (activeFilter.value === 'duplicates') activeFilter.value = 'all'
    useRecentChatsStore().reset()
    useChatFilesStore().reset()
    useStoriesStore().invalidate()
    await chars.load(true)
    const reclaimedMb = (result.reclaimedBytes / (1024 * 1024)).toFixed(2)
    ui.addToast(
      `已合并 ${result.redundantFiles} 份重复副本，无损迁移 ${result.migratedChats} 段对话，释放 ${reclaimedMb} MB`,
      'success',
      5000,
    )
  } catch (e: unknown) {
    ui.addToast(`合并重复副本失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    deduplicating.value = false
  }
}

async function removeCharacter(avatar: string, name: string) {
  if (!await confirmDialog({ title: '删除角色', message: `删除角色「${name}」及其聊天记录？`, danger: true, confirmText: '删除' })) return
  try {
    await deleteCharacter(avatar)
    chars.removeCharactersLocally([avatar])
    selectedAvatars.value = selectedAvatars.value.filter((av) => av !== avatar)
    useRecentChatsStore().reset()
    useChatFilesStore().reset()
    useStoriesStore().invalidate()
    ui.addToast('角色已删除', 'success')
  } catch (e: unknown) {
    ui.addToast(`删除失败：${getApiErrorMessage(e)}`, 'error')
  }
}

async function exportCard(avatar: string, format: 'png' | 'json') {
  try {
    const blob = await exportCharacter(avatar, format)
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = avatar.replace(/\.png$/i, `.${format}`)
    link.click()
    URL.revokeObjectURL(url)
  } catch (e: unknown) {
    ui.addToast(`导出失败：${getApiErrorMessage(e)}`, 'error')
  }
}

const IMPORT_CONCURRENCY = 3
const importing = ref(false)
const importProgress = ref({ done: 0, total: 0 })

function importCards() {
  if (importing.value) return
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = CARD_FILE_ACCEPT
  input.multiple = true
  input.onchange = () => {
    const files = Array.from(input.files || [])
    if (files.length) void importFiles(files)
  }
  input.click()
}

async function importFiles(files: File[]) {
  if (importing.value) return
  const cardFiles = files.filter(isCardFile)
  const skipped = files.length - cardFiles.length
  if (skipped) ui.addToast(`已跳过 ${skipped} 个非角色卡文件（仅支持 PNG / JSON / YAML / CHARX / BYAF）`, 'warning')
  if (!cardFiles.length) return

  importing.value = true
  importProgress.value = { done: 0, total: cardFiles.length }
  try {
    const results = await mapLimit(
      cardFiles,
      IMPORT_CONCURRENCY,
      (file) => importCharacter(file),
      (done, total) => { importProgress.value = { done, total } },
    )
    const failures: Array<{ file: File; error: unknown }> = []
    results.forEach((result, index) => {
      if (!result.ok) failures.push({ file: cardFiles[index], error: result.error })
    })
    const succeeded = results.length - failures.length

    if (succeeded) ui.addToast(`已导入 ${succeeded} 张角色卡`, 'success')
    if (failures.length <= 5) {
      for (const failure of failures) {
        ui.addToast(`导入失败 ${failure.file.name}：${getApiErrorMessage(failure.error)}`, 'error', 6000)
      }
    } else {
      const names = failures.slice(0, 3).map((f) => f.file.name).join('、')
      ui.addToast(`导入失败 ${failures.length} 张（${names} 等）`, 'error', 8000)
    }

    if (succeeded) await chars.load(true)
  } finally {
    importing.value = false
  }
}

// 整页拖拽导入：拖入时高亮，松手即批量导入
const dragActive = ref(false)
let dragDepth = 0

function dragHasFiles(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types || []).includes('Files')
}

function onDragEnter(e: DragEvent) {
  if (!dragHasFiles(e)) return
  dragDepth += 1
  dragActive.value = true
}

function onDragOver(e: DragEvent) {
  if (dragHasFiles(e)) e.preventDefault()
}

function onDragLeave() {
  dragDepth = Math.max(0, dragDepth - 1)
  if (!dragDepth) dragActive.value = false
}

function onDrop(e: DragEvent) {
  if (!dragHasFiles(e)) return
  e.preventDefault()
  dragDepth = 0
  dragActive.value = false
  const files = Array.from(e.dataTransfer?.files || [])
  if (files.length) void importFiles(files)
}

async function duplicate(character: Character) {
  const newName = await promptDialog({ title: '副本角色名', defaultValue: `${character.name} 副本` })
  if (!newName?.trim()) return
  try {
    character = await chars.ensureFullCharacter(character.avatar)
    const trimmed = newName.trim()
    const next = {
      ch_name: trimmed,
      description: character.description || character.data?.description || '',
      personality: character.personality || character.data?.personality || '',
      scenario: character.scenario || character.data?.scenario || '',
      first_mes: character.data?.first_mes || '',
      mes_example: character.mes_example || character.data?.mes_example || '',
      creator_notes: character.data?.creator_notes || '',
      tags: (character.tags || character.data?.tags || []).join(', '),
      creator: character.data?.creator || '',
      character_version: character.data?.character_version || '',
      system_prompt: character.data?.system_prompt || '',
      post_history_instructions: character.data?.post_history_instructions || '',
      alternate_greetings: (character.data?.alternate_greetings || []),
      world: character.data?.world || character.data?.extensions?.world || '',
      json_data: character.json_data,
    }
    const createdAvatar = await createCharacter(next)
    if (typeof createdAvatar === 'string' && createdAvatar && character.avatar) {
      try {
        const pngBlob = await exportCharacter(character.avatar, 'png')
        const avatarFile = new File([pngBlob], character.avatar, { type: 'image/png' })
        await editCharacterAvatar(createdAvatar, avatarFile)
      } catch {
        // Best-effort avatar copy
      }
    }
    ui.addToast('已创建完整角色副本', 'success')
    await chars.load(true)
  } catch (e: unknown) {
    ui.addToast(`复制失败：${getApiErrorMessage(e)}`, 'error')
  }
}

async function quickTagEdit(character: Character) {
  const current = (character.tags || character.data?.tags || []).join(', ')
  const next = await promptDialog({ title: `编辑「${character.name}」的标签 (逗号分隔)`, defaultValue: current })
  if (next === null) return
  const arr = parseTags(next)
  try {
    await chars.updateTags(character, arr)
    ui.addToast('标签已更新', 'success')
  } catch (e: unknown) {
    ui.addToast(`保存失败：${getApiErrorMessage(e)}`, 'error')
  }
}

async function toggleFav(character: Character) {
  try {
    await chars.toggleFav(character)
  } catch (e: unknown) {
    ui.addToast(`收藏失败：${getApiErrorMessage(e)}`, 'error')
  }
}

async function setAsCurrent(character: Character) {
  try {
    const full = await chars.ensureFullCharacter(character.avatar)
    if (compatGate.gate(full, full.chat || '')) {
      return
    }
    await mergeAttributes(character.avatar, {})
    router.push(`/chat/${encodeURIComponent(character.avatar)}`)
  } catch (e: unknown) {
    ui.addToast(`打开聊天失败：${getApiErrorMessage(e)}`, 'error')
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onMenuKeydown)
  chars.hydrateFromCache()
  await chars.load()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onMenuKeydown)
  if (filterDebounceTimer) clearTimeout(filterDebounceTimer)
})
</script>

<template>
  <div
    class="min-h-[100dvh] bg-bg"
    @dragenter="onDragEnter"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <!-- 拖拽导入覆盖层：不拦截指针事件，避免 dragleave 抖动 -->
    <div
      v-if="dragActive"
      class="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-bg/80 backdrop-blur-sm"
    >
      <div class="rounded-2xl border-2 border-dashed border-brand-500/60 bg-surface px-10 py-8 text-center shadow-glow">
        <p class="text-2xl">🎴</p>
        <p class="mt-2 text-base font-semibold text-ink-primary">松手导入角色卡</p>
        <p class="mt-1 text-sm text-ink-muted">支持 PNG / JSON / YAML / CHARX / BYAF，相同卡体自动按哈希去重</p>
      </div>
    </div>

    <AppPageHeader title="角色库" :subtitle="`${chars.characters.length} 个私人角色`" back-to="/browse" mobile-only-back mobile-actions-below width="page">
      <template #actions>
        <AppButton
          v-if="duplicateInfo.duplicateGroupCount > 0"
          variant="gradient"
          size="sm"
          :loading="deduplicating"
          @click="handleMergeDuplicates"
        >
          合并重复副本 ({{ duplicateInfo.redundantCount }})
        </AppButton>
        <AppButton variant="secondary" size="sm" @click="router.push('/import/script')">链接搬运</AppButton>
        <AppButton variant="secondary" size="sm" :disabled="importing" @click="importCards">
          {{ importing ? `导入 ${importProgress.done}/${importProgress.total}` : '本地导入' }}
        </AppButton>
        <AppButton variant="secondary" size="sm" @click="router.push('/hub')">去社区找卡</AppButton>
        <AppButton variant="gradient" size="sm" @click="router.push('/character/new')">+ 新建</AppButton>
      </template>
    </AppPageHeader>

    <LibrarySubNav />

    <main class="page-shell space-y-5 animate-fade-in-up">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-x-6 gap-y-1">
          <span class="text-sm text-ink-secondary">总数 <span class="ml-1 font-semibold tabular-nums text-ink-primary">{{ chars.characters.length }}</span></span>
          <span class="text-sm text-ink-secondary">收藏 <span class="ml-1 font-semibold tabular-nums text-accent-300">{{ favoriteCount }}</span></span>
          <span v-if="duplicateInfo.duplicateGroupCount > 0" class="text-sm text-warning-strong">
            重复组 <span class="ml-1 font-semibold tabular-nums">{{ duplicateInfo.duplicateGroupCount }}</span>（冗余 {{ duplicateInfo.redundantCount }} 份）
          </span>
        </div>

        <button
          type="button"
          class="inline-flex h-8 items-center rounded-lg border px-3 text-xs font-medium transition-colors"
          :class="ui.privacyBlur
            ? 'border-brand-500 bg-brand-500/15 text-brand-300'
            : 'border-border-subtle bg-surface text-ink-secondary hover:text-ink-primary'"
          :aria-pressed="ui.privacyBlur"
          @click="ui.togglePrivacyBlur()"
        >
          隐私模糊
        </button>
      </div>

      <!-- 搜索 + 筛选药丸 + 排序下拉 -->
      <div class="space-y-3">
        <div class="flex flex-wrap items-center gap-3">
          <div class="min-w-0 max-w-md flex-1">
            <SearchInput v-model="filter" placeholder="搜索名称 / 文件名 / 简介 / 作者说明 / 场景 / 作者 / 标签…" />
          </div>
          <AppSelect v-model="sortBy" class="w-36 shrink-0" aria-label="排序方式">
            <option value="imported">最近导入</option>
            <option value="recentChat">最近对话</option>
            <option value="name">名称</option>
            <option value="size">体积</option>
          </AppSelect>
          <p class="shrink-0 text-sm text-ink-muted">共 {{ filtered.length }} 个角色</p>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex flex-wrap items-center gap-2" role="group" aria-label="角色状态筛选">
            <button
              type="button"
              class="rounded-full px-3 py-1 text-xs font-medium ring-1 transition-colors"
              :class="activeFilter === 'all' ? 'bg-brand-500/15 text-brand-300 ring-brand-500/50' : 'bg-surface text-ink-secondary ring-border-subtle hover:text-ink-primary'"
              @click="activeFilter = 'all'"
            >
              全部 ({{ chars.characters.length }})
            </button>
            <button
              type="button"
              class="rounded-full px-3 py-1 text-xs font-medium ring-1 transition-colors"
              :class="activeFilter === 'favorites' ? 'bg-brand-500/15 text-brand-300 ring-brand-500/50' : 'bg-surface text-ink-secondary ring-border-subtle hover:text-ink-primary'"
              @click="activeFilter = 'favorites'"
            >
              已收藏 ({{ favoriteCount }})
            </button>
            <button
              type="button"
              class="rounded-full px-3 py-1 text-xs font-medium ring-1 transition-colors"
              :class="activeFilter === 'duplicates' ? 'bg-warning/20 text-warning-strong ring-warning/50' : 'bg-surface text-ink-secondary ring-border-subtle hover:text-ink-primary'"
              @click="activeFilter = 'duplicates'"
            >
              重复副本 ({{ duplicateInfo.redundantCount }})
            </button>
            <button
              type="button"
              class="rounded-full px-3 py-1 text-xs font-medium ring-1 transition-colors"
              :class="activeFilter === 'noChat' ? 'bg-brand-500/15 text-brand-300 ring-brand-500/50' : 'bg-surface text-ink-secondary ring-border-subtle hover:text-ink-primary'"
              @click="activeFilter = 'noChat'"
            >
              尚无对话 ({{ noChatCount }})
            </button>
          </div>

          <!-- 批量管理栏 -->
          <div v-if="visibleCharacters.length > 0" class="flex flex-wrap items-center gap-2">
            <AppButton size="sm" variant="ghost" @click="toggleSelectAllVisible">
              {{ allVisibleSelected ? '取消全选可见' : '全选当前可见' }}
            </AppButton>
            <AppButton
              v-if="selectedAvatars.length > 0"
              size="sm"
              variant="ghost"
              @click="selectedAvatars = []"
            >
              清空已选
            </AppButton>
            <AppButton
              v-if="selectedAvatars.length > 0"
              size="sm"
              variant="danger"
              :loading="batchDeleting"
              @click="batchDeleteSelected"
            >
              批量删除 ({{ selectedAvatars.length }})
            </AppButton>
          </div>
        </div>
      </div>

      <div v-if="chars.loading && chars.characters.length === 0" class="flex justify-center py-16">
        <AppSpinner size="lg" />
      </div>
      <AppEmpty
        v-else-if="chars.characters.length === 0"
        title="暂无角色"
        description="先从导入或新建开始，也可以把卡体文件直接拖进本页。"
      >
        <template #actions>
          <AppButton variant="secondary" size="sm" :disabled="importing" @click="importCards">
            {{ importing ? `导入 ${importProgress.done}/${importProgress.total}` : '导入角色' }}
          </AppButton>
          <AppButton variant="secondary" size="sm" @click="router.push('/hub')">社区导入</AppButton>
          <AppButton size="sm" @click="router.push('/character/new')">+ 新建角色</AppButton>
        </template>
      </AppEmpty>
      <AppEmpty
        v-else-if="filtered.length === 0"
        icon="search"
        title="没有匹配的角色"
        description="换个关键词或切换筛选条件试试。"
      />
      <AppCard v-else padding="none">
        <div
          v-for="(character, idx) in visibleCharacters"
          :key="character.avatar"
          style="content-visibility: auto; contain-intrinsic-size: 88px;"
          :class="[
            'group grid md:grid-cols-[1fr_auto] gap-3 px-4 py-3.5 items-center transition-colors hover:bg-ink-primary/[0.03]',
            idx !== 0 ? 'border-t border-border-subtle' : '',
            selectedSet.has(character.avatar) ? 'bg-brand-500/[0.04]' : '',
          ]"
        >
          <div class="flex items-center gap-3 min-w-0">
            <AppCheckbox
              :model-value="selectedSet.has(character.avatar)"
              :aria-label="`选择 ${character.name}`"
              @update:model-value="toggleSelectAvatar(character.avatar, $event)"
            />
            <img
              v-if="character.avatar && character.avatar !== 'none' && !brokenAvatars[character.avatar]"
              :src="`/thumbnail?type=avatar&file=${encodeURIComponent(character.avatar)}${character.content_hash ? `&v=${encodeURIComponent(character.content_hash.slice(0, 16))}` : ''}`"
              :alt="character.name"
              class="w-12 h-12 rounded-lg object-cover shrink-0 ring-1 ring-border-subtle group-hover:ring-brand-500/40 transition cursor-pointer"
              :class="ui.privacyBlur ? 'blur-md hover:blur-none group-hover:blur-none' : ''"
              loading="lazy"
              @error="brokenAvatars[character.avatar] = true"
              @click="router.push(`/character/${encodeURIComponent(character.avatar)}`)"
            />
            <div
              v-else
              class="w-12 h-12 rounded-lg bg-brand-soft ring-1 ring-border-subtle shrink-0 flex items-center justify-center text-sm font-semibold text-brand-300 cursor-pointer"
              @click="router.push(`/character/${encodeURIComponent(character.avatar)}`)"
            >
              {{ (character.name || '角').slice(0, 1) }}
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 flex-wrap">
                <h2 class="text-sm font-semibold text-ink-primary truncate">{{ character.name }}</h2>
                <button
                  type="button"
                  class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors"
                  :class="character.fav === 'true' ? 'text-accent-400 hover:text-accent-300' : 'text-ink-muted hover:text-ink-secondary hover:bg-ink-primary/5'"
                  :title="character.fav === 'true' ? '取消收藏' : '加入收藏'"
                  @click="toggleFav(character)"
                >
                  <span class="text-base">{{ character.fav === 'true' ? '★' : '☆' }}</span>
                </button>
                <span
                  v-if="duplicateInfo.redundantAvatars.has(character.avatar)"
                  class="rounded bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-warning-strong ring-1 ring-warning/25"
                >
                  重复副本
                </span>
                <span
                  v-else-if="duplicateInfo.duplicateAvatars.has(character.avatar)"
                  class="rounded bg-brand-500/15 px-1.5 py-0.5 text-[10px] font-medium text-brand-300"
                >
                  主卡（含重复）
                </span>
                <span class="text-[11px] text-ink-muted shrink-0">{{ formatChatFootprint(character.chat_size) }}</span>
                <span v-if="character.data_size" class="text-[11px] text-ink-muted shrink-0">· 卡体 {{ formatBytes(character.data_size) }}</span>
              </div>
              <p class="mt-0.5 text-xs text-ink-muted line-clamp-2 leading-relaxed">
                {{ cleanCardPreview(character) }}
              </p>
              <div v-if="(character.tags || character.data?.tags || []).length" class="mt-1.5 flex flex-wrap gap-1">
                <span
                  v-for="tag in (character.tags || character.data?.tags || []).slice(0, 6)"
                  :key="tag"
                  class="text-[11px] px-1.5 py-0.5 rounded bg-brand-500/10 text-brand-300"
                >{{ tag }}</span>
                <button
                  type="button"
                  class="text-[11px] px-1.5 py-0.5 rounded ring-1 ring-border-subtle text-ink-muted hover:text-ink-secondary"
                  @click="quickTagEdit(character)"
                >改标签</button>
              </div>
              <button
                v-else
                type="button"
                class="mt-1.5 text-[11px] text-ink-muted hover:text-ink-secondary"
                @click="quickTagEdit(character)"
              >+ 添加标签</button>
            </div>
          </div>
          <!-- 常用操作常驻，其余收进溢出菜单 -->
          <div class="relative flex shrink-0 items-center gap-1.5 text-xs">
            <AppButton size="sm" variant="secondary" @click="setAsCurrent(character)">开聊</AppButton>
            <AppButton size="sm" variant="ghost" @click="router.push(`/character/${encodeURIComponent(character.avatar)}`)">详情</AppButton>
            <AppButton size="sm" variant="ghost" @click="router.push(`/character/${encodeURIComponent(character.avatar)}/edit`)">编辑</AppButton>
            <button
              class="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-ink-primary/5 hover:text-ink-primary"
              :class="openMenu === character.avatar ? 'bg-ink-primary/5 text-ink-primary' : ''"
              aria-haspopup="menu"
              :aria-expanded="openMenu === character.avatar"
              aria-label="更多操作"
              @click="toggleMenu(character.avatar)"
            >
              <svg class="h-4 w-4" fill="currentColor" viewBox="0 0 24 24">
                <circle cx="12" cy="5" r="1.75" />
                <circle cx="12" cy="12" r="1.75" />
                <circle cx="12" cy="19" r="1.75" />
              </svg>
            </button>
            <template v-if="openMenu === character.avatar">
              <div class="fixed inset-0 z-30" @click="openMenu = ''" />
              <div
                role="menu"
                class="absolute right-0 top-full z-40 mt-1 w-36 max-h-64 overflow-y-auto overflow-x-hidden rounded-lg border border-border bg-surface-elevated py-1 shadow-elevated"
              >
                <button role="menuitem" class="row-menu-item" @click="runMenuAction(() => setAsCurrent(character))">设为当前</button>
                <button role="menuitem" class="row-menu-item" @click="runMenuAction(() => duplicate(character))">复制副本</button>
                <button role="menuitem" class="row-menu-item" @click="runMenuAction(() => exportCard(character.avatar, 'png'))">导出 PNG</button>
                <button role="menuitem" class="row-menu-item" @click="runMenuAction(() => exportCard(character.avatar, 'json'))">导出 JSON</button>
                <div class="my-1 h-px bg-border-subtle" />
                <button
                  role="menuitem"
                  class="row-menu-item text-danger hover:text-danger-strong"
                  @click="runMenuAction(() => removeCharacter(character.avatar, character.name))"
                >
                  删除角色
                </button>
              </div>
            </template>
          </div>
        </div>
      </AppCard>
      <div v-if="filtered.length > visibleLimit" class="flex justify-center pt-2">
        <AppButton variant="secondary" size="sm" @click="visibleLimit += PAGE_BATCH">
          加载更多角色（已显示 {{ visibleCharacters.length }} / {{ filtered.length }}）
        </AppButton>
      </div>
    </main>

    <StCompatibilityDialog
      v-model="compatGate.dialogOpen.value"
      :character="compatGate.character.value"
      :analysis="compatGate.analysis.value"
      :busy="compatGate.launching.value"
      @confirm="compatGate.confirmLaunch()"
    />
  </div>
</template>

<style scoped>
.row-menu-item {
  @apply block w-full px-3 py-2 text-left text-xs text-ink-secondary transition-colors hover:bg-ink-primary/5 hover:text-ink-primary;
}
</style>
