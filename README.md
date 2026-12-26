# 局域网聊天室（s-lan）

纯白背景的极简聊天室，**只在局域网内使用**：不绑定域名、不启动 Cloudflare 隧道、不做任何公网穿透。
同一路由器 / Wi-Fi 下的手机、平板、电脑打开 `http://本机内网IP:8091` 即可聊天、发文件。

- 无需注册登录，输入名字即可进入（名字只存在浏览器 localStorage，随消息发给服务器，最长 40 字符）
- 页面顶部显示「在线 N 人」，由服务端按实际 socket 连接统计并实时推送给所有客户端
- 实时消息（Socket.IO），同一条消息只广播一次、每个客户端只显示一次
- 支持「文字 + 附件」作为同一条消息发送；任一项校验不过整条失败，不会半截发送
- 服务器只保留最近 100 条消息，超出自动淘汰最旧记录并删除对应文件
- 新加入的人可以看到当前保留的历史消息
- 消息引用回复：桌面端右键消息、移动端长按消息弹出菜单，选择「回复」
- 隐藏指令可在聊天里添加 AI 模型：发送 `@模型名` 或引用回复该模型即可对话，支持联网搜索

---

## 1. 环境要求

- Node.js 18 或更高版本（推荐 20+），Windows / Linux / macOS 均可
- 手机或其他电脑与运行服务的电脑在同一局域网（同一 Wi-Fi / 路由器）

## 2. 启动与关闭

### Windows

```bat
start.bat
```

启动时会自动检查 Node.js、安装依赖（首次）、修复原生 SQLite 模块、检测端口和多实例，然后打印所有可用的局域网访问地址。

关闭：

```bat
stop.bat
```

### Linux / macOS

```bash
chmod +x start.sh stop.sh   # 首次需要
./start.sh
./stop.sh
```

### 用 npm 启动

```bash
npm install
npm start
```

默认端口 **8091**，监听 `0.0.0.0`。想换端口：

```bat
:: Windows
set PORT=8092 && npm start
```

```bash
# Linux / macOS
PORT=8092 npm start
```

> `stop.bat` / `stop.sh` 会按 `config.js` 计算端口，所以换端口启动时请在同一个终端环境里运行关闭脚本，或者直接用 `stop` 脚本停止 PID 文件记录的进程。

关闭脚本的行为与现有版本一致：停止服务进程、释放端口，并**清空聊天记录、uploads 文件与日志**，只保留 `chat.db`（空库）和 `uploads` 目录。

> **每次启动服务也会先清空聊天记录与已上传文件**（重启与关闭都等于清空），AI 模型配置 `models.json` 会保留。清理在开始接受连接之前完成，不会误删刚发出的消息。

## 3. 局域网访问方式

启动成功后终端会打印类似内容：

```
  局域网聊天室已启动（仅局域网可访问，无公网穿透）
  本机访问 : http://localhost:8091
  局域网地址（手机 / 其他电脑直接打开）：
             http://192.168.1.23:8091
             http://10.0.0.8:8091
  数据目录 : C:\Users\Administrator\Desktop\chat-lan-data
  关闭服务 : 运行 stop.bat / stop.sh（会清空聊天记录）
```

把 `http://192.168.x.x:8091` 这个地址发到手机上（或直接在手机浏览器输入）即可。
服务会枚举本机所有网卡的内网 IPv4，有几块网卡就打印几个地址，选与手机同一网段的那个。

## 4. 如何查看本机内网 IP

- **Windows**：打开命令提示符执行 `ipconfig`，看当前联网网卡的「IPv4 地址」（形如 `192.168.1.23`）；也可以用 `ipconfig | findstr IPv4`。
- **macOS**：`ipconfig getifaddr en0`（Wi-Fi）。
- **Linux**：`ip addr show` 或 `hostname -I`，找 `192.168.x.x` / `10.x.x.x` 这类地址。

