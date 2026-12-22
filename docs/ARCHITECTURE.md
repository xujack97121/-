# 工程架构

## 目录职责

### `frontend/`

React 与 Vite 驱动的渲染层，只负责界面、交互状态和本地展示逻辑。

- `src/app/`：应用装配、主界面和全局样式。
- `src/features/analytics/`：统计模型、AI 分析结果整理和分析页面。
- `src/features/notes/`：关键词和作者采集面板、卡片选择与导出。`src/app/useCollectorWorkspaces.js` 按账号保存工作区和旧版草稿，订阅采集与队列进度。
- `src/features/comments/`：评论卡片、统计和时间过滤。
- `src/features/operations/`：配置互动与私信，展示主进程任务状态。
- `src/features/note-clone/`：草稿、对比、重试和导出。仅通过受限 IPC 请求所属账号和草稿的资源，图片使用临时 Blob URL，组件卸载时释放。
- `src/features/motion/`：采集空状态、标题波形和草稿叠卡共享 SVG 场景与 Remotion 时间线。标题波形入场结束后切到 8 秒的空闲循环，任务运行时切换到扫描循环。其他场景仅在任务中循环，完成后停在末帧。只在视区内按需加载 Player；隐藏页面或减少动态效果时使用相同场景的静态版本。`npm run build` 后运行 `npm run test:electron-studio` 验收布局和播放。
- `src/features/creators/`：按账号、任务和快照版本接收搜索结果。按用户 ID 更新已有卡片，追加新作者。停止、暂停或重启时保留已展示的结果；恢复旧工作区时忽略旧候选列表及核验提示。
- 打开达人卡片时，左侧保留卡片，右侧显示可操作的小红书网页。`CreatorPagePane.jsx` 负责面板位置；`backend/creators/creator-pane.cjs` 使用主窗口内的 `WebContentsView` 展示网页，沿用当前账号的会话，但不复用后台搜索页。面板隐藏时不覆盖其他模块，关闭账号时释放页面。
- `public/`：浏览器扩展入口、service worker、注入脚本和静态图片。Vite 构建时这些文件必须保持在 `dist/` 根目录对应位置。

前端不得直接读取文件系统、账号会话或密钥，也不得引入 Electron 主进程模块。

### `backend/`

Electron 桌面后端，负责窗口、账号会话、页面采集、笔记操作、AI 请求和本地持久化。

- `main.cjs`：进程启动、窗口生命周期和 IPC 注册入口。
- `preload.cjs`：渲染层唯一的桌面能力边界，只暴露明确允许的 IPC 方法。
- `accounts/`：账号元数据、独立会话与持久化。
- `platform/xhs-search.cjs`：笔记采集与找达人共用的搜索页判断、跳转等待和平台提示检测。启动时允许首页、推荐页或尚未填写关键词的搜索页短暂停留，目标页可用或任务取消后立即释放监听。
- `creators/creator-discovery.cjs`：只在独立搜索页读取当前关键词的公开响应和主框架 DOM，不逐个访问主页。按用户 ID 合并搜索资料，应用粉丝范围和人数上限，结果有变化就通过 `creators:progress` 推送快照。主页和会话仅由用户手动打开。
- `ai/`：模型目录、流式请求、结果规范化。`note-rewrite.cjs` 负责专用仿写协议，`reference-images.cjs` 负责参考图获取、直接上传二进制和输出校验。复刻调用独立于分析的重试策略。
- `capture/capture-engine.cjs`：采集启动、网络响应归属、DOM 采集、去重、滚动与停止；账号和窗口的生命周期由主进程管理。
- `capture/note-covers.cjs`：按账号分区保存已采集笔记的封面，优先复用页面加载的图片；缓存目标 192 MiB，定期按写入时间清理。`legacy-note-covers.cjs` 只读兼容 Chromium Simple Cache v5，按原图完整路径匹配旧的 WebP 封面。主窗口只能请求当前小红书账号的图片内容，不能指定本地路径。封面不写入工作区 JSON，也不作为 AI 生成结果。
- `operations/operation-queue.cjs`：持有账号任务锁与间隔计时器。通过 `operations.start/stop/getState/onProgress` 控制，不在 React 中循环执行操作。
- `operations/clone-ipc.cjs`：只允许工作台主窗口操作当前小红书账号。`noteClone.start/getState/onProgress/cancel/retry/regenerate/getAsset/remove/export` 连接独立任务和素材服务。
- `operations/note-clone-service.cjs`：按账号限制单篇并发，按 `sourceId` 去重，`runId` 和递增 `revision` 标识进度。`clone-store.cjs` 将原始快照、生成内容、图片状态原子写入 `userData/clone-drafts/<账号散列>/<笔记ID>/state.json`。生成图片使用随机文件名。重启后未完成任务标记为中断，只有显式重试才会调用服务商。
- `platform/`：文件路径、应用图标和渲染地址安全校验。

主进程使用 CommonJS。无 Electron 依赖的间隔、状态及文案规则使用 `.mjs` 共享，生产包包含 `backend/operations/`。

### `tests/`

- `frontend/`：纯数据模型、过滤器、随机化和扩展 worker 测试。
- `backend/`：账号、AI、采集、预加载 IPC 和平台适配测试。
- `packaging/`：Electron Builder 与安装器配置测试。

## 运行链路

```text
frontend React UI
  -> backend/preload.cjs
  -> Electron IPC
  -> backend/main.cjs
  -> accounts / capture / ai / platform
  -> 小红书嵌入页面或本地持久化
```

生产构建由仓库根目录的 `vite.config.mjs` 将 `frontend/` 作为 Vite root，并输出到根目录 `dist/`。Electron Builder 从 `dist/`、`backend/` 和 `package.json` 组装桌面应用。

## 维护原则

1. 新的界面逻辑按业务域放入 `frontend/src/features/`，不要继续扩大 `app/App.jsx`。
2. 新的桌面能力先放入对应后端域，再通过 preload 暴露最小 IPC 接口。
3. 前后端共享数据时使用可序列化对象，不传递 DOM、Electron 对象或文件句柄。
4. 修改采集与操作流程时同时补后端测试；修改统计和过滤逻辑时补前端测试。
5. `dist/`、`release/`、运行时账号数据和历史 ASAR 均为生成物或私密数据，不进入源码仓库。
