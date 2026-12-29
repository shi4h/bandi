import assert from 'node:assert/strict'
import {closeSync,fstatSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs'
import {basename,isAbsolute,join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

/** 只以控制器交给当前进程的临时根定位数字记录。绑定目录和启用标记，句柄错配或多链接时不读文件。 */
function identity(file,regular=false){
  const stat=lstatSync(file,{bigint:true})
  assert.ok(realpathSync.native(file)===file&&stat.ino>0n)
  assert.ok(regular?stat.isFile()&&stat.nlink===1n&&stat.size>0n&&stat.size<=90n:stat.isDirectory())
  return [stat.dev,stat.ino,stat.birthtimeNs,regular?stat.size:null,regular?stat.mtimeNs:null]
}

/** 从固定短名读取两或三个数字，绝不以文件内的内容决定地址或命令。时间保留为纳秒整数，外发前转换为相对毫秒。 */
function record(file,length){
  const id=identity(file,true),bytes=Buffer.alloc(Number(id[3]))
  const fd=openSync(file,'r')
  try{
    const stat=fstatSync(fd,{bigint:true})
    assert.ok(stat.isFile()&&stat.nlink===1n&&stat.ino===id[1]&&stat.dev===id[0]&&stat.size===id[3])
    assert.ok(readSync(fd,bytes,0,bytes.length,0)===bytes.length)
  }finally{closeSync(fd)}
  assert.deepEqual(identity(file,true),id)
  const row=bytes.toString('utf8').split(' ')
  assert.ok(row.length===length&&row.every((n,i)=>i===length-1?/^[1-9][0-9]{0,7}$/.test(n):/^[1-9][0-9]{18}$/.test(n)))
  return row.map(n=>BigInt(n))
}

/** 用两份真实收发字节数与同一任务时段交叉核对。即使完成顺序相反也保留独立时点，不能拿较长一笔替两笔计时。 */
export function onWire({rows,times,recorded,charges}){
  assert.ok(Number.isSafeInteger(recorded)&&rows.length===2&&times.length===2&&charges.length===10)
  const point=BigInt(recorded)*1000000n
  const samples=rows.map(([start,first,last,input,output])=>{
    assert.ok(0n<start&&start<=first&&first<=last&&input>0n&&output>0n)
    // 时间下界向完成方向取整，上界向开始方向取整。保留 32 毫秒容差，边界重合与未覆盖不得报成功。
    const before=Number((point-start)/1000000n),arrival=Number((first-point)/1000000n),after=Number((last-point)/1000000n)
    return [before,arrival,after,Number(input),Number(output)]
  })
  const orders=[[0,1],[1,0]]
  // 请求和结果长度均须与同一条原生计量匹配。计量包含建连开销，不能短于真正的分块传输区间。
  assert.ok(orders.some(order=>order.every((idx,i)=>{
    const row=charges[i+8],value=samples[idx]
    return row.用途==='ask'&&row.请求字节===value[3]&&row.响应字节===value[4]&&row.耗时毫秒+32>=value[0]+value[2]
  })))
  // 不能把原生预检或已结束回合的时间挪来充当另一个回合。每个发送和收齐都要落在完整回合内部。
  assert.ok(orders.some(order=>order.every((idx,i)=>{
    const [begin,end]=times[i],value=samples[idx]
    return begin<end&&begin<=recorded-value[0]+1&&end>=recorded+value[2]-1
  })))
  return {HTTP在途:samples.every(([before,,after])=>before>32&&after>32),
    登记时两题均未见首块:samples.every(([before,first])=>before>32&&first>32),双路相对计时:samples}
}

/** 只用于两份新题的原生在途观察。等候写完信号只推迟本地补充按钮，不拦截响应或延长任一外发窗口。 */
export function timing(runtime){
  assert.ok(runtime===process.env.BANDI_CODEX_RUNTIME&&process.env.BANDI_WIN_ACCEPTANCE==='installed')
  const {scratch}=JSON.parse(runtime)
  assert.ok(isAbsolute(scratch)&&/^bandi-w20-t05-[a-z0-9_]{8}$/.test(basename(scratch)))
  const check=()=>[identity(scratch),identity(join(scratch,'armed'),true)]
  const bound=check()
  return {
    /** 只观察两笔写完。没有第二笔时中止补充，禁止再点一次发送或改换收件人。 */
    async sent(){
      const begin=performance.now()
      while(performance.now()-begin<15000){
        assert.deepEqual(check(),bound)
        if([0,1].every(i=>lstatSync(join(scratch,'sent'+i),{throwIfNoEntry:false})?.isFile()))return
        await delay(20)
      }
      throw Error('WIRE_PENDING')
    },
    /** 完整答复和同库重开均须核对同一对数字。本机报警或缺少收尾文件均不能由平均耗时补出。 */
    measure({times,recorded},charges){
      assert.deepEqual(check(),bound)
      const rows=[0,1].map(i=>{
        const [start,input]=record(join(scratch,'sent'+i),2)
        const [first,last,output]=record(join(scratch,'read'+i),3)
        return [start,first,last,input,output]
      })
      assert.deepEqual(check(),bound)
      return onWire({rows,times,recorded,charges})
    }
  }
}
