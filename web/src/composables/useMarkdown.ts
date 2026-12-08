import { Marked } from 'marked'
import createDOMPurify, { type DOMPurify as DOMPurifyInstance } from 'dompurify'

let _renderer: Marked | null = null
let _purifier: DOMPurifyInstance | null = null

const SAFE_SAME_ORIGIN_IMAGE_PREFIXES = [
  '/api/aibar/images/file/',
  '/api/aibar/works/version/',
  '/thumbnail',
  '/characters/',
  '/User%20Avatars/',
  '/User Avatars/',
  '/img/',
  '/assets/',
]

const FORBIDDEN_TAGS = [
  'style',
  'picture',
  'source',
  'video',
  'audio',
  'track',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'iframe',
  'object',
  'embed',
]

const FORBIDDEN_ATTR = [
  'style',
  'srcset',
  'poster',
  'xlink:href',
  'formaction',
]

function getRenderer(): Marked {
  if (!_renderer) {
    _renderer = new Marked({
      breaks: true,
      gfm: true,
    })
  }
  return _renderer
}

function isAllowedImageSrc(raw: string): boolean {
  const value = raw.trim()
  if (!value) return false
  if (/^data:image\/(?:png|jpe?g|gif|webp|avif);/i.test(value) || /^data:image\/(?:png|jpe?g|gif|webp|avif),/i.test(value)) {
    return true
  }
  try {
    const url = new URL(value, window.location.href)
    if (url.origin !== window.location.origin) return false
    return SAFE_SAME_ORIGIN_IMAGE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))
  } catch {
    return false
  }
}

function getPurifier(): DOMPurifyInstance {
  if (_purifier) return _purifier
  const instance = createDOMPurify(window)
  // 外链统一新标签打开,避免在 SPA 内跳走,并补安全 rel；图片仅放行白名单同源静态资源与安全 data:image
  instance.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A' && node.getAttribute('href')) {
      node.setAttribute('target', '_blank')
      node.setAttribute('rel', 'noopener noreferrer')
    }
    if (node.nodeName === 'IMG') {
      const element = node as HTMLImageElement
      if (!isAllowedImageSrc(element.getAttribute('src') || '')) element.remove()
    }
  })
  _purifier = instance
  return instance
}

export function useMarkdown() {
  function render(text: string): string {
    const marked = getRenderer()
    const html = marked.parse(text) as string
    return getPurifier().sanitize(html, {
      ADD_ATTR: ['target', 'rel'],
      FORBID_TAGS: FORBIDDEN_TAGS,
      FORBID_ATTR: FORBIDDEN_ATTR,
    })
  }

  return { render }
}
