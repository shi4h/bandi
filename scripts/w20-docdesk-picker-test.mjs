import assert from 'node:assert/strict'
import {test} from 'node:test'
import {pickerCode} from './w20-picker.mjs'

const all={
  parent:'选择虚构项目父目录',
  one:'选择本地资料（最多 8 份）',question:'选择本地资料（最多 8 份）',custom:'选择本地资料（最多 8 份）',
  review:'重选本次任务引用的全部原件',redo:'重选本次任务引用的全部原件',customReview:'重选本次任务引用的全部原件',
  monday:'选择当时引用的原件，仅核对该版本和位置',wednesday:'选择当时引用的原件，仅核对该版本和位置',
  sheet:'选择当时引用的原件，仅核对该版本和位置',new:'选择 Markdown 导出位置，稍后核对再写入',
  replace:'选择 Markdown 导出位置，稍后核对再写入'
}

/** 只在内存读取当前用途静态文本。此测试绝不加载自动化对象、系统选框或任何 PowerShell 进程。 */
function source(role){
  const text=pickerCode(role)
  assert.ok(text.length>0&&text.length<=31000)
  return Buffer.from(text,'base64').toString('utf16le')
}

test('每份原生模板仅接收自己的角色和完整标题，其他角色和任意脚本文本均拒绝',()=>{
  for(const [role,title] of Object.entries(all)){
    const script=source(role)
    const keys=script.split('\n').filter(line=>line.startsWith("'")&&line.includes("' {'"))
    assert.deepEqual(keys,["'"+role+"' {'"+title+"'}"])
    assert.ok(script.includes('default {exit 51}'))
    assert.ok(!/SendKeys|GetForegroundWindow|SetForegroundWindow|keybd_event|mouse_event|GetClipboard/i.test(script))
  }
  for(const role of [undefined,'','CUSTOM','constructor',['replace'],"new';exit 0;#"])assert.throws(()=>source(role))
})

test('仅覆盖组包含系统询问处理，打开资料和首次选址不生成操作第二层对话框的代码',()=>{
  for(const role of Object.keys(all)){
    const script=source(role)
    assert.equal(script.includes('确认另存为'),role==='replace')
    assert.equal(script.includes('TryGetCurrentPattern('),role==='replace')
    assert.equal(script.includes('accDoDefaultAction('),false)
    assert.equal(script.includes('PostMessage($a,'),role==='replace')
    assert.equal(script.includes('AddToSelection()'),!['new','replace'].includes(role))
  }
})

test('确认询问使用控件公开能力，禁止按类名或直接父节点猜测按钮，调用不做重试',()=>{
  const script=source('replace').split("if($scope.role -ceq 'replace'){")[1]
  // 确认询问运行前必须核实同一个窗口及固定文件名，再选择唯一的回答，不得重新点击系统保存。
  assert.ok(script.includes('确认另存为')&&script.includes('文档-v3'))
  assert.ok(script.includes('$yes.Count -ne 1 -or $no.Count -ne 1'))
  assert.ok(!/EnumChildWindows|GetClassName|SendMessage|accDoDefaultAction/.test(script))
  assert.equal(script.split('$can.Invoke()').length,2)
  // 辅助接口只作状态核查。未支持 UIA 的分支必须再校原件，仅向肯定选项本身发送一条定向消息。
  assert.equal(script.split('PostMessage(').length,2)
  assert.ok(script.includes('PostMessage($a,0x00f5,[IntPtr]::Zero,[IntPtr]::Zero)'))
  assert.ok(script.includes('[intptr]$choice.Current.NativeWindowHandle -ne $a'))
  assert.ok(script.indexOf('[BandiOption]::Button($part)')<script.indexOf('PostMessage($a,'))
  assert.ok(script.indexOf('TryGetCurrentPattern')<script.indexOf('AccessibleObjectFromWindow'))
  assert.ok(script.includes('WindowFromAccessibleObject')&&script.includes('get_accRole')&&script.includes('get_accState'))
})
