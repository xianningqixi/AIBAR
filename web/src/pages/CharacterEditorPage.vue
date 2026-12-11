<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import {
  createCharacter,
  createCharacterSnapshot,
  deleteCharacterSnapshot,
  editCharacter,
  editCharacterAvatar,
  extractCharacterWorldbook,
  fetchCharacter,
  listCharacterSnapshots,
  restoreCharacterSnapshot,
  type CharacterSnapshotSummary,
} from '@/api/characters'
import { useCharactersStore } from '@/stores/characters'
import { useUiStore } from '@/stores/ui'
import { useModelProfilesStore } from '@/stores/modelProfiles'
import { useImageGenStore } from '@/stores/imageGen'
import { useWorldInfoStore } from '@/stores/worldInfo'
import { generateReply } from '@/api/generate'
import { apiGetBlob, getApiErrorMessage } from '@/api/client'
import { confirmDialog, promptDialog } from '@/composables/useDialog'
import { buildGeneratePayload } from '@/lib/buildPayload'
import { analyzeCharacterBook } from '@/lib/characterBook'
import { clearWorldInfoCache, getMatchedWorldInfo } from '@/lib/worldInfoMatch'
import { formatDateTime } from '@/lib/format'
import type { Character, ImageAsset } from '@/api/types'
import AppButton from '@/components/ui/AppButton.vue'
import AppInput from '@/components/ui/AppInput.vue'
import AppSelect from '@/components/ui/AppSelect.vue'
import AppTextarea from '@/components/ui/AppTextarea.vue'
import AppCard from '@/components/ui/AppCard.vue'
import AppCheckbox from '@/components/ui/AppCheckbox.vue'
import AppFormField from '@/components/ui/AppFormField.vue'
import AppPageHeader from '@/components/ui/AppPageHeader.vue'
import ImageGenerateBox from '@/components/image/ImageGenerateBox.vue'
import { useSessionStore } from '@/stores/session'
import {
  buildCharacterAiEditPayload,
  buildCharacterDraftPayload,
  buildCharacterDraftQuestionsPayload,
  parseCharacterAiEditProposal,
  parseCharacterDraft,
  type CharacterAiEditProposal,
  type CharacterDraft,
  type EditableCharacterFieldKey,
} from '@/lib/aiDraft'
import { useAiDraft } from '@/composables/useAiDraft'
import { buildCharacterImagePrompt } from '@/lib/imagePrompts'
import { characterCover } from '@/lib/characterMeta'

const route = useRoute()
const router = useRouter()
const session = useSessionStore()
const chars = useCharactersStore()
const ui = useUiStore()
const models = useModelProfilesStore()
const imageGen = useImageGenStore()

const avatar = computed(() => decodeURIComponent((route.params.avatar as string) || ''))
const isEdit = computed(() => Boolean(avatar.value))
const createMode = computed(() => route.query.mode === 'advanced' ? 'advanced' : 'simple')
const isAdvancedCreate = computed(() => !isEdit.value && createMode.value === 'advanced')
const pageTitle = computed(() => {
  if (isEdit.value) return '编辑角色'
  return isAdvancedCreate.value ? '高级创建角色' : '简易创建角色'
})
const backTo = computed(() => isEdit.value ? '/characters' : '/create?kind=character')
const loading = ref(false)
const original = ref<Character | null>(null)
const worldInfoStore = useWorldInfoStore()
const worlds = computed(() => worldInfoStore.worlds)
const generatedAvatar = ref<ImageAsset | null>(null)
const uploadedAvatarFile = ref<File | null>(null)
const applyingAvatar = ref(false)
const avatarInput = ref<HTMLInputElement | null>(null)
const greetingsExpanded = ref(false)

const uploadedAvatarUrl = ref('')
watch(uploadedAvatarFile, (file) => {
  if (uploadedAvatarUrl.value) {
    URL.revokeObjectURL(uploadedAvatarUrl.value)
    uploadedAvatarUrl.value = ''
  }
  if (file) {
    uploadedAvatarUrl.value = URL.createObjectURL(file)
  }
})

const embeddedBookAnalysis = computed(() => analyzeCharacterBook(original.value))
const embeddedBookEntries = computed(() => embeddedBookAnalysis.value.entries)

