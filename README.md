<div align="center">

# WebSSH

**把 SSH 搬进浏览器**

一个 Cloudflare Worker + 一个 R2 桶 · 无需服务器 · 免费计划够用

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/jinhuaitao/OneSSH)

`SSH-2 自研协议栈` · `多标签终端` · `SFTP 文件管理` · `PWA`

</div>

---

## ✨ 功能

| 🖥️ 主机 | ⌨️ 终端 | 📁 文件 |
| :---: | :---: | :---: |
| 域名 / IPv4 / IPv6<br><sub>密码 · 私钥 · 快速连接</sub> | 多标签 · 实时监控<br><sub>按键条 · 代码片段分组</sub> | SFTP 全功能<br><sub>浏览 / 上传 / 在线编辑</sub> |
| **🌐 仪表盘** | **🗝️ 凭据库** | **🛡️ 安全** |
| 分组筛选 · 点阵地球<br><sub>可拖拽旋转 · 主机定位</sub> | 账号与私钥复用<br><sub>AES-GCM 加密存储</sub> | 主机密钥强校验<br><sub>同源防护 · 会话录制</sub> |

## ⚡ 连接速度

握手路径按「少等往返」重排过，对 OpenSSH / Dropbear / ssh2 等服务端兼容：

- **提前开始**：TCP 一连上就发版本串、KEXINIT 与 ECDH_INIT，不等服务器 banner；
- **凭据并行**：密钥交换与 R2 读取、前端 `init` 消息同时进行，KEX 完成时密码通常已就绪；
- **服务请求前置**：NEWKEYS 写出后立即发 `ssh-userauth`，把「等 NEWKEYS + 等服务接受」压成一个往返；
- **已知主机预取**：主机指纹在 TCP 建连时就开始读，验签不再等 R2。

在 100ms RTT 的链路上，`TCP 已连接 → shell ready` 从约 700ms 降到约 620ms（本地 ssh2 基准，`node tools/bench-handshake.mjs --delay=50 --rounds=5` 中位 621-622ms；`--delay=0` 中位约 178ms）；
浏览器到边缘的一整个往返也被 `warm()` 与握手重叠，`curve25519` 密钥对在 `warm()` 里与 socket 建连并行生成。可自行复测：

```bash
npm install
node tools/bench-handshake.mjs --delay=50 --rounds=5
```

启动与 R2 也做了并行化：前端启动改走一次 `GET /api/bootstrap`（主机/分组/密钥库/常用账号/片段/已知主机一次返回，失败回退逐个接口）；R2 `list` 按上限 1000 条翻页（原来 500），`listJSON` 边翻页边并发回读（读与下一页 list 重叠），批量并发从 24 提到 50；分组增改删不再为了构造响应重复全扫主机。模拟 R2（每操作 20ms 延迟、10 条/页、100 台主机）下 bootstrap 约 336ms → 256ms、`listJSON(hosts)` 约 315ms → 232ms、新增分组约 798ms → 320ms；真实 R2 每页可达 1000 条，100 台主机通常只需 1 次 list 往返。

**列表页不再逐条回读正文**：主机 / 已知主机写入时，顺手把「列表页要的那份投影」（`publicHost` 的结果，不含任何密文）压进 R2 的 `customMetadata`，列表用 `list({ include: ['customMetadata'] })` 一次拿全。100 台主机的首屏从 `1 次 list + 100 次 GET`（101 个子请求）变成 **1 次 list（1 个子请求）**，也就顺带摘掉了免费计划「每请求 50 子请求」的天花板。摘要和正文在同一个 `put` 里落盘，不会各写一半；摘要带结构版本号，老对象/旧版本/损坏的摘要一律回退成读正文，读到的内容永远是对的，下次编辑保存自动补上。同一份数据（100 台主机）实测：

| 场景 | 改前 | 改后 | R2 子请求 |
| :--- | ---: | ---: | ---: |
| `listJSON(hosts)`（旧读法） | 43ms | — | 101 |
| `listDigest(hosts)`（新读法） | — | 21ms | **1** |
| `GET /api/hosts` | ~80ms | 43ms | 101 → **2** |
| `GET /api/bootstrap` | ~80ms | 44ms | 18 → **8** |
| `GET /api/groups` | ~100ms | 43ms | 61 → **3** |
| `POST /api/groups`（新增） | ~140ms | 66ms | 63 → **4** |

