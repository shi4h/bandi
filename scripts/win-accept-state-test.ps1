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

# 只按语法树 Tree、变量名和单项用途 ProductMode 取常量规格。禁止加载构建主体或在声明中执行命令。
function Read-ProductMap($Tree, [string]$Variable, [string]$ProductMode='-Accept') {
    $lines = @($Tree.EndBlock.Statements | Where-Object {
        $_ -is [Management.Automation.Language.AssignmentStatementAst] -and $_.Left.Extent.Text -ceq $Variable
    })
    if ($lines.Count -ne 1) { throw '未找到唯一目标声明' }
    $entry = $lines[0]
    if ($entry.Find({param($node) $node -is [Management.Automation.Language.CommandAst]},$true)) { throw '产品声明含命令' }
    # 仅对指定用途计算赋值语句，将结果交给独立预期再次核对，不运行安装器或主流程。
    . ([scriptblock]::Create($entry.Extent.Text))
    return Get-Variable -Name $Variable.Substring(8) -Scope Script -ValueOnly
}

# 替换唯一的原件读取点。传入路径只核对后缀，返回假清单专用流，不打开文件或安装器。
function Open-TrialOriginal([string]$Path) {
    if (!$Path.EndsWith($script:expectedReceipt)) { throw '验收归档目录错误' }
    return [IO.MemoryStream]::new([Text.Encoding]::UTF8.GetBytes($script:receipt))
}

$script:expectedReceipt = '\p4-win-msi-accept-checked\静态核验.json'
$build = Read-ProductMap (Read-ProductTree 'win-msi-build.ps1') '$script:packageSpec'
$check = Read-ProductMap (Read-ProductTree 'win-msi-verify.ps1') '$script:expectedPackage'
$tree = Read-ProductTree 'win-installed-state.ps1'
# 只重用登记目标解析，禁止加载主流程、安装器查询或真实的文件读取函数。
$part = $tree.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and
    $node.Name -ceq 'Get-TrialProduct'},$false)
