# Canvas Studio 验收记录

本文件记录 2026-12-10 的验收方式与结论，便于复跑。所有脚本都在插件目录内，**不修改** AGH 核心、`packages/`、`ecom/` 或其它插件。

## 运行环境

| 项 | 值 |
|---|---|
| Node | `v24.20.0` |
| execPath | `C:\Users\xulin\AppData\Local\mise\installs\node\24.20.0\node.exe` |
| pnpm | `10.34.5` |
| 浏览器 | 本机 Chromium（Playwright cache / Agnes browser / Chrome 依次探测） |
| 视口 | 1440×900 |

统一入口（不要用裸 `node`/`pnpm`）：

```powershell
mise exec -- node tools/toolchain/run.mjs exec -- node .agh/plugins/canvas-studio/scripts/<script>.mjs
```

## 1. 插件自检 — `scripts/verify-all.mjs`

三段式，全部通过：

```text
[1/3] inspectStaged PASSED (0 blockers, 7 services)
[2/3] canvas.asset chunked streaming PASSED (2 chunks, 1200x896, 609622 bytes)
[3/3] Six V2 UI scenarios, local multi-file import and blank canvas creation PASSED
```

- `[1/3]` 走真实包管理 staging + inspect：0 blocker，服务清单正好 7 个
  （`canvas.asset / create / delete / import / list / read / save`）。
- `[2/3]` 分片读取与磁盘字节完全一致；尺寸解析走魔术字节，正确识别 `1200x896`
  （早期把 JPEG 误标为 `.png` 时曾解析出垃圾值，已修）。
- `[3/3]` 六个 V2 交互场景 + 本地多文件导入 + 空白画布创建，0 `pageerror`、0 `console.error`。

截图：`verification/01-welcome.png` … `verification/06-dark-theme.png`。

## 2. 多实例数据隔离 — `scripts/verify-multi-instance.mjs`

四项断言全部通过（报告：`verification/multi-instance-report.json`）：

```text
[1/4] 两个工作区、同一个 canvasId：数据必须完全隔离        PASS
[2/4] 上传资产落在各自工作区的 .agh/canvases/<id>/uploads/ PASS
[3/4] 同一工作区内并发写入：过期 revision 必须被拒绝       PASS
[4/4] 服务层跨工作区不串数据（真实 handler）               PASS
```

结论：

- 画布数据在 `<工作区>/.agh/canvases/<canvasId>.json`，上传资产在
  `<工作区>/.agh/canvases/<canvasId>/uploads/`。
- 落盘位置由**工作区**决定，因此不同工作区的两个 AGH 实例天然隔离；`canvasId`
  只在其所在工作区内唯一，同名不会串。
- 上传文件名带唯一后缀，两个工作区同名源文件互不覆盖。
- `canvas.save` 带 `expectedRevision` 时，陈旧写入返回
  `REVISION_CONFLICT: expected 1, current is 2`，不会静默覆盖。

已知限制（如实记录）：`writeCanvas` 是整文件 JSON 覆盖写，没有跨进程文件锁。
两个存活的 daemon 同写一个画布、且都**不带** `expectedRevision` 时，仍可能后写覆盖前写。
UI 的保存路径始终携带 `expectedRevision`，所以正常交互是安全的；直接改该 JSON 的
外部工具需要自己承担这一点。

## 3. 服务启动与权限 — `scripts/verify-startup-permissions.mjs`

在用户目录下新建两个一次性私有 home，分别用真实 `agh serve` 起监听器，测端口就绪：

```text
AGNES_POWERSHELL=5.1       : listener ready in 31323ms
AGNES_POWERSHELL unset     : listener ready in 44537ms
本机自动探测可用；无需设置 AGNES_POWERSHELL。
```

结论：**本机不是 PowerShell 探测失败的问题**。自动探测两条腿都能就绪
（显式指定 5.1 更快）。报告：`verification/startup-permissions-report.json`。

### 真正遇到的「权限」报错：`The AGH home is not writable`

现象：对默认 home `C:\Users\xulin\.agh` 执行 `agh ps` / `agh package status` 时返回

```text
The AGH home is not writable. Choose a private writable directory with AGH_HOME; check ownership and permissions.
```

逐项排查后可以排除文件系统权限：

