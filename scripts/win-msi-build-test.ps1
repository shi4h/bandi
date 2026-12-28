#requires -Version 7.4
# 仅在本进程全新临时目录构造不可执行的文字样本和 MSI 数据库。验证器只按只读方式展开内嵌 CAB。
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$builder = Join-Path $PSScriptRoot 'win-msi-build.ps1'
$verifier = Join-Path $PSScriptRoot 'win-msi-verify.ps1'

# 每个案例都直接在临时根新建目录。只由本测试的布尔开关选择固定文件名和预期落点，不复用现有文件。
function New-BandiTrialStage([bool]$WindowTrial) {
    $base = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())
    $root = New-Item -ItemType Directory -Path (Join-Path $base ('bandi-msi-' + [guid]::NewGuid().ToString('N').Substring(0,6)))
    $name = if ($WindowTrial) { 'Bandi-W19-trial.msi' } else { 'Bandi-W19-preview.msi' }
    $target = if ($WindowTrial) { 'LocalAppDataFolder/BandiW19Trial' } else { 'LocalAppDataFolder/BandiW19Preview' }
    # 允许回收的文件仅含当前模式自身的输出。混合目录反例会在成功新建副本后单独登记第二个名称。
    return @{Path=$root.FullName; Base=$base; Created=$root.CreationTimeUtc.Ticks; WindowTrial=$WindowTrial
        List=(Join-Path $root.FullName 'manifest.json'); Work=(Join-Path $root.FullName 'msi-work')
        Product=(Join-Path $root.FullName $name); Outputs=@($name); Target=$target
        Names=@('Bandi.exe','LICENSE','licenses/@xterm-addon-fit.txt','licenses/zod.txt')}
}

# 清单和虚构原件均只允许新建。若同名位置已被占用，不能覆盖未知文件继续测试。
function Write-BandiTrialText([string]$Path, [string]$Text) {
    $stream = [IO.File]::Open($Path,[IO.FileMode]::CreateNew)
    try { $stream.Write([Text.Encoding]::UTF8.GetBytes($Text)) } finally { $stream.Dispose() }
}

