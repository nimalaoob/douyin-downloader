# Douzy Personal — 个人专用抖音下载桌面端

参考 Douzy 桌面端的界面布局与交互（侧边导航：关注 / 收藏与喜欢 / 链接任务 /
多链接队列 / 任务中心 / 作品档案 / 设置，以及账号区扫码登录），基于本仓库的
下载引擎（`cli.main.download_url`）重新实现的个人自用 Windows 桌面客户端。
不含原版的授权/激活/购买/插件中心/自动更新链路。

## 安装（Windows 10 x64 / Windows 11 x64）

1. 打开 GitHub Releases：
   <https://github.com/nimalaoob/douyin-downloader/releases>
   下载最新 `desktop-v*` 标签下的 `Douzy-Personal-Setup-0.1.1.exe`。
2. 双击运行安装向导（当前安装包未做代码签名，SmartScreen 提示时选「更多信息 → 仍要运行」）。
3. 安装完成后从桌面快捷方式或开始菜单启动「Douzy Personal」。

安装包为按用户安装（`perMachine=false`），不需要管理员权限；卸载通过
「设置 → 应用」或开始菜单卸载项完成，默认保留用户数据目录（下载配置/Cookie/档案）。

## 首次使用

1. 左下角账号卡片 → 打开「抖音账号」页 → 点「扫码登录」。
   弹出的登录窗口加载 `https://www.douyin.com/`，手机抖音扫码确认；
   检测到新的登录 Cookie（`sessionid` / `sessionid_ss` / `sid_guard` / `sid_tt` 任一变化）后
   自动保存并关闭窗口，侧边栏显示「账号已连接」。
2. 「设置」里确认保存目录（默认 `<用户数据目录>/Downloaded` 同级的配置值 `./Downloaded/`），
   可改画质（`original` / `highest` / `1080p` / `720p` …）、并发、限速、代理、命名模板。
3. 「链接任务」粘贴一条或多条链接（每行一条，支持 `v.douyin.com` 短链、`/video/`、
   `/user/`、`/collection/`、`/music/`、`/note/`、直播链接），可先「解析首条预览」
   看作品信息，再「开始下载」；「多链接队列」同样粘贴批量链接，逐条排队。
4. 「任务中心」看每个任务的实时进度（步骤、条目成功/失败/跳过、字节进度），
   可取消、重试、删除、打开输出文件夹、播放已完成的作品。
5. 「作品档案」汇总已落盘的作品，可按作者/标题筛选、查看近 30 天下载最多的作者、
   在文件夹中显示、打开、播放（调用系统默认播放器）、删除记录（不删文件）。
6. 「关注」与「收藏与喜欢」页可同步当前登录账号的关注博主 / 喜欢 / 收藏 / 收藏合集，
   并对单个博主或作品直接发起下载。同步结果会缓存到用户数据目录的 `cache/` 下，
   切换页面或重启应用后再次进入仍会直接显示上次同步的内容。

### 打开 / 播放行为

本客户端不内置视频播放器（参考的上游 Douzy 同样只调用系统默认应用）。
作品档案与任务中心的「播放」通过 Electron `shell.openPath` 调用 Windows 默认播放器；
「打开」用默认应用打开文件或文件夹，「在文件夹中显示」在资源管理器中定位。
记录里的路径为空、不存在或打开失败时，界面会弹出具体原因。

## 数据位置

Electron `userData` 目录（Windows 默认 `%APPDATA%\Douzy Personal`）：

| 文件 | 说明 |
| --- | --- |
| `config.yml` | 设置（保存目录、画质、并发、代理、转写等） |
| `.cookies.json` | 抖音登录 Cookie（仅本机，权限收紧） |
| `douzy.db` | 任务记录与作品档案（SQLite） |
| `cache/following.json`、`cache/mycontent-*.json` | 关注 / 喜欢 / 收藏同步缓存 |
| `jobs-meta.json` | 任务输出目录（打开文件夹/播放用） |
| `logs/main.log` / `logs/sidecar.log` | 壳与侧车日志 |

## 架构

- **Electron 壳**（`desktop/electron/main.js`）：单实例、无边框窗口、启动并健康轮询
  侧车（随机回环端口 + 每次启动随机 Bearer Token）、扫码登录窗（分区
  `persist:douyin-login`，Chrome UA 伪装，登录 Cookie 新鲜度判定与关窗兜底捕获）、
  IPC（选目录、打开文件/文件夹、窗口控制）。
- **Python 侧车**（`desktop/server`，PyInstaller onedir 打包为 `douzy-sidecar.exe`）：
  FastAPI + uvicorn，提供 `/api/v1/cookies*`、`/settings*`、`/resolve`、`/preview`、
  `/self`、`/jobs*`（实时进度/取消/重试/删除）、`/history*`、`/following*`、
  `/my-content/*` 等接口；令牌校验中间件保护所有 `/api/` 路由。
- **React 界面**（`desktop/ui`）：React 18 + Vite 5，单页应用，构建产物
  `desktop/ui/dist` 打包进 `app.asar`，由 Electron 通过自定义的 `app://bundle/…`
  协议提供服务（`file://` 会被 CORS 拦掉 ES module 脚本与样式），资源用
  `fs.readFileSync` 读取以兼容 asar；主题变量对齐参考实现
  （浅色 `#F9F7F2` / `#F4F1E9` / `#FFFEFB`，深色 `#191A29` / `#141623` / `#202333`，
  粉 `#FFBAD4` / 青 `#8BE3E2` / 天蓝 `#A9D7FF`）。

## 本地开发

```bash
# 依赖：仓库根 .venv（fastapi/uvicorn/pydantic 已装）+ 任意可用的 node_modules（react/vite/electron/electron-builder）
cd desktop
npm install            # 或临时软链一个已有 node_modules
npx vite build ui      # 构建界面
npx electron .         # 开发模式启动（使用仓库 .venv 的 python 跑侧车）
```

Windows 侧车与安装包的构建在 GitHub Actions 上完成（`.github/workflows/desktop-release.yml`）：
推送 `desktop/**` 到 `feat/desktop-personal`/`main` 或手动 `workflow_dispatch` 触发，
流程依次为：装依赖 → PyInstaller 打包侧车 → 冻结侧车冒烟测试（健康检查 + 无令牌 401）
→ 构建 UI → electron-builder NSIS → 静默安装（`/S /D=…`）并启动 → 校验已安装文件、
侧车 `{"event":"listening"}` 日志以及渲染进程确实把 React 挂载进 `#root` 且无
console error → 上传安装包产物 → 发布 GitHub Release。

AI 自动化（Actions `windows-latest`）只验证安装/启动/渲染，无法代替扫码登录；
真实下载需要在本机客户端里扫码登录一次。
