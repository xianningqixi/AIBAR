<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useCharactersStore } from '@/stores/characters'
import { useModsStore, type ModItem } from '@/stores/mods'
import { useUiStore } from '@/stores/ui'
import { useStoriesStore } from '@/stores/stories'
import { useCommunityCatalogStore } from '@/stores/communityCatalog'
import { getCommunityWork, publishCommunityWork, type CommunityWorkType } from '@/api/community'
import AppButton from '@/components/ui/AppButton.vue'
import AppFormField from '@/components/ui/AppFormField.vue'
import AppInput from '@/components/ui/AppInput.vue'
import AppPageHeader from '@/components/ui/AppPageHeader.vue'
import AppSelect from '@/components/ui/AppSelect.vue'
import AppTextarea from '@/components/ui/AppTextarea.vue'
import AppCard from '@/components/ui/AppCard.vue'
import AppSegmentedControl from '@/components/ui/AppSegmentedControl.vue'
import CharacterPicker from '@/components/ui/CharacterPicker.vue'
import { getApiErrorMessage } from '@/api/client'
import { parseTags } from '@/lib/format'

const route = useRoute()
const router = useRouter()
const chars = useCharactersStore()
const mods = useModsStore()
const ui = useUiStore()
const storiesStore = useStoriesStore()
const catalog = useCommunityCatalogStore()
const stories = computed(() => storiesStore.stories)
const loading = ref(false)
const publishing = ref(false)

function initialSourceType(): CommunityWorkType {
  return route.query.type === 'story' || route.query.type === 'mod' ? route.query.type : 'character'
}

const form = reactive({
  sourceType: initialSourceType(),
  sourceId: typeof route.query.sourceId === 'string' ? route.query.sourceId : '',
  title: '',
  summary: '',
  tags: '',
  versionNote: '',
})

const workId = computed(() => typeof route.query.workId === 'string' ? route.query.workId : '')
const selectedMod = computed(() => form.sourceType === 'mod' ? mods.getMod(form.sourceId) : undefined)
const modPositionLabels: Record<ModItem['position'], string> = {
  system_prepend: '系统前缀',
  system_append: '系统后缀',
  user_suffix: '用户后缀',
}
const sourceOptions = computed(() => {
  if (form.sourceType === 'character') {
    return chars.characters.map(item => ({ id: item.avatar, title: item.name }))
  }
  if (form.sourceType === 'story') {
    return stories.value.map(item => ({ id: item.id, title: item.title }))
  }
  return mods.mods
    .filter(item => !item.builtin)
    .map(item => ({ id: item.id, title: item.name }))
})

let suppressAutoFillOnSourceChange = false

function applySourceDefaults() {
  if (suppressAutoFillOnSourceChange) return
  // 发布新版本时若已有原公开标题/简介，不强行用私人原始卡设定覆盖，仅在字段为空时回填
  const preserveExistingMeta = Boolean(workId.value && form.title.trim())
  if (form.sourceType === 'character') {
    const source = chars.findCharacter(form.sourceId)
    if (!source || preserveExistingMeta) return
    form.title = source.name
    form.summary = source.browse_summary || source.data?.creator_notes || source.description || source.data?.description || ''
    form.tags = (source.tags || source.data?.tags || []).slice(0, 8).join(', ')
  } else if (form.sourceType === 'story') {
    const source = stories.value.find(item => item.id === form.sourceId)
    if (!source || preserveExistingMeta) return
    form.title = source.title
    form.summary = source.summary || source.scenario || ''
    form.tags = (source.tags || []).slice(0, 8).join(', ')
  } else {
    const source = mods.getMod(form.sourceId)
    if (!source || source.builtin || preserveExistingMeta) return
    form.title = source.name
    form.summary = source.description
    form.tags = ''
  }
}

watch(() => form.sourceType, () => {
  if (workId.value) return
  form.sourceId = ''
  form.title = ''
  form.summary = ''
  form.tags = ''
})
watch(() => form.sourceId, applySourceDefaults)

