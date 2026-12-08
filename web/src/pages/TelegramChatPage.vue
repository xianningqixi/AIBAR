<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import AppButton from '@/components/ui/AppButton.vue'
import { telegramChatTarget } from '@/lib/telegramHandoff'

const route = useRoute()
const router = useRouter()
const session = useSessionStore()
const busy = ref(false)
const error = ref('')
const expectedAccount = computed(() => typeof route.query.account === 'string' ? route.query.account : '')
const target = computed(() => telegramChatTarget(route.params.avatar, route.query.chat, expectedAccount.value, session.user?.handle || ''))

watch(target, (value) => {
  if (value) void router.replace(value)
}, { immediate: true })

async function switchAccount() {
  busy.value = true
  error.value = ''
  const redirect = route.fullPath
  try {
    await session.logout()
    await router.replace({ path: '/login', query: { redirect } })
  } catch {
    error.value = '切换账号失败，请重试。'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="mx-auto max-w-lg space-y-5 px-6 py-16">
    <h1 class="text-xl font-semibold text-ink-primary">接续 Telegram 聊天</h1>
    <p v-if="!expectedAccount" class="text-sm text-ink-secondary">链接缺少账号信息，请回到 Telegram 发送 /web 获取新链接。</p>
    <template v-else-if="!target">
      <p class="text-sm leading-7 text-ink-secondary">
        这份聊天属于账号 <strong>{{ expectedAccount }}</strong>，当前登录的是 {{ session.user?.handle }}。
        请使用对应账号登录以打开原有角色和存档。
      </p>
      <AppButton :disabled="busy" @click="switchAccount">{{ busy ? '正在切换…' : '切换账号' }}</AppButton>
    </template>
    <p v-else class="text-sm text-ink-secondary">正在打开聊天…</p>
    <p v-if="error" role="alert" class="text-sm text-danger-strong">{{ error }}</p>
  </main>
</template>
