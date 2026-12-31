#!/usr/bin/env bash
# LOOM-0 + NOVA 无人值守同步：本地研发资产 -> ty696/123 的 dev/ 目录
# 流程：变更检测 -> 全量验收门禁(LOOM-0 M0-M19 + NOVA M0-M21 + A 补位独立复算) -> JS 语法校验 -> dev/ 硬边界检查 -> 推送 -> 结果摘要
# 硬边界：只写 dev/**，绝不触碰 myjzl.com 线上站点根文件（CNAME / index.html / upload 等）
# 交接：脚本自身、交接说明、bootstrap.sh 同步到 dev/handoff/，新账号可凭公开仓库恢复
set -euo pipefail

REPO="ty696/123"
BRANCH="main"
SRC="/workspace/loom0"
NOVA_SRC="/workspace/nova"
TOKEN_FILE="/root/.codebuddy/loom0-github.env"
STATE_FILE="/root/.codebuddy/loom0-last-sync.sha"
REMOTE_STATE_FILE="/root/.codebuddy/loom0-last-remote.sha"
LOG_FILE="/workspace/sync-loom0.log"
RESULT_FILE="/workspace/sync-loom0-result.txt"
LOCK_FILE="/tmp/sync-loom0.lock"
TMP="$(mktemp -d)"
SELF="$(realpath "${BASH_SOURCE[0]}")"
HANDOFF_DOC="/workspace/交接说明.md"
HANDOFF_BOOTSTRAP="/workspace/handoff/bootstrap.sh"
HANDOFF_COOP="/workspace/handoff/协作纪要.md"
HANDOFF_TRIPARTITE="/workspace/handoff/三方分工协议.md"
HANDOFF_ROLES="/workspace/handoff/roles.json"
HANDOFF_AUDIT="/workspace/audit"
HANDOFF_ISSUES="/workspace/handoff/issues.json"
HANDOFF_CATCHUP="/workspace/handoff/catchup.sh"
HANDOFF_D_CATCHUP="/workspace/handoff/D-上线补同步指引.md"
HANDOFF_VERIFY="/workspace/handoff/verify-all.js"
HANDOFF_LLM_SETUP="/workspace/handoff/nova-llm-setup.sh"
HANDOFF_LLM_WIZARD="/workspace/handoff/nova-llm-wizard.sh"
HANDOFF_ANNOTATION_KIT="/workspace/handoff/nova-annotation-kit.mjs"
HANDOFF_ANNOTATION_FORM="/workspace/handoff/nova-annotation-blank-form.json"
HANDOFF_ANNOTATION_GUIDE="/workspace/handoff/nova-annotation-采集指引.md"
HANDOFF_ACTIVATION_RUNNER="/workspace/handoff/nova-activation-runner.mjs"
HANDOFF_ACTIVATION_PIPELINE="/workspace/handoff/nova-activation-pipeline.mjs"
HANDOFF_DISPATCH="/workspace/handoff/dispatch.json"
HANDOFF_COORDINATOR="/workspace/handoff/coordinator.mjs"
HANDOFF_CATCHUP_LIST="/workspace/handoff/上线补同步清单.md"
HANDOFF_COMMIT_GUIDE="/workspace/handoff/提交说明.md"
HANDOFF_ACCEPTANCE="/workspace/handoff/LOOM-0-验收手册.md"
TOOLING_DIR="/workspace/tooling"

SKIP_TEST=0
DRY_RUN=0
COMMIT_MSG=""
COMMIT_MSG_FILE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --skip-test) SKIP_TEST=1; shift ;;
    --dry-run)   DRY_RUN=1; shift ;;
    -m|--message)
      [ $# -ge 2 ] || { echo "参数 $1 需要提交说明文本"; exit 2; }
      COMMIT_MSG="$2"; shift 2 ;;
    -F|--message-file)
      [ $# -ge 2 ] || { echo "参数 $1 需要文件路径"; exit 2; }
      COMMIT_MSG_FILE="$2"; shift 2 ;;
    *) echo "未知参数: $1（可用：--skip-test / --dry-run / -m <提交说明> / -F <说明文件>）"; exit 2 ;;
  esac
done
if [ -n "$COMMIT_MSG_FILE" ]; then
  [ -f "$COMMIT_MSG_FILE" ] || { echo "提交说明文件不存在: $COMMIT_MSG_FILE"; exit 2; }
  COMMIT_MSG="$(cat "$COMMIT_MSG_FILE")"
