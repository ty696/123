#!/usr/bin/env bash
# 新账号/新沙箱恢复脚本：从公开仓库 ty696/123 的 dev/ 恢复 LOOM-0 + NOVA 工程与自动同步链路
# 用法：bash bootstrap.sh
# 安全：若 /workspace/loom0 或 /workspace/nova 已存在则中止，绝不覆盖现有工作区
set -euo pipefail

REPO="${REPO:-https://github.com/ty696/123.git}"
WORK="/workspace"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

if [ -e "$WORK/loom0" ] || [ -e "$WORK/nova" ]; then
  echo "检测到 $WORK/loom0 或 $WORK/nova 已存在，为避免覆盖已中止。" >&2
  echo "如确认要重建，请先自行备份并移走这两个目录后重跑。" >&2
  exit 1
fi

echo "→ 克隆 $REPO ..."
timeout 120 git clone -q --depth 1 --branch main "$REPO" "$TMP/123"

for p in loom0 nova; do
  if [ ! -d "$TMP/123/dev/$p" ]; then
    echo "远端缺少 dev/$p，仓库状态异常，已中止。" >&2
    exit 1
  fi
done

echo "→ 恢复工程与文档 ..."
mkdir -p "$WORK"
cp -r "$TMP/123/dev/loom0" "$WORK/loom0"
cp -r "$TMP/123/dev/nova" "$WORK/nova"
cp "$TMP/123/dev/handoff/sync-loom0-dev.sh" "$WORK/sync-loom0-dev.sh"
chmod +x "$WORK/sync-loom0-dev.sh"
cp "$TMP/123/dev/handoff/交接说明.md" "$WORK/交接说明.md"
for f in "LOOM-0-立项与架构设计.md" "NOVA-立项与架构设计.md" "NOVA-M2-评测套件落地规格.md"; do
  [ -f "$TMP/123/dev/$f" ] && cp "$TMP/123/dev/$f" "$WORK/$f"
done

echo "→ 初始化本地仓库与提交后自动同步钩子 ..."
for p in loom0 nova; do
  (
    cd "$WORK/$p"
    git init -q
    git config user.email "local@$p.dev"
    git config user.name "$p Dev"
    cat > .git/hooks/post-commit <<'EOF'
#!/usr/bin/env bash
/workspace/sync-loom0-dev.sh >/dev/null 2>&1 || true
EOF
    chmod +x .git/hooks/post-commit
    git add -A
    git commit -q -m "bootstrap: 从 ty696/123 dev/ 恢复"
  )
done

echo "→ 检查凭据文件 ..."
mkdir -p /root/.codebuddy
if [ ! -f /root/.codebuddy/loom0-github.env ]; then
  cat > /root/.codebuddy/loom0-github.env <<'EOF'
# 填入 GitHub PAT（需 ty696/123 的写权限，fine-grained: Contents Read and write）
GITHUB_TOKEN=
EOF
  chmod 600 /root/.codebuddy/loom0-github.env
  echo "⚠ 已生成 /root/.codebuddy/loom0-github.env（权限 600），请填入 GITHUB_TOKEN 后再执行同步。"
else
  chmod 600 /root/.codebuddy/loom0-github.env
  echo "✓ 凭据文件已存在。"
fi

echo "→ 恢复完成。请执行验收："
echo "   cd $WORK/loom0 && npm test"
echo "   cd $WORK/nova  && npm test"
echo "   $WORK/sync-loom0-dev.sh --dry-run"
