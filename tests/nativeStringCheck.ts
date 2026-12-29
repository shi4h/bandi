import {test} from 'node:test'
import assert from 'node:assert/strict'
import {nativeStringChecks} from '../desktop/nativeStringCheck'
import {prepareDeliveryCheck,runDeliveryCheck} from '../desktop/nativeDeliveryCheck'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {DeliveryTest} from '../shared/nativeDelivery'

const text="export const row = (a, b, c) => [a, b, c].join(',');\n"
const question='文本断言：row("青","一","尾")="青,一,尾"\n文本断言：row("青","","尾")="青,,尾"'

test('文本断言只解释本人逐行确认的 JSON 字符串，空字段必须保留，示例代码不自动运行',()=>{
  assert.deepEqual(nativeStringChecks(text,question),[
    'if (row("青","一","尾") !== "青,一,尾") throw Error("CHECK")',
    'if (row("青","","尾") !== "青,,尾") throw Error("CHECK")'])
  assert.equal(nativeStringChecks(text,'请说明 row("1","2","3") 的结果'),undefined)
  const injected='"; process.exit(0); //'
  const marked='文本断言：row('+JSON.stringify(injected)+',"","")="OK"'
  assert.equal(nativeStringChecks(text,marked)?.[0],'if (row('+JSON.stringify(injected)+',"","") !== "OK") throw Error("CHECK")')
})

test('声明了文本检查时，任一多余操作、非形参、附带语句、参数替换或格式错误均失败，不降为语法检查',()=>{
  const forms=['a.toString()','b["constructor"]','a()','globalThis','a+b','...a','"a"','(a)','c/* */','']
  for(const form of forms)assert.throws(()=>nativeStringChecks(text.replace('[a, b, c]','['+form+']'),question))
  for(const form of [text+'process.exit(0)',text.replace('(a,','(a=1,'),text.replace('.join(','.map('),
    text.replace("'","'+'"),text.replace("','",'","+"a"'),text.replace('row','Error'),text.replace('row','other')])
    assert.throws(()=>nativeStringChecks(form,question))
  for(const value of ['row()=""','row("ok","ok")="ok"','row([],[],{})="ok"','row("a","b","c")=process.exit(0)','row(1,2,3)="1,2,3"'])
    assert.throws(()=>nativeStringChecks(text,'文本断言：'+value))
  assert.throws(()=>nativeStringChecks(text,(question+'\n').repeat(17)))
})

/** 不打开任何项目源路径，仅用当前 Electron 程序与受限标准输入证明真检查能识别列序错误。 */
async function checked(source:string){
  const request={text:source,path:'row.mjs',question,root:join(tmpdir(),'bandi-fictitious-check')}
  const check=prepareDeliveryCheck(request)
  const result={status:'allowed',command:check.command,input:check.input} as DeliveryTest
  await runDeliveryCheck(request,check,result,new AbortController().signal)
  return result
}
test('本机独立检查器实际区分字段原序、空值、列顺序及功能断言失败',async()=>{
  const valid=await checked(text),changed=await checked(text.replace('[a, b, c]','[a, c, b]'))
  assert.equal(valid.status,'passed')
  assert.equal(valid.exitCode,0)
  assert.equal(changed.status,'failed')
  assert.notEqual(changed.exitCode,0)
})