注意：以 `169.254.` 开头的是系统自动分配的无效地址，不能用于局域网访问；需要确认路由器已正常分配 IP。

## 5. Windows 防火墙放行 8091

如果本机能打开但手机打不开，通常是 Windows 防火墙拦截。任选一种方式：

**方式一（命令行，管理员 PowerShell / CMD）**

```bat
netsh advfirewall firewall add rule name="LAN Chat 8091" dir=in action=allow protocol=TCP localport=8091
```

删除该规则：

```bat
netsh advfirewall firewall delete rule name="LAN Chat 8091"
```

**方式二（图形界面）**

1. 打开「控制面板 → 系统和安全 → Windows Defender 防火墙 → 高级设置」
2. 左侧选择「入站规则」→ 右侧「新建规则…」
3. 规则类型选「端口」→ 下一步
4. 选「TCP」，特定本地端口填 `8091` → 下一步
5. 选「允许连接」→ 下一步
6. 配置文件三个都勾选（域 / 专用 / 公用）→ 下一步
7. 名称填 `LAN Chat 8091` → 完成

首次运行 Node.js 时如果弹出「Windows 安全中心警报」，勾选「专用网络」并允许访问也可以。

## 6. 允许的文件类型与大小上限

| 类型 | 扩展名 | 单个文件上限 |
| --- | --- | --- |
| 图片 | `.png .jpg .jpeg .gif .webp .bmp .avif` | 20MB |
| 视频 | `.mp4 .webm .mov .m4v .ogv .mkv` | 100MB |
| 代码 / 文本 | `.js .ts .py .java .c .cpp .h .cs .go .rs .rb .php .html .css .json .xml .yaml .yml .sh .bat .sql .txt .md` | 20MB |
| Office / PDF | `.doc .docx .xls .xlsx .ppt .pptx .pdf` | 100MB |
| 压缩包 | `.zip .rar .7z .tar .gz .tar.gz` | 100MB |
| 安装包 | `.apk .exe .ipa` | **500MB** |

- 大小上限是**严格上限**：等于上限允许，超过立即拒绝并在界面上给出明确提示（如「安装包不能超过 500MB」）。
- 纯文本消息最多 2000 字符，名字最多 40 字符。
- 未列出的扩展名一律拒绝，并提示不支持的类型。
- `.tar.gz` 是双段扩展名：校验与磁盘随机重命名时都会整体保留 `.tar.gz`（不会退化成 `.gz`）；`.tar`、`.gz` 也可单独上传。
- 预览规则：图片、视频、PDF、文本 / 代码可直接在页面内预览，并都提供下载入口；Office、压缩包、APK / EXE / IPA 显示为文件卡片，点击即可下载（文件名保留原始中文）。

## 7. 运行数据

默认数据目录：`C:\Users\Administrator\Desktop\chat-lan-data`（不存在时自动创建，与 8090 版本的 `work\temp` 完全分开）

```
chat-lan-data\
  chat.db         消息数据库（删除消息记录时只清空内容，文件保留）
  uploads\        上传文件（随机 hex 文件名 + 原扩展名）
  server.pid      运行中的进程号（用于多实例 / 停止检测）
  logs\           日志目录（停止时清空）
```

用 `DATA_DIR` 环境变量可换目录：

```bat
set DATA_DIR=D:\lan-chat-data && npm start
```

## 8. 隐藏指令与 AI 模型

隐藏指令只在服务端处理：**不入库、不广播、不在聊天栏出现**，带附件时附件直接丢弃（不落盘），
结果与错误只回给发送者本人，其他客户端完全看不到。

| 指令 | 说明 | 示例 |
| --- | --- | --- |
| `/add {json}` | 添加模型，`id` 唯一，默认开启 | `/add {"id":"m1","url":"https://api.openai.com","key":"sk-xxx","name":"gpt-4o-mini"}` |
| `/del "id"` | 删除模型 | `/del "m1"` |
| `/change "id" "key"` | 修改 key | `/change "m1" "sk-new"` |
| `/close "id"` | 关闭模型（不响应 @，重启后仍保持关闭） | `/close "m1"` |
| `/open "id"` | 重新开启模型 | `/open "m1"` |

