<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  getRegistrationStatus,
  registerUser,
  type RegistrationRequest,
} from '@/api/auth'
import AppButton from '@/components/ui/AppButton.vue'
import AppFormField from '@/components/ui/AppFormField.vue'
import AppInput from '@/components/ui/AppInput.vue'
import { getApiErrorMessage } from '@/api/client'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { confirmDialog } from '@/composables/useDialog'

const STORAGE_KEY = 'aibar_registration_id'
const HANDLE_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const router = useRouter()
const session = useSessionStore()
const ui = useUiStore()

const inviteCode = ref('')
const handle = ref('')
const name = ref('')
const password = ref('')
const confirmPassword = ref('')
const showLookup = ref(false)
const lookupId = ref('')
const loading = ref(false)
const checking = ref(false)
const error = ref('')
const request = ref<RegistrationRequest | null>(null)

const handleValidationMessage = computed(() => {
  const raw = handle.value.trim()
  if (!raw) return ''
  if (raw.includes('_')) return '不支持下划线（_），请改用短横线（-），例如 player-1'
  if (/\s/.test(raw)) return '账号不能包含空格，请使用短横线（-）连接'
  if (!HANDLE_PATTERN.test(raw.toLowerCase())) {
    return '账号仅支持英文字母、数字与单个短横线（-），且不能以短横线开头或结尾'
  }
  if (raw.length > 64) return '账号长度不能超过 64 位'
  return ''
})

const statusMeta = computed(() => {
  if (request.value?.status === 'approved') return { label: '注册成功', color: 'success' as const }
  if (request.value?.status === 'rejected') return { label: '申请未通过', color: 'danger' as const }
  return { label: '等待管理员审核', color: 'warning' as const }
})

const statusLabel = computed(() => statusMeta.value.label)

const statusCardClass = computed(() => {
  const map = {
    success: 'border-success bg-success-soft text-success-strong',
    danger: 'border-danger bg-danger-soft text-danger-strong',
    warning: 'border-warning bg-warning-soft text-warning-strong',
  }
  return map[statusMeta.value.color]
})

function readStoredRequestId(): string {
  return localStorage.getItem(STORAGE_KEY) || sessionStorage.getItem(STORAGE_KEY) || ''
}

function writeStoredRequestId(id: string) {
  localStorage.setItem(STORAGE_KEY, id)
  sessionStorage.removeItem(STORAGE_KEY)
}

function clearStoredRequestId() {
  localStorage.removeItem(STORAGE_KEY)
  sessionStorage.removeItem(STORAGE_KEY)
}

async function copyRequestId() {
  if (!request.value?.id) return
  try {
    await navigator.clipboard.writeText(request.value.id)
    ui.addToast('申请编号已复制', 'success')
  } catch {
    ui.addToast(`申请编号：${request.value.id}`, 'info', 5000)
  }
}

async function submit() {
  error.value = ''
  const normalizedHandle = handle.value.trim().toLowerCase()
  if (!normalizedHandle) {
    error.value = '请填写登录账号'
    return
  }
  if (handleValidationMessage.value) {
    error.value = handleValidationMessage.value
    return
  }
  if (!name.value.trim()) {
    error.value = '请填写显示昵称'
    return
  }
  if (password.value !== confirmPassword.value) {
    error.value = '两次输入的密码不一致'
    return
  }
  if (password.value.length < 8) {
    error.value = '密码至少需要 8 位'
    return
  }
  loading.value = true
  try {
    const created = await registerUser({
      inviteCode: inviteCode.value.trim(),
      handle: normalizedHandle,
      name: name.value.trim(),
      password: password.value,
    })
    if (created.status === 'approved') {
      clearStoredRequestId()
      try {
        await session.login(created.handle, password.value)
        ui.addToast(`欢迎加入，${created.name}！`, 'success')
        await router.replace('/browse')
        return
      } catch {
        request.value = created
      }
    } else {
      request.value = created
      writeStoredRequestId(created.id)
    }
  } catch (e: unknown) {
    error.value = getApiErrorMessage(e, '提交申请失败')
  } finally {
    loading.value = false
  }
}

