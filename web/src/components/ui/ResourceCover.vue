<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { sharedPrivacyBlur } from '@/stores/ui'

const props = defineProps<{
  src?: string
  title: string
  kind?: 'character' | 'story' | 'mod'
  eager?: boolean
  unblurred?: boolean
}>()
const privacyBlurred = computed(() => sharedPrivacyBlur.value && !props.unblurred)
const failed = ref(false)
const loaded = ref(false)
const imgRef = ref<HTMLImageElement | null>(null)

const safeSrc = computed(() => {
  const value = (props.src || '').trim()
  if (!value) return ''
  if (value.startsWith('data:image/')) return value
  if (value.startsWith('/') && !value.startsWith('//') && !value.includes('\\')) return value
  try {
    const parsed = new URL(value, window.location.origin)
    return parsed.origin === window.location.origin ? value : ''
  } catch {
    return ''
  }
})

watch(() => safeSrc.value, () => {
  failed.value = false
  loaded.value = Boolean(imgRef.value?.complete && imgRef.value.naturalWidth > 0)
})

function handleLoad() {
  loaded.value = true
}

function handleError() {
  failed.value = true
  loaded.value = true
}
</script>

<template>
  <div class="relative isolate overflow-hidden bg-surface-sunken">
    <template v-if="safeSrc && !failed && kind !== 'mod'">
      <div v-if="!loaded" class="skeleton absolute inset-0" aria-hidden="true" />
      <img
        ref="imgRef"
        :key="safeSrc"
        :src="safeSrc"
        alt=""
        class="h-full w-full object-cover transition-[transform,opacity,filter] duration-300 group-hover:scale-[1.035]"
        :class="[
          loaded ? 'opacity-100' : 'opacity-0',
          privacyBlurred ? 'blur-md hover:blur-none group-hover:blur-none' : '',
        ]"
        :loading="eager ? 'eager' : 'lazy'"
        :fetchpriority="eager ? 'high' : 'auto'"
        decoding="async"
        @load="handleLoad"
        @error="handleError"
      />
    </template>
    <div v-else class="flex h-full min-h-0 flex-col items-center justify-center gap-3 bg-brand-soft p-3 text-brand-300" aria-hidden="true">
      <svg v-if="kind === 'mod'" class="h-10 w-10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
        <path stroke-linecap="round" stroke-linejoin="round" d="m8 9-4 3 4 3m8-6 4 3-4 3M13 5l-2 14" />
      </svg>
      <span v-else class="text-4xl font-medium opacity-70">{{ title.trim().slice(0, 1) || 'A' }}</span>
      <span v-if="kind === 'mod'" class="text-xs tracking-widest">提示词 MOD</span>
    </div>
    <slot />
  </div>
</template>
