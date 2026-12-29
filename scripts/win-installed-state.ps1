#requires -Version 5.1
# 只按互斥的固定产品查原件，禁止调用方指定路径、产品编号或注册表项。
[CmdletBinding(PositionalBinding=$false)]
param([Parameter(ValueFromRemainingArguments)][string[]]$Purpose=@())
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

# 从盘符向下逐层核实固定交付路径，先排除父目录重定向再访问子项。返回只能共享读取的原件句柄。
function Open-TrialOriginal([string]$Path) {
    if ($Path -cnotmatch '\A[A-Za-z]:\\' -or ![IO.Path]::GetFullPath($Path).Equals($Path)) {
        throw '交付位置无效'
    }
    $parents = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    # DirectoryInfo.Parent 仅用于拆分路径，不能沿重解析点访问其目标中的文件。
    for ($dir = [IO.FileInfo]::new($Path).Directory; $null -ne $dir; $dir = $dir.Parent) {
        $parents.Push($dir)
    }
    foreach ($parent in $parents) {
        if (!$parent.Exists -or ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '交付目录异常' }
    }
    # 沿用静态验包的实体文件约束。禁止硬链接及重解析点，摘要与只读数据库查询共用同一段持锁时间。
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer -or $item.LinkType -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $item.Length -lt 1 -or $item.Length -gt 640MB) { throw '交付原件异常' }
    return [IO.File]::OpenRead($Path)
}

# 只释放本脚本取得的查询对象。只读查询失败也须按依赖顺序释放文件与安装器引用。
function Close-TrialObject($Object) {
    if ($null -ne $Object) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($Object) }
}

# 在原包只读数据库中按固定分支核对产品号或升级号。只返回有效 GUID，外部参数不可拼接查询。
function Read-TrialIdentity($Database, [bool]$Upgrade) {
    $view = $row = $null
    try {
        if ($Upgrade) { $view = $Database.OpenView('SELECT `Value` FROM `Property` WHERE `Property` = ''UpgradeCode''') }
        else { $view = $Database.OpenView('SELECT `Value` FROM `Property` WHERE `Property` = ''ProductCode''') }
        # 不打开安装会话。抑制 COM 的空返回，避免在最终 JSON 前产生额外输出。
        [void]$view.Execute()
        $row = $view.Fetch()
        if ($null -eq $row) { throw '未找到产品编号' }
        $code = [string]$row.StringData(1)
        # 只接受本产品生成器使用的标准带括号标识，防止空值变成无范围的安装查询。
        if ($code -cnotmatch '\A\{[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}\}\z' -or
            [guid]$code -eq [guid]::Empty) { throw '产品编号异常' }
        [void]$view.Close()
        return $code
    } finally {
        Close-TrialObject $row
        Close-TrialObject $view
    }
}

# 以模式 0 只读已锁定原包。从第三候选起按档核对升级号，仅返回产品号用于本进程登记查询。
function Read-TrialProductCode($Installer, [string]$Path, [string]$Upgrade='') {
    $db = $Installer.OpenDatabase($Path, 0)
    try {
        $code = Read-TrialIdentity $db $false
        # 首两包无升级号，继续按旧清单复验。后续候选缺号、混号或身份重复均不能退回旧核验。
        if ($Upgrade -and ($Upgrade -ceq $code -or (Read-TrialIdentity $db $true) -cne $Upgrade)) {
            throw '升级编号与候选不符'
        }
        return $code
    } finally { Close-TrialObject $db }
}

