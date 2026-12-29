#requires -Version 7.4
# 仅核对本轮全新 Windows 安装包。Stage 是临时根的直接子目录，原生工作台与实窗验收不能混用。
[CmdletBinding(PositionalBinding=$false)]
param([Parameter(Mandatory)][string]$Stage, [switch]$Trial, [Parameter(ValueFromRemainingArguments)][string[]]$Purpose=@())

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$script:phase = '临时目录'

# 独立固定预期值，不能借用构造端数据或待核包内字段选择模式。长短名、用户标记和回执根逐一绑定。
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
$script:expectedPackage = @{
    # 独立核对原生工作台的目录、功能、用户标记与升级号，防止旧候选的同版本号被当成新工作台。
    # 第三阶段独立产品，短名、目录、组件标记和升级号均与原工作台分离。
    '-Workspace' = @{File='Bandi-Workspace.msi'; Name='Bandi Workspace'; Feature='BandiWorkspace'; Folder='BandiWorkspaceFolder'
        Destination='BANDIS03|BandiWorkspace'; Registry='Software\Bandi\Workspace\Components'
        UpgradeCode='{6B6E27FB-1215-4A30-B7E3-63968BD328F8}'; Root='LocalAppDataFolder/BandiWorkspace'}
    '-Native' = @{File='Bandi-Native.msi'; Name='Bandi Native Workbench'; Feature='BandiNative'; Folder='BandiNativeFolder'
        Destination='BANDIN01|BandiNativeWorkbench'; Registry='Software\Bandi\Native\Components'
        UpgradeCode='{A59021D4-30E5-493E-BB63-72EBD6A54DDE}'; Root='LocalAppDataFolder/BandiNativeWorkbench'}
    '-Candidate8' = @{File='Bandi-W20-r8.msi'; Name='Bandi W20 Candidate 8'; Feature='BandiCandidate8'; Folder='BandiCandidate8Folder'
        Destination='BANDIR80|BandiW20Candidate8'; Registry='Software\Bandi\W20Candidate8\Components'
        UpgradeCode='{2F294B6B-CCE1-4AF6-BD7E-BD1D1ABD79E5}'; Root='LocalAppDataFolder/BandiW20Candidate8'}
    '-Candidate7' = @{File='Bandi-W20-r7.msi'; Name='Bandi W20 Candidate 7'; Feature='BandiCandidate7'; Folder='BandiCandidate7Folder'
        Destination='BANDIR70|BandiW20Candidate7'; Registry='Software\Bandi\W20Candidate7\Components'
        UpgradeCode='{40F1C60B-A3AF-463D-9770-D8C69343B835}'; Root='LocalAppDataFolder/BandiW20Candidate7'}
    '-Candidate6' = @{File='Bandi-W20-r6.msi'; Name='Bandi W20 Candidate 6'; Feature='BandiCandidate6'; Folder='BandiCandidate6Folder'
        Destination='BANDIR60|BandiW20Candidate6'; Registry='Software\Bandi\W20Candidate6\Components'
        UpgradeCode='{311AE4A6-14FD-4B43-94E0-51A909A9B804}'; Root='LocalAppDataFolder/BandiW20Candidate6'}
    '-Candidate5' = @{File='Bandi-W20-r5.msi'; Name='Bandi W20 Candidate 5'; Feature='BandiCandidate5'; Folder='BandiCandidate5Folder'
        Destination='BANDIR50|BandiW20Candidate5'; Registry='Software\Bandi\W20Candidate5\Components'
        UpgradeCode='{F9AE4D3A-609B-4EF1-BC52-690AA5CA6297}'; Root='LocalAppDataFolder/BandiW20Candidate5'}
    '-Candidate4' = @{File='Bandi-W20-r4.msi'; Name='Bandi W20 Candidate 4'; Feature='BandiCandidate4'; Folder='BandiCandidate4Folder'
        Destination='BANDIR40|BandiW20Candidate4'; Registry='Software\Bandi\W20Candidate4\Components'
        UpgradeCode='{1B20AD9C-0287-4B14-81EE-7F28E51E2A4A}'; Root='LocalAppDataFolder/BandiW20Candidate4'}
    '-Candidate3' = @{File='Bandi-W20-r3.msi'; Name='Bandi W20 Candidate 3'; Feature='BandiCandidate3'; Folder='BandiCandidate3Folder'
        Destination='BANDIR30|BandiW20Candidate3'; Registry='Software\Bandi\W20Candidate3\Components'
        UpgradeCode='{6EBB5869-339B-44AE-B5F2-24092A88C7B2}'; Root='LocalAppDataFolder/BandiW20Candidate3'}
    '-Candidate2' = @{File='Bandi-W20-r2.msi'; Name='Bandi W20 Candidate 2'; Feature='BandiCandidate2'; Folder='BandiCandidate2Folder'
        Destination='BANDIR20|BandiW20Candidate2'; Registry='Software\Bandi\W20Candidate2\Components'; Root='LocalAppDataFolder/BandiW20Candidate2'}
    '-Candidate' = @{File='Bandi-W20-candidate.msi'; Name='Bandi W20 Candidate'; Feature='BandiCandidate'; Folder='BandiCandidateFolder'
        Destination='BANDIC20|BandiW20Candidate'; Registry='Software\Bandi\W20Candidate\Components'; Root='LocalAppDataFolder/BandiW20Candidate'}
    '-Accept' = @{File='Bandi-W19-accept.msi'; Name='Bandi W19 Acceptance'; Feature='BandiAcceptance'; Folder='BandiAcceptanceFolder'
        Destination='BANDIA19|BandiW19Acceptance'; Registry='Software\Bandi\W19Acceptance\Components'; Root='LocalAppDataFolder/BandiW19Acceptance'}
    '-Trial' = @{File='Bandi-W19-trial.msi'; Name='Bandi W19 Trial'; Feature='BandiTrial'; Folder='BandiTrialFolder'
        Destination='BANDIT19|BandiW19Trial'; Registry='Software\Bandi\W19Trial\Components'; Root='LocalAppDataFolder/BandiW19Trial'}
    'preview' = @{File='Bandi-W19-preview.msi'; Name='Bandi W19 Preview'; Feature='BandiPreview'; Folder='BandiPreviewFolder'
        Destination='BANDIW19|BandiW19Preview'; Registry='Software\Bandi\W19Preview\Components'; Root='LocalAppDataFolder/BandiW19Preview'}
}[$ProductMode]
# 查表和写入均从选定的固定产品取得版本，不从待核验的清单反推。
$script:productVersion = if ($ProductMode -ceq '-Workspace') { '0.2.1' } else { '0.1.0' }