（每操作 20ms 延迟、100 条/页——即真实 R2 下 100 台主机一页装完的情形。）另外几个写接口不再「读完再读一遍」：`saveGroups/saveKeys/saveCreds/saveSnippets` 直接复用调用方刚读到的那份记录，每次写少一次 R2 往返。主密钥缓存 60 秒 TTL（轮换/导入时显式失效）；连接预算改有界扫描。可自行复测（`--page-size=10` 可模拟最坏分页）：

```bash
node --import ./tests/register.mjs tools/bench-r2.mjs --page-size=100
```

SFTP 分块按实测调过：`READ_CHUNK` 256K、`WRITE_CHUNK` 128K、并发保持 4（10MB 上传在 10ms 延迟下从约 3.6s 降到约 1.9s；0 延迟下载反而略慢于 128K，属噪声/重组开销，见 `OneSSH-perf-SUMMARY.md`）。可自行复测：

```bash
node tools/bench-transfer.mjs --read-chunk=262144 --write-chunk=131072 --delay=10
```

## 🚀 部署

**最快路径**：点上面的部署按钮，连接 GitHub，完成后打开 Worker 域名。

<details>
<summary><b>手动部署（5 步）</b></summary>

1. 控制台开通 **R2**（同意条款即可）
2. 仓库推到 GitHub（公开私有都行）
3. Workers & Pages → Create → **Connect to Git**
4. 构建设置：`Build = npm install`，`Deploy = npx wrangler deploy --keep-vars`
5. 部署后设置 `WEBSSH_SETUP_TOKEN` 密钥，打开域名初始化管理员

```bash
npx wrangler secret put WEBSSH_SETUP_TOKEN   # 必须设置，否则拒绝初始化
```

> R2 绑定故意不写桶名：首次部署自动建桶绑定。改 `wrangler.jsonc` 的 `name` 等于换一套数据。

</details>

## 🧭 使用

- **连接**：点主机行直连；未存凭据则弹窗临时输入。左侧闪电图标可临时连任意公网地址
- **AI 助手**：终端页顶部点 **AI**，输入「安装 nginx」等自然语言需求，自动识别系统后生成并执行命令（需配置 `API_KEY` / `API_URL` / `MODEL`，见上文）
- **地区**：添加主机时输入内置城市（如「东京」「北京」）会自动填入对应国家/地区，下方按钮高亮并给出提示，仍可手动改；未收录城市需自己选
- **代码片段**：新建/编辑时可填「分组」，面板顶部按分组切换（含「未分组」），片段行内也带分组标签
- **搜索**：顶部搜索框按名称/地址/用户名/分组/城市/备注过滤，`⌘K` 或 `/` 聚焦
- **文件**：终端顶部「文件」走 SFTP，单文件上限 64 MB，上传先写临时文件再覆盖，中断不毁原文件；文件列表里可改权限（chmod，0-7777，支持 setuid/setgid/sticky），符号链接改的是链接目标；不支持 chown / 改时间
- **快捷键**：`Ctrl/⌘+Shift+C/V` 复制粘贴（多行先确认）· `+F` 全屏 · `+R` 重连 · `+W` 关标签 · `Alt+1…9` 切标签
- **PWA**：Chrome「安装」或 Safari「添加到主屏幕」，可当独立应用打开

<details>
<summary><b>⌨️ 全部快捷键</b></summary>

| 快捷键 | 作用 |
| :--- | :--- |
| `Ctrl/⌘ + Shift + C` / `+ V` | 复制选中 / 粘贴（两行以上先确认） |
| `Ctrl/⌘ + Shift + F` / `+ R` / `+ W` | 全屏 / 重连 / 关闭当前标签 |
| `Alt + 1…9` | 切换标签 |
| 右键 | 浏览器原生菜单（不粘贴） |
| `⌘/Ctrl + K` 或 `/` | 聚焦搜索框 |
| `Esc` | 清空搜索 |
| 触屏长按 | 浮动菜单：复制 / 全选 / 粘贴；按住不放继续拖动可跨行扩选，拖到上下边缘自动滚屏 |

</details>

## 🤖 AI 助手

终端页顶部的 **AI** 按钮会打开侧边 AI 面板。直接用自然语言描述需求（例如「安装 nginx」），WebSSH 会：