const editorSections = computed(() => [
  ...(!isEdit.value ? [{ id: 'draft-card', label: 'AI 起草' }] : []),
  ...(isEdit.value ? [
    { id: 'ai-edit-card', label: 'AI 对话改卡' },
    { id: 'snapshots-card', label: '版本快照' },
  ] : []),
  ...(isEdit.value && embeddedBookEntries.value.length ? [
    { id: 'embedded-book-card', label: '内嵌世界书' },
  ] : []),
  { id: 'basic-card', label: '人物设定' },
  { id: 'image-card', label: '角色图片' },
  { id: 'chat-card', label: '对话样本' },
  { id: 'advanced-card', label: '高级字段' },
  { id: 'test-card', label: '试聊检查' },
])
const canGenerateImage = computed(() => session.isAdmin || Boolean(imageGen.sharedConfig?.enabled))
const activeSection = ref('basic-card')
function scrollToSection(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
let sectionObserver: IntersectionObserver | null = null

const form = reactive({
  ch_name: '',
  description: '',
  personality: '',
  scenario: '',
  first_mes: '',
  mes_example: '',
  creator_notes: '',
  tags: '',
  creator: '',
  character_version: '',
  system_prompt: '',
  post_history_instructions: '',
  alternate_greetings: [] as string[],
  world: '',
})

const visibleAlternateGreetings = computed(() => {
  if (greetingsExpanded.value || form.alternate_greetings.length <= 5) {
    return form.alternate_greetings.map((text, index) => ({ text, index }))
  }
  return form.alternate_greetings.slice(0, 5).map((text, index) => ({ text, index }))
})

function addAlternateGreeting() {
  form.alternate_greetings.push('')
  if (form.alternate_greetings.length > 5) {
    greetingsExpanded.value = true
  }
}

function updateAlternateGreeting(index: number, value: string) {
  if (index < 0 || index >= form.alternate_greetings.length) return
  form.alternate_greetings[index] = value
}

function removeAlternateGreeting(index: number) {
  if (index < 0 || index >= form.alternate_greetings.length) return
  form.alternate_greetings.splice(index, 1)
}

const test = reactive({
  profileId: '',
  world: '',
  prompt: '',
  loading: false,
  result: '',
  error: '',
})

// ---- AI 对话式改卡 + 版本快照 + 内嵌世界书一键提取 ----
const snapshots = ref<CharacterSnapshotSummary[]>([])
const snapshotsLoading = ref(false)
const snapshotBusy = ref(false)
const extractingWorldbook = ref(false)

const FIELD_LABELS: Record<EditableCharacterFieldKey, string> = {
  ch_name: '名称',
  description: '描述',
  personality: '性格',
  scenario: '场景',
  first_mes: '开场白',
  mes_example: '示例对话',
  creator_notes: '创作者备注',
  tags: '标签',
  system_prompt: '系统提示',
  post_history_instructions: '后历史指令',
  alternate_greetings: '备用开场白',
}

const aiEdit = reactive({
  profileId: '',
  instruction: '',
  loading: false,
  applying: false,
  error: '',
  proposal: null as CharacterAiEditProposal | null,
  selectedFields: {} as Record<string, boolean>,
})

const aiEditDiffRows = computed(() => {
  const proposal = aiEdit.proposal
  if (!proposal) return []
  const rows: Array<{
    key: EditableCharacterFieldKey
    label: string
    before: string
    after: string
  }> = []
  const changes = proposal.changes
  const keys = Object.keys(changes) as EditableCharacterFieldKey[]
  for (const key of keys) {
    if (key === 'tags' && changes.tags) {
      rows.push({
        key,
        label: FIELD_LABELS[key],
        before: form.tags || '(空)',
        after: changes.tags.join(', '),
      })
    } else if (key === 'alternate_greetings' && changes.alternate_greetings) {
      rows.push({
        key,
        label: `${FIELD_LABELS[key]} (${form.alternate_greetings.length} → ${changes.alternate_greetings.length})`,
        before: form.alternate_greetings.length
          ? form.alternate_greetings.map((g, i) => `[#${i + 1}] ${g}`).join('\n\n')
          : '(无备用开场白)',
        after: changes.alternate_greetings.map((g, i) => `[#${i + 1}] ${g}`).join('\n\n'),
      })
    } else {
      const val = changes[key]
      if (typeof val === 'string') {
        rows.push({
          key,
          label: FIELD_LABELS[key],
          before: String(form[key] || '(空)'),
          after: val,
        })
      }
    }
  }
  return rows
})

async function loadSnapshots() {
  if (!isEdit.value || !avatar.value) return
  snapshotsLoading.value = true
  try {
    snapshots.value = await listCharacterSnapshots(avatar.value)
  } catch {
    snapshots.value = []
  } finally {
    snapshotsLoading.value = false
  }
}

async function handleCreateSnapshot(customLabel?: string) {
  if (!isEdit.value || !avatar.value || snapshotBusy.value) return
  const label = customLabel ?? await promptDialog({
    title: '保存版本快照',
    defaultValue: form.character_version.trim()
      ? `${/^v/i.test(form.character_version.trim()) ? '' : 'v'}${form.character_version.trim()} 手动存档`
      : '手动存档',
    placeholder: '输入快照备注…',
    confirmText: '保存快照',
  })
  if (label === null) return
  snapshotBusy.value = true
  try {
    await createCharacterSnapshot(avatar.value, label.trim() || '手动存档')
    ui.addToast('已保存当前角色版本快照', 'success')
    await loadSnapshots()
  } catch (e: unknown) {
    ui.addToast(`快照创建失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    snapshotBusy.value = false
  }
}

async function handleRestoreSnapshot(snap: CharacterSnapshotSummary) {
  if (!isEdit.value || !avatar.value || snapshotBusy.value) return
  const ok = await confirmDialog({
    title: '回滚到此快照？',
    message: `将角色卡恢复至快照「${snap.label}」（${formatDateTime(snap.createdAt)}）？当前表单中未保存的改动将被覆盖。`,
    confirmText: '确认回滚',
  })
  if (!ok) return
  snapshotBusy.value = true
  try {
    const res = await restoreCharacterSnapshot(avatar.value, snap.id)
    const reloaded = res.character || await fetchCharacter(avatar.value)
    original.value = reloaded
    fillForm(reloaded)
    markFormSaved()
    await chars.load(true)
    ui.addToast(`已回滚至快照「${snap.label}」`, 'success')
  } catch (e: unknown) {
    ui.addToast(`回滚失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    snapshotBusy.value = false
  }
}

async function handleDeleteSnapshot(snap: CharacterSnapshotSummary) {
  if (!isEdit.value || !avatar.value || snapshotBusy.value) return
  if (!await confirmDialog({ title: '删除快照', message: `删除版本快照「${snap.label}」？`, danger: true, confirmText: '删除' })) return
  snapshotBusy.value = true
  try {
    await deleteCharacterSnapshot(avatar.value, snap.id)
    snapshots.value = snapshots.value.filter((item) => item.id !== snap.id)
    ui.addToast('快照已删除', 'success')
  } catch (e: unknown) {
    ui.addToast(`删除失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    snapshotBusy.value = false
  }
}

async function runAiEditProposal() {
  if (!aiEdit.instruction.trim()) {
    ui.addToast('请先输入修改要求', 'warning')
    return
  }
  const profile = models.getProfile(aiEdit.profileId) || models.activeProfile
  if (!profile?.id) {
    ui.addToast('未配置可用模型', 'warning')
    return
  }
  aiEdit.loading = true
  aiEdit.error = ''
  aiEdit.proposal = null
  try {
    const currentSnapshot = {
      ch_name: form.ch_name,
      description: form.description,
      personality: form.personality,
      scenario: form.scenario,
      first_mes: form.first_mes,
      mes_example: form.mes_example,
      creator_notes: form.creator_notes,
      tags: form.tags.split(',').map((t) => t.trim()).filter(Boolean),
      system_prompt: form.system_prompt,
      post_history_instructions: form.post_history_instructions,
      alternate_greetings: [...form.alternate_greetings],
    }
    const reqPayload = buildCharacterAiEditPayload(profile, aiEdit.instruction, currentSnapshot)
    const reply = await generateReply(reqPayload)
    const proposal = parseCharacterAiEditProposal(reply)
    const keys = Object.keys(proposal.changes)
    if (!keys.length) {
      throw new Error('模型未生成任何字段变更，请换一种更具体的描述重试')
    }
    const selected: Record<string, boolean> = {}
    for (const key of keys) selected[key] = true
    aiEdit.selectedFields = selected
    aiEdit.proposal = proposal
  } catch (e: unknown) {
    aiEdit.error = getApiErrorMessage(e, 'AI 改卡生成失败')
  } finally {
    aiEdit.loading = false
  }
}

async function applyAiEditProposal() {
  if (!aiEdit.proposal || aiEdit.applying) return
  const changes = aiEdit.proposal.changes
  const activeKeys = (Object.keys(changes) as EditableCharacterFieldKey[])
    .filter((k) => aiEdit.selectedFields[k])
  if (!activeKeys.length) {
    ui.addToast('请至少勾选一个要应用的字段', 'warning')
    return
  }
  aiEdit.applying = true
  try {
    if (isEdit.value && avatar.value) {
      try {
        await createCharacterSnapshot(avatar.value, 'AI 改卡前自动快照')
        void loadSnapshots()
      } catch {
        // 快照接口不可用时不阻断本地表单填入
      }
    }
    for (const key of activeKeys) {
      if (key === 'tags') {
        if (changes.tags) form.tags = changes.tags.join(', ')
      } else if (key === 'alternate_greetings') {
        if (changes.alternate_greetings) form.alternate_greetings = [...changes.alternate_greetings]
      } else {
        const val = changes[key]
        if (typeof val === 'string') {
          form[key] = val
        }
      }
    }
    aiEdit.proposal = null
    aiEdit.instruction = ''
    ui.addToast('已自动备份快照并将修改填入表单，确认无误后请点击保存', 'success')
  } finally {
    aiEdit.applying = false
  }
}

async function handleExtractWorldbook() {
  if (!isEdit.value || !avatar.value || extractingWorldbook.value) return
  const defaultName = `${form.ch_name.trim() || original.value?.name || '角色'} - 世界书`
  const targetName = await promptDialog({
    title: '提取为独立世界书',
    message: `将该角色卡内嵌的 ${embeddedBookEntries.value.length} 条世界书设定提取为独立可复用世界书：`,
    defaultValue: defaultName,
    confirmText: '立即提取',
  })
  if (!targetName?.trim()) return
  extractingWorldbook.value = true
  try {
    const res = await extractCharacterWorldbook(avatar.value, targetName.trim())
    clearWorldInfoCache()
    await worldInfoStore.load(true)
    if (!form.world && (res.fileId || res.worldName)) {
      form.world = res.fileId || res.worldName
    }
    ui.addToast(
      `已提取 ${res.entryCount || embeddedBookEntries.value.length} 条设定至世界书「${res.worldName || targetName.trim()}」`,
      'success',
    )
  } catch (e: unknown) {
    ui.addToast(`提取世界书失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    extractingWorldbook.value = false
  }
}

const {
  draft,
  defaultDraftProfileId,
  selectDraftOption,
  useCustomDraftAnswer,
  isDraftOptionSelected,
  isCustomDraftAnswer,
  askDraftQuestions,
  draftWithAi,
} = useAiDraft<CharacterDraft>({
  ideaRequiredMessage: '先写一句你想要的角色方向',
  draftReadyMessage: 'AI 初稿已填入表单，可以继续手改',
  buildQuestionsPayload: (profile, idea) => buildCharacterDraftQuestionsPayload(profile, idea, { ...form }),
  buildDraftPayload: (profile, idea, guidance) => buildCharacterDraftPayload(profile, idea, { ...form }, guidance),
  parseDraft: parseCharacterDraft,
  applyDraft: (result) => {
    if (result.ch_name) form.ch_name = result.ch_name
    if (result.description) form.description = result.description
    if (result.personality) form.personality = result.personality
    if (result.scenario) form.scenario = result.scenario
    if (result.first_mes) form.first_mes = result.first_mes
    if (result.mes_example) form.mes_example = result.mes_example
    if (result.creator_notes) form.creator_notes = result.creator_notes
    if (result.tags.length) form.tags = result.tags.join(', ')
    if (result.system_prompt) form.system_prompt = result.system_prompt
    if (result.post_history_instructions) {
      form.post_history_instructions = result.post_history_instructions
    }
    if (result.alternate_greetings.length) {
      form.alternate_greetings = [...result.alternate_greetings]
    }
    scrollToSection('basic-card')
  },
})

function fillForm(character: Character) {
  const data = character.data
  form.ch_name = character.name || data?.name || ''
  form.description = character.description || data?.description || ''
  form.personality = character.personality || data?.personality || ''
  form.scenario = character.scenario || data?.scenario || ''
  form.first_mes = data?.first_mes || ''
  form.mes_example = data?.mes_example || ''
  form.creator_notes = data?.creator_notes || ''
  form.tags = (character.tags || data?.tags || []).join(', ')
  form.creator = data?.creator || ''
  form.character_version = data?.character_version || ''
  form.system_prompt = data?.system_prompt || ''
  form.post_history_instructions = data?.post_history_instructions || ''
  form.alternate_greetings = Array.isArray(data?.alternate_greetings)
    ? [...data.alternate_greetings]
    : []
  form.world =
    (typeof data?.world === 'string' && data.world) ||
    (typeof data?.extensions?.world === 'string' ? data.extensions.world : '') ||
    ''
}

function payload() {
  return {
    ...form,
    // 100% 无损保留每条备用开场白内部的多段落换行与缩进，仅过滤完全空白的条目。
    alternate_greetings: form.alternate_greetings.filter((item) => item.trim().length > 0),
    // Start from the exact embedded Tavern Card JSON so V3 extensions and
    // unknown vendor fields survive edits made through the simplified form.
    json_data: original.value?.json_data,
    chat: original.value?.chat,
    create_date: original.value?.create_date,
  }
}

// 未保存离开保护：表单、暂存头像或 AI 起草草稿未落盘时拦一次确认。
let savedFormSnapshot = JSON.stringify(form)
function markFormSaved() {
  savedFormSnapshot = JSON.stringify(form)
}
function hasUnsavedChanges(): boolean {
  if (JSON.stringify(form) !== savedFormSnapshot) return true
  if (!isEdit.value && (uploadedAvatarFile.value || generatedAvatar.value || draft.idea.trim() || draft.questions.length)) {
    return true
  }
  return false
}
onBeforeRouteLeave(async () => {
  if (!hasUnsavedChanges()) return true
  return confirmDialog({ title: '离开页面？', message: '有未保存的修改，确定离开吗？AI 生成的草稿或未保存头像也会一并丢失。' })
})

async function save() {
  if (!form.ch_name.trim()) {
    ui.addToast('角色名不能为空', 'warning')
    return
  }
  loading.value = true
  try {
    if (isEdit.value) {
      await editCharacter(avatar.value, payload())
      markFormSaved()
      chars.invalidateFullCharacter(avatar.value)
      ui.addToast('角色已保存', 'success')
      await chars.load(true)
      router.push(`/character/${encodeURIComponent(avatar.value)}`)
    } else {
      const result = await createCharacter(payload())
      if (typeof result === 'string') {
        if (generatedAvatar.value) {
          await editCharacterAvatar(result, await blobFromAsset(generatedAvatar.value), generatedAvatar.value.fileName)
        } else if (uploadedAvatarFile.value) {
          await editCharacterAvatar(result, uploadedAvatarFile.value, uploadedAvatarFile.value.name)
        }
      }
      uploadedAvatarFile.value = null
      generatedAvatar.value = null
      draft.idea = ''
      draft.questions = []
      markFormSaved()
      ui.addToast('角色已创建', 'success')
      await chars.load(true)
      if (typeof result === 'string') {
        router.push(`/character/${encodeURIComponent(result)}`)
      } else {
        router.push('/characters')
      }
    }
  } catch (e: unknown) {
    ui.addToast(`保存失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    loading.value = false
  }
}

const draftCharacter = computed<Character>(() => ({
  name: form.ch_name || 'Character',
  avatar: avatar.value || 'preview',
  description: form.description,
  personality: form.personality,
  scenario: form.scenario,
  tags: form.tags
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean),
  data: {
    name: form.ch_name || 'Character',
    description: form.description,
    personality: form.personality,
    scenario: form.scenario,
    first_mes: form.first_mes,
    mes_example: form.mes_example,
    system_prompt: form.system_prompt,
    post_history_instructions: form.post_history_instructions,
    alternate_greetings: form.alternate_greetings.filter((item) => item.trim().length > 0),
    creator: form.creator,
    character_version: form.character_version,
    tags: form.tags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
    world: form.world,
  },
}))

const characterImagePrompt = computed(() => buildCharacterImagePrompt(draftCharacter.value))
const characterImageContextId = computed(() => avatar.value || form.ch_name.trim() || 'new-character')
const avatarPreview = computed(() => {
  if (uploadedAvatarUrl.value) return uploadedAvatarUrl.value
  if (generatedAvatar.value?.url) return generatedAvatar.value.url
  if (original.value?.avatar && original.value.avatar !== 'none') {
    return characterCover(original.value.avatar, 'cover', original.value.content_hash)
  }
  return ''
})

function blobFromAsset(asset: ImageAsset): Promise<Blob> {
  return apiGetBlob(asset.url)
}

async function applyGeneratedAvatar(asset: ImageAsset) {
  generatedAvatar.value = asset
  uploadedAvatarFile.value = null
  if (!isEdit.value) {
    ui.addToast('头像已暂存，保存角色后会写入角色卡', 'success')
    return
  }
  applyingAvatar.value = true
  try {
    await editCharacterAvatar(avatar.value, await blobFromAsset(asset), asset.fileName)
    chars.invalidateFullCharacter(avatar.value)
    ui.addToast('头像已写入角色卡', 'success')
    await chars.load(true)
  } catch (e: unknown) {
    ui.addToast(`头像写入失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    applyingAvatar.value = false
  }
}

function openAvatarFilePicker() {
  avatarInput.value?.click()
}

function onAvatarFileSelected(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return
  if (!file.type.startsWith('image/')) {
    ui.addToast('请选择图片文件', 'warning')
    target.value = ''
    return
  }
  if (file.size > 10 * 1024 * 1024) {
    ui.addToast('图片大小不能超过 10MB', 'warning')
    target.value = ''
    return
  }
  uploadedAvatarFile.value = file
  generatedAvatar.value = null
  if (isEdit.value) {
    void applyUploadedAvatar(file)
  } else {
    ui.addToast('头像已暂存，保存角色后会写入角色卡', 'success')
  }
  target.value = ''
}

async function applyUploadedAvatar(file: File) {
  applyingAvatar.value = true
  try {
    await editCharacterAvatar(avatar.value, file, file.name)
    chars.invalidateFullCharacter(avatar.value)
    ui.addToast('头像已写入角色卡', 'success')
    await chars.load(true)
  } catch (e: unknown) {
    ui.addToast(`头像写入失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    applyingAvatar.value = false
  }
}

async function runTest() {
  if (!test.prompt.trim()) {
    ui.addToast('请输入测试输入', 'warning')
    return
  }
  const profile = models.getProfile(test.profileId) || models.activeProfile
  if (!profile) {
    ui.addToast('未配置可用模型', 'warning')
    return
  }
  test.loading = true
  test.result = ''
  test.error = ''
  try {
    const worldName = test.world || form.world
    const worldInfoText = await getMatchedWorldInfo(worldName, draftCharacter.value, [
      { role: 'user', content: test.prompt },
    ])
    const reqPayload = buildGeneratePayload(
      profile,
      draftCharacter.value,
      [{ role: 'user', content: test.prompt }],
      worldInfoText,
      [],
    )
    ;(reqPayload as Record<string, unknown>).aibar_purpose = 'test'
    const reply = await generateReply(reqPayload)
    test.result = reply || '(模型返回了空响应)'
  } catch (e: unknown) {
    test.error = getApiErrorMessage(e, '生成失败')
  } finally {
    test.loading = false
  }
}

onMounted(async () => {
  if (isEdit.value) loading.value = true
  const [, , , loadedCharacter] = await Promise.all([
    worldInfoStore.load().catch(() => undefined),
    models.loadSecrets().catch(() => undefined),
    imageGen.load().catch(() => undefined),
    isEdit.value
      ? fetchCharacter(avatar.value).catch((error: unknown) => ({ __loadError: error }))
      : Promise.resolve(null),
  ])
  const defaultModelId = defaultDraftProfileId()
  draft.profileId = defaultModelId
  test.profileId = defaultModelId
  aiEdit.profileId = defaultModelId
  if (isEdit.value) {
    try {
      if (loadedCharacter && typeof loadedCharacter === 'object' && '__loadError' in loadedCharacter) {
        throw loadedCharacter.__loadError
      }
      if (loadedCharacter) {
        original.value = loadedCharacter
        fillForm(original.value)
        markFormSaved()
        test.world = form.world
        void loadSnapshots()
      }
    } catch (e: unknown) {
      ui.addToast(`角色读取失败：${getApiErrorMessage(e)}`, 'error')
      router.push('/characters')
    } finally {
      loading.value = false
    }
  }
  if (typeof IntersectionObserver !== 'undefined') {
    sectionObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) activeSection.value = entry.target.id
      }
    }, { rootMargin: '-20% 0px -60% 0px', threshold: 0 })
    editorSections.value.forEach((s) => {
      const el = document.getElementById(s.id)
      if (el) sectionObserver?.observe(el)
    })
  }
})

onBeforeUnmount(() => {
  if (uploadedAvatarUrl.value) {
    URL.revokeObjectURL(uploadedAvatarUrl.value)
    uploadedAvatarUrl.value = ''
  }
  sectionObserver?.disconnect()
  sectionObserver = null
})
</script>

<template>
  <div class="min-h-[100dvh] bg-bg">
    <AppPageHeader
      :title="pageTitle"
      :back-to="backTo"
      width="6xl"
    >
      <template #actions>
        <AppButton
          v-if="isEdit"
          variant="secondary"
          size="sm"
          :disabled="snapshotBusy || loading"
          @click="handleCreateSnapshot()"
        >
          保存快照
        </AppButton>
        <AppButton variant="gradient" :loading="loading" @click="save">
          保存
        </AppButton>
      </template>
    </AppPageHeader>

    <main class="page-shell-wide space-y-6 animate-fade-in-up lg:grid lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-8 lg:space-y-0">
      <!-- 桌面端章节导航 -->
      <nav class="hidden lg:block">
        <div class="sticky top-20 space-y-1">
          <button
            v-for="section in editorSections"
            :key="section.id"
            type="button"
            class="w-full rounded-lg px-3 py-2 text-left text-sm transition-colors"
            :class="activeSection === section.id ? 'bg-brand-500/15 text-brand-300' : 'text-ink-secondary hover:bg-ink-primary/5 hover:text-ink-primary'"
            @click="scrollToSection(section.id)"
          >
            {{ section.label }}
          </button>
        </div>
      </nav>

      <div class="space-y-4">
        <AppCard
          v-if="!isEdit"
          id="draft-card"
          padding="md"
          tone="glow"
          collapsible
          title="AI 快速起草"
          :default-open="true"
        >
          <template #summary>一句话描述想法，模型会把名称、设定、开场白和示例对话填成初稿</template>
          <div class="grid gap-3 md:grid-cols-[1fr_260px]">
            <AppFormField label="角色想法">
              <AppTextarea
                v-model="draft.idea"
                :rows="3"
                auto-grow
                placeholder="例如：住在旧图书馆里的温柔占星师，知道玩家遗忘的秘密。"
              />
            </AppFormField>
            <AppFormField label="起草模型">
              <AppSelect v-model="draft.profileId">
                <option v-for="p in models.enabledProfiles" :key="p.id" :value="p.id">
                  {{ p.name }} · {{ p.model }}
                </option>
              </AppSelect>
            </AppFormField>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-3">
            <p class="text-xs text-ink-muted">可直接生成初稿，或先让 AI 提出 3 个细节问题再按偏好生成。</p>
            <div class="flex flex-wrap gap-2">
              <AppButton
                size="sm"
                variant="secondary"
                :loading="draft.asking"
                :disabled="draft.asking || draft.loading"
                @click="askDraftQuestions"
              >
                让 AI 追问
              </AppButton>
              <AppButton
                size="sm"
                variant="gradient"
                :loading="draft.loading"
                :disabled="draft.asking || draft.loading"
                @click="draftWithAi"
              >
                生成并填入
              </AppButton>
            </div>
          </div>

          <div v-if="draft.questions.length" class="space-y-3 rounded-lg bg-surface-sunken p-3 ring-1 ring-border-subtle">
            <h4 class="text-xs font-semibold text-ink-muted">关键问题</h4>
            <div
              v-for="(question, index) in draft.questions"
              :key="question.id"
              class="space-y-2"
            >
              <div class="border-l-2 border-brand-500/40 bg-surface pl-3 pr-2 py-2 rounded-r-lg">
                <p class="text-sm font-medium text-ink-secondary">
                  <span class="text-brand-300">Q{{ index + 1 }}.</span> {{ question.question }}
                </p>
                <p v-if="question.hint" class="mt-1 text-xs text-ink-muted">
                  {{ question.hint }}
                </p>
              </div>
              <div v-if="question.options.length" class="flex flex-wrap gap-2">
                <button
                  v-for="option in question.options"
                  :key="option"
                  type="button"
                  class="max-w-full whitespace-normal break-words rounded-full px-3 py-1.5 text-left text-xs leading-relaxed ring-1 transition"
                  :class="isDraftOptionSelected(question, option)
                    ? 'bg-brand-500/20 text-brand-100 ring-brand-400/70'
                    : 'bg-surface text-ink-secondary ring-border-subtle hover:text-ink-primary hover:ring-brand-400/40'"
                  @click="selectDraftOption(question, option)"
                >
                  {{ option }}
                </button>
                <button
                  type="button"
                  class="max-w-full whitespace-normal break-words rounded-full px-3 py-1.5 text-left text-xs leading-relaxed ring-1 transition"
                  :class="isCustomDraftAnswer(question)
                    ? 'bg-accent-500/15 text-accent-200 ring-accent-300/60'
                    : 'bg-surface text-ink-secondary ring-border-subtle hover:text-ink-primary hover:ring-accent-300/40'"
                  @click="useCustomDraftAnswer(question)"
                >
                  其他
                </button>
              </div>
              <AppTextarea
                v-model="draft.answers[question.id]"
                :rows="2"
                auto-grow
                placeholder="也可以自己写：偏好、禁忌、灵感碎片或选项之外的方向。"
              />
            </div>
            <div class="flex justify-end pt-1">
              <AppButton
                size="sm"
                variant="gradient"
                :loading="draft.loading"
                :disabled="draft.asking || draft.loading"
                @click="draftWithAi"
              >
                按回答生成并填入表单
              </AppButton>
            </div>
          </div>

          <div v-if="draft.error" class="flex items-start gap-2 rounded-md border border-danger/20 bg-danger-soft p-3 text-xs text-danger-strong">
            <svg class="mt-0.5 h-4 w-4 shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path fill-rule="evenodd" d="M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-7 4a1 1 0 1 1-2 0 1 1 0 0 1 2 0Zm-1-9a1 1 0 0 0-1 1v4a1 1 0 1 0 2 0V6a1 1 0 0 0-1-1Z" clip-rule="evenodd" />
            </svg>
            <span class="whitespace-pre-wrap">{{ draft.error }}</span>
          </div>
        </AppCard>

        <!-- 编辑模式工作台：AI 对话改卡 -->
        <AppCard
          v-if="isEdit"
          id="ai-edit-card"
          padding="md"
          tone="glow"
          collapsible
          title="AI 对话改卡"
          :default-open="true"
        >
          <template #summary>自然语言描述修改需求，预览前后字段对比并自动备份快照</template>
          <div class="space-y-3">
            <div class="grid gap-3 md:grid-cols-[1fr_240px]">
              <AppFormField label="修改指令">
                <AppTextarea
                  v-model="aiEdit.instruction"
                  :rows="2"
                  auto-grow
                  placeholder="例如：把说话语气改得更温柔克制，并新增一段图书馆雨夜重逢的备用开场白"
                />
              </AppFormField>
              <AppFormField label="改卡模型">
                <AppSelect v-model="aiEdit.profileId">
                  <option v-for="p in models.enabledProfiles" :key="p.id" :value="p.id">
                    {{ p.name }} · {{ p.model }}
                  </option>
                </AppSelect>
              </AppFormField>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="text-xs text-ink-muted">仅改动关联字段；确认应用前会自动创建「AI 改卡前自动快照」。</p>
              <AppButton
                size="sm"
                variant="gradient"
                :loading="aiEdit.loading"
                :disabled="aiEdit.loading || aiEdit.applying"
                @click="runAiEditProposal"
              >
                生成修改方案
              </AppButton>
            </div>

            <div v-if="aiEdit.error" class="rounded-lg border border-danger/25 bg-danger-soft p-3 text-xs text-danger-strong">
              {{ aiEdit.error }}
            </div>

            <div v-if="aiEdit.proposal && aiEditDiffRows.length" class="space-y-3 rounded-xl border border-brand-500/30 bg-surface-sunken p-3.5">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <p class="text-xs font-semibold text-brand-300">{{ aiEdit.proposal.summary }}</p>
                <div class="flex items-center gap-2">
                  <AppButton size="sm" variant="ghost" @click="aiEdit.proposal = null">放弃</AppButton>
                  <AppButton
                    size="sm"
                    variant="gradient"
                    :loading="aiEdit.applying"
                    @click="applyAiEditProposal"
                  >
                    确认应用（自动备份快照）
                  </AppButton>
                </div>
              </div>

              <div class="space-y-2.5">
                <div
                  v-for="row in aiEditDiffRows"
                  :key="row.key"
                  class="rounded-lg border border-border-subtle bg-surface p-3 space-y-2"
                >
                  <AppCheckbox
                    :model-value="Boolean(aiEdit.selectedFields[row.key])"
                    @update:model-value="aiEdit.selectedFields[row.key] = $event"
                  >
                    <span class="text-xs font-semibold text-ink-primary">{{ row.label }}</span>
                  </AppCheckbox>
                  <div class="grid gap-2 md:grid-cols-2 text-xs">
                    <div class="rounded bg-surface-sunken p-2 ring-1 ring-border-subtle">
                      <p class="mb-1 text-[10px] font-semibold text-ink-muted">修改前</p>
                      <p class="max-h-36 overflow-y-auto whitespace-pre-wrap break-words text-ink-secondary">{{ row.before }}</p>
                    </div>
                    <div class="rounded bg-brand-500/[0.06] p-2 ring-1 ring-brand-500/25">
                      <p class="mb-1 text-[10px] font-semibold text-brand-300">修改后</p>
                      <p class="max-h-36 overflow-y-auto whitespace-pre-wrap break-words text-ink-primary">{{ row.after }}</p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </AppCard>

        <!-- 编辑模式工作台：版本快照 (SL 存档) -->
        <AppCard
          v-if="isEdit"
          id="snapshots-card"
          padding="md"
          collapsible
          title="版本快照 (SL 存档)"
          :default-open="false"
        >
          <template #summary>
            {{ snapshots.length ? `已保存 ${snapshots.length} 个历史快照，支持一键无损回滚` : '改卡前随手存个档，随时一键回滚' }}
          </template>
          <div class="space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="text-xs text-ink-muted">快照保存在服务端私人空间，回滚将恢复完整卡体与 V3 扩展字段。</p>
              <AppButton
                size="sm"
                variant="secondary"
                :loading="snapshotBusy"
                @click="handleCreateSnapshot()"
              >
                + 保存当前快照
              </AppButton>
            </div>

            <div v-if="snapshotsLoading" class="py-3 text-center text-xs text-ink-muted">加载快照列表中…</div>
            <div v-else-if="!snapshots.length" class="rounded-lg bg-surface-sunken px-3 py-4 text-center text-xs text-ink-muted">
              暂无历史版本快照。点击右上角「保存当前快照」或使用 AI 对话改卡时会自动创建。
            </div>
            <div v-else class="max-h-60 space-y-2 overflow-y-auto pr-1">
              <div
                v-for="snap in snapshots"
                :key="snap.id"
                class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface-sunken px-3 py-2.5 ring-1 ring-border-subtle"
              >
                <div class="min-w-0">
                  <p class="truncate text-xs font-semibold text-ink-primary">{{ snap.label }}</p>
                  <p class="mt-0.5 text-[11px] text-ink-muted">{{ formatDateTime(snap.createdAt) }}</p>
                </div>
                <div class="flex items-center gap-2">
                  <AppButton
                    size="sm"
                    variant="secondary"
                    :disabled="snapshotBusy"
                    @click="handleRestoreSnapshot(snap)"
                  >
                    回滚到此版本
                  </AppButton>
                  <button
                    type="button"
                    class="px-1.5 py-1 text-xs text-danger transition-colors hover:text-danger-strong"
                    :disabled="snapshotBusy"
                    @click="handleDeleteSnapshot(snap)"
                  >
                    删除
                  </button>
                </div>
              </div>
            </div>
          </div>
        </AppCard>

        <!-- 编辑模式工作台：内嵌世界书与脚本概览 -->
        <AppCard
          v-if="isEdit && embeddedBookEntries.length > 0"
          id="embedded-book-card"
          padding="md"
          collapsible
          title="内嵌世界书与脚本概览"
          :default-open="true"
        >
          <template #summary>
            包含 {{ embeddedBookEntries.length }} 条内嵌世界书条目，可一键提取为独立世界书
          </template>
          <div class="space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div class="text-xs text-ink-secondary">
                共 <strong class="text-ink-primary">{{ embeddedBookEntries.length }}</strong> 条内嵌设定（常驻
                {{ embeddedBookEntries.filter(e => e.constant && !e.disable).length }} 条 · 关键词触发
                {{ embeddedBookEntries.filter(e => !e.constant && !e.disable).length }} 条）
              </div>
              <AppButton
                size="sm"
                variant="secondary"
                :loading="extractingWorldbook"
                @click="handleExtractWorldbook"
              >
                提取为独立世界书
              </AppButton>
            </div>
            <div class="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto rounded-lg bg-surface-sunken p-2.5 ring-1 ring-border-subtle">
              <span
                v-for="(entry, idx) in embeddedBookEntries.slice(0, 40)"
                :key="entry.uid ?? idx"
                class="rounded bg-surface px-2 py-0.5 text-[11px] text-ink-secondary ring-1 ring-border-subtle"
              >
                {{ entry.comment || (entry.key && entry.key.length ? entry.key.slice(0, 2).join(', ') : `条目 #${idx + 1}`) }}
              </span>
              <span v-if="embeddedBookEntries.length > 40" class="px-2 py-0.5 text-[11px] text-ink-muted">
                + 其余 {{ embeddedBookEntries.length - 40 }} 条
              </span>
            </div>
          </div>
        </AppCard>

        <!-- 单列表单：正文以长文本域为主，两列会把每个输入压得过窄 -->
        <div class="space-y-4">
          <AppCard id="basic-card" collapsible title="人物设定" :default-open="true">
            <template #summary>名称、描述、性格、场景</template>
            <div class="space-y-4">
              <AppFormField label="名称" required>
                <AppInput v-model="form.ch_name" placeholder="角色名" />
              </AppFormField>
              <AppFormField label="描述" hint="完整介绍这个角色,语气、外貌、背景、设定。">
                <AppTextarea v-model="form.description" :rows="7" auto-grow />
              </AppFormField>
              <AppFormField label="性格">
                <AppTextarea v-model="form.personality" :rows="4" auto-grow />
              </AppFormField>
              <AppFormField label="场景" hint="当前所处的情境。">
                <AppTextarea v-model="form.scenario" :rows="4" auto-grow />
              </AppFormField>
            </div>
          </AppCard>

          <AppCard id="image-card" collapsible title="角色图片" :default-open="true">
            <template #summary>头像预览、AI 生成或本地上传</template>
            <div class="space-y-4">
              <div class="flex flex-wrap items-center justify-between gap-3">
                <p class="text-xs text-ink-muted">支持 PNG、JPG，最大 10MB。</p>
                <span v-if="applyingAvatar" class="text-xs text-ink-muted">写入头像中…</span>
              </div>
              <div class="grid gap-3 md:grid-cols-[180px_minmax(0,1fr)]">
                <div class="aspect-[3/4] overflow-hidden rounded-xl bg-surface-sunken ring-1 ring-border-subtle">
                  <img
                    v-if="avatarPreview"
                    :src="avatarPreview"
                    class="h-full w-full object-cover"
                    alt=""
                  />
                  <div v-else class="flex h-full items-center justify-center px-4 text-center text-xs text-ink-muted">
                    角色头像
                  </div>
                </div>
                <div class="space-y-3">
                  <ImageGenerateBox
                    v-if="canGenerateImage"
                    title="生成人物图"
                    description="根据当前表单里的外貌、性格、场景生成角色图。新角色会在保存时写入头像；编辑已有角色会生成后立即写入。"
                    :prompt="characterImagePrompt"
                    context-type="character"
                    :context-id="characterImageContextId"
                    action-label="生成并作为头像"
                    @generated="applyGeneratedAvatar"
                  />
                  <div class="rounded-xl border border-border-subtle bg-surface/45 p-4">
                    <div class="flex flex-wrap items-center justify-between gap-3">
                      <div class="min-w-0">
                        <h4 class="text-sm font-semibold text-ink-primary">本地上传头像</h4>
                        <p class="mt-1 text-xs text-ink-muted">选择一张本地图片作为角色头像。</p>
                      </div>
                      <AppButton size="sm" variant="secondary" @click="openAvatarFilePicker">
                        选择图片
                      </AppButton>
                      <input
                        ref="avatarInput"
                        type="file"
                        accept="image/*"
                        class="hidden"
                        @change="onAvatarFileSelected"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </AppCard>

          <AppCard id="chat-card" collapsible title="对话样本" :default-open="true">
            <template #summary>开场白、示例对话、多段备用开场白</template>
            <div class="space-y-4">
              <AppFormField label="开场白" hint="角色发出的第一条消息。">
                <AppTextarea v-model="form.first_mes" :rows="5" auto-grow />
              </AppFormField>
              <details
                :open="isEdit || isAdvancedCreate || Boolean(form.mes_example || form.alternate_greetings.length)"
                class="rounded-xl border border-border-subtle bg-surface-sunken/35 px-3.5 py-2.5"
              >
                <summary class="cursor-pointer text-xs font-medium text-ink-secondary">
                  更多对话样本（示例对话与备用开场白，可选）
                </summary>
                <div class="mt-3 space-y-4">
                  <AppFormField label="示例对话" hint="给模型示范这个角色的说话方式。">
                    <AppTextarea v-model="form.mes_example" :rows="5" auto-grow />
                  </AppFormField>

                  <div class="space-y-3" data-testid="alternate-greetings-editor">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p class="text-sm font-medium text-ink-primary">
                          备用开场白
                          <span class="ml-1 text-xs font-normal text-ink-muted">({{ form.alternate_greetings.length }})</span>
                        </p>
                        <p class="text-xs text-ink-muted">每条独立编辑，完整保留多段落换行与格式，在聊天中可左右滑动切换。</p>
                      </div>
                      <div class="flex items-center gap-2">
                        <button
                          v-if="form.alternate_greetings.length > 5"
                          type="button"
                          class="text-xs font-medium text-brand-300 hover:text-brand-200"
                          @click="greetingsExpanded = !greetingsExpanded"
                        >
                          {{ greetingsExpanded ? '折叠收起' : `展开全部 (${form.alternate_greetings.length})` }}
                        </button>
                        <AppButton
                          size="sm"
                          variant="secondary"
                          data-testid="add-alternate-greeting-btn"
                          @click="addAlternateGreeting"
                        >
                          + 添加备用开场白
                        </AppButton>
                      </div>
                    </div>

                    <div v-if="form.alternate_greetings.length === 0" class="rounded-lg border border-dashed border-border-subtle bg-surface/50 px-3 py-4 text-center text-xs text-ink-muted">
                      还没有备用开场白。点击「+ 添加备用开场白」可创建多线开局。
                    </div>

                    <div v-else class="space-y-3">
                      <div
                        v-for="item in visibleAlternateGreetings"
                        :key="item.index"
                        data-testid="alternate-greeting-item"
                        class="rounded-xl border border-border-subtle bg-surface p-3 space-y-2"
                      >
                        <div class="flex items-center justify-between gap-2">
                          <span class="text-xs font-semibold text-brand-300">备用开场白 #{{ item.index + 1 }}</span>
                          <button
                            type="button"
                            class="rounded px-2 py-0.5 text-xs text-danger transition-colors hover:bg-danger/10 hover:text-danger-strong"
                            :data-testid="`remove-alternate-greeting-${item.index}`"
                            @click="removeAlternateGreeting(item.index)"
                          >
                            删除
                          </button>
                        </div>
                        <AppTextarea
                          :model-value="item.text"
                          :rows="3"
                          auto-grow
                          placeholder="输入完整的备用开场白，支持多段落换行…"
                          @update:model-value="updateAlternateGreeting(item.index, $event)"
                        />
                      </div>

                      <button
                        v-if="form.alternate_greetings.length > 5"
                        type="button"
                        class="w-full rounded-lg border border-border-subtle bg-surface py-2 text-xs font-medium text-brand-300 transition-colors hover:border-brand-500/35"
                        @click="greetingsExpanded = !greetingsExpanded"
                      >
                        {{ greetingsExpanded ? '收起备用开场白列表' : `展开其余 ${form.alternate_greetings.length - 5} 条备用开场白` }}
                      </button>
                    </div>
                  </div>
                </div>
              </details>
            </div>
          </AppCard>

          <AppCard id="advanced-card" collapsible title="高级字段" :default-open="isEdit || isAdvancedCreate">
            <template #summary>标签、世界书(长期设定资料库)、系统提示、作者信息</template>
            <div class="grid gap-4 md:grid-cols-2">
              <AppFormField label="标签" hint="逗号分隔。">
                <AppInput v-model="form.tags" placeholder="温柔, 学院" />
              </AppFormField>
              <AppFormField label="世界书绑定" hint="当这个角色长期属于某个世界观时再选；生成时会按关键词命中条目，没命中就不会注入。">
                <AppSelect v-model="form.world">
                  <option value="">不绑定</option>
                  <option v-for="world in worlds" :key="world.file_id" :value="world.file_id">
                    {{ world.name || world.file_id }}
                  </option>
                </AppSelect>
              </AppFormField>
              <AppFormField label="作者">
                <AppInput v-model="form.creator" />
              </AppFormField>
              <AppFormField label="版本">
                <AppInput v-model="form.character_version" />
              </AppFormField>
              <AppFormField label="系统提示" hint="追加在对话最前面的全局规则，优先级高于角色描述。" class="md:col-span-2">
                <AppTextarea v-model="form.system_prompt" :rows="3" auto-grow />
              </AppFormField>
              <AppFormField label="后历史指令" hint="每次生成前追加在历史记录之后的额外指令。" class="md:col-span-2">
                <AppTextarea v-model="form.post_history_instructions" :rows="3" auto-grow />
              </AppFormField>
              <AppFormField label="创作者备注" hint="将在角色详情页作为「作者说明」公开展示，不会进入对话模型上下文。" class="md:col-span-2">
                <AppTextarea v-model="form.creator_notes" :rows="4" auto-grow />
              </AppFormField>
            </div>
          </AppCard>

          <AppCard id="test-card" collapsible title="试聊检查" :default-open="false">
            <template #summary>保存前可选，不会写入聊天记录</template>
            <div class="space-y-4">
              <div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p class="text-sm font-medium text-ink-secondary">用当前表单 + 选定模型做一次单轮试跑。</p>
                  <p class="text-xs text-ink-muted">试聊结果仅用于预览，不会保存到任何聊天记录。</p>
                </div>
                <AppButton size="sm" variant="gradient" :loading="test.loading" @click="runTest">
                  运行测试
                </AppButton>
              </div>
              <div class="grid gap-3 md:grid-cols-2">
                <AppFormField label="测试模型">
                  <AppSelect v-model="test.profileId">
                    <option v-for="p in models.enabledProfiles" :key="p.id" :value="p.id">
                      {{ p.name }} · {{ p.model }}
                    </option>
                  </AppSelect>
                </AppFormField>
                <AppFormField label="世界书 (留空=用上面绑定)">
                  <AppSelect v-model="test.world">
                    <option value="">使用角色绑定</option>
                    <option v-for="w in worlds" :key="w.file_id" :value="w.file_id">
                      {{ w.name || w.file_id }}
                    </option>
                  </AppSelect>
                </AppFormField>
              </div>
              <AppFormField label="测试输入">
                <AppTextarea v-model="test.prompt" :rows="3" auto-grow placeholder="例如:你今天怎么样?" />
              </AppFormField>
              <div v-if="test.result || test.error" class="space-y-2">
                <h4 class="text-xs font-semibold text-ink-muted">输出</h4>
                <div
                  v-if="test.error"
                  class="flex items-start gap-2 rounded-md border border-danger/20 bg-danger-soft p-3 text-xs text-danger-strong"
                >
                  <svg class="mt-0.5 h-4 w-4 shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                    <path fill-rule="evenodd" d="M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-7 4a1 1 0 1 1-2 0 1 1 0 0 1 2 0Zm-1-9a1 1 0 0 0-1 1v4a1 1 0 1 0 2 0V6a1 1 0 0 0-1-1Z" clip-rule="evenodd" />
                  </svg>
                  <span class="whitespace-pre-wrap">{{ test.error }}</span>
                </div>
                <div
                  v-else
                  class="max-h-72 overflow-y-auto rounded-md bg-surface-sunken p-3 text-sm leading-relaxed whitespace-pre-wrap text-ink-primary ring-1 ring-border-subtle"
                >
                  {{ test.result }}
                </div>
              </div>
            </div>
          </AppCard>
        </div>

        <!-- 长表单末尾再放一次保存，滚到底不用回到顶栏 -->
        <div class="flex items-center justify-end gap-3">
          <AppButton variant="ghost" @click="router.push(backTo)">取消</AppButton>
          <AppButton variant="gradient" :loading="loading" @click="save">
            保存
          </AppButton>
        </div>
      </div>
    </main>
  </div>
</template>
