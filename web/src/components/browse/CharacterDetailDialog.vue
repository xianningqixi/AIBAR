<script setup lang="ts">
import { computed } from 'vue'
import DOMPurify from 'dompurify'
import type { Character } from '@/api/types'
import type { CharacterRuntimeAnalysis } from '@/lib/characterRuntime'
import { characterCover, getCharacterBrowseSummary, getCharacterTags } from '@/lib/characterMeta'
import { characterGreetings } from '@/lib/storyFromCharacter'
import StCompatibilityNotice from '@/components/chat/StCompatibilityNotice.vue'
import ResourceCover from '@/components/ui/ResourceCover.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppDialog from '@/components/ui/AppDialog.vue'

const props = defineProps<{
  modelValue: boolean
  character: Character | null
  analysis: CharacterRuntimeAnalysis | null
  loading?: boolean
  error?: string
  busy?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  start: []
  retry: []
}>()

const summary = computed(() => props.character ? getCharacterBrowseSummary(props.character) : '')
const tags = computed(() => props.character ? [...new Set(getCharacterTags(props.character))] : [])
const greetingCount = computed(() => characterGreetings(props.character).length)
const authorNotes = computed(() => {
  const notes = props.character?.data?.creator_notes || ''
  // Author notes may contain HTML. Show the complete text without running card code.
  return DOMPurify.sanitize(notes.replace(/<br\s*\/?\s*>|<\/(?:p|div)>/gi, '\n'), {
    ALLOWED_TAGS: [], ALLOWED_ATTR: [], RETURN_DOM_FRAGMENT: true,
  }).textContent?.trim() || ''
})

function close(open: boolean) {
  if (!props.busy) emit('update:modelValue', open)
}

function start() {
  if (props.character && props.analysis && !props.loading && !props.error && !props.busy) emit('start')
}
</script>

<template>
  <AppDialog :model-value="modelValue" title="角色卡介绍" size="xl" @update:model-value="close">
    <div v-if="character" class="space-y-5" data-testid="character-details">
      <div class="grid items-start gap-4 sm:grid-cols-[160px_minmax(0,1fr)] sm:gap-6">
        <ResourceCover
          :src="characterCover(character.avatar)" :title="character.name" eager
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
          </dl>
          <section aria-label="故事介绍">
            <h5 class="text-sm font-semibold text-ink-primary">故事介绍</h5>
            <p class="mt-2 whitespace-pre-wrap break-words text-sm leading-7 text-ink-secondary" data-testid="character-introduction">{{ summary || '暂无故事简介' }}</p>
          </section>
        </div>
      </div>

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
      <AppButton v-else variant="gradient" :disabled="loading || busy || !character || !analysis" @click="start">
        {{ busy ? '正在进入…' : loading ? '正在读取卡片…' : analysis?.requiresCompatibility ? '确认并进入 ST 兼容模式' : '选择开局' }}
      </AppButton>
    </template>
  </AppDialog>
</template>
