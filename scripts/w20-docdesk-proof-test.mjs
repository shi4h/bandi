import assert from 'node:assert/strict'
import {test} from 'node:test'
import {docsProof,docsShots} from './w20-docdesk-proof.mjs'

/** 仅用内存虚构数字模拟完整外层报告，图序和用量不从待测白名单读取，防止两边同时漏一项。 */
function receipt(full){
  const names=['本次选区-1440','本次核对-1280','首版-1440','手工比较-1024','退回核对-1280','第三版待核对-1440',
    '逐项依据-1280','仍缺拍板人-1280','覆盖预览-1280','阻断覆盖-1024','验收重载-1440','同库回查-1440']
  if(full)names.splice(1,0,'无接收方保稿-1024')
  const 截图=names.map(name=>'T10-工作区'+(full?'完整':'快捷')+'-'+name+'.png')
  // 每笔数值不同，逐项确认次序和用途。真实凭证检查不能把环回报告或未知用量当作通过。
  const 实传=Array.from('VVVVQVVVVQQ',(item,i)=>({用途:item==='V'?'verify':'ask',请求字节:300+i,响应字节:600+i,
    耗时毫秒:i,实报Token:100+i,费用:null}))
  return {操作:'脚本代点',来源:'真实第三方 Codex',结果:{路径:full?'完整草案':'快捷核对',普通答复:1,自动建单:0,任务:1,生成:2,手工修改:1,
    交付历史:[[1,null,'引擎'],[2,1,'手工'],[3,2,'引擎']],独立线程:true,退回意见:2,日期意见已解决:1,拍板人未知已保留:1,
    原件覆盖变化已阻断:true,导出版本:3,导出字节:301,截图,选材:'本机系统选框',自建原件:2,三件选取:3,原生保存选址:3,
    取消未写:1,覆盖成功:1,验收:1,同库重开:1,回查原件:3,验收及导出新增计量:0,重开计量新增:0,额外窗口:0,实传}}
}

/** 只接受固定失败类别，拒绝时不得已经将前几笔记录交给父层，也不能记录任何本题内容。 */
function reject(mode,data){
  const seen=[]
  assert.throws(()=>docsProof(mode,data,row=>seen.push(row)),{message:'普通工作区的文档版本、实传或导出凭证不符'})
  assert.deepEqual(seen,[])
}

test('仅允许三个普通工作区实传场景，不接旧路径、阶段证据或跨组冒用',()=>{
  assert.ok(Object.isFrozen(docsShots))
  assert.deepEqual(Object.keys(docsShots),['docdesk','docdesk-full','docdesk-nogit'])
  for(const mode of ['docdesk-local','docdesk-full-local','docdesk-nogit-local','paper','paper-full','paper-native','constructor',['docdesk']])
    reject(mode,receipt(false))
  reject('docdesk',receipt(true))
  reject('docdesk-full',receipt(false))
  for(const bad of [undefined,[],null,false,{},Object.create(null)])reject('docdesk',bad)
})

/** 从独立快捷夹具增加无 Git 终态。三项必须来自本次实测，不能以图序相同为由跨组认领。 */
function noGitReceipt(){
  const data=receipt(false)
  Object.assign(data.结果,{首启及重开无Git:true,原生角色:'desktext',双仓机会:0})
  return data
}

test('无 Git 保留快捷十二图、两次四证与三次实际调用，反向拒绝旧模式和环回',()=>{
  const mode='docdesk-nogit',data=noGitReceipt(),seen=[]
  assert.deepEqual(docsShots[mode].split(' ').map(name=>name+'.png'),data.结果.截图)
  docsProof(mode,data,row=>seen.push(row))
  assert.deepEqual(seen,data.结果.实传)
  assert.deepEqual(data,noGitReceipt())
  for(const other of ['docdesk','docdesk-full','docdesk-nogit-local'])reject(other,data)
  for(const wrong of [receipt(false),receipt(true),{...data,来源:'原生客户端环回合成答复'}])reject(mode,wrong)
  const local=noGitReceipt()
  local.结果.环回=local.结果.实传
  delete local.结果.实传
  reject(mode,local)
})