字段语义：

- `id`：内部唯一标识，**只**用于 `/del`、`/change`、`/open`、`/close` 管理，不会出现在聊天里。
- `name`：调用接口时作为 `model` 参数，同时是聊天里的显示名和 `@name` 触发词。所以 `name` 要填服务商真实的模型名。
- 多个模型可以同时开启；`/add` 的 `id` 重复会直接报「ID 已存在」。
- 允许两个模型 `name` 相同：`@name` 会取**第一个开启的**那个；建议给不同模型取不同的 `name`，避免歧义。
- 引用回复某条 AI 消息时，服务端按这条消息记录里的模型 `id` 定位回复对象（即使存在同名模型也不会串）。
- 可选字段 `mode`：`mention`（默认）或 `auto`，其他值会直接报错。

### 发言模式

| mode | 行为 |
| --- | --- |
| `mention`（默认） | 只在被 `@name` 点名、或被引用回复时发言，普通聊天不插话 |
| `auto` | 每条人类文字消息后由模型自行判断是否接话；不需要说话时模型输出 `[SKIP]`，不产生任何消息 |

`auto` 模式为防刷屏有限制：同一模型最多每 60 秒主动接话一次（被 `@` 或引用回复触发的回复不受此限制），
模型返回 `[SKIP]` 的那次不会占用冷却时间。主动发言同样入库、广播，失败只提示触发者。

```json
{"id":"m3","url":"https://api.example.com","key":"sk-xxx","name":"gpt-4o-mini","mode":"auto"}
```

- 指令写错（缺字段、JSON 解析失败、引号不配对、缺参数、未知指令等）都会把带用法示例的错误提示回给发送者，不会静默吞掉，也不会进入聊天记录。
- 判定规则：消息开头（忽略前导空白）是 `/` + 指令词时按指令处理，后面的内容即使无法解析、夹带中文引号 / 乱码 / 附件，也一律不入库、不广播、附件丢弃；开头不是指令词的才作为普通消息。
- 模型配置保存在数据目录下的 `models.json`（`stop.bat` / `stop.sh` 清空聊天数据时**不会删除**），`key` 只存在服务端文件里，不会返回给前端，也不会写进日志。
- 调用方式：OpenAI 兼容 `POST {url}/v1/chat/completions`；`url` 已以 `/v1` 结尾时不会重复拼接。请求里的 `model` 使用 `name`（即服务商模型名），聊天里也以 `name` 作为发送者显示。
- 触发方式：消息里包含 `@模型名`，或引用回复该模型发过的消息。被关闭的模型不响应。
- 模型回复以模型 `name` 为发送者入库并广播，刷新后仍在；失败、超时（60 秒）、HTTP 错误或格式异常只提示触发者，不会在聊天里刷错误。
- AI 回复会按 Markdown 渲染（粗体、斜体、删除线、行内代码、代码块、列表、引用、链接）；普通用户消息始终按原文显示。渲染前统一转义 HTML，只允许 `http(s)` 链接（`javascript:` / `data:` 等直接丢弃），链接新窗口打开并带 `rel="noopener noreferrer"`。

### 联网搜索

- 每次问答最多搜索一次：优先抓取 `cn.bing.com` 结果页，失败退回 `baidu.com`，取前 5~8 条标题 / 摘要 / 链接，作为参考资料拼进系统提示，回答尽量带来源链接。
- 单次请求 10 秒级超时，失败重试一次；两个引擎都被拦截（验证码、结构变化、超时）或没有结果时，降级为不联网回答，并要求模型明确说明「本次未获取到搜索结果」，不得编造。
- 预留第三方搜索 API：`/add` 的 JSON 可以带 `search` 字段：