1. **自动识别系统**：通过 SSH 执行探测，读取 `uname`、`/etc/os-release`、主机名、当前用户 UID、`systemd` / `sudo` 是否可用与可用包管理器（`apt-get / dnf / yum / apk / pacman / zypper`）；
2. **交给 AI 生成命令**：把系统信息、最近一次命令执行结果（如有）与你的需求发给 OpenAI 兼容接口，要求返回结构化 JSON（说明 + 命令列表 + 风险等级）；提示词要求命令尽量简短直接（通常 1~2 条、不默认 `update`、不追加多余验证/复杂脚本）；提示词内置简化示例（如 Ubuntu 安装 nginx 只需 `sudo apt-get install -y nginx`）；服务端还会保守简化冗余写法（展开 `sh -c`/`bash -c` 包装、把顶层 `a && b` 长链拆成逐条短命令、去掉 apt 前多余的 `DEBIAN_FRONTEND=noninteractive`、root 下多余的 `sudo`）；
3. **自动执行并回传结果**：默认把命令依次发送到当前交互式终端执行，每条命令都有状态、退出码与可展开的输出；某一步失败会停下，后续命令标记为「已跳过」，并出现 **「让 AI 分析失败原因」** 按钮，一键把失败命令、退出码与输出发回 AI 生成修复命令；下一轮对话也会自动带上最近一次执行结果。

面板顶部会显示识别出的系统、包管理器与是否 root（例如 `Ubuntu 22.04.3 LTS · apt-get · root`），底部可勾选：

- **自动执行**（默认开）：低/中风险命令自动发送到终端；**高风险命令（如 `rm -rf`、`mkfs`、`dd`、`shutdown`）不会自动执行**，必须手动点「执行」确认；
- **附带终端输出**（默认关）：勾选后会把终端最近约 2000 字输出一起作为排查上下文发给 AI；不勾选时只发送系统信息与你的需求，不发送终端内容与任何主机凭据；
- **停止**：AI 思考中可中止请求；命令执行中会向终端发送 `Ctrl+C` 并跳过剩余命令。

其他细节：

- **高风险二次确认**：手动点击高风险命令（或「执行全部」）会先弹出确认框，不会一点就跑；失败/超时的输出默认展开，失败后出现「让 AI 分析失败原因」，请求失败/停止后可点「重试」；未执行或中断的命令可点「执行全部」重新依次执行；
- **引用选中内容**：在终端中选中文本后点输入框下方的「引用选中」（触屏长按选区菜单也有「问 AI」），选中的内容会作为本次提问的上下文发给 AI（用户消息里也会显示引用摘要）；
- **环境上下文更完整**：除系统/包管理器/root/systemd/sudo 外，还会读取 shell 通过 OSC 7 上报的当前目录（`cwd`）一并提供给模型；
- **耗时与用量**：每条 AI 回复底部显示模型、响应耗时与 token 用量（上游返回 `usage` 时），每条命令显示执行耗时；
- **上游重试**：AI 接口网络错误、429 或 5xx 会自动重试一次；
- **命令预检**：后端会对模型返回的命令做二次预检——包管理器是否匹配识别到的系统（apt/dnf/yum/apk/pacman/zypper）、安装命令是否缺少 `-y`/`--noconfirm` 等非交互参数、是否包含 `vim`/`top`/`less`/`ssh` 等交互式程序或 `tail -f` 长驻命令、root 下多余的 `sudo`、非 root 且无 `sudo` 等；命中会卡住自动执行的问题时，面板显示警告并暂停自动执行，等待手动确认；
- **只读模式**：勾选后 AI 只生成查询/诊断命令（`ls`/`cat`/`df`/`free`/`systemctl status`/`journalctl` 等），提示词禁止修改类命令；服务端预检会再次拦截 `apt-get update/install`、`rm`、`sed -i`、重定向写入、`systemctl restart/enable`、`nginx -s reload`、`docker rm` 等修改命令并暂停自动执行；
- **自动诊断**：勾选后，自动执行的命令失败或超时会自动把失败命令、退出码与输出发回 AI 分析原因并给出修复命令（仅自动触发一次，避免循环；也可随时手动点「让 AI 分析失败原因」）；
- **导出对话**：面板顶部「导出」可把当前对话（含引用、命令、状态、输出与警告）下载为 Markdown 文件；
- **多命令结果上下文**：下一轮对话会把最近一次执行的至多 4 条命令结果（命令、退出码、状态、输出摘要）一起发给 AI；历史消息按总字符预算裁剪，避免上下文膨胀；
- **更友好的错误提示**：上游 401/403/404/429/5xx 会附带中文原因说明（如 `API_KEY 无效或已过期`、`请检查 API_URL 与 MODEL`）；
- **选项偏好记忆**：自动执行、附带终端输出、只读模式、自动诊断四个开关保存在浏览器 `localStorage`，下次打开保持上次选择；
- **对话持久化**：对话按 `主机:端口:用户名` 存在当前标签页的 `sessionStorage` 中，刷新页面或重连后自动恢复（关闭标签页即清除），「清空」会同时清掉本地记录；
- **快捷开关**：`Alt+A` 开关 AI 面板；输入框随内容自动增高；
- AI 回复支持轻量 Markdown（代码块、行内代码、加粗）渲染；单条命令等待上限 10 分钟（可在终端里继续与 `sudo` 密码提示交互）；设置页会显示 AI 是否已配置及当前模型，并提供「测试连接」按钮。