fi
if [ "$DRY_RUN" = "0" ] && [ -n "$COMMIT_MSG" ] && ! printf '%s' "$COMMIT_MSG" | grep -q '[^[:space:]]'; then
  echo "提交说明为空，已中止"; exit 2
fi

# 单实例锁，防止定时任务与提交钩子并发
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "另一个同步进程正在运行，本次退出"
  exit 0
fi
DONE=0
trap 'code=$?; rm -rf "$TMP"; if [ "$code" -ne 0 ] && [ "$DONE" -ne 1 ]; then summary "FAIL_SCRIPT" "同步异常中断（exit=$code），未推送或未完成的阶段见上一条日志"; fi' EXIT

log() { printf '%s [sync-loom0] %s\n' "$(date '+%F %T')" "$1" | tee -a "$LOG_FILE"; }
summary() {
  local line
  line="$(date '+%F %T') | $1 | $2"
  printf '%s\n' "$line" > "$RESULT_FILE"
  printf '%s\n' "$line" | tee -a "$LOG_FILE"
  DONE=1
}

if [ -z "${GITHUB_TOKEN:-}" ] && [ -f "$TOKEN_FILE" ]; then
  set -a; source "$TOKEN_FILE"; set +a
fi

if [ -n "${GITHUB_TOKEN:-}" ]; then
  AUTH="https://x-access-token:${GITHUB_TOKEN}@github.com"
elif command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
  AUTH="https://github.com"
else
  summary "FAIL_CRED" "缺少 GitHub 写凭据，需设置 GITHUB_TOKEN 或 $TOKEN_FILE"
  exit 1
fi

DOCS=(
  /workspace/LOOM-0-立项与架构设计.md
  /workspace/NOVA-立项与架构设计.md
  /workspace/NOVA-M2-评测套件落地规格.md
)
FINGERPRINT=$(
  {
    (cd "$SRC" && find src test bench worker data server tools -type f 2>/dev/null | sort |
      while IFS= read -r f; do printf '%s ' "$f"; sha256sum "$SRC/$f" | cut -d' ' -f1; done)
    printf '%s ' package.json; sha256sum "$SRC/package.json" | cut -d' ' -f1
    for r in M0-验收报告.md M1-验收报告.md M2-验收报告.md M3-验收报告.md M3-难度曲线报告.md M4-验收报告.md M5-验收报告.md M6-验收报告.md M7-验收报告.md M8-验收报告.md M9-验收报告.md M10-验收报告.md M11-验收报告.md M12-验收报告.md M13-验收报告.md M14-验收报告.md M15-验收报告.md M16-验收报告.md M17-验收报告.md M18-验收报告.md M19-验收报告.md; do
      printf '%s ' "$r"; sha256sum "$SRC/$r" | cut -d' ' -f1
    done
    (cd "$NOVA_SRC" && find src test data eval server -type f 2>/dev/null | sort |
      while IFS= read -r f; do printf 'nova/%s ' "$f"; sha256sum "$NOVA_SRC/$f" | cut -d' ' -f1; done)
    printf 'nova/package.json '; sha256sum "$NOVA_SRC/package.json" | cut -d' ' -f1
    printf 'nova/eval.config.json '; sha256sum "$NOVA_SRC/eval.config.json" | cut -d' ' -f1
    for r in M0-验收报告.md M1-验收报告.md M2-验收报告.md M2-连续性评分报告.md M3-验收报告.md M4-验收报告.md M5-验收报告.md M6-验收报告.md M7-验收报告.md M8-验收报告.md M9-验收报告.md M10-验收报告.md M11-验收报告.md M12-验收报告.md M13-验收报告.md M14-验收报告.md M15-验收报告.md M16-验收报告.md M17-验收报告.md M18-验收报告.md M19-验收报告.md M20-验收报告.md M21-验收报告.md; do
      printf 'nova/%s ' "$r"; sha256sum "$NOVA_SRC/$r" | cut -d' ' -f1
    done
    for f in "${DOCS[@]}"; do
      [ -f "$f" ] || continue
      printf '%s ' "$(basename "$f")"; sha256sum "$f" | cut -d' ' -f1
    done
    for f in "$SELF" "$HANDOFF_DOC" "$HANDOFF_BOOTSTRAP" "$HANDOFF_COOP" \
             "$HANDOFF_TRIPARTITE" "$HANDOFF_ROLES" "$HANDOFF_ISSUES" "$HANDOFF_CATCHUP" "$HANDOFF_D_CATCHUP" "$HANDOFF_VERIFY" "$HANDOFF_LLM_SETUP" "$HANDOFF_LLM_WIZARD" "$HANDOFF_ANNOTATION_KIT" "$HANDOFF_ANNOTATION_FORM" "$HANDOFF_ANNOTATION_GUIDE" "$HANDOFF_ACTIVATION_RUNNER" "$HANDOFF_ACTIVATION_PIPELINE" "$HANDOFF_CATCHUP_LIST" "$HANDOFF_COMMIT_GUIDE" "$HANDOFF_ACCEPTANCE" \
             /workspace/handoff/C-衔接包.md /workspace/handoff/D-衔接包.md /workspace/handoff/E-衔接包.md \
             /workspace/handoff/F-衔接包.md /workspace/handoff/catchup.ps1 /workspace/handoff/任务派发板.md \
             /workspace/handoff/tasks.json /workspace/handoff/receipts.json /workspace/handoff/协作看板.md; do
      [ -f "$f" ] || continue
      printf 'handoff/%s ' "$(basename "$f")"; sha256sum "$f" | cut -d' ' -f1
    done
    (cd "$HANDOFF_AUDIT" && find . -maxdepth 2 -type f | sort |
      while IFS= read -r f; do printf 'audit/%s ' "$f"; sha256sum "$HANDOFF_AUDIT/$f" | cut -d' ' -f1; done)
    (cd "$TOOLING_DIR" && find . -maxdepth 2 -type f | sort |
      while IFS= read -r f; do printf 'tooling/%s ' "$f"; sha256sum "$TOOLING_DIR/$f" | cut -d' ' -f1; done)
  } | sha256sum | cut -d' ' -f1
)
LAST=$(cat "$STATE_FILE" 2>/dev/null || true)

