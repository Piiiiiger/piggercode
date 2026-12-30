<div align="center">
  <img src="apps/ui/sources/assets/images/logotype-dark@2x.png" alt="PiggerCode" width="360" />
  <p><b>在浏览器里管理自己服务器上的 Claude Code、Codex 和 Antigravity 会话</b></p>
  <p><a href="README.en.md">English</a></p>
</div>

PiggerCode 是一个自托管的工具。Claude Code、Codex 和 Antigravity CLI 跑在你自己的服务器或电脑上，网页端通过你自己的中继连上它们：看会话、发消息、审批权限、接着干活，在电脑和手机浏览器上都能用。会话内容端到端加密，中继只负责转发。

它基于开源项目 [Happier](https://github.com/happier-dev/happier)，去掉了官方云、使用统计、反馈渠道和用不到的代理。这是个人项目，按自己的需要维护。

## 安装

需要 Linux（x64，glibc）或 macOS，并装好 tmux（Debian、Ubuntu 用 `sudo apt install tmux`，macOS 用 `brew install tmux`，Intel Mac 上它要现场编译，很慢，可以改用 [MacPorts](https://www.macports.org) 的 `sudo port install tmux`）。

1. 安装命令行工具。它只装在 `~/.piggercode` 里，不需要 root：

   ```bash
   curl -fsSL https://raw.githubusercontent.com/Piiiiiger/piggercode/pigger/install.sh | sh
   ```

2. 新开一个终端，运行 `piggercode setup`，选「On this computer」。它会装好中继和后台服务，然后给出一个链接：在浏览器里打开，新建账号，批准这台电脑。还没有装代理的话，它接着会问要装哪一个。
3. 在网页的「设置 → 账号与额度」里添加账号：Claude 或 Codex 订阅、API 密钥，或其他提供商的 Anthropic 兼容接口。然后回到首页新建会话。「自动分配」使用订阅账号；一个订阅账号都没有时，网页会改用你的 API 密钥账号，按用量计费，并在输入框上方标明。从终端启动的会话和后台任务不会自动使用密钥账号，要先在同一页的「代理的默认账号」里选好。

装在没有浏览器的服务器上时，先在自己的电脑上运行 `ssh -L 3005:127.0.0.1:3005 用户名@服务器`，再打开那个链接。

想在手机和其他电脑上用，中继需要一个 HTTPS 地址，因为浏览器只允许 HTTPS 网页做加密。反向代理的写法，以及多台电脑、更新、备份和卸载，见[部署指南](docs/deployment.md)。

## 安全

- 能登录你账号的人，就能在你连接的电脑上运行命令。密码要足够长，不用的设备及时退出登录。
- 新的中继只收第一个账号，之后就不能再注册。先建好自己的账号，再把中继放到公网。
- 网页由中继提供，所以中继要放在自己信任的机器上。

## 功能

- **文件夹视图**：侧栏像 VS Code 的资源管理器，按服务器上的文件夹列出会话，在哪个文件夹里开的会话就在哪里。文件夹上面另有三组：「待处理」（等你授权、出错、跑完还没看的）、「运行中」和「空闲」（其余的会话）。可以在任意文件夹新建会话，右键新建、重命名、删除文件夹，也可以把某个文件夹设为顶层。
- **回收站和批量删除**：删除的会话先移到会话列表底部的回收站，7 天内可以恢复，之后永久删除；7 天没用过的会话也会自己移进去。要一次删很多个，在侧栏「项目」那一行的「⋯」里点「选择会话」（或在某个会话的菜单里点「选择」），勾选后点底部的「删除会话」；正在运行的会话会先停止。
- **文件管理**：点侧栏顶上放大镜左边的图标，侧栏就换成服务器上的文件，再点一下回到会话。可以预览文本（带语法高亮）和图片，复制路径、下载、重命名、删除。
- **项目骨架**：每个项目一张思维导图，写着它有哪些部分、各管什么、代码在哪。在会话里点右边那排图标里的「项目骨架」，图就开在会话旁边，AI 干完活会自己更新；也可以打开侧栏里项目文件夹的菜单，点「项目骨架」。还没有的话，选一个 AI，点「生成骨架」：它在后台把项目看一遍，几分钟后图就出现在那里，不会多出一个会话。想加东西，就在图上它该在的位置点 ＋，写清要做成什么样，旁边会拼好提示词，可以直接开新会话，也可以复制。骨架就是项目里的 `.piggercode/project-map.md`，自己和 AI 都能改，不进 Git。
- **主题商店**：在「设置 → 外观 → 主题商店」里看每个主题的小图，点一下就换。内置「终端」「悬浮」「纸墨」「像素」「粗线」五个主题，各有浅色和深色，颜色、字体、边框和会话列表的样子一起换。可以固定用浅色或深色，也可以跟随系统。还能自己做主题，或者导入 VS Code 的主题。每台设备各选各的。
- **Claude Code、Codex 和 Antigravity**：新建会话、代理选择和设置里只列这三个，每个会话都是它们自己的终端。Antigravity 是谷歌的 `agy`（可以用 Google AI Pro 账号登录）：第一次在会话终端里运行时按它的提示登录，其他设置在它自己的界面里改。服务器上有几个谷歌账号时（Linux），新会话会选一个能用所选模型、额度也够的账号，额度用完就换到下一个账号接着做。
- **账号密码登录**：在「设置 → 账号 → 用户名和密码」里设好之后，任何浏览器都能用用户名和密码登录，登录一次就会记住。密码只在浏览器里用来解开账号密钥，不会发给中继。在一台已经登录的设备上设置一次即可；忘了密码时，用任何一台还登录着的设备重新设置。应用不再显示账号密钥，也不再提醒备份。
- **命令行**：在服务器上输入 `piggercode claude`、`piggercode codex` 或 `piggercode agy`，开的就是网页端里的那种会话：两边都看得到，关掉窗口也继续跑。按 Ctrl-B 再按 D 可以离开而不结束它，`piggercode resume` 列出所有会话，选一个就能回去。
- **直连会话**：可以打开服务器上已有的 Claude Code 和 Codex 会话，在它自己的终端里接着做；删除 Codex 会话时，服务器上的那份也一起删掉。
- **共享文件夹**：发送的附件按原文件名存到服务器上的一个文件夹（默认 `~/Downloads`），同名文件自动编号，不会覆盖。网页里可以上传下载，也能按设置里给出的命令用 SSHFS 挂载到自己的电脑。
- **桌面版**：macOS、Windows、Linux 安装包在本仓库的 Releases 里。第一次打开时填一次中继地址并登录。在 macOS 和 Linux 上，在应用里就能把这台电脑接入（它会装好后台服务，菜单栏或托盘里有图标）。这样接入的电脑不运行这些代理，它们只在服务器上跑；电脑只给服务器共享文件夹、执行远程命令。Windows 上的应用只能查看和操作会话，还不能接入电脑，因为命令行没有 Windows 版。macOS 和 Linux（AppImage）有新版本时会在应用里提示，点一下就能更新。
- **远程命令**：在电脑详情页打开「远程命令」开关后，同一账号下其他电脑上的代理可以在这台电脑上执行 shell 命令，类似 `ssh 主机 命令`。默认关闭，打开前会确认。
- **干净**：没有使用统计、崩溃上报、应用评分、更新日志、反馈和原版文档链接，也不会从原版的服务器或仓库下载任何东西。

## 组成

| 目录 | 作用 |
| --- | --- |
| `apps/ui` | 网页端（Expo / React Native Web），也包含手机和桌面端的代码 |
| `apps/cli` | CLI 和守护进程：在服务器上启动、托管代理会话，处理文件传输 |
| `apps/server` | 中继服务器 |
| `apps/stack/bin` | 运行测试和检查用的小脚本 `hstack-exec` |
| `packages/*` | 共享的协议、传输和工具代码 |

## 开发

需要 Node 22（22.15 起）或 24 及以上，以及 Yarn 1.22。下面的命令都在仓库根目录运行：

```bash
yarn install --frozen-lockfile

# 网页端，生成到 apps/ui/dist
(cd apps/ui && APP_ENV=production PIGGERCODE_EMBEDDED_POLICY_ENV=production EXPO_UNSTABLE_WEB_MODAL=1 \
  yarn -s expo export --platform web --output-dir dist)

# CLI
yarn workspace @piggercode/transfers build
yarn workspace @piggercode/cli build

# 类型检查和测试
yarn typecheck
yarn test
yarn test:integration
```

内部文档（英文）从 [docs/README.md](docs/README.md) 开始：测试怎么分类见 [docs/testing.md](docs/testing.md)，安装包怎么构建和发布见 [docs/binary-runtime.md](docs/binary-runtime.md#releases-in-this-fork)。

## 配置

- 应用名、版本号、提供哪些代理和仓库链接都在 `apps/ui/appVariantConfig.cjs` 的 `APP_BRAND` 里。
- 中继的地址不写在代码里。网页端直接使用自己所在的网址；CLI 用 `setup --relay <中继地址>` 连接，或者在环境变量 `PIGGERCODE_BUILTIN_RELAY_URL` 里给出默认中继；手机端和桌面端可以在构建时用 `EXPO_PUBLIC_PIGGERCODE_SERVER_URL` 指定，没有指定时第一次打开会请你填中继地址（Releases 里的桌面版就是这样）。
- 生产构建默认关闭的功能列在 `.github/feature-policy/production.json`。

## 许可

MIT，见 [LICENCE](LICENCE)。PiggerCode 基于 Happier，保留原项目的版权声明。Claude、Codex、Antigravity 等名称和标志归各自的公司所有，PiggerCode 与这些公司没有隶属关系。
