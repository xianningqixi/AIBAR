<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { generateReply } from '@/api/generate'
import { getApiErrorMessage } from '@/api/client'
import { invalidateSettingsCache } from '@/api/settings'
import type { CommunityModPosition } from '@/api/community'
import {
  fetchScriptSourceUrl,
  installScriptBundle,
  installScriptBundleBatch,
  type ScriptBundleBatchResultItem,
  type ScriptBundleInstallInput,
  type ScriptBundleInstallResult,
  type ScriptSourceListItem,
} from '@/api/scriptBundles'
import {
  DEFAULT_SCRIPT_HOST_RULES,
  buildInstallInputFromDraft,
  buildScriptMigrationPayload,
  createAdourSampleMaterial,
  createEmptyScriptDraft,
  extractFengyueAppId,
  parsePastedSourceMaterial,
  parseScriptMigrationDraft,
  type EditableScriptBundleDraft,
  type ScriptContentTone,
  type ScriptSourceMaterial,
  type ScriptStructureMode,
} from '@/lib/scriptMigration'
import { createChatFromStory } from '@/lib/storyStart'
import { useMarkdown } from '@/composables/useMarkdown'
import { useCharactersStore } from '@/stores/characters'
import { useCommunityCatalogStore } from '@/stores/communityCatalog'
import { useModelProfilesStore } from '@/stores/modelProfiles'
import { useModsStore } from '@/stores/mods'
import { usePersonasStore } from '@/stores/personas'
import { useSessionStore } from '@/stores/session'
import { useStoriesStore } from '@/stores/stories'
import { useUiStore } from '@/stores/ui'
import { useWorldInfoStore } from '@/stores/worldInfo'
import AppButton from '@/components/ui/AppButton.vue'
import AppCard from '@/components/ui/AppCard.vue'
import AppCheckbox from '@/components/ui/AppCheckbox.vue'
import AppFormField from '@/components/ui/AppFormField.vue'
import AppInput from '@/components/ui/AppInput.vue'
import AppPageHeader from '@/components/ui/AppPageHeader.vue'
import AppSegmentedControl from '@/components/ui/AppSegmentedControl.vue'
import AppSelect from '@/components/ui/AppSelect.vue'
import AppSpinner from '@/components/ui/AppSpinner.vue'
import AppTabs from '@/components/ui/AppTabs.vue'
import AppTextarea from '@/components/ui/AppTextarea.vue'

const route = useRoute()
const router = useRouter()
const session = useSessionStore()
const ui = useUiStore()
const models = useModelProfilesStore()
const charsStore = useCharactersStore()
const storiesStore = useStoriesStore()
const worldsStore = useWorldInfoStore()
const modsStore = useModsStore()
const personasStore = usePersonasStore()
const communityStore = useCommunityCatalogStore()
const { render: renderMarkdown } = useMarkdown()

type AutoStage = 'idle' | 'fetching' | 'generating' | 'saving' | 'done' | 'error'

const toneOptions: { value: ScriptContentTone; label: string }[] = [
  { value: 'original_adult', label: '保留原版设定' },
  { value: 'campus_daily', label: '日常温和改写' },
]

const structureOptions: { value: ScriptStructureMode; label: string }[] = [
  { value: 'full_bundle', label: '完整四件套（含世界书+折叠大厅）' },
  { value: 'lightweight_story', label: '轻量单故事卡' },
]

const modPositionOptions: { value: CommunityModPosition; label: string }[] = [
  { value: 'system_append', label: '系统后缀' },
  { value: 'system_prepend', label: '系统前缀' },
  { value: 'user_suffix', label: '用户后缀' },
]

// 核心输入：只需要一条卡片或榜单链接
const urlInput = ref('')
const contentTone = ref<ScriptContentTone>('original_adult')
const structureMode = ref<ScriptStructureMode>('full_bundle')
const selectedProfileId = ref('')
const autoPublishPublic = ref(true)

// 自动流水线状态
const stage = ref<AutoStage>('idle')
const stageMessage = ref('')
const errorMessage = ref('')

// 当目标页面受原站登录态或防爬限制时，提供零字段全文粘贴一键兜底
const showPasteFallback = ref(false)
const pasteFallbackReason = ref('')
const pastedPageText = ref('')

// 若输入的是日榜/列表链接，展示解析出的候选卡片列表，支持一键批量自动搬运
interface RankingRowState extends ScriptSourceListItem {
  selected: boolean
  runState: 'idle' | 'running' | 'done' | 'failed'
  statusText: string
  result: ScriptBundleInstallResult | null
}
const rankingListTitle = ref('')
const rankingItems = ref<RankingRowState[]>([])
const rankingQueueRunning = ref(false)

// 单卡自动完成结果与可选高级微调草稿
const activeSource = ref<ScriptSourceMaterial>({
  title: '',
  sourceUrl: '',
  appId: '',
  authorName: '',
  tags: [],
  rawNotes: '',
})
const activeCoverDataUrl = ref('')
const draft = ref<EditableScriptBundleDraft>(
  createEmptyScriptDraft({
    structureMode: 'full_bundle',
    contentTone: 'original_adult',
  }),
)
const installResult = ref<ScriptBundleInstallResult | null>(null)
const launchingPlaytest = ref(false)
const savingTweak = ref(false)
const activeEditorTab = ref<'story' | 'host' | 'world' | 'mods'>('story')

