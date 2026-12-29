# 更新记录

## 1.0.4（versionCode 10004）

### 提权面板：按包名自检 + 一键调起系统安装器
“模块”分区顶部新增 **提权面板**（在防格机守护和 KSU 模块列表上面）：点“自检”按包名一次检查 5 个应用——Ghostlock（`dev.pd2118.ghostlock`，仅 iQOO Neo5 活力版 PD2118）、iQOO 提权工具（`com.iqoo.escalate`，**仅 iQOO Neo6 SE**）、KernelSU（`me.weishu.kernelsu`，通用）、Shizuku（`moe.shizuku.privileged.api`）、Stellar（`roro.stellar.manager`）。前三个内置原版安装包（`android-native/{ghostlock,iqoo-tool,kernelsu}.apk`，原样不改、逐字节打进 `assets/`），点“安装”由原生插件经 FileProvider 交给系统安装器，必须由用户在安装界面点“安装”确认；Shizuku / Stellar 只检测。自检不需要 root、不弹 su；从安装器或应用返回蓝皮本、切到“模块”分区时会静默重新自检。旧版插件 APK 会降级：只有 Ghostlock 三方法的插件只显示 Ghostlock 一行可用，其余标“插件不支持”；更旧的插件整块显示“插件不支持”。原生插件 `ShizukuBridgePlugin` 现有 11 个 `@PluginMethod`（新增 `appStatus` / `checkApps` / `installApp` / `openApp`，保留 3 个 Ghostlock 兼容方法；`checkApps` 一次最多 20 个包名并校验格式）。

### 内置模块：防格机守护（`fanggeji`），自助安装
“模块”分区新增 **内置模块 · 防格机守护** 卡片：点“安装防格机”通过 root 把 `android-native/fanggeji/{module.prop,service.sh}` 写到 `/data/adb/modules_update/fanggeji`，重启后由 KernelSU / APatch 接管生效；可“检测”运行状态并显示最近日志（`/data/adb/fanggeji/guard.log`、`quarantine.log`），“卸载”会删除两个模块目录。守护脚本每 2 秒扫 `/proc/*/cmdline`，发现 `rm -rf /`、`rm -rf /*`、删除 `/data` `/system` `/vendor` `/sdcard` 等目录或其字面通配符、写 `/dev/block`、`mkfs` / `mke2fs` / `wipefs` / `sgdisk` / `fastboot erase|format` / `--wipe_data` 就结束该进程；每 60 秒扫其他模块的 7 个脚本文件，命中就给那个模块建 `disable`（下次开机不加载）；v1.1.0 起每 1 秒还做写块设备 / 临时目录可执行文件的行为检查（见下方补充更新）。**这是看命令行文字的启发式防护，可能误判、可能被绕过，不能替代备份；开机早期 post-fs-data 阶段拦不住，被停用的模块要下次开机才生效。** 模块文件源在 `android-native/fanggeji/`，改完要跑 `npm run build:fanggeji` 重新生成 `js/fanggeji-files.js`（测试会核对同步）。

### 红帽冒险
重画金币（径向渐变、内圈、菱形徽记、翻转侧边亮线、上下轻浮）；掉命不再让人物卡在虚空里：无论掉坑（`p.y + p.h/2 > VIEW_H`）还是时间耗尽，扣一命后回到起点并弹出“掉坑了 -1 命 / 时间到 -1 命”，无敌 1.2 秒；受伤不再被横向击退（只向上弹一下）。

### 俄罗斯方块重做
7-bag 随机、3 个预览、暂存（Hold）、锁定延迟 0.5 秒（最多 15 次重置）、SRS 踢墙、T-Spin 判定与计分（400/800/1200/1600 × 等级）、连击奖励（50 × 连击数 × 等级）、四连消 / T-Spin 的 B2B ×1.5、顶部 5 行红色危险提示；重力间隔改为 `max(60, 800 × 0.84^(等级-1))` 毫秒，高等级明显更快。按键新增 Z 逆旋、C / Shift 暂存。

### 背景音乐与音效
新增 `js/game-music.js`：用 WebAudio 实时合成（不依赖音频文件；没有 AudioContext 时静音降级），两个游戏各有背景乐（俄罗斯方块 138 BPM、红帽冒险 118 BPM）和操作 / 消行 / 跳跃 / 金币 / 受伤等音效；游戏区新增“音乐 开/关”按钮，切到后台自动暂停。

