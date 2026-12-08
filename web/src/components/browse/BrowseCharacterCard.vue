<script setup lang="ts">
import { computed } from 'vue'
import type { Character } from '@/api/types'
import { characterCover, getCharacterBrowseSummary, getCharacterTags } from '@/lib/characterMeta'
import ResourceCover from '@/components/ui/ResourceCover.vue'

const props = defineProps<{ character: Character; variantLabel?: string; compact?: boolean; eager?: boolean }>()
const emit = defineEmits<{
  toggleFav: [character: Character]
  prefetch: [character: Character]
  cancelPrefetch: []
}>()
const tags = computed(() => getCharacterTags(props.character).slice(0, 3))
const summary = computed(() => getCharacterBrowseSummary(props.character))
const isFav = computed(() => props.character.fav === 'true')
const coverSrc = computed(() =>
  characterCover(props.character.avatar, 'cover', props.character.content_hash || props.character.date_added),
)
</script>

<template>
  <div
    role="button"
    tabindex="0"
    style="content-visibility: auto; contain-intrinsic-size: 280px;"
    class="resource-card group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
    :aria-label="`查看 ${character.name} 的完整介绍`"
    @mouseenter="emit('prefetch', character)"
    @mouseleave="emit('cancelPrefetch')"
    @focus="emit('prefetch', character)"
    @keydown.enter.self.prevent="($event.currentTarget as HTMLElement)?.click()"
    @keydown.space.self.prevent="($event.currentTarget as HTMLElement)?.click()"
  >
    <ResourceCover v-if="!compact" :src="coverSrc" :title="character.name" :eager="eager" class="aspect-square w-full">
      <button
        type="button"
        class="absolute right-2.5 top-2.5 z-10 flex h-8 w-8 items-center justify-center rounded-full backdrop-blur transition-all duration-150 active:scale-90"
        :class="isFav
          ? 'bg-black/60 text-warning shadow-sm opacity-100'
          : 'touch-always-visible bg-black/40 text-white/80 opacity-0 hover:bg-black/65 hover:text-white group-hover:opacity-100 group-focus-within:opacity-100'"
        :aria-label="isFav ? `取消收藏 ${character.name}` : `收藏 ${character.name}`"
        :aria-pressed="isFav"
        :title="isFav ? '取消收藏' : '收藏角色'"
        @click.stop="emit('toggleFav', character)"
      >
        <svg class="h-4 w-4" viewBox="0 0 24 24" :fill="isFav ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.8">
          <path stroke-linejoin="round" d="m12 3 2.8 5.7 6.3.9-4.6 4.5 1.1 6.3-5.6-3-5.6 3 1.1-6.3L3 9.6l6.2-.9z" />
        </svg>
      </button>
    </ResourceCover>
    <div class="flex flex-1 flex-col p-3">
      <div class="flex items-center justify-between gap-2">
        <h3 class="truncate text-[15px] font-semibold text-ink-primary">{{ character.name }}</h3>
        <svg class="h-4 w-4 shrink-0 text-brand-300 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M5 12h14m-6-6 6 6-6 6" /></svg>
      </div>
      <p v-if="variantLabel" class="mt-1 text-xs text-ink-muted" title="这些角色名称相同，但卡体内容不同，分别保留。">{{ variantLabel }}</p>
      <p :title="summary || undefined" class="mt-1.5 line-clamp-2 min-h-10 text-[13px] leading-5 text-ink-secondary">{{ summary || '暂无故事简介' }}</p>
      <div v-if="tags.length" class="mt-2 flex gap-1.5 overflow-hidden">
        <span v-for="tag in tags" :key="tag" class="resource-tag">{{ tag }}</span>
      </div>
      <div class="mt-auto flex items-center gap-1.5 pt-2.5 text-xs text-ink-muted">
        <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path stroke-linejoin="round" d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-1 1v-9.5a9 9 0 0 1 18 0Z" /></svg>
        <span>{{ character.chat_size ? '聊过的角色' : '开始新对话' }}</span>
        <button
          v-if="compact"
          type="button"
          class="ml-auto rounded px-1.5 py-0.5 transition-colors hover:bg-ink-primary/5"
          :class="isFav ? 'text-warning font-medium' : 'text-ink-muted hover:text-ink-primary'"
          :aria-pressed="isFav"
          @click.stop="emit('toggleFav', character)"
        >
          {{ isFav ? '★ 已收藏' : '☆ 收藏' }}
        </button>
      </div>
    </div>
  </div>
</template>
