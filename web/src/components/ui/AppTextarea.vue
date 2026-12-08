<script setup lang="ts">
import { computed, inject, ref, watch, nextTick, onMounted, useAttrs, useId, type ComputedRef } from 'vue'

const props = defineProps<{
  modelValue: string
  placeholder?: string
  rows?: number
  disabled?: boolean
  autoGrow?: boolean
  maxHeight?: number
}>()

defineEmits<{
  'update:modelValue': [value: string]
}>()

const attrs = useAttrs()
const injectedId = inject<ComputedRef<string> | undefined>('aibar-form-field-id', undefined)
const fallbackId = useId()
const resolvedId = computed(() => (attrs.id as string | undefined) || injectedId?.value || fallbackId)

const el = ref<HTMLTextAreaElement>()

function resize() {
  if (!props.autoGrow || !el.value) return
  el.value.style.height = 'auto'
  const max = props.maxHeight ?? 320
  el.value.style.height = Math.min(el.value.scrollHeight, max) + 'px'
}

watch(() => props.modelValue, () => nextTick(resize))
onMounted(() => nextTick(resize))
</script>

<template>
  <textarea
    ref="el"
    :id="resolvedId"
    :name="($attrs.name as string | undefined) || resolvedId"
    :value="modelValue"
    :placeholder="placeholder"
    :rows="rows ?? 4"
    :disabled="disabled"
    class="w-full rounded-xl bg-surface border border-border px-3 py-2 text-base leading-relaxed md:text-sm text-ink-primary placeholder-ink-muted transition-[height,border-color,box-shadow] duration-150 hover:border-border-strong focus:outline-none focus:border-brand-500/70 focus:ring-2 focus:ring-brand-500/30 focus:shadow-glow disabled:opacity-50 disabled:cursor-not-allowed resize-y"
    @input="$emit('update:modelValue', ($event.target as HTMLTextAreaElement).value)"
  />
</template>
