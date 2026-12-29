#requires -Version 7.4
# 为 W19、W20 或原生工作台生成离线 MSI 数据库。普通预览为默认值，各独立产品只能显式选择。
[CmdletBinding(PositionalBinding=$false)]
param([Parameter(Mandatory)][string]$Stage, [switch]$Trial, [Parameter(ValueFromRemainingArguments)][string[]]$Purpose=@())
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# 同目录或共用当前用户标记会使并排产品互相影响。一次选择全部身份，清单不能指定产品、目录或注册表路径。
# 保留旧测试脚本用 -Trial 布尔值切换实窗和预览的调用。验收用途单独核定，禁止与该布尔开关混用。
foreach ($key in $PSBoundParameters.Keys) {
    if ($key -cnotin @('Stage','Trial','Purpose')) { throw '安装参数不明。' }
}
# 单一用途只认完整开关；重复、未知及显式传假的候选不能回退到另一产品。
if ($Purpose.Count -gt 1 -or ($Purpose.Count -eq 1 -and ($PSBoundParameters.ContainsKey('Trial') -or
    $Purpose[0] -cnotin @('-Accept','-Candidate','-Candidate2','-Candidate3','-Candidate4','-Candidate5','-Candidate6','-Candidate7','-Candidate8','-Native','-Workspace')))) {
    throw '安装包用途不明或混用。'
}
$ProductMode = if ($Trial) { '-Trial' } elseif ($Purpose.Count) { $Purpose[0] } else { 'preview' }
# 所有产品的固定长短名独立列出，未知代次没有可推算的升级号或回退位置。
$script:packageSpec = @{
    # 原生工作台独占当前用户的程序目录和组件标记。升级号仅作身份核对，不添加替换其他产品的安装动作。
    # 第三阶段独立产品，短名、目录、组件标记和升级号均与原工作台分离。
    '-Workspace' = @{File='Bandi-Workspace.msi'; Name='Bandi Workspace'; Feature='BandiWorkspace'; Folder='BandiWorkspaceFolder'
        Destination='BANDIS03|BandiWorkspace'; Registry='Software\Bandi\Workspace\Components'
        UpgradeCode='{6B6E27FB-1215-4A30-B7E3-63968BD328F8}'}
    '-Native' = @{File='Bandi-Native.msi'; Name='Bandi Native Workbench'; Feature='BandiNative'; Folder='BandiNativeFolder'
        Destination='BANDIN01|BandiNativeWorkbench'; Registry='Software\Bandi\Native\Components'
        UpgradeCode='{A59021D4-30E5-493E-BB63-72EBD6A54DDE}'}
    '-Candidate8' = @{File='Bandi-W20-r8.msi'; Name='Bandi W20 Candidate 8'; Feature='BandiCandidate8'; Folder='BandiCandidate8Folder'
        Destination='BANDIR80|BandiW20Candidate8'; Registry='Software\Bandi\W20Candidate8\Components'
        UpgradeCode='{2F294B6B-CCE1-4AF6-BD7E-BD1D1ABD79E5}'}
    '-Candidate7' = @{File='Bandi-W20-r7.msi'; Name='Bandi W20 Candidate 7'; Feature='BandiCandidate7'; Folder='BandiCandidate7Folder'
        Destination='BANDIR70|BandiW20Candidate7'; Registry='Software\Bandi\W20Candidate7\Components'
        UpgradeCode='{40F1C60B-A3AF-463D-9770-D8C69343B835}'}
    '-Candidate6' = @{File='Bandi-W20-r6.msi'; Name='Bandi W20 Candidate 6'; Feature='BandiCandidate6'; Folder='BandiCandidate6Folder'
        Destination='BANDIR60|BandiW20Candidate6'; Registry='Software\Bandi\W20Candidate6\Components'
        UpgradeCode='{311AE4A6-14FD-4B43-94E0-51A909A9B804}'}
    '-Candidate5' = @{File='Bandi-W20-r5.msi'; Name='Bandi W20 Candidate 5'; Feature='BandiCandidate5'; Folder='BandiCandidate5Folder'
        Destination='BANDIR50|BandiW20Candidate5'; Registry='Software\Bandi\W20Candidate5\Components'
        UpgradeCode='{F9AE4D3A-609B-4EF1-BC52-690AA5CA6297}'}
    '-Candidate4' = @{File='Bandi-W20-r4.msi'; Name='Bandi W20 Candidate 4'; Feature='BandiCandidate4'; Folder='BandiCandidate4Folder'
        Destination='BANDIR40|BandiW20Candidate4'; Registry='Software\Bandi\W20Candidate4\Components'
        UpgradeCode='{1B20AD9C-0287-4B14-81EE-7F28E51E2A4A}'}
    '-Candidate3' = @{File='Bandi-W20-r3.msi'; Name='Bandi W20 Candidate 3'; Feature='BandiCandidate3'; Folder='BandiCandidate3Folder'
        Destination='BANDIR30|BandiW20Candidate3'; Registry='Software\Bandi\W20Candidate3\Components'
        UpgradeCode='{6EBB5869-339B-44AE-B5F2-24092A88C7B2}'}
    '-Candidate2' = @{File='Bandi-W20-r2.msi'; Name='Bandi W20 Candidate 2'; Feature='BandiCandidate2'; Folder='BandiCandidate2Folder'
        Destination='BANDIR20|BandiW20Candidate2'; Registry='Software\Bandi\W20Candidate2\Components'}
    '-Candidate' = @{File='Bandi-W20-candidate.msi'; Name='Bandi W20 Candidate'; Feature='BandiCandidate'; Folder='BandiCandidateFolder'
        Destination='BANDIC20|BandiW20Candidate'; Registry='Software\Bandi\W20Candidate\Components'}
    '-Accept' = @{File='Bandi-W19-accept.msi'; Name='Bandi W19 Acceptance'; Feature='BandiAcceptance'; Folder='BandiAcceptanceFolder'
        Destination='BANDIA19|BandiW19Acceptance'; Registry='Software\Bandi\W19Acceptance\Components'}
    '-Trial' = @{File='Bandi-W19-trial.msi'; Name='Bandi W19 Trial'; Feature='BandiTrial'; Folder='BandiTrialFolder'
        Destination='BANDIT19|BandiW19Trial'; Registry='Software\Bandi\W19Trial\Components'}
    'preview' = @{File='Bandi-W19-preview.msi'; Name='Bandi W19 Preview'; Feature='BandiPreview'; Folder='BandiPreviewFolder'
        Destination='BANDIW19|BandiW19Preview'; Registry='Software\Bandi\W19Preview\Components'}
}[$ProductMode]
# 查表和写入均从选定的固定产品取得版本，不从待核验的清单反推。
$script:productVersion = if ($ProductMode -ceq '-Workspace') { '0.2.1' } else { '0.1.0' }