# 输入必须是规范绝对路径。先查父级和链接，再打开本次两个固定文件，拒绝通过别名切换测试根。
function Assert-PreviewStage([string] $Root) {
    $temp = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())
    if ($Root -cnotmatch '\A[A-Za-z]:\\' -or ![IO.Path]::GetFullPath($Root).Equals($Root) -or
        ![StringComparer]::OrdinalIgnoreCase.Equals([IO.Path]::GetDirectoryName($Root), $temp) -or
        [IO.Path]::GetFileName($Root) -cnotmatch '\Abandi-msi-[A-Za-z0-9]{6}\z') { throw '测试根不匹配' }
    # 目录联接可能将规范的文字路径转向已有资料，临时根及祖先必须是普通目录。
    for ($dir = [IO.DirectoryInfo]::new($Root); $null -ne $dir; $dir = $dir.Parent) {
        if (!$dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '目录发生变化' }
    }
}

# 只打开实体文件且拒绝写入共享。核验期间保持读锁，保证摘要、数据库和流均来自同一份输入。
function Open-PreviewInput([string] $Path, [long] $Limit) {
    $info = [IO.FileInfo]::new($Path)
    if (!$info.Exists -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        (Get-Item -LiteralPath $Path -Force).LinkType) { throw '文件类型不符' }
    $file = [IO.File]::OpenRead($Path)
    if ($file.Length -lt 1 -or $file.Length -gt $Limit) {
        $file.Dispose()
        throw '文件大小超出测试范围'
    }
    return $file
}

# 由调用方管理只读流。每次完整计算文件内容，不以尺寸、时间戳或短名相同作为核验依据。
function Get-PreviewDigest([IO.Stream] $File) {
    $File.Position = 0
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($File)).ToLowerInvariant()
}

# 仅接受本次本地预览包的路径段。设备名、路径分隔符和生成器保留的 8.3 短名会让两个目标指向同一位置。
function Assert-PreviewSegment([string] $Name) {
    if ($Name.Length -gt 120 -or $Name -cnotmatch '\A[A-Za-z0-9_@-][A-Za-z0-9_@.-]*\z' -or $Name.EndsWith('.') -or
        $Name -match '\A(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|\z)' -or $Name -match '\A[DF][0-9]{6}\z') {
        throw '无效的目标名称'
    }
}