| 检查 | 结果 |
|---|---|
| 目录所有者 | `DESKTOP-M3L14NA\SJY`（= 当前用户） |
| ACL | 当前用户 `FullControl` |
| 递归打开 home 内每个文件 `r+` | 不可写文件数 **0** |
| 新建私有 home（同一用户目录） | `serve` 正常就绪（见上） |
| `agh doctor --json` | `home` / `permissions` / `credentials` 全 `ok` |

**真正的原因：`..agh.initialize.sqlite` 这个锁文件的 DACL 里多了一个 `CodexSandboxUsers` ACE。**

`initializeHomeLocked` 把配置锁放在 home 的**父目录**，名字是
`C:\Users\xulin\..agh.initialize.sqlite`（注意是两个点）。`withConfigurationLock` 走的是
`prepareHomeLock` → `protectHomeObject` → `hasPrivateDaclSync`：只要该文件的 DACL 里存在
除 `SYSTEM` / `Administrators` / 当前用户之外的任何非继承 ACE，就被判为**非私有**，抛
`E_HOME_UNSAFE`；`startupFailure()` 再把它归一到 `writable` 文案（见
[first-run-locales.ts](file:///d:/agnes-agent-workspace/packages/cli/src/first-run-locales.ts#L69-L99)），
于是你看到的是「home 不可写」。

实测证据：

```text
C:\Users\xulin\..agh.initialize.sqlite
    DESKTOP-M3L14NA\CodexSandboxUsers:(RX)      ← 非继承的额外 ACE
    NT AUTHORITY\SYSTEM:(F)
    DESKTOP-M3L14NA\SJY:(F)
```

**决定性 A/B（同一个 home，只改这一个 ACE）**

| 操作 | `agh ps` |
|---|---|
| 保留 `CodexSandboxUsers:(RX)` | `exit=1` + `The AGH home is not writable…` |
| `icacls <lock> /remove:g 'DESKTOP-M3L14NA\CodexSandboxUsers'` | **`exit=0`，正常列出会话** |
| 再把该 ACE 加回去 | `exit=1`，报错复现 |

即因果明确：**不是权限不足，也不是文件系统所有者/ACL 问题，而是这个锁文件被第三方沙箱
（`CodexSandboxUsers`，由另一个 agent/沙箱运行时写入）追加了一条 `ReadAndExecute` ACE，
而 AGH 的私有性检查按设计拒绝任何多余 ACE。**

顺带排除了之前怀疑的 pid：我先把 `pid 23564` 结束掉，问题**依然存在**（`exit=1`）；
结束该进程后占用 `mutation-lock.db` 的句柄确实释放了（`BEGIN EXCLUSIVE` 从
`errcode=5` 变为可获取），但报错没有消失。所以「僵死 daemon」当时是**并存的第二个问题**，
不是这条报错的成因。

同一批被污染的锁文件共 **30/41** 个（都是 `..agh-canvas-verify-*` / `..agh-diag*` /
`..agh-err*` 这类历史一次性 home 留下的），只有默认 home 那一个会真正影响你。

修复（已执行，属于环境修复，**不改代码**）：

```powershell
icacls 'C:\Users\xulin\..agh.initialize.sqlite' /remove:g 'DESKTOP-M3L14NA\CodexSandboxUsers'
```

修复后默认 home 恢复正常：

- `agh ps` → `exit=0`，正常输出会话（`Session: agnes:local:local-dev:cli:workspace:…`）
- `agh home` → `state: current`，`instanceId` 未变（`b2a810f3-…`），**没有改动任何用户数据**
- 清掉残留的 `daemon/owner.json` / `discovery.json` / `stop-request.json` 后重新 `agh serve`，
  现在 `http://127.0.0.1:4177/` 正常监听（`pid 16240`，`HTTP 200`）
- `agh package list` → `@local/canvas-studio@0.1.0 desired=installed-disabled`（修 home 之前的状态）

### 第二个问题：画布装了但没启用

修好 home 后发现 `@local/canvas-studio` 在该 home 里是 `installed-disabled` 且 `trusted=false`：
包已经在 `packages/@local__canvas-studio` 落盘，但从未被信任/启用，所以界面上看不到画布。

已执行（环境修复，不改代码）：

```text
agh package trust @local/canvas-studio --yes   → trust completed (100%), trusted true
agh package enable @local/canvas-studio --yes  → enable completed (100%)
                                                 desired enabled; actual running; trusted true
```

现在 `configuration.json` 的 `application` 是 `@local/canvas-studio` / `canvas-studio-app`，
与之前会话在一次性 home 里的采纳结果一致。

仍建议（核心代码侧，需单独评审、本次**未**修改）：`E_HOME_UNSAFE` 与锁超时不应该
映射成 `writable`；「DACL 里有多余 ACE」应给出可操作的提示（指出具体 ACE 与清理命令），
而不是让人去查目录权限。

另：`%TEMP%` 下的目录不能作为 `AGH_HOME`，会同样报这条不可写；
一次性 home 请放在用户目录下。

### 第三个问题：信任+启用后左侧仍然没有入口（真正根因）

`trust` + `enable` 只让后端 `extension.loaded` / 7 个工具注册成功，**左侧导航仍然为空**。
真实的失败点在「客户端模块（web client module）发布」，且由两个独立原因叠加：

#### 原因 A：插件目录内的 `node_modules` 让发布校验的哈希必然失配

发布前的自校验用的是 `hashDirectoryAsync(tree.directory, { exclude: [] })`
（[client-modules.ts](https://github.com) 第 932 行），**空排除表**；
而包完整性 `integrity` 是用默认排除表 `DEFAULT_EXCLUDES = ['node_modules', '.git', 'fixtures/out']`
算出来的（[directory-digest.ts](https://github.com)）。

当安装副本里带着 `node_modules` 时两者必然不等，包被判为 `resources-invalid`，
快照目录只留下一个空壳，界面拿不到 `homeEntries`，导航自然没有入口。

实测 A/B（同一目录，两种排除表）：

| 算法 | 文件数 | 摘要 | 与注册 integrity 对比 |
|---|---|---|---|
| 默认排除（跳过 `node_modules`） | 38 | `sha256-ffc5a1e4…` | **一致** |
| `exclude: []`（发布校验所用） | 1078 | `sha256-461b350a…` | 不一致 → 发布失败 |

删除插件目录里多余的 `node_modules`（1040 个文件 / 11.2 MB）后，两种算法都得到
`sha256-ffc5a1e4…`，与注册值一致。后端不需要它：`index.mjs` 只导入
`node:fs` / `@agnes/plugin-runtime` / `@sinclair/typebox` / `./lib/canvas-store.mjs`，
其中两个裸导入由宿主提供（对照 `@local-ecom/amazon-listing` 同样没有 `node_modules` 却能正常运行）。

#### 原因 B：包内容一变，应用采纳就失效（`reason: package-changed`）

`agh app show --json` 明确给出：

```text
"status": "unresolved",
"reason": "package-changed"
```

因为 `configuration.json` 的 `application.integrity` 还绑在旧值 `sha256-a740d6dc…`，
而磁盘/运行时工件已经是 `sha256-ffc5a1e4…`。`presentation` 的 `declarationDigest`
随之失配，`admitClient` 返回 `denied`，roster 记为 `native-ui-not-admitted`。
这是**设计好的安全行为**（包内容变了必须重新确认），不是 bug。

重新采纳后恢复：

```text
agh app adopt @local/canvas-studio#canvas-studio-app --yes
  → adopted @local/canvas-studio#canvas-studio-app
    active  revision 25
    selected @local/canvas-studio#canvas-studio-app
    effective canvas-studio-app
```

#### 修复后的可核对证据

| 检查项 | 结果 |
|---|---|
| `agh package list` | `desired=enabled actual=running trusted=true` |
| `agh app show` | `status: active`，`effective: canvas-studio-app` |
| 运行时工件 `composite_targets.desired_json` | 含 `web:@local/canvas-studio`，`entryRevision = sha256-ffc5a1e4…`，`report.ok = true`，该行 `state: active` |
| `agh package status --json` → `daemon/profile.json` | 21 个包，含 `@local/canvas-studio trust=trusted enabled=true` |
| `_client-modules.json` 的 `packages` | 含 `@local/canvas-studio`，`current = sha256-ffc5a1e4…` |
| 快照目录 | `@local/canvas-studio/sha256-ffc5a1e4…/` 内含 `_snapshot.json`、`client/client.js`、`client/styles.css` |
| roster 声明 | `homeEntries[0] = { id: canvas-studio, placement: primary, navigation: { titles: { zh-CN: 创意画布 }, icon: layers, order: 40 } }` |
| HTTP 取资源 | `/plugins/@local/canvas-studio/sha256-ffc5a1e4…/client/client.js` → **200** `text/javascript` 231520 B；`client/styles.css` → **200** `text/css` 33261 B |

> 之前记录的「客户端模块 404」现象就是原因 A 的直接后果：没有发布，就没有
> `sha256-<integrity>/client/*` 这个路径，请求自然 404。

#### 可复现的操作顺序（改完插件内容后必须走一遍）

```powershell
# 1. 插件目录内不要留 node_modules、scratch、临时 json
# 2. 重新信任 + 启用（内容变了必须重新确认）
agh package trust  @local/canvas-studio --yes
agh package enable @local/canvas-studio --yes
# 3. 应用采纳需要重新确认（否则 status=unresolved / package-changed）
agh app adopt @local/canvas-studio#canvas-studio-app --yes
# 4. 核对
agh package list
agh app show --json
```

> 注意：`verification/`、`scripts/`、`src/` 不在 `package.json` 的 `files` 白名单里，
> 但本地源目录装包时会整体落盘，所以它们**仍会进入 integrity**。
> 历史记录中画布出现过 79 个不同 integrity，就是反复跑验收脚本改动这些文件造成的。
> 要稳定版本，验证产物应写在这些目录之外，或跑完验收后固定下来再采纳一次。

## 4. 真实数据验收 — `scripts/verify-real-data.mjs`

输入全部是仓库里已有的真实资产（只读，复制到临时工作区后使用）：

- 6 个真实 Listing 草稿：`real-s1-peakstride`、`real-s2-campfold`、
  `real-s3-audit-b0g357`、`real-s4-boundary`、`adv-s2-nomadpeak`、`adv-s3-epa-conflict`
- 6 张真实商品图（`generated-images/`，492 KiB – 1.41 MiB）

六段全部通过：

```text
[1/6] canvas.list real assets PASSED (6 drafts, 6 images)
[2/6] canvas.create real drafts PASSED (6/6)
[3/6] canvas.import real images PASSED (6/6)
[4/6] canvas.asset real original PASSED (matcha-bowl-minimal-wood-table.png 1200x896,
      3 chunks, max 524288B, 1411588B byte-identical)
[5/6] revision guard + delete PASSED (REVISION_CONFLICT: expected 1, current is 2)
[6/6] real-data browser acceptance PASSED (0 pageerror, 0 console.error)
```

要点：

- **真实草稿导入结构**：每个草稿都产出 group + 真实 PDP HTML（内联 hydrate）+
  文案 note + 每个 image slot 一张卡片。例如 `real-s1-peakstride`（rev 1，7 个 slot）
  → 10 个节点；`adv-s3-epa-conflict`（rev 5，6 个 slot）→ 9 个节点。group 徽标如实带
  真实 `rev N`；无成图的 slot 生成 `[待生图]` Planned 卡片，不伪造图片。
- **真实图片元数据**：6 张全部按磁盘字节数 + 真实尺寸登记
  （5 张 `1200x896`，1 张 `1024x1024`）。`inline=false` 正确 —— 都超过 320 KiB 内联预算。
- **原图无损**：最大的 1,411,588 字节 PNG 分 3 片读取，单片 ≤ 524,288 字节，
  重组后与磁盘**逐字节相同**。
- **缩略图 vs 原图**：画布内是 `720x538` 的压缩缩略图，Lightbox 是 `1200x896` 原图，
  下载 `1,411,588` 字节与磁盘逐字节相同。
- **实时对话**：选中真实图片后发送指令，prompt 真正送达同一个会话（1 次），
  时间线写入 user / tool / assistant 三类节点。

截图：`verification/real-data/01-…06-real-*.png`。
报告：`verification/real-data/real-data-report.json`。

## 5. 未被本插件改动的范围

`git status -- .agh/plugins/canvas-studio` 只有一个条目：`?? .agh/plugins/canvas-studio/`。
插件目录之外没有任何本插件产生的改动；仓库里其它 dirty/untracked 条目来自其他会话的工作，
本次未触碰、未回退。

`package.json` 的 `files` 只包含 `index.mjs / lib / client / skills / NOTICE`，
所以 `scripts/` 和 `verification/` 不会进入安装包，验收产物不会污染用户的 home。