### 环境变量

在 Cloudflare Worker 的 **Variables and Secrets** 里添加：

| 变量 | 类型 | 说明 |
| :--- | :--- | :--- |
| `API_KEY` | Secret（推荐） | AI 接口密钥，服务端以 `Authorization: Bearer <API_KEY>` 调用 |
| `API_URL` | Variable | OpenAI 兼容接口地址：可填 `https://api.openai.com/v1`、完整 `.../chat/completions`，或只填域名（自动补 `/v1/chat/completions`） |
| `MODEL` | Variable | 模型名，例如 `gpt-4o-mini`、`deepseek-chat`、`qwen-plus` 等 |

命令行配置示例：

```bash
npx wrangler secret put API_KEY
# API_URL / MODEL 可写在 wrangler.jsonc 的 vars 里（见注释），或在控制台添加
npm run deploy        # 等价于 wrangler deploy --keep-vars，保留控制台已配置的环境变量
```

> **重新部署请保留已添加的环境变量**：`wrangler.jsonc` 已设置 `"keep_vars": true`，且 `npm run deploy` 带 `--keep-vars`，即使通过 Workers Builds 直接执行 `npx wrangler deploy` 也不会删除你在 Cloudflare 控制台设置的 `API_KEY` / `API_URL` / `MODEL` 等变量；`API_KEY` 作为 Secret 也不会被任何部署删除。

本地开发可复制 `.dev.vars.example` 为 `.dev.vars` 并填入 `API_KEY` / `API_URL` / `MODEL`（`.dev.vars` 含密钥，不要提交到仓库）。

也可以直接改 `wrangler.jsonc`：

```jsonc
"vars": {
    "API_URL": "https://api.openai.com/v1",
    "MODEL": "gpt-4o-mini"
}
```

未配置时面板会提示缺少哪些变量，`/api/ai/chat` 返回 503；`/api/ai/status` 只返回 `{ configured, model, missing }`，不会把 `API_KEY` 下发到浏览器。

### 安全与限制

- 所有 AI 请求都走 Worker 端转发并复用登录态鉴权 + 同源校验，浏览器只访问同源 `/api/ai/*`（不放开 CSP）；
- 每个会话的 AI 请求限流为 **5 分钟 30 次**，避免误操作或会话泄露时刷爆 API 额度；
- 风险等级由服务端二次评估（模型自报 + 破坏性命令规则），命中高危规则一律 `high`，前端不自动执行；
- 命令在交互式 shell 中执行，所以 `sudo` 密码提示、安装进度条都能正常交互；执行结果通过隐藏标记读取退出码，标记命令的回显由 `public/js/ai-stream.js` 按行状态机清除（兼容 bash/zsh 在窄终端折行时插入 `\r`、`\x1b[K` 等控制序列的情况）；
- AI 输出仍可能出错，自动执行前请确认命令内容，生产环境建议先关闭「自动执行」。

## 🔐 安全