# 按清单原顺序返回记录。本轮构建按 JS 码元排序，Windows 落盘重名仍需用单独的不区分大小写集合判断。
function Read-PreviewManifest([IO.Stream] $File) {
    $doc = [Text.Json.JsonDocument]::Parse($File)
    try {
        $root = $doc.RootElement
        $items = $root.GetProperty('files')
        # 固定字段数与逐个精确取键共同拒绝重复键、额外字段、缺少字段和错误类型。
        if (@($root.EnumerateObject()).Count -ne 2 -or !$root.GetProperty('version').GetString().Equals($script:productVersion) -or
            $items.GetArrayLength() -notin (1..1024)) { throw '清单头不匹配' }
        $files = [Collections.Generic.List[object]]::new()
        $names = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $bytes = 0L
        $previous = ''
        foreach ($item in $items.EnumerateArray()) {
            # 不经字符串隐式转换读整数，限制总体积，避免解包时写出清单以外的数据量。
            $path = $item.GetProperty('path').GetString()
            $size = $item.GetProperty('size').GetInt64()
            $sha = $item.GetProperty('sha256').GetString()
            if (@($item.EnumerateObject()).Count -ne 3 -or $size -lt 1 -or $size -gt 512MB -or
                $sha -cnotmatch '\A[a-f0-9]{64}\z' -or $path.Length -gt 180) { throw '清单条目不符' }
            # 清单顺序直接决定组件、File 主键及 CAB 内部名，不能先排序纠正错号。
            if ([string]::CompareOrdinal($previous, $path) -ge 0 -or !$names.Add($path)) { throw '文件重名或错号' }
            foreach ($part in $path.Split('/')) { Assert-PreviewSegment $part }
            $previous = $path
            $bytes += $size
            $files.Add(@{ path = $path; size = $size; sha256 = $sha })
        }
        # 空目录回收归首个组件所有。若只核实主程序存在，排序更早的文件就会取得该组件，必须绑定第一项。
        if ($bytes -gt 512MB -or !$files[0].path.Equals('Bandi.exe')) { throw '预览清单范围不符' }
        $manifest = @{ files = $files; bytes = $bytes; names = $names }
    } finally { $doc.Dispose() }
    return $manifest
}

# 只释放本脚本创建的临时查询对象，避免核对完成后数据库或提取出的流仍被 COM 占用。
function Close-PreviewObject($Object) {
    if ($null -ne $Object) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($Object) }
}

# 表名、列名仅来自下面的常量，绝不拼接清单或包内数据。返回按首列精确索引的行，重复键或额外行即失败。
function Read-PreviewRows($Database, [string] $Table, [string[]] $Columns, [int] $Count, [int] $NullColumn = 0) {
    $sql = 'SELECT `' + ($Columns -join '`,`') + '` FROM `' + $Table + '`'
    $view = $Database.OpenView($sql)
    $rows = [Collections.Generic.Dictionary[string,string[]]]::new([StringComparer]::Ordinal)
    try {
        # COM 无返回值的方法也会向 PowerShell 管道送出空项，必须丢弃，防止污染行字典及唯一回执。
        [void]$view.Execute()
        while ($null -ne ($record = $view.Fetch())) {
            try {
                # StringData 把空值映成空串。回收空目录必须核实原始列为 NULL，NullColumn 是从 1 开始的指定列。
                if ($rows.Count -ge $Count) { throw '出现额外记录' }
                if ($NullColumn -and !$record.IsNull($NullColumn)) { throw '应为空的列含有内容' }
                # 逐列保留原文，防止按数值或本机语言宽松比较。
                $row = [string[]]::new($Columns.Count)
                for ($n = 0; $n -lt $Columns.Count; $n++) { $row[$n] = $record.StringData($n + 1) }
                $rows.Add($row[0], $row)
            } finally { Close-PreviewObject $record }
        }
        [void]$view.Close()
    } finally { Close-PreviewObject $view }
    if ($rows.Count -ne $Count) { throw '缺少记录' }
    return $rows
}

# 逐列按码元对照标准行，尤其保留空条件和空外部路径，防止额外逻辑藏在原有标准动作中。
function Assert-PreviewRow($Rows, [string[]] $Expected) {
    $actual = $Rows[$Expected[0]]
    if ($null -eq $actual -or $actual.Length -ne $Expected.Length) { throw '记录缺失' }
    for ($i = 0; $i -lt $Expected.Length; $i++) {
        if (!$Expected[$i].Equals($actual[$i])) { throw '记录不符' }
    }
}

# 产品、包和每个组件必须有独立的标识。仅在内存中判重，回执不输出随机标识。
function Assert-PreviewGuid($Seen, [string] $Value) {
    if ($Value -cnotmatch '\A\{[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}\}\z' -or
        [guid]$Value -eq [guid]::Empty -or !$Seen.Add($Value)) { throw '安装标识不符' }
}

# 独立核实数据库摘要、产品名和已用标识。改名包不能切换模式，x64、无需提升和每用户范围保持不变。
function Assert-PreviewIdentity($Database, $Seen) {
    $summary = $Database.SummaryInformation(0)
    try {
        $expected = @{ 1='1252'; 2='Installation Database'; 3=$script:expectedPackage.Name; 4='Bandi'; 7='x64;1033'
            14='500'; 15='10'; 18=$(if ($ProductMode -ceq '-Workspace') { 'Bandi Workspace' } elseif ($ProductMode.StartsWith('-Candidate',[StringComparison]::Ordinal)) { 'Bandi W20' } else { 'Bandi W19' }); 19='2' }
        foreach ($index in $expected.Keys) {
            if (!$expected[$index].Equals([string]$summary.Property($index))) { throw '安装摘要不符' }
        }
        Assert-PreviewGuid $Seen $summary.Property(9)
    } finally { Close-PreviewObject $summary }
    # 仅保留默认按用户安装所需属性。外加 ALLUSERS 或变更目录的属性都会改变实际范围。
    $fixed = @{ ProductName=$script:expectedPackage.Name; ProductVersion=$script:productVersion; ProductLanguage='1033'
        Manufacturer='Bandi'; INSTALLLEVEL='1'; ARPNOMODIFY='1' }
    # 从第三候选起按本档核对独立升级号。纳入同一个去重集合，拒绝复用为包、产品或组件标识。
    if ($script:expectedPackage.ContainsKey('UpgradeCode')) {
        $fixed.UpgradeCode = $script:expectedPackage.UpgradeCode
        Assert-PreviewGuid $Seen $fixed.UpgradeCode
    }
    $properties = Read-PreviewRows $Database 'Property' @('Property','Value') ($fixed.Count + 1)
    foreach ($name in $fixed.Keys) { Assert-PreviewRow $properties @($name,$fixed[$name]) }
    Assert-PreviewGuid $Seen $properties['ProductCode'][1]
}

