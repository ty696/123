#!/usr/bin/env bash
# LOOM-0 / NOVA · 上线补同步只读核验（A/C/E/F 通用）
# 掉线端上线后第一动作：bash dev/handoff/catchup.sh --root <dev目录>
# 只读：不推送、不改写 dev/ 内容、不读取或输出凭据；清单默认打印到 stdout，--out 才落盘。
set -u

DEV_ROOT=""
BASELINE=""
OUT_FILE=""
LIVE=1
REPO="https://github.com/ty696/123.git"
BRANCH="main"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --root) DEV_ROOT="$2"; shift 2 ;;
    --baseline) BASELINE="$2"; shift 2 ;;
    --out) OUT_FILE="$2"; shift 2 ;;
    --offline) LIVE=0; shift ;;
    --repo) REPO="$2"; shift 2 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

if [ -z "$DEV_ROOT" ]; then
  for c in "$PWD" "$PWD/dev" "/workspace" "/workspace/dev"; do
    if [ -f "$c/loom0/package.json" ] && [ -f "$c/nova/package.json" ]; then DEV_ROOT="$c"; break; fi
  done
fi
if [ ! -f "$DEV_ROOT/loom0/package.json" ] || [ ! -f "$DEV_ROOT/nova/package.json" ]; then
  echo "CATCHUP_BLOCK: 未找到包含 loom0/ 与 nova/ 的 dev 根目录，请用 --root 指定" >&2
  exit 2
fi
DEV_ROOT="$(cd "$DEV_ROOT" && pwd)"

NOW="$(date '+%Y-%m-%d %H:%M:%S %z')"
REMOTE_HEAD="$(timeout 25 git ls-remote "$REPO" "refs/heads/$BRANCH" 2>/dev/null | awk '{print $1}' || true)"
if [ -z "$REMOTE_HEAD" ]; then
  echo "CATCHUP_BLOCK: 无法读取远端 $REPO:$BRANCH HEAD（网络不可达）" >&2
  exit 1
fi
if [ -z "$BASELINE" ] && [ -f "$DEV_ROOT/handoff/上线补同步清单.md" ]; then
  BASELINE="$(grep -o '远端 HEAD `[0-9a-f]\{7,40\}' "$DEV_ROOT/handoff/上线补同步清单.md" | head -1 | sed 's/.*`//' || true)"
fi
if [ -z "$BASELINE" ] && [ -f "$DEV_ROOT/handoff/协作纪要.md" ]; then
  BASELINE="$(grep '远端 HEAD' "$DEV_ROOT/handoff/协作纪要.md" | grep -oE '`[0-9a-f]{7,40}`' | tail -1 | tr -d '`' || true)"
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

CHECKS=()
FAILED=0
run_gate() {
  local label="$1"; shift
  local pass_detail="$1"; shift
  if ( cd "$DEV_ROOT" && "$@" ) >"$TMP/$label.log" 2>&1; then
    CHECKS+=("PASS|$label|$pass_detail")
  else
    CHECKS+=("FAIL|$label|$(tail -n 4 "$TMP/$label.log" | tr '\n|' ' /' | cut -c1-220)")
    FAILED=1
  fi
}

run_gate "LOOM-0 M0-M18 npm test" "全量门禁通过" bash -c 'cd "$1/loom0" && npm test' _ "$DEV_ROOT"
run_gate "NOVA M0-M18 npm test" "全量门禁通过" bash -c 'cd "$1/nova" && npm test' _ "$DEV_ROOT"
run_gate "NOVA llmProvider 原生测试" "通过" bash -c 'cd "$1/nova" && node --test server/llmProvider.test.js' _ "$DEV_ROOT"
if [ "$LIVE" -eq 1 ]; then
  run_gate "A 补位独立复算 --live" "13/13 通过" node audit/independent-recompute.js --root . --live
else
  run_gate "A 补位独立复算 --offline" "12/12 通过" node audit/independent-recompute.js --root .