# 核对单个普通目录或单链接文件，拒绝重解析点。逐级检查后再打开本次目录中的下一项。
function Get-BandiInputItem([string]$Path, [bool]$Directory) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer -ne $Directory -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType) {
        throw '安装输入只能包含本次独立副本。'
    }
    return $item
}

# 只接受上游刚创建的临时根。命令行不能选择写出位置或让生成器在旧工作目录覆盖其他包。
function Test-BandiStage([string]$Path) {
    if (-not [Environment]::Is64BitProcess -or $Path -cnotmatch '^[A-Za-z]:\\' -or
        [IO.Path]::GetFullPath($Path) -cne $Path -or [IO.Path]::GetFileName($Path) -cnotmatch '^bandi-msi-[a-zA-Z0-9]{6}\z') {
        throw '仅支持本轮本机 x64 临时构建目录。'
    }
    # 只接收上游在临时根直接创建的目录，不能把调用者的既有工作目录当成打包区。
    $parent = [IO.Path]::GetDirectoryName($Path)
    $temp = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())
    if (![StringComparer]::OrdinalIgnoreCase.Equals($temp,$parent)) { throw '输入目录不属于本轮临时范围。' }
    for ($dir = [IO.DirectoryInfo]::new($Path); $null -ne $dir; $dir = $dir.Parent) {
        $null = Get-BandiInputItem $dir.FullName $true
    }
    # profile 为夹具的同级空目录。任何模式都不能收集其中的文件，也不能复用已存在任一成品的目录。
    foreach ($item in [IO.Directory]::EnumerateFileSystemEntries($Path)) {
        if ([IO.Path]::GetFileName($item) -cnotin @('Bandi','manifest.json','profile')) { throw '本轮构建区不是全新目录。' }
    }
    $null = Get-BandiInputItem (Join-Path $Path 'Bandi') $true
}

