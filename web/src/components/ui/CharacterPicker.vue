<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Character } from '@/api/types'
import { characterCover, getCharacterTags } from '@/lib/characterMeta'
import { zhCollator } from '@/lib/browseCharacters'
import { sharedPrivacyBlur } from '@/stores/ui'
import AppDialog from './AppDialog.vue'
import AppButton from './AppButton.vue'
import SearchInput from './SearchInput.vue'

const PICKER_BATCH = 60

const props = withDefaults(defineProps<{
  modelValue: string
  characters: Character[]
  disabled?: boolean
  placeholder?: string
  title?: string
}>(), {
  disabled: false,
  placeholder: '请选择角色…',
  title: '选择角色',
})

const emit = defineEmits<{
  'update:modelValue': [avatar: string]
}>()

const open = ref(false)
const query = ref('')
const visibleCount = ref(PICKER_BATCH)
const brokenThumbs = ref<Record<string, boolean>>({})

watch([open, query], () => {
  visibleCount.value = PICKER_BATCH
})

const duplicateNames = computed(() => {
  const counts = new Map<string, number>()
  for (const c of props.characters) {
    counts.set(c.name, (counts.get(c.name) || 0) + 1)
  }
  const dup = new Set<string>()
  for (const [name, count] of counts.entries()) {
    if (count > 1) dup.add(name)
  }
  return dup
})

const selectedCharacter = computed(() =>
  props.characters.find((c) => c.avatar === props.modelValue) || null,
)

const orderedCharacters = computed(() => {
  return [...props.characters].sort((a, b) => (
    Number(b.fav === 'true') - Number(a.fav === 'true')
    || zhCollator.compare(a.name, b.name)
    || zhCollator.compare(a.avatar, b.avatar)
  ))
})

const filteredCharacters = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return orderedCharacters.value
  return orderedCharacters.value.filter((c) => {
    const tags = getCharacterTags(c)
    const creator = c.data?.creator || ''
    return (
      c.name.toLowerCase().includes(q)
      || c.avatar.toLowerCase().includes(q)
      || creator.toLowerCase().includes(q)
      || tags.some((t) => t.toLowerCase().includes(q))
    )
  })
})

const visibleCharacters = computed(() =>
  filteredCharacters.value.slice(0, visibleCount.value),
)

function selectCharacter(character: Character) {
  emit('update:modelValue', character.avatar)
  open.value = false
  query.value = ''
}

function openPicker() {
  if (props.disabled) return
  open.value = true
}

function onListScroll(e: Event) {
  const el = e.target as HTMLElement
  if (!el) return
  if (
    visibleCount.value < filteredCharacters.value.length
    && el.scrollTop + el.clientHeight >= el.scrollHeight - 160
  ) {
    visibleCount.value += PICKER_BATCH
  }
}
</script>