```json
{
  "id": "m2",
  "url": "https://api.example.com",
  "key": "sk-xxx",
  "name": "gpt-4o-mini",
  "search": { "api_url": "https://api.example.com/search", "api_key": "search-key" }
}
```

  配置后优先调用该接口（`GET {api_url}?q=关键词&count=8`，可选 `Authorization: Bearer {api_key}`），期望返回
  `{"results":[{"title":"...","url":"...","snippet":"..."}]}`（也兼容直接返回数组 / `items` / `data`）。
  `"search": false` 可关闭联网；`"search": {"provider":"baidu"}` 可让百度优先。

> 注意：抓取结果页依赖搜索引擎的 HTML 结构，若对方返回验证码或改版，会按上面的规则自动降级；需要稳定搜索时请配置第三方搜索 API。

## 9. 安全说明

- 上传文件一律用 32 位随机 hex 重命名，只保留原扩展名，原始文件名只存在于数据库
- `/uploads/:name` 只接受 `^[0-9a-f]{32}(\.[a-z0-9]{1,10})?$` 形式的文件名并做目录校验，防路径穿越
- 静态目录只暴露 `public`，上传文件只能通过上述受控路由访问
- `.html / .htm / .xhtml / .svg / .xml` 等可能在本站执行脚本的类型，响应头强制 `Content-Security-Policy: sandbox; default-src 'none'`，不会在本站域名下执行脚本
- 下载统一走 `/api/download/:id`，带 `Content-Disposition` 原始文件名（支持中文）
- 服务只监听内网可达的 `0.0.0.0:8091`，不做任何公网暴露；但**局域网内任何人只要知道地址就能进入**，请勿把该端口映射到公网

## 10. 常见问题

**端口被占用 / 启动失败**
提示 `端口 8091 已被占用` 时，先运行 `stop.bat` / `stop.sh`，或换端口启动：`set PORT=8092 && npm start`。
服务启动时会读取 PID 文件，如已有实例在运行会直接提示并退出，避免重复启动。

**手机打不开页面**
1. 确认手机和电脑连的是同一个 Wi-Fi（不要连访客网络 / 开了 AP 隔离的路由器）
2. 确认地址用的是电脑的内网 IP，而不是 `localhost`
3. 按第 5 节放行 Windows 防火墙 8091
4. 电脑上的服务窗口不能关闭

**APK 上传失败**
`.apk / .exe / .ipa` 单个文件上限 500MB，超过会被拒绝；同时请确认文件是从「+」按钮添加后再点「发送」，不要只粘贴路径。

**停止后消息还在？**
不会：`stop.bat` / `stop.sh` 会清空消息、uploads 与日志；直接重启服务（`npm start`）启动时也会先清空聊天记录和上传文件。唯一保留的是 `models.json` 里的模型配置。

**为什么没有公网地址？**
这就是局域网专用版本，刻意不集成 cloudflared / 隧道。需要公网访问请使用原项目。

## 11. 推送到 GitHub

目标仓库：`https://github.com/43086FG/fgstudiochat`

仓库内已提供 `.gitignore`，会排除 `node_modules/`、`chat.db`（含 `-wal` / `-shm`）、`uploads/`、`logs/`、`*.pid`、`tools/` 下的二进制以及 `models.json`（内含 API key，不能提交）。

```bash
git init
git add .
git commit -m "初始化局域网聊天室：实时消息、文件上传、引用回复、AI 模型与联网搜索"
git remote add origin https://github.com/43086FG/fgstudiochat.git
git push -u origin main
```

推送前建议先确认：

```bash
git status          # 待提交清单里不应出现 chat.db / uploads / node_modules / models.json
git log --oneline   # 确认提交信息
```

如果远端已有提交，先 `git pull --rebase origin main` 再推送；不要使用 `force push`。
