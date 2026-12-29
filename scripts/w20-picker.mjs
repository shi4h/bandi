import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {lstatSync,readdirSync,realpathSync} from 'node:fs'
import {join} from 'node:path'

// 桌面入口锁定系统选框，不能用覆盖 dialog 或注入路径的办法代替。仅从本进程主窗查它的活动模态框，
// 对照父窗、进程、标题、默认地址与唯一确认按钮。不枚举桌面、不切前台、不发送按键，也不处理取消后的下一扇窗口。
const picker=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
# 首轮原生对话框核对只见通用拒绝。用固定数字区分中止点，不记录系统窗口属性、匿名输入与脚本异常。
$stage=26
try {
  $scope=ConvertFrom-Json -InputObject ([Console]::In.ReadLine())
  $owner=[intptr]([long]$scope.owner)
  $expected=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($scope.target))
  # 固定角色决定本批选框标题与文件名。保存只接受同一工作区默认的 v3 目标，拒绝提供任意名称或按键。
  $stage=50
  $directory=$scope.role -ceq 'parent'
  $saving=$scope.role -cin @('new','replace')
  $title=switch -CaseSensitive ($scope.role) {
    'parent' {'选择虚构项目父目录'}
    'one' {'选择本地资料（最多 8 份）'}
    'question' {'选择本地资料（最多 8 份）'}
    'review' {'重选本次任务引用的全部原件'}
    'redo' {'重选本次任务引用的全部原件'}
    'custom' {'选择本地资料（最多 8 份）'}
    'customReview' {'重选本次任务引用的全部原件'}
    'monday' {'选择当时引用的原件，仅核对该版本和位置'}
    'wednesday' {'选择当时引用的原件，仅核对该版本和位置'}
    'sheet' {'选择当时引用的原件，仅核对该版本和位置'}
    'new' {'选择 Markdown 导出位置，稍后核对再写入'}
    'replace' {'选择 Markdown 导出位置，稍后核对再写入'}
    default {exit 51}
  }
  $stage=26
  Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class BandiDialogOwner {
  [DllImport("user32.dll")] public static extern IntPtr GetLastActivePopup(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h,uint cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h,uint flags);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h,int id);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr hwnd,uint msg,IntPtr w,System.Text.StringBuilder l,uint flags,uint ms,out IntPtr size);
  // 取当前保存框内唯一的文件名值。不同版本的 IFileDialog 可能为 Edit 暴露 TextPattern 而不提供 ValuePattern。
  public static string FileName(IntPtr h,IntPtr parent,uint process) {
    uint owner; IntPtr size;
    if(h==IntPtr.Zero || GetAncestor(h,2)!=parent || GetWindowThreadProcessId(h,out owner)==0 ||
       owner!=process || !IsWindowVisible(h) || !IsWindowEnabled(h))return "";
    var buf=new System.Text.StringBuilder(64);
    if(GetClassName(h,buf,64)==0 || buf.ToString()!="Edit")return "";
    buf.Length=0;
    return SendMessageTimeout(h,13,(IntPtr)64,buf,2,450,out size)==IntPtr.Zero?"":buf.ToString();
  }
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,System.Text.StringBuilder buf,int size);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd,uint msg,IntPtr w,IntPtr l);
}
'@
  # 只检查调用方指定的主窗口及其原生选择框。句柄失效、所属进程变化或遇到其他弹窗立即拒绝。
  function Assert-BandiProcess([intptr]$window) {
    [uint32]$number=0
    if($window -eq [intptr]::Zero -or ![BandiDialogOwner]::GetWindowThreadProcessId($window,[ref]$number) -or
       $number -ne $scope.process){throw 'owner'}
  }
  # 一次绑定后不重选窗口。只接受本主窗独占的同进程模态框，主窗自身应由系统暂时禁用。
  function Assert-BandiDialog([intptr]$dialog) {
    $script:stage=28
    Assert-BandiProcess $owner
    $script:stage=29
    Assert-BandiProcess $dialog
    if([BandiDialogOwner]::GetLastActivePopup($owner) -ne $dialog){exit 30}
    # 选框可能有同一应用的中间所有者。首轮只认直属导致 31。必须逐层核本进程，且本主窗是唯一根。
    if([BandiDialogOwner]::GetAncestor($dialog,3) -ne $owner){exit 31}
    $cursor=$dialog
    for($depth=0;$depth -lt 4 -and $cursor -ne $owner;$depth++){
      $cursor=[BandiDialogOwner]::GetWindow($cursor,4)
      Assert-BandiProcess $cursor
    }
    if($cursor -ne $owner){exit 37}
    if([BandiDialogOwner]::IsWindowEnabled($owner)){exit 32}
  }
  $stage=27
  $watch=[Diagnostics.Stopwatch]::StartNew()
  do {
    Assert-BandiProcess $owner
    $dialog=[BandiDialogOwner]::GetLastActivePopup($owner)
    if($dialog -ne $owner){break}
    if($watch.ElapsedMilliseconds -gt 6500){exit 21}
    Start-Sleep -Milliseconds 50
  } while($true)
  Assert-BandiDialog $dialog
  $stage=33
  $window=[Windows.Automation.AutomationElement]::FromHandle($dialog)
  # 原生窗口可先于系统辅助树建成。只等同一窗口的完整标题，不能确认未命名的中间窗口。
  while(($window.Current.ClassName -ne '#32770' -or $window.Current.Name -cne $title) -and $watch.ElapsedMilliseconds -lt 3400){
    Start-Sleep -Milliseconds 80
    Assert-BandiDialog $dialog
    $window=[Windows.Automation.AutomationElement]::FromHandle($dialog)
  }
  if($window.Current.ClassName -ne '#32770'){exit 38}
  if($window.Current.Name -cne $title){exit 22}
  # 只查询本弹窗中的地址栏和系统确认按钮。目录须逐字一致，不能凭同名末级目录、对话框位置或默认焦点确认。
  $stage=34
  $tree=[Windows.Automation.TreeScope]::Descendants
  # 系统把地址栏暴露为 ToolbarWindow32，但其辅助类型并非 ToolBar，按类型过滤会漏掉唯一地址。
  # 同一进程的窗口类、地址标题和完整物理路径必须全部吻合，不能按末级目录、按钮顺序或窗口区域猜测。
  $bar=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ClassNameProperty,'ToolbarWindow32')
  $addresses=@($window.FindAll($tree,$bar) | Where-Object {
    $_.Current.ProcessId -eq $scope.process -and $_.Current.ClassName -ceq 'ToolbarWindow32' -and
      $_.Current.Name -cmatch ('^(地址|Address)[:：]\s*'+[regex]::Escape($expected)+'$')
  })
  if($addresses.Count -ne 1){exit 23}
  if($saving){
    # 首轮 62 在读取保存框辅助值时中止。仅由辅助树定位文件名编辑框，按同进程原生句柄读值两次。
    $stage=62
    $edit=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ClassNameProperty,'Edit')
    $fields=@($window.FindAll($tree,$edit)|Where-Object {
      $_.Current.ProcessId -eq $scope.process -and $_.Current.IsEnabled -and !$_.Current.IsOffscreen -and
      ($_.Current.AutomationId -ceq '1001' -or $_.Current.Name -match '^(文件名|File name)')
    })
    if(!$fields.Count){exit 74}
    if($fields.Count -ne 1){exit 75}
    $stage=63
    $file=[intptr]$fields[0].Current.NativeWindowHandle
    $name=[BandiDialogOwner]::FileName($file,$dialog,$scope.process)
    if($name -cnotin @('文档-v3.md','文档-v3')){exit 63}
  }