# 只读原始 JSON 的固定键值，不能让自动日期转换、隐式数值或重复键覆盖改变进入柜内的文件。
function Read-BandiManifest([string]$Path) {
    $inputFile = Get-BandiInputItem (Join-Path $Path 'manifest.json') $false
    $stream = [IO.File]::OpenRead($inputFile.FullName)
    try {
        if ($stream.Length -gt 1MB) { throw '安装文件清单过大。' }
        $doc = [Text.Json.JsonDocument]::Parse($stream)
    } finally { $stream.Dispose() }
    # 原始字段必须逐一匹配。所有项先解析为本脚本自己的值，再释放底层清单。
    try {
        $root = $doc.RootElement
        $files = $root.GetProperty('files')
        if (@($root.EnumerateObject()).Count -ne 2 -or !$root.GetProperty('version').GetString().Equals($script:productVersion) -or
            $files.GetArrayLength() -notin (1..1024)) { throw '安装清单版本或数量错误。' }
        $rows = foreach ($file in $files.EnumerateArray()) {
            if (@($file.EnumerateObject()).Count -ne 3) { throw '安装清单字段不符。' }
            @{path=$file.GetProperty('path').GetString(); size=$file.GetProperty('size').GetInt64()
                sha256=$file.GetProperty('sha256').GetString()}
        }
    } finally { $doc.Dispose() }
    return @{files=@($rows)}
}

# 全路径按 JS 默认序比较，Windows 下仅大小写不同也必须拒绝。此阶段不根据输入打开任何文件。
function Test-BandiManifest([object[]]$Files) {
    # 这些限制将柜和文件大小控制在一个离线卷内，清单项中只允许后续 DDF 和 MSI 可直接表示的名称。
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $previous = ''
    $total = 0L
    foreach ($row in $Files) {
        if (!$row.path -or $row.size -le 0 -or $row.size -gt 512MB -or !$row.sha256 -or
            $row.sha256 -cnotmatch '^[a-f0-9]{64}\z') { throw '安装清单字段不符。' }
        # 不接受命令转义、目录回退、数据流、设备名或与生成的短名相同的目标名。
        $name = $row.path
        $total += $row.size
        if ($name.Length -gt 180 -or $total -gt 512MB -or [string]::CompareOrdinal($previous,$name) -ge 0 -or
            -not $seen.Add($name)) { throw '安装输入超限、重复或顺序错误。' }
        foreach ($part in $name.Split('/')) {
            if ($part -cnotmatch '^[A-Za-z0-9_@-][A-Za-z0-9_@.-]{0,119}\z' -or $part.EndsWith('.') -or
                $part -match '^(?:(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|\z)|[DF]\d{6}\z)') { throw '安装文件名超出允许范围。' }
        }
        $previous = $name
    }
    # 所有空目录回收都绑定 C000001。拒绝在主程序前插入新文件而把卸载依据切换为其他组件。
    if ($Files[0].path -cne 'Bandi.exe') { throw '首项必须为预览主程序。' }
}

# 按清单顺序分配目录与文件标识。所有组件从选定产品的私有目录开始，返回供柜和表共用的布局。
function New-BandiLayout([object[]]$Files) {
    $dirs = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $dirs.Add('', $script:packageSpec.Folder)
    $directories = [Collections.Generic.List[object]]::new()
    $entries = [Collections.Generic.List[object]]::new()
    foreach ($row in $Files) {
        # 在 Windows 上按全路径折叠同名目录，先登记父目录，不允许两个大小写变体借用同一位置。
        $parts = $row.path.Split('/')
        $key = ''
        for ($index = 0; $index -lt $parts.Length - 1; $index++) {
            $parent = $dirs[$key]
            $key += $parts[$index] + '/'
            if (-not $dirs.ContainsKey($key)) {
                # 两个文件位于大小写不同的同一目录时，全文件名判重无法发现目录别名，应在生成目录号前拒绝。
                if (!$seen.Add($key)) { throw '安装目录大小写不一致。' }
                # 目录键会被安装和卸载共用。大写属性可从命令行覆盖，因此落点必须是私有属性，短名仍为大写。
                $id = 'd{0:D6}' -f $dirs.Count
                $dirs.Add($key,$id)
                $directories.Add(@{Id=$id; Parent=$parent; Name=$parts[$index]; Path=$key})
            }
        }
        # 每个实际文件独占一个组件。文件键兼作柜内短名，顺序号不能从磁盘枚举次序推导。
        $n = $entries.Count + 1
        $entries.Add(@{Id=('F{0:D6}' -f $n); Component=('C{0:D6}' -f $n); Directory=$dirs[$key]
            Sequence=$n; Name=$parts[-1]; File=$row})
    }
    return @{Directories=$directories; Entries=$entries}
}