// 兼容本地同步控制台 Worker 的批量 JSON 入口（仅在 ?mode=batch 时默认展开）
const showBatchPanel = ref(route.query.mode === 'batch')
const batchJsonInput = ref('')
const batchPublishPublic = ref(true)
const batchRunning = ref(false)
const batchDone = ref(false)
const batchError = ref('')
const batchResults = ref<ScriptBundleBatchResultItem[]>([])

const activeModelProfile = computed(() => (
  models.enabledProfiles.find((p) => p.id === selectedProfileId.value) || models.activeProfile
))

const isBusy = computed(() => (
  stage.value === 'fetching'
  || stage.value === 'generating'
  || stage.value === 'saving'
  || rankingQueueRunning.value
))

const selectedRankingCount = computed(() => rankingItems.value.filter((item) => item.selected).length)

const renderedOpeningHtml = computed(() => {
  const text = draft.value.storyOpeningAssistantMessage.trim()
  return text ? renderMarkdown(text) : ''
})

const editorTabs = computed(() => [
  { key: 'story', label: '故事卡与开场' },
  { key: 'host', label: '主持角色卡' },
  { key: 'world', label: `世界书 (${draft.value.worldEnabled ? draft.value.worldEntries.length : 0})` },
  { key: 'mods', label: `提示词 MOD (${draft.value.mods.length})` },
])