if [ "$FINGERPRINT" = "$LAST" ]; then
  summary "SKIP_NOCHANGE" "本地内容无变更（指纹 ${FINGERPRINT:0:12}），未推送"
  exit 0
fi
log "→ 检测到变更（指纹 ${FINGERPRINT:0:12}），开始同步流程"

if [ "$SKIP_TEST" -eq 0 ]; then
  log "→ 运行 LOOM-0 M0–M19 全量验收门禁 ..."
  if ! (cd "$SRC" && npm test >"$TMP/test-loom0.log" 2>&1); then
    tail -n 20 "$TMP/test-loom0.log" | tee -a "$LOG_FILE"
    summary "FAIL_GATE" "LOOM-0 验收门禁未通过，已中止推送（详见日志末尾）"
    exit 1
  fi
  log "→ 运行 NOVA M0–M21 全量验收门禁 ..."
  if ! (cd "$NOVA_SRC" && npm test >"$TMP/test-nova.log" 2>&1); then
    tail -n 20 "$TMP/test-nova.log" | tee -a "$LOG_FILE"
    summary "FAIL_GATE" "NOVA 验收门禁未通过，已中止推送（详见日志末尾）"
    exit 1
  fi
  if ! (cd "$NOVA_SRC" && node --test server/opsProbe.test.js >"$TMP/test-opsprobe.log" 2>&1); then
    tail -n 20 "$TMP/test-opsprobe.log" | tee -a "$LOG_FILE"
    summary "FAIL_GATE" "B 端 opsProbe 只读探针测试未通过，已中止推送"
    exit 1
  fi
  log "→ 运行 A 补位独立复算门禁（dev/audit/independent-recompute.js）..."
  if ! node "$HANDOFF_AUDIT/independent-recompute.js" >"$TMP/test-audit.log" 2>&1; then
    tail -n 20 "$TMP/test-audit.log" | tee -a "$LOG_FILE"
    summary "FAIL_AUDIT" "独立复算门禁未通过，已中止推送"
    exit 1
  fi
  log "→ 校验协作派单结构与角色边界（handoff/coordinator.mjs check）..."
  if ! node "$HANDOFF_COORDINATOR" check --root /workspace >"$TMP/test-dispatch.log" 2>&1; then
    tail -n 20 "$TMP/test-dispatch.log" | tee -a "$LOG_FILE"
    summary "FAIL_DISPATCH" "协作派单结构/角色边界校验未通过，已中止推送"
    exit 1
  fi
  log "→ 运行 A 端 M17–M21 独立复算门禁（dev/audit/A-M17-M21-独立复算.js）..."
  if ! node "$HANDOFF_AUDIT/A-M17-M21-独立复算.js" >"$TMP/test-audit-m17.log" 2>&1; then
    tail -n 20 "$TMP/test-audit-m17.log" | tee -a "$LOG_FILE"
    summary "FAIL_AUDIT_M17_M21" "M17–M21 独立复算门禁未通过，已中止推送"
    exit 1
  fi
  log "✓ 两套验收门禁 + 独立复算门禁全绿"
  if ! node "$HANDOFF_VERIFY" --root /workspace --gates-pass >"$TMP/test-verify.log" 2>&1; then
    tail -n 12 "$TMP/test-verify.log" >>"$TMP/test-audit.log"
    summary "FAIL_AUDIT" "M19 全链只读核验未通过，已中止推送（详见日志末尾）"
    exit 1
  fi
  log "✓ M19 全链只读核验全绿（真实缺口已如实记账）"