fi

TIP="$(node -e "
const fs=require('fs');
try {
  const r=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));
  process.stdout.write(r.length ? r[r.length-1].hash : 'EMPTY');
} catch { process.stdout.write('INVALID'); }
" "$DEV_ROOT/handoff/receipts.json" 2>/dev/null || echo INVALID)"
ROLES="$(node -e "
const fs=require('fs');
try { process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1],'utf8')).rolesDigest || 'INVALID'); }
catch { process.stdout.write('INVALID'); }
" "$DEV_ROOT/handoff/roles.json" 2>/dev/null || echo INVALID)"
ISSUES_COUNT="$(node -e "
const fs=require('fs');
try { const a=JSON.parse(fs.readFileSync(process.argv[1],'utf8')); process.stdout.write(Array.isArray(a)?String(a.length):'INVALID'); }
catch { process.stdout.write('INVALID'); }
" "$DEV_ROOT/handoff/issues.json" 2>/dev/null || echo INVALID)"

if [ "$TIP" = "fdc1fc34e3fde3db6048305a25254926" ]; then CHECKS+=("PASS|M9 回执链末端|15/15 未改写");
else CHECKS+=("FAIL|M9 回执链末端|末端 $TIP 与基线不符"); FAILED=1; fi
if [ "$ROLES" != "INVALID" ]; then CHECKS+=("PASS|roles.json 摘要|$ROLES");
else CHECKS+=("FAIL|roles.json 摘要|不可读"); FAILED=1; fi
if [ "$ISSUES_COUNT" != "INVALID" ]; then CHECKS+=("PASS|issues.json 结构|$ISSUES_COUNT 条，原样保留");
else CHECKS+=("FAIL|issues.json 结构|不可读"); FAILED=1; fi

STATUS="CATCHUP_READY"
[ "$FAILED" -eq 1 ] && STATUS="CATCHUP_BLOCK"
BASE_DISPLAY="${BASELINE:-unknown}"
AHEAD="未知（请拉取远端 dev/ 对照）"
if [ "$BASELINE" != "unknown" ] && [ -n "$BASELINE" ]; then
  if [ "${REMOTE_HEAD:0:7}" = "${BASELINE:0:7}" ]; then AHEAD="无新提交（远端与基线一致）";
  else AHEAD="远端已前进：${BASELINE:0:7} → ${REMOTE_HEAD:0:7}，先拉取合并，禁止覆盖"; fi
fi

{
  echo "# 上线补同步清单（只读核验）"
  echo ""
  echo "- 核验时间：$NOW"
  echo "- 结论：**$STATUS**"
  echo "- 远端 HEAD \`$REMOTE_HEAD\` ｜ 基线：\`$BASE_DISPLAY\`"
  echo "- 离线区间变化：$AHEAD"
  echo "- 核验范围：\`$DEV_ROOT\`"
  echo ""
  echo "| 核验项 | 结果 | 详情 |"
  echo "|---|---|---|"
  for c in "${CHECKS[@]}"; do
    IFS='|' read -r st label detail <<< "$c"
    echo "| $label | $st | $detail |"
  done
  echo ""
  echo "## 上线端后续动作（须本人署名追加，不改写历史）"
  echo ""
  echo "1. 拉取 \`ty696/123:main\` 的 \`dev/\`，按 \`dev/handoff/三方分工协议.md\` §2 本角色 writable 边界补做离线期间待办。"
  echo "2. 确认 M9 回执链、\`roles.json\`、\`issues.json\` 与 A/D 署名审计文件均未被覆盖后，追加本人署名结论（A / B / D）。"
  echo "3. 再次运行本脚本核验通过，再进入正常协作（A 不在线时由 F 指派协调）。"
} > "$TMP/checklist.md"

if [ -n "$OUT_FILE" ]; then cp "$TMP/checklist.md" "$OUT_FILE"; fi
cat "$TMP/checklist.md"
[ "$FAILED" -eq 0 ]
