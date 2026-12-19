# 安装文章工作台

中文 · [English](README.en.md) · [返回项目首页](../../README.md)

本指南适用于[公开试用版 v1.0.0-rc.2](https://github.com/tornado404/zzcNewsPipeline-public/releases/tag/v1.0.0-rc.2)。目标：在自己的电脑上打开工作台，并看到 Chrome 扩展显示「已连接」。**不用登录内容平台、填写模型密钥，也不用发布测试文章。**

## 1. 准备环境

以下命令在 macOS 终端中运行。目前验证的是 Apple Silicon Mac 和 DeepSeek Harness（DSH）0.2.2-rc.1；这个版本没有 Intel Mac 或 Windows 的桌面安装包。

- 安装 [Node.js](https://nodejs.org/en/download)（22 或更高版本）、[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 和 [Chrome](https://www.google.com/chrome/)。依照 DSH 自己的安装说明启用命令行，重新打开终端。
- 选用下面的 **DSH Web 插件**时，还需要 [pnpm](https://pnpm.io/installation) 和首次下载依赖的网络连接。Python 3 仅用于导入 Word，本次安装验收不需要。

```sh
node --version
dsh --version
uname -m
```

桌面包需要最后一行显示 `arm64`。如果走插件路线，再运行 `pnpm --version`。命令找不到时先补齐对应依赖；这里不需要克隆仓库或执行 `npm ci`。

## 2. 下载并核对发行包

从[同一个 Release](https://github.com/tornado404/zzcNewsPipeline-public/releases/tag/v1.0.0-rc.2)下载：[SHA256SUMS](https://github.com/tornado404/zzcNewsPipeline-public/releases/download/v1.0.0-rc.2/SHA256SUMS)、[zzc-news-pipeline-1.0.0-rc.2.tgz](https://github.com/tornado404/zzcNewsPipeline-public/releases/download/v1.0.0-rc.2/zzc-news-pipeline-1.0.0-rc.2.tgz)（DSH 插件）、[zzc-news-chrome-1.0.0-rc.2.zip](https://github.com/tornado404/zzcNewsPipeline-public/releases/download/v1.0.0-rc.2/zzc-news-chrome-1.0.0-rc.2.zip)（扩展）、[zzc-news-macos-arm64-1.0.0-rc.2.zip](https://github.com/tornado404/zzcNewsPipeline-public/releases/download/v1.0.0-rc.2/zzc-news-macos-arm64-1.0.0-rc.2.zip)（桌面启动器）。下面一次下载四个文件，以便校验清单中所有项目：

```sh
mkdir -p "$HOME/Downloads/zzc-workbench-1.0.0-rc.2"
cd "$HOME/Downloads/zzc-workbench-1.0.0-rc.2"
BASE=https://github.com/tornado404/zzcNewsPipeline-public/releases/download/v1.0.0-rc.2
for f in SHA256SUMS zzc-news-pipeline-1.0.0-rc.2.tgz zzc-news-chrome-1.0.0-rc.2.zip zzc-news-macos-arm64-1.0.0-rc.2.zip; do
  curl -fL -o "$f" "$BASE/$f" || break
done
shasum -a 256 -c SHA256SUMS
```

**三个包都应显示 `OK`。** 若出现 `FAILED` 或找不到文件，请停在这里，检查下载目录、文件名和发行版本，重新下载再验；不要安装混用版本的包。以下两种启动方式只选一种。

## 3A. 双击启动：Apple Silicon Mac

在刚才的下载目录解压并检查应用：

```sh
ditto -x -k zzc-news-macos-arm64-1.0.0-rc.2.zip .
codesign --verify --deep --strict "文章工作台.app"
```

校验成功通常无输出。用访达把「文章工作台.app」移到「应用程序」，然后双击。浏览器应打开本机工作台；可从菜单栏「文章」→「打开文章工作台」再次进入。应用内含插件，**不用再安装 tgz**。

这个包只有临时本机签名，没有 Apple 开发者签名或公证。哈希校验并不等于 Apple 公证。如果 macOS 拦截，**不要关闭 Gatekeeper**；跳到 3B 即可。

## 3B. 安装到 DSH Web：推荐的备用方式

回到第 2 步的下载目录。若这台机器已有工作台，先停止你自己启动的旧服务，保留数据目录。执行：

```sh
dsh plugin --profile web add "file:$PWD/zzc-news-pipeline-1.0.0-rc.2.tgz"
dsh web --host 127.0.0.1 --port 3088
```

保留该终端窗口。打开 DSH 输出的**完整本机登录链接**，在首页点「文章工作台」。不要把带 `token` 的链接发给别人。停止服务时在这个终端按 Ctrl+C。

## 4. 安装并配对 Chrome 扩展

1. 在第 2 步的下载目录执行下面命令，把扩展保存在固定位置（首次安装）：

```sh
mkdir -p "$HOME/zzc-workbench/rc2"
unzip -q zzc-news-chrome-1.0.0-rc.2.zip -d "$HOME/zzc-workbench/rc2"
```

2. Chrome 打开 `chrome://extensions/`，开启「开发者模式」，点「加载已解压的扩展程序」，选择主目录下 **`zzc-workbench/rc2/extension`**，它里面应直接有 `manifest.json`。不要选 ZIP 或上一级目录。
3. 在已登录的工作台右上角，点 **更多设置 → 连接浏览器扩展**，取得一次性配对码。再点 Chrome 工具栏的工作台扩展图标，打开「文章素材」侧边栏。
4. 展开 **连接设置**；「服务地址」填 `http://127.0.0.1:3088`（改过端口就填实际端口，**不加** `/news/` 或登录令牌）。粘贴配对码，点「连接」。配对码五分钟有效，只能用一次。

## 5. 怎样算安装成功？

- 工作台顶部显示「文章工作台」「模型设置」，页面上有「稿件库」。首次没有稿件是正常的。
- 扩展点「检查连接」后显示 **「已连接 · http://127.0.0.1:端口」**。无需点「确认素材并生成角度」，这会进入创作流程。
- 准备真正写稿时，再配置自己的 DSH 创作 profile 和模型。生成图片还要配可用的生图模型或工具；参见[项目说明](../../README.md#agent-配图)。扩展配对与平台账号登录、自动发布权限是三件不同的事。

## 常见问题

| 现象 | 怎么处理 |
| --- | --- |
| 工作台没打开，提示 3088 被占用 | 不要终止不认识的进程。插件方式可把 `--port 3088` 换成 `--port 3090`，使用新终端输出的登录链接，扩展也改为 `http://127.0.0.1:3090`。不要在两份服务里同时改同一篇稿件。 |
| 只有 DSH 首页或提示未登录 | 打开当前服务输出的登录链接，不是直接访问裸地址。首页无「文章工作台」时确认插件装在 `web` profile、已启用，并重启该服务。 |
| 配对失败或刷新后又断开 | 检查端口和工作台是否仍运行；重新生成配对码。用加载扩展时的同一浏览器配置和固定扩展目录。扩展 ID 或工作台数据目录变化后需要重新配对。 |
| 重装后还看到旧稿，或想备份 | 数据默认在 `$DSH_HOME/zzc-news`（未设置时是 `~/.dsh/zzc-news`）；`ZZC_DATA_DIR` 可指定其他目录。停止服务后备份，勿共享其中的密钥、稿件和授权信息。移除插件不会清空数据。 |
