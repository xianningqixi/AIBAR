import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { ApiError, apiPost, bootCsrf, resetCsrfToken, setCsrfToken, setUnauthorizedHandler } from '@/api/client'
import {
  bootstrapSession,
  getCurrentUser,
  getAuthOptions,
  loginUser,
  logoutUser,
  type SessionUser,
} from '@/api/auth'
import { invalidateSettingsCache } from '@/api/settings'
import { useUiStore } from '@/stores/ui'

export const useSessionStore = defineStore('session', () => {
  const csrfToken = ref('')
  const online = ref(false)
  const booted = ref(false)
  const user = ref<SessionUser | null>(null)
  const registrationEnabled = ref(false)
  const sessionEpoch = ref(0)
  let pingTimer: ReturnType<typeof setInterval> | null = null
  let pingRequestId = 0

  const isBooted = computed(() => booted.value)
  const authenticated = computed(() => Boolean(user.value))
  const isAdmin = computed(() => Boolean(user.value?.admin))

  function beginSessionOperation() {
    sessionEpoch.value += 1
    stopPing()
    return sessionEpoch.value
  }

  function isCurrentSession(epoch: number) {
    return epoch === sessionEpoch.value
  }

  function clearAuthenticatedState(_previousHandle?: string) {
    user.value = null
    invalidateSettingsCache()
    resetCsrfToken()
    csrfToken.value = ''
    stopPing()
  }

  async function refreshUserForEpoch(epoch: number) {
    const previousHandle = user.value?.handle || ''
    try {
      const nextUser = await getCurrentUser()
      if (!isCurrentSession(epoch)) return
      user.value = nextUser
      online.value = true
    } catch (error) {
      if (!isCurrentSession(epoch)) return
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        clearAuthenticatedState(previousHandle)
        online.value = true
        return
      }
      throw error
    }
  }

  async function refreshUser() {
    const epoch = beginSessionOperation()
    try {
      await refreshUserForEpoch(epoch)
    } finally {
      if (isCurrentSession(epoch) && user.value) startPing()
    }
  }

  async function boot() {
    const epoch = beginSessionOperation()
    try {
      const fastBoot = await bootstrapSession().catch(() => null)
      if (!isCurrentSession(epoch)) return
      if (fastBoot) {
        setCsrfToken(fastBoot.token)
        csrfToken.value = fastBoot.token
        registrationEnabled.value = fastBoot.registrationEnabled
        user.value = fastBoot.user
        online.value = true
        booted.value = true
        if (user.value) startPing()
        return
      }
      const token = await bootCsrf()
      if (!isCurrentSession(epoch)) return
      csrfToken.value = token
      const [options] = await Promise.all([
        getAuthOptions().catch(() => ({ registrationEnabled: false })),
        refreshUserForEpoch(epoch),
      ])
      if (!isCurrentSession(epoch)) return
      registrationEnabled.value = options.registrationEnabled === true
      booted.value = true
      if (user.value) startPing()
    } catch (e) {
      if (!isCurrentSession(epoch)) return
      console.error('Boot failed:', e)
      resetCsrfToken()
      csrfToken.value = ''
      online.value = false
      booted.value = true
    }
  }

  async function login(handle: string, password: string) {
    const epoch = beginSessionOperation()
    const previousHandle = user.value?.handle || ''
    if (!csrfToken.value) {
      const token = await bootCsrf()
      if (!isCurrentSession(epoch)) return
      csrfToken.value = token
    }
    await loginUser(handle, password)
    if (!isCurrentSession(epoch)) return
    clearAuthenticatedState(previousHandle)
    const fastBoot = await bootstrapSession().catch(() => null)
    if (!isCurrentSession(epoch)) return
    if (fastBoot && fastBoot.user) {
      setCsrfToken(fastBoot.token)
      csrfToken.value = fastBoot.token
      registrationEnabled.value = fastBoot.registrationEnabled
      user.value = fastBoot.user
      online.value = true
      startPing()
      return
    }
    const token = await bootCsrf()
    if (!isCurrentSession(epoch)) return
    csrfToken.value = token
    await refreshUserForEpoch(epoch)
    if (isCurrentSession(epoch) && user.value) startPing()
  }

  async function logout() {
    const epoch = beginSessionOperation()
    const previousHandle = user.value?.handle || ''
    try {
      await logoutUser()
    } finally {
      if (isCurrentSession(epoch)) {
        clearAuthenticatedState(previousHandle)
        try {
          const token = await bootCsrf()
          if (isCurrentSession(epoch)) {
            csrfToken.value = token
            online.value = true
          }
        } catch {
          if (isCurrentSession(epoch)) online.value = false
        }
      }
    }
  }

  function startPing() {
    stopPing()
    const epoch = sessionEpoch.value
    pingTimer = setInterval(async () => {
      const requestId = ++pingRequestId
      try {
        // 必须走 doFetch：token 轮换后它会自动换新 token 重试一次，
        // 避免拿旧 token 得到 403 而把有效会话误判为过期。
        await apiPost('/api/ping?extend=true')
        if (!isCurrentSession(epoch) || requestId !== pingRequestId) return
        online.value = true
      } catch (error) {
        if (!isCurrentSession(epoch) || requestId !== pingRequestId) return
        if (error instanceof ApiError) {
          online.value = true
          if (error.status === 401 || error.status === 403) {
            const previousHandle = user.value?.handle || ''
            clearAuthenticatedState(previousHandle)
            useUiStore().addToast('登录已过期，请重新登录', 'warning', 6000)
          }
        } else {
          online.value = false
        }
      }
    }, 5 * 60 * 1000)
  }

  function stopPing() {
    pingRequestId += 1
    if (pingTimer) {
      clearInterval(pingTimer)
      pingTimer = null
    }
  }

  setUnauthorizedHandler(() => {
    if (!user.value) return
    const previousHandle = user.value.handle
    clearAuthenticatedState(previousHandle)
    useUiStore().addToast('登录已过期，请重新登录', 'warning', 6000)
  })

  return {
    csrfToken,
    online,
    booted,
    user,
    registrationEnabled,
    sessionEpoch,
    isBooted,
    authenticated,
    isAdmin,
    boot,
    login,
    logout,
    refreshUser,
    startPing,
    stopPing,
  }
})