# 按清单数量核实媒体和所选产品的功能，返回十一表及标准动作数。额外流、外部媒体或自定义动作均拒绝。
function Assert-PreviewActions($Database, [int] $Count) {
    $names = @('Property','Directory','Feature','Component','FeatureComponents','File','Media',
        'LaunchCondition','InstallExecuteSequence','Registry','RemoveFile')
    if ($ProductMode -ceq '-Workspace') {
        # 快捷方式仅限本包首个被独立核验为 Bandi.exe 的文件。逐列拒绝附加命令、外部图标或替换目录。
        $names += 'Shortcut'
        $fields = @('Shortcut','Directory_','Name','Component_','Target','Arguments','Description','Hotkey','Icon_',
            'IconIndex','ShowCmd','WkDir','DisplayResourceDLL','DisplayResourceId','DescriptionResourceDLL','DescriptionResourceId')
        $shortcuts = Read-PreviewRows $Database 'Shortcut' $fields 1 6
        Assert-PreviewRow $shortcuts @('BandiWorkspaceMenu','ProgramMenuFolder','BANDIS03|Bandi Workspace','C000001',
            '[#F000001]','','','','','','','BandiWorkspaceFolder','','','','')
    }
    $tables = Read-PreviewRows $Database '_Tables' @('Name') $names.Length
    foreach ($name in $names) { Assert-PreviewRow $tables @($name) }
    # _Streams 还包括摘要信息。只允许一个命名固定的柜文件，禁止用附加流藏入其他程序。
    [void](Read-PreviewRows $Database '_Storages' @('Name') 0)
    $streams = Read-PreviewRows $Database '_Streams' @('Name') 2
    Assert-PreviewRow $streams @('Bandi.cab')
    Assert-PreviewRow $streams @( ([char]5 + 'SummaryInformation') )
    $media = Read-PreviewRows $Database 'Media' @('DiskId','LastSequence','DiskPrompt','Cabinet','VolumeLabel','Source') 1
    Assert-PreviewRow $media @('1',$Count,'','#Bandi.cab','','')
    # 明确要求 64 位且只能按用户安装。条件和描述都按固定清单逐字核对。
    $launch = Read-PreviewRows $Database 'LaunchCondition' @('Condition','Description') 1
    $description = $script:expectedPackage.Name + ' requires 64-bit Windows and a per-user installation.'
    Assert-PreviewRow $launch @('VersionNT64 AND NOT ALLUSERS',$description)
    # 功能标识、显示名称和私有根必须属于同一种包，不能只靠摘要名称通过验包。
    $feature = Read-PreviewRows $Database 'Feature' @('Feature','Feature_Parent','Title','Description','Display','Level','Directory_','Attributes') 1
    Assert-PreviewRow $feature @($script:expectedPackage.Feature,'',$script:expectedPackage.Name,'','1','1',$script:expectedPackage.Folder,'8')
    # 检查准许的标准安装动作、空条件和确切顺序。任何其它动作或重复项均不得被计为通过。
    $actions = @{ LaunchConditions=100; CostInitialize=800; FileCost=900; CostFinalize=1000; InstallValidate=1400
        InstallInitialize=1500; ProcessComponents=1600; UnpublishFeatures=1800; RemoveRegistryValues=2600
        RemoveFiles=3500; InstallFiles=4000; WriteRegistryValues=5000
        RegisterProduct=6100; PublishFeatures=6300; PublishProduct=6400; InstallFinalize=6600 }
    if ($ProductMode -ceq '-Workspace') {
        $actions.RemoveShortcuts = 3200
        $actions.CreateShortcuts = 4500
    }
    $sequence = Read-PreviewRows $Database 'InstallExecuteSequence' @('Action','Condition','Sequence') $actions.Count
    foreach ($key in $actions.Keys) { Assert-PreviewRow $sequence @($key,'',$actions[$key]) }
    return @{ tables = $tables.Count; actions = $sequence.Count }
}