### 其他
- `sw.js` 缓存版本升到 `lanpiben-v13`，离线清单加入 `js/fanggeji.js`、`js/fanggeji-files.js`、`js/game-music.js`。
- `scripts/patch-android.mjs`：`<queries>` 补 `com.iqoo.escalate`、`me.weishu.kernelsu`（共 5 个包）；复制三个内置 APK 到 `assets/` 并逐字节校验；FileProvider 路径改为 `<cache-path name="apps" path="apps/" />`。
- 测试：新增 `scripts/test-fanggeji.mjs`，重写 `test-ksu.mjs` 的提权面板界面测试，更新 `test-games.mjs`、`test-patch-android.mjs`。
- 未在真机验证：系统安装器确认安装、未知应用授权页、三个应用实际启动、iQOO Neo6 SE 提权效果、KernelSU / APatch 加载防格机模块及拦截 / 隔离效果、WebAudio 发声。

### 补充更新：防格机守护 v1.1.0（用真实样本 `闪存清理5.4.7版本.sh` 加固）
样本 `闪存清理5.4.7版本.sh` 是“脚本外壳 + gzip 包着原生 ELF”的自解压格机脚本：开头的 shell 发现不是 root 就 `exec su -c "sh '$0'"` 提权，再把第 46 行之后的 gzip 数据解到 `${TMPDIR}gztmpXXXXXXXXX/<pid><RANDOM>`（文件名纯数字）、`chmod 700` 后直接执行；解压出来是一个 AArch64 Android ELF（混淆 / 加壳，无节区头），命令行里不会出现 `rm -rf`、`mkfs`、`/dev/block` 等字样。**v1.0.0 只按命令行文字匹配，拦不住它**（用假 `/proc` 的进程形态验证：外壳 `sh /sdcard/…/闪存清理5.4.7版本.sh`、`su -c sh '…'` 外壳、随机名 ELF 全部 0 命中）。

v1.1.0 在原有“命令行文字匹配 + 模块脚本隔离”之外，每 1 秒做一次行为检查：
- **写块设备**：一次 `ls -l /proc/[0-9]*/fd/*` 找出所有指向 `/dev/block/*` 的 fd；进程不在白名单（`init`、`vold`、`recovery`、`fastbootd`、`update_engine`、`update_verifier`、`e2fsck`、`fsck.*`、`e2fsdroid`、`mke2fs`、`make_f2fs`、`tune2fs`、`resize2fs`、`mkfs.*`、`sload_f2fs`）且该 fd 可写（读 `/proc/<pid>/fdinfo/<fd>` 的 `flags`，八进制末位 1/2/3）就结束它并记日志；只读打开、读不到 fdinfo 的不动。
- **临时可执行文件**：进程 `exe` 位于 `gztmp*`、`/tmp`、`/data/local/tmp` 且文件名是纯数字（可带 ` (deleted)`）就结束它并记日志——样本外壳释放 ELF 正是这个形态。
- 命令行扫描补上 `su`；危险命令判定先去掉引号和分号再匹配（模块脚本里 `sh -c "rm -rf /data"` 这类带引号写法也能识别）；命令行扫描每 2 秒一次，模块脚本扫描仍每 60 秒一次，主循环 `sleep 1`。
- 测试：`scripts/test-fanggeji.mjs` 新增假 `/proc` 行为测试（造 `<tmp>/proc/<pid>/{exe,cmdline,fd/<n>,fdinfo/<n>}`，用 `FG_PROC` 指过去并把 `fg_kill` / `log` 换成写文件），覆盖写块设备（白名单 / 只读 / 无 fdinfo / sgdisk）、临时可执行文件（三种路径、非纯数字、系统进程）、样本三种进程形态和 `su -c "rm -rf /data"`，并检查主循环结构；同时修复 `${path#"$PROC/"}` 只能去除行首前缀导致 pid 解析为空的问题（改为 `${path#*"$PROC/"}`）。
- **仍然拦不住 / 未验证**：程序启动后不到 1 秒就写完块设备可能来不及；把 ELF 释放到其他目录、改成普通文件名再执行的样本认不出来；没有内核态拦截，不能保证 100%。样本是 ARM64 混淆 ELF，云端（x86 Linux）无法运行，只做了静态分析和假 `/proc` 模拟；真机上 Android toybox `ls -l` 输出格式、`/proc` 可见性（hidepid）、KernelSU / APatch 下模块加载与拦截都未真机验证。
- 模块 `module.prop` 升到 `v1.1.0` / `versionCode=2`；`sw.js` 缓存升到 `lanpiben-v14`。

## 1.0.3（versionCode 10003）

### 新增：内置 Ghostlock，“模块”分区一键重新越狱

