
<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink, useRoute, useRouter, type RouteLocationRaw } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import { useBillingStore } from '@/stores/billing'
import { useUiStore } from '@/stores/ui'
import { getNavSection } from '@/lib/navigation'
import { formatPoints } from '@/lib/points'

const route = useRoute()
const router = useRouter()
const session = useSessionStore()
const billing = useBillingStore()
const ui = useUiStore()

const mainNav: Array<{ key: string; label: string; to: string; names: string[]; icon: string }> = [
  {
    key: 'browse',
    label: '探索',
    to: '/browse',
    names: ['browse', 'characterDetail'],
    icon: 'M3.055 11H5a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012 2v2.945M8 3.935V5.5A2.5 2.5 0 0010.5 8h.5a2 2 0 012 2 2 2 0 104 0 2 2 0 012-2h1.064M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
  },
  {
    key: 'create',
    label: '创作',
    to: '/create',
    names: ['create', 'scriptMigration', 'characterNew', 'characterEdit', 'storyNew', 'storyEdit', 'storyDetail'],
    icon: 'M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z',
  },
  {
    key: 'hub',
    label: '社区作品',
    to: '/hub',
    names: ['communityHub', 'communityWork', 'publish'],
    icon: 'M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z',
  },
]

const libraryNav: Array<{ label: string; to: RouteLocationRaw; isActive: () => boolean; icon: string }> = [
  {
    label: '角色库',
    to: '/characters',
    isActive: () => route.name === 'characters',
    icon: 'M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z',
  },
  {
    label: '故事卡',
    to: '/stories',
    isActive: () => route.name === 'stories',
    icon: 'M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10',
  },
  {
    label: '世界书',
    to: '/worlds',
    isActive: () => route.name === 'worlds',
    icon: 'M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253',
  },
  {
    label: '提示词 MOD',
    to: '/mods',
    isActive: () => route.name === 'mods',
    icon: 'M11 4a2 2 0 114 0v1a1 1 0 001 1h3a1 1 0 011 1v3a1 1 0 01-1 1h-1a2 2 0 100 4h1a1 1 0 011 1v3a1 1 0 01-1 1h-3a1 1 0 01-1-1v-1a2 2 0 10-4 0v1a1 1 0 01-1 1H7a1 1 0 01-1-1v-3a1 1 0 00-1-1H4a2 2 0 110-4h1a1 1 0 001-1V7a1 1 0 011-1h3a1 1 0 001-1V4z',
  },
]

const activeMain = computed(() => getNavSection(route.name))
const activeLibrary = computed(() => libraryNav.find((item) => item.isActive())?.label)
const settingsActive = computed(() => route.name === 'settings')
const adminActive = computed(() => route.name === 'admin')
const accountActive = computed(() => route.name === 'account')

function toggleTheme() {
  ui.setTheme(ui.theme === 'dark' ? 'light' : 'dark')
}
</script>

