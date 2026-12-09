<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import { ApiError } from '@/api/client'
import AppButton from '@/components/ui/AppButton.vue'
import AppFormField from '@/components/ui/AppFormField.vue'
import AppInput from '@/components/ui/AppInput.vue'

const route = useRoute()
const router = useRouter()
const session = useSessionStore()

const handle = ref('')
const password = ref('')
const showPassword = ref(false)
const loading = ref(false)
const error = ref('')
const pendingRequestId = ref('')

onMounted(() => {
  if (typeof route.query.handle === 'string' && route.query.handle.trim()) {
    handle.value = route.query.handle.trim()
  }
})

function resolveSafeRedirect(raw: unknown): string {
  if (typeof raw !== 'string') return '/browse'
  const candidate = raw.trim()
  if (
    !candidate.startsWith('/')
    || candidate.startsWith('//')
    || candidate.includes('\\')
    || Array.from(candidate).some((ch) => ch.charCodeAt(0) <= 0x1f)
    || /^\/(?:login|register)(?:[/?#]|$)/i.test(candidate)
  ) {
    return '/browse'
  }
  return candidate
}

function viewPendingProgress() {
  if (pendingRequestId.value) {
    localStorage.setItem('aibar_registration_id', pendingRequestId.value)
  }
  void router.push('/register')
}

async function submit() {
  if (!handle.value.trim()) {
    error.value = '请输入登录账号'
    return
  }
  loading.value = true
  error.value = ''
  pendingRequestId.value = ''
  try {
    await session.login(handle.value.trim(), password.value)
    await router.replace(resolveSafeRedirect(route.query.redirect))
  } catch (e: unknown) {
    if (e instanceof ApiError) {
      if (e.status === 429) {
        error.value = '尝试次数过多，请稍后再试'
      } else if (e.status >= 500) {
        error.value = '服务器暂时繁忙，请稍后重试'
      } else {
        let code = ''
        let requestId = ''
        try {
          const parsed = JSON.parse(e.body) as { code?: string; requestId?: string; error?: string }
          code = String(parsed?.code || '')
          requestId = String(parsed?.requestId || '')
        } catch {
          // Non-JSON error body
        }
        if (code === 'REGISTRATION_PENDING') {
          pendingRequestId.value = requestId
          error.value = '该账号正在等待管理员审核，审核通过后即可登录'
        } else if (/disabled/i.test(e.body)) {
          error.value = '该账号已被停用，请联系管理员'
        } else {
          error.value = '账号或密码不正确'
        }
      }
    } else {
      error.value = '网络连接失败，请检查网络后重试'
    }
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <main class="grid min-h-[100dvh] bg-bg lg:grid-cols-[minmax(0,1fr)_28rem]">
    <section class="relative hidden overflow-hidden border-r border-border bg-surface-sunken lg:block">
      <div class="absolute inset-0 bg-hero-radial opacity-80" />
      <div class="absolute inset-0 opacity-60 [background-image:linear-gradient(rgb(var(--c-brand-500)/0.07)_1px,transparent_1px),linear-gradient(90deg,rgb(var(--c-brand-500)/0.07)_1px,transparent_1px)] [background-size:40px_40px]" />
      <div class="relative flex h-full flex-col justify-between p-10">
        <div class="flex items-center gap-3">
          <span class="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-gradient text-lg font-bold text-white">A</span>
          <span class="text-xl font-semibold">AIBAR</span>
        </div>
        <div class="max-w-xl">
          <p class="text-sm font-semibold text-brand-300">沉浸式角色扮演与互动故事</p>
          <h1 class="mt-4 text-4xl font-semibold leading-tight">挑选喜欢的角色与开局，随时开启专属剧情。</h1>
          <p class="mt-4 max-w-lg text-base leading-relaxed text-ink-secondary">逛社区发现优质角色卡、用一句话 AI 起草原创设定；所有故事存档与角色记忆仅属于你的独立空间。</p>
        </div>
        <p class="text-xs text-ink-muted">AIBAR · 角色与互动故事空间</p>
      </div>
    </section>

    <section class="flex items-center px-6 py-10 sm:px-10">
      <div class="mx-auto w-full max-w-md">
        <div class="mb-8 flex items-center gap-3 lg:hidden">
          <span class="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-gradient text-lg font-bold text-white">A</span>
          <span class="text-xl font-semibold text-ink-primary">AIBAR</span>
        </div>
        <p class="text-xs font-semibold text-brand-300">欢迎来到 AIBAR</p>
        <h2 class="mt-2 text-2xl font-semibold text-ink-primary">登录账号</h2>

        <form class="mt-8 space-y-4" @submit.prevent="submit">
          <AppFormField label="账号" for="login-handle" required>
            <AppInput id="login-handle" v-model="handle" name="username" autocomplete="username" placeholder="例如 player-1" />
          </AppFormField>
          <AppFormField label="密码" for="login-password" hint="首次初始化的未设密账号可直接留空登录">
            <div class="relative">
              <AppInput
                id="login-password"
                v-model="password"
                name="password"
                :type="showPassword ? 'text' : 'password'"
                autocomplete="current-password"
                placeholder="输入登录密码"
                class="pr-14"
              />
              <button
                type="button"
                class="absolute inset-y-0 right-2 my-auto h-7 rounded px-2 text-xs text-ink-muted hover:text-ink-primary"
                :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                @click="showPassword = !showPassword"
              >
                {{ showPassword ? '隐藏' : '显示' }}
              </button>
            </div>
          </AppFormField>
          <div v-if="error" class="rounded-lg border border-danger/20 bg-danger-soft px-3 py-2.5 text-sm text-danger-strong">
            <p class="flex items-start gap-2">
              <svg class="mt-0.5 h-4 w-4 shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path fill-rule="evenodd" d="M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-7 4a1 1 0 1 1-2 0 1 1 0 0 1 2 0Zm-1-9a1 1 0 0 0-1 1v4a1 1 0 1 0 2 0V6a1 1 0 0 0-1-1Z" clip-rule="evenodd" />
              </svg>
              <span>{{ error }}</span>
            </p>
            <button
              v-if="pendingRequestId"
              type="button"
              class="mt-2 ml-6 text-xs font-semibold text-brand-300 underline hover:text-brand-200"
              @click="viewPendingProgress"
            >
              查看审核进度 →
            </button>
          </div>
          <AppButton class="w-full" type="submit" size="lg" :loading="loading" :disabled="loading">
            登录
          </AppButton>
        </form>

        <div v-if="session.registrationEnabled" class="mt-6 flex items-center justify-between border-t border-border-subtle pt-5 text-sm text-ink-muted">
          <span>还没有账号？</span>
          <button type="button" class="font-medium text-brand-300 hover:text-brand-200" @click="router.push('/register')">注册新账号 →</button>
        </div>
        <p v-else class="mt-6 border-t border-border-subtle pt-5 text-sm text-ink-muted">当前仅开放已有账号登录。</p>
      </div>
    </section>
  </main>
</template>
