import assert from 'node:assert/strict'
import {lstatSync,readdirSync,realpathSync} from 'node:fs'
import {join,relative} from 'node:path'
import {personal} from './win-input.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {terminal} from './win-terminal.mjs'
import {navigation} from './win-trial-navigation.mjs'

const widths=[1440,1280,1024]

/** 只接受本批基础模式新样本。无客户端配置、无 Git，不能把双仓交付或并发任务的启动许可借给本轮。 */
function nextPack(fresh,seen) {
  const pack=fresh()
  assert.ok(pack.acceptance==='base'&&pack.trial===true&&pack.git===false)
  assert.ok(pack.profile===join(pack.root,'profile')&&pack.database===join(pack.profile,'bandi-p3-review.sqlite'))
  // 先核对身份和隔离用途，再读取新目录。后续重开仅复用当前 pack 自己的许可与数据库。
  assert.ok(pack.env.BANDI_CODEX_RUNTIME==='{}'&&!pack.env.BANDI_WORKBENCH_GIT&&
    /^base:[a-f0-9]{48}\.[a-f0-9]{48}$/.test(pack.env.BANDI_PROJECT_CHANNEL))
  assert.ok(!seen.has(pack.root)&&lstatSync(pack.profile).isDirectory()&&!relative(pack.profile,realpathSync.native(pack.profile)))
  assert.equal(readdirSync(pack.profile).length,0)
  seen.add(pack.root)
  return pack
}

/** 核对三档检查和本轮图片一一对应。只返回预期的文件名，不把临时位置、命令或标识写到回执。 */
function screenshots({output,account,shell,trips}) {
  const names=[]
  for(const [i,width] of widths.entries()) {
    const personal=account.三档[i],terminal=shell.三档[i],trip=trips[i]
    for(const row of [personal,terminal,trip])assert.ok(row.宽度===width&&row.高度===900)
    const expected=['实窗包-中文草稿-'+width+'.png','实窗包-缺证保稿-'+width+'.png']
    if(width===1024)expected.unshift('实窗包-详情抽屉-1024.png')
    // 终端和回到原项目均沿用文件专项遮罩，图片必须来自原场景，不能按总张数混用。
    assert.deepEqual(personal.截图,expected)
    assert.deepEqual(terminal.截图,['无工具-便携包终端-'+width+'.png'])
    assert.deepEqual(trip.截图,['无工具-回到原项目-'+width+'.png'])
    for(const file of [...expected,...terminal.截图,...trip.截图]) {
      checkImage(join(output,file),width)
      names.push(file)
    }
  }
  // 原三档无客户端截图完整保留，受限反例仅在个人重开后的同窗补取一张。
  assert.deepEqual(account.入口复核.截图,['受限-缺证保稿-1280.png'])
  checkImage(join(output,account.入口复核.截图[0]),1280)
  names.push(...account.入口复核.截图)
  assert.deepEqual(readdirSync(output).sort(),[...names].sort())
  return names
}

/** 由宿主 fresh 签发五个基础样本，在空目录 output 留图。仅用本地虚构输入与终端回显，返回脱敏的同版检查。 */
export async function basic({fresh,output}) {
  let stage='基础目录'
  try {
    assert.ok(lstatSync(output).isDirectory()&&!relative(output,realpathSync.native(output))&&!readdirSync(output).length)
    const seen=new Set(),trips=[]
    stage='个人输入'
    const account=await personal(nextPack(fresh,seen),output)
    // 个人草稿只在其原库重开，手动终端必须从另一份空库起步。
    stage='手动终端'
    const shell=await terminal(nextPack(fresh,seen),output)
    // 终端在同一窗口缩放，项目导航按档独立建库。每档重开后都必须仍为同一程序和单窗。
    for(const width of widths) {
      stage='同窗导航 '+width
      trips.push(await navigation(nextPack(fresh,seen),width,output))
    }
    stage='脱敏核对'
    for(const row of [shell,...trips])assert.deepEqual(row.运行版本,account.运行版本)
    const files=screenshots({output,account,shell,trips})
    // 以下计数已由每次自动化退出前的本机只读库检查核实，不加入任何库路径或用户输入。
    const result={个人输入:account,手动终端:shell,同窗:trips,截图:files,新库:seen.size,
      工作台:{个人验证:'未启动',项目提议:'无可用通道',缺证保稿:true,普通问答尝试:0,项目调用:0}}
    safeJson(result)
    return result
  } catch(error) {
    // 向上级只交付固定阶段和源码位置。原异常仅在进程内定位，不直接输出断言或路径。
    throw Error('同版基础回归未通过（'+stage+'）',{cause:error})
  }
}