# 从所选私有根按清单路径重建目录号并返回文件所属目录。大小写变体和文件占用目录都拒绝。
function Set-PreviewDirectory($Manifest, $Parents, [string[]] $Parts) {
    $parent = $script:expectedPackage.Folder
    $path = ''
    for ($n = 0; $n -lt $Parts.Length - 1; $n++) {
        $part = $Parts[$n]
        $path = if ($path) { "$path/$part" } else { $part }
        if (!$Parents.ContainsKey($path)) {
            # 短名与长名绑定相同的父目录。命名空间共享时必须排除文件与目录、大小写目录别名冲突。
            if (!$Manifest.names.Add($path)) { throw '目标目录重名' }
            # 全大写的目录属性可从命令行重定向。固定小写开头的私有属性，原大写编号只作磁盘短名。
            $id = 'd{0:D6}' -f ($Parents.Count + 1)
            $Parents.Add($path, [string[]]@($id, $parent, "$($id.ToUpperInvariant())|$part"))
        }
        $parent = $Parents[$path][0]
    }
    return $parent
}

# 针对 ICE38，按组件数核实当前模式独有的 HKCU 标记。只查表，禁止机器级、共享键或应用设置。
function Assert-PreviewRegistry($Database, [int] $Count) {
    $rows = Read-PreviewRows $Database 'Registry' @('Registry','Root','Key','Name','Value','Component_') $Count
    for ($index = 1; $index -le $Count; $index++) {
        $key = 'R{0:D6}' -f $index
        $owner = 'C{0:D6}' -f $index
        # Root 必须为 1，值为纯字符串 1。名称和所属组件双向一致，禁止借用其他组件的存在标记。
        Assert-PreviewRow $rows @($key,'1',$script:expectedPackage.Registry,$owner,'1',$owner)
    }
}

# 针对 ICE64，只允许移除首个组件时回收本模式已空的目录。逐层核对清单父目录和根的长短名。
function Assert-PreviewDirectories($Database, $Parents) {
    $count = $Parents.Count + 3
    if ($ProductMode -ceq '-Workspace') { $count++ }
    $dirs = Read-PreviewRows $Database 'Directory' @('Directory','Directory_Parent','DefaultDir') $count
    if ($ProductMode -ceq '-Workspace') { Assert-PreviewRow $dirs @('ProgramMenuFolder','TARGETDIR','.') }
    Assert-PreviewRow $dirs @('TARGETDIR','','SourceDir')
    Assert-PreviewRow $dirs @('LocalAppDataFolder','TARGETDIR','.')
    Assert-PreviewRow $dirs @($script:expectedPackage.Folder,'LocalAppDataFolder',$script:expectedPackage.Destination)
    # 只接受清单目录和本模式根，FileName 必须是真正的空值，InstallMode 必须为 2，禁止通配和安装时删除。
    $columns = @('FileKey','Component_','FileName','DirProperty','InstallMode')
    $removals = Read-PreviewRows $Database 'RemoveFile' $columns ($Parents.Count + 1) 3
    Assert-PreviewRow $removals @('E000000','C000001','',$script:expectedPackage.Folder,'2')
    foreach ($row in $Parents.Values) {
        # 上游按清单首次出现次序生成小写 d 编号。回收行必须指回同一私有编号，不能选中外层目录。
        Assert-PreviewRow $dirs $row
        $key = 'E' + $row[0].Substring(1)
        Assert-PreviewRow $removals @($key,'C000001','',$row[0],'2')
    }
}

# 从清单推导文件、组件和标记行，确保每份内容只有一个固定落点并只属于本模式的功能。
function Assert-PreviewFiles($Database, $Manifest, $Seen) {
    $count = $Manifest.files.Count
    $files = Read-PreviewRows $Database 'File' @('File','Component_','FileName','FileSize','Version','Language','Attributes','Sequence') $count
    $components = Read-PreviewRows $Database 'Component' @('Component','ComponentId','Directory_','Attributes','Condition','KeyPath') $count
    $links = Read-PreviewRows $Database 'FeatureComponents' @('Component_','Feature_') $count
    $parents = [Collections.Generic.Dictionary[string,string[]]]::new([StringComparer]::Ordinal)
    for ($index = 1; $index -le $count; $index++) {
        # 同一序号对应唯一媒体成员、全局短名和 64 位组件。版本、语言和安装条件本包不另行指定。
        $entry = $Manifest.files[$index - 1]
        $parts = $entry.path.Split('/')
        $parent = Set-PreviewDirectory $Manifest $parents $parts
        $file = 'F{0:D6}' -f $index
        $component = 'C{0:D6}' -f $index
        # 逐列绑定相对目的地，即使同名文件大小一致、同一组件被替换或键路径互换也不允许通过。
        Assert-PreviewRow $files @($file,$component,"$file|$($parts[-1])",$entry.size,'','','16384',$index)
        $guid = $components[$component][1]
        Assert-PreviewGuid $Seen $guid
        # 260 为 x64 与注册表键路径两位。使用文件作当前用户目录的键路径会丢失按用户判定组件的依据。
        $marker = 'R{0:D6}' -f $index
        Assert-PreviewRow $components @($component,$guid,$parent,'260','',$marker)
        Assert-PreviewRow $links @($component,$script:expectedPackage.Feature)
    }
    $script:phase = '当前用户组件标记'
    Assert-PreviewRegistry $Database $count
    $script:phase = '目录与空目录回收'
    Assert-PreviewDirectories $Database $parents
}