const storyTagsText = computed({
  get: () => draft.value.storyTags.join('，'),
  set: (val: string) => {
    draft.value.storyTags = val
      .split(/[,，、\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 16)
  },
})

function ensureModelReady() {
  const profile = activeModelProfile.value
  if (!profile?.id || profile.enabled === false) {
    throw new Error('平台当前未启用可用大模型，请先在设置中配置或启用一个共享模型')
  }
  return profile
}

async function refreshStoresAfterInstall(publishedPublic: boolean) {
  invalidateSettingsCache()
  modsStore.reset()
  storiesStore.invalidate()
  if (publishedPublic) {
    communityStore.markStale()
  }
  await Promise.all([
    charsStore.load(true).catch(() => undefined),
    storiesStore.load(true).catch(() => undefined),
    worldsStore.load(true).catch(() => undefined),
    modsStore.load().catch(() => undefined),
  ])
}

/**
 * 核心自动化管线：给定提取好的原始资料，调用平台大模型生成四件套并立即原子落库。
 */
async function generateAndInstallAutomatically(
  material: ScriptSourceMaterial,
  coverDataUrl = '',
): Promise<{ generatedDraft: EditableScriptBundleDraft; saved: ScriptBundleInstallResult }> {
  const profile = ensureModelReady()
  const shouldPublishPublic = Boolean(session.isAdmin && autoPublishPublic.value)

  stage.value = 'generating'
  stageMessage.value = `正在使用平台大模型（${profile.name}）自动生成主持角色卡、世界书、MOD 与折叠大厅…`

  const llmPayload = buildScriptMigrationPayload(profile, material, {
    structureMode: structureMode.value,
    contentTone: contentTone.value,
  })
  const replyText = await generateReply(llmPayload)
  const generatedDraft = parseScriptMigrationDraft(
    replyText,
    {
      structureMode: structureMode.value,
      contentTone: contentTone.value,
    },
    material.title,
  )

  stage.value = 'saving'
  stageMessage.value = shouldPublishPublic
    ? '正在自动写入资料库并打包发布到公共社区…'
    : '正在自动原子写入你的私人资料库…'

  const installPayload = buildInstallInputFromDraft(generatedDraft, {
    hostMode: 'create',
    coverDataUrl: coverDataUrl || undefined,
    publishToCommunity: shouldPublishPublic,
    versionNote: '从风月链接一键自动搬运',
    source: material,
  })
  const saved = await installScriptBundle(installPayload)
  return { generatedDraft, saved }
}

/**
 * 主按钮：输入一条链接，一键完成「读取链接 -> 大模型生成四件套 -> 自动落库/发布」。
 */
async function startOneClickImport() {
  const raw = urlInput.value.trim()
  if (!raw || isBusy.value) return

  errorMessage.value = ''
  installResult.value = null
  rankingItems.value = []
  rankingListTitle.value = ''

  try {
    ensureModelReady()

    // 若用户在输入框直接粘贴了整段文字或提取脚本 JSON，无需请求外网直接交由大模型一键完成
    if (!/^https?:\/\//i.test(raw)) {
      const parsedJson = parsePastedSourceMaterial(raw)
      const material: ScriptSourceMaterial = {
        title: parsedJson?.title || '',
        sourceUrl: parsedJson?.sourceUrl || '',
        appId: parsedJson?.appId || '',
        authorName: parsedJson?.authorName || '',
        tags: parsedJson?.tags || [],
        rawNotes: parsedJson?.rawNotes || raw,
      }
      activeSource.value = material
      activeCoverDataUrl.value = ''
      const { generatedDraft, saved } = await generateAndInstallAutomatically(material, '')
      draft.value = generatedDraft
      installResult.value = saved
      await refreshStoresAfterInstall(Boolean(session.isAdmin && autoPublishPublic.value))
      stage.value = 'done'
      stageMessage.value = '自动搬运已完成！'
      ui.addToast('已由平台大模型自动拆解并完成落库', 'success')
      return
    }

    stage.value = 'fetching'
    stageMessage.value = '正在自动读取风月链接内容与封面图…'
    const fetched = await fetchScriptSourceUrl(raw)

    if (fetched.status === 'requires_paste') {
      stage.value = 'idle'
      stageMessage.value = ''
      showPasteFallback.value = true
      pasteFallbackReason.value = fetched.reason
      activeSource.value = {
        title: '',
        sourceUrl: fetched.sourceUrl,
        appId: fetched.appId,
        authorName: '',
        tags: [],
        rawNotes: '',
      }
      return
    }

    showPasteFallback.value = false
    pasteFallbackReason.value = ''

    if (fetched.kind === 'list') {
      stage.value = 'idle'
      stageMessage.value = ''
      rankingListTitle.value = fetched.title
      rankingItems.value = fetched.items.map((item, idx) => ({
        ...item,
        selected: idx < 5,
        runState: 'idle',
        statusText: '待搬运',
        result: null,
      }))
      ui.addToast(`已从榜单解析出 ${fetched.items.length} 张卡片，点击即可全自动搬运`, 'success')
      return
    }

    const material: ScriptSourceMaterial = {
      title: fetched.title,
      sourceUrl: fetched.sourceUrl,
      appId: fetched.appId,
      authorName: fetched.authorName,
      tags: fetched.tags,
      rawNotes: fetched.rawNotes,
    }
    activeSource.value = material
    activeCoverDataUrl.value = fetched.coverDataUrl || ''

    const { generatedDraft, saved } = await generateAndInstallAutomatically(material, fetched.coverDataUrl)
    draft.value = generatedDraft
    installResult.value = saved
    await refreshStoresAfterInstall(Boolean(session.isAdmin && autoPublishPublic.value))
    stage.value = 'done'
    stageMessage.value = '自动搬运已完成！'
    ui.addToast('卡片已自动拆解并完成落库', 'success')
  } catch (e: unknown) {
    stage.value = 'error'
    errorMessage.value = getApiErrorMessage(e, '自动搬运失败')
    ui.addToast(errorMessage.value, 'error')
  }
}

/**
 * 登录受限页一键全文粘贴自动完成（仍无需手工填写任何拆分字段）。
 */
async function runPasteFallbackAutoComplete() {
  const rawText = pastedPageText.value.trim()
  if (!rawText || isBusy.value) return
  errorMessage.value = ''
  installResult.value = null

  try {
    const parsedJson = parsePastedSourceMaterial(rawText)
    const cleanUrl = urlInput.value.trim().startsWith('https://') ? urlInput.value.trim() : (parsedJson?.sourceUrl || '')
    const material: ScriptSourceMaterial = {
      title: parsedJson?.title || activeSource.value.title || '',
      sourceUrl: cleanUrl,
      appId: parsedJson?.appId || activeSource.value.appId || extractFengyueAppId(cleanUrl),
      authorName: parsedJson?.authorName || '',
      tags: parsedJson?.tags || [],
      rawNotes: parsedJson?.rawNotes || rawText,
    }
    activeSource.value = material
    activeCoverDataUrl.value = ''

    const { generatedDraft, saved } = await generateAndInstallAutomatically(material, '')
    draft.value = generatedDraft
    installResult.value = saved
    showPasteFallback.value = false
    pastedPageText.value = ''
    await refreshStoresAfterInstall(Boolean(session.isAdmin && autoPublishPublic.value))
    stage.value = 'done'
    stageMessage.value = '自动搬运已完成！'
    ui.addToast('已自动完成剧本生成与落库', 'success')
  } catch (e: unknown) {
    stage.value = 'error'
    errorMessage.value = getApiErrorMessage(e, '自动生成失败')
    ui.addToast(errorMessage.value, 'error')
  }
}

/**
 * 一键体验演示：用内置《亚朵》真实资料直接跑通「平台大模型生成 -> 自动落库」全自动流程。
 */
async function runQuickDemoAutoImport() {
  if (isBusy.value) return
  const sample = createAdourSampleMaterial()
  urlInput.value = sample.sourceUrl
  errorMessage.value = ''
  installResult.value = null
  rankingItems.value = []
  showPasteFallback.value = false
  try {
    activeSource.value = sample
    activeCoverDataUrl.value = ''
    const { generatedDraft, saved } = await generateAndInstallAutomatically(sample, '')
    draft.value = generatedDraft
    installResult.value = saved
    await refreshStoresAfterInstall(Boolean(session.isAdmin && autoPublishPublic.value))
    stage.value = 'done'
    stageMessage.value = '自动搬运已完成！'
    ui.addToast('演示剧本已由平台大模型自动拆解并落库', 'success')
  } catch (e: unknown) {
    stage.value = 'error'
    errorMessage.value = getApiErrorMessage(e, '自动搬运失败')
    ui.addToast(errorMessage.value, 'error')
  }
}

async function importSingleRankingRow(row: RankingRowState) {
  row.runState = 'running'
  row.statusText = '读取卡片页…'
  try {
    const fetched = await fetchScriptSourceUrl(row.sourceUrl)
    let material: ScriptSourceMaterial
    let cover = ''
    if (fetched.status === 'ok' && fetched.kind === 'single') {
      material = {
        title: fetched.title || row.title,
        sourceUrl: fetched.sourceUrl,
        appId: fetched.appId || row.appId,
        authorName: fetched.authorName || row.authorName,
        tags: fetched.tags.length ? fetched.tags : row.tags,
        rawNotes: fetched.rawNotes || row.summary,
      }
      cover = fetched.coverDataUrl || ''
    } else {
      // 详情页需登录时，直接利用榜单页已提取的标题、标签与简介由平台大模型扩写完整四件套
      material = {
        title: row.title,
        sourceUrl: row.sourceUrl,
        appId: row.appId,
        authorName: row.authorName,
        tags: row.tags,
        rawNotes: row.summary || row.title,
      }
    }

    row.statusText = '大模型生成并落库中…'
    const profile = ensureModelReady()
    const shouldPublishPublic = Boolean(session.isAdmin && autoPublishPublic.value)
    const llmPayload = buildScriptMigrationPayload(profile, material, {
      structureMode: structureMode.value,
      contentTone: contentTone.value,
    })
    const replyText = await generateReply(llmPayload)
    const generatedDraft = parseScriptMigrationDraft(
      replyText,
      {
        structureMode: structureMode.value,
        contentTone: contentTone.value,
      },
      material.title,
    )
    const installPayload = buildInstallInputFromDraft(generatedDraft, {
      hostMode: 'create',
      coverDataUrl: cover || undefined,
      publishToCommunity: shouldPublishPublic,
      versionNote: '从风月榜单自动搬运',
      source: material,
    })
    const saved = await installScriptBundle(installPayload)
    row.result = saved
    row.runState = 'done'
    row.statusText = saved.status === 'duplicate'
      ? '已关联公共区现有作品'
      : saved.status === 'published'
        ? `已上架公共区 (v${saved.work?.versionNumber || 1})`
        : '已存入私人库'
  } catch (e: unknown) {
    row.runState = 'failed'
    row.statusText = `失败：${getApiErrorMessage(e)}`
  }
}

async function runSelectedRankingAutoImport() {
  if (rankingQueueRunning.value) return
  const targets = rankingItems.value.filter((item) => item.selected && item.runState !== 'done')
  if (!targets.length) return
  try {
    ensureModelReady()
  } catch (e: unknown) {
    ui.addToast(getApiErrorMessage(e), 'warning')
    return
  }

  rankingQueueRunning.value = true
  try {
    for (const row of targets) {
      await importSingleRankingRow(row)
    }
    await refreshStoresAfterInstall(Boolean(session.isAdmin && autoPublishPublic.value))
    ui.addToast(`已完成 ${targets.length} 张榜单卡片的自动搬运`, 'success')
  } finally {
    rankingQueueRunning.value = false
  }
}

async function startPlaytestForResult(res: ScriptBundleInstallResult | null) {
  if (!res?.story || !res.characterAvatar) return
  launchingPlaytest.value = true
  try {
    await Promise.all([
      charsStore.characters.length ? Promise.resolve() : charsStore.load(true),
      personasStore.load().catch(() => undefined),
    ])
    const hostChar = charsStore.findCharacter(res.characterAvatar) || {
      name: draft.value.hostName || DEFAULT_SCRIPT_HOST_RULES.slice(0, 8),
      avatar: res.characterAvatar,
    }
    const chatFile = await createChatFromStory(res.story, hostChar, {
      persona: personasStore.activePersona || undefined,
    })
    await router.push({
      path: `/chat/${encodeURIComponent(res.characterAvatar)}`,
      query: { chat: chatFile },
    })
  } catch (e: unknown) {
    ui.addToast(`启动试玩失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    launchingPlaytest.value = false
  }
}

function updateWorldEntryKeys(index: number, raw: string) {
  const entry = draft.value.worldEntries[index]
  if (!entry) return
  entry.key = raw
    .split(/[,，、\n]/)
    .map((k) => k.trim())
    .filter(Boolean)
    .slice(0, 32)
}

async function saveAdvancedTweaks() {
  if (!draft.value.storyTitle.trim() || savingTweak.value) return
  savingTweak.value = true
  try {
    const shouldPublishPublic = Boolean(session.isAdmin && autoPublishPublic.value)
    const payload = buildInstallInputFromDraft(draft.value, {
      hostMode: 'create',
      coverDataUrl: activeCoverDataUrl.value || undefined,
      publishToCommunity: shouldPublishPublic,
      versionNote: '微调更新',
      source: activeSource.value,
    })
    const saved = await installScriptBundle(payload)
    installResult.value = saved
    await refreshStoresAfterInstall(shouldPublishPublic)
    ui.addToast('微调后的剧本资源已重新保存', 'success')
  } catch (e: unknown) {
    ui.addToast(`保存失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    savingTweak.value = false
  }
}

// 管理员批量 JSON 投递（供本地浏览器 Worker 自动回填）
function parseBatchBundles(raw: string): ScriptBundleInstallInput[] {
  const parsed: unknown = JSON.parse(raw)
  const items = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items))
      ? (parsed as { items: unknown[] }).items
      : null
  if (!items || !items.length) throw new Error('批量输入必须是非空 JSON 数组')
  return items.slice(0, 50).map((item) => {
    const obj = (item && typeof item === 'object' ? item : {}) as ScriptBundleInstallInput
    return { ...obj, publishToCommunity: obj.publishToCommunity ?? batchPublishPublic.value }
  })
}

