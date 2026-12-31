#!/usr/bin/env bash
# NOVA 生产态 LLM 凭据交互式向导（A 署名，2026-12-31）
# 目的：一步步补齐 NOVA_LLM_ENDPOINT / NOVA_LLM_API_KEY / NOVA_LLM_MODEL_ID，并完成脱敏检查与真实探针。
# 安全红线：密钥用 read -s 输入不回显、不落 shell history、不出现在命令行参数、不写入 dev/ 与日志。
# 用法：
#   bash handoff/nova-llm-wizard.sh                 # 交互式三步输入
#   bash handoff/nova-llm-wizard.sh --no-probe      # 只安装并做脱敏检查，不发起真实调用
#   bash handoff/nova-llm-wizard.sh --from-file /path/to/values.env [--force]
#   （--from-file 支持 KEY=VALUE 三行，或裸值三行按 ENDPOINT / MODEL_ID / API_KEY 顺序；--force 覆盖已有凭据）
set -euo pipefail

ROOT="${NOVA_ROOT:-/workspace}"
SETUP="$ROOT/handoff/nova-llm-setup.sh"
ENV_FILE="${NOVA_LLM_ENV_FILE:-$HOME/.codebuddy/nova-llm.env}"

FROM_FILE=""
DO_PROBE=1
FORCE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --from-file) FROM_FILE="${2:-}"; shift 2 ;;
    --no-probe)  DO_PROBE=0; shift ;;
    --force)     FORCE=1; shift ;;
    -h|--help)   sed -n '2,13p' "$0"; exit 0 ;;
    *) echo "未知参数: $1"; exit 2 ;;
  esac
done

EP=""; MID=""; KEY=""
load_from_file() {
  local f="$1"
  [ -f "$f" ] || { echo "FAIL: 文件不存在: $f"; exit 1; }
  local lines=()
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in ''|'#'*) continue ;; esac
    lines+=("$line")
  done < "$f"
  if printf '%s\n' "${lines[@]}" | grep -q '='; then
    while IFS= read -r line; do
      case "$line" in
        NOVA_LLM_ENDPOINT=*) EP="${line#NOVA_LLM_ENDPOINT=}" ;;
        NOVA_LLM_MODEL_ID=*) MID="${line#NOVA_LLM_MODEL_ID=}" ;;
        NOVA_LLM_API_KEY=*)  KEY="${line#NOVA_LLM_API_KEY=}" ;;
      esac
    done < <(printf '%s\n' "${lines[@]}")
  else
    EP="${lines[0]:-}"; MID="${lines[1]:-}"; KEY="${lines[2]:-}"
  fi
  # 去掉可能存在的成对引号
  EP="${EP%\"}"; EP="${EP#\"}"; EP="${EP%\'}"; EP="${EP#\'}"
  MID="${MID%\"}"; MID="${MID#\"}"; MID="${MID%\'}"; MID="${MID#\'}"
  KEY="${KEY%\"}"; KEY="${KEY#\"}"; KEY="${KEY%\'}"; KEY="${KEY#\'}"
}

if [ -n "$FROM_FILE" ]; then
  load_from_file "$FROM_FILE"
  echo "已从文件读取三项，下面只显示脱敏信息。"
else
  if [ ! -t 0 ]; then
    echo "FAIL: 当前不是交互终端，请改用 --from-file 传入凭据文件，或导出 NOVA_LLM_* 后执行 nova-llm-setup.sh install"
    exit 1
  fi
  echo "== NOVA LLM 凭据向导（密钥输入不回显，不进入 history） =="
  echo "1) DeepSeek      https://api.deepseek.com/v1/chat/completions"
  echo "2) OpenAI        https://api.openai.com/v1/chat/completions"
  echo "3) Moonshot      https://api.moonshot.cn/v1/chat/completions"
  echo "4) 自定义"
  printf '选择接入方 [1-4，默认 4]: '
  IFS= read -r choice || true
  case "${choice:-4}" in
    1) DEF_EP="https://api.deepseek.com/v1/chat/completions" ;;
    2) DEF_EP="https://api.openai.com/v1/chat/completions" ;;
    3) DEF_EP="https://api.moonshot.cn/v1/chat/completions" ;;
    *) DEF_EP="" ;;
  esac
  if [ -n "$DEF_EP" ]; then
    printf 'Endpoint [回车用 %s]: ' "$DEF_EP"
    IFS= read -r EP || true
    EP="${EP:-$DEF_EP}"
  else
    printf 'Endpoint（OpenAI 兼容 chat/completions 完整 URL）: '
    IFS= read -r EP || true
  fi
  printf '固定版本 Model ID（禁止 latest/auto/default/tip，例 gpt-4o-2024-08-06 / deepseek-chat / moonshot-v1-8k）: '
  IFS= read -r MID || true
  printf 'API Key（输入不回显）: '
  IFS= read -rs KEY
  printf '\n'
fi

# 校验：URL 形态、禁止内嵌凭据、模型固定版本、密钥非空
node -e '
const [ep, mid, key] = process.argv.slice(1);
let bad = false;
const fail = m => { console.error("FAIL: " + m); bad = true; };
if (!/^https?:\/\//i.test(ep || "")) fail("Endpoint 必须以 http(s):// 开头");
else { try { const u = new URL(ep); if (u.username || u.password) fail("Endpoint 不得内嵌用户名/密码"); } catch { fail("Endpoint 不是合法 URL"); } }
if (!/^[a-z0-9][a-z0-9._:-]{2,63}$/i.test(mid || "") || /latest|auto|default|tip/i.test(mid || "")) fail("Model ID 必须是固定版本（禁止别名）");
if (!key || key.length < 8) fail("API Key 未填写或过短");
if (bad) process.exit(1);
' "$EP" "$MID" "$KEY"

HOST="$(node -e 'console.log(new URL(process.argv[1]).host)' "$EP")"
echo "将写入: $ENV_FILE (仅当前用户可读写：POSIX 600 / Windows ACL)"
echo "  endpointHost=$HOST  modelId=$MID  apiKey=****** (${#KEY} chars)"

if [ -f "$ENV_FILE" ] && [ "$FORCE" != "1" ]; then
  printf '已存在凭据文件，是否覆盖？[y/N]: '
  IFS= read -r ans || true
  case "${ans:-N}" in y|Y|yes|YES) ;; *) echo "已取消，未改动现有凭据（可加 --force 直接覆盖）"; exit 0 ;; esac
fi

NOVA_LLM_ENDPOINT="$EP" NOVA_LLM_API_KEY="$KEY" NOVA_LLM_MODEL_ID="$MID" \
  NOVA_LLM_ENV_FILE="$ENV_FILE" bash "$SETUP" install
unset KEY EP MID

if [ "$DO_PROBE" = "1" ]; then
  echo
  echo "== 真实探针（会发一条最小评分请求，确认端点+密钥+模型可用） =="
  if NOVA_LLM_ENV_FILE="$ENV_FILE" bash "$SETUP" probe; then
    echo "PROBE_OK: 凭据真实可用，S01 前提达成"
  else
    echo "PROBE_FAIL: 凭据已安装但探针失败（见上方 code）；请检查 Key 权限、Endpoint 路径、Model ID 是否该账号可用"
    exit 3
  fi
else
  echo "已跳过探针（--no-probe）；稍后执行 bash handoff/nova-llm-setup.sh probe"
fi

echo
echo "== M21 阶段状态（脱敏） =="
NOVA_LLM_ENV_FILE="$ENV_FILE" bash "$SETUP" check