# 只提取已核实的单卷流。ReadStream 的格式 1 每字节返回一个字符，严格按 0..255 还原并拒绝短读。
function Copy-PreviewCabinet($Database, [IO.Stream] $Target) {
    $view = $Database.OpenView('SELECT `Data` FROM `_Streams` WHERE `Name` = ''Bandi.cab''')
    $record = $null
    try {
        [void]$view.Execute()
        $record = $view.Fetch()
        $left = $record.DataSize(1)
        if ($left -lt 36 -or $left -gt 600MB) { throw '压缩流大小异常' }
        # 不能通过本机 ANSI 代码页再编码。指定单字节编码并让所有越界字符报错，分块限制峰值占用。
        $latin = [Text.Encoding]::GetEncoding(28591, [Text.EncoderFallback]::ExceptionFallback, [Text.DecoderFallback]::ExceptionFallback)
        while ($left -gt 0) {
            $length = [Math]::Min(1MB, $left)
            $piece = $record.ReadStream(1, $length, 1)
            if ($piece.Length -ne $length) { throw '压缩流不完整' }
            $Target.Write($latin.GetBytes($piece), 0, $length)
            $left -= $length
        }
        # 视图前已核实该流唯一。提交输出到独立新文件，绝不写数据库。
        $Target.Flush()
        [void]$view.Close()
    } finally {
        Close-PreviewObject $record
        Close-PreviewObject $view
    }
}

# 只以 OpenDatabase 的 0 模式打开新建包。全部表通过后才允许提取流，失败仍按从属顺序释放对象。
function Read-PreviewDatabase([string] $Path, $Manifest, [IO.Stream] $Cabinet) {
    $installer = New-Object -ComObject WindowsInstaller.Installer
    $db = $null
    try {
        $db = $installer.OpenDatabase($Path, 0)
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        $script:phase = '产品与安装范围'
        Assert-PreviewIdentity $db $seen
        # 未知动作、额外媒体和错误投递都应在外部解压程序运行之前被拦截。
        $script:phase = '媒体与允许动作'
        $result = Assert-PreviewActions $db $Manifest.files.Count
        $script:phase = '目录与组件'
        Assert-PreviewFiles $db $Manifest $seen
        $script:phase = '只读提取压缩流'
        Copy-PreviewCabinet $db $Cabinet
    } finally {
        Close-PreviewObject $db
        Close-PreviewObject $installer
    }
    return $result
}

# 只接受标准单卷 MSZIP。先从头部读取文件和分块位置，禁止前后关联柜、保留扩展和跨卷续写。
function Read-PreviewFolders([IO.BinaryReader] $Reader, [int] $Count) {
    if ($Reader.ReadUInt32() -ne 0x4643534D -or $Reader.ReadUInt32() -ne 0 -or
        $Reader.ReadUInt32() -ne $Reader.BaseStream.Length -or $Reader.ReadUInt32() -ne 0) { throw '压缩头不符' }
    $start = $Reader.ReadUInt32()
    if ($Reader.ReadUInt32() -ne 0 -or $Reader.ReadUInt16() -ne 0x0103) { throw '压缩版本不符' }
    # 固定头长 36 字节，每个 CFFOLDER 8 字节。禁用附加数据时文件表必须紧随分组表。
    $countFolders = $Reader.ReadUInt16()
    if ($countFolders -lt 1 -or $countFolders -gt $Count -or $start -ne 36 + 8 * $countFolders -or
        $Reader.ReadUInt16() -ne $Count -or $Reader.ReadUInt16() -ne 0) { throw '压缩数量不符' }
    [void]$Reader.ReadUInt16()
    if ($Reader.ReadUInt16() -ne 0) { throw '非首卷' }
    # 分组允许多个，解压总量必须与清单中该组连续文件的总量一致。
    $folders = [Collections.Generic.List[object]]::new()
    for ($n = 0; $n -lt $countFolders; $n++) {
        $folder = @{ start = $Reader.ReadUInt32(); blocks = $Reader.ReadUInt16(); bytes = 0L }
        if (!$folder.blocks -or $Reader.ReadUInt16() -ne 1) { throw '非标准 MSZIP 分组' }
        $folders.Add($folder)
    }
    return ,$folders
}

# 每个 CFDATA 块包含校验值、压缩长度、展开长度及 MSZIP 标记。按边界核清实际覆盖量，拒绝重叠或多余数据。
function Assert-PreviewBlocks([IO.BinaryReader] $Reader, $Folders) {
    foreach ($folder in $Folders) {
        if ($Reader.BaseStream.Position -ne $folder.start -or !$folder.bytes) { throw '压缩分组位置异常' }
        $bytes = 0L
        for ($n = 0; $n -lt $folder.blocks; $n++) {
            # 校验和由系统解压器复核，最终内容另以清单 SHA-256 确认。单块原始长度最多 32 KiB。
            [void]$Reader.ReadUInt32()
            $packed = $Reader.ReadUInt16()
            $plain = $Reader.ReadUInt16()
            if ($packed -le 2 -or $plain -lt 1 -or $plain -gt 32KB -or
                $Reader.ReadUInt16() -ne 0x4B43) { throw '压缩块异常' }
            # 越过本块的剩余压缩内容后必须落在文件内，最后一块还须精确到末尾。
            $Reader.BaseStream.Position += $packed - 2
            $bytes += $plain
            if ($bytes -gt $folder.bytes) { throw '压缩块展开越界' }
        }
        if ($bytes -ne $folder.bytes) { throw '压缩分组不完整' }
    }
    if ($Reader.BaseStream.Position -ne $Reader.BaseStream.Length) { throw '压缩末尾异常' }
}