# 在已批准的输入树中逐项校验清单。保持文件只读句柄到压缩结束，防止校验后替换或并发写入。
function Open-BandiInputs($Context, $Handles) {
    $root = Join-Path $Context.Stage 'Bandi'
    foreach ($dir in $Context.Layout.Directories) {
        $null = Get-BandiInputItem (Join-Path $root $dir.Path.TrimEnd('/')) $true
    }
    foreach ($entry in $Context.Layout.Entries) {
        $row = $entry.File
        $file = Get-BandiInputItem (Join-Path $root $row.path) $false
        if ($file.Length -ne $row.size) { throw '安装输入文件大小已变化。' }
        # 禁止带写入或删除共享，按句柄复核长度和字节。独立只读校验器还会从成品中再次核对全部字节。
        $stream = [IO.File]::Open($file.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
        $Handles.Add($stream)
        $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream)).ToLowerInvariant()
        if ($hash -cne $row.sha256 -or $stream.Length -ne $row.size) { throw '安装输入摘要不一致。' }
    }
}

# 只调用系统目录自带的组柜工具。使用固定指令文件和工作目录，避免用户路径、通配符或其他工具进入柜内名称。
function New-BandiCabinet($Context) {
    $instructions = @('.OPTION EXPLICIT','.Set Cabinet=on','.Set Compress=on','.Set CompressionType=MSZIP',
        '.Set CabinetNameTemplate=Bandi.cab','.Set DiskDirectoryTemplate=.','.Set MaxDiskSize=0',
        '.Set MaxCabinetSize=0','.Set InfFileName=payload.inf','.Set RptFileName=payload.rpt')
    # 柜内顺序必须与 File.Sequence 相同，使用相对来源避免将本机绝对目录写进指令或安装媒体。
    $payload = foreach ($entry in $Context.Layout.Entries) {
        '"..\Bandi\' + $entry.File.path.Replace('/','\') + '" ' + $entry.Id
    }
    $ddf = Join-Path $Context.Work 'payload.ddf'
    $writer = [IO.StreamWriter]::new([IO.File]::Open($ddf,[IO.FileMode]::CreateNew),[Text.Encoding]::ASCII)
    try { foreach ($line in ($instructions + $payload)) { $writer.WriteLine($line) } } finally { $writer.Dispose() }
    # 当前目录仅在本次 PowerShell 调用内临时切换。工具不经解释器转发，输出留在本次工作目录。
    $tool = Join-Path ([Environment]::SystemDirectory) 'makecab.exe'
    Push-Location -LiteralPath $Context.Work
    try {
        & $tool /V1 /F payload.ddf | Out-Null
        if ($LASTEXITCODE -ne 0) { throw '本机组柜工具未成功完成。' }
    } finally { Pop-Location }
    $cab = Get-BandiInputItem $Context.Cabinet $false
    if ($cab.Length -lt 36) { throw '未取得完整安装媒体。' }
}

# PowerShell 7 对安装数据库的带索引 COM 属性不能统一使用点语法。仅在本脚本固定调用点按明确参数读写。
function Invoke-BandiDatabaseMember($Object, [string]$Name, [object[]]$Values=@(),
    [Reflection.BindingFlags]$Mode=[Reflection.BindingFlags]::InvokeMethod) {
    # Join-Path 等结果被 PowerShell 包装后，COM 会把路径当成对象而拒绝建库。只传基础值，保留整数与接口类型。
    for ($index = 0; $index -lt $Values.Count; $index++) { $Values[$index] = $Values[$index].PSObject.BaseObject }
    return $Object.GetType().InvokeMember($Name,$Mode,$null,$Object,$Values)
}