重启手机后 root 会消失，需要重跑 Ghostlock。现在不用再单独传 APK：Ghostlock 原版安装包（`0.6.1-pd2118`，包名 `dev.pd2118.ghostlock`）直接打在蓝皮本 APK 里，“模块”分区顶部新增 **“重新越狱 · Ghostlock”** 卡片（在 KSU 模块列表上面）：

- **安装内置 Ghostlock**：原生插件把安装包从 APK 解到应用缓存，再交给系统安装器。**没有 root 时不能静默安装，需要在系统界面点“安装”确认**。如果还没有允许蓝皮本“安装未知应用”，会先跳到对应的系统设置页，允许后返回再点一次。
- **打开 Ghostlock**：装好后直接启动；还没装（或已被停用）时按钮禁用，并用文字说明原因。
- **自动重新检测**：从系统安装器或 Ghostlock 回到蓝皮本时自动刷新安装状态，不需要 root，也不会弹 su。
- 网页版、旧版 APK（原生插件缺方法）会显示说明并禁用按钮，不会报错或假装可用。
- Ghostlock **只适用于 iQOO Neo5 活力版（PD2118）**，其他机型不要点；内置的是固定版本，蓝皮本不会自动更新它，换新版需要重新打包。

### 构建与权限

- `package.json` 版本升到 1.0.3，APK 的 `versionName` 为 1.0.3、`versionCode` 为 10003。
- 新增权限 `android.permission.REQUEST_INSTALL_PACKAGES`（仅用于调起系统安装器安装内置 Ghostlock）。
- 清单 `<queries>` 增加 `dev.pd2118.ghostlock`，Android 11+ 才能查到它是否已安装、才能启动它。
- 清单注册 `androidx.core.content.FileProvider`（authority `${applicationId}.fileprovider`、`exported=false`、`grantUriPermissions=true`），路径配置 `res/xml/lbp_file_paths.xml` 只暴露 `cacheDir/ghostlock/`，不开放外部存储或整个内部目录。
- `scripts/patch-android.mjs` 把 `android-native/ghostlock.apk` 逐字节复制到 `android/app/src/main/assets/ghostlock.apk`；`android-native/ShizukuBridgePlugin.java` 新增 `ghostlockStatus` / `installGhostlock` / `openGhostlock` 三个方法。
- `sw.js` 离线缓存版本升到 `lanpiben-v12`。
- 补测试：`scripts/test-ksu.mjs` 增加 Ghostlock 纯函数与界面流程（未安装 → 安装 → 返回后自动检测 → 打开、需要“安装未知应用”权限、检测/安装/打开各类失败、旧插件/半新插件、迟到的检测结果不覆盖安装进度、网页端禁用），`scripts/test-patch-android.mjs` 增加权限、`<queries>`、FileProvider、路径 XML、assets 逐字节一致和重复运行幂等断言。

### 验证情况

- `npm test` 在 Node 24 与 Node 20 下全部通过（1024 项检查，0 失败）。
- GitHub Actions 同样的流程从零构建 APK 通过：`aapt2` 确认 versionCode 10003 / versionName 1.0.3、含 `REQUEST_INSTALL_PACKAGES`、`<queries>` 含 Ghostlock、`FileProvider` 与 `lbp_file_paths` 已注册；`apksigner verify` 通过；APK 内 `assets/ghostlock.apk` 与源文件逐字节一致，`assets/public` 与源码一致。
- **尚未在真机上验证**：系统安装器弹出与点“安装”、首次“允许安装未知应用”的跳转、FileProvider 授权、装好后启动 Ghostlock 以及实际越狱效果（云端无法操作真机，网页端只用模拟桥接测试过）。

## 1.0.2（versionCode 10002）

### 新增：“模块”分区（KernelSU / APatch 模块管理）

安卓 APK 里新增独立的“模块”标签页（在“命令”后面），通过 Root（`su`）管理 `/data/adb/modules`：

- **查看模块**：列出每个模块的名称、版本、versionCode、作者、说明、模块 ID 和状态（已启用 / 已禁用 / 待删除 / 待更新），并标出 WebUI、`action.sh`、`service.sh`、`post-fs-data.sh`、跳过挂载等能力。
- **启用 / 禁用**：在模块目录里删除或创建 `disable` 标记，**重启手机后生效**。
- **删除**：先弹出确认框，确认后写入 `remove` 标记，**重启后**由 KernelSU 删除模块目录；重启前可以点“取消删除”。不会立刻 `rm -rf` 模块目录。
- **运行 `action.sh`**：以 Root 身份在模块目录里执行 `sh ./action.sh`（最长 60 秒），输出与退出码显示在分区里。已禁用、待删除或等待更新的模块不能运行。
- **打开模块 WebUI**：类似 KsuWebUI 的应用内页面（`KsuWebUiActivity`），用 su 把模块的 `webroot` 复制到应用缓存，WebView 加载 `https://mui.kernelsu.org/index.html` 并把该域名映射到本地副本，注入常用的 `ksu` JS 接口：`exec`（同步和回调）、`spawn`、`toast`、`fullScreen`、`enableEdgeToEdge`、`moduleInfo`、`exit`，以及 alert / confirm / prompt 对话框和文件选择。
- **按需读取**：切到“模块”分区时才读取模块列表，避免一打开应用就弹 su 授权框；普通网页版没有原生桥接，只显示说明，不伪造数据。

