// 角色卡 / 故事卡的展示元数据助手。
// 之前 BrowsePage / CreatePage / CharacterManagerPage 各自内联实现，此处收敛。

import type { Character, StoryCard } from '../api/types'

/** 角色标签：优先顶层 tags（ST 主数据），退回卡内 data.tags */
export function getCharacterTags(c: Character): string[] {
  return c.tags?.length ? c.tags : c.data?.tags || []
}

/** 角色简介：优先顶层 description，退回卡内 data.description */
export function getCharacterDescription(c: Character): string {
  return c.description || c.data?.description || ''
}

/** 展示简介独立于内部提示词；缺失时不把模型规则伪装成故事介绍。 */
export function getCharacterBrowseSummary(c: Character): string {
  return c.browse_summary?.trim() || ''
}

/**
 * 卡片用 512px 封面；聊天栏的小头像继续使用轻量缩略图。
 * 不直接加载原始 PNG，避免下载内嵌的完整卡体和前端脚本。
 */
export function characterCover(
  avatar: string | undefined,
  size: 'cover' | 'avatar' = 'cover',
  version?: string | number,
): string {
  if (!avatar || avatar === 'none') return ''
  const vParam = version !== undefined && version !== '' ? `&v=${encodeURIComponent(String(version).slice(0, 24))}` : ''
  return `/thumbnail?type=avatar&file=${encodeURIComponent(avatar)}${size === 'cover' ? '&size=cover' : ''}${vParam}`
}

/** 故事卡封面：优先受信任的自定义封面图，退回关联角色的头像缩略图 */
export function storyThumbnail(story: StoryCard, character?: Character): string {
  if (story.coverImage && (story.coverImage.startsWith('data:image/') || (story.coverImage.startsWith('/') && !story.coverImage.startsWith('//')))) {
    return story.coverImage
  }
  return characterCover(character?.avatar, 'cover', character?.content_hash || character?.date_added)
}