# 立即释放当前拥有的 COM 引用，使写入的临时包关闭后才可对外提供。未能创建的对象无需释放。
function Close-BandiDatabaseMember($Object) {
    if ($null -ne $Object) { $null = [Runtime.InteropServices.Marshal]::FinalReleaseComObject($Object) }
}

# 从固定表定义创建空表。当前用户的组件标记和空目录回收只作为数据声明，不提供外部脚本执行入口。
function New-BandiTables($Database) {
    $queries = @(
        'CREATE TABLE `Property` (`Property` CHAR(72) NOT NULL, `Value` CHAR(0) NOT NULL LOCALIZABLE PRIMARY KEY `Property`)'
        'CREATE TABLE `Directory` (`Directory` CHAR(72) NOT NULL, `Directory_Parent` CHAR(72), `DefaultDir` CHAR(255) NOT NULL LOCALIZABLE PRIMARY KEY `Directory`)'
        'CREATE TABLE `Feature` (`Feature` CHAR(38) NOT NULL, `Feature_Parent` CHAR(38), `Title` CHAR(64) LOCALIZABLE, `Description` CHAR(255) LOCALIZABLE, `Display` SHORT, `Level` SHORT NOT NULL, `Directory_` CHAR(72), `Attributes` SHORT NOT NULL PRIMARY KEY `Feature`)'
        'CREATE TABLE `Component` (`Component` CHAR(72) NOT NULL, `ComponentId` CHAR(38), `Directory_` CHAR(72) NOT NULL, `Attributes` SHORT NOT NULL, `Condition` CHAR(255), `KeyPath` CHAR(72) PRIMARY KEY `Component`)'
        'CREATE TABLE `Registry` (`Registry` CHAR(72) NOT NULL, `Root` SHORT NOT NULL, `Key` CHAR(255) NOT NULL LOCALIZABLE, `Name` CHAR(255) LOCALIZABLE, `Value` CHAR(0) LOCALIZABLE, `Component_` CHAR(72) NOT NULL PRIMARY KEY `Registry`)'
        'CREATE TABLE `RemoveFile` (`FileKey` CHAR(72) NOT NULL, `Component_` CHAR(72) NOT NULL, `FileName` CHAR(255) LOCALIZABLE, `DirProperty` CHAR(72) NOT NULL, `InstallMode` SHORT NOT NULL PRIMARY KEY `FileKey`)'
        'CREATE TABLE `FeatureComponents` (`Feature_` CHAR(38) NOT NULL, `Component_` CHAR(72) NOT NULL PRIMARY KEY `Feature_`, `Component_`)'
        'CREATE TABLE `File` (`File` CHAR(72) NOT NULL, `Component_` CHAR(72) NOT NULL, `FileName` CHAR(255) NOT NULL LOCALIZABLE, `FileSize` LONG NOT NULL, `Version` CHAR(72), `Language` CHAR(20), `Attributes` SHORT, `Sequence` SHORT NOT NULL PRIMARY KEY `File`)'
        'CREATE TABLE `Media` (`DiskId` SHORT NOT NULL, `LastSequence` SHORT NOT NULL, `DiskPrompt` CHAR(64) LOCALIZABLE, `Cabinet` CHAR(255), `VolumeLabel` CHAR(32), `Source` CHAR(72) PRIMARY KEY `DiskId`)'
        'CREATE TABLE `LaunchCondition` (`Condition` CHAR(255) NOT NULL, `Description` CHAR(255) NOT NULL LOCALIZABLE PRIMARY KEY `Condition`)'
        'CREATE TABLE `InstallExecuteSequence` (`Action` CHAR(72) NOT NULL, `Condition` CHAR(255), `Sequence` SHORT PRIMARY KEY `Action`)'
    )
    # 只有新工作台提供开始菜单入口。标准快捷方式表由安装器负责增删，不引入安装后执行命令。
    if ($ProductMode -ceq '-Workspace') {
        $queries += 'CREATE TABLE `Shortcut` (`Shortcut` CHAR(72) NOT NULL, `Directory_` CHAR(72) NOT NULL, `Name` CHAR(128) NOT NULL LOCALIZABLE, `Component_` CHAR(72) NOT NULL, `Target` CHAR(72) NOT NULL, `Arguments` CHAR(255), `Description` CHAR(255) LOCALIZABLE, `Hotkey` SHORT, `Icon_` CHAR(72), `IconIndex` SHORT, `ShowCmd` SHORT, `WkDir` CHAR(72), `DisplayResourceDLL` CHAR(255), `DisplayResourceId` LONG, `DescriptionResourceDLL` CHAR(255), `DescriptionResourceId` LONG PRIMARY KEY `Shortcut`)'
    }
    foreach ($sql in $queries) {
        $view = Invoke-BandiDatabaseMember $Database OpenView @($sql)
        try { $null = Invoke-BandiDatabaseMember $view Execute } finally { Close-BandiDatabaseMember $view }
    }
}