# 在系统展开前逐字节核对 CFFILE 名称、终止符和映射。CAB 中只允许扁平的 F000001 等编号，不传入清单路径。
function Assert-PreviewCabinet([IO.Stream] $File, $Manifest) {
    $File.Position = 0
    $reader = [IO.BinaryReader]::new($File, [Text.Encoding]::ASCII, $true)
    try {
        $folders = Read-PreviewFolders $reader $Manifest.files.Count
        $last = 0
        for ($index = 1; $index -le $Manifest.files.Count; $index++) {
            # 禁止跨卷标记、跨组回跳、文件范围重叠或膨胀超出预核尺寸。
            $size = $reader.ReadUInt32()
            $offset = $reader.ReadUInt32()
            $number = $reader.ReadUInt16()
            if ($number -lt $last -or $number -ge $folders.Count -or $offset -ne $folders[$number].bytes -or
                $size -ne $Manifest.files[$index - 1].size) { throw '压缩文件范围异常' }
            # 跳过 DOS 日期与时间，拒绝自动执行标记和额外文件属性。固定八字节包含末尾零字节。
            [void]$reader.ReadUInt32()
            if ($reader.ReadUInt16() -notin 0,32) { throw '压缩文件属性异常' }
            $name = [Text.Encoding]::ASCII.GetString($reader.ReadBytes(8))
            if (!$name.Equals(('F{0:D6}' -f $index) + [char]0)) { throw '压缩成员异常' }
            $folders[$number].bytes += $size
            $last = $number
        }
        Assert-PreviewBlocks $reader $folders
    } finally { $reader.Dispose() }
}


# 仅在通过成员名和尺寸核对后调用系统自身的解压程序，禁用 shell、搜索路径和交互输入，不加载任何包中程序。
function Expand-PreviewCabinet([string] $Folder, [int] $Count) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = [IO.Path]::Combine([Environment]::SystemDirectory, 'expand.exe')
    $start.WorkingDirectory = $Folder
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.RedirectStandardInput = $true
    # 单件时 expand 把目录解释成同名输出，出现“源与目标相同”却返回零。仅该边界给出已核实的唯一固定编号。
    $target = if ($Count -eq 1) { 'F000001' } else { '.' }
    foreach ($arg in @('Bandi.cab','-F:*',$target)) { $start.ArgumentList.Add($arg) }
    $proc = [Diagnostics.Process]::Start($start)
    try {
        $proc.StandardInput.Close()
        $stdout = $proc.StandardOutput.BaseStream.CopyToAsync([IO.Stream]::Null)
        $stderr = $proc.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
        # 不透传工具日志或绝对路径。异常超时只结束刚创建的解压进程，拒绝核对未完成的目录。
        if (!$proc.WaitForExit(120000)) {
            $proc.Kill()
            $proc.WaitForExit()
            throw '展开超时'
        }
        [Threading.Tasks.Task]::WaitAll(@($stdout, $stderr))
        if ($proc.ExitCode -ne 0) { throw '展开失败' }
    } finally { $proc.Dispose() }
}

