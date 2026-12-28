#requires -Version 5.1
# 默认仍只查固定实窗版，显式 Accept 只查并排验收版。禁止调用方指定路径、产品编号或注册表项。
param([switch]$Accept)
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

# 用安装器以模式 0 打开已核摘要的数据库。只取唯一 ProductCode 供进程内查询，不能用另一批次或包号替代。
function Read-TrialProductCode($Installer, [string]$Path) {
    $db = $view = $row = $null
    try {
        $db = $Installer.OpenDatabase($Path, 0)
        $view = $db.OpenView('SELECT `Value` FROM `Property` WHERE `Property` = ''ProductCode''')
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
        Close-TrialObject $db
    }
}

# 按用途从仓内固定位置确定产品。验收版件数来自当次静态凭证，不能沿用既有实窗的产品号或组件数。
function Get-TrialProduct([string]$Repo, [bool]$Acceptance) {
    if (!$Acceptance) {
        return @{ Name='Bandi W19 Trial'; Feature='BandiTrial'; Registry='Software\Bandi\W19Trial\Components'
            Components=104; Digest='c0580c103a9f1dbdc8ce8879f1d95c710ac72c763a7538b005476190309acc4f'
            Original=[IO.Path]::Combine($Repo,'release','Bandi-W19-Trial-0.1.0-c0580c103a9f','Bandi-W19-trial.msi') }
    }
    # 在完整原始回执上解析字段。共享只读句柄，直到取到本批摘要和件数才释放，脚本不接受外部传入的摘要。
    $path = [IO.Path]::Combine($Repo,'docs','evidence','p4-win-msi-accept-checked','静态核验.json')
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
        $proof.root -cne 'LocalAppDataFolder/BandiW19Acceptance' -or $proof.version -cne '0.1.0' -or
        ($count -isnot [int] -and $count -isnot [long]) -or $count -lt 1 -or $count -gt 1024 -or
        $count -ne $proof.files) { throw '验收回执不符' }
    $folder = 'Bandi-W19-Acceptance-0.1.0-' + $digest.Substring(0,12)
    return @{ Name='Bandi W19 Acceptance'; Feature='BandiAcceptance'; Registry='Software\Bandi\W19Acceptance\Components'
        Components=[int]$count; Digest=$digest; Original=[IO.Path]::Combine($Repo,'release',$folder,'Bandi-W19-accept.msi') }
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
    if ($name -cne $Product.Name -or $version -cne '0.1.0' -or $scope -cne '0') { throw '已安装产品信息不符' }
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
    $product = Get-TrialProduct $repo ([bool]$Accept)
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
        $code = Read-TrialProductCode $installer $path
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
    if ($args.Count -ne 0 -or [Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT -or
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