`
// 打开文件与保存文件分属两个互斥原生窗口。仅打开资料时载入多选代码，避免脚本超过系统命令长度。
const selectDocuments=String.raw`
  if(!$directory){
    # 新版系统把文件名框的属性交给不同层级的辅助控件。前三批无法唯一认定编辑框，
    # 直接从本窗文件列表逐件选择，并在确认前反查所有选中项，避免把搜索框或其他目录带入操作。
    $stage=52
    $item=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::ListItem)
    $targets=@('周一例会.md')
    if($scope.role -cne 'one'){$targets+=@('周三评审.md','本周任务清单.xlsx')}
    if($scope.role -cin @('custom','customReview')){$targets=@('飞舟周一.md','飞舟周三.md','本周任务清单.xlsx')}
    if($scope.role -ceq 'monday'){$targets=@('飞舟周一.md')}
    if($scope.role -ceq 'wednesday'){$targets=@('飞舟周三.md')}
    if($scope.role -ceq 'sheet'){$targets=@('本周任务清单.xlsx')}
    # 试验工具已核定本轮全部文件名。扩展名隐藏时仍然只接受精确的唯一主文件名。
    $selection=@()
    foreach($name in $targets){
      $short=[IO.Path]::GetFileNameWithoutExtension($name)
      do {
        Assert-BandiDialog $dialog
        $stage=53
        $found=@($window.FindAll($tree,$item)|Where-Object {
          $_.Current.ProcessId -eq $scope.process -and $_.Current.IsEnabled -and !$_.Current.IsOffscreen -and
           ($_.Current.Name -ceq $name -or $_.Current.Name -ceq $short)
        })
        if($found.Count -ne 0){break}
        Start-Sleep -Milliseconds 100
      }while($watch.ElapsedMilliseconds -lt 4500)
      if($found.Count -ne 1){exit 54}
      # 只作用于当前文件视图。重复同名项与分属不同列表的项不能合并确认。
      $stage=55
      $pattern=$found[0].GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern)
      $container=$pattern.Current.SelectionContainer
      if(!$selection.Count){
        $list=$container
        $pattern.Select()
      }else{
        if(![Windows.Automation.Automation]::Compare($container,$list)){exit 56}
        $pattern.AddToSelection()
      }
      $selection+=$pattern
    }
    $stage=57
    $all=$list.GetCurrentPattern([Windows.Automation.SelectionPattern]::Pattern)
    if($all.Current.GetSelection().Count -ne $targets.Count){exit 58}
  }