async function runBatchInstall() {
  if (!session.isAdmin || batchRunning.value || !batchJsonInput.value.trim()) return
  batchError.value = ''
  batchDone.value = false
  let bundles: ScriptBundleInstallInput[]
  try {
    bundles = parseBatchBundles(batchJsonInput.value.trim())
  } catch (e: unknown) {
    batchError.value = getApiErrorMessage(e, '批量 JSON 无效')
    return
  }
  batchRunning.value = true
  batchResults.value = []
  try {
    for (let offset = 0; offset < bundles.length; offset += 10) {
      const chunk = bundles.slice(offset, offset + 10)
      const response = await installScriptBundleBatch(chunk)
      for (const item of response.results) {
        batchResults.value.push({ ...item, index: offset + item.index })
      }
    }
    batchDone.value = true
    await refreshStoresAfterInstall(batchPublishPublic.value)
  } catch (e: unknown) {
    batchError.value = getApiErrorMessage(e, '批量导入中断')
  } finally {
    batchRunning.value = false
  }
}

onMounted(async () => {
  await Promise.all([
    models.load().catch(() => undefined),
    charsStore.characters.length ? Promise.resolve() : charsStore.load().catch(() => undefined),
  ])
  if (!selectedProfileId.value && models.activeProfile?.id) {
    selectedProfileId.value = models.activeProfile.id
  }
  if (typeof route.query.url === 'string' && route.query.url.trim()) {
    urlInput.value = route.query.url.trim()
    if (route.query.auto === '1') {
      void startOneClickImport()
    }
  }
})
</script>

