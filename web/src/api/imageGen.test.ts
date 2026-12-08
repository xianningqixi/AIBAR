import { describe, expect, it, vi } from 'vitest'
import { apiPost } from './client'
import { generateImage, normalizeImageSettings } from './imageGen'

vi.mock('./client', () => ({ apiGet: vi.fn(), apiPost: vi.fn(), ApiError: class extends Error {} }))

describe('共享生图', () => {
  it('只提交提示词和尺寸，使用服务端返回的模型与实际图片尺寸', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ image: 'base64-image', format: 'png', model: 'server-model', width: 1024, height: 1024 })
    const result = await generateImage(normalizeImageSettings({
      provider: 'shared', model: 'untrusted-model', openaiBaseUrl: 'http://untrusted.invalid',
      promptPrefix: '', openaiSize: '1024x1024',
    }), { prompt: '窗边的橘猫' })
    expect(apiPost).toHaveBeenCalledWith('/api/aibar/images/generate', { prompt: '窗边的橘猫', size: '1024x1024' })
    expect(result).toMatchObject({ provider: 'shared', model: 'server-model', width: 1024, height: 1024 })
  })
})
