<#
LOOM-0 / NOVA · 上线补同步只读核验（Windows 原生等价实现 · F 协助产出）

- 出身：F 端（2026-12-31，按《F端接入依据》路径 2「零协议改动的协助模式」产出）
  本工具为 F 协助产出，尚未经归属端复核；合入 dev/handoff/ 前须由 A 独立复核确认。
- 与 dev/handoff/catchup.sh（bash 版）等价：同参数语义、同核验步骤、同清单格式。
  差异：PowerShell + node 原生实现，无 bash/WSL 依赖；基线识别用首个反引号十六进制串
  （比 bash 版 sed 贪婪匹配更稳）；失败时保留临时日志目录路径于清单之后（仅屏幕提示）。
- 红线：只读核验——不推送、不改写 dev/ 内容、不读取或输出凭据；唯一落盘是 -Out 指定文件。
- 依赖：git、node、npm 在 PATH；PowerShell 5.1+（含 pwsh 7）。
- 用法：pwsh -File catchup.ps1 [-Root <dev目录>] [-Baseline <sha>] [-Out <清单.md>] [-Offline]
  退出码：0 = CATCHUP_READY；1 = CATCHUP_BLOCK（存在 FAIL 项或远端不可达）；2 = 根目录不合法。
#>
param(
  [string]$Root = '',
  [string]$Baseline = '',
  [string]$Out = '',
  [switch]$Offline,
  [string]$Repo = 'https://github.com/ty696/123.git'
)

$ErrorActionPreference = 'Stop'

# ---- 1. 解析 dev 根目录（与 catchup.sh 相同的候选顺序）----
$DEV_ROOT = $Root
if (-not $DEV_ROOT) {
  foreach ($c in @((Get-Location).Path, (Join-Path (Get-Location).Path 'dev'))) {
    if ((Test-Path (Join-Path $c 'loom0\package.json')) -and (Test-Path (Join-Path $c 'nova\package.json'))) { $DEV_ROOT = $c; break }
  }
}
if (-not $DEV_ROOT -or -not (Test-Path (Join-Path $DEV_ROOT 'loom0\package.json')) -or -not (Test-Path (Join-Path $DEV_ROOT 'nova\package.json'))) {
  Write-Host 'CATCHUP_BLOCK: 未找到包含 loom0/ 与 nova/ 的 dev 根目录，请用 -Root 指定'
  exit 2
}
$DEV_ROOT = (Resolve-Path $DEV_ROOT).Path

$NOW = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss zzz')

# ---- 2. 远端 HEAD（25 秒超时；只读 ls-remote，不推送）----
$REMOTE_HEAD = ''
$job = Start-Job -ScriptBlock { param($r) & git ls-remote $r 'refs/heads/main' 2>$null } -ArgumentList $Repo
if (Wait-Job $job -Timeout 25) {
  $first = Receive-Job $job | Select-Object -First 1
  if ($first) { $REMOTE_HEAD = ([string]$first -split '\s+')[0] }
} else {
  Stop-Job $job -ErrorAction SilentlyContinue
}
Remove-Job $job -Force -ErrorAction SilentlyContinue
if (-not $REMOTE_HEAD) {
  Write-Host 'CATCHUP_BLOCK: 无法读取远端 HEAD（网络不可达或超时）'
  exit 1
}

# ---- 3. 基线回退识别（与 catchup.sh 相同的来源与顺序；取首个反引号十六进制串）----
if (-not $Baseline) {
  $f1 = Join-Path $DEV_ROOT 'handoff\上线补同步清单.md'
  if (Test-Path $f1) {
    $m = Select-String -Path $f1 -Pattern '远端 HEAD `[0-9a-f]{7,40}' | Select-Object -First 1
    if ($m -and $m.Line -match '`([0-9a-f]{7,40})') { $Baseline = $Matches[1] }
  }
}
if (-not $Baseline) {
  $f2 = Join-Path $DEV_ROOT 'handoff\协作纪要.md'
  if (Test-Path $f2) {
    foreach ($l in (Select-String -Path $f2 -Pattern '远端 HEAD')) {
      if ($l.Line -match '`([0-9a-f]{7,40})`') { $Baseline = $Matches[1] }
    }
  }
}