`

const actionButton=String.raw`
  # 新版系统的确认按钮可能暴露为拆分按钮。用原生 IDOK 唯一种类确认所属关系，不按文本遍历其他控件。
  $stage=35
  $control=[BandiDialogOwner]::GetDlgItem($dialog,1)
  if($control -eq [IntPtr]::Zero){exit 24}
  Assert-BandiProcess $control
  if([BandiDialogOwner]::GetAncestor($control,2) -ne $dialog -or [BandiDialogOwner]::GetDlgCtrlID($control) -ne 1){exit 39}
  if(![BandiDialogOwner]::IsWindowEnabled($control) -or ![BandiDialogOwner]::IsWindowVisible($control)){exit 40}
  $stage=43
  $action=[Windows.Automation.AutomationElement]::FromHandle($control)
  if($action.Current.ProcessId -ne $scope.process -or !$action.Current.IsEnabled -or $action.Current.IsOffscreen){exit 41}
  $label=if($directory){'^(选择文件夹|Select Folder)(\(&?[A-Za-z]\))?$'}else{'^(打开|Open)(\(&?[A-Za-z]\))?$'}
  if($saving){$label='^(保存|Save)(\(&?[A-Za-z]\))?$'}
  if($action.Current.Name -notmatch $label){exit 42}
  # 系统按钮不保证提供 InvokePattern。仅对已绑定的原生 Button 发一次定向点击，不向桌面或前台窗口发送输入。
  $class=[Text.StringBuilder]::new(64)
  if(![BandiDialogOwner]::GetClassName($control,$class,64) -or $class.ToString() -ne 'Button'){exit 44}
  Assert-BandiDialog $dialog
  if($addresses[0].Current.Name -cnotmatch ('^(地址|Address)[:：]\s*'+[regex]::Escape($expected)+'$')){exit 25}
  if($window.Current.Name -cne $title){exit 59}
  if($saving){
    if([BandiDialogOwner]::FileName($file,$dialog,$scope.process) -cne $name){exit 64}
  }elseif(!$directory){
    if($all.Current.GetSelection().Count -ne $targets.Count){exit 60}
    foreach($part in $selection){if(!$part.Current.IsSelected){exit 61}}
  }
  $stage=36
  if([BandiDialogOwner]::GetDlgItem($dialog,1) -ne $control){exit 45}
  if(![BandiDialogOwner]::PostMessage($control,0x00f5,[IntPtr]::Zero,[IntPtr]::Zero)){exit 46}
