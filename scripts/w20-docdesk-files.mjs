import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {closeSync,fstatSync,lstatSync,openSync,readdirSync,readFileSync,writeFileSync} from 'node:fs'
import {basename,dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {isDeepStrictEqual} from 'node:util'
import {expected,identity} from './w20-project-originals.mjs'

const original=['周一例会.md','周三评审.md','不可读.md','本周任务清单.xlsx'].sort()
const names=Object.freeze(['飞舟周一.md','飞舟周三.md','本周任务清单.xlsx'])
const target='文档-v3.md'

/** 新建两个独立文档，先验条件同原选段。每份首段带本次新编号，故意不选，用来检查不会把整份送出。 */
function materials(input,directory){
  const files=[...original,...names.slice(0,2)].sort()
  const marker='虚构飞舟记录'+randomBytes(8).toString('hex')
  const contents=[marker+'\n\n讨论上线时间。\n\n计划 6 月 18 日上线，周三再核对准备情况。',
    marker+'\n\n议题\n\n上线安排\n\n进度核对\n\n建议改到 6 月 20 日，等产品负责人确认。']
  const paths=names.map(name=>join(input,name))
  assert.ok(isDeepStrictEqual(readdirSync(input).sort(),original))
  // 不改初始样本。仅创建从未存在的固定短名，在每个选框前后对照物理身份、内容和写入时间。
  for(const [i,text] of contents.entries()){
    directory()
    writeFileSync(paths[i],text,{flag:'wx'})
  }
  const marks=paths.map(path=>identity(path,true))
  const times=paths.map(path=>lstatSync(path,{bigint:true}).mtimeNs)
  /** 核实三份来源。表格仅核原件身份和写入时刻，单元格与公式仍交给产品解析器及预览独立验证。 */
  function check(){
    directory()
    assert.ok(isDeepStrictEqual(readdirSync(input).sort(),files))
    for(const [i,path] of paths.entries()){
      assert.ok(isDeepStrictEqual(identity(path,true),marks[i])&&lstatSync(path,{bigint:true}).mtimeNs===times[i])
      if(i<2)expected(path,contents[i],marks[i])
    }
  }
  return check
}

/** 只向本次已写入的短稿追加模拟并发变更。先打开原件后核实实际文件号，禁止按路径直接截断替身文件。 */
function mutate(path,stamp,text){
  const fd=openSync(path,'r+')
  try{
    const info=fstatSync(fd,{bigint:true})
    assert.ok(info.isFile()&&info.nlink===1n&&isDeepStrictEqual([info.dev,info.ino,info.birthtimeNs],stamp))
    assert.ok(info.size<BigInt(Buffer.byteLength(text)))
    writeFileSync(fd,text)
  }finally{closeSync(fd)}
}

/** 保存选框不能自行创建目标。仅在已取消的新建选择后构建旧稿，预览后改一次，只有产品可以写出正式第三版。 */
function destination(output,guard){
  const path=join(output,target)
  let state='empty',stamp,body
  /** 确认导出只产生唯一指定短名，不接受替换后的原件、链接、其他额外文件或同名旧稿。 */
  function check(){
    guard()
    assert.ok(isDeepStrictEqual(readdirSync(output),state==='empty'?[]:[target]))
    if(state!=='empty')expected(path,body,stamp)
  }
  /** 已取消且未写入才允许创建原稿。旧稿仅为本批虚构文本，不能把磁盘上另一份待写记录作为覆盖样本。 */
  function seed(text){
    check()
    assert.ok(state==='empty'&&text==='旧虚构稿')
    writeFileSync(path,text,{flag:'wx'})
    stamp=identity(path,true)
    body=text
    state='old'
    check()
  }
  /** 只在当前预览仍持有原件时原位改写一次。拒绝覆盖后，重新选择的文件必须保留这次修改。 */
  function alter(text){
    check()
    assert.ok(state==='old'&&text==='另一编辑者的虚构修改')
    mutate(path,stamp,text)
    state='changed'
    body=text
    check()
  }
  /** 确认成功后绑定实际成品。其字节和摘要由业务核验另与验收记录比对，重启不得再写入。 */
  function saved(){
    guard()
    assert.equal(state,'changed')
    stamp=identity(path,true)
    assert.ok(lstatSync(path).size<=4194304)
    body=readFileSync(path,'utf8')
    state='saved'
    check()
  }
  return {check,seed,alter,saved,content:()=>{check();assert.equal(state,'saved');return body}}
}

/** 调用前必须由首启驱动确认新库，root 只接受独立样本根。重开时复用同一闭包，不能重建或补种测试文件。 */
export function originals(root){
  assert.ok(dirname(root)===tmpdir()&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
  const input=join(root,'虚构资料'),output=join(root,'文档导出')
  const marks=()=>[root,input,output].map(path=>identity(path))
  const initial=marks()
  const directory=()=>assert.ok(isDeepStrictEqual(marks(),initial))
  assert.ok(!readdirSync(output).length)
  const sources=materials(input,directory)
  const files=destination(output,sources)
  files.check()
  return {names,...files}
}