# 仅在当前试验目录写入虚构文字，生成顺序确定且可覆盖许可证子目录的清单。
function New-BandiTrialManifest($Trial) {
    $bin = Join-Path $Trial.Path 'Bandi'
    $null = New-Item -ItemType Directory -Path $bin
    $null = New-Item -ItemType Directory -Path (Join-Path $bin 'licenses')
    $files = foreach ($name in $Trial.Names) {
        $path = Join-Path $bin $name
        Write-BandiTrialText $path ('虚构文件 ' + $name)
        # 摘要从实际文字文件计算，避免按测试数据推算长度而漏掉中文多字节。
        $hash = (Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant()
        [ordered]@{path=$name; size=(Get-Item -LiteralPath $path).Length; sha256=$hash}
    }
    return ([ordered]@{version='0.1.0'; files=$files} | ConvertTo-Json -Depth 4 -Compress)
}

# 逐例使用本轮新清单。必须在指定输入检查点被拒绝，不能把缺工具或 COM 失败当作拦截有效。
function Test-BandiTrialInputs($Trial, [string]$Valid) {
    $first = ($Valid | ConvertFrom-Json).files[0]
    $cases = @(
        @('"version":','"version":"0.1.0","version":','版本或数量'),
        @('0.1.0','0.2.0','版本或数量'),
        @('Bandi.exe','../Bandi.exe','文件名'),
        @('Bandi.exe','Bandi.exe:flow','文件名'),
        @('Bandi.exe','F000001','文件名'),
        @('Bandi.exe','CON.exe','文件名'),
        @('licenses/@xterm','Licenses/@xterm','目录大小写'),
        @('LICENSE','Bandi.exe','重复或顺序'),
        @('LICENSE','BANDI.EXE','重复或顺序'),
        @('LICENSE','A','重复或顺序'),
        @('Bandi.exe','A.exe','首项必须'),
        @(('"size":'+$first.size),'"size":1','大小已变化'),
        @($first.sha256,('a'*64),'摘要不一致'),
        @(('"size":'+$first.size),'"size":"1"','GetInt64')
    )
    foreach ($case in $cases) {
        $json = $Valid.Replace($case[0],$case[1])
        if ($json.Equals($Valid)) { throw ('反例未改变清单，期望覆盖“' + $case[2] + '”。') }
        Write-BandiTrialText $Trial.List $json
        # 输入错误必须在组柜前失败，不能留下可误用的中间件或伪成品。
        $message = ''
        try { & $builder -Stage $Trial.Path -Trial:($Trial.WindowTrial) } catch { $message = $_.Exception.Message }
        if (!$message.Contains($case[2]) -or [IO.Directory]::Exists($Trial.Work) -or [IO.File]::Exists($Trial.Product)) {
            throw ('未在预定步骤拒绝清单，期望包含“' + $case[2] + '”。')
        }
        # 每次只撤下本例亲自写入、且文本未被构造器改写的普通清单。
        $info = Get-Item -LiteralPath $Trial.List -Force
        if ($info.LinkType -or !$json.Equals([IO.File]::ReadAllText($Trial.List))) { throw '反例清单变化。' }
        Remove-Item -LiteralPath $Trial.List
    }
    return $cases.Count
}

# 以指定模式独立读取本案新建的合成包。反例须在确切阶段被拒，正例只返回该模式已核实的回执。
function Invoke-BandiTrialCheck($Trial, [bool]$WindowTrial, [string]$Failure='') {
    $options = @('-NoProfile','-NonInteractive','-File',$verifier,'-Stage',$Trial.Path)
    if ($WindowTrial) { $options += '-Trial' }
    $answer = & (Join-Path $PSHOME 'pwsh.exe') @options 2>&1
    if ($Failure) {
        # 不能用脚本参数错误、找不到工具等无关故障冒充模式隔离通过。
        if ($LASTEXITCODE -ne 1 -or [string]$answer -cne "Windows 测试包静态核验失败（$Failure）") {
            throw "未在预定阶段拒绝模式混用（$Failure）。"
        }
        return
    }
    if ($LASTEXITCODE -ne 0) { throw '合成包未通过独立静态检查。' }
    $proof = $answer | ConvertFrom-Json
    # 真实落点直接来自静态核对结果，不凭文件名推测。两类包的表、动作和成员数必须相同。
    if (!$proof.ok -or $proof.tables -ne 11 -or $proof.actions -ne 16 -or $proof.customActions -ne 0 -or
        $proof.root -cne $Trial.Target -or $proof.verified -ne $Trial.Names.Count) { throw '独立核对范围不完整。' }
    return $proof
}

# 故意把本轮合成包复制成另一模式的名称，须按产品身份拒绝。混放两种名称时应在读包前拒绝。
function Test-BandiTrialMismatch($Trial) {
    $other = New-BandiTrialStage (!$Trial.WindowTrial)
    try {
        [IO.File]::Copy($Trial.List,$other.List)
        [IO.File]::Copy($Trial.Product,$other.Product)
        Invoke-BandiTrialCheck $other $other.WindowTrial '产品与安装范围'
        # 混合根中同时存在正确包和改名副本，验包器不应自行挑选其中一份。
        $name = [IO.Path]::GetFileName($Trial.Product)
        [IO.File]::Copy($Trial.Product,(Join-Path $other.Path $name))
        $other.Outputs += $name
        Invoke-BandiTrialCheck $other $Trial.WindowTrial '清单与测试包'
    } finally { Clear-BandiTrial $other }
}

# 每种模式只在独立临时根构造一次。再次构造同类或另一类包都不得复用该位置、改写成品。
function Test-BandiTrialPackage($Trial, [string]$Valid) {
    Write-BandiTrialText $Trial.List $Valid
    $temp, $tmp = $env:TEMP, $env:TMP
    if ($Trial.WindowTrial) { & $builder -Stage $Trial.Path -Trial } else { & $builder -Stage $Trial.Path }
    if ($env:TEMP -cne $temp -or $env:TMP -cne $tmp) { throw '未归还调用进程的临时目录。' }
    # 先核实正常回执，缺另一模式的文件也绝不回退使用当前包。
    $proof = Invoke-BandiTrialCheck $Trial $Trial.WindowTrial
    Invoke-BandiTrialCheck $Trial (!$Trial.WindowTrial) '清单与测试包'
    foreach ($mode in @($false,$true)) {
        $message = ''
        try { & $builder -Stage $Trial.Path -Trial:$mode } catch { $message = $_.Exception.Message }
        if ($message -cne '本轮构建区不是全新目录。' -or (Get-FileHash -LiteralPath $Trial.Product).Hash -ne $proof.msiSha256) {
            throw '同名输出或跨模式保护失效。'
        }
    }
    Test-BandiTrialMismatch $Trial
}

# 不接收外部清理目标。仅按已创建的固定目录和文件逐层核对，发现链接、未知项或根变化一律保留现场。
function Clear-BandiTrial($Trial) {
    $root = Get-Item -LiteralPath $Trial.Path -Force
    if ($root.LinkType -or $root.CreationTimeUtc.Ticks -ne $Trial.Created -or $root.FullName -cne $Trial.Path -or
        $root.Parent.FullName -cne $Trial.Base -or $root.Name -cnotmatch '^bandi-msi-[0-9a-f]{6}\z') { throw '合成根变化。' }
    $layout = [ordered]@{''=(@('Bandi','manifest.json','msi-work') + $Trial.Outputs)
        'Bandi'=@('Bandi.exe','LICENSE','licenses'); 'Bandi\licenses'=@('@xterm-addon-fit.txt','zod.txt')
        'msi-work'=@('payload.ddf','payload.inf','payload.rpt','Bandi.cab','package.msi')}
    $files = [Collections.Generic.List[string]]::new()
    $dirs = [Collections.Generic.List[string]]::new()
    foreach ($part in $layout.Keys) {
        $dir = Join-Path $Trial.Path $part
        if (![IO.Directory]::Exists($dir)) { continue }
        $dirs.Add($dir)
        # 上级已检查过每个子目录。只沿本案已知层次取下一级，避免递归进入其他位置。
        foreach ($item in (Get-ChildItem -LiteralPath $dir -Force)) {
            $name = [IO.Path]::GetRelativePath($Trial.Path,$item.FullName)
            if ($item.LinkType -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
                $item.Name -cnotin $layout[$part] -or $item.PSIsContainer -ne $layout.Contains($name)) { throw '出现非本案内容。' }
            if (!$item.PSIsContainer) { $files.Add($item.FullName) }
        }
    }
    # 只删除本轮逐项核对通过的普通文件和已空目录，不使用递归清理。
    foreach ($file in $files) { Remove-Item -LiteralPath $file }
    $dirs.Reverse()
    foreach ($dir in $dirs) { [IO.Directory]::Delete($dir,$false) }
}

# 两类包各自从新建根开始，执行相同拒绝样本。任何一例失败都不继续发布通过信息。
foreach ($mode in @($false,$true)) {
    $trial = New-BandiTrialStage $mode
    try {
        $valid = New-BandiTrialManifest $trial
        $rejected = Test-BandiTrialInputs $trial $valid
        Test-BandiTrialPackage $trial $valid
    } finally { Clear-BandiTrial $trial }
}
Write-Output "普通预览和独立实窗各拒绝 $rejected 类异常清单、重复构造与模式混用，各四件虚构文字均通过独立静态核对。"