<template>
  <div class="min-h-[100dvh] bg-bg">
    <AppPageHeader
      title="一键搬运互动卡片"
      subtitle="输入风月卡片或榜单链接，由平台大模型自动完成拆解、建世界书、配 MOD 与落库"
      back-to="/create"
      width="page"
    >
      <template #actions>
        <AppButton size="sm" variant="secondary" :disabled="isBusy" @click="runQuickDemoAutoImport">
          一键体验样例自动搬运
        </AppButton>
        <AppButton
          v-if="session.isAdmin && route.query.mode === 'batch'"
          size="sm"
          variant="secondary"
          @click="showBatchPanel = !showBatchPanel"
        >
          {{ showBatchPanel ? '收起批量同步口' : '批量 JSON 同步口' }}
        </AppButton>
      </template>
    </AppPageHeader>

    <main class="page-shell space-y-6 animate-fade-in-up">
      <!-- 核心极简入口：只需一个链接输入框 + 一个按钮 -->
      <AppCard padding="lg" class="space-y-4">
        <form class="flex flex-col gap-3 sm:flex-row" @submit.prevent="startOneClickImport">
          <AppInput
            v-model="urlInput"
            data-testid="fengyue-oneclick-url-input"
            class="min-w-0 flex-1"
            :disabled="isBusy"
            placeholder="粘贴卡片链接或榜单链接，例如 https://aifuck.cc/zh/explore/apps/..."
          />
          <AppButton
            type="submit"
            data-testid="fengyue-oneclick-submit"
            variant="gradient"
            size="lg"
            class="shrink-0"
            :loading="isBusy"
            :disabled="!urlInput.trim() || isBusy"
          >
            {{ isBusy ? '正在自动搬运…' : '一键自动搬运' }}
          </AppButton>
        </form>

        <!-- 一行轻量默认配置（均已预设好，无需手填） -->
        <div class="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-3 text-xs text-ink-secondary">
          <div class="flex flex-wrap items-center gap-3">
            <label class="inline-flex items-center gap-1.5">
              <span class="text-ink-muted">使用模型</span>
              <select
                v-model="selectedProfileId"
                :disabled="isBusy"
                class="h-8 rounded-lg border border-border bg-surface px-2.5 text-xs text-ink-primary focus:border-brand-500 focus:outline-none"
              >
                <option v-for="p in models.enabledProfiles" :key="p.id" :value="p.id">
                  {{ p.name }} ({{ p.model }})
                </option>
              </select>
            </label>

            <AppSegmentedControl v-model="contentTone" size="sm" :options="toneOptions" aria-label="生成尺度" />

            <AppCheckbox v-if="session.isAdmin" v-model="autoPublishPublic">
              自动上架到公共社区
            </AppCheckbox>
          </div>

          <button
            type="button"
            class="text-xs text-brand-300 hover:underline"
            @click="showPasteFallback = !showPasteFallback"
          >
            {{ showPasteFallback ? '收起页面全文粘贴' : '链接需登录才能看？点此直接粘贴页面全文' }}
          </button>
        </div>

        <!-- 实时三步进度反馈 -->
        <div
          v-if="stage === 'fetching' || stage === 'generating' || stage === 'saving'"
          data-testid="fengyue-oneclick-progress"
          class="flex items-center gap-3 rounded-xl border border-brand-500/30 bg-brand-500/[0.06] px-4 py-3.5 text-sm text-ink-primary"
        >
          <AppSpinner size="sm" />
          <div class="min-w-0 flex-1">
            <p class="font-medium">{{ stageMessage }}</p>
            <p class="mt-0.5 text-xs text-ink-muted">
              步骤 {{ stage === 'fetching' ? '1 / 3' : stage === 'generating' ? '2 / 3' : '3 / 3' }} · 全程自动完成，无需手动填写表单
            </p>
          </div>
        </div>

        <!-- 错误提示 -->
        <p v-if="stage === 'error' && errorMessage" class="rounded-xl border border-danger/25 bg-danger-soft px-4 py-3 text-sm text-danger-strong" role="alert">
          {{ errorMessage }}
        </p>

        <!-- 登录态/防爬受限页的零字段粘贴兜底：Ctrl+A 全选复制粘贴即可自动完成 -->
        <div
          v-if="showPasteFallback"
          data-testid="fengyue-paste-fallback"
          class="space-y-3 rounded-xl border border-warning/30 bg-warning-soft/40 p-4"
        >
          <p class="text-xs leading-relaxed text-ink-primary">
            {{ pasteFallbackReason || '在浏览器打开目标卡片页，按 Ctrl+A（或 Cmd+A）全选复制页面文字粘贴到下方，平台大模型会自动提取标题、人物、开场与规则并直接落库：' }}
          </p>
          <AppTextarea
            v-model="pastedPageText"
            data-testid="fengyue-paste-textarea"
            :rows="4"
            auto-grow
            :disabled="isBusy"
            placeholder="直接在此 Ctrl+V 粘贴网页全文内容，无需整理格式…"
          />
          <div class="flex justify-end">
            <AppButton
              data-testid="fengyue-paste-submit"
              variant="gradient"
              size="sm"
              :loading="isBusy"
              :disabled="!pastedPageText.trim() || isBusy"
              @click="runPasteFallbackAutoComplete"
            >
              自动提取并落库
            </AppButton>
          </div>
        </div>
      </AppCard>

      <!-- 场景 A：输入的是榜单链接（如 daily_rank），展示自动提取出的榜单卡片并支持一键批量搬运 -->
      <AppCard v-if="rankingItems.length" padding="lg" class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-base font-semibold text-ink-primary">{{ rankingListTitle }}（共发现 {{ rankingItems.length }} 张卡片）</h2>
            <p class="mt-0.5 text-xs text-ink-muted">勾选需要的卡片点击右侧按钮，平台大模型将逐张自动生成四件套并入库。</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <AppButton
              size="sm"
              variant="secondary"
              :disabled="rankingQueueRunning"
              @click="rankingItems.forEach((r) => { r.selected = true })"
            >
              全选
            </AppButton>
            <AppButton
              size="sm"
              variant="gradient"
              :loading="rankingQueueRunning"
              :disabled="!selectedRankingCount || rankingQueueRunning"
              @click="runSelectedRankingAutoImport"
            >
              {{ rankingQueueRunning ? '正在依次自动搬运…' : `一键自动搬运已选 (${selectedRankingCount})` }}
            </AppButton>
          </div>
        </div>

        <div class="divide-y divide-border-subtle rounded-xl border border-border bg-surface">
          <div
            v-for="row in rankingItems"
            :key="row.appId"
            class="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center"
          >
            <div class="flex min-w-0 flex-1 items-start gap-3">
              <input
                v-model="row.selected"
                type="checkbox"
                :disabled="rankingQueueRunning || row.runState === 'done'"
                class="mt-1 h-4 w-4 rounded border-border text-brand-500"
              />
              <div class="min-w-0 flex-1">
                <p class="truncate text-sm font-semibold text-ink-primary">{{ row.title }}</p>
                <p v-if="row.summary" class="mt-0.5 line-clamp-1 text-xs text-ink-secondary">{{ row.summary }}</p>
                <div v-if="row.tags.length" class="mt-1 flex flex-wrap gap-1">
                  <span v-for="t in row.tags.slice(0, 5)" :key="t" class="resource-tag">{{ t }}</span>
                </div>
              </div>
            </div>

            <div class="flex shrink-0 flex-wrap items-center gap-2">
              <span
                class="text-xs"
                :class="row.runState === 'failed' ? 'text-danger-strong' : row.runState === 'done' ? 'text-success-strong' : 'text-ink-muted'"
              >
                {{ row.statusText }}
              </span>
              <AppButton
                v-if="row.runState === 'idle' || row.runState === 'failed'"
                size="sm"
                variant="secondary"
                :disabled="rankingQueueRunning"
                @click="importSingleRankingRow(row).then(() => refreshStoresAfterInstall(Boolean(session.isAdmin && autoPublishPublic)))"
              >
                单张搬运
              </AppButton>
              <AppButton
                v-if="row.result?.story"
                size="sm"
                variant="gradient"
                @click="startPlaytestForResult(row.result)"
              >
                立即试玩
              </AppButton>
              <AppButton
                v-if="row.result?.workId"
                size="sm"
                variant="secondary"
                @click="router.push(`/work/${encodeURIComponent(row.result.workId)}`)"
              >
                公共作品
              </AppButton>
            </div>
          </div>
        </div>
      </AppCard>

      <!-- 场景 B：单张卡片全自动落库完成结果卡 -->
      <AppCard v-if="installResult" data-testid="fengyue-oneclick-result" padding="lg" tone="glow" class="space-y-5">
        <div class="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div class="flex min-w-0 items-start gap-4">
            <img
              v-if="activeCoverDataUrl"
              :src="activeCoverDataUrl"
              alt=""
              class="h-20 w-14 shrink-0 rounded-xl object-cover ring-1 ring-border-subtle"
            />
            <div class="min-w-0 space-y-1.5">
              <div class="flex flex-wrap items-center gap-2">
                <span class="rounded-full bg-success-soft px-2.5 py-0.5 text-xs font-semibold text-success-strong">
                  {{
                    installResult.status === 'published'
                      ? `已自动入库并上架社区 v${installResult.work?.versionNumber || 1}`
                      : installResult.status === 'duplicate'
                        ? '已自动关联社区同名作品'
                        : '已自动入库完成'
                  }}
                </span>
                <h2 class="truncate text-lg font-semibold text-ink-primary">
                  {{ installResult.story?.title || installResult.work?.title || draft.storyTitle }}
                </h2>
              </div>
              <p v-if="draft.storySummary" class="text-sm leading-relaxed text-ink-secondary">
                {{ draft.storySummary }}
              </p>
              <p v-if="installResult.storyId" class="text-xs text-ink-muted">
                已自动配置：主持角色卡「{{ installResult.characterAvatar }}」
                · {{ installResult.worldName ? `世界书「${installResult.worldName}」(${draft.worldEntries.length} 条)` : '轻量单卡模式' }}
                · {{ installResult.modIds.length }} 个专属提示词 MOD
              </p>
            </div>
          </div>

          <div class="flex shrink-0 flex-wrap items-center gap-2">
            <AppButton
              v-if="installResult.story"
              data-testid="fengyue-playtest-now"
              variant="gradient"
              :loading="launchingPlaytest"
              @click="startPlaytestForResult(installResult)"
            >
              立即开局试玩
            </AppButton>
            <AppButton
              v-if="installResult.workId"
              variant="secondary"
              @click="router.push(`/work/${encodeURIComponent(installResult.workId)}`)"
            >
              查看公共作品
            </AppButton>
            <AppButton
              v-if="installResult.storyId"
              variant="secondary"
              @click="router.push(`/story/${encodeURIComponent(installResult.storyId)}`)"
            >
              查看故事详情
            </AppButton>
          </div>
        </div>

        <!-- 生成的折叠互动大厅预览 -->
        <div
          v-if="renderedOpeningHtml"
          data-testid="script-opening-live-preview"
          class="rounded-2xl border border-border-subtle bg-surface p-4 text-sm leading-relaxed text-ink-primary"
        >
          <p class="mb-2 text-xs font-medium text-ink-muted">自动生成的互动开场预览（可直接点击展开折叠项）：</p>
          <div class="prose max-w-none break-words" v-html="renderedOpeningHtml" />
        </div>

        <!-- 高级微调区默认完全折叠，不打扰主流程 -->
        <details class="rounded-xl border border-border-subtle bg-surface-sunken/40 px-4 py-3">
          <summary class="cursor-pointer select-none text-xs font-medium text-ink-secondary hover:text-ink-primary">
            需要微调自动生成的设定细节？点击展开高级编辑器（选填）
          </summary>

          <div class="mt-4 space-y-4 border-t border-border-subtle pt-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <AppTabs v-model="activeEditorTab" :tabs="editorTabs" />
              <AppSegmentedControl v-model="structureMode" size="sm" :options="structureOptions" />
            </div>

            <div v-if="activeEditorTab === 'story'" class="space-y-3">
              <div class="grid gap-3 sm:grid-cols-2">
                <AppFormField label="故事标题"><AppInput v-model="draft.storyTitle" /></AppFormField>
                <AppFormField label="标签"><AppInput v-model="storyTagsText" /></AppFormField>
              </div>
              <AppFormField label="简介"><AppTextarea v-model="draft.storySummary" :rows="2" auto-grow /></AppFormField>
              <AppFormField label="故事场景"><AppTextarea v-model="draft.storyScenario" :rows="3" auto-grow /></AppFormField>
              <AppFormField label="额外系统规则"><AppTextarea v-model="draft.storySystemAppend" :rows="3" auto-grow /></AppFormField>
              <AppFormField label="AI 开场（原生 <details> 折叠菜单）">
                <AppTextarea v-model="draft.storyOpeningAssistantMessage" :rows="8" auto-grow />
              </AppFormField>
            </div>

            <div v-else-if="activeEditorTab === 'host'" class="space-y-3">
              <AppFormField label="主持角色名称"><AppInput v-model="draft.hostName" /></AppFormField>
              <AppFormField label="主持规则描述"><AppTextarea v-model="draft.hostDescription" :rows="4" auto-grow /></AppFormField>
              <AppFormField label="示例对话"><AppTextarea v-model="draft.hostMesExample" :rows="4" auto-grow /></AppFormField>
            </div>

            <div v-else-if="activeEditorTab === 'world'" class="space-y-3">
              <AppCheckbox v-model="draft.worldEnabled">启用独立世界书</AppCheckbox>
              <AppFormField v-if="draft.worldEnabled" label="世界书名称"><AppInput v-model="draft.worldName" /></AppFormField>
              <div v-if="draft.worldEnabled" class="space-y-3">
                <div v-for="(entry, idx) in draft.worldEntries" :key="idx" class="space-y-2 rounded-xl border border-border-subtle bg-surface p-3">
                  <div class="flex items-center justify-between gap-2">
                    <AppInput v-model="entry.comment" class="flex-1" />
                    <AppCheckbox v-model="entry.constant">常驻</AppCheckbox>
                  </div>
                  <AppInput
                    v-if="!entry.constant"
                    :model-value="entry.key.join('，')"
                    placeholder="触发关键词"
                    @update:model-value="(val: string) => updateWorldEntryKeys(idx, val)"
                  />
                  <AppTextarea v-model="entry.content" :rows="3" auto-grow />
                </div>
              </div>
            </div>

            <div v-else class="space-y-3">
              <div v-for="(mod, idx) in draft.mods" :key="idx" class="space-y-2 rounded-xl border border-border-subtle bg-surface p-3">
                <div class="grid gap-2 sm:grid-cols-[1fr_180px]">
                  <AppInput v-model="mod.name" />
                  <AppSelect v-model="mod.position">
                    <option v-for="opt in modPositionOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
                  </AppSelect>
                </div>
                <AppTextarea v-model="mod.content" :rows="3" auto-grow />
              </div>
            </div>

            <div class="flex justify-end">
              <AppButton size="sm" variant="primary" :loading="savingTweak" @click="saveAdvancedTweaks">
                保存微调更新
              </AppButton>
            </div>
          </div>
        </details>
      </AppCard>

      <!-- 本机浏览器同步控制台 Worker 专用批量投递口（仅在 ?mode=batch 时展开，平时隐藏保持界面极简） -->
      <AppCard v-if="session.isAdmin && showBatchPanel" padding="lg" class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 class="text-sm font-semibold text-ink-primary">本地同步控制台批量 JSON 投递口</h2>
          <AppCheckbox v-model="batchPublishPublic">同时发布公共社区</AppCheckbox>
        </div>
        <AppTextarea
          v-model="batchJsonInput"
          data-testid="script-bundle-batch-input"
          :rows="4"
          :disabled="batchRunning"
          placeholder="粘贴剧本包 JSON 数组…"
        />
        <div class="flex flex-wrap items-center gap-3">
          <AppButton
            data-testid="script-bundle-batch-submit"
            size="sm"
            variant="primary"
            :loading="batchRunning"
            :disabled="!batchJsonInput.trim()"
            @click="runBatchInstall"
          >
            执行批量落库
          </AppButton>
          <span
            data-testid="script-bundle-batch-status"
            :data-batch-state="batchRunning ? 'running' : batchDone ? 'done' : 'idle'"
            class="text-xs text-ink-muted"
          >
            {{ batchRunning ? '批量处理中…' : batchDone ? `已完成 ${batchResults.length} 项` : '等待投递' }}
          </span>
          <span v-if="batchError" class="text-xs text-danger-strong">{{ batchError }}</span>
        </div>
        <ul v-if="batchResults.length" class="divide-y divide-border-subtle rounded-xl border border-border">
          <li
            v-for="item in batchResults"
            :key="`${item.index}-${item.appId || item.title}`"
            data-testid="script-bundle-batch-item"
            :data-app-id="item.appId"
            :data-install-status="item.status"
            :data-work-id="item.workId"
            :data-story-id="item.storyId"
            class="flex items-center justify-between gap-2 px-3 py-2 text-xs"
          >
            <span class="truncate text-ink-primary">{{ item.title }}</span>
            <span>{{ item.status }}</span>
          </li>
        </ul>
      </AppCard>
    </main>
  </div>
</template>
