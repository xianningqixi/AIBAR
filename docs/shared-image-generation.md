# 共享生图

所有已登录的 AIBAR 账号可在「设置 → 图像生成」使用共享模型，也可通过聊天消息的「生成配图」保存图片到自己的消息。每个账号的图片库互相隔离，公开注册仍由现有配置控制。

「优化提示词」使用已启用的 Qwen3.8 共享模型，不随当前聊天模型切换。设置页、聊天配图和角色/故事封面的「扩写方向」默认留空，用户可自行填写画风、构图、色调或细节要求；留空时保留原意，不预设风格。优化走共享文本模型的权限和计费流程，实际出图仍由配置的图片模型负责。没有可用 Qwen3.8 时会明确提示，不会静默换用其他模型。

管理员在 `SillyTavern/config.yaml` 设置：

```yaml
aibar:
  imageGeneration:
    enabled: true
    ownerHandle: default-user
    baseUrl: http://your-image-service/v1
    model: your-image-model
```

API Key 保存在 `ownerHandle` 对应账号的 `api_key_aibar_image` secret，不写入 YAML、前端配置或普通账号。该管理员账号必须保持启用。独立密钥不会替换聊天模型使用的密钥。模型配置更改后重启 AIBAR 后端。

`GET /api/aibar/images/config` 只对登录用户返回可用状态、模型名称和尺寸。`POST /api/aibar/images/generate` 只接受 `prompt` 和 `size`，服务器固定使用配置的地址、模型和凭据；不跟随上游重定向，不接受客户端覆盖端点或密钥。请求沿用 SillyTavern 的出站代理。

`baseUrl` 可填写 `/v1` 基址或完整 `/images/generations` 地址，使用 Images 请求并读取 `data[0].b64_json`；也支持完整 `/chat/completions` 地址，使用非流式 `messages` 请求、`width/height` 尺寸，并读取 `choices[0].message.content` 中 `type: image_url` 的内嵌 `data:image/...;base64,...`。不会把 `/images/generations` 追加到完整 Chat 地址，也不会访问上游返回的任意远程图片 URL。当前共享模型为 `Qwen-Image-2.1`，使用 Chat 接口；更换密钥仍只更新管理员独立 secret。

默认尺寸 1024×1024，也支持 1024×1792、1792×1024。每人最多一个在途请求，全服务最多四个，每人每分钟六次，180 秒超时；只接收不超过 20 MB 的 PNG/JPG/WebP 图片。普通用户不会获得管理员的其他模型、语音或密钥管理权限。共享生图目前不扣除聊天 token 积分。

验收应包含普通账号真实出图、图片保存与刷新后读取、另一个账号无法读取该图片、匿名请求被拒绝、客户端不能覆盖端点与模型，以及失败/超时后并发槽位释放。
