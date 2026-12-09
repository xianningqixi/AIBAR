import { apiPost } from './client'
import type { CommunityImportedMod, CommunityModPosition, CommunityWork } from './community'
import type { StoryCard } from './types'

export interface ScriptBundleExternalSource {
  provider?: 'fengyue'
  appId?: string
  sourceUrl?: string
  title?: string
  authorName?: string
  ranking?: string
}

export interface ScriptBundleHostInput {
  mode: 'create' | 'reuse'
  existingAvatar?: string
  name?: string
  description?: string
  personality?: string
  scenario?: string
  first_mes?: string
  mes_example?: string
  creator_notes?: string
  system_prompt?: string
  post_history_instructions?: string
  tags?: string[]
  coverDataUrl?: string
}

export interface ScriptBundleWorldEntryInput {
  comment: string
  content: string
  constant: boolean
  disable: boolean
  key: string[]
  keysecondary?: string[]
  order?: number
}

export interface ScriptBundleWorldInput {
  name: string
  entries: ScriptBundleWorldEntryInput[] | Record<string, ScriptBundleWorldEntryInput>
}

export interface ScriptBundleModInput {
  id?: string
  name: string
  description: string
  position: CommunityModPosition
  content: string
}

export interface ScriptBundleStoryInput {
  title: string
  summary: string
  tags: string[]
  scenario: string
  openingUserMessage: string
  openingAssistantMessage: string
  systemAppend: string
  modelProfileId?: string
  coverDataUrl?: string
}

export interface ScriptBundleInstallInput {
  publishToCommunity?: boolean
  versionNote?: string
  externalSource?: ScriptBundleExternalSource | null
  hostCharacter: ScriptBundleHostInput
  world?: ScriptBundleWorldInput | null
  mods: ScriptBundleModInput[]
  story: ScriptBundleStoryInput
}

export interface ScriptBundleInstallResult {
  status: 'installed' | 'published' | 'duplicate'
  story: StoryCard | null
  storyId: string
  characterAvatar: string
  worldName: string
  modIds: string[]
  installedMods: CommunityImportedMod[]
  workId: string
  work: CommunityWork | null
}

export interface ScriptBundleBatchResultItem {
  index: number
  appId: string
  title: string
  status: 'installed' | 'published' | 'duplicate' | 'failed'
  storyId: string
  characterAvatar: string
  worldName: string
  modIds: string[]
  workId: string
  versionNumber?: number
  error?: string
}

export function installScriptBundle(input: ScriptBundleInstallInput): Promise<ScriptBundleInstallResult> {
  return apiPost('/api/aibar/script-bundles/install', input)
}

export function installScriptBundleBatch(items: ScriptBundleInstallInput[]): Promise<{ results: ScriptBundleBatchResultItem[] }> {
  return apiPost('/api/aibar/script-bundles/install-batch', { items })
}