test('无 Git 缺任一项或混入双仓、错角色、额外请求、未知用量或跨批图名都不能登记',()=>{
  const mode='docdesk-nogit'
  for(const key of Object.keys(noGitReceipt().结果)){
    const data=noGitReceipt()
    delete data.结果[key]
    reject(mode,data)
  }
  // 快捷与完整各自图序和步骤不变，无 Git 缺少真实角色声明也不能沿用另一份快捷交付。
  for(const patch of [{首启及重开无Git:false},{首启及重开无Git:1},{原生角色:'desk'},{双仓机会:false},{双仓机会:1},
    {路径:'完整草案'},{截图:receipt(true).结果.截图},{截图:['其他批号']},{原生保存选址:2},{回查原件:2},{重开计量新增:1}]){
    const data=noGitReceipt()
    Object.assign(data.结果,patch)
    reject(mode,data)
  }
  const missing=noGitReceipt(),extra=noGitReceipt()
  missing.结果.实传[4].实报Token=null
  extra.结果.实传.push(extra.结果.实传[5])
  reject(mode,missing)
  reject(mode,extra)
})

for(const full of [false,true]){
  const mode=full?'docdesk-full':'docdesk'
  test(mode+' 只登记十一份原会话和任务实传，完整与快捷各自核验原图顺序',()=>{
    const data=receipt(full),seen=[]
    assert.deepEqual(docsShots[mode].split(' ').map(name=>name+'.png'),data.结果.截图)
    docsProof(mode,data,row=>seen.push(row))
    assert.deepEqual(seen,data.结果.实传)
    assert.deepEqual(data,receipt(full))
  })
  test(mode+' 缺失字段、伪造来源、漏图、乱序、漏办、重发或少一件原件均拒绝',()=>{
    for(const key of Object.keys(receipt(full).结果)){
      const missing=receipt(full)
      delete missing.结果[key]
      reject(mode,missing)
    }
    for(const patch of [{来源:'原生客户端环回合成答复'},{操作:'本人'},{额外:'无'}])reject(mode,{...receipt(full),...patch})
    // 不允许借第三版已有文件跳过退回、覆盖保护、同库回查或暂挂不确定事项。
    for(const patch of [{退回意见:1},{拍板人未知已保留:0},{原件覆盖变化已阻断:1},{验收及导出新增计量:1},{重开计量新增:1},
      {选材:'本批固定原件'},{自建原件:0},{导出字节:0},{导出版本:2},{回查原件:2},{独立线程:false},{环回:[]}]) {
      const data=receipt(full)
      Object.assign(data.结果,patch)
      reject(mode,data)
    }
    const reversed=receipt(full),history=receipt(full)
    reversed.结果.截图.reverse()
    history.结果.交付历史[1][2]='引擎'
    reject(mode,reversed)
    reject(mode,history)
  })
  test(mode+' 未知或越界计量、错用途、缺件、重复及原始响应均不得进入真实归档',()=>{
    for(const patch of [{用途:'verify'},{实报Token:null},{实报Token:0},{实报Token:-1},{费用:0},{原文:'不可归档'},
      {请求字节:65537},{响应字节:4194305},{耗时毫秒:-1},{耗时毫秒:true},{耗时毫秒:1.2}]){
      const data=receipt(full)
      Object.assign(data.结果.实传.at(-1),patch)
      reject(mode,data)
    }
    const missing=receipt(full),more=receipt(full),sparse=receipt(full)
    missing.结果.实传.pop()
    more.结果.实传.push(more.结果.实传[0])
    delete sparse.结果.实传[8]
    for(const data of [missing,more,sparse])reject(mode,data)
  })
}
