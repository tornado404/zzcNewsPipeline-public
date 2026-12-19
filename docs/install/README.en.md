# Install the article workbench

[中文](README.md) · English · [Project home](../../README.md)

This guide is for the [v1.0.0-rc.2 public preview](https://github.com/tornado404/zzcNewsPipeline-public/releases/tag/v1.0.0-rc.2). By the end, the workbench will be running on your computer and its Chrome extension will show **Connected**. You do not need a model key, a publishing account, or a test post to verify installation. Interface labels below are in Chinese so you can find them on screen.

## 1. Check prerequisites

The commands below are for macOS Terminal. This release was tested on Apple Silicon with DeepSeek Harness (DSH) 0.2.2-rc.1. There is no Intel Mac or Windows desktop app in this release.

- Install [Node.js](https://nodejs.org/en/download) 22 or later, [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), and [Google Chrome](https://www.google.com/chrome/). Follow the DSH installation instructions to enable the `dsh` command, then open a new terminal.
- For the **DSH Web plugin** route you also need [pnpm](https://pnpm.io/installation) and network access to download dependencies on first install. Python 3 is only needed for Word imports; it is not required for this walkthrough.

```sh
node --version
dsh --version
uname -m
```

The desktop app needs `arm64` on the last line. For the plugin route, also run `pnpm --version`. Resolve any missing commands before continuing. There is no need to clone the repository or run `npm ci`.

## 2. Download and verify the release

Get all four files from [the same release](https://github.com/tornado404/zzcNewsPipeline-public/releases/tag/v1.0.0-rc.2): [SHA256SUMS](https://github.com/tornado404/zzcNewsPipeline-public/releases/download/v1.0.0-rc.2/SHA256SUMS), [zzc-news-pipeline-1.0.0-rc.2.tgz](https://github.com/tornado404/zzcNewsPipeline-public/releases/download/v1.0.0-rc.2/zzc-news-pipeline-1.0.0-rc.2.tgz) (DSH plugin), [zzc-news-chrome-1.0.0-rc.2.zip](https://github.com/tornado404/zzcNewsPipeline-public/releases/download/v1.0.0-rc.2/zzc-news-chrome-1.0.0-rc.2.zip) (extension), and [zzc-news-macos-arm64-1.0.0-rc.2.zip](https://github.com/tornado404/zzcNewsPipeline-public/releases/download/v1.0.0-rc.2/zzc-news-macos-arm64-1.0.0-rc.2.zip) (desktop launcher). The commands below download all four so the entire manifest can be verified:

```sh
mkdir -p "$HOME/Downloads/zzc-workbench-1.0.0-rc.2"
cd "$HOME/Downloads/zzc-workbench-1.0.0-rc.2"
BASE=https://github.com/tornado404/zzcNewsPipeline-public/releases/download/v1.0.0-rc.2
for f in SHA256SUMS zzc-news-pipeline-1.0.0-rc.2.tgz zzc-news-chrome-1.0.0-rc.2.zip zzc-news-macos-arm64-1.0.0-rc.2.zip; do
  curl -fL -o "$f" "$BASE/$f" || break
done
shasum -a 256 -c SHA256SUMS
```

**Expect three `OK` lines.** If a file is missing or fails verification, stop. Check the folder, names and release version, then download again. Do not mix packages from different releases. Next, choose **one** of the following launch methods.

## 3A. Open the desktop app (Apple Silicon Mac)

Extract and check the app from the download directory:

```sh
ditto -x -k zzc-news-macos-arm64-1.0.0-rc.2.zip .
codesign --verify --deep --strict "文章工作台.app"
```

A successful signature check normally prints nothing. In Finder, move **文章工作台.app** to Applications, then double-click it. Your browser should open the local workbench. To reopen it, choose **文章 → 打开文章工作台** in the Mac menu bar. The plugin is bundled; do not also install the tgz.

This is an ad hoc signed build, without an Apple Developer ID signature or Apple notarization. Verifying a checksum does not notarize the app. If macOS blocks it, **leave Gatekeeper enabled** and use 3B.

## 3B. Install the DSH Web plugin (recommended fallback)

In the download directory from step 2, run the commands below. If your own workbench is already running, stop that instance first and keep its data directory.

```sh
dsh plugin --profile web add "file:$PWD/zzc-news-pipeline-1.0.0-rc.2.tgz"
dsh web --host 127.0.0.1 --port 3088
```

Keep the terminal open. Follow the **full local sign-in URL** printed by DSH, then click **文章工作台** (Article workbench) on the DSH home page. Keep any URL containing `token` private. To stop the server, press Ctrl+C in that terminal.

## 4. Install and pair the Chrome extension

1. From the download directory in step 2, extract the extension into a permanent directory (first install):

```sh
mkdir -p "$HOME/zzc-workbench/rc2"
unzip -q zzc-news-chrome-1.0.0-rc.2.zip -d "$HOME/zzc-workbench/rc2"
```

2. Open `chrome://extensions/` in Chrome. Turn on **Developer mode**, click **Load unpacked**, and select **`zzc-workbench/rc2/extension`** in your home directory. That folder contains `manifest.json` directly. Do not select its parent folder or the ZIP.
3. In the signed-in workbench, open **更多设置 → 连接浏览器扩展** (More settings → Connect browser extension). Copy the single-use pairing code. Click the workbench extension in the Chrome toolbar to open its **文章素材** side panel.
4. Expand **连接设置** (Connection settings). For **服务地址** (Server address), enter `http://127.0.0.1:3088`, or the port you actually used. Do **not** include `/news/` or a login token. Paste the pairing code into **配对码** and click **连接** (Connect). A code expires after five minutes and cannot be reused.

## 5. Check the result

- The workbench shows **文章工作台** and **模型设置** (Model settings) at the top, alongside a **稿件库** (Draft library). An empty library is normal on first launch.
- Click **检查连接** (Check connection) in the extension. It should say **已连接 · http://127.0.0.1:PORT**. No need to click **确认素材并生成角度**: that starts the writing workflow.
- When you are ready to write, configure your own DSH creative profile and models. Illustrations also require an image model or tool. See the [project configuration notes](../../README.md#agent-配图). Pairing does not sign you into a publishing platform or grant permission to publish.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| Port 3088 is in use | Do not kill an unknown process. With the plugin route, change `--port 3088` to `--port 3090`, use the sign-in link from that terminal, and change the extension address to `http://127.0.0.1:3090`. Avoid editing the same draft from two instances. |
| Only the DSH home page appears, or you are not signed in | Use the current server’s sign-in URL rather than a bare address. If the workbench link is missing from the DSH home page, verify the plugin is installed and enabled in the `web` profile, then restart that service. |
| Pairing fails or the extension disconnects | Verify the server is running and the ports match. Request a fresh pairing code. Keep the same Chrome profile and unpacked directory; a changed extension ID or workbench data directory requires pairing again. |
| Old drafts remain after reinstall, or you want a backup | By default, data lives in `$DSH_HOME/zzc-news`, or `~/.dsh/zzc-news` when unset; `ZZC_DATA_DIR` overrides it. Stop the service before backing it up. Do not share the directory: it can contain credentials, drafts, and authorizations. Removing the plugin does not remove your data. |
