import { defineConfig } from 'vite'

// 除相对页面路径外生成构建依赖清单。预览打包按入口追踪分块和样式，不收录未被引用的额外脚本。
export default defineConfig({base:'./',build:{outDir:'dist/ui',manifest:'build-map.json',chunkSizeWarningLimit:3000},esbuild:{jsx:'automatic'}})