async function refreshStatus(manual = false) {
  const id = (manual && lookupId.value.trim()) || request.value?.id || readStoredRequestId()
  if (!id) return
  checking.value = true
  error.value = ''
  try {
    const latest = await getRegistrationStatus(id)
    request.value = latest
    if (latest.status === 'approved') {
      clearStoredRequestId()
    } else {
      writeStoredRequestId(latest.id)
    }
    if (manual) {
      ui.addToast(`当前状态：${latest.status === 'approved' ? '审核已通过，现在可以登录' : latest.status === 'rejected' ? '申请未通过' : '仍在等待管理员审核'}`, 'info')
    }
  } catch {
    if (manual) {
      error.value = '没有找到对应的申请记录，请核对申请编号'
    } else {
      clearStoredRequestId()
    }
  } finally {
    checking.value = false
  }
}

async function resetRequest() {
  if (request.value?.status === 'pending') {
    const confirmed = await confirmDialog({
      title: '清除本地待审记录？',
      message: '清除后本页将返回注册表单（后台的待审核申请不会被撤销，请先复制保存申请编号以便随时查询）。',
      confirmText: '确认清除',
      cancelText: '保留',
    })
    if (!confirmed) return
  }
  request.value = null
  clearStoredRequestId()
}

void refreshStatus(false)
</script>