参考了 KsuWebUI（`io.github.a13e300.ksuwebui` v1.0）和 KernelSU 的 WebUI 接口做法，但所有代码为本项目自行实现，没有引入新的第三方依赖或权限。

### 修复与加固

- 读取权限失败判断：插件没有返回 `uid` 或 `uid` 为 `null` 时，不再被误当成 `uid 0`。
- 模块脚本输出解析：`action.sh` 自己的输出里碰巧出现标记字样（如 `__LBP_KSU_RC__`）时，不再被误判为退出码、错误或成功；标记只在行首才生效（成功标记还必须独占一行）。
- “运行 action.sh 失败”提示补上缺失的空格。
- 模块脚本里的模块 ID 先经过白名单校验，shell 值用单引号转义；模块内容用 base64 输出，名称/说明里有 `|`、引号、`$()`、反引号或换行都不会串列或被当成命令执行（有真实 `sh` 测试覆盖）。
- 新增 `scripts/test-ksu.mjs`（纯函数 + 真实 `sh` 集成 + jsdom 模拟桥接），`scripts/test-extras.mjs` 的标签页顺序断言更新为 14 个分区，`scripts/test-patch-android.mjs` 增加 `KsuWebUiActivity` 相关断言。

### 构建与兼容性

- `package.json` 版本升到 1.0.2，APK 的 `versionName` 为 1.0.2、`versionCode` 为 10002。
- `scripts/patch-android.mjs` 会注册 `.KsuWebUiActivity`（`exported=false`、`AppTheme.NoActionBar`、`adjustResize`），并把 `android-native/ShizukuBridgePlugin.java` 和 `android-native/KsuWebUiActivity.java` 一起复制进 `android/` 工程（包名跟随 `appId`）。
- `sw.js` 离线缓存版本升到 `lanpiben-v11`，清单加入 `js/ksu.js`。
- 没有新增权限，`minSdk` 仍为 24，`targetSdk` 仍为 35。

### 已知限制

- 模块 WebUI 暂不支持 `ksu.pm`、`ksu.io`、`listPackages`、`getPackagesInfo`，也不支持模块页面里的 blob 文件下载。
- 不提供安装模块 zip 的功能。
- 启用、禁用、删除都是写标记文件，需要重启手机后才生效。
- 以下内容只在云端做了逻辑和构建验证，**没有在真机上验证**：真 su 授权弹窗、`/data/adb/modules` 的实际读写、重启后是否按预期生效、模块 `action.sh` 的实际运行、模块 WebUI 的真实显示和 `ksu.*` 接口兼容性。真机有问题时请带上模块名和界面提示文字反馈。

### 本次验证

- `npm test` 在 Node 24 和 Node 20（与 GitHub Actions 相同）下全部通过，13 个测试脚本 0 失败。
- 从零开始按 CI 流程（复制网页资源 → `cap add android` → `patch-android` → `cap sync` → `gradlew assembleDebug`）构建成功，`BUILD SUCCESSFUL`。
- 产出的 APK：`versionCode 10002` / `versionName 1.0.2`，debug 签名校验通过；清单里 `KsuWebUiActivity` 为 `exported=false`、主题与 `adjustResize` 正确；dex 中包含 `KsuWebUiActivity`、`KsuBridge`、`openWebUi`、`runSuScript`；APK 内的网页文件与源码一致。

## 1.0.1（versionCode 10001）

- “命令”分区支持 Stellar、Shizuku、Root 三种执行方式，并能运行 `.sh` 脚本；支持申请 Stellar / Shizuku 授权、检测 `su`。
- 修复：su 授权弹窗长时间未点时脚本写入阻塞导致超时失效（stdin 写入改为独立线程）；进程输出加上限（256 KB），超时会结束进程；uid 标记改为按行扫描。
- `scripts/patch-android.mjs` 写版本号前先重新读取 `app/build.gradle`，避免覆盖 JitPack 仓库配置。
- 新增/扩充测试，`npm test` 共 12 个脚本。
