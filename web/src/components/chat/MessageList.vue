<script setup lang="ts">
import { computed, ref, watch, nextTick, onMounted } from 'vue'
import type { ChatMessage } from '@/api/types'
import MessageBubble from './MessageBubble.vue'
import AppSpinner from '../ui/AppSpinner.vue'
import { useMarkdown } from '@/composables/useMarkdown'

const WINDOW_BATCH = 60

// streaming prop 由页面层节流后传入，这里不再看到逐 token 的更新
const props = defineProps<{
  messages: ChatMessage[]
  chatKey?: string
  loading?: boolean
  streaming?: string
  streamingReasoning?: string
  isStreaming?: boolean
  characterAvatar?: string
  characterName?: string
  characterGreeting?: string
  mediaActions?: boolean
  imageActions?: boolean
}>()

const { render } = useMarkdown()

const visibleCount = ref(WINDOW_BATCH)
const highlightedIndex = ref<number | null>(null)
let highlightTimer: ReturnType<typeof setTimeout> | null = null

watch(
  () => props.chatKey,
  () => {
    visibleCount.value = WINDOW_BATCH
    highlightedIndex.value = null
  },
)

const startIndex = computed(() => Math.max(0, props.messages.length - visibleCount.value))
const hiddenCount = computed(() => startIndex.value)
const windowedMessages = computed(() =>
  props.messages.slice(startIndex.value).map((msg, offset) => ({
    msg,
    realIndex: startIndex.value + offset,
  })),
)

const throttledStreaming = computed(() => props.streaming || '')
const throttledReasoning = computed(() => props.streamingReasoning || '')
const streamingHtml = computed(() => (throttledStreaming.value ? render(throttledStreaming.value) : ''))
const liveThinkingOpen = ref(true)
watch(() => props.isStreaming, (val) => {
  if (val) liveThinkingOpen.value = true
})

// 稳定 key：按时间戳+角色，同值冲突时按出现序号消歧。
// 用下标做 key 会让删除/重新生成后所有后续气泡重渲染整段 markdown。
const messageKeys = computed(() => {
  const seen = new Map<string, number>()
  return props.messages.map((m, i) => {
    const base = m.date ? `${m.role}@${m.date}` : `i${i}`
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    return count ? `${base}#${count}` : base
  })
})

const lastAssistantIndex = computed(() => {
  const lastIdx = props.messages.length - 1
  if (lastIdx >= 0 && props.messages[lastIdx].role === 'assistant') return lastIdx
  return -1
})

const streamingAvatarUrl = computed(() => {
  const avatar = props.characterAvatar
  if (!avatar || avatar === 'none') return ''
  return `/thumbnail?type=avatar&file=${encodeURIComponent(avatar)}`
})

defineEmits<{
  edit: [index: number, content: string]
  delete: [index: number]
  regenerate: []
  guidedRewrite: [index: number]
  continue: []
  swipe: [index: number, direction: -1 | 1]
  generateImage: [index: number]
  branch: [index: number]
  toggleBookmark: [index: number]
}>()

const container = ref<HTMLElement>()
const atBottom = ref(true)
let lastTouchY = 0
let expandingHistory = false

const THRESHOLD = 120

function updateAtBottom() {
  const el = container.value
  if (!el) return
  atBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < THRESHOLD
}

function onWheelIntent(e: WheelEvent) {
  if (e.deltaY < -4) {
    atBottom.value = false
  }
}

function onTouchStart(e: TouchEvent) {
  lastTouchY = e.touches[0]?.clientY ?? 0
}

function onTouchMove(e: TouchEvent) {
  const currentY = e.touches[0]?.clientY ?? 0
  // 手指向下滑（页面内容向上翻阅）时立即解除流式置底吸附
  if (currentY - lastTouchY > 12) {
    atBottom.value = false
  }
}

function scrollToBottom(smooth = false) {
  const el = container.value
  if (!el) return
  const allowMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false
  el.scrollTo({ top: el.scrollHeight, behavior: smooth && allowMotion ? 'smooth' : 'auto' })
  atBottom.value = true
}

async function loadEarlierMessages(step = WINDOW_BATCH) {
  const el = container.value
  const prevScrollHeight = el?.scrollHeight ?? 0
  const prevScrollTop = el?.scrollTop ?? 0
  expandingHistory = true
  atBottom.value = false
  visibleCount.value = Math.min(props.messages.length, visibleCount.value + step)
  await nextTick()
  if (el) {
    el.scrollTop = prevScrollTop + (el.scrollHeight - prevScrollHeight)
  }
  expandingHistory = false
}

