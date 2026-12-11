<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useChatStore } from '@/stores/chat'
import { useModsStore } from '@/stores/mods'
import { selectRecentMessages, HISTORY_CHAR_BUDGET } from '@/lib/buildPayload'
import {
  traceMatchedWorldInfo,
  WORLD_INFO_CHAR_BUDGET,
  type WorldInfoTraceResult,
} from '@/lib/worldInfoMatch'
import AppCard from '@/components/ui/AppCard.vue'
import AppButton from '@/components/ui/AppButton.vue'

const chat = useChatStore()
const modsStore = useModsStore()

const traceLoading = ref(false)
const trace = ref<WorldInfoTraceResult>({
  matchedEntries: [],
  budgetChars: WORLD_INFO_CHAR_BUDGET,
  usedChars: 0,
  renderedText: '',
})
let traceSeq = 0

/** 中英混排 Token 粗估：CJK 字符约 0.65 token，ASCII 约 0.28 token */
function estimateTokens(chars: number): number {
  if (chars <= 0) return 0
  return Math.max(1, Math.round(chars * 0.58))
}

const effectiveCharacter = computed(() => chat.getEffectiveCharacter() || chat.character)

const activeMods = computed(() => {
  const globalEnabled = modsStore.mods.filter((m) => m.enabled)
  const localMods = modsStore.getModsByIds(chat.selectedModIds).map((m) => ({ ...m, enabled: true }))
  const seen = new Set<string>()
  return [...globalEnabled, ...localMods].filter((m) => {
    if (seen.has(m.id)) return false
    seen.add(m.id)
    return true
  })
})

const systemPersonaChars = computed(() => {
  const char = effectiveCharacter.value
  if (!char) return 0
  const data = char.data
  const parts = [
    data?.description || char.description || '',
    data?.personality || char.personality || '',
    data?.scenario || char.scenario || '',
    data?.mes_example || char.mes_example || '',
    data?.system_prompt || '',
    chat.selectedPreset?.systemPrompt || '',
    chat.generationPersona.description || '',
  ]
  return parts.reduce((sum, item) => sum + String(item || '').trim().length, 0)
})

const guideAndModsChars = computed(() => {
  const modChars = activeMods.value.reduce((sum, m) => sum + String(m.content || '').trim().length, 0)
  return modChars + String(chat.sessionGuide || '').trim().length
})

const memoryChars = computed(() => String(chat.memorySummary || '').trim().length)

const recentHistoryInfo = computed(() => {
  const selected = selectRecentMessages(chat.messages, HISTORY_CHAR_BUDGET)
  const chars = selected.reduce((sum, item) => sum + item.content.length, 0)
  return {
    selectedCount: selected.length,
    totalCount: chat.messages.length,
    chars,
  }
})

const contextSegments = computed(() => {
  const raw = [
    {
      key: 'persona',
      label: '系统与角色人设',
      chars: systemPersonaChars.value,
      barClass: 'bg-brand-400',
      detail: '描述 · 性格 · 场景 · 预设 · 玩家身份',
    },
    {
      key: 'world',
      label: '命中世界书',
      chars: trace.value.usedChars,
      barClass: 'bg-accent-400',
      detail: `${trace.value.matchedEntries.filter(e => e.included).length} 条注入`,
    },
    {
      key: 'memory',
      label: '长期记忆摘要',
      chars: memoryChars.value,
      barClass: 'bg-success',
      detail: chat.memoryMessageCount ? `覆盖前 ${chat.memoryMessageCount} 条` : '尚未生成',
    },
    {
      key: 'guide_mods',
      label: '本局指引与提示词 MOD',
      chars: guideAndModsChars.value,
      barClass: 'bg-warning',
      detail: `${chat.sessionGuide.trim() ? '含本局指引 · ' : ''}${activeMods.value.length} 个启用 MOD`,
    },
    {
      key: 'history',
      label: '历史对话上下文',
      chars: recentHistoryInfo.value.chars,
      barClass: 'bg-sky-400',
      detail: `选入最近 ${recentHistoryInfo.value.selectedCount} / ${recentHistoryInfo.value.totalCount} 条`,
    },
  ]
  const totalChars = Math.max(1, raw.reduce((sum, item) => sum + item.chars, 0))
  return raw.map((item) => ({
    ...item,
    tokens: estimateTokens(item.chars),
    percent: Math.round((item.chars / totalChars) * 100),
  }))
})

const totalContextChars = computed(() =>
  contextSegments.value.reduce((sum, item) => sum + item.chars, 0),
)
const totalContextTokens = computed(() => estimateTokens(totalContextChars.value))

const traceSummary = computed(() => {
  const list = trace.value.matchedEntries
  return {
    total: list.length,
    included: list.filter((e) => e.included).length,
    trimmed: list.filter((e) => !e.included).length,
    constant: list.filter((e) => e.constant).length,
    keyword: list.filter((e) => !e.constant).length,
  }
})

async function refreshTrace() {
  const seq = ++traceSeq
  traceLoading.value = true
  try {
    const result = await traceMatchedWorldInfo(
      chat.selectedWorld,
      effectiveCharacter.value,
      chat.messages,
    )
    if (seq === traceSeq) {
      trace.value = result
    }
  } finally {
    if (seq === traceSeq) traceLoading.value = false
  }
}

