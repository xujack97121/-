---
name: xhs-workbench-release
description: 小红书采集工作台功能更新后的唯一 macOS 安装、版本递增、应用内更新和 GitHub Release 交付。仅适用于本工作台。
---

## 一个安装位置

- 保持 bundle ID `com.xujack.xhscollector.multiaccount`、产品名称及正式用户数据路径不变。唯一可启动的交付物是 `/Applications/小红书多账号采集工作台.app`。不要直接打开 `release/`、下载目录或 DMG 里的应用。
- 对照远端 `main` 和最新稳定 release 递增版本，同时修改 package、锁文件、发布说明。`npm run check` 和相关桌面冒烟通过后运行 `npm run package:mac`；本机脚本在临时目录构建、验证签名、正常退出旧程序、原位替换并打开固定路径。如果用户正在实际采集或编辑，先让其保存和结束任务，不要强退。
- 交付时核对主进程路径、Info.plist 版本和重复 bundle。仅清理经路径及 bundle ID 双重确认的旧构建；挂载的同产品安装盘应正常弹出，不删除 DMG 文件。不删除、复制或上传任何正式或预览 profile。隔离验收后提示用户：退出预览，再从应用程序目录正常打开即可使用原正式数据。

## GitHub 与客户端更新

- 除用户明确要求仅本地外，把审阅过的产品源码、版本和发布配置同步到 `xujack97121/-` 的 `main`。先验证远端及基线，再正常提交和推送；不强推，不重建无父提交的历史，不覆盖已发布 tag。没有写权限就停在本地，报告待推送版本；不要索取明文 token。
- 遵循仓库 `RELEASE_PROCESS.md`。Actions 成功且 latest 的 tag、commit、安装包和对应更新清单均核对完成，才能说“已发布”。本机安装成功不等于 GitHub 发布成功。
- 签名 macOS 走原生 updater；无 Developer ID 的版本只检查稳定版本并提供官方下载。禁止关闭签名校验、移除隔离标记或通过自制远程脚本绕过更新安全边界。
