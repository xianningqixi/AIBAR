<script setup lang="ts">
import type { Character } from '@/api/types'
import type { CharacterRuntimeAnalysis } from '@/lib/characterRuntime'

defineProps<{ character: Character; analysis: CharacterRuntimeAnalysis }>()
</script>

<template>
    <div class="space-y-4">
      <div class="rounded-md border border-warning/40 bg-warning/10 px-4 py-3">
        <p class="text-sm font-medium text-ink-primary">「{{ character.name }}」依赖完整的 SillyTavern 运行时</p>
        <p class="mt-1 text-xs leading-5 text-ink-secondary">
          确认后会启用这张卡内的正则和脚本，并交给 ST 处理世界书、变量、消息事件和交互界面。
        </p>
      </div>

      <div>
        <h4 class="text-xs font-semibold text-ink-muted">检测到的能力</h4>
        <div class="mt-2 flex flex-wrap gap-2">
          <span
            v-for="capability in analysis.capabilities"
            :key="capability.id"
            class="rounded bg-surface-sunken px-2.5 py-1 text-xs text-ink-secondary ring-1 ring-border-subtle"
          >
            {{ capability.label }}<template v-if="capability.count"> · {{ capability.count }}</template>
          </span>
        </div>
      </div>

      <div
        v-if="analysis.risk !== 'content'"
        class="rounded-md border border-danger/40 bg-danger/10 px-4 py-3 text-xs leading-5 text-danger-strong"
      >
        这张卡包含可执行脚本<template v-if="analysis.usesRemoteCode">，并可能加载远程代码</template>。脚本会在你的 ST 账号环境中运行，只在你信任卡片来源时继续。
      </div>

      <p class="text-xs leading-5 text-ink-muted">
        进入后会沿用当前选择的共享模型，无需重新填写 API；可用顶部的“返回 AIBAR”回到这里。普通角色卡仍继续使用 AIBAR 原生聊天。
      </p>
    </div>
</template>