. ([scriptblock]::Create($part.Extent.Text))
$proof = @{root='LocalAppDataFolder/BandiW19Acceptance'; version='0.1.0'; files=119; verified=119; msiSha256=('b'*64)}
$script:receipt = @{校验=$proof} | ConvertTo-Json -Compress
$target = Get-TrialProduct 'C:\sample' 'Accept'
$old = Get-TrialProduct 'C:\sample' 'Trial'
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
    try { $null = Get-TrialProduct 'C:\sample' 'Accept' } catch { $denied = 'Accept' }
    if (!$denied) { throw '验收反例未拒绝' }
}
# 用独立的虚构摘要和清单计数查 W20。两版同为 0.1.0，错误用途必须在触及安装器之前被阻止。
$script:expectedReceipt = '\p4-w20-msi-checked\静态核验.json'
$script:receipt = @{校验=$proof} | ConvertTo-Json -Compress
$denied = $false
try { $null = Get-TrialProduct 'C:\sample' 'Candidate' } catch { $denied = 'Accept' }
if (!$denied) { throw 'W20 沿用 W19 目录' }
$proof.root='LocalAppDataFolder/BandiW20Candidate'
$proof.verified=107
$proof.files=107
$proof.msiSha256='c'*64
$script:receipt = @{校验=$proof} | ConvertTo-Json -Compress
$candidateProduct = Get-TrialProduct 'C:\sample' 'Candidate'
$build = Read-ProductMap (Read-ProductTree 'win-msi-build.ps1') '$script:packageSpec' '-Candidate'
$check = Read-ProductMap (Read-ProductTree 'win-msi-verify.ps1') '$script:expectedPackage' '-Candidate'
# 产品目录、安装功能和组件登记都不能借用 W19。脚本只读取刚刚构造的内存流。
if ($check.Root -cne $proof.root -or $candidateProduct.Components -ne 107 -or
    $candidateProduct.Name -cne 'Bandi W20 Candidate' -or $candidateProduct.Feature -cne 'BandiCandidate' -or
    $candidateProduct.Registry -cne 'Software\Bandi\W20Candidate\Components' -or
    $candidateProduct.Original -cne 'C:\sample\release\Bandi-W20-Candidate-0.1.0-cccccccccccc\Bandi-W20-candidate.msi') {
    throw 'W20 归档不符'
}
foreach ($item in @($build,$check)) {
    if ($item.File -cne 'Bandi-W20-candidate.msi' -or $item.Name -cne $candidateProduct.Name -or
        $item.Folder -cne 'BandiCandidateFolder' -or $item.Destination -cne 'BANDIC20|BandiW20Candidate' -or
        $item.Registry -cne $candidateProduct.Registry -or $item.Feature -cne $candidateProduct.Feature) {
        throw 'W20 三处登记不一致'
    }
}
# 用首包伪造第二包的记录应失败。再独立核对打包、复验和实装三处长短名与登记。
$script:expectedReceipt = '\p4-w20-r2-msi-checked\静态核验.json'
$denied = $false
try { $null = Get-TrialProduct 'C:\sample' 'Candidate2' } catch { $denied = 'Accept' }
if (!$denied) { throw '修复候选沿用首包目录' }
$proof.root='LocalAppDataFolder/BandiW20Candidate2'
$proof.msiSha256='d'*64
$script:receipt = @{校验=$proof} | ConvertTo-Json -Compress
$repair = Get-TrialProduct 'C:\sample' 'Candidate2'
$build = Read-ProductMap (Read-ProductTree 'win-msi-build.ps1') '$script:packageSpec' '-Candidate2'
$check = Read-ProductMap (Read-ProductTree 'win-msi-verify.ps1') '$script:expectedPackage' '-Candidate2'
if ($check.Root -cne $proof.root -or $repair.Components -ne 107 -or $repair.Name -cne 'Bandi W20 Candidate 2' -or
    $repair.Feature -cne 'BandiCandidate2' -or $repair.Registry -cne 'Software\Bandi\W20Candidate2\Components' -or
    $repair.Original -cne 'C:\sample\release\Bandi-W20-R2-0.1.0-dddddddddddd\Bandi-W20-r2.msi') {
    throw '修复候选归档不符'
}
foreach ($item in @($build,$check)) {
    if ($item.File -cne 'Bandi-W20-r2.msi' -or $item.Name -cne $repair.Name -or
        $item.Folder -cne 'BandiCandidate2Folder' -or $item.Destination -cne 'BANDIR20|BandiW20Candidate2' -or
        $item.Registry -cne $repair.Registry -or $item.Feature -cne $repair.Feature) {
        throw '修复候选三处登记不一致'
    }
}
# 第三候选不接受第二包同版回执，混合角色也不能借第三包位置查询。
$script:expectedReceipt = '\p4-w20-r3-msi-checked\静态核验.json'
$denied = $false
try { $null = Get-TrialProduct 'C:\sample' 'Candidate3' } catch { $denied = 'Accept' }
if (!$denied) { throw '第三候选沿用第二包目录' }
$proof.root='LocalAppDataFolder/BandiW20Candidate3'
$proof.msiSha256='e'*64
$script:receipt = @{校验=$proof} | ConvertTo-Json -Compress
$denied = $false
try { $null = Get-TrialProduct 'C:\sample' 'Candidate2' 'Candidate3' } catch { $denied = 'Accept' }
if (!$denied) { throw '第三候选混用旧包角色' }
# 三份独立映射必须绑定各自原件。既有候选无升级号，不能因新产品需要而改变旧包规则。
$third = Get-TrialProduct 'C:\sample' 'Candidate3'
$build = Read-ProductMap (Read-ProductTree 'win-msi-build.ps1') '$script:packageSpec' '-Candidate3'
$check = Read-ProductMap (Read-ProductTree 'win-msi-verify.ps1') '$script:expectedPackage' '-Candidate3'
if ($check.Root -cne $proof.root -or $third.Components -ne 107 -or $third.Name -cne 'Bandi W20 Candidate 3' -or
    $third.Feature -cne 'BandiCandidate3' -or $third.Registry -cne 'Software\Bandi\W20Candidate3\Components' -or
    $third.UpgradeCode -cne '{6EBB5869-339B-44AE-B5F2-24092A88C7B2}' -or
    $third.Original -cne 'C:\sample\release\Bandi-W20-R3-0.1.0-eeeeeeeeeeee\Bandi-W20-r3.msi') {
    throw '第三候选归档不符'
}
foreach ($item in @($build,$check)) {
    if ($item.File -cne 'Bandi-W20-r3.msi' -or $item.Name -cne $third.Name -or $item.UpgradeCode -cne $third.UpgradeCode -or
        $item.Folder -cne 'BandiCandidate3Folder' -or $item.Destination -cne 'BANDIR30|BandiW20Candidate3' -or
        $item.Registry -cne $third.Registry -or $item.Feature -cne $third.Feature) {
        throw '第三候选三处登记不一致'
    }
}
# 第四包不能从第三包的同版凭证取得资格。核对静态预期和构造端的固定产品身份，没有任何真实文件读取。
$script:expectedReceipt = '\p4-w20-r4-msi-checked\静态核验.json'
$denied = $false
try { $null = Get-TrialProduct 'C:\sample' 'Candidate4' } catch { $denied = $true }
if (!$denied) { throw '第四候选沿用旧包目录' }
$proof.root = 'LocalAppDataFolder/BandiW20Candidate4'
$proof.msiSha256 = 'f' * 64
$script:receipt = @{校验=$proof} | ConvertTo-Json -Compress
$fourth = Get-TrialProduct 'C:\sample' 'Candidate4'
$build = Read-ProductMap (Read-ProductTree 'win-msi-build.ps1') '$script:packageSpec' '-Candidate4'
$check = Read-ProductMap (Read-ProductTree 'win-msi-verify.ps1') '$script:expectedPackage' '-Candidate4'
# 所有安装身份都单独核实，不能仅凭组件计数与版本通过。
if ($check.Root -cne $proof.root -or $fourth.Components -ne 107 -or $fourth.Name -cne 'Bandi W20 Candidate 4' -or
    $fourth.Feature -cne 'BandiCandidate4' -or $fourth.Registry -cne 'Software\Bandi\W20Candidate4\Components' -or
    $fourth.UpgradeCode -cne '{1B20AD9C-0287-4B14-81EE-7F28E51E2A4A}' -or
    $fourth.Original -cne 'C:\sample\release\Bandi-W20-R4-0.1.0-ffffffffffff\Bandi-W20-r4.msi') {
    throw '第四候选归档不符'
}
foreach ($item in @($build,$check)) {
    if ($item.File -cne 'Bandi-W20-r4.msi' -or $item.Name -cne $fourth.Name -or $item.UpgradeCode -cne $fourth.UpgradeCode -or
        $item.Folder -cne 'BandiCandidate4Folder' -or $item.Destination -cne 'BANDIR40|BandiW20Candidate4' -or
        $item.Registry -cne $fourth.Registry -or $item.Feature -cne $fourth.Feature) {
        throw '第四候选三处登记不一致'
    }
}
# 原版本号不变，逐代先以旧原件核拒绝，再检查各批固定升级号和三处独立映射。
$cases = @(
    @{ Number=5; Digit='a'; Upgrade='{F9AE4D3A-609B-4EF1-BC52-690AA5CA6297}' }
    @{ Number=6; Digit='6'; Upgrade='{311AE4A6-14FD-4B43-94E0-51A909A9B804}' }
)
foreach ($case in $cases) {
    $n = $case.Number
    $role = "Candidate$n"
    $script:expectedReceipt = "\p4-w20-r$n-msi-checked\静态核验.json"
    $denied = $false
    try { $null = Get-TrialProduct 'C:\sample' $role } catch { $denied = $true }
    if (!$denied) { throw '候选沿用前一批目录' }
    # 每一代在内存中生成独立虚构回执，不读取安装包、真实目录或登记。
    $proof.root = "LocalAppDataFolder/BandiW20Candidate$n"
    $proof.msiSha256 = $case.Digit * 64
    $script:receipt = @{校验=$proof} | ConvertTo-Json -Compress
    $current = Get-TrialProduct 'C:\sample' $role
    $build = Read-ProductMap (Read-ProductTree 'win-msi-build.ps1') '$script:packageSpec' "-$role"
    $check = Read-ProductMap (Read-ProductTree 'win-msi-verify.ps1') '$script:expectedPackage' "-$role"
    # 对照固定名称、功能、目录和组件登记，不能在相同版本下借用旧身份。
    $file = "Bandi-W20-r$n.msi"
    $original = "C:\sample\release\Bandi-W20-R$n-0.1.0-$($case.Digit * 12)\$file"
    if ($check.Root -cne $proof.root -or $current.Components -ne 107 -or $current.Name -cne "Bandi W20 Candidate $n" -or
        $current.Feature -cne "BandiCandidate$n" -or $current.Registry -cne "Software\Bandi\W20Candidate$n\Components" -or
        $current.UpgradeCode -cne $case.Upgrade -or $current.Original -cne $original) { throw '候选归档不符' }
    foreach ($item in @($build,$check)) {
        if ($item.File -cne $file -or $item.Name -cne $current.Name -or $item.UpgradeCode -cne $current.UpgradeCode -or
            $item.Folder -cne "BandiCandidate$($n)Folder" -or $item.Destination -cne "BANDIR$($n)0|BandiW20Candidate$n" -or
            $item.Registry -cne $current.Registry -or $item.Feature -cne $current.Feature) {
            throw '候选三处登记不一致'
        }
    }
}
foreach ($item in @($old,$target,$candidateProduct,$repair)) {
    if ($item.ContainsKey('UpgradeCode')) { throw '旧包不能增加升级号' }
}
# 只装入读编号函数，用假安装器和内存行验证只读模式、固定字段以及错误升级号，禁止创建 COM 实例。
foreach ($name in @('Read-TrialIdentity','Read-TrialProductCode')) {
    $part = $tree.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and
        $node.Name -ceq $name},$false)
    . ([scriptblock]::Create($part.Extent.Text))
}
# 虚构查询句柄仅是对象引用，释放时不访问系统安装器。
function Close-TrialObject($Object) { }
$sample = [pscustomobject]@{Product='{00000000-0000-0000-0000-000000000001}'; Upgrade=$third.UpgradeCode; Value=''}
$sample | Add-Member ScriptMethod OpenDatabase {
    param($Path,$Mode)
    if ($Path -cne 'sample' -or $Mode -ne 0) { throw '禁止读写原件' }
    return $this
}
# 借一个内存对象扮演行和视图，只有查询期望键才能取到对应的假数据。
$sample | Add-Member ScriptMethod OpenView {
    param($Query)
    if ($Query.EndsWith("'ProductCode'")) { $this.Value=$this.Product }
    elseif ($Query.EndsWith("'UpgradeCode'")) { $this.Value=$this.Upgrade }
    else { throw '未知查询' }
    return $this
}
$sample | Add-Member ScriptMethod Execute {}
$sample | Add-Member ScriptMethod Fetch { if ($this.Value) { return $this } }
$sample | Add-Member ScriptMethod StringData { param($Column) if ($Column -eq 1) { return $this.Value } }
$sample | Add-Member ScriptMethod Close {}
if ((Read-TrialProductCode $sample 'sample' $third.UpgradeCode) -cne $sample.Product) { throw '第三候选读号失败' }
# 修改一项后旧包仍可读，第三包缺号、错号和重号都应中止。
foreach ($value in @('', '{00000000-0000-0000-0000-000000000002}', $sample.Product)) {
    $sample.Upgrade = $value
    if ((Read-TrialProductCode $sample 'sample') -cne $sample.Product) { throw '旧包读号失败' }
    $denied = $false
    try { $null = Read-TrialProductCode $sample 'sample' $third.UpgradeCode } catch { $denied = $true }
    if (!$denied) { throw '第三包接受错误升级号' }
}
# 旧升级号与第四包均是有效 GUID，仍不能借此跨候选。产品号与本批升级号重合也不允许。
$sample.Upgrade = $fourth.UpgradeCode
if ((Read-TrialProductCode $sample 'sample' $fourth.UpgradeCode) -cne $sample.Product) { throw '第四候选读号失败' }
foreach ($value in @('', $third.UpgradeCode, $sample.Product)) {
    $sample.Upgrade = $value
    $denied = $false
    try { $null = Read-TrialProductCode $sample 'sample' $fourth.UpgradeCode } catch { $denied = $true }
    if (!$denied) { throw '第四包接受错误升级号' }
}
# 新候选必须核对本批升级号，不能使用旧候选或此次产品号。仅执行虚构查询句柄。
foreach ($case in $cases) {
    $sample.Upgrade = $case.Upgrade
    if ((Read-TrialProductCode $sample 'sample' $case.Upgrade) -cne $sample.Product) { throw '候选读号失败' }
    # 还要反向核对旧候选不能使用新包的升级号，防止同名查验误放行。
    $others = @($cases | Where-Object { $_.Number -ne $case.Number } | ForEach-Object { $_.Upgrade })
    foreach ($value in (@('', $third.UpgradeCode, $fourth.UpgradeCode, $sample.Product) + $others)) {
        $sample.Upgrade = $value
        $denied = $false
        try { $null = Read-TrialProductCode $sample 'sample' $case.Upgrade } catch { $denied = $true }
        if (!$denied) { throw '候选接受错误升级号' }
    }
}
Write-Output 'ok'
