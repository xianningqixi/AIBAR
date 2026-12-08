<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useUiStore } from '@/stores/ui'
import { useImageGenStore } from '@/stores/imageGen'
import { useSessionStore } from '@/stores/session'
import { writeSecret } from '@/api/secrets'
import { IMAGE_PROVIDERS } from '@/api/imageGen'
import type { ImageAsset, ImageGenProvider, ImageGenSettings } from '@/api/types'
import AppButton from '@/components/ui/AppButton.vue'
import AppInput from '@/components/ui/AppInput.vue'
import AppSelect from '@/components/ui/AppSelect.vue'
import AppTextarea from '@/components/ui/AppTextarea.vue'
import AppCard from '@/components/ui/AppCard.vue'
import AppFormField from '@/components/ui/AppFormField.vue'
import AppEmpty from '@/components/ui/AppEmpty.vue'
import AppCheckbox from '@/components/ui/AppCheckbox.vue'
import { getApiErrorMessage } from '@/api/client'
import { imageHistory, loadImageHistory } from './shared'

const ui = useUiStore()
const imageGen = useImageGenStore()
const session = useSessionStore()
const visibleProviders = computed(() => IMAGE_PROVIDERS.filter(provider => session.isAdmin || provider.id === 'shared'))
const usesImageSize = computed(() => ['openai', 'shared'].includes(imageGen.settings.provider))
const canGenerateImage = computed(() => session.isAdmin || Boolean(imageGen.sharedConfig?.enabled))

const imageKeyDrafts = reactive<Record<string, string>>({})
const savingImageKey = ref('')
const imageTestPrompt = ref('A cinematic story cover, a mysterious tavern at night, warm light, detailed atmosphere, no text')
const optimizationDirection = ref('')
const imageTestAsset = ref<ImageAsset | null>(null)
const imageTesting = ref(false)
const imageOptimizing = ref(false)
const imageTestDraftReason = ref('')
const imageTestDraftSettings = ref<Partial<ImageGenSettings> | null>(null)
const selectedImageProviderMeta = computed(() => (
  IMAGE_PROVIDERS.find((provider) => provider.id === imageGen.settings.provider) || IMAGE_PROVIDERS[0]
))
const testImageAspect = computed(() => {
  if (usesImageSize.value) {
    const [w, h] = String(imageGen.settings.openaiSize || '1024x1024').split('x').map(Number)
    return h && w ? w / h : 1
  }
  const w = imageGen.settings.width || 768
  const h = imageGen.settings.height || 1024
  return w / h
})
const imageTestDraftParameterText = computed(() => {
  const settings = imageTestDraftSettings.value
  if (!settings) return ''
  const size = usesImageSize.value
    ? settings.openaiSize || imageGen.settings.openaiSize
    : `${settings.width || imageGen.settings.width}x${settings.height || imageGen.settings.height}`
  if (usesImageSize.value) return size
  const pieces = [
    size,
    settings.steps ? `${settings.steps} steps` : '',
    settings.scale ? `CFG ${settings.scale}` : '',
    settings.sampler || '',
  ].filter(Boolean)
  return pieces.join(' · ')
})

function setImageProvider(provider: string) {
  imageGen.setProvider(provider as ImageGenProvider)
  const meta = IMAGE_PROVIDERS.find((item) => item.id === provider)
  if (meta && !imageGen.settings.model) {
    imageGen.updateSettings({ model: meta.defaultModel })
  }
}

function imageSecretDraftKey(provider: ImageGenProvider, key: string): string {
  return `${provider}:${key}`
}

function setImageSecretDraft(value: string) {
  const meta = selectedImageProviderMeta.value
  if (!meta.secretKey) return
  imageKeyDrafts[imageSecretDraftKey(meta.id, meta.secretKey)] = value
}