# 表名及列名固定在脚本中，外部文件名只作记录参数。仅 _Streams 的本次组柜允许作为二进制流加入数据库。
function Add-BandiTableRow($Context, [string]$Table, [Collections.IDictionary]$Row) {
    $columns = @($Row.Keys)
    $markers = (@('?') * $columns.Count) -join ','
    $sql = 'INSERT INTO `' + $Table + '` (`' + ($columns -join '`,`') + '`) VALUES (' + $markers + ')'
    $view = $record = $null
    try {
        $view = Invoke-BandiDatabaseMember $Context.Database OpenView @($sql)
        $record = Invoke-BandiDatabaseMember $Context.Engine CreateRecord @($columns.Count)
        # 安装记录下标从 1 开始，数字和文本分开写入，避免本机区域格式或路径中的符号参与语句解析。
        for ($index=0; $index -lt $columns.Count; $index++) {
            $column = $columns[$index]
            $value = $Row[$column]
            $field = $index + 1
            if ($Table -eq '_Streams' -and $column -eq 'Data') {
                $null = Invoke-BandiDatabaseMember $record SetStream @($field,$Context.Cabinet)
            } elseif ($value -is [int] -or $value -is [long]) {
                $null = Invoke-BandiDatabaseMember $record IntegerData @($field,[int]$value) SetProperty
            } else {
                $null = Invoke-BandiDatabaseMember $record StringData @($field,[string]$value) SetProperty
            }
        }
        # 执行的是向本轮新数据库插入单行的语句，不创建安装会话。
        $null = Invoke-BandiDatabaseMember $view Execute @($record)
    } finally {
        Close-BandiDatabaseMember $record
        Close-BandiDatabaseMember $view
    }
}

# 测试包只面向独立的新环境，每次组装给产品、包和文件组件分别签发新身份，不建立任何升级关系。
function New-BandiIdentity {
    return [Guid]::NewGuid().ToString('B').ToUpperInvariant()
}

# 在本次 x64 数据库摘要中固定所选产品、长文件名、压缩和无需提升权限。版本指 Windows Installer 5.0。
function Set-BandiPackageSummary($Database) {
    $values = [ordered]@{1=1252; 2='Installation Database'; 3=$script:packageSpec.Name; 4='Bandi'
        7='x64;1033'; 9=(New-BandiIdentity); 14=500; 15=10; 18=$(if ($ProductMode -ceq '-Workspace') { 'Bandi Workspace' } elseif ($ProductMode.StartsWith('-Candidate',[StringComparison]::Ordinal)) { 'Bandi W20' } else { 'Bandi W19' }); 19=2}
    $summary = Invoke-BandiDatabaseMember $Database SummaryInformation @($values.Count) GetProperty
    try {
        foreach ($key in $values.Keys) {
            $null = Invoke-BandiDatabaseMember $summary Property @([int]$key,$values[[object]$key]) SetProperty
        }
        $null = Invoke-BandiDatabaseMember $summary Persist
    } finally { Close-BandiDatabaseMember $summary }
}

