<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { generateReply } from '@/api/generate'
import { getApiErrorMessage } from '@/api/client'
import { invalidateSettingsCache } from '@/api/settings'
import type { CommunityModPosition } from '@/api/community'
import {
  installScriptBundle,
  installScriptBundleBatch,
  type ScriptBundleBatchResultItem,
  type ScriptBundleInstallInput,
  type ScriptBundleInstallResult,
} from '@/api/scriptBundles'
import {
  DEFAULT_SCRIPT_HOST_RULES,
  DEFAULT_SUMMARY_MOD_CONTENT,
  READONLY_PAGE_CAPTURE_SNIPPET,
  buildInstallInputFromDraft,
  buildScriptMigrationPayload,
  createAdourSampleDraft,
  createAdourSampleMaterial,
  createEmptyScriptDraft,
  extractFengyueAppId,
  importDraftFromBundleJson,
  parsePastedSourceMaterial,
  parseScriptMigrationDraft,
  type EditableScriptBundleDraft,
  type ScriptContentTone,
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

const structureOptions: { value: ScriptStructureMode; label: string }[] = [
  { value: 'full_bundle', label: '完整四件套（世界书 + 折叠大厅）' },
  { value: 'lightweight_story', label: '轻量单故事卡（无世界书）' },
]

const toneOptions: { value: ScriptContentTone; label: string }[] = [
  { value: 'original_adult', label: '保留原版成人向设定' },
  { value: 'campus_daily', label: '日常温和化改写' },
]

const hostModeOptions: { value: 'create' | 'reuse'; label: string }[] = [
  { value: 'create', label: '新建主持角色卡' },
  { value: 'reuse', label: '复用已有角色卡' },
]

const modPositionOptions: { value: CommunityModPosition; label: string }[] = [
  { value: 'system_append', label: '系统后缀（放在角色提示末尾）' },
  { value: 'system_prepend', label: '系统前缀（放在系统提示最前）' },
  { value: 'user_suffix', label: '用户后缀（附在每轮用户输入后）' },
]

const structureMode = ref<ScriptStructureMode>('full_bundle')
const contentTone = ref<ScriptContentTone>('original_adult')
const hostMode = ref<'create' | 'reuse'>('create')
const existingHostAvatar = ref('')
const selectedProfileId = ref('')
const versionNote = ref('从 AI 风月互动剧本迁移')

const source = reactive({
  title: '',
  sourceUrl: 'https://aifuck.cc/zh/explore/apps?ranking=daily_rank&display=simple',
  appId: '',
  authorName: '',
  tagsInput: '',
  rawNotes: '',
})

const draft = ref<EditableScriptBundleDraft>(
  createEmptyScriptDraft({
    structureMode: structureMode.value,
    contentTone: contentTone.value,
  }),
)

const coverDataUrl = ref('')
const coverFileName = ref('')
const coverInputRef = ref<HTMLInputElement | null>(null)

const activeEditorTab = ref<'story' | 'host' | 'world' | 'mods' | 'json'>('story')
const generating = ref(false)
const generateError = ref('')
const installingPrivate = ref(false)
const publishingPublic = ref(false)
const launchingPlaytest = ref(false)
const installResult = ref<ScriptBundleInstallResult | null>(null)

const bundleJsonText = ref('')
const bundleJsonError = ref('')

// 管理员批量 JSON 落库面板（供本机风月日榜同步 Worker 或管理员批量粘贴使用）
const showBatchPanel = ref(route.query.mode === 'batch')
const batchJsonInput = ref('')
const batchPublishPublic = ref(true)
const batchRunning = ref(false)
const batchDone = ref(false)
const batchError = ref('')
const batchResults = ref<ScriptBundleBatchResultItem[]>([])

const editorTabs = computed(() => [
  { key: 'story', label: '故事卡与开场预览' },
  { key: 'host', label: '主持角色卡' },
  { key: 'world', label: `世界书 (${draft.value.worldEnabled ? draft.value.worldEntries.length : 0})` },
  { key: 'mods', label: `提示词 MOD (${draft.value.mods.length})` },
  { key: 'json', label: '整包 JSON' },
])

const renderedOpeningHtml = computed(() => {
  const text = draft.value.storyOpeningAssistantMessage.trim()
  if (!text) return ''
  return renderMarkdown(text)
})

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

const hostTagsText = computed({
  get: () => draft.value.hostTags.join('，'),
  set: (val: string) => {
    draft.value.hostTags = val
      .split(/[,，、\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 16)
  },
})

watch(
  () => source.sourceUrl,
  (nextUrl) => {
    const detected = extractFengyueAppId(nextUrl)
    if (detected && !source.appId.trim()) {
      source.appId = detected
    }
  },
)

watch(
  () => source.rawNotes,
  (nextRaw) => {
    const parsed = parsePastedSourceMaterial(nextRaw)
    if (!parsed) return
    if (parsed.title) source.title = parsed.title
    if (parsed.sourceUrl) source.sourceUrl = parsed.sourceUrl
    if (parsed.appId) source.appId = parsed.appId
    if (parsed.authorName) source.authorName = parsed.authorName
    if (parsed.tags?.length) source.tagsInput = parsed.tags.join('，')
    if (parsed.rawNotes && parsed.rawNotes !== nextRaw) {
      source.rawNotes = parsed.rawNotes
      ui.addToast('已自动解析提取脚本中的标题、来源链接与正文资料', 'success')
    }
  },
)

watch(structureMode, (mode) => {
  if (mode === 'lightweight_story') {
    draft.value.worldEnabled = false
  } else {
    draft.value.worldEnabled = true
    if (!draft.value.worldEntries.length) {
      draft.value.worldEntries.push({
        comment: '全局｜世界与玩法规则',
        content: '定义大厅各功能入口边界；浏览资料与拟定草稿不改变实际关系；玩家【导演】【修订】指令优先作为本局剧情事实。',
        constant: true,
        disable: false,
        key: [],
        order: 100,
      })
    }
  }
})

watch(activeEditorTab, (tab) => {
  if (tab === 'json') {
    syncBundleJsonFromDraft()
  }
})

function syncBundleJsonFromDraft() {
  const payload = buildInstallInputFromDraft(draft.value, {
    hostMode: hostMode.value,
    existingAvatar: existingHostAvatar.value,
    publishToCommunity: false,
    versionNote: versionNote.value,
    source: {
      title: source.title,
      sourceUrl: source.sourceUrl,
      appId: source.appId,
      authorName: source.authorName,
    },
  })
  bundleJsonText.value = JSON.stringify(payload, null, 2)
  bundleJsonError.value = ''
}

function applyBundleJsonToDraft() {
  try {
    const imported = importDraftFromBundleJson(bundleJsonText.value)
    draft.value = imported
    structureMode.value = imported.worldEnabled ? 'full_bundle' : 'lightweight_story'
    bundleJsonError.value = ''
    ui.addToast('整包 JSON 已载入编辑器', 'success')
  } catch (e: unknown) {
    bundleJsonError.value = `JSON 解析失败：${getApiErrorMessage(e)}`
  }
}

function loadSampleBundle() {
  const sampleSource = createAdourSampleMaterial()
  source.title = sampleSource.title
  source.sourceUrl = sampleSource.sourceUrl
  source.appId = sampleSource.appId
  source.authorName = sampleSource.authorName
  source.tagsInput = sampleSource.tags.join('，')
  source.rawNotes = sampleSource.rawNotes
  draft.value = createAdourSampleDraft({
    structureMode: structureMode.value,
    contentTone: contentTone.value,
  })
  installResult.value = null
  if (activeEditorTab.value === 'json') syncBundleJsonFromDraft()
  ui.addToast('已载入《亚朵》互动剧本四件套迁移样例，可直接预览折叠面板或一键落库', 'success')
}

function resetEmptyDraft() {
  draft.value = createEmptyScriptDraft({
    structureMode: structureMode.value,
    contentTone: contentTone.value,
  })
  if (source.title.trim()) {
    draft.value.storyTitle = source.title.trim()
    draft.value.hostName = `${source.title.trim()}-剧情主持人`
    draft.value.worldName = `${source.title.trim()}｜世界书`
  }
  installResult.value = null
  if (activeEditorTab.value === 'json') syncBundleJsonFromDraft()
}

async function copyCaptureSnippet() {
  try {
    await navigator.clipboard.writeText(READONLY_PAGE_CAPTURE_SNIPPET)
    ui.addToast('只读页面提取代码已复制，可在原站页面控制台运行后粘贴回此处', 'success')
  } catch (e: unknown) {
    ui.addToast(`复制失败：${getApiErrorMessage(e)}`, 'error')
  }
}

function triggerCoverUpload() {
  coverInputRef.value?.click()
}

function onCoverSelected(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!/^image\/(?:png|jpeg|webp)$/i.test(file.type)) {
    ui.addToast('封面仅支持 PNG、JPG 或 WebP 图片', 'warning')
    return
  }
  if (file.size > 10 * 1024 * 1024) {
    ui.addToast('封面图片不能超过 10 MB', 'warning')
    return
  }
  const reader = new FileReader()
  reader.onload = () => {
    if (typeof reader.result === 'string') {
      coverDataUrl.value = reader.result
      coverFileName.value = file.name
    }
  }
  reader.readAsDataURL(file)
}

function clearCover() {
  coverDataUrl.value = ''
  coverFileName.value = ''
}

function addWorldEntry() {
  draft.value.worldEnabled = true
  draft.value.worldEntries.push({
    comment: `人物｜新角色 ${draft.value.worldEntries.length}`,
    content: '【人物】填写姓名、成年年龄、身份、性格与行为逻辑。\n资料被加载不代表人物已经登场；示例台词不算实际发生过的对话。',
    constant: false,
    disable: false,
    key: [],
    order: 100,
  })
}

function removeWorldEntry(index: number) {
  draft.value.worldEntries.splice(index, 1)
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

function addPromptMod() {
  draft.value.mods.push({
    name: `${draft.value.storyTitle || '剧本'}｜自定义规则 ${draft.value.mods.length + 1}`,
    description: '补充输出格式、口吻或状态栏规则',
    position: 'system_append',
    content: '',
  })
}

function addStandardSummaryMod() {
  draft.value.mods.push({
    name: `${draft.value.storyTitle || '剧本'}｜场景摘要`,
    description: '每轮正文后显示时间地点、在场人物、已确认约定与待办，支持导演修订。',
    position: 'system_append',
    content: DEFAULT_SUMMARY_MOD_CONTENT,
  })
}

function removePromptMod(index: number) {
  draft.value.mods.splice(index, 1)
}

async function runAiDecomposition() {
  if (!source.title.trim() && !source.rawNotes.trim()) {
    ui.addToast('请先填写原剧本标题或粘贴观察到的原站界面/人物资料', 'warning')
    return
  }
  const profile = models.enabledProfiles.find((p) => p.id === selectedProfileId.value) || models.activeProfile
  if (!profile?.id || profile.enabled === false) {
    ui.addToast('当前没有可用的共享或个人模型，请先配置模型或直接载入样例编辑', 'warning')
    return
  }

  generating.value = true
  generateError.value = ''
  installResult.value = null
  try {
    const tags = source.tagsInput
      .split(/[,，、\n]/)
      .map((t) => t.trim())
      .filter(Boolean)
    const payload = buildScriptMigrationPayload(
      profile,
      {
        title: source.title.trim(),
        sourceUrl: source.sourceUrl.trim(),
        appId: source.appId.trim() || extractFengyueAppId(source.sourceUrl),
        authorName: source.authorName.trim(),
        tags,
        rawNotes: source.rawNotes.trim(),
      },
      {
        structureMode: structureMode.value,
        contentTone: contentTone.value,
      },
    )
    const replyText = await generateReply(payload)
    draft.value = parseScriptMigrationDraft(
      replyText,
      {
        structureMode: structureMode.value,
        contentTone: contentTone.value,
      },
      source.title.trim(),
    )
    activeEditorTab.value = 'story'
    ui.addToast('AI 已完成互动剧本四件套拆解，可在下方预览折叠菜单并微调', 'success')
  } catch (e: unknown) {
    generateError.value = `AI 拆解失败：${getApiErrorMessage(e)}`
    ui.addToast(generateError.value, 'error')
  } finally {
    generating.value = false
  }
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

async function submitBundle(publishToCommunity: boolean) {
  if (activeEditorTab.value === 'json') {
    applyBundleJsonToDraft()
    if (bundleJsonError.value) return
  }
  if (!draft.value.storyTitle.trim()) {
    ui.addToast('请先填写故事卡标题', 'warning')
    activeEditorTab.value = 'story'
    return
  }
  if (!draft.value.storyOpeningAssistantMessage.trim()) {
    ui.addToast('请填写 AI 开场内容（折叠大厅或开场目录）', 'warning')
    activeEditorTab.value = 'story'
    return
  }
  if (hostMode.value === 'reuse' && !existingHostAvatar.value) {
    ui.addToast('请选择要复用的主持角色卡，或切换为新建主持角色卡', 'warning')
    activeEditorTab.value = 'host'
    return
  }

  if (publishToCommunity) publishingPublic.value = true
  else installingPrivate.value = true

  try {
    const payload = buildInstallInputFromDraft(draft.value, {
      hostMode: hostMode.value,
      existingAvatar: existingHostAvatar.value,
      coverDataUrl: coverDataUrl.value || undefined,
      publishToCommunity,
      versionNote: versionNote.value,
      source: {
        title: source.title,
        sourceUrl: source.sourceUrl,
        appId: source.appId,
        authorName: source.authorName,
      },
    })
    const result = await installScriptBundle(payload)
    installResult.value = result
    await refreshStoresAfterInstall(publishToCommunity)

    if (result.status === 'duplicate') {
      ui.addToast('公共社区已存在完全一致的剧本版本，已自动关联现有作品', 'success')
    } else if (result.status === 'published') {
      ui.addToast('互动剧本四件套已存入私人库并发布到公共社区', 'success')
    } else {
      ui.addToast('互动剧本四件套已原子写入私人库，可立即开局试玩', 'success')
    }
  } catch (e: unknown) {
    ui.addToast(`落库失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    installingPrivate.value = false
    publishingPublic.value = false
  }
}

async function startPlaytestNow() {
  const res = installResult.value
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
    ui.addToast(`创建试玩存档失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    launchingPlaytest.value = false
  }
}

function parseBatchBundles(raw: string): ScriptBundleInstallInput[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('批量输入不是合法的 JSON')
  }
  const items = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items))
      ? (parsed as { items: unknown[] }).items
      : null
  if (!items || !items.length) {
    throw new Error('请粘贴非空 JSON 数组（每项为一个互动剧本包对象）')
  }
  if (items.length > 50) {
    throw new Error('单次批量最多提交 50 个互动剧本')
  }
  return items.map((item) => {
    const obj = (item && typeof item === 'object' ? item : {}) as ScriptBundleInstallInput
    return {
      ...obj,
      publishToCommunity: obj.publishToCommunity ?? batchPublishPublic.value,
    }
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
    batchError.value = getApiErrorMessage(e, '批量 JSON 格式无效')
    return
  }

  batchRunning.value = true
  batchResults.value = []
  const chunkSize = 10
  try {
    for (let offset = 0; offset < bundles.length; offset += chunkSize) {
      const chunk = bundles.slice(offset, offset + chunkSize)
      const response = await installScriptBundleBatch(chunk)
      for (const item of response.results) {
        batchResults.value.push({
          ...item,
          index: offset + item.index,
        })
      }
    }
    batchDone.value = true
    await refreshStoresAfterInstall(batchPublishPublic.value)
    ui.addToast(`批量处理完成（共 ${batchResults.value.length} 个剧本）`, 'success')
  } catch (e: unknown) {
    batchError.value = `批量导入中断：${getApiErrorMessage(e)}`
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
  if (!existingHostAvatar.value && charsStore.characters[0]?.avatar) {
    existingHostAvatar.value = charsStore.characters[0].avatar
  }
})
</script>

<template>
  <div class="min-h-[100dvh] bg-bg">
    <input
      ref="coverInputRef"
      type="file"
      accept="image/png,image/jpeg,image/webp"
      class="hidden"
      @change="onCoverSelected"
    />

    <AppPageHeader
      title="互动剧本搬运工坊"
      subtitle="将 AI 风月等外部互动应用一键拆解为「主持角色卡 + 世界书 + 提示词 MOD + 折叠大厅故事卡」"
      back-to="/create"
      width="page"
    >
      <template #actions>
        <AppButton size="sm" variant="secondary" @click="loadSampleBundle">
          载入亚朵迁移样例
        </AppButton>
        <AppButton
          v-if="session.isAdmin"
          size="sm"
          :variant="showBatchPanel ? 'primary' : 'secondary'"
          @click="showBatchPanel = !showBatchPanel"
        >
          {{ showBatchPanel ? '收起批量导入' : '批量 JSON 同步入口' }}
        </AppButton>
      </template>
    </AppPageHeader>

    <main class="page-shell space-y-6 animate-fade-in-up">
      <!-- 管理员批量导入面板（供本地风月日榜同步控制台 Worker 或手工批量 JSON 投递） -->
      <AppCard v-if="session.isAdmin && showBatchPanel" padding="lg" tone="glow" class="space-y-4">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 class="text-base font-semibold text-ink-primary">批量互动剧本同步入口（管理员 / 本地风月控制台联动）</h2>
            <p class="mt-1 text-sm text-ink-muted">
              配合本机 <code>127.0.0.1:4317</code> 同步控制台的「AI 风月日榜」Tab，或直接粘贴剧本包 JSON 数组（每批 10 项自动分块原子落库与查重）。
            </p>
          </div>
          <AppCheckbox v-model="batchPublishPublic">同时发布为公共社区作品</AppCheckbox>
        </div>

        <AppTextarea
          v-model="batchJsonInput"
          data-testid="script-bundle-batch-input"
          :rows="5"
          :disabled="batchRunning"
          placeholder='[{"externalSource":{"provider":"fengyue","appId":"...","sourceUrl":"https://aifuck.cc/zh/explore/apps?ranking=daily_rank&display=simple"},"hostCharacter":{"mode":"create","name":"...","description":"..."},"world":{"name":"...","entries":[...]},"mods":[...],"story":{"title":"...","openingAssistantMessage":"<details open>...</details>"}}]'
        />

        <div class="flex flex-wrap items-center gap-3">
          <AppButton
            data-testid="script-bundle-batch-submit"
            variant="gradient"
            :loading="batchRunning"
            :disabled="!batchJsonInput.trim()"
            @click="runBatchInstall"
          >
            {{ batchRunning ? '批量落库中…' : '执行批量落库' }}
          </AppButton>
          <span
            data-testid="script-bundle-batch-status"
            :data-batch-state="batchRunning ? 'running' : batchDone ? 'done' : 'idle'"
            class="text-xs text-ink-muted"
          >
            <template v-if="batchRunning">已处理 {{ batchResults.length }} 项…</template>
            <template v-else-if="batchDone">已完成 {{ batchResults.length }} 项</template>
            <template v-else>支持同 appId 自动版本升级与完全相同内容去重</template>
          </span>
          <span v-if="batchError" class="text-sm text-danger-strong">{{ batchError }}</span>
        </div>

        <ul v-if="batchResults.length" class="divide-y divide-border-subtle rounded-xl border border-border bg-surface">
          <li
            v-for="item in batchResults"
            :key="`${item.index}-${item.appId || item.title}`"
            data-testid="script-bundle-batch-item"
            :data-app-id="item.appId"
            :data-install-status="item.status"
            :data-work-id="item.workId"
            :data-story-id="item.storyId"
            class="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm"
          >
            <span class="min-w-0 flex-1 truncate font-medium text-ink-primary">{{ item.title }}</span>
            <span
              class="text-xs"
              :class="item.status === 'failed' ? 'text-danger-strong' : 'text-success-strong'"
            >
              {{
                item.status === 'published'
                  ? `已发布公共区 (v${item.versionNumber || 1})`
                  : item.status === 'duplicate'
                    ? '公共区重复已关联'
                    : item.status === 'installed'
                      ? '已存入私人库'
                      : `失败：${item.error}`
              }}
            </span>
            <div class="flex items-center gap-2">
              <AppButton v-if="item.storyId" size="sm" variant="secondary" @click="router.push(`/story/${encodeURIComponent(item.storyId)}`)">
                故事详情
              </AppButton>
              <AppButton v-if="item.workId" size="sm" variant="secondary" @click="router.push(`/work/${encodeURIComponent(item.workId)}`)">
                公共作品
              </AppButton>
            </div>
          </li>
        </ul>
      </AppCard>

      <!-- 落库完成横幅：一键开局试玩 / 查看故事详情 / 查看公共作品 -->
      <AppCard
        v-if="installResult"
        padding="md"
        tone="glow"
        class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"
      >
        <div class="space-y-1">
          <p class="text-sm font-semibold text-ink-primary">
            <template v-if="installResult.status === 'published'">
              已存入私人库并发布到公共社区（版本 v{{ installResult.work?.versionNumber || 1 }}）
            </template>
            <template v-else-if="installResult.status === 'duplicate'">
              公共社区已存在相同内容的搬运作品，已直接关联现有公共作品
            </template>
            <template v-else>
              互动剧本四件套已写入你的私人资料库
            </template>
          </p>
          <p class="text-xs text-ink-secondary">
            <template v-if="installResult.storyId">
              主持卡：{{ installResult.characterAvatar }}
              · 世界书：{{ installResult.worldName || '未绑定（轻量单故事卡）' }}
              · 默认加载 MOD：{{ installResult.modIds.length }} 项
            </template>
            <template v-else-if="installResult.work">
              作品标题：{{ installResult.work.title }}
            </template>
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <AppButton
            v-if="installResult.story"
            size="sm"
            variant="gradient"
            :loading="launchingPlaytest"
            @click="startPlaytestNow"
          >
            立即开局试玩
          </AppButton>
          <AppButton
            v-if="installResult.storyId"
            size="sm"
            variant="secondary"
            @click="router.push(`/story/${encodeURIComponent(installResult.storyId)}`)"
          >
            查看故事卡
          </AppButton>
          <AppButton
            v-if="installResult.workId"
            size="sm"
            variant="secondary"
            @click="router.push(`/work/${encodeURIComponent(installResult.workId)}`)"
          >
            查看公共作品
          </AppButton>
        </div>
      </AppCard>

      <!-- 步骤 1：来源资料与转换预设 -->
      <AppCard padding="lg" class="space-y-5">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 class="text-base font-semibold text-ink-primary">1. 填入原剧本资料与转换预设</h2>
            <p class="mt-1 text-sm text-ink-muted">
              粘贴从风月应用页观察到的标题、入口菜单与人物介绍（或直接粘贴只读提取脚本输出的 JSON），选择结构与尺度后由模型一键拆解为四件套。
            </p>
          </div>
          <details class="rounded-xl border border-border-subtle bg-surface-sunken px-3 py-2 text-xs text-ink-secondary">
            <summary class="cursor-pointer font-medium text-brand-300">
              如何从打开的原站页面一键提取可见文字？
            </summary>
            <div class="mt-2 max-w-xl space-y-2">
              <p>
                1）管理员批量搬运日榜可直接打开本机 <code>http://127.0.0.1:4317</code> 同步控制台切换到「AI 风月日榜」一键拉榜勾选；
              </p>
              <p>
                2）单篇快速提取：在已打开的原剧本页面按 F12 控制台粘贴运行下方只读提取代码（仅读取页面可见文字，不触碰任何 Cookie 或登录凭据），随后直接粘贴到下方「原剧本观察资料」框即可自动回填字段：
              </p>
              <div class="flex justify-end">
                <AppButton size="sm" variant="secondary" @click="copyCaptureSnippet">复制只读提取代码</AppButton>
              </div>
            </div>
          </details>
        </div>

        <div class="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          <AppFormField label="原剧本标题">
            <AppInput v-model="source.title" placeholder="例如：亚朵｜双人互动大厅" />
          </AppFormField>
          <AppFormField label="原站链接（选填，用于查重追踪）">
            <AppInput v-model="source.sourceUrl" placeholder="https://aifuck.cc/zh/explore/apps?..." />
          </AppFormField>
          <AppFormField label="外部 App ID（选填，自动从链接提取）">
            <AppInput v-model="source.appId" placeholder="UUID 或应用标识" />
          </AppFormField>
          <AppFormField label="原标签（逗号分隔）">
            <AppInput v-model="source.tagsInput" placeholder="现代都市，多角色，互动叙事" />
          </AppFormField>
        </div>

        <AppFormField
          label="原剧本观察资料 / 提取脚本 JSON"
          hint="描述原站有哪些主入口（大厅/消息/预约/定制等）、主要人物的公开档案与互动规则；直接粘贴提取器 JSON 会自动填充上方字段。"
        >
          <AppTextarea
            v-model="source.rawNotes"
            :rows="5"
            auto-grow
            placeholder="粘贴原剧本简介、各个人物姓名/年龄/性格/外貌、功能菜单或玩法说明……"
          />
        </AppFormField>

        <!-- 三个预设开关 -->
        <div class="grid gap-4 rounded-xl border border-border-subtle bg-surface-sunken/50 p-4 lg:grid-cols-3">
          <div class="space-y-1.5">
            <p class="text-xs font-semibold text-ink-primary">结构模板</p>
            <AppSegmentedControl v-model="structureMode" size="sm" :options="structureOptions" aria-label="剧本结构模板" />
            <p class="text-[11px] leading-relaxed text-ink-muted">
              {{ structureMode === 'full_bundle' ? '多角色档案拆入关键词世界书，开场生成可点击展开的 <details> 折叠大厅。' : '不建独立世界书，人物公开目录直接写入故事开场，适合快速爽文开局。' }}
            </p>
          </div>

          <div class="space-y-1.5">
            <p class="text-xs font-semibold text-ink-primary">内容描写尺度</p>
            <AppSegmentedControl v-model="contentTone" size="sm" :options="toneOptions" aria-label="内容描写尺度" />
            <p class="text-[11px] leading-relaxed text-ink-muted">
              {{ contentTone === 'original_adult' ? '保留原版成人向陪伴/情感张力与隐藏面解锁，守住全员满 18 岁与明确自愿底线。' : '将露骨身体描写与付费关系温和改写为校园/都市日常活动协商与克制对白。' }}
            </p>
          </div>

          <div class="space-y-1.5">
            <p class="text-xs font-semibold text-ink-primary">主持角色卡与封面</p>
            <div class="flex flex-wrap items-center gap-2">
              <AppSegmentedControl v-model="hostMode" size="sm" :options="hostModeOptions" aria-label="主持卡模式" />
              <AppButton size="sm" variant="secondary" @click="triggerCoverUpload">
                {{ coverFileName ? '更换封面' : '上传封面图' }}
              </AppButton>
              <button
                v-if="coverFileName"
                type="button"
                class="text-xs text-ink-muted hover:text-danger"
                @click="clearCover"
              >
                清除
              </button>
            </div>
            <div v-if="hostMode === 'reuse'" class="pt-1">
              <AppSelect v-model="existingHostAvatar">
                <option v-for="c in charsStore.characters" :key="c.avatar" :value="c.avatar">
                  {{ c.name }} ({{ c.avatar }})
                </option>
              </AppSelect>
            </div>
            <p v-else class="text-[11px] leading-relaxed text-ink-muted">
              {{ coverFileName ? `已选封面：${coverFileName}` : '自动生成主持人与共同编剧角色卡（同名同规则自动复用，不产生冗余副本）。' }}
            </p>
          </div>
        </div>

        <div class="flex flex-wrap items-end justify-between gap-4 pt-1">
          <div class="w-full sm:w-72">
            <AppFormField label="拆解模型">
              <AppSelect v-model="selectedProfileId">
                <option v-for="p in models.enabledProfiles" :key="p.id" :value="p.id">
                  {{ p.name }} · {{ p.model }}
                </option>
              </AppSelect>
            </AppFormField>
          </div>

          <div class="flex flex-wrap items-center gap-2.5">
            <AppButton variant="secondary" :disabled="generating" @click="resetEmptyDraft">
              重置为空白四件套手填
            </AppButton>
            <AppButton
              variant="gradient"
              :loading="generating"
              :disabled="generating"
              @click="runAiDecomposition"
            >
              {{ generating ? 'AI 正在拆解四件套…' : 'AI 一键拆解生成四件套' }}
            </AppButton>
          </div>
        </div>

        <p v-if="generateError" class="text-sm text-danger-strong" role="alert">{{ generateError }}</p>
      </AppCard>

      <!-- 步骤 2：四件套分栏编辑与实时折叠预览 -->
      <section class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 class="text-base font-semibold text-ink-primary">2. 核对与微调四件套资源</h2>
          <AppTabs v-model="activeEditorTab" :tabs="editorTabs" />
        </div>

        <!-- Tab 1: 故事卡与 <details> 实时开场预览 -->
        <div v-if="activeEditorTab === 'story'" class="grid items-start gap-6 xl:grid-cols-[minmax(0,1.15fr)_minmax(380px,0.95fr)]">
          <AppCard padding="lg" class="space-y-4">
            <div class="grid gap-4 sm:grid-cols-2">
              <AppFormField label="故事卡标题" required>
                <AppInput v-model="draft.storyTitle" placeholder="例如：亚朵｜双人互动大厅" />
              </AppFormField>
              <AppFormField label="故事标签（逗号分隔）">
                <AppInput v-model="storyTagsText" placeholder="现代都市，多角色，导演模式" />
              </AppFormField>
            </div>

            <AppFormField label="故事简介" hint="展示在探索页与社区卡片上的简短介绍。">
              <AppTextarea v-model="draft.storySummary" :rows="2" auto-grow />
            </AppFormField>

            <AppFormField label="故事场景（初始状态）" hint="建议明确新局为零接触、零历史记录状态，避免原站自带样例干扰本局剧情。">
              <AppTextarea v-model="draft.storyScenario" :rows="4" auto-grow />
            </AppFormField>

            <AppFormField label="额外系统规则（本剧本专属规则）" hint="定义普通行动、【导演】指定结果、【修订】局部覆盖及本剧本描写尺度。">
              <AppTextarea v-model="draft.storySystemAppend" :rows="4" auto-grow />
            </AppFormField>

            <AppFormField label="玩家开场消息（选填）" hint="使用折叠大厅菜单时建议留空，让玩家挑选菜单句子作为第一句话发出。">
              <AppTextarea v-model="draft.storyOpeningUserMessage" :rows="2" auto-grow placeholder="留空则由玩家发出第一条消息" />
            </AppFormField>

            <AppFormField
              label="AI 开场内容（支持 Markdown 与原生 <details> 折叠块）"
              required
              hint="请勿在 <details> 外层包裹 ```html 代码围栏，右侧可实时点击核验折叠交互效果。"
            >
              <AppTextarea v-model="draft.storyOpeningAssistantMessage" :rows="10" auto-grow />
            </AppFormField>
          </AppCard>

          <AppCard padding="lg" class="space-y-3 xl:sticky xl:top-20">
            <div class="flex items-center justify-between gap-2 border-b border-border-subtle pb-3">
              <div>
                <h3 class="text-sm font-semibold text-ink-primary">聊天开场实时交互预览</h3>
                <p class="mt-0.5 text-xs text-ink-muted">与真实聊天窗口使用同一渲染器，可直接点开折叠菜单核对排版与可复制指令</p>
              </div>
              <img
                v-if="coverDataUrl"
                :src="coverDataUrl"
                alt=""
                class="h-12 w-9 shrink-0 rounded-lg object-cover ring-1 ring-border-subtle"
              />
            </div>

            <div
              v-if="draft.storyOpeningUserMessage.trim()"
              class="ml-auto max-w-[85%] rounded-2xl bg-brand-gradient px-3.5 py-2.5 text-sm text-white"
            >
              {{ draft.storyOpeningUserMessage }}
            </div>

            <div
              v-if="renderedOpeningHtml"
              data-testid="script-opening-live-preview"
              class="rounded-2xl border border-border-subtle bg-surface p-4 text-sm leading-relaxed text-ink-primary"
            >
              <div class="prose max-w-none break-words" v-html="renderedOpeningHtml" />
            </div>
            <p v-else class="py-12 text-center text-sm text-ink-muted">
              填入 AI 开场内容或点击右上角「载入亚朵迁移样例」即可在此交互预览折叠大厅。
            </p>
          </AppCard>
        </div>

        <!-- Tab 2: 主持角色卡 -->
        <AppCard v-else-if="activeEditorTab === 'host'" padding="lg" class="space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 class="text-sm font-semibold text-ink-primary">剧情主持人角色卡</h3>
              <p class="mt-0.5 text-xs text-ink-muted">多人物互动剧本共用一张主持卡即可，由主持人扮演环境与配角，并识别【导演】与【修订】指令。</p>
            </div>
            <AppSegmentedControl v-model="hostMode" size="sm" :options="hostModeOptions" />
          </div>

          <div v-if="hostMode === 'reuse'" class="max-w-lg">
            <AppFormField label="选择已有角色卡作为主持人">
              <AppSelect v-model="existingHostAvatar">
                <option v-for="c in charsStore.characters" :key="c.avatar" :value="c.avatar">
                  {{ c.name }} ({{ c.avatar }})
                </option>
              </AppSelect>
            </AppFormField>
          </div>

          <div v-else class="space-y-4">
            <div class="grid gap-4 sm:grid-cols-2">
              <AppFormField label="主持角色名称" required>
                <AppInput v-model="draft.hostName" placeholder="例如：亚朵小故事-剧情主持人" />
              </AppFormField>
              <AppFormField label="角色标签（逗号分隔）">
                <AppInput v-model="hostTagsText" placeholder="互动剧本，主持人" />
              </AppFormField>
            </div>

            <AppFormField label="主持规则描述 (description)" required hint="规定谁控制玩家、谁演出配角，以及如何区分普通行动、【导演】指定结果与【修订】局部事实覆盖。">
              <AppTextarea v-model="draft.hostDescription" :rows="5" auto-grow />
            </AppFormField>

            <AppFormField label="示例对话 (mes_example)" hint="建议分别给出 1 轮普通询问和 1 轮【导演】直接开演的对比示例。">
              <AppTextarea v-model="draft.hostMesExample" :rows="5" auto-grow />
            </AppFormField>

            <div class="grid gap-4 sm:grid-cols-2">
              <AppFormField label="系统提示 (system_prompt，选填)">
                <AppTextarea v-model="draft.hostSystemPrompt" :rows="3" auto-grow />
              </AppFormField>
              <AppFormField label="后历史指令 (post_history_instructions，选填)">
                <AppTextarea v-model="draft.hostPostHistoryInstructions" :rows="3" auto-grow />
              </AppFormField>
            </div>
          </div>
        </AppCard>

        <!-- Tab 3: 世界书 -->
        <AppCard v-else-if="activeEditorTab === 'world'" padding="lg" class="space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="space-y-1">
              <AppCheckbox v-model="draft.worldEnabled">为本剧本启用并绑定独立世界书</AppCheckbox>
              <p class="text-xs text-ink-muted">常驻条目放全局规则；人物条目用角色全名与简称触发，避免未登场角色抢戏串线。</p>
            </div>
            <AppButton v-if="draft.worldEnabled" size="sm" variant="secondary" @click="addWorldEntry">
              + 新增世界书条目
            </AppButton>
          </div>

          <div v-if="draft.worldEnabled" class="space-y-4">
            <div class="max-w-md">
              <AppFormField label="世界书名称" required>
                <AppInput v-model="draft.worldName" placeholder="例如：亚朵｜大厅与人物" />
              </AppFormField>
            </div>

            <div class="space-y-3">
              <div
                v-for="(entry, idx) in draft.worldEntries"
                :key="idx"
                class="space-y-3 rounded-xl border border-border-subtle bg-surface-sunken/40 p-4"
              >
                <div class="flex flex-wrap items-center justify-between gap-3">
                  <div class="min-w-[220px] flex-1">
                    <AppInput v-model="entry.comment" placeholder="条目标题，例如：人物｜林绵绵" />
                  </div>
                  <div class="flex flex-wrap items-center gap-4">
                    <AppCheckbox v-model="entry.constant">常驻注入</AppCheckbox>
                    <button
                      type="button"
                      class="text-xs text-ink-muted hover:text-danger"
                      @click="removeWorldEntry(idx)"
                    >
                      删除条目
                    </button>
                  </div>
                </div>

                <AppFormField v-if="!entry.constant" label="触发关键词（逗号分隔）">
                  <AppInput
                    :model-value="entry.key.join('，')"
                    placeholder="例如：林绵绵，绵绵"
                    @update:model-value="(val: string) => updateWorldEntryKeys(idx, val)"
                  />
                </AppFormField>

                <AppFormField label="条目设定正文">
                  <AppTextarea v-model="entry.content" :rows="4" auto-grow />
                </AppFormField>
              </div>
            </div>
          </div>
          <p v-else class="py-6 text-sm text-ink-muted">
            当前为轻量单故事卡模式，不绑定独立世界书；勾选上方开关即可随时为本剧本添加关键词世界书。
          </p>
        </AppCard>

        <!-- Tab 4: 提示词 MOD -->
        <AppCard v-else-if="activeEditorTab === 'mods'" padding="lg" class="space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 class="text-sm font-semibold text-ink-primary">剧本专属提示词 MOD</h3>
              <p class="mt-0.5 text-xs text-ink-muted">落库时自动保持「全局启用」关闭，仅默认挂载到当前故事卡上，不污染其他普通角色聊天。</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <AppButton size="sm" variant="secondary" @click="addStandardSummaryMod">
                + 插入标准场景摘要 MOD
              </AppButton>
              <AppButton size="sm" variant="secondary" @click="addPromptMod">
                + 新增自定义 MOD
              </AppButton>
            </div>
          </div>

          <div v-if="draft.mods.length" class="space-y-3">
            <div
              v-for="(mod, idx) in draft.mods"
              :key="idx"
              class="space-y-3 rounded-xl border border-border-subtle bg-surface-sunken/40 p-4"
            >
              <div class="grid gap-3 sm:grid-cols-[1fr_240px_auto] sm:items-center">
                <AppInput v-model="mod.name" placeholder="MOD 名称，例如：亚朵｜场景摘要" />
                <AppSelect v-model="mod.position">
                  <option v-for="opt in modPositionOptions" :key="opt.value" :value="opt.value">
                    {{ opt.label }}
                  </option>
                </AppSelect>
                <button
                  type="button"
                  class="justify-self-end text-xs text-ink-muted hover:text-danger"
                  @click="removePromptMod(idx)"
                >
                  移除
                </button>
              </div>

              <AppInput v-model="mod.description" placeholder="一句话说明这个 MOD 的用途（选填）" />

              <AppTextarea v-model="mod.content" :rows="4" auto-grow placeholder="输入注入到请求中的规则提示词…" />
            </div>
          </div>
          <p v-else class="py-6 text-sm text-ink-muted">当前未添加剧本专属 MOD，点击右上角按钮可快速插入。</p>
        </AppCard>

        <!-- Tab 5: 整包 JSON 导入/导出 -->
        <AppCard v-else padding="lg" class="space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 class="text-sm font-semibold text-ink-primary">整包四件套 JSON</h3>
              <p class="mt-0.5 text-xs text-ink-muted">可复制备份完整剧本包，或粘贴外部生成的剧本包 JSON 一键还原到可视化表单。</p>
            </div>
            <div class="flex items-center gap-2">
              <AppButton size="sm" variant="secondary" @click="syncBundleJsonFromDraft">从表单刷新 JSON</AppButton>
              <AppButton size="sm" variant="primary" @click="applyBundleJsonToDraft">应用 JSON 到表单</AppButton>
            </div>
          </div>
          <AppTextarea v-model="bundleJsonText" :rows="14" auto-grow />
          <p v-if="bundleJsonError" class="text-sm text-danger-strong">{{ bundleJsonError }}</p>
        </AppCard>
      </section>

      <!-- 步骤 3：底部动作栏（一键入私人库 / 管理员打包发布公共社区） -->
      <AppCard padding="md" class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div class="flex flex-1 flex-wrap items-center gap-3">
          <span class="text-sm font-medium text-ink-primary">准备就绪：</span>
          <span class="text-xs text-ink-secondary">
            {{ hostMode === 'reuse' ? `复用主持卡 (${existingHostAvatar || '未选择'})` : `新建/复用主持卡「${draft.hostName || '未命名'}」` }}
            · {{ draft.worldEnabled ? `世界书 ${draft.worldEntries.length} 条目` : '无独立世界书' }}
            · {{ draft.mods.length }} 个专属 MOD
          </span>
          <div v-if="session.isAdmin" class="w-full sm:w-64">
            <AppInput v-model="versionNote" placeholder="公共发布版本备注（选填）" />
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2.5">
          <AppButton
            data-testid="script-install-private-btn"
            :variant="session.isAdmin ? 'secondary' : 'gradient'"
            :loading="installingPrivate"
            :disabled="installingPrivate || publishingPublic"
            @click="submitBundle(false)"
          >
            一键存入私人库
          </AppButton>
          <AppButton
            v-if="session.isAdmin"
            data-testid="script-publish-community-btn"
            variant="gradient"
            :loading="publishingPublic"
            :disabled="installingPrivate || publishingPublic"
            @click="submitBundle(true)"
          >
            存入并发布到公共社区
          </AppButton>
        </div>
      </AppCard>
    </main>
  </div>
</template>
