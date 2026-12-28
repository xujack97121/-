# 本机交付约定

每次更新、打包或发布本工作台，先遵循 `.agents/skills/xhs-workbench-release/SKILL.md`。每次功能更新默认只做验证和本机安装，核对运行路径后报告结果。仅当用户明确要求本次发布时，才推送到 GitHub 并执行发布流程。推送 `main` 会自动触发发布，属于发布操作。发布授权只适用于当次发布。

本机只保留 `/Applications/小红书多账号采集工作台.app`，不再从构建目录启动副本。验证通过后 `npm run package:mac` 自动覆盖安装并打开隔离预览。已有自定义构建用 `bash scripts/open-mac-preview.sh "本次构建的 .app 绝对路径"`。不强退、不复制登录数据、不自动开始任务。用户要求发布时，分别报告本机安装和 GitHub 发布结果。
