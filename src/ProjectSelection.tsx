import {useState} from 'react'
import type {ProjectSelection} from '../shared/local'

type Props={locked:boolean;close:()=>void;decide:(selection:ProjectSelection)=>void}

/** 本人逐一选择本批虚构检出，按模板限定开发者只见前端。取消不会建立项目、任务或触发外发。 */
export function ProjectPair({locked,close,decide}:Props) {
  const [front,chooseFront]=useState(false)
  const [service,chooseService]=useState(false)
  return <>
    <section className="detailCard">
      <h3>选择本批虚构仓库</h3>
      <label className="row pair"><input type="checkbox" checked={front} disabled={locked}
        onChange={ev=>chooseFront(ev.target.checked)}/>前端 · 导出模板</label>
      <label className="row pair"><input type="checkbox" checked={service} disabled={locked}
        onChange={ev=>chooseService(ev.target.checked)}/>服务 · 字段约定</label>
      <p className="explain">只使用本轮新建的两个虚构仓库。核对表头需要同时选择两项。</p>
    </section>
    <section className="detailCard">
      <h3>导出服务 · 本机目录权限</h3>
      <p>小林负责开发和交付，仅可访问前端。</p>
      <p>阿宁独立复核，可访问前端与服务。</p>
      <p className="warm">绑定只在本机建项目并分配以上权限。尚未创建任务或授权操作。</p>
    </section>
    <div className="spread projectDecision"><button className="btn" disabled={locked} onClick={close}>取消</button>
      <button className="btn primary" disabled={locked||!front||!service}
        onClick={()=>decide({op:'bindPair',developer:'front',reviewer:'pair'})}>绑定所选双仓</button></div>
  </>
}

/** 工作区本人可追加本机样例验收。标签和新增条件留在确认版，不扩大只读提议的输入或写入范围。 */
export function ProjectTask({locked,close,decide,desk}:Props&{desk:boolean}) {
  const [template,choose]=useState('')
  const [label,rename]=useState('')
  const [review,check]=useState(false)
  const [budget,count]=useState(false)
  const [originalOrder,checkSample]=useState(false)
  const ready=template==='header'&&/^[\u4e00-\u9fffA-Za-z0-9]{2,16}$/.test(label)&&review&&budget
  return <>
    <section className="detailCard">
      <h3>导出服务 · 前端与服务已绑定</h3>
      <div className="row pair"><span className="field">任务</span>
        <select aria-label="选择双仓任务" value={template} disabled={locked} onChange={ev=>choose(ev.target.value)}>
          <option value="">请选择</option><option value="header">核对导出列顺序</option>
        </select></div>
      <p className="explain">本地任务名仅在本机识别任务，不发给引擎。请用 2 至 16 个虚构汉字、字母或数字。</p>
      <input className="compose" aria-label="本地任务名" value={label} maxLength={16} disabled={locked}
        onChange={ev=>rename(ev.target.value)}/>
    </section>
    {template==='header'&&<section className="detailCard">
      <h3>核对分工与次数</h3>
      <p>小林 · Codex 提议将“姓名、电话、房间”调整为“姓名、房间、电话”，保留备注。</p>
      {desk&&<>
        <label className="row pair"><input type="checkbox" checked={originalOrder} disabled={locked}
          onChange={ev=>checkSample(ev.target.checked)}/>用原列序的虚构空房间号样例检查新表头</label>
        {originalOrder&&<p className="explain">只改首行，不迁移数据。测试命令只接收表头，不读取其他行。若电话错位，开发失败，写入保留，复核暂停。</p>}
      </>}
      <label className="row pair"><input type="checkbox" checked={review} disabled={locked} onChange={ev=>check(ev.target.checked)}/>
        本次由阿宁用 Antigravity 独立复核</label>
      <label className="row pair"><input type="checkbox" checked={budget} disabled={locked} onChange={ev=>count(ev.target.checked)}/>
        设 1 个名额、3 次任务额度</label>
      <p className="explain">开发、本机补测、复核各一次。外发、写入、运行测试与复核都要另外确认。</p>
    </section>}
    <div className="spread projectDecision"><button className="btn" disabled={locked} onClick={close}>稍后再选</button>
      <button className="btn primary" disabled={locked||!ready}
        onClick={()=>decide({op:'confirmExport',label,template:'header',review:'Antigravity',limit:3,
          ...desk&&originalOrder?{originalOrder:true as const}:{}})}>确认本次分工</button></div>
  </>
}
