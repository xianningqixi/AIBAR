import { defineStore } from 'pinia'
import { ref, watch } from 'vue'

export interface Toast {
  id: string
  message: string
  type: 'info' | 'success' | 'error' | 'warning'
  duration?: number
}

export type ThemePreference = 'light' | 'dark' | 'system'

const THEME_STORAGE_KEY = 'aibar-theme'
export const PRIVACY_BLUR_STORAGE_KEY = 'aibar:privacy-blur'
// 顶层惰性访问：Vitest 的 node 环境没有 window/localStorage
const isBrowser = typeof window !== 'undefined'
const systemDark = isBrowser && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null

function readStoredTheme(): ThemePreference {
  if (!isBrowser) return 'system'
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY)
    return stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'system'
  } catch {
    return 'system'
  }
}

function readStoredPrivacyBlur(): boolean {
  if (!isBrowser) return false
  try {
    return localStorage.getItem(PRIVACY_BLUR_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

function applyTheme(preference: ThemePreference) {
  if (!isBrowser || !systemDark) return
  const dark = preference === 'dark' || (preference === 'system' && systemDark.matches)
  document.documentElement.classList.toggle('dark', dark)
}

// 模块级响应式引用：供未挂载 Pinia 的独立组件单测（如 ResourceCover）零报错读取隐私模糊状态。
export const sharedPrivacyBlur = ref<boolean>(readStoredPrivacyBlur())

watch(sharedPrivacyBlur, (blurred) => {
  if (!isBrowser) return
  try {
    localStorage.setItem(PRIVACY_BLUR_STORAGE_KEY, blurred ? 'true' : 'false')
  } catch {
    // Ignore restricted storage errors
  }
})

export const useUiStore = defineStore('ui', () => {
  const toasts = ref<Toast[]>([])
  const sidePanelOpen = ref(false)
  const modelDrawerOpen = ref(false)
  const modelDrawerTab = ref('model')
  const theme = ref<ThemePreference>(readStoredTheme())
  const privacyBlur = sharedPrivacyBlur

  let toastId = 0

  function addToast(
    message: string,
    type: Toast['type'] = 'info',
    duration = 3000,
  ) {
    const id = String(++toastId)
    toasts.value.push({ id, message, type, duration })
    if (duration > 0) {
      setTimeout(() => removeToast(id), duration)
    }
  }

  function removeToast(id: string) {
    toasts.value = toasts.value.filter((t) => t.id !== id)
  }

  function toggleSidePanel() {
    sidePanelOpen.value = !sidePanelOpen.value
  }

  function toggleModelDrawer(tab?: string) {
    if (tab) {
      if (modelDrawerOpen.value && modelDrawerTab.value === tab) {
        modelDrawerOpen.value = false
      } else {
        modelDrawerTab.value = tab
        modelDrawerOpen.value = true
      }
      return
    }
    modelDrawerOpen.value = !modelDrawerOpen.value
  }

  function openModelDrawer(tab = 'model') {
    modelDrawerTab.value = tab
    modelDrawerOpen.value = true
  }

  function setTheme(preference: ThemePreference) {
    theme.value = preference
  }

  function setPrivacyBlur(enabled: boolean) {
    privacyBlur.value = Boolean(enabled)
  }

  function togglePrivacyBlur() {
    privacyBlur.value = !privacyBlur.value
  }

  function reset() {
    sidePanelOpen.value = false
    modelDrawerOpen.value = false
    modelDrawerTab.value = 'model'
    toasts.value = []
  }

  watch(theme, (preference) => {
    if (isBrowser) {
      try {
        localStorage.setItem(THEME_STORAGE_KEY, preference)
      } catch {
        // Ignore storage errors
      }
    }
    applyTheme(preference)
  }, { immediate: true })

  // 跟随系统模式下，系统主题变化时实时翻转
  systemDark?.addEventListener('change', () => {
    if (theme.value === 'system') applyTheme('system')
  })

  return {
    toasts,
    sidePanelOpen,
    modelDrawerOpen,
    modelDrawerTab,
    theme,
    privacyBlur,
    addToast,
    removeToast,
    toggleSidePanel,
    toggleModelDrawer,
    openModelDrawer,
    setTheme,
    setPrivacyBlur,
    togglePrivacyBlur,
    reset,
  }
})