async function scrollToMessage(targetIndex: number) {
  if (targetIndex < 0 || targetIndex >= props.messages.length) return
  if (targetIndex < startIndex.value) {
    expandingHistory = true
    visibleCount.value = Math.min(
      props.messages.length,
      Math.max(visibleCount.value, props.messages.length - targetIndex + 6),
    )
    await nextTick()
    expandingHistory = false
  }
  const el = container.value?.querySelector(`[data-message-index="${targetIndex}"]`) as HTMLElement | null
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    highlightedIndex.value = targetIndex
    if (highlightTimer) clearTimeout(highlightTimer)
    highlightTimer = setTimeout(() => {
      highlightedIndex.value = null
    }, 2200)
  }
}

defineExpose({
  scrollToMessage,
  scrollToBottom,
})

// 自己发送时跟随；收到回复时尊重用户正在向上阅读的位置。
watch(
  () => props.messages.length,
  async (nextLen, prevLen) => {
    if (expandingHistory) return
    if (typeof prevLen === 'number' && nextLen > prevLen && visibleCount.value < nextLen && startIndex.value > 0) {
      // 保持已展开的视窗不因新发一条消息而把顶部刚刚在读的气泡挤出视窗
      visibleCount.value += nextLen - prevLen
    }
    const shouldFollow = atBottom.value || props.messages[props.messages.length - 1]?.role === 'user'
    await nextTick()
    if (shouldFollow) scrollToBottom()
  },
)

// 流式增量（含思考阶段）:只有用户本就在底部时才跟随,避免打断向上翻阅
watch([throttledStreaming, throttledReasoning], async () => {
  if (!atBottom.value) return
  await nextTick()
  scrollToBottom()
})

watch(
  () => props.isStreaming,
  async (val) => {
    if (!val) return
    await nextTick()
    if (atBottom.value) scrollToBottom()
  },
)

onMounted(() => nextTick(() => scrollToBottom()))
</script>