async function saveImageSecret() {
  const meta = selectedImageProviderMeta.value
  if (!meta.secretKey) return
  const draftKey = imageSecretDraftKey(meta.id, meta.secretKey)
  const value = imageKeyDrafts[draftKey]
  if (!value?.trim()) {
    ui.addToast(`请输入 ${meta.secretLabel || 'API Key'}`, 'warning')
    return
  }
  savingImageKey.value = draftKey
  try {
    await writeSecret(meta.secretKey, value.trim(), meta.secretLabel || meta.label)
    imageKeyDrafts[draftKey] = ''
    ui.addToast(`${meta.secretLabel || 'API Key'} 已写入 ST secrets`, 'success')
  } catch (e: unknown) {
    ui.addToast(`保存失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    savingImageKey.value = ''
  }
}

async function optimizeImageTestPrompt() {
  if (!imageTestPrompt.value.trim()) {
    ui.addToast('先写一句你想要的测试画面', 'warning')
    return
  }
  imageOptimizing.value = true
  imageTestDraftReason.value = ''
  try {
    const originalPrompt = imageTestPrompt.value
    const originalDirection = optimizationDirection.value
    const draft = await imageGen.optimizePrompt(originalPrompt, 'settings', originalDirection)
    if (imageTestPrompt.value !== originalPrompt || optimizationDirection.value !== originalDirection) return

    imageTestPrompt.value = draft.prompt
    imageTestDraftReason.value = draft.reason
    imageTestDraftSettings.value = {
      negativePrompt: draft.negativePrompt,
      width: draft.width,
      height: draft.height,
      steps: draft.steps,
      scale: draft.scale,
      sampler: draft.sampler,
      openaiSize: draft.openaiSize,
      promptPrefix: draft.promptPrefix,
      enhance: draft.enhance,
    }
    ui.addToast('已优化测试图提示词', 'success')
  } catch (e: unknown) {
    ui.addToast(`优化失败：${getApiErrorMessage(e, '请检查模型配置')}`, 'error')
  } finally {
    imageOptimizing.value = false
  }
}

async function runImageTest() {
  imageTesting.value = true
  imageTestAsset.value = null
  try {
    const asset = await imageGen.generateAndSave({
      prompt: imageTestPrompt.value,
      contextType: 'settings',
      contextId: 'image-test',
    }, imageTestDraftSettings.value || undefined)
    imageTestAsset.value = asset
    await loadImageHistory()
    ui.addToast('测试图片已生成', 'success')
  } catch (e: unknown) {
    ui.addToast(`测试失败：${getApiErrorMessage(e, '请检查图像配置')}`, 'error')
  } finally {
    imageTesting.value = false
  }
}

onMounted(async () => {
  await imageGen.load()
  await loadImageHistory()
})
</script>

<template>
  <div class="space-y-4">
    <AppCard padding="md" tone="glow">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 class="text-base font-semibold text-ink-primary">图像生成</h2>
          <p class="mt-1 text-xs text-ink-secondary">
            用于角色图、故事封面和聊天配图，生成后自动保存。
          </p>
        </div>
        <div v-if="visibleProviders.length > 1" class="w-full sm:w-64">
          <AppSelect aria-label="生图渠道" :model-value="imageGen.settings.provider" @update:model-value="setImageProvider">
            <option v-for="provider in visibleProviders" :key="provider.id" :value="provider.id">{{ provider.label }}</option>
          </AppSelect>
        </div>
        <span v-else class="rounded-lg bg-brand-500/10 px-3 py-1.5 text-xs font-medium text-brand-300">{{ selectedImageProviderMeta.label }}</span>
      </div>
    </AppCard>

    <div class="space-y-4">
      <AppCard padding="md" class="space-y-4">
        <div class="grid sm:grid-cols-2 gap-3">
          <AppFormField label="模型">
            <AppInput
              :model-value="imageGen.settings.model"
              :disabled="imageGen.settings.provider === 'shared'"
              :placeholder="selectedImageProviderMeta.defaultModel || '使用服务端当前模型'"
              @update:model-value="(v) => imageGen.updateSettings({ model: v })"
            />
          </AppFormField>
          <AppFormField v-if="usesImageSize" label="图片尺寸">
            <AppSelect
              :model-value="imageGen.settings.openaiSize"
              @update:model-value="(v) => imageGen.updateSettings({ openaiSize: v as string })"
            >
              <option value="1024x1024">1024 x 1024</option>
              <option value="1024x1792">1024 x 1792</option>
              <option value="1792x1024">1792 x 1024</option>
            </AppSelect>
          </AppFormField>
          <AppFormField
            v-if="imageGen.settings.provider === 'openai'"
            label="中转 URL"
            hint="留空使用 OpenAI 官方；支持 https://host/v1 或完整 /images/generations。"
            class="md:col-span-2"
          >
            <AppInput
              :model-value="imageGen.settings.openaiBaseUrl"
              placeholder="https://api.example.com/v1"
              @update:model-value="(v) => imageGen.updateSettings({ openaiBaseUrl: v })"
            />
          </AppFormField>
          <template v-if="!usesImageSize">
            <AppFormField label="宽度">
              <AppInput
                type="number"
                min="256"
                max="2048"
                step="64"
                :model-value="imageGen.settings.width"
                @update:model-value="(v) => imageGen.updateSettings({ width: parseInt(v) || 768 })"
              />
            </AppFormField>
            <AppFormField label="高度">
              <AppInput
                type="number"
                min="256"
                max="2048"
                step="64"
                :model-value="imageGen.settings.height"
                @update:model-value="(v) => imageGen.updateSettings({ height: parseInt(v) || 1024 })"
              />
            </AppFormField>
          </template>

          <AppFormField v-if="!usesImageSize" label="采样器">
            <AppInput
              :model-value="imageGen.settings.sampler"
              placeholder="DPM++ 2M Karras / k_euler"
              @update:model-value="(v) => imageGen.updateSettings({ sampler: v })"
            />
          </AppFormField>
          <AppFormField v-if="!usesImageSize" label="Steps">
            <AppInput
              type="number"
              min="1"
              max="80"
              :model-value="imageGen.settings.steps"
              @update:model-value="(v) => imageGen.updateSettings({ steps: parseInt(v) || 28 })"
            />
          </AppFormField>
          <AppFormField v-if="!usesImageSize" label="CFG Scale">
            <AppInput
              type="number"
              min="1"
              max="30"
              step="0.5"
              :model-value="imageGen.settings.scale"
              @update:model-value="(v) => imageGen.updateSettings({ scale: Number(v) || 7 })"
            />
          </AppFormField>
          <AppFormField v-if="!usesImageSize" label="Seed" hint="-1 表示随机。">
            <AppInput
              type="number"
              :model-value="imageGen.settings.seed"
              @update:model-value="(v) => imageGen.updateSettings({ seed: parseInt(v) || -1 })"
            />
          </AppFormField>
        </div>

        <div v-if="imageGen.settings.provider === 'auto'" class="grid md:grid-cols-2 gap-3 rounded-xl bg-surface-sunken p-3 ring-1 ring-border-subtle">
          <AppFormField label="SD WebUI 地址">
            <AppInput
              :model-value="imageGen.settings.autoUrl"
              placeholder="http://127.0.0.1:7860"
              @update:model-value="(v) => imageGen.updateSettings({ autoUrl: v })"
            />
          </AppFormField>
          <AppFormField label="Basic Auth" hint="如果没有就留空。">
            <AppInput
              :model-value="imageGen.settings.autoAuth"
              placeholder="user:password"
              @update:model-value="(v) => imageGen.updateSettings({ autoAuth: v })"
            />
          </AppFormField>
          <div class="md:col-span-2 flex items-center justify-end gap-3">
            <AppButton
              size="sm"
              variant="secondary"
              :disabled="imageGen.testing"
              @click="() => imageGen.testCurrentProvider().then(() => ui.addToast('SD WebUI 连接正常', 'success')).catch((e: unknown) => ui.addToast(`连接失败：${getApiErrorMessage(e)}`, 'error'))"
            >
              {{ imageGen.testing ? '检测中…' : '检测连接' }}
            </AppButton>
          </div>
        </div>

        <div v-if="session.isAdmin && selectedImageProviderMeta.secretKey" class="rounded-xl bg-surface-sunken p-3 ring-1 ring-border-subtle">
          <AppFormField :label="selectedImageProviderMeta.secretLabel || 'API Key'" :hint="`ST secrets ${selectedImageProviderMeta.secretKey}`">
            <div class="flex gap-2">
              <AppInput
                :model-value="imageKeyDrafts[imageSecretDraftKey(selectedImageProviderMeta.id, selectedImageProviderMeta.secretKey)] || ''"
                type="password"
                placeholder="留空不修改"
                @update:model-value="setImageSecretDraft"
              />
              <AppButton
                size="sm"
                variant="secondary"
                :disabled="savingImageKey === imageSecretDraftKey(selectedImageProviderMeta.id, selectedImageProviderMeta.secretKey)"
                @click="saveImageSecret"
              >
                {{ savingImageKey === imageSecretDraftKey(selectedImageProviderMeta.id, selectedImageProviderMeta.secretKey) ? '…' : '保存' }}
              </AppButton>
            </div>
          </AppFormField>
        </div>

        <details class="rounded-lg border border-border-subtle px-3 py-2">
          <summary class="cursor-pointer text-xs font-medium text-ink-secondary">更多图像选项</summary>
          <div class="mt-3 space-y-3">
            <AppFormField label="Prompt 前缀" hint="可用 {prompt} 指定插入位置。">
              <AppTextarea
                :model-value="imageGen.settings.promptPrefix"
                :rows="2"
                auto-grow
                @update:model-value="(v) => imageGen.updateSettings({ promptPrefix: v })"
              />
            </AppFormField>
            <AppFormField v-if="!usesImageSize" label="负面提示词">
              <AppTextarea
                :model-value="imageGen.settings.negativePrompt"
                :rows="3"
                auto-grow
                @update:model-value="(v) => imageGen.updateSettings({ negativePrompt: v })"
              />
            </AppFormField>
            <AppCheckbox
              v-if="imageGen.settings.provider === 'pollinations'"
              :model-value="imageGen.settings.enhance"
              @update:model-value="imageGen.updateSettings({ enhance: $event })"
            >Pollinations 增强 Prompt</AppCheckbox>
          </div>
        </details>
      </AppCard>

      <AppCard padding="md" class="space-y-3">
        <div>
          <h3 class="text-sm font-semibold text-ink-primary">测试生成</h3>
          <p class="mt-1 text-xs text-ink-muted">描述画面、优化提示词，然后生成图片。</p>
        </div>
        <div
          v-if="!canGenerateImage"
          class="rounded-xl border border-warning/25 bg-warning/10 px-3.5 py-2.5 text-xs leading-relaxed text-warning-strong"
        >
          当前管理员尚未开启共享图像生成功能。你仍可在创建角色或故事卡时直接上传本地图片作为头像与封面。
        </div>
        <div class="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <div class="min-w-0 space-y-3">
            <AppFormField label="画面描述" for="image-test-prompt">
              <AppTextarea id="image-test-prompt" v-model="imageTestPrompt" :rows="5" auto-grow :max-height="220" />
            </AppFormField>
            <AppFormField label="扩写方向（选填）" for="image-optimization-direction">
              <AppTextarea id="image-optimization-direction" v-model="optimizationDirection" :rows="2" placeholder="填写希望调整的画风、构图、色调或细节；留空则保留原意" />
            </AppFormField>
            <p class="text-[11px] leading-relaxed text-ink-muted">使用 Qwen3.8 优化提示词；扩写方向留空时保留原意。</p>
            <div class="flex flex-wrap items-center gap-2">
              <AppButton size="sm" variant="secondary" :disabled="imageOptimizing || imageTesting || imageGen.generating" @click="optimizeImageTestPrompt">
                {{ imageOptimizing ? '优化中…' : '优化提示词' }}
              </AppButton>
              <AppButton variant="gradient" size="sm" :disabled="!canGenerateImage || imageOptimizing || imageTesting || imageGen.generating" @click="runImageTest">
                {{ imageTesting || imageGen.generating ? '生成中…' : '生成测试图' }}
              </AppButton>
            </div>
            <p v-if="imageTestDraftParameterText" class="text-[11px] text-brand-300">
              建议参数 · {{ imageTestDraftParameterText }}
            </p>
            <p v-if="imageTestDraftReason" class="rounded-lg bg-surface-sunken px-3 py-2 text-[11px] leading-relaxed text-ink-muted ring-1 ring-border-subtle">
              优化说明：{{ imageTestDraftReason }}
            </p>
          </div>
          <div class="flex min-h-40 items-center justify-center overflow-hidden rounded-xl bg-surface-sunken ring-1 ring-border-subtle" :style="imageTestAsset ? { aspectRatio: String(testImageAspect), maxHeight: '420px' } : undefined">
            <img v-if="imageTestAsset" :src="imageTestAsset.url" class="max-h-[420px] w-full object-contain" alt="生成结果" />
            <div v-else class="px-4 py-8 text-center text-xs text-ink-muted">生成结果预览</div>
          </div>
        </div>
      </AppCard>
    </div>

    <AppCard padding="md" class="space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-sm font-semibold text-ink-primary">本地图片库</h3>
          <p class="mt-1 text-xs text-ink-muted">故事封面、角色图、聊天配图生成后都会留在这里。</p>
        </div>
        <AppButton size="sm" variant="secondary" @click="loadImageHistory">刷新</AppButton>
      </div>
      <div v-if="imageHistory.length" class="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-6 2xl:grid-cols-8">
        <a
          v-for="asset in imageHistory.slice(0, 20)"
          :key="asset.id"
          :href="asset.url"
          target="_blank"
          rel="noreferrer"
          class="overflow-hidden rounded-lg bg-surface-sunken ring-1 ring-border-subtle hover:ring-brand-500/40"
          :title="asset.prompt || asset.fileName"
        >
          <img :src="asset.url" class="aspect-square w-full object-cover" alt="" loading="lazy" />
          <div class="p-2">
            <p class="truncate text-[11px] text-ink-secondary">{{ asset.contextType || 'image' }} · {{ asset.provider || 'unknown' }}</p>
          </div>
        </a>
      </div>
      <AppEmpty v-else icon="box" title="还没有本地图片" description="生成故事封面、角色图或聊天配图后会出现在这里。" />
    </AppCard>
  </div>
</template>
