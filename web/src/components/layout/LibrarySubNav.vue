<script setup lang="ts">
import { RouterLink, useRoute } from 'vue-router'

const route = useRoute()

const items = [
  { key: 'characters', label: '角色库', to: '/characters' },
  { key: 'stories', label: '故事卡', to: '/stories' },
  { key: 'worlds', label: '世界书', to: '/worlds' },
  { key: 'mods', label: '提示词 MOD', to: '/mods' },
]

function isActive(key: string): boolean {
  return route.name === key
}
</script>

<template>
  <nav
    class="border-b border-border-subtle bg-surface/50"
    aria-label="资料库分类切换"
  >
    <div class="flex w-full max-w-[1680px] items-center gap-1.5 overflow-x-auto px-4 py-2 sm:px-6 md:px-8 lg:px-10 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <RouterLink
        v-for="item in items"
        :key="item.key"
        :to="item.to"
        :aria-current="isActive(item.key) ? 'page' : undefined"
        :class="[
          'shrink-0 rounded-lg px-3.5 py-1.5 text-sm font-medium transition-colors',
          isActive(item.key)
            ? 'bg-brand-500/15 text-brand-200'
            : 'text-ink-secondary hover:bg-ink-primary/[0.06] hover:text-ink-primary',
        ]"
      >
        {{ item.label }}
      </RouterLink>
    </div>
  </nav>
</template>
