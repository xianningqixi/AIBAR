<script setup lang="ts">
import { computed, ref, watch, nextTick, onMounted } from 'vue'
import type { ChatMessage } from '@/api/types'
import MessageBubble from './MessageBubble.vue'
import AppSpinner from '../ui/AppSpinner.vue'
import { useMarkdown } from '@/composables/useMarkdown'

// streaming prop 由页面层节流后传入（150ms），这里不再看到逐 token 的更新
const props = defineProps<{
  messages: ChatMessage[]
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
  continue: []
  swipe: [index: number, direction: -1 | 1]
  generateImage: [index: number]
}>()

const container = ref<HTMLElement>()
const atBottom = ref(true)
let lastTouchY = 0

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
  const allowMotion = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  el.scrollTo({ top: el.scrollHeight, behavior: smooth && allowMotion ? 'smooth' : 'auto' })
  atBottom.value = true
}

// 自己发送时跟随；收到回复时尊重用户正在向上阅读的位置。
watch(
  () => props.messages.length,
  async () => {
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
          <!-- 事件处理器不引用循环变量（气泡自带 index），编译器才能缓存它们，
               避免流式期间每个 tick 强制 patch 所有气泡 -->
          <div
            v-for="(msg, idx) in messages"
            :key="messageKeys[idx]"
            class="first:pt-2 last:pb-2"
          >
            <MessageBubble
              :message="msg"
              :index="idx"
              :is-continuation="idx > 0 && messages[idx - 1].role === msg.role"
              :show-actions="true"
              :is-last-assistant="idx === lastAssistantIndex"
              :is-trailing-user="idx === messages.length - 1 && msg.role === 'user'"
              :character-avatar="characterAvatar"
              :character-name="characterName"
              :media-actions="mediaActions"
              :image-actions="imageActions"
              :actions-locked="isStreaming"
              :animate="idx === messages.length - 1"
              @edit="(msgIdx: number, content: string) => $emit('edit', msgIdx, content)"
              @delete="(msgIdx: number) => $emit('delete', msgIdx)"
              @regenerate="$emit('regenerate')"
              @continue="$emit('continue')"
              @swipe="(msgIdx: number, dir: -1 | 1) => $emit('swipe', msgIdx, dir)"
              @generate-image="(msgIdx: number) => $emit('generateImage', msgIdx)"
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