# 向当前数据库写入所选产品的私有根及子目录。独立长短名同时约束落点和卸载回收，不能指向另一测试包。
function Add-BandiPackageDirectories($Context) {
    Add-BandiTableRow $Context Directory @{Directory='TARGETDIR'; DefaultDir='SourceDir'}
    Add-BandiTableRow $Context Directory @{Directory='LocalAppDataFolder'; Directory_Parent='TARGETDIR'; DefaultDir='.'}
    Add-BandiTableRow $Context Directory @{Directory=$script:packageSpec.Folder
        Directory_Parent='LocalAppDataFolder'; DefaultDir=$script:packageSpec.Destination}
    if ($ProductMode -ceq '-Workspace') {
        # 使用当前用户现有程序菜单，只创建这一个入口。没有额外参数或脚本，也不移除公用目录。
        Add-BandiTableRow $Context Directory @{Directory='ProgramMenuFolder'; Directory_Parent='TARGETDIR'; DefaultDir='.'}
        Add-BandiTableRow $Context Shortcut @{Shortcut='BandiWorkspaceMenu'; Directory_='ProgramMenuFolder'
            Name='BANDIS03|Bandi Workspace'; Component_='C000001'; Target='[#F000001]'; WkDir='BandiWorkspaceFolder'}
    }
    # ICE64 提醒漫游卸载易残留目录。只给本包使用的目录声明卸载时的空目录回收，不触及 LocalAppDataFolder。
    Add-BandiTableRow $Context RemoveFile @{FileKey='E000000'; Component_='C000001'; DirProperty=$script:packageSpec.Folder; InstallMode=2}
    foreach ($dir in $Context.Layout.Directories) {
        $shortName = $dir.Id.ToUpperInvariant()
        Add-BandiTableRow $Context Directory @{Directory=$dir.Id; Directory_Parent=$dir.Parent; DefaultDir=($shortName+'|'+$dir.Name)}
        # 所有行均省略 FileName 以产生真正的 NULL，仅随首个固定组件卸载。绝不传入文件名、路径或通配符。
        Add-BandiTableRow $Context RemoveFile @{FileKey=('E'+$dir.Id.Substring(1)); Component_='C000001'
            DirProperty=$dir.Id; InstallMode=2}
    }
}

# 为本包布局逐项写入组件和功能。每项用本模式独有的当前用户标记作 KeyPath，不能共享另一模式的安装依据。
function Add-BandiPackageFiles($Context) {
    # 所有组件都作为本地文件安装，禁止按需播发。一文件一组件，避免跨目录共用恢复依据。
    Add-BandiTableRow $Context Feature @{Feature=$script:packageSpec.Feature; Title=$script:packageSpec.Name; Display=1; Level=1
        Directory_=$script:packageSpec.Folder; Attributes=8}
    foreach ($entry in $Context.Layout.Entries) {
        # ICE38 要求用户目录组件指向 HKCU。属性 260 为 x64 与注册表键路径，不能使用按安装上下文切换的根。
        $mark = 'R{0:D6}' -f $entry.Sequence
        Add-BandiTableRow $Context Component @{Component=$entry.Component; ComponentId=(New-BandiIdentity)
            Directory_=$entry.Directory; Attributes=260; KeyPath=$mark}
        # 仅写入安装数据库的声明。Root=1 固定为当前用户，编号和值均为字面量，不包含设置或整键删除标记。
        Add-BandiTableRow $Context Registry @{Registry=$mark; Root=1; Key=$script:packageSpec.Registry
            Name=$entry.Component; Value='1'; Component_=$entry.Component}
        # 文件与柜内映射必须使用同一编号；名称分列以便保留原目录包的完整名称与扩展名。
        Add-BandiTableRow $Context FeatureComponents @{Feature_=$script:packageSpec.Feature; Component_=$entry.Component}
        Add-BandiTableRow $Context File @{File=$entry.Id; Component_=$entry.Component; FileName=($entry.Id+'|'+$entry.Name)
            FileSize=$entry.File.size; Attributes=16384; Sequence=$entry.Sequence}
    }
    # 单卷以 # 引用同一数据库内的流。安装时无需访问本机生成目录或任何外部下载位置。
    Add-BandiTableRow $Context Media @{DiskId=1; LastSequence=$Context.Layout.Entries.Count; Cabinet='#Bandi.cab'}
    Add-BandiTableRow $Context _Streams @{Name='Bandi.cab'; Data=$Context.Cabinet}
}