<template>
  <div>
    <button
      type="button"
      :disabled="disabled"
      class="flex min-h-11 w-full items-center justify-between gap-2.5 rounded-xl border border-border bg-surface px-3 py-2 text-left text-sm text-ink-primary transition-colors hover:border-border-strong focus:border-brand-500/70 focus:outline-none focus:ring-2 focus:ring-brand-500/30 disabled:cursor-not-allowed disabled:opacity-55"
      aria-haspopup="dialog"
      :aria-expanded="open"
      @click="openPicker"
    >
      <div v-if="selectedCharacter" class="flex min-w-0 flex-1 items-center gap-2.5">
        <img
          v-if="selectedCharacter.avatar && selectedCharacter.avatar !== 'none' && !brokenThumbs[selectedCharacter.avatar]"
          :src="characterCover(selectedCharacter.avatar, 'avatar', selectedCharacter.content_hash)"
          alt=""
          loading="lazy"
          class="h-7 w-7 shrink-0 rounded-lg object-cover ring-1 ring-border-subtle transition"
          :class="sharedPrivacyBlur ? 'blur-sm hover:blur-none' : ''"
          @error="brokenThumbs[selectedCharacter.avatar] = true"
        />
        <div
          v-else
          class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-xs font-semibold text-brand-300"
        >
          {{ (selectedCharacter.name || '角').slice(0, 1) }}
        </div>
        <span class="truncate font-medium text-ink-primary">{{ selectedCharacter.name }}</span>
        <span v-if="selectedCharacter.fav === 'true'" class="shrink-0 text-xs text-accent-400">★</span>
        <span
          v-if="duplicateNames.has(selectedCharacter.name)"
          class="truncate text-xs text-ink-muted"
        >
          ({{ selectedCharacter.avatar }})
        </span>
      </div>
      <span v-else class="truncate text-ink-muted">{{ placeholder }}</span>
      <svg class="h-4 w-4 shrink-0 text-ink-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <path stroke-linecap="round" stroke-linejoin="round" d="m7 10 5 5 5-5" />
      </svg>
    </button>

    <AppDialog v-model="open" :title="title" size="md">
      <div class="space-y-3">
        <SearchInput
          v-model="query"
          placeholder="搜索名称、标签、作者或文件名…"
        />
        <div class="flex items-center justify-between text-xs text-ink-muted">
          <span>匹配 {{ filteredCharacters.length }} / {{ characters.length }} 个角色</span>
          <span v-if="selectedCharacter">当前：{{ selectedCharacter.name }}</span>
        </div>

        <div
          v-if="filteredCharacters.length === 0"
          class="rounded-xl border border-border-subtle bg-surface-sunken py-8 text-center text-xs text-ink-muted"
        >
          没有找到匹配的角色
        </div>

        <div
          v-else
          class="max-h-[54vh] space-y-1.5 overflow-y-auto pr-1"
          @scroll.passive="onListScroll"
        >
          <button
            v-for="item in visibleCharacters"
            :key="item.avatar"
            type="button"
            class="group flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors"
            :class="item.avatar === modelValue
              ? 'border-brand-500/50 bg-brand-500/10'
              : 'border-border-subtle bg-surface hover:border-brand-500/30 hover:bg-surface-sunken'"
            @click="selectCharacter(item)"
          >
            <img
              v-if="item.avatar && item.avatar !== 'none' && !brokenThumbs[item.avatar]"
              :src="characterCover(item.avatar, 'avatar', item.content_hash)"
              alt=""
              loading="lazy"
              class="h-10 w-10 shrink-0 rounded-lg object-cover ring-1 ring-border-subtle transition"
              :class="sharedPrivacyBlur ? 'blur-md group-hover:blur-none' : ''"
              @error="brokenThumbs[item.avatar] = true"
            />
            <div
              v-else
              class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-sm font-semibold text-brand-300"
            >
              {{ (item.name || '角').slice(0, 1) }}
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5">
                <span class="truncate text-sm font-semibold text-ink-primary">{{ item.name }}</span>
                <span v-if="item.fav === 'true'" class="shrink-0 text-xs text-accent-400" title="已收藏">★</span>
                <span
                  v-if="item.avatar === modelValue"
                  class="ml-auto shrink-0 rounded bg-brand-500/15 px-1.5 py-0.5 text-[10px] font-medium text-brand-300"
                >
                  已选
                </span>
              </div>
              <div class="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
                <span v-if="duplicateNames.has(item.name)" class="truncate font-mono">{{ item.avatar }}</span>
                <span v-if="item.data?.creator" class="truncate">作者 · {{ item.data.creator }}</span>
                <span
                  v-for="tag in getCharacterTags(item).slice(0, 3)"
                  :key="tag"
                  class="rounded bg-brand-500/10 px-1.5 py-0.5 text-[10px] text-brand-300"
                >
                  {{ tag }}
                </span>
              </div>
            </div>
          </button>

          <div v-if="filteredCharacters.length > visibleCount" class="pt-2 text-center">
            <AppButton size="sm" variant="secondary" @click="visibleCount += PICKER_BATCH">
              加载更多（已显示 {{ visibleCharacters.length }} / {{ filteredCharacters.length }}）
            </AppButton>
          </div>
        </div>
      </div>
    </AppDialog>
  </div>
</template>
