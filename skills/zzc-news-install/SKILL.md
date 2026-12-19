---
name: zzc-news-install
description: Install or verify the zzcNewsPipeline article workbench using its packaged DeepSeek Harness plugin or macOS app. Do not use to publish articles.
---

# 安装文章工作台

## 预检
- 选择 macOS Apple Silicon 或 DSH 插件路线。候选版仅验 Apple Silicon，本 Skill 不承诺 Intel、Linux 或 Windows 已通过。
- 检查 Node.js 22+、DSH 版本和 `dsh` 命令，导入 Word 另需 Python 3。检查当前端口和稿件位置，不读取浏览器 Cookie、密码或模型密钥。
- 确认所选资产来自用户提供的可信版本；先以配套 `SHA256SUMS` 校验。同一版本的三个包互用。校验失败即停止；不要从 main 分支下载并执行未固定的脚本。
- 本包是 1.0.0-rc.2；只用已核对的公开发行资产或本地构建产物，不使用维护者的私有构建或访问令牌。

## 安装
1. DSH 路线：使用已核验的本地 `.tgz`，征得用户同意后，在所选 DSH profile 完成安装。默认 `web`：
   ```sh
   dsh plugin --profile web add "file:/absolute/path/zzc-news-pipeline-1.0.0-rc.2.tgz"
   dsh web --host 127.0.0.1 --port 3088
   ```
   只复用协议、版本和运行代码摘要匹配的工作台，不抢占或杀原服务。若旧服务或已启用的原生插件不匹配，提示先停止并更新服务及原生包。并行试装应使用独立 DSH_HOME、数据目录及端口。不要将含登录凭据的启动链接发给别人。
2. macOS 路线：解压后把 `文章工作台.app` 移到 Applications。此 RC 仅有本机签名；如 Gatekeeper 拦截，不关闭安全功能，改用 DSH 插件路线。正式公开包应有 Developer ID 签名和公证。
3. 浏览器扩展目前未上架。私测 ZIP 的清单位于 `extension/manifest.json`，仅供解压加载，不能直接上传商店。确需采集时，用已核验的扩展 ZIP 解压目录，在 Chrome/Ego Lite 手动加载；升级未打包扩展时先备份，保留原浏览器配置和同一绝对目录，替换文件后重载原卡片，检查 ID、备注与配对。不要先卸载。换路径或转为不同 Web Store ID 时不能原地继承未发素材和授权，先保存素材再重新配对。让用户从工作台授权配对，不转交或记录配对码。未安装扩展也应可使用 DOCX 导入。
4. 在 DSH headless profile 配置文本和实际能输出图片文件的生图工具。仅检查配置是否可用，不读取或上传密钥，不未经确认调用计费模型。自动发布是单独的授权和兼容性验证。

小红书图文可手动发布，也支持在符合条件的 Ego Lite 会话中辅助填写；提交需要对已核对的稿件另行确认。安装验收不填写或提交真实笔记。安装包内的[小红书图文与浏览器连接安全说明](../../docs/xiaohongshu-publishing.md)说明了配置、限制和恢复方法。

## 验收与回退
- 检查 `GET /news/health` 是预期插件；用户在其浏览器通过启动链接进入 `/news/`，页面可打开并导入合成样稿。已配对扩展可先用公开或测试素材做验证。
- 默认不填写真实平台草稿、不提交、不撤稿；如用户明确要求另行操作，也只在使用者核对后执行。
- 升级前备份 `$DSH_HOME/zzc-news`（默认 `~/.dsh/zzc-news`，或 `ZZC_DATA_DIR` 实际值）。回退仅卸载指定版本插件并重新安装已验证旧包，保留稿件；不删除工作区和浏览器数据。