<template>
  <main class="flex min-h-[100dvh] items-center bg-bg px-6 py-10 sm:px-10">
    <div class="mx-auto w-full max-w-md">
      <button type="button" class="mb-8 flex items-center gap-3" @click="router.push('/login')">
        <span class="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-gradient text-lg font-bold text-white">A</span>
        <span class="text-xl font-semibold text-ink-primary">AIBAR</span>
      </button>

      <section class="rounded-xl border border-border bg-surface p-6 shadow-sm sm:p-8">
        <template v-if="request">
          <p class="text-xs font-semibold text-brand-300">
            {{ request.status === 'approved' ? '账号已开通' : '注册审核进度' }}
          </p>
          <div class="mt-3 rounded-xl border-l-4 p-4" :class="statusCardClass">
            <div class="flex items-center gap-2">
              <svg class="h-5 w-5 shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path v-if="request.status === 'approved'" fill-rule="evenodd" d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm3.857-9.809a.75.75 0 0 0-1.214-.882l-3.483 4.79-1.88-1.88a.75.75 0 1 0-1.06 1.061l2.5 2.5a.75.75 0 0 0 1.137-.089l4-5.5Z" clip-rule="evenodd" />
                <path v-else-if="request.status === 'rejected'" fill-rule="evenodd" d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM8.28 7.22a.75.75 0 0 0-1.06 1.06L8.94 10l-1.72 1.72a.75.75 0 1 0 1.06 1.06L10 11.06l1.72 1.72a.75.75 0 1 0 1.06-1.06L11.06 10l1.72-1.72a.75.75 0 0 0-1.06-1.06L10 8.94 8.28 7.22Z" clip-rule="evenodd" />
                <path v-else fill-rule="evenodd" d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm1-12a1 1 0 1 0-2 0v4a1 1 0 0 0 .293.707l2.828 2.829a1 1 0 1 0 1.415-1.415L11 9.586V6Z" clip-rule="evenodd" />
              </svg>
              <span class="font-semibold">{{ statusLabel }}</span>
            </div>
            <p v-if="request.status === 'pending'" class="mt-1.5 text-xs opacity-90">
              管理员审核通过后，你就可以直接使用该账号与密码登录。
            </p>
          </div>
          <dl class="mt-6 divide-y divide-border-subtle rounded-lg border border-border-subtle">
            <div class="flex justify-between gap-4 px-4 py-3 text-sm">
              <dt class="text-ink-muted">登录账号</dt>
              <dd class="font-medium text-ink-primary">{{ request.handle }}</dd>
            </div>
            <div class="flex items-center justify-between gap-3 px-4 py-3 text-sm">
              <dt class="shrink-0 text-ink-muted">申请编号</dt>
              <dd class="flex min-w-0 items-center gap-2">
                <span class="truncate font-mono text-xs text-ink-secondary" :title="request.id">{{ request.id }}</span>
                <button
                  type="button"
                  class="shrink-0 rounded border border-border px-2 py-0.5 text-xs text-brand-300 hover:bg-surface-sunken"
                  @click="copyRequestId"
                >
                  复制
                </button>
              </dd>
            </div>
          </dl>
          <p v-if="request.reviewNote" class="mt-4 rounded-lg bg-surface-sunken px-3 py-2 text-sm text-ink-secondary">
            审核说明：{{ request.reviewNote }}
          </p>
          <div class="mt-6 flex flex-wrap gap-3">
            <AppButton
              v-if="request.status === 'approved'"
              class="flex-1"
              @click="router.push({ path: '/login', query: { handle: request.handle } })"
            >
              前往登录
            </AppButton>
            <template v-else>
              <AppButton variant="secondary" class="flex-1" :loading="checking" @click="refreshStatus(true)">
                刷新审核状态
              </AppButton>
              <AppButton variant="ghost" @click="router.push({ path: '/login', query: { handle: request.handle } })">
                返回登录
              </AppButton>
              <AppButton variant="ghost" @click="resetRequest">
                {{ request.status === 'rejected' ? '重新申请' : '切换其他申请' }}
              </AppButton>
            </template>
          </div>
        </template>

        <template v-else>
          <p class="text-xs font-semibold text-brand-300">创建账号</p>
          <h1 class="mt-2 text-2xl font-semibold text-ink-primary">注册 AIBAR</h1>
          <form class="mt-8 space-y-4" @submit.prevent="submit">
            <AppFormField label="邀请码（选填）" hint="填写有效邀请码可立即开通并自动登录；留空则提交管理员审核">
              <AppInput v-model="inviteCode" autocomplete="off" placeholder="AIBAR-XXXXXXXXXXXX" />
            </AppFormField>
            <div class="grid gap-4 sm:grid-cols-2">
              <AppFormField
                label="登录账号"
                :hint="handleValidationMessage || '小写字母、数字或短横线（-）'"
                :error="handleValidationMessage"
                required
              >
                <AppInput v-model="handle" name="username" autocomplete="username" placeholder="例如 player-1" />
              </AppFormField>
              <AppFormField label="显示昵称" hint="作为聊天中的默认玩家称呼" required>
                <AppInput v-model="name" name="nickname" autocomplete="nickname" placeholder="例如 林旅人" />
              </AppFormField>
            </div>
            <AppFormField label="密码" required>
              <AppInput v-model="password" name="new-password" type="password" autocomplete="new-password" placeholder="至少 8 位" />
            </AppFormField>
            <AppFormField label="确认密码" required>
              <AppInput v-model="confirmPassword" name="confirm-password" type="password" autocomplete="new-password" placeholder="再次输入密码" />
            </AppFormField>
            <p v-if="error" class="flex items-start gap-2 rounded-lg border border-danger/20 bg-danger-soft px-3 py-2 text-sm text-danger-strong">
              <svg class="mt-0.5 h-4 w-4 shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path fill-rule="evenodd" d="M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-7 4a1 1 0 1 1-2 0 1 1 0 0 1 2 0Zm-1-9a1 1 0 0 0-1 1v4a1 1 0 1 0 2 0V6a1 1 0 0 0-1-1Z" clip-rule="evenodd" />
              </svg>
              {{ error }}
            </p>
            <AppButton class="w-full" type="submit" size="lg" :loading="loading">
              {{ inviteCode.trim() ? '使用邀请码注册并进入' : '提交注册申请' }}
            </AppButton>
          </form>

          <div class="mt-6 space-y-3 border-t border-border-subtle pt-5 text-sm text-ink-muted">
            <div class="flex items-center justify-between">
              <span>已有账号？</span>
              <button type="button" class="font-medium text-brand-300 hover:text-brand-200" @click="router.push('/login')">返回登录 →</button>
            </div>
            <div>
              <button
                type="button"
                class="text-xs text-ink-muted underline hover:text-ink-secondary"
                @click="showLookup = !showLookup"
              >
                {{ showLookup ? '收起审核进度查询' : '已提交过申请？凭申请编号查询进度' }}
              </button>
              <form v-if="showLookup" class="mt-2.5 flex gap-2" @submit.prevent="refreshStatus(true)">
                <AppInput v-model="lookupId" class="flex-1" placeholder="粘贴申请编号（UUID）" />
                <AppButton type="submit" size="sm" variant="secondary" :loading="checking">查询</AppButton>
              </form>
            </div>
          </div>
        </template>
      </section>
    </div>
  </main>
</template>