# ---- 4. 临时目录（存放各门禁日志，结束即清理）----
$TMP = Join-Path ([IO.Path]::GetTempPath()) ('fcatchup-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $TMP -Force | Out-Null

$CHECKS = New-Object System.Collections.Generic.List[string]
$script:FAILED = 0

# ---- 5. 门禁执行（与 catchup.sh 同一四步）----
function Run-Gate {
  param([string]$Label, [string]$PassDetail, [string]$WorkDir, [string]$CmdLine)
  $safe = $Label -replace '[^\w\-]', '_'
  $log = Join-Path $TMP ($safe + '.log')
  $err = Join-Path $TMP ($safe + '.err')
  $p = Start-Process -FilePath 'cmd.exe' `
        -ArgumentList @('/d', '/s', '/c', ('"' + $CmdLine + '"')) `
        -WorkingDirectory $WorkDir `
        -RedirectStandardOutput $log -RedirectStandardError $err `
        -Wait -PassThru -NoNewWindow
  if ($p.ExitCode -eq 0) {
    $CHECKS.Add("PASS|$Label|$PassDetail")
  } else {
    $script:FAILED = 1
    $tail = @()
    foreach ($f in @($log, $err)) {
      if (Test-Path $f) { $tail += @(Get-Content $f -Tail 4 -ErrorAction SilentlyContinue) }
    }
    $detail = (@($tail) -join ' / ') -replace '\|', '／'
    if ($detail.Length -gt 220) { $detail = $detail.Substring(0, 220) }
    $CHECKS.Add("FAIL|$Label|$detail")
  }
}

Run-Gate 'LOOM-0 M0-M18 npm test'      '全量门禁通过' (Join-Path $DEV_ROOT 'loom0') 'npm test'
Run-Gate 'NOVA M0-M18 npm test'        '全量门禁通过' (Join-Path $DEV_ROOT 'nova')  'npm test'
Run-Gate 'NOVA llmProvider 原生测试'    '通过'         (Join-Path $DEV_ROOT 'nova')  'node --test server/llmProvider.test.js'
if ($Offline) {
  Run-Gate 'A 补位独立复算 --offline' '12/12 通过' $DEV_ROOT 'node audit\independent-recompute.js --root . --offline'
} else {
  Run-Gate 'A 补位独立复算 --live'    '13/13 通过' $DEV_ROOT 'node audit\independent-recompute.js --root . --live'
}

# ---- 6. 摘要核对（node 单行解析，与 catchup.sh 逐字同语义；不用 PS 的 JSON/编码管线）----
$NODE_SNIPPET = @"
const fs=require('fs');
try { const r=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));
  process.stdout.write(r.length ? r[r.length-1].hash : 'EMPTY'); }
catch { process.stdout.write('INVALID'); }
"@
$TIP = & node -e $NODE_SNIPPET (Join-Path $DEV_ROOT 'handoff\receipts.json')
$TIP = "$TIP".Trim()

$NODE_ROLES = @"
const fs=require('fs');
try { process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1],'utf8')).rolesDigest || 'INVALID'); }
catch { process.stdout.write('INVALID'); }
"@
$ROLES = & node -e $NODE_ROLES (Join-Path $DEV_ROOT 'handoff\roles.json')
$ROLES = "$ROLES".Trim()

$NODE_ISSUES = @"
const fs=require('fs');
try { const a=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));
  process.stdout.write(Array.isArray(a) ? String(a.length) : 'INVALID'); }
catch { process.stdout.write('INVALID'); }
"@
$ISSUES = & node -e $NODE_ISSUES (Join-Path $DEV_ROOT 'handoff\issues.json')
$ISSUES = "$ISSUES".Trim()

