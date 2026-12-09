#!/usr/bin/env bash
#
# 一键本地开发脚本：准备并同时启动 SillyTavern 后端（:8001，后台）
# 和 AIBAR 前端 Vite dev server（:5173，前台）。
# 幂等设计——重复执行只补缺失的部分，不会重复安装或改坏已有配置。

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
st_dir="$repo_root/SillyTavern"
web_dir="$repo_root/web"

# 1. 子模块必须先初始化：SillyTavern 是 git submodule，
#    未初始化时目录里没有 package.json，后续所有步骤都无从谈起。
if [[ ! -f "$st_dir/package.json" ]]; then
    echo "SillyTavern 子模块尚未初始化，请先运行：" >&2
    echo "  git submodule update --init --recursive" >&2
    exit 1
fi

# 2. 后端依赖：ST 的 .npmrc 默认 ignore-scripts=true（不执行依赖安装脚本），
#    因此 npm install 后必须定向编译 better-sqlite3 原生模块，
#    否则 AIBAR 社区功能启动即报 bindings 错误。
if [[ ! -d "$st_dir/node_modules" ]]; then
    echo "==> 安装 SillyTavern 依赖"
    (cd "$st_dir" && npm install && npm rebuild better-sqlite3 --ignore-scripts=false)
fi

# 3. 本机配置：config.yaml 被 ST 的 .gitignore 排除，首次使用需从默认模板复制。
if [[ ! -f "$st_dir/config.yaml" ]]; then
    echo "==> 从 default/config.yaml 生成 SillyTavern/config.yaml"
    cp "$st_dir/default/config.yaml" "$st_dir/config.yaml"
fi

# 4. 关键开发配置对齐：
#    - port: 8001（对齐 web/.env.development 的 VITE_ST_BACKEND）
#    - enableUserAccounts: true（否则所有 /api/aibar/* 路由均会返回 503）
#    - browserLaunch.enabled: false（避免自动弹出 :8001 原生 ST 页面与 :5173 跨源冲突）
node - "$st_dir/config.yaml" <<'EOF'
const fs = require('node:fs');
const configPath = process.argv[2];
let text = fs.readFileSync(configPath, 'utf8');
let changed = false;

if (/^port:\s*8000\s*$/m.test(text)) {
  text = text.replace(/^port:\s*8000\s*$/m, 'port: 8001');
  changed = true;
}
if (/^enableUserAccounts:\s*false\s*$/m.test(text)) {
  text = text.replace(/^enableUserAccounts:\s*false\s*$/m, 'enableUserAccounts: true');
  changed = true;
}
if (/browserLaunch:\r?\n(\s+)enabled:\s*true/m.test(text)) {
  text = text.replace(/browserLaunch:\r?\n(\s+)enabled:\s*true/m, 'browserLaunch:\n$1enabled: false');
  changed = true;
}

if (changed) {
  fs.writeFileSync(configPath, text, 'utf8');
  console.log('==> 已自动校准 SillyTavern/config.yaml (port: 8001, enableUserAccounts: true, browserLaunch.enabled: false)');
}
EOF

# 5. 若本地已存在 .vendor 前端卡兼容运行时（TavernHelper / Prompt-Template），幂等注入 /st-compat/ 第三方扩展目录
if [[ -d "$repo_root/.vendor/tavern-helper" && -x "$repo_root/scripts/install-tavern-helper.sh" ]]; then
    "$repo_root/scripts/install-tavern-helper.sh" "$repo_root/.vendor/tavern-helper" "$st_dir/public/scripts/extensions/third-party/JS-Slash-Runner" >/dev/null 2>&1 || true
fi
if [[ -d "$repo_root/.vendor/prompt-template" && -x "$repo_root/scripts/install-prompt-template.sh" ]]; then
    "$repo_root/scripts/install-prompt-template.sh" "$repo_root/.vendor/prompt-template" "$st_dir/public/scripts/extensions/third-party/ST-Prompt-Template" >/dev/null 2>&1 || true
fi

# 6. 前端依赖
if [[ ! -d "$web_dir/node_modules" ]]; then
    echo "==> 安装 web 依赖"
    (cd "$web_dir" && npm install)
fi

# 7. 启动：ST 放后台（日志重定向到 /tmp，不污染仓库工作区），并等待 :8001 就绪后再起 Vite
st_log="/tmp/aibar-sillytavern-dev.log"
echo "==> 启动 SillyTavern（后台，日志：$st_log）"
(cd "$st_dir" && exec node server.js) >"$st_log" 2>&1 &
st_pid=$!

cleanup() {
    kill "$st_pid" 2>/dev/null || true
    wait "$st_pid" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "==> 等待 SillyTavern (:8001) 就绪..."
ready=0
for _ in $(seq 1 120); do
    if ! kill -0 "$st_pid" 2>/dev/null; then
        echo "SillyTavern 启动异常退出，最后 30 行日志：" >&2
        tail -n 30 "$st_log" >&2 || true
        exit 1
    fi
    if curl -fsS "http://127.0.0.1:8001/api/aibar/public/bootstrap" >/dev/null 2>&1; then
        ready=1
        break
    fi
    sleep 0.5
done
if [[ "$ready" -ne 1 ]]; then
    echo "等待 SillyTavern 就绪超时（60s），请检查日志：$st_log" >&2
    tail -n 30 "$st_log" >&2 || true
    exit 1
fi

echo "==> SillyTavern 已就绪，启动 AIBAR 前端 dev server（http://localhost:5173）"
cd "$web_dir"
npm run dev
