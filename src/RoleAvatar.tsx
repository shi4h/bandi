import {useId} from 'react'
import {agentRoles} from '../shared/agent'

// 沿用 docs/OnCue-工作台交互原型.html 的角色配色、头饰与道具。架构和发布复用分析与复核的造型。
const crown=<><path fill="#ffcd58" stroke="#e79a36" d="M26 18l-3-12 9 5 6-10 6 10 10-5-4 13z"/><path stroke="#fff6ad" d="M29 15h18"/></>
const glasses=<><g fill="#293254"><rect x="12" y="32" width="19" height="13" rx="5"/><rect x="34" y="32" width="19" height="13" rx="5"/><path d="M30 35h6v3h-6z"/></g><path d="M17 40l4-5m18 5 4-5" stroke="#91b5ed" strokeWidth="2.4"/></>
const antenna=<><path stroke="#50bb97" strokeWidth="4" d="M37 18Q34 7 44 6"/><circle cx="46" cy="6" r="5" fill="#ffd560"/></>
const specs=<><g fill="#fff3" stroke="#512f42" strokeWidth="3"><circle cx="22" cy="37" r="10"/><circle cx="45" cy="37" r="10"/><path d="M32 36h3"/></g></>
const sprout=<><path fill="#7acb70" d="M36 18Q32 1 18 4q1 12 18 14Q39 1 53 5q-4 12-17 13"/></>
const ears=<><path fill="#fa87ae" d="M17 26L14 6q13 1 19 14l12-3Q51 5 60 5l-2 24z"/></>
const headset=<><path d="M12 32a25 22 0 0 1 50 0" fill="none" stroke="#4387aa" strokeWidth="5"/><path d="M10 33v9m54-9v9" stroke="#456" strokeLinecap="round" strokeWidth="9"/></>

const wand=<><path d="M45 62L65 34" stroke="#ffe6ac" strokeWidth="4"/><path fill="#ffd25a" d="M65 24l3 7 8 1-6 5 1 8-6-4-7 4 2-8-6-5 8-1z"/></>
const laptop=<><path fill="#b9c3db" stroke="#7a89a8" d="M2 47h34l5 20H7z"/><path stroke="#e5edff" strokeWidth="4" d="M6 67h46"/><circle fill="#fff" cx="21" cy="56" r="3"/></>
const flask=<><path fill="#dffaff" stroke="#fff" strokeWidth="2" d="M51 40h12l-2 12 10 13q2 5-4 5H47q-6 0-3-5l9-13z"/><path fill="#8764ea" d="M50 60h14l5 7H46z"/><circle fill="#dffaff" cx="66" cy="34" r="3"/></>
const lens=<><path stroke="#6b5889" strokeWidth="6" d="M19 59L6 71"/><circle cx="23" cy="53" r="12" fill="#b8edff99" stroke="#ffdc80" strokeWidth="4"/><path stroke="white" strokeWidth="2" d="M16 52q0-4 5-6"/></>
const notes=<><rect x="42" y="39" width="26" height="30" rx="3" fill="#fff7d8"/><path stroke="#f4a04b" strokeWidth="3" d="M47 47h15m-15 7h11m-11 7h15"/></>
const book=<><path fill="#ffe39b" d="M8 50l16-7 14 7 16-7v21l-16 7-14-7-16 7z"/><path stroke="#dc9954" d="M24 45v18m14-13v20"/></>

const faces={
  总管:['#c6aeff','#8251ea',crown,wand],
  项目负责人:['#7adbd3','#148d8a',headset,notes],
  主力开发:['#89ceff','#406bf5',glasses,laptop],
  测试验证:['#91f7cf','#1cb091',antenna,flask],
  代码审核:['#ffd6a3','#f07b47',specs,lens],
  需求分析:['#ffe79a','#f5ae32',sprout,notes],
  文档整理:['#ffaec8','#e65e90',ears,book],
  桌面助理:['#96eafa','#079da8',headset,laptop],
  架构设计:['#b6c4ff','#5c68bc',sprout,book],
  发布核查:['#a5ecfa','#2186b6',specs,notes],
  未标注:['#d2d2de','#777787',null,null]
} as const

/** 将 role（可选 string，职责键或旧版中文名称）转为显示名称，返回 string。缺失职责时不推断负责人。 */
export function roleLabel(role?:string) {
  if(!role||role==='auto')return '未标注'
  return Object.hasOwn(agentRoles,role)?agentRoles[role as keyof typeof agentRoles]:role
}

/** 按 role（可选 string，成员名或职责键）渲染角色，size（number）为像素边长，working（boolean）仅在实际执行时加入道具。
 * 身体和道具分层，外层投影固定。系统及工作台的精简动效偏好由 CSS 统一控制。返回 SVG 元素。 */
export function RoleAvatar({role,size=36,working=false}:{role?:string;size?:number;working?:boolean}) {
  const name=roleLabel(role)
  const [bright,deep,hat,tool]=Object.hasOwn(faces,name)?faces[name as keyof typeof faces]:faces.未标注
  const id=useId()
  return <svg aria-hidden="true" className="roleAvatar" data-role={name} data-working={working}
    style={{width:size,height:size,strokeWidth:1}} viewBox="0 0 76 76">
    <defs><radialGradient id={id} cx="35%" cy="20%" r="78%">
      <stop stopColor={bright}/><stop offset=".78" stopColor={deep}/><stop offset="1" stopColor={deep} stopOpacity=".8"/>
    </radialGradient></defs>
    <ellipse cx="38" cy="69" rx="23" ry="4" fill="#1112"/>
    <g className="roleBody">
      <g fill={'url(#'+id+')'}><path d="M6 47C6 26 18 14 37 14S69 27 69 46C69 59 62 66 56 66Q49 66 47 61Q38 75 28 62Q21 71 14 65Q6 61 6 47"/>
        <ellipse cx="63" cy="51" rx="9" ry="7" transform="rotate(-24 63 51)"/></g>
      <path d="M17 27Q22 20 31 20" stroke="white" strokeWidth="3" opacity=".35" fill="none" strokeLinecap="round"/>
      <g fill="#28243d"><rect x="20" y="32" width="5" height="11" rx="2.5"/><rect x="42" y="32" width="5" height="11" rx="2.5"/></g>
      <path d="M30 45q3 4 7 0" fill="none" stroke="#28243d" strokeWidth="2.2" strokeLinecap="round"/>
      <path d="M15 46h5m28 0h5" stroke="#ffb1af" strokeWidth="3" strokeLinecap="round"/>
      {hat}
    </g>
    {working&&tool&&<>
      <g className="roleTool">{tool}</g>
      {tool===laptop&&<g className="typingHands" fill={bright} stroke={deep} strokeWidth="1.5">
        <ellipse cx="44" cy="58" rx="7" ry="5"/><ellipse cx="57" cy="57" rx="7" ry="5"/>
      </g>}
      <g className="roleSpark" fill="#ffcb49" stroke="#fff3c6" strokeWidth="1.5">
        {tool===flask?<><circle cx="65" cy="26" r="4"/><circle cx="74" cy="18" r="3"/></>:
          <path d="M66 4l2.5 7.5L76 14l-7.5 2.5L66 24l-2.5-7.5L56 14l7.5-2.5z"/>}
      </g>
    </>}
  </svg>
}
