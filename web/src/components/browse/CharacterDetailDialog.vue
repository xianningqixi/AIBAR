<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import DOMPurify from 'dompurify'
import type { Character, ChatEntry } from '@/api/types'
import type { CharacterSessionEntry } from '@/api/characters'
import type { CharacterRuntimeAnalysis } from '@/lib/characterRuntime'
import { characterCover, getCharacterBrowseSummary, getCharacterTags } from '@/lib/characterMeta'
import { formatRelative, stripJsonlName } from '@/lib/format'
import { characterGreetings } from '@/lib/storyFromCharacter'
import StCompatibilityNotice from '@/components/chat/StCompatibilityNotice.vue'
import ResourceCover from '@/components/ui/ResourceCover.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppDialog from '@/components/ui/AppDialog.vue'

const props = defineProps<{
  modelValue: boolean
  character: Character | null
  analysis: CharacterRuntimeAnalysis | null
  latestChat?: ChatEntry | null
  chatCount?: number
  sessions?: CharacterSessionEntry[]
  sessionsLoading?: boolean
  hasPrev?: boolean
  hasNext?: boolean
  loading?: boolean
  error?: string
  busy?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  start: []
  resume: [entry: ChatEntry | CharacterSessionEntry]
  retry: []
  prev: []
  next: []
}>()

const sessionsExpanded = ref(false)

watch(
  () => props.character?.avatar,
  () => {
    sessionsExpanded.value = false
  },
)

function toMs(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (typeof value === 'string') {
    const t = Date.parse(value)
    return Number.isFinite(t) ? t : 0
  }
  return 0
}

const resolvedSessions = computed<Array<ChatEntry | CharacterSessionEntry>>(() => {
  if (props.sessions && props.sessions.length > 0) {
    return [...props.sessions].sort((a, b) => toMs(b.last_mes) - toMs(a.last_mes))
  }
  if (props.latestChat) {
    return [props.latestChat]
  }
  return []
})

const visibleSessions = computed(() =>
  sessionsExpanded.value ? resolvedSessions.value : resolvedSessions.value.slice(0, 6),
)

const effectiveLatestChat = computed<ChatEntry | CharacterSessionEntry | null>(() => (
  props.latestChat || resolvedSessions.value[0] || null
))

const effectiveChatCount = computed(() =>
  Math.max(props.chatCount || 0, resolvedSessions.value.length),
)

const summary = computed(() => props.character ? getCharacterBrowseSummary(props.character) : '')
const tags = computed(() => props.character ? [...new Set(getCharacterTags(props.character))] : [])
const greetingCount = computed(() => characterGreetings(props.character).length)
const canLaunch = computed(() => Boolean(props.character && props.analysis && !props.loading && !props.error && !props.busy))
const authorNotes = computed(() => {
  const notes = props.character?.data?.creator_notes || ''
  // Author notes may contain HTML. Show the complete text without running card code.
  return DOMPurify.sanitize(notes.replace(/<br\s*\/?\s*>|<\/(?:p|div)>/gi, '\n'), {
    ALLOWED_TAGS: [], ALLOWED_ATTR: [], RETURN_DOM_FRAGMENT: true,
  }).textContent?.trim() || ''
})

function sessionTitle(entry: ChatEntry | CharacterSessionEntry): string {
  return entry.file_id || stripJsonlName(entry.file_name)
}

function close(open: boolean) {
  if (!props.busy) emit('update:modelValue', open)
}

function start() {
  if (canLaunch.value) emit('start')
}

function resumeLatest() {
  if (canLaunch.value && effectiveLatestChat.value) emit('resume', effectiveLatestChat.value)
}

function resumeSession(entry: ChatEntry | CharacterSessionEntry) {
  if (canLaunch.value) emit('resume', entry)
}