`

// 仅重新选择已有导出目标时载入，初次新建与全部资料打开流程没有操作系统替换提示的能力。
const replacement=String.raw`
  if($scope.role -ceq 'replace'){
    # Windows 可能在回到应用预览前再次询问已有文件。仅允许紧接原保存框的系统询问，绝不替应用确认覆盖。
    $stage=65
    $watch.Restart()
    do {
      Assert-BandiProcess $owner
      $prompt=[BandiDialogOwner]::GetLastActivePopup($owner)
      if($prompt -eq $owner -and [BandiDialogOwner]::IsWindowEnabled($owner)){exit 0}
      if($prompt -ne $owner -and $prompt -ne $dialog){break}
      if($watch.ElapsedMilliseconds -gt 5000){exit 66}
      Start-Sleep -Milliseconds 50
    }while($true)
    Assert-BandiDialog $prompt
    $stage=67
    if([BandiDialogOwner]::GetWindow($prompt,4) -ne $dialog){exit 68}
    $alert=[Windows.Automation.AutomationElement]::FromHandle($prompt)
    # 模态确认可能在创建后才挂接文字和按钮，等待同一询问形成。不能因为文本未出现改用确认热键。
    Start-Sleep -Milliseconds 250
    Assert-BandiDialog $prompt
    $stage=69
    if($alert.Current.ClassName -cne '#32770' -or $alert.Current.Name -notin @('确认另存为','Confirm Save As')){exit 69}
    # 系统确认必须完整标明同一份稿件。先识别固定提示，再绑定唯一的同进程肯定按钮。
    $stage=47
    $text=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Text)
    $words=($alert.FindAll($tree,$text)|ForEach-Object {$_.Current.Name}) -join ''
    if(($words -replace '\s','') -notmatch '^文档-v3(\.md)?(已存在[。.](((您|你)?(是否|确定)要替换它)|((您|你)?要替换它[吗么]))[？?]|alreadyexists\.Doyouwanttoreplaceit\?)$'){exit 70}
    # 67/48/77/84/85 先后暴露直接子窗、控件类型与编号不能作为系统操作能力。只在本次询问下识别两个确定选项。
    $positive='^\s*&?(是|Yes)\s*(\(&?Y\))?\s*$'
    $negative='^\s*&?(否|No)\s*(\(&?N\))?\s*$'
    $watch.Restart()
    do {
      Assert-BandiDialog $prompt
      $stage=76
      $all=@($alert.FindAll($tree,[Windows.Automation.Condition]::TrueCondition)|Where-Object {$_.Current.ProcessId -eq $scope.process})
      $yes=@($all|Where-Object {$_.Current.Name -match $positive})
      $no=@($all|Where-Object {$_.Current.Name -match $negative})
      if($yes.Count -and $no.Count){break}
      Start-Sleep -Milliseconds 100
    }while($watch.ElapsedMilliseconds -lt 2000)
    if($yes.Count -ne 1 -or $no.Count -ne 1){exit 77}
    $choice=$yes[0]
    $other=$no[0]
    # 只查同一确认窗下的两项，状态分类不收集文本或路径。根窗口、所属进程、可见与可用性必须一致。
    $stage=78
    if([Windows.Automation.Automation]::Compare($choice,$other)){exit 78}
    foreach($node in @($choice,$other)){
      if(!$node.Current.IsEnabled -or $node.Current.IsOffscreen -or $node.Current.ProcessId -ne $scope.process){exit 79}
      $part=[intptr]$node.Current.NativeWindowHandle
      if($part -eq [intptr]::Zero){continue}
      Assert-BandiProcess $part
      if([BandiDialogOwner]::GetAncestor($part,2) -ne $prompt){exit 80}
    }
    # 在任何实际操作之前先查 UIA 是否为两项都提供调用能力。失败或不匹配不得在点过一次后改用另一种动作。
    $stage=81
    $can=$null
    $deny=$null
    $pattern=[Windows.Automation.InvokePattern]::Pattern
    $supports=$choice.TryGetCurrentPattern($pattern,[ref]$can)
    if($supports -ne $other.TryGetCurrentPattern($pattern,[ref]$deny)){exit 81}
    if(!$supports){
      # 只在不支持 InvokePattern 时用系统公开的旧版辅助接口。两个控件必须能分别反查到同一对 UIA 对象。
      $stage=82
      $a=[intptr]$choice.Current.NativeWindowHandle
      $b=[intptr]$other.Current.NativeWindowHandle
      if(!$a.ToInt64() -or !$b.ToInt64() -or $a -eq $b){exit 82}
      foreach($node in @($choice,$other)){
        $bound=[Windows.Automation.AutomationElement]::FromHandle([intptr]$node.Current.NativeWindowHandle)
        if(![Windows.Automation.Automation]::Compare($node,$bound)){exit 83}
      }
      # 不取辅助接口的名称、文本、路径和默认动作说明。只接受系统报告的可见可用按键，并反查原句柄。
      $stage=84
      Add-Type -ReferencedAssemblies Accessibility -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Accessibility;
public static class BandiOption {
  [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr h,uint id,ref Guid iid,[MarshalAs(UnmanagedType.Interface)]out IAccessible obj);
  [DllImport("oleacc.dll")] static extern int WindowFromAccessibleObject(IAccessible obj,out IntPtr h);
  // 第七轮 88 说明可查询的辅助角色未必能执行默认动作。这里只返回按键证据，不把 COM 对象交给脚本执行。
  public static bool Button(IntPtr h) {
    var iid=typeof(IAccessible).GUID;
    IAccessible obj; IntPtr bound;
    // OBJID_CLIENT 的角色必须为 ROLE_SYSTEM_PUSHBUTTON，不接受文本、容器、链接或不可操作的子层。
    if(AccessibleObjectFromWindow(h,0xfffffffc,ref iid,out obj)!=0 || obj==null ||
      WindowFromAccessibleObject(obj,out bound)!=0 || h!=bound)return false;
    return Convert.ToInt32(obj.get_accRole(0))==43 && (Convert.ToInt32(obj.get_accState(0))&0x18001)==0;
  }
}
'@
      $stage=85
      if(![BandiOption]::Button($a) -or ![BandiOption]::Button($b)){
        # 诊断仅保留封闭类别，区分标准命令号、同类控件或异构控件，不提交实际编号与名称。
        if([BandiDialogOwner]::GetDlgCtrlID($a) -eq 6 -and [BandiDialogOwner]::GetDlgCtrlID($b) -eq 7){exit 71}
        if($choice.Current.ControlType.Id -eq $other.Current.ControlType.Id){exit 72}
        exit 73
      }
    }
    # 只消费一次当前询问。失焦、换窗、换件或任一项失效即止，调用后绝不重试。
    Assert-BandiDialog $prompt
    $stage=86
    if((($alert.FindAll($tree,$text)|ForEach-Object {$_.Current.Name}) -join '') -cne $words){exit 86}
    if([BandiDialogOwner]::GetWindow($prompt,4) -ne $dialog -or $choice.Current.Name -notmatch $positive -or
      $other.Current.Name -notmatch $negative -or !$choice.Current.IsEnabled -or $choice.Current.IsOffscreen -or
      !$other.Current.IsEnabled -or $other.Current.IsOffscreen){exit 86}
    if($supports){
      $stage=87
      $can.Invoke()
    }else{
      # 只有无 InvokePattern 且两个独立按钮已反查原件时才能走此路。逐个重核进程、根与句柄，只向肯定按钮投递一次 BM_CLICK。
      if([intptr]$choice.Current.NativeWindowHandle -ne $a -or [intptr]$other.Current.NativeWindowHandle -ne $b){exit 86}
      foreach($part in @($a,$b)){
        Assert-BandiProcess $part
        if([BandiDialogOwner]::GetAncestor($part,2) -ne $prompt -or ![BandiOption]::Button($part)){exit 86}
      }
      Assert-BandiDialog $prompt
      $stage=88
      if(![BandiDialogOwner]::PostMessage($a,0x00f5,[IntPtr]::Zero,[IntPtr]::Zero)){exit 88}
      # 定向消息排队不代表确认已经处理。只观察原窗退出，不抢焦点，不操作另一个对话框，也不再点。
      $stage=89
      $watch.Restart()
      while([BandiDialogOwner]::GetLastActivePopup($owner) -eq $prompt){
        if($watch.ElapsedMilliseconds -gt 3000){exit 89}
        Start-Sleep -Milliseconds 60
      }
    }
  }
