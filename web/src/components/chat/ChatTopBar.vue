<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { Character, ModelProfile } from '@/api/types'
import { useUiStore } from '@/stores/ui'
import { useBillingStore } from '@/stores/billing'
import { characterCover } from '@/lib/characterMeta'
import { formatPoints } from '@/lib/points'
import ResourceCover from '@/components/ui/ResourceCover.vue'

const props = defineProps<{
  character: Character
  profile: ModelProfile
  modelOpen?: boolean
  activeAttachmentCount?: number
}>()
const router = useRouter()
const ui = useUiStore()
const billing = useBillingStore()
const modelDisplay = computed(() => props.profile.name || props.profile.model || '选择模型')

const lastCostDelta = ref(0)
let deltaTimer: ReturnType<typeof setTimeout> | null = null

watch(
  () => billing.available,
  (next, prev) => {
    if (!billing.loaded || typeof prev !== 'number' || prev <= 0) return
    const diff = next - prev
    if (diff < 0) {
      lastCostDelta.value = diff
      if (deltaTimer) clearTimeout(deltaTimer)
      deltaTimer = setTimeout(() => {
        lastCostDelta.value = 0
      }, 4500)
    }
  },
)

defineEmits<{ back: []; toggleSidebar: []; toggleModelPicker: []; openSettings: [] }>()
</script>

<template>
  <header class="shrink-0 border-b border-border-subtle bg-bg/95 backdrop-blur-xl">
    <div class="mx-auto flex max-w-6xl items-center gap-2 px-3 py-2.5 md:gap-3 md:px-6">
      <button class="icon-button" aria-label="返回" title="返回上一页" @click="$emit('back')">
        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path stroke-linecap="round" stroke-linejoin="round" d="m14 6-6 6 6 6" /></svg>
      </button>
      <ResourceCover :src="characterCover(character.avatar, 'avatar', character.content_hash)" :title="character.name" eager class="h-10 w-10 shrink-0 rounded-xl" />
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-base font-semibold">{{ character.name }}</h1>
        <button class="flex max-w-full items-center gap-1 py-0.5 text-xs text-ink-muted transition-colors hover:text-brand-300" :title="`切换模型：${modelDisplay}`" aria-label="选择聊天模型" aria-haspopup="dialog" :aria-expanded="modelOpen" @click="$emit('toggleModelPicker')">
          <span class="truncate">{{ modelDisplay }}</span>
          <svg class="h-3 w-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path stroke-linecap="round" stroke-linejoin="round" d="m7 10 5 5 5-5" /></svg>
        </button>
      </div>

      <button
        type="button"
        class="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border-subtle bg-surface px-2.5 py-1 text-xs font-medium tabular-nums text-ink-secondary transition-colors hover:border-brand-500/40 hover:text-ink-primary"
        title="查看积分明细与兑换额度卡"
        aria-label="查看当前积分余额"
        @click="router.push('/account')"
      >
        <span class="text-brand-300">⚡</span>
        <span>{{ formatPoints(billing.available) }}</span>
        <span v-if="lastCostDelta < 0" class="text-[11px] font-semibold text-warning">
          {{ formatPoints(lastCostDelta) }}
        </span>
      </button>

      <button class="icon-button" :class="ui.sidePanelOpen ? 'bg-brand-500/10 text-brand-300' : ''" aria-label="聊天列表" title="聊天存档列表" :aria-expanded="ui.sidePanelOpen" @click="$emit('toggleSidebar')">
        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path stroke-linecap="round" d="M4 6h16M4 12h16M4 18h10" /></svg>
      </button>
      <button class="icon-button relative" :class="ui.modelDrawerOpen ? 'bg-brand-500/10 text-brand-300' : ''" aria-label="高级设置" title="聊天设置（模型 · 身份 · 记忆 · 世界书）" :aria-expanded="ui.modelDrawerOpen" @click="$emit('openSettings')">
        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M4 7h9m4 0h3M4 17h3m4 0h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></svg>
        <span
          v-if="activeAttachmentCount && activeAttachmentCount > 0"
          class="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-brand-400"
          aria-hidden="true"
        />
      </button>
    </div>
  </header>
</template>