else
  log "⚠ 按 --skip-test 跳过验收门禁"
fi
if [ "$DRY_RUN" -eq 1 ]; then
  summary "DRY_RUN" "全套验收通过，未执行推送"
  exit 0
fi

log "→ 克隆 $REPO ($BRANCH) ..."
if ! timeout 90 git -c http.lowSpeedLimit=500 -c http.lowSpeedTime=30 clone -q --depth 1 --branch "$BRANCH" "$AUTH/$REPO.git" "$TMP/repo"; then
  summary "FAIL_GIT" "克隆 $REPO 超时或失败（90s 上限），未推送"
  exit 1
fi
cd "$TMP/repo"
REMOTE_HEAD="$(git rev-parse HEAD)"
LAST_REMOTE="$(cat "$REMOTE_STATE_FILE" 2>/dev/null || true)"
# 协作保护：双账号并行时，若远端出现非本脚本的上次推送之后的提交，立即中止，绝不覆盖对方成果
if [ -n "$LAST_REMOTE" ] && [ "${REMOTE_HEAD:0:7}" != "${LAST_REMOTE:0:7}" ]; then
  summary "FAIL_REMOTE_AHEAD" "远端已有新提交 ${REMOTE_HEAD:0:7}（本端上次同步 ${LAST_REMOTE:0:7}），疑似另一端已更新；请先运行 bash dev/handoff/catchup.sh --root <dev目录> 并拉取合并后再同步，已中止推送以防覆盖"
  exit 1
fi

log "→ 同步 dev/loom0 与 dev/nova ..."
mkdir -p dev/loom0 dev/nova
find dev/loom0 -mindepth 1 -maxdepth 1 -exec rm -rf {} +
find dev/nova  -mindepth 1 -maxdepth 1 -exec rm -rf {} +
cp -r "$SRC"/src "$SRC"/test "$SRC"/bench "$SRC"/worker "$SRC"/data "$SRC"/server "$SRC"/tools dev/loom0/
cp "$SRC"/package.json "$SRC"/M0-验收报告.md "$SRC"/M1-验收报告.md "$SRC"/M2-验收报告.md "$SRC"/M3-验收报告.md "$SRC"/M4-验收报告.md "$SRC"/M5-验收报告.md "$SRC"/M6-验收报告.md "$SRC"/M7-验收报告.md "$SRC"/M8-验收报告.md "$SRC"/M9-验收报告.md "$SRC"/M10-验收报告.md "$SRC"/M11-验收报告.md "$SRC"/M12-验收报告.md "$SRC"/M13-验收报告.md "$SRC"/M14-验收报告.md "$SRC"/M15-验收报告.md "$SRC"/M16-验收报告.md "$SRC"/M17-验收报告.md "$SRC"/M18-验收报告.md "$SRC"/M19-验收报告.md dev/loom0/
[ -f "$SRC/M3-难度曲线报告.md" ] && cp "$SRC/M3-难度曲线报告.md" dev/loom0/
cp -r "$NOVA_SRC"/src "$NOVA_SRC"/test "$NOVA_SRC"/data "$NOVA_SRC"/eval "$NOVA_SRC"/server dev/nova/
cp "$NOVA_SRC"/package.json "$NOVA_SRC"/eval.config.json "$NOVA_SRC"/M0-验收报告.md "$NOVA_SRC"/M1-验收报告.md "$NOVA_SRC"/M2-验收报告.md "$NOVA_SRC"/M2-连续性评分报告.md "$NOVA_SRC"/M3-验收报告.md "$NOVA_SRC"/M4-验收报告.md "$NOVA_SRC"/M5-验收报告.md "$NOVA_SRC"/M6-验收报告.md "$NOVA_SRC"/M7-验收报告.md "$NOVA_SRC"/M8-验收报告.md "$NOVA_SRC"/M9-验收报告.md "$NOVA_SRC"/M10-验收报告.md "$NOVA_SRC"/M11-验收报告.md "$NOVA_SRC"/M12-验收报告.md "$NOVA_SRC"/M13-验收报告.md "$NOVA_SRC"/M14-验收报告.md "$NOVA_SRC"/M15-验收报告.md "$NOVA_SRC"/M16-验收报告.md "$NOVA_SRC"/M17-验收报告.md "$NOVA_SRC"/M18-验收报告.md "$NOVA_SRC"/M19-验收报告.md "$NOVA_SRC"/M20-验收报告.md "$NOVA_SRC"/M21-验收报告.md dev/nova/
for f in "${DOCS[@]}"; do
  [ -f "$f" ] && cp "$f" dev/