`

/** 按用途生成唯一固定模板，供原窗驱动和离线检查共用。返回编码文本，不启动进程，不接收或暴露本机目录。 */
export function pickerCode(role){
  const save=role==='new'||role==='replace'
  const body=[picker,save?'':selectDocuments,actionButton,role==='replace'?replacement:'','exit 0','} catch {exit $stage}']
  const lines=body.join('\n').split('\n').map(line=>line.trim())
  const names=lines.filter(line=>/^'[a-zA-Z]+' \{'/.test(line))
  const matched=names.filter(line=>line.split("'")[1]===role)
  assert.ok(matched.length===1)
  // 仅删除其他固定分支和独立注释行，保留所有操作前复核。任何传入的角色字符串都不会拼成脚本文本。
  const source=lines.filter(line=>!/^(?:#|\/\/)/.test(line)&&(!names.includes(line)||line===matched[0])).join('\n')
  const encoded=Buffer.from(source,'utf16le').toString('base64')
  assert.ok(encoded.length<=31000)
  return encoded
}

/** 已由程序打开本批选框后，只允许系统工具调用其确认控件。身份与默认地址仅走匿名输入，日志只允许短错误类别。 */
function confirmNative({root,sample},window,role){
  const system=process.env.SystemRoot
  const env={SystemRoot:system,WINDIR:system,TEMP:root,TMP:root,HOME:root,USERPROFILE:root,APPDATA:root,
    LOCALAPPDATA:root,PATH:join(system,'System32')}
  const path=join(system,'System32','WindowsPowerShell','v1.0','powershell.exe')
  return new Promise((resolve,reject)=>{
    const child=spawn(path,['-NoProfile','-NonInteractive','-EncodedCommand',pickerCode(role)],
      {cwd:root,windowsHide:true,env,stdio:['pipe','ignore','ignore'],timeout:18000})
    // 失联即中止本批。超时仅结束本次辅助进程，不操纵其他窗口，也不尝试再次确认。
    const failed=()=>reject(Error('PICKER_UNAVAILABLE'))
    child.on('error',failed)
    child.stdin.on('error',failed)
    child.on('close',code=>{
      if(code===0)resolve()
      else reject(Error('PICKER_'+(code??'CLOSED')))
    })
    child.stdin.end(JSON.stringify({...window,role,target:Buffer.from(sample).toString('base64')})+'\n')
  })
}


/** 从当前隔离工作区唯一主窗读取句柄，窗口与资料同属本次启动才返回。拒绝改写系统对话框的替身入口。 */
async function dialogOwner({app,profile},save=false){
  return app.evaluate(({app,BrowserWindow,dialog},{profile,save})=>{
    const windows=BrowserWindow.getAllWindows()
    if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||
      windows.length!==1||Object.getOwnPropertyDescriptor(dialog,'showOpenDialog')?.writable!==false||
      save&&Object.getOwnPropertyDescriptor(dialog,'showSaveDialog')?.writable!==false)throw Error('WINDOW')
    // 取当前主进程自己的身份，不从进程列表或标题倒查窗口。
    const bytes=windows[0].getNativeWindowHandle()
    return {owner:String(bytes.length===8?bytes.readBigUInt64LE():bytes.readUInt32LE()),process:process.pid}
  },{profile,save})
}

/** 只为已经核过目录的工作树用例确认系统父目录选框。由调用方点击一次，返回前不能启动下一次选择。 */
export async function pickParent(ui,open){
  const window=await dialogOwner(ui)
  await open()
  await confirmNative(ui,window,'parent')
}

/** 在当前资料选框按 phase 选择原件，核实前后物理身份。文件名固定，结果仍由实际产品按引用顺序读取核对。 */
export async function pickDocuments(ui,phase){
  assert.ok(['one','question','review','redo'].includes(phase))
  const {root}=ui,sample=join(root,'虚构资料')
  const files=phase==='one'?['周一例会.md']:['周一例会.md','周三评审.md','本周任务清单.xlsx']
  const anchors=()=>[root,sample,...files.map(file=>join(sample,file))].map((path,i)=>{
    const info=lstatSync(path,{bigint:true})
    assert.ok(realpathSync.native(path)===path&&info.ino>0n&&
      (i<2?info.isDirectory():info.isFile()&&info.nlink===1n))
    return [info.dev,info.ino,info.birthtimeNs,i<2?null:info.mtimeNs]
  })
  // 同时固定资料目录与全部原件，主窗或原件变化时停止，不重投另一组或更换用例。
  const fixed=['周一例会.md','周三评审.md','本周任务清单.xlsx','不可读.md'].sort()
  const original=anchors()
  assert.deepEqual(readdirSync(sample).sort(),fixed)
  await confirmNative({root,sample},await dialogOwner(ui),phase)
  assert.deepEqual(anchors(),original)
  assert.deepEqual(readdirSync(sample).sort(),fixed)
}

/** 仅供普通工作区的受控周报。由调用方先后校验独占目录与文件，按阶段分别核实系统选区或默认保存目标。 */
export async function pickDeskDocument(ui,phase,check){
  const roles={question:'custom',review:'customReview',redo:'customReview',create:'new',overwrite:'replace',retry:'replace',
    monday:'monday',wednesday:'wednesday',sheet:'sheet'}
  assert.ok(typeof phase==='string'&&Object.hasOwn(roles,phase)&&typeof check==='function')
  const {root}=ui,role=roles[phase]
  const sample=join(root,role==='new'||role==='replace'?'文档导出':'虚构资料')
  const window=await dialogOwner(ui,true)
  check()
  await confirmNative({root,sample},window,role)
  check()
}