# 按仓库 Repo 和唯一已绑定用途 Mode 选择固定原件。件数从本档静态凭证核对，拒绝借用同版其他安装登记。
function Get-TrialProduct {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Repo, [Parameter(Mandatory)][string]$Mode)
    if ($Mode -cnotin @('Trial','Accept','Candidate','Candidate2','Candidate3','Candidate4','Candidate5','Candidate6','Candidate7','Candidate8','Native','Workspace')) { throw '核验用途无效' }
    if ($Mode -ceq 'Trial') {
        return @{ Name='Bandi W19 Trial'; Version='0.1.0'; Feature='BandiTrial'; Registry='Software\Bandi\W19Trial\Components'
            Components=104; Digest='c0580c103a9f1dbdc8ce8879f1d95c710ac72c763a7538b005476190309acc4f'
            Original=[IO.Path]::Combine($Repo,'release','Bandi-W19-Trial-0.1.0-c0580c103a9f','Bandi-W19-trial.msi') }
    }
    # 先按本机固定角色绑定清单与目录。第三候选起各有独立升级号，缺失时不能退至无升级号查验。
    $spec = @{
        # 只从原生工作台自身的静态回执定位交付原件，不回退到其他验收产品或同号安装目录。
        Workspace = @{ Archive='p4-workspace-021-msi-checked'; App='BandiWorkspace'; Prefix='Bandi-Workspace'
            File='Bandi-Workspace.msi'; Name='Bandi Workspace'; Feature='BandiWorkspace'
            Registry='Software\Bandi\Workspace\Components'; UpgradeCode='{6B6E27FB-1215-4A30-B7E3-63968BD328F8}' }
        Native = @{ Archive='p4-native-msi-checked'; App='BandiNativeWorkbench'; Prefix='Bandi-Native'
            File='Bandi-Native.msi'; Name='Bandi Native Workbench'; Feature='BandiNative'
            Registry='Software\Bandi\Native\Components'; UpgradeCode='{A59021D4-30E5-493E-BB63-72EBD6A54DDE}' }
        Candidate8 = @{ Archive='p4-w20-r8-msi-checked'; App='BandiW20Candidate8'; Prefix='Bandi-W20-R8'
            File='Bandi-W20-r8.msi'; Name='Bandi W20 Candidate 8'; Feature='BandiCandidate8'
            Registry='Software\Bandi\W20Candidate8\Components'; UpgradeCode='{2F294B6B-CCE1-4AF6-BD7E-BD1D1ABD79E5}' }
        Candidate7 = @{ Archive='p4-w20-r7-msi-checked'; App='BandiW20Candidate7'; Prefix='Bandi-W20-R7'
            File='Bandi-W20-r7.msi'; Name='Bandi W20 Candidate 7'; Feature='BandiCandidate7'
            Registry='Software\Bandi\W20Candidate7\Components'; UpgradeCode='{40F1C60B-A3AF-463D-9770-D8C69343B835}' }
        Candidate6 = @{ Archive='p4-w20-r6-msi-checked'; App='BandiW20Candidate6'; Prefix='Bandi-W20-R6'
            File='Bandi-W20-r6.msi'; Name='Bandi W20 Candidate 6'; Feature='BandiCandidate6'
            Registry='Software\Bandi\W20Candidate6\Components'; UpgradeCode='{311AE4A6-14FD-4B43-94E0-51A909A9B804}' }
        Candidate5 = @{ Archive='p4-w20-r5-msi-checked'; App='BandiW20Candidate5'; Prefix='Bandi-W20-R5'
            File='Bandi-W20-r5.msi'; Name='Bandi W20 Candidate 5'; Feature='BandiCandidate5'
            Registry='Software\Bandi\W20Candidate5\Components'; UpgradeCode='{F9AE4D3A-609B-4EF1-BC52-690AA5CA6297}' }
        Candidate4 = @{ Archive='p4-w20-r4-msi-checked'; App='BandiW20Candidate4'; Prefix='Bandi-W20-R4'
            File='Bandi-W20-r4.msi'; Name='Bandi W20 Candidate 4'; Feature='BandiCandidate4'
            Registry='Software\Bandi\W20Candidate4\Components'; UpgradeCode='{1B20AD9C-0287-4B14-81EE-7F28E51E2A4A}' }
        Candidate3 = @{ Archive='p4-w20-r3-msi-checked'; App='BandiW20Candidate3'; Prefix='Bandi-W20-R3'
            File='Bandi-W20-r3.msi'; Name='Bandi W20 Candidate 3'; Feature='BandiCandidate3'
            Registry='Software\Bandi\W20Candidate3\Components'; UpgradeCode='{6EBB5869-339B-44AE-B5F2-24092A88C7B2}' }
        Candidate2 = @{ Archive='p4-w20-r2-msi-checked'; App='BandiW20Candidate2'; Prefix='Bandi-W20-R2'
            File='Bandi-W20-r2.msi'; Name='Bandi W20 Candidate 2'; Feature='BandiCandidate2'
            Registry='Software\Bandi\W20Candidate2\Components' }
        Candidate = @{ Archive='p4-w20-msi-checked'; App='BandiW20Candidate'; Prefix='Bandi-W20-Candidate'
            File='Bandi-W20-candidate.msi'; Name='Bandi W20 Candidate'; Feature='BandiCandidate'
            Registry='Software\Bandi\W20Candidate\Components' }
        Accept = @{ Archive='p4-win-msi-accept-checked'; App='BandiW19Acceptance'; Prefix='Bandi-W19-Acceptance'
            File='Bandi-W19-accept.msi'; Name='Bandi W19 Acceptance'; Feature='BandiAcceptance'
            Registry='Software\Bandi\W19Acceptance\Components' }
    }[$Mode]
    # 原件仅从固定归档中取得。调用者不能上传摘要、指定组件数或转向其他产品。
    $expected = 'LocalAppDataFolder/' + $spec.App
    # 先锁定本用途的版本，避免用旧登记或手工改写的目录冒充本次装机。
    $expectedVersion = if ($Mode -ceq 'Workspace') { '0.2.1' } else { '0.1.0' }
    $path = [IO.Path]::Combine($Repo,'docs','evidence',$spec.Archive,'静态核验.json')
    $stream = Open-TrialOriginal $path
    try {
        if ($stream.Length -gt 64KB) { throw '验收回执超限' }
        $reader = [IO.StreamReader]::new($stream,[Text.UTF8Encoding]::new($false,$true))
        try { $proof = (ConvertFrom-Json -InputObject ($reader.ReadToEnd())).校验 }
        finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
    # 只用验证过的十六进制前缀定位交付目录。完整摘要与本机功能仍须从原包和安装器分别核验。
    $digest = $proof.msiSha256
    $count = $proof.verified
    if ($digest -isnot [string] -or $digest -cnotmatch '\A[a-f0-9]{64}\z' -or
        $proof.root -cne $expected -or $proof.version -cne $expectedVersion -or
        ($count -isnot [int] -and $count -isnot [long]) -or $count -lt 1 -or $count -gt 1024 -or
        $count -ne $proof.files) { throw '验收回执不符' }
    # 位置由固定规格、固定版本和已核实的十六进制摘要前缀组成。后续仍要锁住整份原件核实完整摘要。
    $folder = $spec.Prefix + '-' + $expectedVersion + '-' + $digest.Substring(0,12)
    $result = @{ Name=$spec.Name; Version=$expectedVersion; Feature=$spec.Feature; Registry=$spec.Registry
        Components=[int]$count; Digest=$digest; Original=[IO.Path]::Combine($Repo,'release',$folder,$spec.File) }
    if ($spec.ContainsKey('UpgradeCode')) { $result.UpgradeCode = $spec.UpgradeCode }
    return $result
}

