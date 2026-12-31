#!/usr/bin/env bash
# NOVA 生产态 LLM 凭据安全注入与脱敏检查（A 署名，2026-12-31）
# 红线：凭据只在 600 权限本地 env 文件与进程环境中存在，绝不写入 dev/、日志、聊天或 git。
# 用法：
#   export NOVA_LLM_ENDPOINT="https://<host>/v1/chat/completions"
#   export NOVA_LLM_API_KEY=<你的真实密钥>
#   export NOVA_LLM_MODEL_ID="<固定版本模型ID>"
#   bash handoff/nova-llm-setup.sh install
#   bash handoff/nova-llm-setup.sh check
#   bash handoff/nova-llm-setup.sh probe
set -euo pipefail

ROOT="${NOVA_ROOT:-/workspace}"
ENV_FILE="${NOVA_LLM_ENV_FILE:-/root/.codebuddy/nova-llm.env}"
CMD="${1:-check}"
cd "$ROOT"

check_config() {
  NOVA_ROOT="$ROOT" node --input-type=module -e '
import { readLlmConfig } from "./nova/server/llmProvider.js";
import { redactProvider } from "./nova/eval/credentialGate.js";
const c = readLlmConfig(process.env);
const p = redactProvider(c);
console.log(JSON.stringify({
  configured: c.configured,
  status: c.status,
  missing: c.missing,
  endpointHost: p.endpointHost,
  modelId: p.modelId,
  timeoutMs: p.timeoutMs,
  mode: p.mode
}, null, 2));
'
}

case "$CMD" in
  check)
    if [ -f "$ENV_FILE" ]; then
      [ "$(stat -c %a "$ENV_FILE")" = "600" ] || { echo "FAIL_PERM: $ENV_FILE 必须为 600"; exit 1; }
      set -a; source "$ENV_FILE"; set +a
    fi
    echo "=== NOVA LLM 凭据脱敏状态（不输出任何密钥） ==="
    check_config
    ;;
  install)
    for k in NOVA_LLM_ENDPOINT NOVA_LLM_API_KEY NOVA_LLM_MODEL_ID; do
      [ -n "${!k:-}" ] || { echo "FAIL_MISSING: 请先在当前 shell 导出 $k（不要粘贴到聊天或写入仓库）"; exit 1; }
    done
    mkdir -p "$(dirname "$ENV_FILE")"
    umask 077
    TMP="$(mktemp "${ENV_FILE}.XXXXXX")"
    sq() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
    {
      printf 'NOVA_LLM_ENDPOINT=%s\n' "$(sq "$NOVA_LLM_ENDPOINT")"
      printf 'NOVA_LLM_API_KEY=%s\n' "$(sq "$NOVA_LLM_API_KEY")"
      printf 'NOVA_LLM_MODEL_ID=%s\n' "$(sq "$NOVA_LLM_MODEL_ID")"
      [ -z "${NOVA_LLM_TIMEOUT_MS:-}" ] || printf 'NOVA_LLM_TIMEOUT_MS=%s\n' "$(sq "$NOVA_LLM_TIMEOUT_MS")"
    } >"$TMP"
    chmod 600 "$TMP"
    mv -f "$TMP" "$ENV_FILE"
    echo "OK_INSTALLED: $ENV_FILE (600)，密钥未回显、未写入 dev/"
    bash "$0" check
    ;;
  probe)
    [ -f "$ENV_FILE" ] || { echo "FAIL_NO_CREDENTIALS: 尚未安装凭据，先执行 install"; exit 1; }
    [ "$(stat -c %a "$ENV_FILE")" = "600" ] || { echo "FAIL_PERM: $ENV_FILE 必须为 600"; exit 1; }
    set -a; source "$ENV_FILE"; set +a
    cd "$ROOT"
    NOVA_ROOT="$ROOT" node --input-type=module -e '
import { createLlmProvider } from "./nova/server/llmProvider.js";
import { redactProvider } from "./nova/eval/credentialGate.js";
const p = createLlmProvider();
const pub = p.describe();
console.log(JSON.stringify({ provider: redactProvider(pub) }, null, 2));
if (!p.configured) { console.log("PROBE_RESULT=NO_CREDENTIALS"); process.exit(2); }
const prompt = JSON.stringify({ caseId: "credential-probe", text: "请返回 score=0.5 的合法 JSON 评分。" });
try {
  const r = await p.callModel({ modelId: p.modelId, prompt, caseId: "credential-probe", inputHash: "0".repeat(32) });
  console.log(JSON.stringify({ PROBE_RESULT: "OK", scoreIsNumber: typeof r.score === "number", hasRationale: Boolean(r.rationale) }));
} catch (e) {
  console.log(JSON.stringify({ PROBE_RESULT: "FAIL", code: String(e && e.message || e).slice(0, 80) }));
  process.exit(3);
}
'
    ;;
  clear)
    if [ -f "$ENV_FILE" ]; then rm -f "$ENV_FILE"; echo "OK_CLEARED: $ENV_FILE"; else echo "OK_ABSENT: $ENV_FILE"; fi
    ;;
  *)
    echo "用法：bash handoff/nova-llm-setup.sh {check|install|probe|clear}"
    exit 2
    ;;
esac