# 展开目录仅接受标准 CAB 和纯编号常规文件。核对和释放时都须重新检查所在目录与实际成员，拒绝链接和子目录。
function Get-PreviewOutputs([string] $Folder, [int] $Count) {
    Assert-PreviewStage $Stage
    if (![IO.Path]::GetDirectoryName($Folder).Equals($Stage) -or [IO.Path]::GetFileName($Folder) -cnotmatch '\Acheck-[a-f0-9]{32}\z' -or
        ([IO.File]::GetAttributes($Folder) -band [IO.FileAttributes]::ReparsePoint)) { throw '展开目录改变' }
    $entries = [IO.Directory]::GetFileSystemEntries($Folder)
    foreach ($path in $entries) {
        # 只允许当前清单的编号。即使输出中混入了其它普通文件，也不可在清理时将其删除。
        $name = [IO.Path]::GetFileName($path)
        if (([IO.File]::GetAttributes($path) -band ([IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Directory)) -or
            (!$name.Equals('Bandi.cab') -and ($name -cnotmatch '\AF[0-9]{6}\z' -or
            [int]$name.Substring(1) -lt 1 -or [int]$name.Substring(1) -gt $Count))) { throw '出现未预期的条目' }
    }
    return ,$entries
}

# 由编号回到清单条目，完整读入哈希计算，拒绝同长度内容替换。返回经过逐文件复核的实数。
function Measure-PreviewContents([string] $Folder, $Manifest) {
    $outputs = Get-PreviewOutputs $Folder $Manifest.files.Count
    if ($outputs.Count -ne $Manifest.files.Count + 1) { throw '展开数量不匹配' }
    $checked = 0
    foreach ($entry in $Manifest.files) {
        # 文件名完全从序号推导，不使用包内文字拼接目标路径。
        $path = [IO.Path]::Combine($Folder, ('F{0:D6}' -f ($checked + 1)))
        $inputFile = Open-PreviewInput $path $entry.size
        try {
            if ($inputFile.Length -ne $entry.size -or !(Get-PreviewDigest $inputFile).Equals($entry.sha256)) {
                throw '展开内容不符'
            }
            $checked++
        } finally { $inputFile.Dispose() }
    }
    return $checked
}

# 为本次验证单独新建目录，CAB 写出后仍保持文件只读共享锁。只清理该目录内已核对的临时副本，绝不递归删除。
function Test-PreviewContents([string] $Path, $Manifest) {
    $dir = [IO.Path]::Combine($Stage, ('check-' + [guid]::NewGuid().ToString('N')))
    [void](New-Item -Path $dir -ItemType Directory)
    try {
        $cabPath = [IO.Path]::Combine($dir, 'Bandi.cab')
        $copy = [IO.File]::Open($cabPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        try {
            $result = Read-PreviewDatabase $Path $Manifest $copy
            $result.cabinetBytes = $copy.Length
            $result.cabinetSha256 = Get-PreviewDigest $copy
        } finally { $copy.Dispose() }
        # 写句柄未关闭时系统解压器可能零退出却不产生文件。切换到只读锁后先校验副本未被替换，仍须逐份查输出。
        $cab = Open-PreviewInput $cabPath $result.cabinetBytes
        try {
            $script:phase = '压缩成员与分块'
            if ($cab.Length -ne $result.cabinetBytes -or !(Get-PreviewDigest $cab).Equals($result.cabinetSha256)) {
                throw '压缩流副本改变'
            }
            # 原包只读，解压工具只接触已经核过名称、尺寸、分组和单卷属性的独立副本。
            Assert-PreviewCabinet $cab $Manifest
            $script:phase = '系统静态展开'
            Expand-PreviewCabinet $dir $Manifest.files.Count
        } finally { $cab.Dispose() }
        # 无论成功与否，先复检临时目录的所有成员；发现未知条目即保留现场并报错。
        $script:phase = '展开文件逐项核对'
        $result.verified = Measure-PreviewContents $dir $Manifest
    } finally {
        $outputs = Get-PreviewOutputs $dir $Manifest.files.Count
        foreach ($file in $outputs) { [IO.File]::Delete($file) }
        [IO.Directory]::Delete($dir, $false)
    }
    return $result
}

# 从当前临时根只接受所选模式的清单和包。读锁释放后返回一份脱敏回执，不含本机路径和随机标识。
function Test-PreviewStage {
    Assert-PreviewStage $Stage
    $script:phase = '清单与测试包'
    # 多个包同处一根会让验包人误用另一份结果。只检查临时根的包名，不跟随子目录或从文件名猜测模式。
    $packages = @([IO.Directory]::EnumerateFileSystemEntries($Stage,'*.msi'))
    if ($packages.Count -ne 1 -or ![IO.Path]::GetFileName($packages[0]).Equals($script:expectedPackage.File)) {
        throw '测试包名称或模式不符'
    }
    $source = Open-PreviewInput ([IO.Path]::Combine($Stage, 'manifest.json')) 1MB
    try {
        $manifest = Read-PreviewManifest $source
        $path = [IO.Path]::Combine($Stage, $script:expectedPackage.File)
        $package = Open-PreviewInput $path 640MB
        try {
            # 仅全部表、柜内项和展开字节都通过时，回执才可以声明固定平台和作用域。
            $checks = Test-PreviewContents $path $manifest
            $result = [ordered]@{
                ok = $true; version = $script:productVersion; arch = 'x64'; scope = 'per-user'; root = $script:expectedPackage.Root
                files = $manifest.files.Count; bytes = $manifest.bytes; verified = $checks.verified
                cabinetBytes = $checks.cabinetBytes; cabinetSha256 = $checks.cabinetSha256
                msiBytes = $package.Length; msiSha256 = Get-PreviewDigest $package
                tables = $checks.tables; actions = $checks.actions; customActions = 0
            }
        } finally { $package.Dispose() }
    } finally { $source.Dispose() }
    return $result
}

try {
    $proof = Test-PreviewStage
    [Console]::Out.WriteLine(($proof | ConvertTo-Json -Compress -Depth 4))
} catch {
    # COM 和系统异常可能含完整路径与本机信息，失败固定在阶段内，不把原始异常带入归档。
    [Console]::Error.WriteLine("Windows 测试包静态核验失败（$script:phase）")
    exit 1
}