# 按当前产品给数据库上下文写入固定身份和安装范围。只允许标准动作，不注册服务、不启动应用。
function Add-BandiPackagePolicy($Context) {
    $fields = @{ProductCode=(New-BandiIdentity); ProductName=$script:packageSpec.Name; ProductVersion=$script:productVersion
        ProductLanguage='1033'; Manufacturer='Bandi'; INSTALLLEVEL='1'; ARPNOMODIFY='1'}
    # 从第三候选起各批独立登记升级号，首两包维持原表结构。产品号仍每次重建，不开放自动升级或卸载。
    if ($script:packageSpec.ContainsKey('UpgradeCode')) { $fields.UpgradeCode = $script:packageSpec.UpgradeCode }
    foreach ($key in $fields.Keys) { Add-BandiTableRow $Context Property @{Property=$key; Value=$fields[$key]} }
    # 不设置 ALLUSERS，且拒绝在非 x64 能力系统或机器级上下文运行；普通账户无需请求提升。
    Add-BandiTableRow $Context LaunchCondition @{Condition='VersionNT64 AND NOT ALLUSERS'
        Description=($script:packageSpec.Name + ' requires 64-bit Windows and a per-user installation.')}
    $steps = [ordered]@{LaunchConditions=100; CostInitialize=800; FileCost=900; CostFinalize=1000
        InstallValidate=1400; InstallInitialize=1500; ProcessComponents=1600; UnpublishFeatures=1800
        RemoveRegistryValues=2600; RemoveFiles=3500; InstallFiles=4000; WriteRegistryValues=5000
        RegisterProduct=6100; PublishFeatures=6300; PublishProduct=6400; InstallFinalize=6600}
    if ($ProductMode -ceq '-Workspace') {
        $steps['RemoveShortcuts'] = 3200
        $steps['CreateShortcuts'] = 4500
    }
    foreach ($step in $steps.Keys) { Add-BandiTableRow $Context InstallExecuteSequence @{Action=$step; Sequence=$steps[$step]} }
}

# Windows Installer COM 仅用于以建库模式生成全新的 MSI 文件。全部写入成功并释放引用后才可发布，不打开历史包。
function New-BandiDatabase($Context) {
    $Context.Engine = New-Object -ComObject WindowsInstaller.Installer
    $Context.Database = $null
    try {
        if (Test-Path -LiteralPath $Context.Partial) { throw '构建中间文件已占用。' }
        $Context.Database = Invoke-BandiDatabaseMember $Context.Engine OpenDatabase @($Context.Partial,3)
        New-BandiTables $Context.Database
        Add-BandiPackagePolicy $Context
        Add-BandiPackageDirectories $Context
        Add-BandiPackageFiles $Context
        # 只提交当前数据库文件的表、属性和内嵌柜。没有执行安装序列、打开产品或变更系统状态的入口。
        Set-BandiPackageSummary $Context.Database
        $null = Invoke-BandiDatabaseMember $Context.Database Commit
    } finally {
        Close-BandiDatabaseMember $Context.Database
        Close-BandiDatabaseMember $Context.Engine
    }
}

# 在本次独立目录中只生成所选模式的一份离线数据库。失败保留中间件，由创建 Stage 的上级按身份回收。
function New-BandiPreviewPackage([string]$Path) {
    Test-BandiStage $Path
    $manifest = Read-BandiManifest $Path
    Test-BandiManifest $manifest.files
    $work = Join-Path $Path 'msi-work'
    $context = @{Stage=$Path; Work=$work; Layout=(New-BandiLayout $manifest.files)
        Cabinet=(Join-Path $work 'Bandi.cab'); Partial=(Join-Path $work 'package.msi')}
    # 优先校验全部原件，只有新建目录可以接收临时文件，不能让失败的输入留下可误用的成品。
    $handles = [Collections.Generic.List[IO.FileStream]]::new()
    try {
        Open-BandiInputs $context $handles
        $null = New-Item -ItemType Directory -Path $work
        $null = Get-BandiInputItem $work $true
        $env:TEMP = $env:TMP = $work
        New-BandiCabinet $context
    } finally { foreach ($stream in $handles) { $stream.Dispose() } }
    New-BandiDatabase $context
    # 仅发布本案已关闭的普通文件，禁止覆盖同名输出。安装目标目录始终只是数据库中的相对名称。
    $null = Get-BandiInputItem $work $true
    $null = Get-BandiInputItem $context.Partial $false
    [IO.File]::Move($context.Partial,(Join-Path $Path $script:packageSpec.File))
}

# 本次压缩和建库只使用构建区内的临时文件。被同进程的测试调用时，也要归还调用者原有的临时目录。
$originalTemp, $originalTmp = $env:TEMP, $env:TMP
try { New-BandiPreviewPackage $Stage } finally { $env:TEMP = $originalTemp; $env:TMP = $originalTmp }
