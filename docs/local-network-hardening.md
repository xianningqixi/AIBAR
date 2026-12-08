# 本机 AIBAR Web 网络加固

外部仅开放 AIBAR Web 的 HTTPS 账号入口：

- `https://10.116.0.52:8444/aibar/`

按用户选择使用云平台映射地址 `10.116.0.52`，不另配置 `202.*` 入口。虚拟机实际网卡为 `192.168.0.174` 和 `192.168.0.156`，这两个地址仅用于服务绑定与本机诊断，不作为用户电脑的访问地址。`10.*` 仍是私网地址，客户端可达性取决于所在网络到该网段的路由，以及云平台 NAT 和安全组。

非白名单 IP 也可使用已有 AIBAR 账号密码登录；公开注册和邀请码注册均关闭，登录页不展示账号列表。登录与注册策略不会改变 TG Bot 的三人白名单，也不会对外发布 Discord 控制台、CDP 或 TG 本机网页服务。

## 运行方式

`aibar.service` 只监听 `127.0.0.1:8001`，供本机浏览器、导入 Worker 和 TG 调用；原来的网卡 HTTP 8001 停止监听。`aibar-web-https.service` 使用校验过官方 SHA-512 清单及 GitHub SHA-256 摘要的 Caddy 2.11.7，只在两个网卡的 TCP 8444 提供 HTTPS，代理到本机后端。HTTP 重定向监听和 HTTP/3 UDP 监听均未开启。

配置模板：[`../deploy/aibar-web.Caddyfile`](../deploy/aibar-web.Caddyfile)、[`../deploy/aibar-web-https.service`](../deploy/aibar-web-https.service)。安装于 `~/.config/systemd/user/`，使用高位端口，无须 root。

```bash
systemctl --user status aibar.service aibar-web-https.service
ss -lnt
```

## 访问控制

- 应用 IP 与 Host 校验位于 CORS、正文解析、会话之前。内部 IP 白名单仍开启，忽略转发头进行白名单判断。
- HTTPS 代理使用真实来源生成 X-Forwarded-For；后端只信任 loopback 代理。伪造客户端请求头不能绕过登录限流。
- CSRF、HTTP-only 会话 Cookie 和每来源 5 次/分钟的登录失败限流保留；HTTPS 响应给会话 Cookie 加 `Secure`，会话有效期 24 小时。
- 匿名请求只允许 64 KiB JSON/表单正文；会话和 CSRF 校验先于正文处理。外部总请求体限制 128 MB，保留 64 MB 卡体上传能力。
- 登录前不能访问角色、聊天或模型配置；外部密码恢复接口关闭。公开注册由 `aibar.registrationEnabled: false` 在服务器强制拒绝，前端同时隐藏入口。
- HTTPS 端口允许任意来源尝试账号登录，所以可能被网络扫描发现；账号认证与加密负责保护内容。没有安装只允许三 IP 的系统 DROP 规则。

## TLS 证书

HTTPS 使用本机已有的 AIBAR 私有 CA，服务器证书包含选定入口 `10.116.0.52` 和两个内部网卡 IP，有效期一年。客户端需信任 `.runtime/security/aibar-web/ca.pem`；只复制 CA 公钥证书，不复制 `key.pem` 或 `ca-key.pem`。本机 Chrome 已信任该 CA；其他电脑要先导入可信根证书，不能把跳过证书校验作为日常使用方式。

证书与私钥位于忽略目录 `.runtime/security/aibar-web`，私钥权限 `0600`。更换叶证书后重启 HTTPS 服务。到期前可沿用同一 CA 签发新证书，客户端无需重复安装 CA。

## 验证与回滚

在服务器检查两个网卡的 8001 连接失败、loopback 8001 正常；通过 `curl --resolve 10.116.0.52:8444:192.168.0.174 --cacert .runtime/security/aibar-web/ca.pem https://10.116.0.52:8444/aibar/` 检查选定入口的证书与 Host 配置（在仓库根目录运行，也可改用另一内部网卡）。匿名私有 API 被拒绝，关闭注册不可绕过，登录失败触发 429。这些本机检查不验证云平台映射或用户电脑的网络路由；服务器自连映射地址超时也可能是平台不支持 NAT 回流，远端访问需从用户电脑验证。

关闭外部访问可执行 `systemctl --user disable --now aibar-web-https.service`，本机导入和 TG 不受影响。恢复旧 HTTP 暴露需要显式恢复加固前的配置备份并重启 `aibar.service`，不作为默认回滚动作。
