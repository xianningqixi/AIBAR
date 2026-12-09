
<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { changePassword } from '@/api/auth'
import { useAsyncAction } from '@/composables/useAsyncAction'
import { useBillingStore } from '@/stores/billing'
import { formatPoints } from '@/lib/points'
import { formatDateTime } from '@/lib/format'
import AppButton from '@/components/ui/AppButton.vue'
import AppFormField from '@/components/ui/AppFormField.vue'
import AppInput from '@/components/ui/AppInput.vue'
import AppCard from '@/components/ui/AppCard.vue'
import AppPageHeader from '@/components/ui/AppPageHeader.vue'

const router = useRouter()
const session = useSessionStore()
const ui = useUiStore()
const billing = useBillingStore()
const redeemCode = ref('')
const password = reactive({ current: '', next: '', confirm: '' })
const LEDGER_PAGE_SIZE = 10
const ledgerPage = ref(1)

const ledgerTotalPages = computed(() => Math.max(1, Math.ceil(billing.ledger.length / LEDGER_PAGE_SIZE)))
const paginatedLedger = computed(() => {
  const start = (ledgerPage.value - 1) * LEDGER_PAGE_SIZE
  return billing.ledger.slice(start, start + LEDGER_PAGE_SIZE)
})

async function logout() {
  await session.logout()
  router.replace('/login')
}

// loading/try/catch/toast 骨架统一交给 useAsyncAction，页面只保留业务分支
const { loading: saving, run: savePassword } = useAsyncAction(async () => {
  if (!session.user) return
  if (password.next.length < 8) {
    ui.addToast('新密码至少需要 8 位', 'warning')
    return
  }
  if (password.next !== password.confirm) {
    ui.addToast('两次输入的新密码不一致', 'warning')
    return
  }
  await changePassword(session.user.handle, password.current, password.next)
  password.current = ''
  password.next = ''
  password.confirm = ''
  await session.refreshUser()
  ui.addToast('密码已更新', 'success')
}, { errorPrefix: '密码更新失败' })

function ledgerLabel(entry: { kind: string; detail?: Record<string, unknown> }): string {
  const { kind, detail } = entry
  if (kind === 'signup_bonus') return '新用户初始赠送'
  if (kind === 'redemption') return '额度卡兑换'
  if (kind === 'generation') {
    const purpose = String(detail?.purpose || 'chat')
    const charName = typeof detail?.characterName === 'string' && detail.characterName.trim()
      ? detail.characterName.trim()
      : ''
    const modelName = typeof detail?.modelName === 'string' && detail.modelName.trim()
      ? detail.modelName.trim()
      : ''
    const purposeMap: Record<string, string> = {
      chat: '角色对话',
      regenerate: '重新生成回复',
      memory: '自动记忆整理',
      draft: 'AI 辅助起草',
      reply_draft: 'AI 拟回复建议',
      test: '试聊测试',
    }
    const base = purposeMap[purpose] || '模型生成'
    return [base, charName, modelName].filter(Boolean).join(' · ')
  }
  return kind
}

function ledgerTokenHint(detail?: Record<string, unknown>): string {
  const inTok = Number(detail?.inputTokens || 0)
  const outTok = Number(detail?.outputTokens || 0)
  if (!inTok && !outTok) return ''
  return ` · 输入 ${inTok.toLocaleString('en-US')} / 输出 ${outTok.toLocaleString('en-US')} tokens`
}

function toggleTheme() {
  ui.setTheme(ui.theme === 'dark' ? 'light' : 'dark')
}

const { loading: redeeming, run: redeem } = useAsyncAction(async () => {
  const code = redeemCode.value.trim()
  if (!code) {
    ui.addToast('请输入额度卡兑换码', 'warning')
    return
  }
  await billing.redeem(code)
  redeemCode.value = ''
  ui.addToast('积分已到账', 'success')
}, { errorPrefix: '兑换失败' })

const { run: loadBilling } = useAsyncAction(() => billing.load(), { errorPrefix: '积分加载失败' })
onMounted(loadBilling)
</script>