watch(
  () => [
    chat.selectedWorld,
    effectiveCharacter.value?.avatar,
    chat.messages.length,
    chat.messages[chat.messages.length - 1]?.content,
  ] as const,
  () => {
    void refreshTrace()
  },
)

onMounted(() => {
  void refreshTrace()
})
</script>

<template>
  <div class="space-y-4" data-testid="chat-workbench-panel">
    <AppCard padding="sm" tone="sunken" class="space-y-3">
      <div class="flex items-center justify-between gap-2">
        <div>
          <h4 class="text-xs font-semibold text-ink-primary">实时上下文构成拆解</h4>
          <p class="mt-0.5 text-[11px] text-ink-muted">下一轮生成预计送入模型的提示词结构</p>
        </div>
        <div class="text-right">
          <p class="text-sm font-semibold tabular-nums text-brand-300">≈ {{ totalContextTokens.toLocaleString() }} tok</p>
          <p class="text-[11px] tabular-nums text-ink-muted">{{ totalContextChars.toLocaleString() }} 字</p>
        </div>
      </div>

      <!-- 构成比例条 -->
      <div class="flex h-2 w-full overflow-hidden rounded-full bg-ink-primary/10">
        <div
          v-for="seg in contextSegments"
          :key="seg.key"
          :class="seg.barClass"
          :style="{ width: `${seg.chars > 0 ? Math.max(3, seg.percent) : 0}%` }"
          :title="`${seg.label}: ${seg.chars} 字 (~${seg.tokens} tokens)`"
        />
      </div>

      <div class="space-y-2 pt-1">
        <div
          v-for="seg in contextSegments"
          :key="seg.key"
          class="flex items-center justify-between gap-2 text-xs"
        >
          <div class="min-w-0">
            <div class="flex items-center gap-1.5">
              <span class="h-2 w-2 shrink-0 rounded-full" :class="seg.barClass" />
              <span class="font-medium text-ink-primary">{{ seg.label }}</span>
            </div>
            <p class="pl-3.5 text-[11px] text-ink-muted truncate">{{ seg.detail }}</p>
          </div>
          <div class="shrink-0 text-right tabular-nums">
            <span class="text-ink-primary font-medium">{{ seg.chars.toLocaleString() }} 字</span>
            <span class="ml-1 text-[11px] text-ink-muted">~{{ seg.tokens }}t</span>
          </div>
        </div>
      </div>
    </AppCard>

    <AppCard padding="sm" tone="sunken" class="space-y-3">
      <div class="flex items-start justify-between gap-2">
        <div>
          <h4 class="text-xs font-semibold text-ink-primary">世界书触发追踪</h4>
          <p class="mt-0.5 text-[11px] text-ink-muted">
            预算 {{ trace.usedChars.toLocaleString() }} / {{ trace.budgetChars.toLocaleString() }} 字
          </p>
        </div>
        <AppButton size="sm" variant="ghost" :loading="traceLoading" @click="refreshTrace">
          刷新
        </AppButton>
      </div>

      <div class="flex flex-wrap gap-1.5 text-[11px]">
        <span class="rounded-full bg-brand-500/15 px-2 py-0.5 text-brand-300">
          常驻 {{ traceSummary.constant }}
        </span>
        <span class="rounded-full bg-accent-500/15 px-2 py-0.5 text-accent-300">
          关键词触发 {{ traceSummary.keyword }}
        </span>
        <span
          v-if="traceSummary.trimmed > 0"
          class="rounded-full bg-warning/15 px-2 py-0.5 text-warning-strong"
        >
          预算裁剪 {{ traceSummary.trimmed }}
        </span>
      </div>

      <div v-if="!trace.matchedEntries.length" class="rounded-lg border border-border-subtle bg-surface px-3 py-4 text-center text-xs text-ink-muted">
        当前对话未触发任何外挂或内嵌世界书条目。
      </div>

      <div v-else class="max-h-72 space-y-2 overflow-y-auto pr-1">
        <div
          v-for="(item, idx) in trace.matchedEntries"
          :key="`${item.source}:${item.comment}:${idx}`"
          class="rounded-lg border p-2.5 text-xs"
          :class="item.included
            ? 'border-border-subtle bg-surface'
            : 'border-warning/30 bg-warning/5 opacity-80'"
        >
          <div class="flex items-start justify-between gap-2">
            <span class="font-medium text-ink-primary break-words">{{ item.comment }}</span>
            <span
              class="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
              :class="item.included
                ? 'bg-success/15 text-success-strong'
                : 'bg-warning/15 text-warning-strong'"
            >
              {{ item.included ? '已注入' : '超预算裁剪' }}
            </span>
          </div>
          <div class="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
            <span class="rounded bg-ink-primary/5 px-1.5 py-0.5">
              {{ item.source === 'character_book' ? '内嵌世界书' : '外挂世界书' }}
            </span>
            <span v-if="item.constant" class="rounded bg-brand-500/10 px-1.5 py-0.5 text-brand-300">
              常驻生效
            </span>
            <span v-else class="rounded bg-accent-500/10 px-1.5 py-0.5 text-accent-300">
              命中词：{{ item.matchedByKey }}
            </span>
            <span v-if="item.matchedLatest" class="rounded bg-success/10 px-1.5 py-0.5 text-success">
              最新轮优先
            </span>
            <span class="ml-auto tabular-nums">{{ item.chars }} 字</span>
          </div>
        </div>
      </div>
    </AppCard>
  </div>
</template>
