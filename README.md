# 工序教学视频制作工作台

我做这个工作台，是想让熟悉工序的人自己做教学视频。比如教人打孔，钻头刚碰到工件的那几秒，可以放慢、框出落点，再配一句讲解。同事打开浏览器，就能看到该看哪里、该怎么做。

**[下载 Windows x64 主机安装包](https://github.com/Aaaaqiiii/sop-video-workbench/releases/download/v1.1.1/SOP-Video-Workbench-1.1.1-win-x64.exe)** · [下载图解使用手册（HTML）](https://github.com/Aaaaqiiii/sop-video-workbench/releases/download/v1.1.1/SOP-Video-Workbench-1.1.1-Guide-zh-CN.html) · [查看版本和校验值](https://github.com/Aaaaqiiii/sop-video-workbench/releases/tag/v1.1.1)

## 怎么上线

1. 选一台用来存视频的 Windows x64 电脑，双击安装包，点「一键安装」，确认管理员授权。主机需要 .NET Framework 4.8 或以上。
2. 打开部署中心，选公司内网对应的网卡、端口和视频存储目录，点「一键上线」。默认端口是 4320。
3. 在主机上打开「本机管理入口」，设置第一个管理员，再给同事建教学者或观看者账号。
4. 把部署中心显示的「同事访问地址」发给大家。只需主机安装，同事用浏览器登录。主机要保持开机，内网设备之间要能互访。

## 谁能做什么

- **教学者**可以上传原片、排列片段、调倍速、去原声、拖动放大框和加批注。配好音后可以导出 1080p MP4，也可以导出步骤图文 PDF，或发布给同事扫码观看。
- **观看者**登录后可以观看已发布的培训片、查看步骤图文和发表评论。
- **管理员**负责分配账号和角色。原片、配音、成片和账号数据都保存在主机选定的目录。第一次安装是空工作台。

要直接在同事的浏览器里录音，用该电脑已信任的 HTTPS 证书访问。用内网 HTTP 时，可以在配音台下载本地录音页，录好后再导入。证书、备份和迁移的步骤见[主机使用说明](deployment/主机使用说明.txt)。

## 源码和技术

这是 B/S 架构。网页用 HTML、CSS 和原生 JavaScript，Node.js 在同一端口提供网页和 API，SQLite 保存业务数据，FFmpeg 负责视频合成。Windows 部署中心和服务用 C# 编写。安装包已经带上 Node.js、FFmpeg、Python 和图像处理组件。

| 目录 | 内容 |
| --- | --- |
| `app-4318/web/` | 项目库、时间轴、批注、配音台、资料库 |
| `app-4318/server/` | 账号权限、存储、合成和发布 |
| `app-4318/tests/` | 剪辑规则、账号权限和内网部署测试 |
| `deployment/` | Windows 部署中心、服务和安装包构建脚本 |

本地开发使用 Node.js 26。从仓库根目录运行下面两行，然后打开 `http://[::1]:4318/`。视频合成需要 FFmpeg 在 PATH 中，或设置 `SOP_FFMPEG` 指向可执行文件。图像标注使用安装了 Pillow 的 Python 3.12，可通过 `SOP_IMAGE_PYTHON` 指定。

```powershell
npm ci --prefix app-4318/server
node app-4318/server/index.mjs
```

如需重新打包，先准备 [FFmpeg 等运行组件](deployment/licenses/运行组件.txt)及[图像运行时和模型](work/realesrnet/SOURCES.txt)。也可以将同版本安装包用 `--layout <空目录的绝对路径>` 解包，把解包目录里 `PumpSopWorkbench/work/` 的内容复制到仓库的 `work/`，再用 64 位 Node.js 在 Windows 上运行 `node deployment/build-installer.mjs`。脚本会下载并校验 WiX 和字体，生成的 EXE 位于 `outputs/`。

本项目原创代码使用 [MIT 许可证](LICENSE)。随附的运行时、字体、模型及其他第三方组件沿用各自的许可证，详见[运行组件说明](deployment/licenses/运行组件.txt)和[界面组件声明](app-4318/web/third-party-notices.txt)。