async function load() {
  loading.value = true
  try {
    const [existingWork] = await Promise.all([
      workId.value ? getCommunityWork(workId.value).catch(() => null) : Promise.resolve(null),
      chars.load(),
      storiesStore.load(),
      mods.load(),
    ])
    if (existingWork) {
      form.sourceType = existingWork.type
      form.title = existingWork.title || ''
      form.summary = existingWork.summary || ''
      form.tags = (existingWork.tags || []).slice(0, 8).join(', ')
      if (!form.sourceId) {
        const matched = sourceOptions.value.find(opt => opt.title === existingWork.title)
          || (existingWork.preview?.characterName
            ? sourceOptions.value.find(opt => opt.title === existingWork.preview?.characterName)
            : undefined)
        if (matched) {
          suppressAutoFillOnSourceChange = true
          form.sourceId = matched.id
          suppressAutoFillOnSourceChange = false
        }
      }
    } else if (form.sourceId) {
      applySourceDefaults()
    }
  } catch (e: unknown) {
    // 来源下拉为空时用户需要知道是加载失败而不是没有可发布内容
    ui.addToast(`发布来源加载失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    loading.value = false
  }
}

async function submit() {
  if (!form.sourceId || !form.title.trim()) {
    ui.addToast('请选择私人来源并填写公开标题', 'warning')
    return
  }
  const parsedTags = parseTags(form.tags)
  if (parsedTags.length > 8) {
    ui.addToast('标签最多支持 8 个，请精简后再发布', 'warning')
    return
  }
  publishing.value = true
  try {
    if (form.sourceType === 'mod') await mods.flushPersist()
    const work = await publishCommunityWork({
      sourceType: form.sourceType,
      sourceId: form.sourceId,
      workId: workId.value || undefined,
      title: form.title.trim(),
      summary: form.summary.trim(),
      tags: parsedTags,
      versionNote: form.versionNote.trim(),
    })
    catalog.markStale()
    ui.addToast(workId.value ? `已发布 v${work.versionNumber}` : '作品已发布', 'success')
    router.replace(`/work/${encodeURIComponent(work.id)}`)
  } catch (e: unknown) {
    ui.addToast(`发布失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    publishing.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="min-h-[100dvh] bg-bg">
    <AppPageHeader :title="workId ? '发布新版本' : '发布作品'" back-to="/hub" width="5xl" />
    <main class="page-shell-narrow animate-fade-in-up">
      <form class="space-y-6" @submit.prevent="submit">
        <AppCard padding="lg">
          <h2 class="mb-3 text-base font-semibold text-ink-primary">选择私人来源</h2>
          <div class="grid gap-4 sm:grid-cols-2">
            <AppFormField label="作品类型" required>
              <AppSegmentedControl
                v-model="form.sourceType"
                :options="[
                  { value: 'character', label: '角色卡' },
                  { value: 'story', label: '故事卡' },
                  { value: 'mod', label: '提示词' },
                ]"
                :disabled="Boolean(workId)"
              />
            </AppFormField>
            <AppFormField :label="form.sourceType === 'mod' ? '私人提示词' : '私人作品'" required>
              <CharacterPicker
                v-if="form.sourceType === 'character'"
                v-model="form.sourceId"
                :characters="chars.characters"
                :disabled="loading"
                placeholder="搜索并选择要发布的角色卡…"
              />
              <AppSelect v-else v-model="form.sourceId" :disabled="loading">
                <option value="">请选择</option>
                <option v-for="item in sourceOptions" :key="item.id" :value="item.id">{{ item.title }}</option>
              </AppSelect>
            </AppFormField>
          </div>
        </AppCard>

        <AppCard v-if="selectedMod" padding="lg">
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 class="text-base font-semibold text-ink-primary">发布内容预览</h2>
            <span class="rounded bg-surface-sunken px-2 py-1 text-xs text-ink-secondary">{{ modPositionLabels[selectedMod.position] }}</span>
          </div>
          <pre class="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-surface-sunken p-4 font-mono text-xs leading-relaxed text-ink-secondary">{{ selectedMod.content }}</pre>
        </AppCard>

        <AppCard padding="lg">
          <h2 class="mb-3 text-base font-semibold text-ink-primary">公开版本信息</h2>
          <div class="space-y-4">
            <AppFormField label="标题" required><AppInput v-model="form.title" :disabled="loading" /></AppFormField>
            <AppFormField label="简介"><AppTextarea v-model="form.summary" :rows="5" /></AppFormField>
            <AppFormField label="标签" hint="最多 8 个，用逗号分隔"><AppInput v-model="form.tags" placeholder="剧情, 角色扮演" /></AppFormField>
            <AppFormField label="版本说明"><AppInput v-model="form.versionNote" placeholder="本次更新内容" /></AppFormField>
          </div>
        </AppCard>

        <div class="flex items-center justify-end gap-3">
          <AppButton variant="ghost" @click="router.back()">取消</AppButton>
          <AppButton type="submit" :loading="publishing || loading" :disabled="publishing || loading">
            {{ workId ? '发布新版本' : '发布到社区' }}
          </AppButton>
        </div>
      </form>
    </main>
  </div>
</template>
