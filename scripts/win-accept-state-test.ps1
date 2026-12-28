#requires -Version 5.1
# 离线核对无副作用的产品映射。主脚本不执行，所有原件都是内存字符串，不能读取安装目录和用户登记。
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# 用明确的 UTF-8 解码读取指定源码，返回语法树。建包器需要新版 PowerShell，不能在此处加载运行。
function Read-ProductTree([string]$Name) {
    $text = [IO.File]::ReadAllText((Join-Path $PSScriptRoot $Name), [Text.Encoding]::UTF8)
    $tokens = $errors = $null
    $tree = [Management.Automation.Language.Parser]::ParseInput($text,[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw '脚本语法不符' }
    return $tree
}

# 只取固定目标的常量映射，不运行任何系统命令。拒绝映射中夹带调用，防止单测开始建包或读写宿主。
function Read-ProductMap($Tree, [string]$Variable) {
    $lines = @($Tree.EndBlock.Statements | Where-Object {
        $_ -is [Management.Automation.Language.AssignmentStatementAst] -and $_.Left.Extent.Text -ceq $Variable
    })
    if ($lines.Count -ne 1) { throw '未找到唯一目标声明' }
    $entry = $lines[0]
    if ($entry.Find({param($node) $node -is [Management.Automation.Language.CommandAst]},$true)) { throw '产品声明含命令' }
    # 只计算声明本身，后续主逻辑不会进入测试。验收必须使用与旧版不同的长短名及组件标记。
    $Accept = $true
    $Trial = $false
    . ([scriptblock]::Create($entry.Extent.Text))
    return Get-Variable -Name $Variable.Substring(8) -Scope Script -ValueOnly
}

# 替换唯一的原件读取点。传入路径只核对后缀，返回假清单专用流，不打开文件或安装器。
function Open-TrialOriginal([string]$Path) {
    if (!$Path.EndsWith('\p4-win-msi-accept-checked\静态核验.json')) { throw '验收归档目录错误' }
    return [IO.MemoryStream]::new([Text.Encoding]::UTF8.GetBytes($script:receipt))
}

$build = Read-ProductMap (Read-ProductTree 'win-msi-build.ps1') '$script:packageSpec'
$check = Read-ProductMap (Read-ProductTree 'win-msi-verify.ps1') '$script:expectedPackage'
$tree = Read-ProductTree 'win-installed-state.ps1'
# 只重用登记目标解析，禁止加载主流程、安装器查询或真实的文件读取函数。
$part = $tree.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and
    $node.Name -ceq 'Get-TrialProduct'},$false)
. ([scriptblock]::Create($part.Extent.Text))
$proof = @{root='LocalAppDataFolder/BandiW19Acceptance'; version='0.1.0'; files=119; verified=119; msiSha256=('b'*64)}
$script:receipt = @{校验=$proof} | ConvertTo-Json -Compress
$target = Get-TrialProduct 'C:\sample' $true
$old = Get-TrialProduct 'C:\sample' $false
# 对照各脚本独立声明的产品身份，动态件数必须属于本次归档，不能沿用旧实窗状态。
if ($check.Root -cne $proof.root -or $target.Components -ne 119 -or $old.Components -ne 104 -or
    $old.Name -cne 'Bandi W19 Trial' -or $target.Name -cne 'Bandi W19 Acceptance' -or
    $target.Feature -cne 'BandiAcceptance' -or $target.Registry -cne 'Software\Bandi\W19Acceptance\Components' -or
    $target.Original -cne 'C:\sample\release\Bandi-W19-Acceptance-0.1.0-bbbbbbbbbbbb\Bandi-W19-accept.msi') {
    throw '登记身份或归档目标不符'
}
foreach ($item in @($build,$check)) {
    if ($item.File -cne 'Bandi-W19-accept.msi' -or $item.Name -cne $target.Name -or $item.Feature -cne $target.Feature -or
        $item.Folder -cne 'BandiAcceptanceFolder' -or $item.Destination -cne 'BANDIA19|BandiW19Acceptance' -or
        $item.Registry -cne $target.Registry) { throw '建包、验包和登记用途不一致' }
}
# 只给登记查询函数一个内存替身，不加载系统安装器。检查本次功能名、用户范围及本地功能均被要求。
$lookup = $tree.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and
    $node.Name -ceq 'Read-TrialRegistration'},$false)
. ([scriptblock]::Create($lookup.Extent.Text))
$stub = [pscustomobject]@{ Name=$target.Name; Feature=$target.Feature; Scope='0'; Installed=5; Local=3 }
$stub | Add-Member ScriptMethod ProductState { param($Code) if ($Code -ceq 'sample') { return $this.Installed } }
$stub | Add-Member ScriptMethod FeatureState {
    param($Code,$Feature)
    if ($Code -ceq 'sample' -and $Feature -ceq $this.Feature) { return $this.Local }
}
# 只返回查验端使用的字段，拒绝无关身份或安装路径查询。
$stub | Add-Member ScriptMethod ProductInfo {
    param($Code,$Key)
    if ($Code -cne 'sample') { throw '虚构产品不符' }
    return @{ InstalledProductName=$this.Name; VersionString='0.1.0'; AssignmentType=$this.Scope }[$Key]
}
$registration = Read-TrialRegistration $stub 'sample' $target
if ($registration.product -cne $target.Name -or !$registration.perUser) { throw '虚构验收产品核对失败' }
foreach ($change in @(@{Scope='1'},@{Installed=1},@{Local=1},@{Name=$old.Name},@{Feature=$old.Feature})) {
    # 每次只改动一项，避免本轮来自另一项错误的拒绝掩盖其余分支。
    $other = $stub.PSObject.Copy()
    foreach ($key in $change.Keys) { $other.$key = $change[$key] }
    $denied = $false
    try { $null = Read-TrialRegistration $other 'sample' $target } catch { $denied = $true }
    if (!$denied) { throw '错误的用户或功能登记未拒绝' }
}
# 名称相同也不能把件数错误、非十六进制目录片段或旧版根带到登记查询。
foreach ($change in @(@{verified=104},@{msiSha256=('z'*64)},@{root='LocalAppDataFolder/BandiW19Trial'})) {
    $invalid = $proof.Clone()
    foreach ($key in $change.Keys) { $invalid[$key] = $change[$key] }
    $script:receipt = @{校验=$invalid} | ConvertTo-Json -Compress
    $denied = $false
    try { $null = Get-TrialProduct 'C:\sample' $true } catch { $denied = $true }
    if (!$denied) { throw '验收反例未拒绝' }
}
Write-Output 'ok'