<template>
  <div class="relative min-h-0 flex-1 overflow-hidden">
    <div
      ref="container"
      role="region"
      aria-label="聊天消息"
      :aria-busy="loading"
      tabindex="0"
      class="h-full overflow-y-auto overscroll-contain px-4 py-5 md:py-8"
      @scroll="updateAtBottom"
      @wheel.passive="onWheelIntent"
      @touchstart.passive="onTouchStart"
      @touchmove.passive="onTouchMove"
    >
      <template v-if="loading">
        <div class="flex justify-center py-10">
          <AppSpinner size="lg" />
        </div>
      </template>

      <template v-else-if="messages.length === 0 && !isStreaming">
        <!-- 空态：展示角色头像与开场白，降低冷漠感 -->
        <div class="flex h-full items-center justify-center">
          <div class="flex max-w-md flex-col items-center px-4 text-center">
            <img
              v-if="characterAvatar && characterAvatar !== 'none'"
              :src="`/thumbnail?type=avatar&file=${encodeURIComponent(characterAvatar)}`"
              class="h-20 w-20 rounded-full object-cover ring-4 ring-surface shadow-elevated"
              alt=""
            />
            <div
              v-else
              class="flex h-20 w-20 items-center justify-center rounded-full bg-brand-soft text-brand-300 ring-4 ring-surface shadow-elevated"
            >
              <svg class="h-8 w-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
              </svg>
            </div>
            <h3 class="mt-4 text-base font-semibold text-ink-primary">{{ characterName ? `和 ${characterName} 打个招呼` : '开始一段对话' }}</h3>
            <p v-if="characterGreeting" class="mt-2 text-sm leading-relaxed text-ink-secondary">{{ characterGreeting }}</p>
            <div class="mt-4 hidden items-center gap-1.5 rounded-full bg-surface px-3 py-1.5 text-xs text-ink-muted ring-1 ring-border-subtle md:inline-flex">
              <span class="text-brand-300">↵</span> Enter 发送
              <span class="mx-1 text-border">·</span>
              <span class="text-brand-300">⇧↵</span> Shift+Enter 换行
            </div>
          </div>
        </div>
      </template>

      <template v-else>
        <!-- 消息列的左右留白只在这里给一次，气泡自身不再带 px -->
        <div class="mx-auto max-w-4xl px-0">
          <div v-if="hiddenCount > 0" class="mb-4 flex justify-center">
            <button
              type="button"
              class="inline-flex items-center gap-1.5 rounded-full border border-border-subtle bg-surface px-4 py-1.5 text-xs font-medium text-ink-secondary shadow-sm transition-colors hover:border-brand-500/40 hover:text-brand-300"
              @click="loadEarlierMessages()"
            >
              加载更早的对话（剩余 {{ hiddenCount }} 条）
            </button>
          </div>

          <div
            v-for="item in windowedMessages"
            :key="messageKeys[item.realIndex]"
            :data-message-index="item.realIndex"
            class="first:pt-2 last:pb-2 rounded-2xl transition-colors duration-300"
            :class="highlightedIndex === item.realIndex ? 'bg-brand-500/10 ring-1 ring-brand-500/40 px-2 -mx-2' : ''"
          >
            <MessageBubble
              :message="item.msg"
              :index="item.realIndex"
              :is-continuation="item.realIndex > 0 && messages[item.realIndex - 1].role === item.msg.role"
              :show-actions="true"
              :is-last-assistant="item.realIndex === lastAssistantIndex"
              :is-trailing-user="item.realIndex === messages.length - 1 && item.msg.role === 'user'"
              :character-avatar="characterAvatar"
              :character-name="characterName"
              :media-actions="mediaActions"
              :image-actions="imageActions"
              :actions-locked="isStreaming"
              :animate="item.realIndex === messages.length - 1"
              @edit="(msgIdx: number, content: string) => $emit('edit', msgIdx, content)"
              @delete="(msgIdx: number) => $emit('delete', msgIdx)"
              @regenerate="$emit('regenerate')"
              @guided-rewrite="(msgIdx: number) => $emit('guidedRewrite', msgIdx)"
              @continue="$emit('continue')"
              @swipe="(msgIdx: number, dir: -1 | 1) => $emit('swipe', msgIdx, dir)"
              @generate-image="(msgIdx: number) => $emit('generateImage', msgIdx)"
              @branch="(msgIdx: number) => $emit('branch', msgIdx)"
              @toggle-bookmark="(msgIdx: number) => $emit('toggleBookmark', msgIdx)"
            />
          </div>

          <div
            v-if="isStreaming"
            class="animate-fade-in flex gap-2.5 py-2"
          >
            <div class="mt-0.5 shrink-0">
              <img
                v-if="streamingAvatarUrl"
                :src="streamingAvatarUrl"
                class="h-8 w-8 rounded-full object-cover ring-1 ring-brand-500/40 shadow-sm"
                alt=""
              />
              <div
                v-else
                class="flex h-8 w-8 items-center justify-center rounded-full bg-brand-soft text-brand-300 ring-1 ring-brand-500/40"
              >
                <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>
              </div>
            </div>
            <div
              class="relative min-w-0 max-w-[min(88%,44rem)] rounded-2xl rounded-bl-md border border-brand-500/30 bg-surface-elevated/90 px-4 py-3 text-[15px] leading-7 text-ink-primary shadow-sm backdrop-blur-sm"
            >
              <div v-if="throttledReasoning" class="mb-2">
                <button
                  type="button"
                  class="flex items-center gap-1.5 text-[11px] font-medium text-brand-300 transition-colors hover:text-brand-200"
                  aria-label="展开/收起实时思考过程"
                  @click="liveThinkingOpen = !liveThinkingOpen"
                >
                  <svg
                    class="h-3.5 w-3.5 transition-transform"
                    :class="liveThinkingOpen ? 'rotate-90' : ''"
                    fill="none" stroke="currentColor" viewBox="0 0 24 24"
                  >
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7" />
                  </svg>
                  <span>{{ throttledStreaming ? (liveThinkingOpen ? '收起思考' : '思考过程') : '正在深入思考…' }}</span>
                  <span v-if="!throttledStreaming" class="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-400" />
                </button>
                <div
                  v-if="liveThinkingOpen"
                  class="mt-1.5 max-h-60 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border-subtle bg-ink-primary/[0.05] p-2.5 text-xs leading-relaxed text-ink-secondary"
                >{{ throttledReasoning }}</div>
              </div>
              <div
                v-if="streamingHtml"
                class="prose max-w-none break-words"
                v-html="streamingHtml"
              />
              <span v-else-if="!throttledReasoning" class="inline-flex items-center gap-1.5 py-1">
                <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-400" />
                <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-400" style="animation-delay: 0.2s" />
                <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-400" style="animation-delay: 0.4s" />
              </span>
              <span v-if="throttledStreaming" class="ml-0.5 inline-block h-3.5 w-1 animate-pulse bg-brand-400 align-middle" />
            </div>
          </div>
        </div>
      </template>
    </div>

    <!-- 回到底部：右下角，避开输入框 -->
    <Transition name="fab">
      <button
        v-if="!atBottom"
        class="absolute bottom-4 right-4 z-10 flex h-11 items-center gap-1.5 rounded-full bg-surface-elevated/95 px-3.5 text-xs font-medium text-ink-secondary shadow-elevated ring-1 ring-border backdrop-blur transition-colors hover:text-ink-primary hover:ring-brand-500/50"
        title="回到底部"
        aria-label="回到底部"
        @click="scrollToBottom(true)"
      >
        <span v-if="isStreaming" class="h-2 w-2 animate-pulse rounded-full bg-brand-400" />
        <span v-if="isStreaming">生成中</span>
        <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 14l-7 7m0 0l-7-7m7 7V3" /></svg>
      </button>
    </Transition>
  </div>
</template>

<style scoped>
.fab-enter-active,
.fab-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.fab-enter-from,
.fab-leave-to {
  opacity: 0;
  transform: translateY(8px);
}
</style>