# 用原件的产品编号和本次目标的功能名查登记，只返回公开名称、版本和状态，产品编号与账户信息不进入回执。
function Read-TrialRegistration($Installer, [string]$Code, $Product) {
    $state = $Installer.ProductState($Code)
    $feature = $Installer.FeatureState($Code,$Product.Feature)
    # 5 为已安装产品，3 为本地安装功能。仅有广告登记或缺少文件功能不能算作安装成功。
    if ($state -ne 5 -or $feature -ne 3) { throw '产品或功能状态不符' }
    $name = $Installer.ProductInfo($Code,'InstalledProductName')
    $version = $Installer.ProductInfo($Code,'VersionString')
    # AssignmentType 必须是当前用户登记，不能把同名的计算机级安装计入本次核验。
    $scope = $Installer.ProductInfo($Code,'AssignmentType')
    if ($name -cne $Product.Name -or $version -cne $Product.Version -or $scope -cne '0') { throw '已安装产品信息不符' }
    return [ordered]@{product=$name; version=$version; productState=[int]$state; featureState=[int]$feature; perUser=$true}
}

# 只读 HKCU 内 Product 的 64 位组件标记。按该产品实际件数核对名称、字符串类型和字面值，返回实核数。
function Get-TrialComponentCount($Product) {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser,[Microsoft.Win32.RegistryView]::Registry64)
    $key = $null
    try {
        $key = $base.OpenSubKey($Product.Registry,$false)
        if ($null -eq $key -or $key.ValueCount -ne $Product.Components) { throw '组件标记数不符' }
        # 名称来自安装表的组件标识 C，而非 Registry 表内部的行号 R。仅按固定名称读取值，不遍历其它设置。
        $names = $key.GetValueNames()
        for ($n = 1; $n -le $Product.Components; $n++) {
            $id = 'C{0:D6}' -f $n
            if ($id -cnotin $names -or $key.GetValueKind($id) -ne [Microsoft.Win32.RegistryValueKind]::String) {
                throw '组件登记不符'
            }
            # 不能用整数 1 或可展开的环境变量代替字面量。禁止将外部字符串展开为本机设置。
            $value = $key.GetValue($id,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            if (![string]::Equals($value,'1',[StringComparison]::Ordinal)) { throw '组件值不符' }
        }
        return $names.Length
    } finally {
        if ($null -ne $key) { $key.Dispose() }
        $base.Dispose()
    }
}

