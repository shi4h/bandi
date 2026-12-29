import {w20Package as fourth} from './w20-fourth.mjs'
import {w20Package as fifth} from './w20-fifth.mjs'
import {w20Package as sixth} from './w20-sixth.mjs'
import {seventhPackage,w20Package} from './w20-candidate.mjs'

// 目录、组合三和旁证使用同一份分版登记。保留各版独立来源，避免新包切换时旧索引被误判。
export const pins=Object.freeze({4:fourth,5:fifth,6:sixth,7:seventhPackage,8:w20Package})

/** 按外部指定候选核实两项登记。未构建时占位串也满足普通摘要正则，须在读取实装资料前拒绝，不回退旧版。 */
export function readyPin(edition){
  const pin=pins[edition]
  if(!Number.isInteger(edition)||!pin)return false
  const values=[pin.package,pin.manifest]
  if(pin.package===pin.manifest||values.some(v=>typeof v!=='string'||!/^[0-9a-f]{64}$/.test(v)||/^(.)\1{63}$/.test(v)))return false
  // 仅对照更早的原件，未签发的新候选不会影响旧版只读复算。
  for(let prior=4;prior<edition;prior++){
    if(values.includes(pins[prior].package)||values.includes(pins[prior].manifest))return false
  }
  return true
}