- **单管理员**：无注册入口，口令 PBKDF2-SHA256 加盐存储，可选环境变量 pepper 加固
- **两步验证（可选）**：TOTP（RFC 6238，HMAC-SHA1，30 秒步长，±1 步容差，同一验证码防重放）+ 10 个一次性备用码（只存 SHA-256 哈希）；设置页可启用 / 停用（停用需密码 + 验证码），登录与导出都可要求验证码
- **会话**：256 位随机 token，HttpOnly + SameSite=Lax，30 天绝对 / 7 天空闲过期，绑 UA 与 IP 网段，改密踢掉所有设备
- **加密**：主机密码、私钥、常用账号、会话录制均 AES-GCM，v2 密文绑定字段归属（AAD），搬走解不开
- **主机密钥**：握手先验签，指纹首次记录、变更即拒绝，无法「点继续」绕过中间人
- **防线**：写接口 Origin 同源校验 · CSP/COOP/CORP/HSTS · 登录失败 6 次锁 15 分钟 · 连接频率预算 · 只连公网；字面私网 / 保留地址在创建与建连时都直接拒绝（`10/8、172.16/12、192.168/16、127/8、169.254/16、::1、fc00::/7、fe80::/10` 等，`2001:db8::/32` 文档段除外）；未登录时 `/api/state` 只返回 `{setup, authed}`，不暴露版本号与初始化配置
- **数据**：主机 / 密钥库 / 常用账号 / 分组 / 片段带 `version` 乐观并发（POST 可带 `expectedVersion`，冲突返回 409）；加密导出 / 导入（导出密码 PBKDF2 10 万次 + AES-GCM，AAD `oneshh-export-v1`，主密钥一起打包，导入需 `confirm: true`，失败不覆盖现有数据）；会话录制默认保留 90 天（`WEBSSH_LOG_RETENTION_DAYS` 可改，0 为永久保留），列表与会话结束时分批清理

<details>
<summary><b>🔧 实现细节与已知限制</b></summary>

浏览器 `xterm.js` ──WebSocket──▶ Worker ──TCP──▶ sshd，同一 SSH 连接内复用 shell + exec（监控）+ sftp；R2 存放账号、会话、主机、分组、凭据、已知主机密钥、录制、片段。

SSH 协议栈自研（`src/ssh/`），只用 WebCrypto：`curve25519-sha256` 与 `diffie-hellman-group14-sha256` 密钥交换、`aes*-ctr`、HMAC-SHA2、ed25519 / ECDSA P-256 / RSA-SHA2 主机密钥，密码/公钥/keyboard-interactive 认证，私钥支持 ed25519 / RSA / ECDSA P-256。SHA-1 系已移除，支持 strict-kex（Terrapin 缓解）与主动重协商。

**限制**：免费计划 10ms CPU，持续大输出可能中断（Paid $5/月为 30s）· 监控依赖 Linux `/proc` · 不支持端口转发、Agent 转发、带口令私钥 · 只支持较新的算法 · Workers 只能连公网地址 · 城市自动填国家只覆盖 `public/js/geo.js` 里 `CITIES` 收录的常用城市，其他城市需手动选地区。

**私网与 DNS 重绑定**：字面私网地址在代码层直接拦截，但域名解析后指向私网的 DNS 重绑定在 Worker 内无解——`connect()` 的 DNS 解析不在代码控制内，兜底靠 Workers 运行时只连公网。不要把本工具当作内网跳板机用。

**明确延期（未实现）**：ChaCha20-Poly1305（WebCrypto 无此算法，纯 JS 实现量大且易错）· 带口令 OpenSSH 私钥（需 bcrypt_pbkdf 纯 JS 实现）· AES-GCM SSH 密码套件。R2 单对象乐观并发只有 `version` 字段校验，校验与写回之间仍有竞态窗口（真 CAS 需 R2 If-Match/etag，`getJSON` 目前丢弃 etag、内存 R2 桩也不提供 etag，故未做）；`version` 至少让基于旧列表的编辑能被发现，而不是静默丢数据。

</details>

## 🧪 本地开发

```bash
npm install
npx wrangler dev        # http://127.0.0.1:8787
npm test                # 238 个用例，无需 Cloudflare / sshd / 浏览器
npm run test:e2e        # 6 个用例，ssh2 起真实本地 sshd（与 npm test 里的同款用例单独跑）
npm run deploy          # wrangler deploy --keep-vars，需先 wrangler login
```

`npm test` 用 Node 内置 `node:test`：内存 R2（含条件写与分页）+ `cloudflare:sockets` 桩，覆盖加解密、SFTP、API 鉴权、限流、安全加固等；E2E 用例用 `ssh2` 起真实本地服务器验证握手、认证、exec 与 SFTP chmod，无 `ssh-keygen` 的环境会自动跳过。

---

<p align="center"><sub>MIT License · Built on Cloudflare Workers</sub></p>
