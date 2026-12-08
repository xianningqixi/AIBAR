<script setup lang="ts">
import type { Character } from '@/api/types'
import type { CharacterRuntimeAnalysis } from '@/lib/characterRuntime'
import AppButton from '@/components/ui/AppButton.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import StCompatibilityNotice from './StCompatibilityNotice.vue'

defineProps<{
  modelValue: boolean
  character: Character | null
  analysis: CharacterRuntimeAnalysis | null
  busy?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  confirm: []
}>()
</script>

<template>
  <AppDialog
    :model-value="modelValue"
    title="使用 ST 兼容模式"
    size="lg"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <StCompatibilityNotice v-if="character && analysis" :character="character" :analysis="analysis" />

    <template #footer>
      <AppButton variant="secondary" :disabled="busy" @click="emit('update:modelValue', false)">取消</AppButton>
      <AppButton :disabled="busy" @click="emit('confirm')">
        {{ busy ? '正在交接…' : '确认并进入' }}
      </AppButton>
    </template>
  </AppDialog>
</template>