<template>
  <aside class="hidden md:flex h-[100dvh] w-56 lg:w-60 shrink-0 flex-col overflow-y-auto border-r border-border-subtle bg-surface/60 px-4 py-6 sticky top-0">
    <button class="flex items-center gap-3 text-left" aria-label="返回探索" @click="router.push('/browse')">
      <div class="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-gradient text-lg font-bold text-white">
        A
      </div>
      <div class="leading-tight">
        <h1 class="text-xl font-semibold tracking-wide text-ink-primary">AIBAR</h1>
        <p class="text-xs text-ink-muted">选角色，开聊</p>
      </div>
    </button>

    <nav class="mt-9 space-y-1.5" aria-label="主导航">
      <RouterLink
        v-for="item in mainNav"
        :key="item.key"
        :aria-label="item.label"
        :aria-current="activeMain === item.key ? 'page' : undefined"
        :class="[
          'w-full flex items-center gap-3 min-h-11 rounded-xl px-3 py-2.5 text-left text-sm font-semibold transition-all',
          activeMain === item.key
            ? 'bg-brand-500/10 text-brand-200'
            : 'text-ink-secondary hover:bg-ink-primary/[0.06] hover:text-ink-primary',
        ]"
        :to="item.to"
      >
        <svg class="h-5 w-5 shrink-0 opacity-80" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" :d="item.icon" />
        </svg>
        <span>{{ item.label }}</span>
      </RouterLink>
    </nav>

    <nav class="mt-6 space-y-1" aria-label="资料库">
      <p class="px-3 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">资料库</p>
      <div class="mt-1.5 space-y-0.5 pl-1">
        <RouterLink
          v-for="item in libraryNav"
          :key="item.label"
          :aria-label="item.label"
        :aria-current="item.isActive() ? 'page' : undefined"
          :class="[
            'flex w-full items-center gap-3 min-h-10 rounded-xl px-3 py-2 text-left text-sm transition-colors',
            activeLibrary === item.label
              ? 'bg-brand-500/10 text-brand-200'
              : 'text-ink-secondary hover:bg-ink-primary/[0.06] hover:text-ink-primary',
          ]"
          :to="item.to"
        >
          <svg class="h-4 w-4 shrink-0 opacity-70" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" :d="item.icon" />
          </svg>
          {{ item.label }}
        </RouterLink>
      </div>
    </nav>

    <div class="mt-auto space-y-4 border-t border-border-subtle pt-4">
      <button
        :class="[
          'flex w-full items-center gap-3 min-h-11 rounded-xl px-3 py-2.5 text-left text-sm font-semibold transition-colors',
          accountActive
            ? 'bg-brand-500/10 text-brand-200'
            : 'text-ink-secondary hover:bg-ink-primary/[0.06] hover:text-ink-primary',
        ]"
        aria-label="我的账号"
        @click="router.push('/account')"
      >
        <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-gradient text-xs font-semibold text-white">
          {{ session.user?.name?.slice(0, 1) || 'A' }}
        </span>
        <span class="min-w-0 flex-1">
          <span class="block truncate" :class="accountActive ? 'text-brand-100' : 'text-ink-primary'">{{ session.user?.name || '我的账号' }}</span>
          <span class="block truncate text-[11px] text-ink-muted">@{{ session.user?.handle }} · {{ formatPoints(billing.available) }} 积分</span>
        </span>
        <span v-if="session.isAdmin" class="rounded bg-brand-500/10 px-1.5 py-0.5 text-[11px] font-semibold text-brand-300">管理</span>
      </button>

      <button
        v-if="session.isAdmin"
        :class="[
          'flex w-full items-center gap-3 min-h-10 rounded-xl px-3 py-2 text-left text-sm font-semibold transition-colors',
          adminActive
            ? 'bg-brand-500/10 text-brand-200'
            : 'text-ink-secondary hover:bg-ink-primary/[0.06] hover:text-ink-primary',
        ]"
        aria-label="管理后台"
        @click="router.push('/admin')"
      >
        <svg class="h-5 w-5 shrink-0 opacity-75" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
        </svg>
        <span class="flex-1">
          管理后台
          <span class="mt-0.5 block text-[11px] font-normal text-ink-muted">审核 · 额度卡 · 邀请码 · 用户</span>
        </span>
      </button>

      <button
        :class="[
          'flex w-full items-center gap-3 min-h-11 rounded-xl px-3 py-2.5 text-left text-sm font-semibold transition-colors',
          settingsActive
            ? 'bg-brand-500/10 text-brand-200'
            : 'text-ink-secondary hover:bg-ink-primary/[0.06] hover:text-ink-primary',
        ]"
        aria-label="设置"
        @click="router.push('/settings')"
      >
        <svg class="h-5 w-5 shrink-0 opacity-70" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
        </svg>
        <span class="flex-1">
          设置
          <span class="mt-0.5 block text-[11px] font-normal text-ink-muted">
            {{ session.isAdmin ? '模型 · 提示词 · 图像 · 语音' : '提示词 · 身份' }}
          </span>
        </span>
      </button>

      <button
        type="button"
        class="flex w-full items-center gap-3 min-h-10 rounded-xl px-3 py-2 text-left text-sm text-ink-secondary transition-colors hover:bg-ink-primary/[0.06] hover:text-ink-primary"
        :aria-label="ui.theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'"
        @click="toggleTheme"
      >
        <svg v-if="ui.theme === 'dark'" class="h-5 w-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364-.707-.707M6.343 6.343l-.707-.707m12.728 0-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
        </svg>
        <svg v-else class="h-5 w-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
        </svg>
        <span>{{ ui.theme === 'dark' ? '浅色模式' : '深色模式' }}</span>
      </button>
    </div>
  </aside>
</template>