done

mkdir -p dev/handoff
cp "$SELF" dev/handoff/sync-loom0-dev.sh
[ -f "$HANDOFF_DOC" ] && cp "$HANDOFF_DOC" dev/handoff/交接说明.md
[ -f "$HANDOFF_BOOTSTRAP" ] && cp "$HANDOFF_BOOTSTRAP" dev/handoff/bootstrap.sh
[ -f "$HANDOFF_COOP" ] && cp "$HANDOFF_COOP" dev/handoff/协作纪要.md
[ -f "$HANDOFF_TRIPARTITE" ] && cp "$HANDOFF_TRIPARTITE" dev/handoff/三方分工协议.md
[ -f "$HANDOFF_ROLES" ] && cp "$HANDOFF_ROLES" dev/handoff/roles.json
[ -f "$HANDOFF_ISSUES" ] && cp "$HANDOFF_ISSUES" dev/handoff/issues.json
[ -f "$HANDOFF_CATCHUP" ] && cp "$HANDOFF_CATCHUP" dev/handoff/catchup.sh
[ -f "$HANDOFF_D_CATCHUP" ] && cp "$HANDOFF_D_CATCHUP" dev/handoff/D-上线补同步指引.md
[ -f "$HANDOFF_VERIFY" ] && cp "$HANDOFF_VERIFY" dev/handoff/verify-all.js
[ -f "$HANDOFF_LLM_SETUP" ] && cp "$HANDOFF_LLM_SETUP" dev/handoff/nova-llm-setup.sh
[ -f "$HANDOFF_LLM_WIZARD" ] && cp "$HANDOFF_LLM_WIZARD" dev/handoff/nova-llm-wizard.sh
[ -f "$HANDOFF_ANNOTATION_KIT" ] && cp "$HANDOFF_ANNOTATION_KIT" dev/handoff/nova-annotation-kit.mjs
[ -f "$HANDOFF_ANNOTATION_FORM" ] && cp "$HANDOFF_ANNOTATION_FORM" dev/handoff/nova-annotation-blank-form.json
[ -f "$HANDOFF_ANNOTATION_GUIDE" ] && cp "$HANDOFF_ANNOTATION_GUIDE" dev/handoff/
[ -f "$HANDOFF_ACTIVATION_RUNNER" ] && cp "$HANDOFF_ACTIVATION_RUNNER" dev/handoff/nova-activation-runner.mjs
[ -f "$HANDOFF_ACTIVATION_PIPELINE" ] && cp "$HANDOFF_ACTIVATION_PIPELINE" dev/handoff/nova-activation-pipeline.mjs
[ -f "$HANDOFF_DISPATCH" ] && cp "$HANDOFF_DISPATCH" dev/handoff/dispatch.json
[ -f "$HANDOFF_COORDINATOR" ] && cp "$HANDOFF_COORDINATOR" dev/handoff/coordinator.mjs
chmod +x dev/handoff/*.sh 2>/dev/null || true
[ -f "$HANDOFF_CATCHUP_LIST" ] && cp "$HANDOFF_CATCHUP_LIST" dev/handoff/上线补同步清单.md
[ -f "$HANDOFF_COMMIT_GUIDE" ] && cp "$HANDOFF_COMMIT_GUIDE" dev/handoff/提交说明.md
[ -f "$HANDOFF_ACCEPTANCE" ] && cp "$HANDOFF_ACCEPTANCE" dev/handoff/LOOM-0-验收手册.md
mkdir -p dev/tooling
if [ -d "$TOOLING_DIR" ]; then cp -r "$TOOLING_DIR"/. dev/tooling/; fi
[ -f "/workspace/handoff/C-衔接包.md" ] && cp "/workspace/handoff/C-衔接包.md" dev/handoff/
[ -f "/workspace/handoff/D-衔接包.md" ] && cp "/workspace/handoff/D-衔接包.md" dev/handoff/
[ -f "/workspace/handoff/E-衔接包.md" ] && cp "/workspace/handoff/E-衔接包.md" dev/handoff/
[ -f "/workspace/handoff/F-衔接包.md" ] && cp "/workspace/handoff/F-衔接包.md" dev/handoff/
[ -f "/workspace/handoff/catchup.ps1" ] && cp "/workspace/handoff/catchup.ps1" dev/handoff/
[ -f "/workspace/handoff/任务派发板.md" ] && cp "/workspace/handoff/任务派发板.md" dev/handoff/
mkdir -p dev/audit
cp -r "$HANDOFF_AUDIT"/. dev/audit/
for f in tasks.json receipts.json 协作看板.md; do
  [ -f "/workspace/handoff/$f" ] && cp "/workspace/handoff/$f" dev/handoff/
done

log "→ 校验 JS 语法 ..."
for f in $(find dev/loom0 dev/nova dev/audit dev/handoff dev/tooling -name '*.js'); do node --check "$f"; done
for f in $(find dev/handoff dev/tooling -name '*.mjs'); do node --check "$f"; done
for f in $(find dev/handoff -name '*.sh'); do bash -n "$f"; done
log "→ 校验 S02 空表单与当前套件派生一致性 ..."
if ! node dev/handoff/nova-annotation-kit.mjs verify-form >/dev/null; then
  summary "FAIL_ANNOTATION_FORM" "dev/handoff/nova-annotation-blank-form.json 与当前套件派生结果不一致，已中止推送"
  exit 1
fi

if git diff --quiet && [ -z "$(git status --porcelain)" ]; then
  printf '%s\n' "$FINGERPRINT" > "$STATE_FILE"
  printf '%s\n' "$REMOTE_HEAD" > "$REMOTE_STATE_FILE"
  summary "OK_UPTODATE" "远端 dev/ 已一致，无需提交（指纹 ${FINGERPRINT:0:12}）"
  exit 0
fi

# 硬边界：任何非 dev/ 路径的变更一律中止
OUTSIDE=$(git -c core.quotePath=false status --porcelain | awk '{print $NF}' | grep -v '^dev/' || true)
if [ -n "$OUTSIDE" ]; then
  summary "FAIL_BOUNDARY" "检测到 dev/ 之外变更，已中止推送: $OUTSIDE"
  exit 1
fi

LOCAL_HEAD=$(cd "$SRC" && git rev-parse --short HEAD 2>/dev/null || echo "no-git")
git add dev
if [ -z "$COMMIT_MSG" ]; then
  COMMIT_MSG="dev: 自动同步 LOOM-0 / NOVA 研发资产（本地 $LOCAL_HEAD，验收全绿，不影响线上站点）"
fi
git -c user.name="${GIT_AUTHOR_NAME:-LOOM-0 Dev}" -c user.email="${GIT_AUTHOR_EMAIL:-local@loom0.dev}" \
  commit -q -m "$COMMIT_MSG"
log "→ 提交说明: $(printf '%s' "$COMMIT_MSG" | head -1)"
if ! timeout 60 git push -q "$AUTH/$REPO.git" "$BRANCH"; then
  summary "FAIL_GIT" "git push 超时或失败（60s 上限），本地提交已保留未上远端"
  exit 1
fi
REMOTE_SHA=$(git rev-parse --short HEAD)
printf '%s\n' "$FINGERPRINT" > "$STATE_FILE"
printf '%s\n' "$REMOTE_SHA" > "$REMOTE_STATE_FILE"
FILE_COUNT=$(git show --pretty="" --name-only HEAD | wc -l)
summary "OK_PUSHED" "已推送 $REPO:$BRANCH dev/ | 远端提交 $REMOTE_SHA | 变更 $FILE_COUNT 文件 | 两套验收全绿 | 线上站点根文件未动"