function handleKeydown(e: KeyboardEvent) {
  if (!props.modelValue || props.busy) return
  const target = e.target as HTMLElement | null
  if (target && /^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return
  if (e.key === 'ArrowLeft' && props.hasPrev) {
    e.preventDefault()
    emit('prev')
  } else if (e.key === 'ArrowRight' && props.hasNext) {
    e.preventDefault()
    emit('next')
  }
}

watch(
  () => props.modelValue,
  (open) => {
    if (typeof window === 'undefined') return
    if (open) window.addEventListener('keydown', handleKeydown)
    else window.removeEventListener('keydown', handleKeydown)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleKeydown)
  }
})
</script>

<template>
  <AppDialog :model-value="modelValue" title="角色卡介绍" size="xl" @update:model-value="close">
    <template v-if="hasPrev || hasNext" #title>
      <div class="flex flex-wrap items-center gap-3">
        <span>角色卡介绍</span>
        <div class="inline-flex items-center gap-1 rounded-lg bg-surface-sunken p-0.5 ring-1 ring-border-subtle">
          <button
            type="button"
            class="rounded-md px-2 py-1 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-35"
            data-testid="character-prev-btn"
            :disabled="!hasPrev || busy"
            aria-label="上一张角色卡"
            title="上一张角色卡 (←)"
            @click="emit('prev')"
          >
            ← 上一张
          </button>
          <button
            type="button"
            class="rounded-md px-2 py-1 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-35"
            data-testid="character-next-btn"
            :disabled="!hasNext || busy"
            aria-label="下一张角色卡"
            title="下一张角色卡 (→)"
            @click="emit('next')"
          >
            下一张 →
          </button>
        </div>
      </div>
    </template>

    <div v-if="character" class="space-y-5" data-testid="character-details">
      <div class="grid items-start gap-4 sm:grid-cols-[160px_minmax(0,1fr)] sm:gap-6">
        <ResourceCover
          :src="characterCover(character.avatar, 'cover', character.content_hash || character.date_added)" :title="character.name" eager
          class="aspect-square w-28 rounded-xl sm:w-full"
        />
        <div class="min-w-0 space-y-3">
          <h4 class="break-words text-xl font-semibold leading-7 text-ink-primary">{{ character.name }}</h4>
          <div v-if="tags.length" class="flex flex-wrap gap-1.5">
            <span v-for="tag in tags" :key="tag" class="resource-tag max-w-full !whitespace-normal break-words">{{ tag }}</span>
          </div>
          <dl v-if="!loading && !error" class="flex flex-wrap gap-x-5 gap-y-1 text-xs text-ink-muted">
            <div v-if="character.data?.creator" class="min-w-0 break-words"><dt class="inline">作者：</dt><dd class="inline">{{ character.data.creator }}</dd></div>
            <div v-if="character.data?.character_version" class="min-w-0 break-words"><dt class="inline">版本：</dt><dd class="inline">{{ character.data.character_version }}</dd></div>
            <div v-if="greetingCount"><dt class="sr-only">预置开局</dt><dd>{{ greetingCount }} 个开局</dd></div>
            <div v-if="effectiveLatestChat">
              <dt class="sr-only">最近对话</dt>
              <dd class="text-brand-300">
                {{ effectiveChatCount > 1 ? `已有 ${effectiveChatCount} 段对话` : '已有历史对话' }} · 上次 {{ formatRelative(effectiveLatestChat.last_mes) }}
              </dd>
            </div>
          </dl>
          <section aria-label="故事介绍">
            <h5 class="text-sm font-semibold text-ink-primary">故事介绍</h5>
            <p class="mt-2 whitespace-pre-wrap break-words text-sm leading-7 text-ink-secondary" data-testid="character-introduction">{{ summary || '暂无故事简介' }}</p>
          </section>
        </div>
      </div>

      <section
        v-if="resolvedSessions.length > 0 || sessionsLoading"
        aria-label="历史会话记录"
        data-testid="character-session-history"
        class="rounded-xl bg-surface-sunken p-4 ring-1 ring-border-subtle space-y-3"
      >
        <div class="flex items-center justify-between gap-2">
          <h5 class="text-sm font-semibold text-ink-primary">
            历史会话记录
            <span v-if="resolvedSessions.length" class="ml-1 text-xs font-normal text-ink-muted">({{ resolvedSessions.length }})</span>
          </h5>
          <span v-if="sessionsLoading" class="text-xs text-ink-muted">加载存档中…</span>
        </div>

        <div v-if="resolvedSessions.length" class="space-y-2">
          <div
            v-for="session in visibleSessions"
            :key="`${session.avatar || character.avatar}:${session.file_name}`"
            class="flex items-center justify-between gap-3 rounded-lg bg-surface px-3 py-2.5 ring-1 ring-border-subtle transition-colors hover:ring-brand-500/35"
          >
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <p class="truncate text-xs font-semibold text-ink-primary">{{ sessionTitle(session) }}</p>
                <span v-if="typeof session.chat_items === 'number'" class="text-[11px] tabular-nums text-ink-muted">
                  {{ session.chat_items }} 条消息
                </span>
                <span class="text-[11px] text-ink-muted">{{ formatRelative(session.last_mes) }}</span>
              </div>
              <p class="mt-0.5 truncate text-xs text-ink-secondary">
                {{ session.mes || '点击继续该历史存档' }}
              </p>
            </div>
            <AppButton
              size="sm"
              variant="secondary"
              :disabled="!canLaunch"
              @click="resumeSession(session)"
            >
              继续
            </AppButton>
          </div>
        </div>

        <button
          v-if="resolvedSessions.length > 6"
          type="button"
          class="text-xs font-medium text-brand-300 transition-colors hover:text-brand-200"
          @click="sessionsExpanded = !sessionsExpanded"
        >
          {{ sessionsExpanded ? '收起历史会话' : `展开全部 ${resolvedSessions.length} 条历史会话` }}
        </button>
      </section>

      <section v-if="authorNotes" aria-label="作者说明" class="rounded-xl bg-surface-sunken p-4 ring-1 ring-border-subtle">
        <h5 class="text-sm font-semibold text-ink-primary">作者说明</h5>
        <p class="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-ink-secondary">{{ authorNotes }}</p>
      </section>

      <p v-if="loading" role="status" class="text-sm text-ink-muted">正在读取作者说明和开局信息…</p>
      <p v-else-if="error" role="alert" class="text-sm text-danger-strong">{{ error }}</p>
      <section v-else-if="analysis?.requiresCompatibility" aria-label="兼容运行说明" class="space-y-3 border-t border-border-subtle pt-4">
        <h5 class="text-sm font-semibold text-ink-primary">兼容运行说明</h5>
        <StCompatibilityNotice :character="character" :analysis="analysis" />
      </section>
    </div>

    <template #footer>
      <AppButton variant="secondary" :disabled="busy" @click="close(false)">返回探索</AppButton>
      <AppButton v-if="error" @click="emit('retry')">重新读取</AppButton>
      <template v-else-if="effectiveLatestChat && !loading && character && analysis">
        <AppButton variant="secondary" :disabled="!canLaunch" @click="start">
          {{ analysis.requiresCompatibility ? '新建 ST 兼容对话' : '新建对话' }}
        </AppButton>
        <AppButton variant="gradient" :disabled="!canLaunch" @click="resumeLatest">
          {{ busy ? '正在进入…' : analysis.requiresCompatibility ? '继续上次对话（ST 兼容）' : '继续上次对话' }}
        </AppButton>
      </template>
      <AppButton v-else variant="gradient" :disabled="loading || busy || !character || !analysis" @click="start">
        {{ busy ? '正在进入…' : loading ? '正在读取卡片…' : analysis?.requiresCompatibility ? '确认并进入 ST 兼容模式' : '选择开局' }}
      </AppButton>
    </template>
  </AppDialog>
</template>
