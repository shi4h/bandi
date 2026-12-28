import {useEffect,useState} from 'react'

export type ThemeMode='light'|'dark'

const STORAGE_KEY='bandi.theme.v2'

/** 读取本地主题偏好；默认使用浅色水晶（Crystal Light），存储不可用时安全回退。 */
export function readTheme():ThemeMode {
  try {
    return localStorage.getItem(STORAGE_KEY)==='dark'?'dark':'light'
  } catch {
    return 'light'
  }
}

/** 同步主题属性到根节点，供全站 CSS 令牌与原生滚动条/控件跟随切换。 */
export function applyTheme(mode:ThemeMode) {
  document.documentElement.dataset.theme=mode
  document.documentElement.style.colorScheme=mode
  try {
    localStorage.setItem(STORAGE_KEY,mode)
  } catch {
    // 隔离预览或只读环境忽略本地写入失败
  }
}

/** 工作台共享主题状态，保持浅色水晶为默认并提供一键深浅切换。 */
export function useThemeMode() {
  const [mode,setMode]=useState<ThemeMode>(()=>readTheme())
  useEffect(()=>{
    applyTheme(mode)
  },[mode])
  const toggle=()=>setMode(current=>current==='light'?'dark':'light')
  return {mode,setMode,toggle}
}
