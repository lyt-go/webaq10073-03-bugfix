import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'

// 产物取证页的“图谱详情”会读取生产构建清单 audit-build-manifest.json。
// 生产预览（vite preview / dist 静态托管）天然提供该文件；dev server 下它不在
// 根目录，这里在开发模式把最近一次 build 产出的清单挂到同一路径，使完整
// 取证流程在 `npm run dev` 下也能走通。文件不存在时放行给原有回退。
function serveBuiltAuditManifest(): Plugin {
  const manifestPath = fileURLToPath(new URL('./dist/audit-build-manifest.json', import.meta.url))
  return {
    name: 'audit-lab-built-manifest-dev',
    configureServer(server) {
      server.middlewares.use('/audit-build-manifest.json', (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next()
        if (!existsSync(manifestPath)) return next()
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        res.end(readFileSync(manifestPath))
      })
    },
  }
}

// 各页面从本地数据服务读取记录，入口位于 src/api/local-service.ts。
export default defineConfig({
  plugins: [vue(), serveBuiltAuditManifest()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    // 关掉自动打开页面：起服务时只打印地址，不拉起浏览器
    open: false,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    manifest: 'audit-build-manifest.json',
    rollupOptions: {
      input: {
        app: 'index.html',
        desk: 'desk.html',
        auditLab: 'audit-lab.html',
        chunkTrials: 'chunk-trials.html',
      },
    },
    sourcemap: false,
  },
})
