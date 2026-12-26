import { defineConfig } from 'vite'

// 打包后由本地文件加载，所有资源都从页面所在目录解析。
export default defineConfig({base:'./',build:{outDir:'dist/ui',chunkSizeWarningLimit:3000},esbuild:{jsx:'automatic'}})