# 锁定脚本所在仓库的原始交付，核对完整摘要后才读安装登记。返回固定范围的核验结果，不读取已安装应用资料。
function Test-InstalledTrial {
    $repo = [IO.Path]::GetDirectoryName($PSScriptRoot)
    $product = Get-TrialProduct $repo $script:registrationMode
    $path = $product.Original
    $source = Open-TrialOriginal $path
    $installer = $null
    try {
        # 同一产品的每次构建都更换产品号，不能只凭名称或摘要前缀核对另一份安装。
        # 开始菜单使用系统自带的运行时，静态 HashData 在该版本不可用。直接计算同一已锁定文件流的完整摘要。
        $hasher = [Security.Cryptography.SHA256]::Create()
        try { $digest = [BitConverter]::ToString($hasher.ComputeHash($source)).Replace('-','').ToLowerInvariant() }
        finally { $hasher.Dispose() }
        if ($digest -cne $product.Digest) { throw '原包不符' }
        $installer = New-Object -ComObject WindowsInstaller.Installer
        $upgrade = if ($product.ContainsKey('UpgradeCode')) { $product.UpgradeCode } else { '' }
        $code = Read-TrialProductCode $installer $path $upgrade
        # 仅合并独立通过的登记和组件证据。安装树上实际运行文件另由调用端按已验清单核对。
        $result = Read-TrialRegistration $installer $code $product
        $result.msiSha256 = $digest
        $result.components = Get-TrialComponentCount $product
        return $result
    } finally {
        try { Close-TrialObject $installer } finally { $source.Dispose() }
    }
}

try {
    # 系统 PowerShell 5.1 以 -File 调用高级脚本时没有未绑定参数变量，严格模式下取其长度会误拒所有已安装版本。
    # 保留原 -File 单开关，改用一个明确用途参数收集完整开关，拒绝缩写、混用、显式假值和通用开关。
    $script:registrationMode = 'Trial'
    if ($PSBoundParameters.Count) {
        if ($PSBoundParameters.Count -ne 1 -or !$PSBoundParameters.ContainsKey('Purpose') -or $Purpose.Count -ne 1 -or
            $Purpose[0] -cnotin @('-Accept','-Candidate','-Candidate2','-Candidate3','-Candidate4','-Candidate5','-Candidate6','-Candidate7','-Candidate8','-Native','-Workspace')) {
            throw '核验用途无效'
        }
        $script:registrationMode = $Purpose[0].Substring(1)
    }
    # 仍只允许 64 位 Windows 读取当前用户安装原件和固定产品登记。
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT -or
        ![Environment]::Is64BitProcess) { throw '不支持的核验环境' }
    # Node 将据此变量检查实体文件，必须先与系统提供的位置完全相同。禁止回退到用户传入的其它路径。
    $local = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
    if ([string]::IsNullOrWhiteSpace($local) -or !$local.Equals($env:LOCALAPPDATA)) { throw '当前用户安装位置不符' }
    $proof = Test-InstalledTrial
    [Console]::Out.WriteLine(($proof | ConvertTo-Json -Compress))
} catch {
    # COM、文件和注册表错误都可能含路径、身份或产品号。失败只报告固定类别，不打印原始异常。
    [Console]::Error.WriteLine('当前用户实窗测试包安装状态核验失败')
    exit 1
}
