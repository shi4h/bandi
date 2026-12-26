import { build } from 'esbuild'

// 主进程和服务使用 Electron 的运行时。原生终端保留独立文件以加载平台二进制。
await build({entryPoints:['desktop/main.ts','desktop/preload.ts','desktop/service.ts'],outdir:'dist',
  outExtension:{'.js':'.cjs'},bundle:true,platform:'node',target:'node24',external:['electron','node-pty']})
