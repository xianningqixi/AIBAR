import { apiPost } from './client'

export type CommunityWorkType = 'character' | 'story' | 'mod'

export type CommunityModPosition = 'system_append' | 'system_prepend' | 'user_suffix'

export interface CommunityModSnapshot {
  name: string
  description: string
  content: string
  position: CommunityModPosition
}

export interface CommunityImportedMod extends CommunityModSnapshot {
  id: string
  enabled: boolean
  builtin: boolean
}

export interface CommunityWork {
  id: string
  type: CommunityWorkType
  title: string
  summary: string
  authorHandle: string
  authorName: string
  latestVersionId: string
  versionNumber: number
  versionNote: string
  tags: string[]
  coverUrl: string
  favorite: boolean
  myRating: number
  favoriteCount: number
  ratingAverage: number
  ratingCount: number
  commentCount: number
  launchCount: number
  publishedAt: string
  updatedAt: string
  status: 'published' | 'hidden'
  canManage: boolean
}

export interface CommunityWorkVersion {
  id: string
  versionNumber: number
  versionNote: string
  title: string
  summary: string
  createdAt: string
}

export interface CommunityComment {
  id: string
  userHandle: string
  userName: string
  body: string
  createdAt: string
  updatedAt: string
  mine: boolean
}

export interface CommunityWorkPreview {
  characterName?: string
  openingGreeting?: string
  scenario?: string
  description?: string
  alternateGreetingCount?: number
}

export interface CommunityLaunchedCopyRef {
  avatar: string
  storyId?: string
}

export interface CommunityWorkDetail extends CommunityWork {
  versions: CommunityWorkVersion[]
  comments: CommunityComment[]
  mod?: CommunityModSnapshot
  preview?: CommunityWorkPreview
  myLaunchedCopy?: CommunityLaunchedCopyRef
}

export interface CommunityWorkList {
  works: CommunityWork[]
  page: number
  pageSize: number
  hasMore: boolean
}

export interface DiscordCommunitySource {
  guildId: string
  channelId: string
  threadId: string
  cardId: string
  sourceUrl: string
  title: string
  authorName: string
  tags: string[]
}

export interface DiscordCommunityPublishResult {
  status: 'published' | 'duplicate'
  versionId: string
  work: CommunityWork
}

export interface CommunityLaunchResult {
  launchId: string
  type: CommunityWorkType
  avatar?: string
  story?: import('./types').StoryCard | null
  mod?: CommunityImportedMod | null
  installedMods?: CommunityImportedMod[]
  reused?: boolean
}

export function listCommunityWorks(input: {
  search?: string
  tag?: string
  type?: '' | CommunityWorkType
  ranking?: 'recommended' | 'recent' | 'daily' | 'weekly' | 'monthly' | 'all'
  favoritesOnly?: boolean
  mineOnly?: boolean
  includeHidden?: boolean
  page?: number
  pageSize?: number
} = {}): Promise<CommunityWorkList> {
  return apiPost('/api/aibar/works/list', input)
}

export interface CommunityWorkTag {
  tag: string
  count: number
}

export interface ListCommunityTagsOptions {
  type?: '' | CommunityWorkType
  limit?: number
  search?: string
}

// 已发布作品最新版本的标签聚合，社区页筛选 chips 数据源
export function listCommunityWorkTags(
  typeOrOptions?: '' | CommunityWorkType | ListCommunityTagsOptions,
  extraOptions?: { limit?: number; search?: string },
): Promise<{ tags: CommunityWorkTag[] }> {
  const opts: ListCommunityTagsOptions = typeof typeOrOptions === 'object' && typeOrOptions !== null
    ? typeOrOptions
    : { ...(typeOrOptions ? { type: typeOrOptions } : {}), ...(extraOptions || {}) }
  const body: Record<string, unknown> = {}
  if (opts.type) body.type = opts.type
  if (typeof opts.limit === 'number') body.limit = opts.limit
  if (opts.search) body.search = opts.search
  return apiPost('/api/aibar/works/tags', body)
}

export const listCommunityTags = listCommunityWorkTags

export function getCommunityWork(id: string): Promise<CommunityWorkDetail> {
  return apiPost('/api/aibar/works/get', { id })
}

export function publishCommunityWork(input: {
  sourceType: CommunityWorkType
  sourceId: string
  workId?: string
  title: string
  summary: string
  tags: string[]
  versionNote: string
}): Promise<CommunityWork> {
  return apiPost('/api/aibar/works/publish', input)
}

export function publishDiscordCommunityWork(input: {
  sourceId: string
  source: DiscordCommunitySource
  cleanupStagedSource?: boolean
}): Promise<DiscordCommunityPublishResult> {
  return apiPost('/api/aibar/works/publish-discord', input)
}

export interface DiscordBatchPublishItem {
  url: string
  source: DiscordCommunitySource
}

export interface DiscordBatchPublishResult {
  index: number
  cardId: string
  status: 'published' | 'duplicate' | 'failed'
  versionId?: string
  workId?: string
  error?: string
}

// 服务器端批量发布：附件由服务器直接从 Discord CDN 抓取（内部 3 并发），
// 卡体字节不再经过浏览器往返。单次最多 10 项，超出由调用方分批。
export function publishDiscordCommunityBatch(
  items: DiscordBatchPublishItem[],
): Promise<{ results: DiscordBatchPublishResult[] }> {
  return apiPost('/api/aibar/works/publish-discord-batch', { items })
}

export function setCommunityFavorite(id: string, favorite: boolean): Promise<CommunityWork> {
  return apiPost('/api/aibar/works/favorite', { id, favorite })
}

export function rateCommunityWork(id: string, score: number): Promise<CommunityWork> {
  return apiPost('/api/aibar/works/rate', { id, score })
}

export function addCommunityComment(id: string, body: string): Promise<CommunityComment> {
  return apiPost('/api/aibar/works/comments/add', { id, body })
}

export function deleteCommunityComment(id: string): Promise<unknown> {
  return apiPost('/api/aibar/works/comments/delete', { id })
}

export function setCommunityWorkStatus(
  id: string,
  status: 'published' | 'hidden',
): Promise<CommunityWork> {
  return apiPost('/api/aibar/works/status', { id, status })
}

export function deleteCommunityWork(id: string): Promise<unknown> {
  return apiPost('/api/aibar/works/delete', { id })
}

export function launchCommunityWork(id: string, versionId?: string): Promise<CommunityLaunchResult> {
  return apiPost('/api/aibar/works/launch', { id, versionId })
}

export function completeCommunityLaunch(launchId: string, chatId: string): Promise<unknown> {
  return apiPost('/api/aibar/works/launch-complete', { launchId, chatId })
}