<template>
  <div class="min-h-[100dvh] bg-bg">
    <AppPageHeader title="我的账号" subtitle="积分余额、额度兑换与账号安全" :show-back="false" width="page" />
    <main class="page-shell space-y-6 animate-fade-in-up">
      <AppCard padding="md" class="flex flex-wrap items-center justify-between gap-4">
        <div class="flex min-w-0 items-center gap-4">
          <div class="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-brand-gradient text-xl font-semibold text-white">
            {{ session.user?.name?.slice(0, 1) || 'A' }}
          </div>
          <div class="min-w-0">
            <h1 class="truncate text-xl font-semibold text-ink-primary">{{ session.user?.name }}</h1>
            <p class="mt-1 text-sm text-ink-muted">@{{ session.user?.handle }} · {{ session.isAdmin ? '管理员' : '普通用户' }}</p>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <AppButton size="sm" variant="secondary" @click="router.push('/settings')">
            个人设置
          </AppButton>
          <AppButton size="sm" variant="secondary" @click="toggleTheme">
            {{ ui.theme === 'dark' ? '切换浅色' : '切换深色' }}
          </AppButton>
          <AppButton v-if="session.isAdmin" size="sm" variant="gradient" @click="router.push('/admin')">
            管理后台
          </AppButton>
        </div>
      </AppCard>

      <div class="grid gap-3 sm:grid-cols-2 md:hidden">
        <button
          type="button"
          class="flex items-center justify-between rounded-xl border border-border-subtle bg-surface px-4 py-3 text-left transition-colors hover:border-brand-500/40"
          @click="router.push('/settings')"
        >
          <div>
            <p class="text-sm font-semibold text-ink-primary">设置与玩家身份</p>
            <p class="mt-0.5 text-xs text-ink-muted">{{ session.isAdmin ? '共享模型 · 提示词预设 · 图像 · 语音' : '玩家身份 · 提示词预设 · 图像生成' }}</p>
          </div>
          <span class="text-sm text-brand-300">→</span>
        </button>
        <button
          type="button"
          class="flex items-center justify-between rounded-xl border border-border-subtle bg-surface px-4 py-3 text-left transition-colors hover:border-brand-500/40"
          @click="router.push('/stories')"
        >
          <div>
            <p class="text-sm font-semibold text-ink-primary">资料库快捷管理</p>
            <p class="mt-0.5 text-xs text-ink-muted">角色库 · 故事卡 · 世界书 · 提示词 MOD</p>
          </div>
          <span class="text-sm text-brand-300">→</span>
        </button>
      </div>

      <div class="grid items-start gap-6 xl:grid-cols-[minmax(0,1.45fr)_minmax(340px,1fr)]">
        <AppCard padding="md" class="space-y-6">
          <div class="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p class="text-xs font-medium text-ink-muted">可用积分</p>
              <p class="mt-1 text-3xl font-semibold tabular-nums text-ink-primary">{{ formatPoints(billing.available) }}</p>
            </div>
            <div class="text-right text-xs text-ink-muted">
              <p>总余额 {{ formatPoints(billing.balance) }}</p>
              <p v-if="billing.hasHeldPoints" class="mt-1">生成中冻结 {{ formatPoints(billing.held) }}</p>
            </div>
          </div>
          <!-- 兑换码是一行短表单，限制在舒适宽度内 -->
          <form class="mt-6 flex max-w-2xl flex-col gap-3 sm:flex-row sm:items-center" @submit.prevent="redeem">
            <AppInput v-model="redeemCode" class="min-w-0 flex-1" autocomplete="off" placeholder="输入管理员发放的额度卡兑换码" />
            <AppButton type="submit" class="w-full sm:w-auto" :loading="redeeming">兑换积分</AppButton>
          </form>
          <div class="mt-6">
            <div class="mb-3 flex items-center justify-between">
              <h2 class="text-sm font-semibold text-ink-primary">最近积分明细</h2>
              <span class="text-xs text-ink-muted">共 {{ billing.ledger.length }} 条</span>
            </div>
            <div v-if="billing.ledger.length" class="divide-y divide-border-subtle border-y border-border-subtle">
              <div v-for="entry in paginatedLedger" :key="entry.id" class="flex items-center gap-4 py-3 text-sm">
                <div class="min-w-0 flex-1">
                  <p class="truncate font-medium text-ink-primary">{{ ledgerLabel(entry) }}</p>
                  <p class="mt-1 text-xs text-ink-muted">{{ formatDateTime(entry.createdAt) }} · 余额 {{ formatPoints(entry.balanceAfter) }}{{ ledgerTokenHint(entry.detail) }}</p>
                </div>
                <span class="shrink-0 font-semibold tabular-nums" :class="entry.delta >= 0 ? 'text-success' : 'text-ink-primary'">
                  {{ entry.delta >= 0 ? '+' : '' }}{{ formatPoints(entry.delta) }}
                </span>
              </div>
            </div>
            <p v-else class="py-5 text-sm text-ink-muted">暂无积分变动。</p>
            <div v-if="ledgerTotalPages > 1" class="mt-3 flex items-center justify-end gap-2">
              <AppButton size="sm" variant="secondary" :disabled="ledgerPage <= 1" @click="ledgerPage--">上一页</AppButton>
              <span class="text-xs text-ink-muted">{{ ledgerPage }} / {{ ledgerTotalPages }}</span>
              <AppButton size="sm" variant="secondary" :disabled="ledgerPage >= ledgerTotalPages" @click="ledgerPage++">下一页</AppButton>
            </div>
          </div>
        </AppCard>

        <div class="space-y-6">
          <AppCard
            v-if="session.user && !session.user.password"
            padding="md"
            tone="warning"
            title="安全提醒"
            description="当前账号没有密码。开放给其他人访问前，请先设置密码。"
          />

          <AppCard padding="md">
            <h2 class="mb-3 text-base font-semibold text-ink-primary">修改密码</h2>
            <form class="space-y-4" @submit.prevent="savePassword">
              <AppFormField v-if="session.user?.password" label="当前密码" required>
                <AppInput v-model="password.current" type="password" autocomplete="current-password" />
              </AppFormField>
              <div class="grid gap-4 sm:grid-cols-2">
                <AppFormField label="新密码" required>
                  <AppInput v-model="password.next" type="password" autocomplete="new-password" />
                </AppFormField>
                <AppFormField label="确认新密码" required>
                  <AppInput v-model="password.confirm" type="password" autocomplete="new-password" />
                </AppFormField>
              </div>
              <div class="flex items-center justify-end gap-3">
                <AppButton type="submit" :loading="saving">更新密码</AppButton>
              </div>
            </form>
          </AppCard>

          <AppCard padding="md" class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 class="text-sm font-semibold text-ink-primary">账号会话</h2>
              <p class="mt-0.5 text-xs text-ink-muted">切换账号或离开公用设备时可安全退出当前会话。</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <AppButton v-if="session.isAdmin" size="sm" variant="secondary" @click="router.push('/admin')">管理后台</AppButton>
              <AppButton size="sm" variant="danger" @click="logout">退出登录</AppButton>
            </div>
          </AppCard>
        </div>
      </div>
    </main>
  </div>
</template>