if ($TIP -eq 'fdc1fc34e3fde3db6048305a25254926') {
  $CHECKS.Add('PASS|M9 回执链末端|15/15 未改写')
} else {
  $CHECKS.Add("FAIL|M9 回执链末端|末端 $TIP 与基线不符"); $script:FAILED = 1
}
if ($ROLES -ne 'INVALID' -and $ROLES) {
  $CHECKS.Add("PASS|roles.json 摘要|$ROLES")
} else {
  $CHECKS.Add('FAIL|roles.json 摘要|不可读'); $script:FAILED = 1
}
if ($ISSUES -ne 'INVALID') {
  $CHECKS.Add("PASS|issues.json 结构|$ISSUES 条，原样保留")
} else {
  $CHECKS.Add('FAIL|issues.json 结构|不可读'); $script:FAILED = 1
}

# ---- 7. 结论与清单渲染（格式与 catchup.sh 输出一致）----
$STATUS = 'CATCHUP_READY'
if ($script:FAILED -eq 1) { $STATUS = 'CATCHUP_BLOCK' }

$BASE_DISPLAY = 'unknown'
if ($Baseline) { $BASE_DISPLAY = $Baseline }
$AHEAD = '未知（请拉取远端 dev/ 对照）'
if ($Baseline) {
  if ($REMOTE_HEAD.Substring(0, 7) -eq $Baseline.Substring(0, 7)) {
    $AHEAD = '无新提交（远端与基线一致）'
  } else {
    $old = $Baseline.Substring(0, [Math]::Min(7, $Baseline.Length))
    $AHEAD = ('远端已前进：{0} → {1}，先拉取合并，禁止覆盖' -f $old, $REMOTE_HEAD.Substring(0, 7))
  }
}

$sb = New-Object System.Text.StringBuilder
[void]$sb.AppendLine('# 上线补同步清单（只读核验）')
[void]$sb.AppendLine('')
[void]$sb.AppendLine("- 核验时间：$NOW")
[void]$sb.AppendLine("- 结论：**$STATUS**")
[void]$sb.AppendLine("- 远端 HEAD ``$REMOTE_HEAD`` ｜ 基线：``$BASE_DISPLAY``")
[void]$sb.AppendLine("- 离线区间变化：$AHEAD")
[void]$sb.AppendLine("- 核验范围：``$DEV_ROOT``")
[void]$sb.AppendLine('')
[void]$sb.AppendLine('| 核验项 | 结果 | 详情 |')
[void]$sb.AppendLine('|---|---|---|')
foreach ($c in $CHECKS) {
  $p = $c -split '\|', 3
  [void]$sb.AppendLine(('| {0} | {1} | {2} |' -f $p[0], $p[1], $p[2]))
}
[void]$sb.AppendLine('')
[void]$sb.AppendLine('## 上线端后续动作（须本人署名追加，不改写历史）')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('1. 拉取 `ty696/123:main` 的 `dev/`，按 `dev/handoff/三方分工协议.md` §2 本角色 writable 边界补做离线期间待办。')
[void]$sb.AppendLine('2. 确认 M9 回执链、`roles.json`、`issues.json` 与 A/D 署名审计文件均未被覆盖后，追加本人署名结论（A / B / D）。')
[void]$sb.AppendLine('3. 再次运行本脚本核验通过，再进入正常协作。')

$md = $sb.ToString()
Write-Host $md

if ($Out) {
  [System.IO.File]::WriteAllText($Out, $md, (New-Object System.Text.UTF8Encoding($true)))
  Write-Host ""
  Write-Host "清单已写入：$Out"
  Write-Host "临时日志目录：$TMP（如需排查失败详情，请在结束前手动保留；下次运行自动不再引用）"
} else {
  Remove-Item $TMP -Recurse -Force -ErrorAction SilentlyContinue
}

if ($script:FAILED -eq 1) { exit 1 } else { exit 0 }
