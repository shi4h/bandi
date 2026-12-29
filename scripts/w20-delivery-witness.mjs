import assert from 'node:assert/strict'
import {witness as operations} from './auth-proof.mjs'

/** 只给 W20 验收服务的指定语句挂接故障。锚点必须唯一，避免服务变动后落在另一条操作路径。 */
function insert(source,point,code) {
  assert.equal(source.split(point).length,2,'故障观察位置已变动')
  return source.replace(point,point+'\n'+code)
}

/** 用原服务内部角色区分三个中断时点。角色由专用入口核验，不读当前窗口参数，也不接受页面选择中断。 */
function instrument(file,source) {
  if(file==='authService.ts'){
    // 此时许可决定已入账，但尚未领取。只中断第二项固定命令，不碰前一项实际写入。
    const decision=insert(source,'if (cmd.allow) {',`
      if (__WIN_ROLE__==='cut1'&&current.spec.kind==='command') {observe('批准未领取');process.exit(71)}`)
    // 正常退出已由同一子进程证实。中断发生于业务回执入账前，不得在恢复中伪造成功。
    return insert(decision,"observe('正常退出')",`if (__WIN_ROLE__==='cut3') process.exit(72)`)
  }
  if(file!=='authLocalCommand.ts')return source
  // 旧探针等空输入子进程退出后才断开，无法证明检查器执行中失联。仅专用角色写入原核准首行，
  // 不关闭输入。固定检查器须等 EOF 才能结束读取，服务退出会关闭唯一写端。
  assert.equal(source.split("readFileSync(0,'utf8')").length,2,'检查器不再等待完整标准输入')
  return insert(source,"observe('启动')",`
      if (__WIN_ROLE__==='cut2') {
        return child.stdin.write(line,error=>{
          // 已写完不等于已退出。异常、提前关闭或进程不再存活都不能出具执行中的证明。
          if(error||broken||child.stdin.writableEnded||child.stdin.destroyed||
            child.stdin.bytesWritten!==Buffer.byteLength(line)||!child.pid||
            child.exitCode!==null||child.signalCode!==null)process.exit(74)
          process.kill(child.pid,0)
          // 仅在本轮新库旁短暂保留子进程号，供外层只读确认它已退出。控制器不据此结束任何进程。
          process.getBuiltinModule('node:fs').writeFileSync(proofPath(process.argv[2],'本次检查器在途.tmp'),
            String(child.pid),{flag:'wx'})
          process.exit(73)
        })
      }`)
}

/** 复用原三处实物观察及编译完备性校验。仅 W20 指定的三个独立中断角色在原观察之后退出服务。 */
export function witness() {
  return {name:'本次同版操作观察',setup(build){
    // 观察插件仍然独占文件读取并负责原探针的唯一性。附加逻辑不得覆盖其他代码或添加额外的模拟回执。
    operations().setup({
      onEnd:callback=>build.onEnd(callback),
      onLoad:(filter,load)=>build.onLoad(filter,request=>{
        const original=load(request),file=request.path.split(/[\\/]/).at(-1)
        return {...original,contents:instrument(file,original.contents)}
      })
    })
  }}
}
