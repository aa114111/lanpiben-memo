# 蓝皮本 · 随身备忘录

一个只把数据存在本机的备忘录：**便签、待办、录音、MP3 音频库、加密密码本**，外加两个自绘小游戏和“命令”“模块”两个需要安卓 APK 的工具分区，共十四个分区。
纯静态网页（HTML + CSS + 原生 JS，零运行时依赖），可以直接在浏览器里用，也可以用 Capacitor 打包成安卓 `.apk`。各版本改动见 [CHANGELOG.md](CHANGELOG.md)。

## 功能

| 分区 | 能做什么 | 数据存在哪 |
| --- | --- | --- |
| 便签 | 新建、编辑、置顶、搜索、删除；横线纸编辑页；未保存返回会提醒；删除后可撤销、编辑页实时字数、单条导出 `.txt`；**“转待办”把正文按行（自动去掉 `-`、`*`、`1.` 等列表符号）写成待办，并记录来源便签** | IndexedDB `notes` |
| 待办 | 添加、勾选完成、置顶、修改、删除、清除已完成；**由便签转来的待办显示“来自便签《标题》”，点旁边的便签按钮可跳回原便签；原便签被删除或改名后会同步标明** | IndexedDB `todos` |
| 命令 | **在安卓 APK 里**通过 Stellar（Shizuku 分支，服务以 root 启动时是 root 身份）、Shizuku（`shell` 用户，uid 2000）或 Root（`su`，首次会弹授权框）执行常用或自定义命令，也能选择并运行 `.sh` 脚本（最长 64 KB，交给 `sh -s` 从标准输入执行）；可手动切换执行方式，“自动”按 Stellar 已授权 → Shizuku 已授权 → 检测到 su 选择；纯浏览器里只显示说明，不会执行或伪造结果 | 不存数据 |
| 模块 | **在安卓 APK 里**用 Root（`su`）读取 `/data/adb/modules`，列出 KernelSU / APatch 模块的名称、版本、作者、说明和状态（已启用 / 已禁用 / 待删除 / 待更新）；可启用、禁用、标记删除（可取消删除）、运行 `action.sh`（最长 60 秒），以及打开带 `webroot` 的模块 WebUI（类似 KsuWebUI 的应用内页面）；纯浏览器里只显示说明，不会伪造模块列表；分区顶部有 **“重新越狱 · Ghostlock”** 卡片：安装 APK 内置的 Ghostlock（iQOO Neo5 活力版 PD2118 越狱工具）并打开它，重启丢 root 后不用再单独传 APK | 不存数据（只读写手机的模块目录；Ghostlock 安装包缓存到应用 cacheDir） |
| 方块（俄罗斯方块） | 10×20 棋盘、7 种方块、7-bag 随机、下一个预览、落点虚影、简单踢墙；消 1/2/3/4 行得 100/300/500/800 × 等级分，每消 10 行升一级加速；可暂停，离开分区自动暂停；键盘和触屏按钮都能玩 | 只记最高分（localStorage） |
| 冒险（红帽平台闯关） | 玩法类似经典横版闯关：左右跑、可变高度跳跃（土狼时间 + 跳跃缓冲）、顶问号块出金币、踩扁小怪、侧面碰怪扣命、掉坑扣命，跑到终点旗杆过关，共两关；角色、小怪、场景全部用 Canvas 自绘，不使用任何任天堂素材 | 只记最高分（localStorage） |
| 备份与恢复 | 页面底部“备份 / 恢复”：把便签、待办、账目、倒数日、闹钟、涂鸦和密码本（密文）导出成一个 JSON 备份文件，换机或重装后可导回覆盖；手动分享/下载，不上传 | 本机 JSON 文件 |
| 录音 | 一键录音（带计时和音量条）、播放/拖动进度、重命名、导出文件、删除；单次最长 60 分钟；**转成 MP3 存入音频库** | IndexedDB `recordings`（音频 Blob） |
| MP3 | 从手机选择 `.mp3` 等音频文件保存到本机，播放、拖动、重命名、导出、删除 | IndexedDB `tracks`（音频 Blob） |
| 密码 | 设置主密码 → 添加/编辑/删除账号密码、搜索、显示/隐藏、一键复制、生成 16 位随机密码、手动锁定、后台 3 分钟自动锁定 | IndexedDB `vault`（AES-GCM 密文） |

说明：

- **录音格式**：浏览器录音得到的是 `audio/webm;codecs=opus`（Chrome/Android WebView）或 `audio/mp4`（部分设备 / Safari），不是 MP3。点录音条目上的 MP3 按钮，会用内置的 [lamejs](https://github.com/zhuker/lamejs)（`vendor/lame.min.js`，LGPL-3.0）在手机上直接转成真正的 `.mp3` 并存入“MP3”分区。改成 MP3 的录音时长上限约 60 分钟，视手机内存而定。
- **密码本加密**：主密码经 PBKDF2-SHA256（31 万次迭代）派生出 AES-256-GCM 密钥；每条记录单独随机 IV 加密后入库。主密码和派生密钥都不落盘，刷新或锁定后必须重新输入。**主密码无法找回**；目前也不支持修改主密码。
- **数据位置**：全部在本机（浏览器 / WebView 的 IndexedDB）。没有账号、没有云同步、没有上传。换手机、卸载应用、清除站点数据都会丢失内容，重要内容请用各条目的“导出”按钮另存。
- **备份文件**：只包含文字/配置类数据和密码本密文（涂鸦图片以 Base64 存入），不含录音和音频库；恢复后密码本仍要用原来的主密码解锁。导入时会先确认，并覆盖本机对应的七个分区。便签转出的待办也随待办分区一起备份（来源便签 id 一并保留，标题按当前便签实时显示）。
- **便签与待办的关联**：只有“便签 → 待办”这一条单向转换，不会自动同步后续修改；重复点“转待办”时，同一条便签里已经转过的文字会跳过。删除待办不影响便签；删除便签后待办保留并标注“（已删除）”，撤销删除便签后关联自动恢复。
- **命令（Stellar / Shizuku / Root）**：同一个 APK 同时兼容 [Stellar](https://github.com/roro2239/Stellar)（包名 `roro.stellar.manager`，Shizuku 的分支）和 [Shizuku](https://shizuku.rikka.app/)（包名 `moe.shizuku.privileged.api`），也可以直接用手机上的 `su`（Magisk / KernelSU / APatch）。把对应服务启动后，在“命令”分区点“重新检测 → 申请 Stellar / Shizuku 授权”，或用“执行方式”切到 Root。Stellar 以 root 启动时命令是 root 身份（uid 0），以 ADB 启动时是 shell 身份（uid 2000）；Shizuku 是 shell 身份（uid 2000），权限有限，不能直接改其他应用的数据；Root 首次执行会弹出 su 授权框，插件默认等 60 秒。`.sh` 脚本交给 `sh -s` 从标准输入运行，shebang 会被当成注释忽略，超过 64 KB 的脚本会被拒绝。相机、录音等权限由 `scripts/patch-android.mjs` 自动写入；清单里的 `<queries>`（Shizuku、Stellar、Ghostlock、iQOO 提权工具、KernelSU 五个包）、`ShizukuProvider`、`StellarProvider`（authority `${applicationId}.stellar` + `meta-data roro.stellar.permissions=stellar`）、gradle 仓库与依赖（`dev.rikka.shizuku:api:13.1.5`、`provider:13.1.5`、JitPack 的 `com.github.roro2239:Stellar-API:e22b3a0c76305c57a36696b069938d3c356a290b`，并把 `core-ktx` 固定为 1.15.0）、原生插件 `android-native/ShizukuBridgePlugin.java`、MainActivity 注册和版本号（跟着 `package.json` 走）都由同一个脚本自动补上。Shizuku 13.1.5 的 AAR 要求 `minSdk ≥ 24`，Capacitor 7 模板默认是 23，所以脚本会把 `android/variables.gradle` 的 `minSdkVersion` 提到 24；Shizuku 分支通过公开 AIDL 接口（`Shizuku.getBinder()` → `IShizukuService.newProcess`）启动进程，因为 13.1.5 里 `Shizuku.newProcess` 是 private 方法。Stellar 服务只会把 Binder 发给声明了 `.stellar` Provider 的应用，原版 Shizuku 只发给 `.shizuku` Provider，所以两个都声明互不干扰。**纯网页版没有原生桥接，这个分区只会显示说明。**
- **模块（KernelSU / APatch）**：切到“模块”分区时才读取（避免一开应用就弹 su 授权框）。列表由 Root 执行一段只读脚本得到：每个模块输出一行，`id|name|version|versionCode|author|description|updateJson|flags`，前 7 列是 base64（UTF-8），所以模块名/说明里有 `|`、引号、`$()` 或换行也不会串列、不会被当成命令执行。**启用 / 禁用**是在模块目录里删除或创建 `disable` 标记；**删除**先确认，再写入 `remove` 标记，重启后由 KernelSU 清理（重启前可以“取消删除”；不会立刻 `rm -rf` 模块目录）；三种操作都是**重启手机后生效**。已禁用、待删除或等待更新的模块不能运行 `action.sh` 或打开 WebUI。`action.sh` 以 Root 身份在模块目录里执行 `sh ./action.sh`，最长 60 秒，输出和退出码显示在分区里。“打开 WebUI”由原生 `android-native/KsuWebUiActivity.java` 负责：用 su 把模块的 `webroot` 复制到应用缓存目录，WebView 加载 `https://mui.kernelsu.org/index.html` 并把该域名下的请求映射到这份本地副本（canonical path 防目录穿越），同时注入名为 `ksu` 的 JS 接口（`exec`、`spawn`、`toast`、`fullScreen`、`enableEdgeToEdge`、`moduleInfo`、`exit`，以及 alert/confirm/prompt 对话框和文件选择）。**暂不支持** `ksu.pm` / `ksu.io` / `listPackages` / `getPackagesInfo`、模块页面里的 blob 下载，也**不提供安装模块 zip**。清单里由 patch 注册 `.KsuWebUiActivity`（`exported=false`、`AppTheme.NoActionBar`、`adjustResize`），只能从应用内部通过 `ShizukuBridge.openWebUi` 启动，不需要额外权限。
- **重新越狱（内置 Ghostlock）**：专给 iQOO Neo5 活力版（PD2118）用——重启后 root 会消失，需要重跑 Ghostlock。`android-native/ghostlock.apk`（`dev.pd2118.ghostlock`，`0.6.1-pd2118`，原样不改）由 `scripts/patch-android.mjs` 复制到 APK 的 `assets/ghostlock.apk`。在“模块”分区顶部的卡片里点“安装内置 Ghostlock”，原生插件把安装包解到 `cacheDir/ghostlock/ghostlock.apk`，再通过 `androidx.core.content.FileProvider`（authority `${applicationId}.fileprovider`，只暴露 `cacheDir/ghostlock/`）把文件 URI 交给系统安装器——**没有 root 时不能静默安装，必须由你在系统安装界面点“安装”确认**；如果蓝皮本还没被允许“安装未知应用”，会先打开对应的系统设置页（需要清单里的 `REQUEST_INSTALL_PACKAGES` 权限），允许后返回再点一次。装好后点“打开 Ghostlock”直接启动；从安装器或 Ghostlock 返回蓝皮本时卡片会自动重新检测一次（不需要 root，也不会弹 su）。`<queries>` 里同时声明了 Ghostlock 的包名，Android 11+ 才能查到它是否已安装。Ghostlock 只适用于 PD2118，其他机型请勿使用；蓝皮本不会自动更新它，要换新版需重新打包。
- **提权面板（按包名自检）**：1.0.4 起，“模块”分区顶部是 **提权面板**，点“自检”一次按包名检查 5 个应用：Ghostlock（`dev.pd2118.ghostlock`，仅 iQOO Neo5 活力版 PD2118）、iQOO 提权工具（`com.iqoo.escalate`，**仅 iQOO Neo6 SE**，其他机型勿用）、KernelSU（`me.weishu.kernelsu`，通用）、Shizuku（`moe.shizuku.privileged.api`）、Stellar（`roro.stellar.manager`）。前三个的内置安装包（`android-native/ghostlock.apk`、`iqoo-tool.apk`、`kernelsu.apk`，原样不改）打在 APK 的 `assets/` 里，点“安装”由原生插件解到 `cacheDir/apps/` 再交给系统安装器，**必须由你在安装界面点“安装”确认**；没被允许“安装未知应用”时会先打开设置页。Shizuku / Stellar 只检测、没有内置安装包。自检不需要 root、不弹 su；从安装器或应用返回、切到“模块”分区时会自动静默重检。旧版插件 APK 会降级显示“插件不支持”。
- **内置模块 · 防格机守护（`fanggeji`）**：1.0.4 起，提权面板下面的卡片可以自助安装蓝皮本自带的 KernelSU / APatch 模块：点“安装防格机”由 root 把 `android-native/fanggeji/{module.prop,service.sh}` 写到 `/data/adb/modules_update/fanggeji`，**重启手机后生效**；再点一次是更新；“卸载”删除模块目录。守护脚本（模块版本 v1.1.0）每 2 秒扫一遍正在运行的命令，发现明显的格机指令（`rm -rf /`、`rm -rf /*`、删除 `/data` `/system` `/vendor` `/sdcard` 等目录，写 `/dev/block`，`mkfs` / `wipefs` / `fastboot erase|format` / `--wipe_data` 等；`su` 也纳入匹配，带引号的 `sh -c "rm -rf /data"` 同样识别）就结束该进程；**每 1 秒做一次行为检查**——不在白名单里的进程只要以写方式打开 `/dev/block/*`，或正在执行 `gztmp*`、`/tmp`、`/data/local/tmp` 下纯数字命名的可执行文件（`闪存清理5.4.7版本.sh` 这类“脚本外壳 + gzip 包着原生 ELF”的自解压格机样本的手法），就结束它；每 60 秒扫其他模块的脚本，命中就自动停用那个模块（下次开机不加载）。日志在 `/data/adb/fanggeji/guard.log` 与 `quarantine.log`，卡片下方显示最近几条。**这是用户态启发式防护（命令行文字 + 进程行为），没有内核拦截，可能误判也可能被绕过（程序启动后不到 1 秒就写完块设备、把 ELF 释放到其它目录或改成普通文件名就认不出来），不能替代备份；开机早期（post-fs-data）拦不住，被停用的模块要到下次开机才生效。** 模块源文件在 `android-native/fanggeji/`，改完运行 `npm run build:fanggeji` 重新生成 `js/fanggeji-files.js`。
- **两个小游戏**：全部逻辑和画面都在 `js/tetris.js`、`js/platformer.js` 里，用 Canvas 现画，不联网、不加载任何图片或第三方素材，也不写入 IndexedDB（只把最高分存在本机 `localStorage` 的 `lanpiben.tetris.best` / `lanpiben.adventure.best`）。键盘：方块用 `←` `→` 移动、`↑` 旋转、`↓` 慢落、`空格` 落底、`P` 暂停；冒险用 `←` `→`（或 `A` `D`）移动、`空格` / `↑`（或 `W`）跳、`P` 暂停。手机上用分区下方的按钮（方块的 ◀ ▶ ▼ 可按住连发，冒险按住“跳”跳得更高）。触屏按手指分别记录：方块的 ◀ ▶ 连发时用另一只手指点 ⟳ / 落底 / 另一个方向键互不打断；冒险按住 ▶ 跑的同时点“跳”，抬起“跳”的手指不会停掉向右跑。弹窗打开、输入框聚焦、切到别的分区或应用退到后台/失焦时会自动让出键盘、松开所有按钮并暂停。
- 单次导入音频上限 300 MB；录音时请保持页面在前台。

## 直接使用（不打包）

把这个目录部署到任意 HTTPS 静态托管即可。手机 Chrome 打开后菜单里选“安装应用 / 添加到主屏幕”，就会像一个独立 App 一样运行，离线也能用（`sw.js` 提供离线缓存）。

## 生成 APK

APK 不在仓库里，需要一次安卓构建。两种方式任选其一：

### 方式 A：GitHub Actions 自动出包（不用装 Android Studio）

1. 把本项目推到一个 GitHub 仓库（`main` 或 `master` 分支）。
2. 打开仓库的 **Actions → 构建安卓 APK → Run workflow**。
3. 等几分钟，在该次运行的 **Artifacts** 里下载 `lanpiben-debug-apk`，解压得到 `app-debug.apk`，传到手机安装（需要允许“安装未知来源应用”）。

工作流文件是 [`.github/workflows/android.yml`](.github/workflows/android.yml)，它会依次：装 Node 20 / JDK 21 / Android SDK 35 → 跑逻辑测试 → 复制网页资源到 `www/` → `npx cap add android` → 运行 `patch-android.mjs`（录音权限、largeHeap、Stellar / Shizuku 桥接、KSU 模块 WebUI 的 `KsuWebUiActivity`、内置 Ghostlock 的权限/FileProvider/assets、版本号和 minSdk 24）→ `cap sync` → `gradlew assembleDebug` → 上传 APK。

### 方式 B：本机构建

需要：Node 20+、JDK 21、Android Studio（含 Android SDK Platform 35）。

```bash
npm install
npm test            # 可选：跑一遍逻辑测试
npm run cap:add     # 复制 www/、生成 android/ 工程并补上录音权限
npm run cap:sync    # 以后改了网页代码，同步进安卓工程
npm run apk:debug   # 产物：android/app/build/outputs/apk/debug/app-debug.apk
# 或者：npx cap open android，在 Android Studio 里点 Run / Build APK
```

几点说明：

- 上面产出的是 **debug 签名**的 APK，自己安装测试没问题；要上架应用商店需要另外配置正式签名（release keystore）。
- 应用 ID 是 `com.lanpiben.memo`，应用名“蓝皮本”，在 `capacitor.config.json` 里改。
- 录音权限 `RECORD_AUDIO`、`largeHeap`、Stellar / Shizuku 桥接（清单里的 `<queries>` / `ShizukuProvider` / `StellarProvider` / `meta-data`、gradle 依赖、原生插件复制、MainActivity 注册）、KSU 模块 WebUI（清单里的 `.KsuWebUiActivity`，复制 `android-native/ShizukuBridgePlugin.java` 与 `android-native/KsuWebUiActivity.java`）、内置 Ghostlock（权限 `REQUEST_INSTALL_PACKAGES`、`<queries>` 里的 `dev.pd2118.ghostlock`、`FileProvider` + `res/xml/lbp_file_paths.xml`、把 `android-native/ghostlock.apk` 复制到 `assets/ghostlock.apk`）、`variables.gradle` 的 `minSdkVersion = 24`（Shizuku 13.1.5 要求）和版本号由 `scripts/patch-android.mjs` 自动写入工程；首次录音时系统会弹出麦克风授权。构建桥接需要联网从 Maven Central 下载 `dev.rikka.shizuku` 依赖、从 JitPack 下载 `Stellar-API`。
- “命令”和“模块”分区依赖原生代码，GitHub Actions 构建或本机构建 APK 后才有原生桥接；直接部署网页版时这两个分区只会提示不可用。Root 方式不依赖 Stellar / Shizuku，只要设备已 root 且系统里有 `su`。模块 WebUI 容器参考 KernelSU / KsuWebUI 的做法自己实现，没有引入新的第三方依赖。
- 应用图标目前用的是网页图标；想换成自适应图标，可在 Android Studio 里用 Image Asset 重新生成（源图可用 `icons/icon-512.png`）。

## 目录结构

```
index.html              页面骨架（十四个分区 + 编辑页 + 弹窗）
styles.css              全部样式（封皮 / 索引签 / 横线纸 / 列表）
js/app.js               入口：分区切换、日期、模块初始化
js/db.js                IndexedDB 封装
js/notes.js             便签
js/media.js             录音机 + 音频库（录音 / MP3 共用）
js/player.js            全局单例播放器
js/mp3.js               解码 + lamejs 编码成 MP3
js/vault.js             密码本（Web Crypto 加解密 + 界面）
js/backup.js            备份与恢复（文字数据 + 密码本密文导出成 JSON）
js/todo.js              待办（含便签转待办、来源便签标记与刷新）
js/shell.js             “命令”分区（检测 Stellar / Shizuku / su 状态、申请授权、切换执行方式、执行命令与 .sh 脚本；没有原生桥接时只提示）
js/ksu.js               “模块”分区（KernelSU / APatch 模块：root 脚本生成、模块列表与操作结果解析、卡片界面、WebUI 调用；顶部“重新越狱”卡片的内置 Ghostlock 检测/安装/打开）
js/tetris.js            “方块”分区（俄罗斯方块：规则逻辑、Canvas 绘制、键盘/触屏输入）
js/platformer.js        “冒险”分区（红帽平台闯关：两关地图数据、物理规则、Canvas 绘制、键盘/触屏输入）
js/ledger.js / days.js / alarm.js / sketch.js / calc.js   记账、倒数日、闹钟、涂鸦、计算器
android-native/ShizukuBridgePlugin.java   原生桥接插件（Stellar / Shizuku / Root 执行 + openWebUi + Ghostlock 检测/安装/打开，由 patch-android.mjs 复制进 android/ 工程）
android-native/ghostlock.apk              内置的 Ghostlock 安装包（dev.pd2118.ghostlock 0.6.1-pd2118，原样打包进 APK 的 assets/，勿修改）
android-native/fanggeji/                  内置“防格机守护”KSU / APatch 模块（module.prop + service.sh，由 build-fanggeji.mjs 生成 js/fanggeji-files.js）
android-native/iqoo-tool.apk / kernelsu.apk  提权面板内置安装包（iQOO 提权工具仅 iQOO Neo6 SE；KernelSU v3.3.1 通用；原样不改）
android-native/KsuWebUiActivity.java      KSU 模块 WebUI 页面（复制 webroot、本地资源映射、注入 ksu.* 接口，由 patch-android.mjs 复制进 android/ 工程）
js/util.js              格式化、提示条、弹窗、剪贴板、下载
vendor/lame.min.js      MP3 编码器（lamejs 1.2.1，LGPL-3.0，许可证见同目录）
sw.js / manifest.webmanifest / icons/    PWA 离线与安装
scripts/                图标生成、资源复制、权限补丁、测试
capacitor.config.json   Capacitor 配置
.github/workflows/android.yml          自动出包
```

## 测试

```bash
npm install
npm test
```

- `scripts/smoke-test.mjs`：在 jsdom + 内存 IndexedDB 里跑真实模块，覆盖便签增删改/置顶/搜索/放弃修改，以及密码本初始化、加密入库（断言库里没有明文）、显示/隐藏、编辑、搜索、锁定、错误主密码拒绝、解锁恢复、删除。
- `scripts/test-mp3.mjs`：用真实的 lamejs 把合成的正弦波 PCM 编成 MP3，检查大小、帧头与进度回调。
- `scripts/test-links.mjs`：便签 ↔ 待办关联：正文拆行规则、转待办时自动保存便签、来源标记、跳回原便签、改名同步、重复转换跳过、原便签删除/撤销恢复后的状态。
- `scripts/test-shell.mjs`：“命令”分区：状态判断（Stellar / Shizuku / Root 各种组合）、执行方式选择、命令与脚本校验（64 KB UTF-8 边界）、输出整理，以及无原生桥接时的降级界面和用模拟插件走通未授权 → 申请授权 → 执行（含 Root 与 .sh 脚本）→ 报错/超时流程。
- `scripts/test-ksu.mjs`：“模块”分区：模块 ID 校验、`shQuote`（并用真实 `sh` 验证转义）、base64 解码、标志位/状态/汇总、列表与操作输出解析（含坏行、重复、缺标记、无目录、超时、ERR/RC 标记等边界）、生成的列表与操作脚本（并把 `KSU_ROOT` 换成临时目录交给真实 `sh` 跑：特殊字符模块名不会被当命令执行、启用/禁用/删除/取消删除/`action.sh` 的退出码与提示），以及 jsdom + 模拟原生桥接下的按需加载、转义、按钮可用性、确认框、busy 状态和各类失败提示；还有“重新越狱”卡片：Ghostlock 能力检测与状态整理、网页端/旧插件禁用、未安装 → 安装 → 返回后自动检测 → 打开、需要“安装未知应用”权限、检测/安装/打开失败、迟到的检测结果不覆盖安装进度。
- `scripts/test-fanggeji.mjs`：防格机模块文件同步（`build-fanggeji.mjs` 重新生成结果一致）、安装 / 状态 / 卸载脚本在真实 `sh` 下对临时目录执行并解析、危险命令判定用例、卡片界面（无桥接 / 检测 / 安装 / 失败）。
- `scripts/test-patch-android.mjs`：用 Capacitor 模板同款清单 / build.gradle / MainActivity 样本验证权限、Stellar / Shizuku 桥接、KSU 模块 WebUI（`KsuWebUiActivity` 注册、`exported=false`、主题、两个原生文件复制与包名跟随 appId）和内置 Ghostlock（`REQUEST_INSTALL_PACKAGES`、`<queries>` 包声明、`FileProvider` 属性、`lbp_file_paths.xml` 只暴露 `cacheDir/ghostlock/`、`assets/ghostlock.apk` 与 `android-native/ghostlock.apk` 逐字节一致、authority 不写死包名）补丁幂等（含 JitPack、core-ktx、版本号）。
- `scripts/test-games.mjs`：两个小游戏。纯函数部分覆盖俄罗斯方块的碰撞/旋转与踢墙/7-bag/消行计分/升级/软硬降/重力/游戏结束，冒险的两关地图合法性（地面、深坑宽度与搭桥平台、金币和小怪位置）、跑跳与可变跳跃高度、顶问号块、踩怪与受伤、掉坑、过关/下一关/通关、时间耗尽、小怪在坑边掉头；界面部分在 jsdom + 假 2D 上下文里用可控时钟走通开始 → 键盘/按钮操作 → 暂停 → 离开分区自动暂停 → 结算与最高分写入 `localStorage`；并用带 `pointerId` 的模拟触摸事件验证方块的按住连发、两指互不打断、失焦/切后台停止，以及冒险的两指“跑 + 跳”、失焦清空输入、跳跃缓冲、按住“跳”不自动连跳、待机时按住“跳”开始即起跳。

**未包含在自动测试里**：真实麦克风录音（需要设备授权）、浏览器的 `decodeAudioData` 解码、文件选择器导入、APK 在真机上的安装运行、真实 Stellar / Shizuku 连接、授权弹窗与命令执行、真机 su 授权弹窗与 .sh 脚本运行（测试里用的是模拟插件和假 su；`ShizukuBridgePlugin.java` 与 `KsuWebUiActivity.java` 已在云端按 CI 流程随 APK 一起编译通过，Root 流程在 Linux 上用假 su 实测过，但没有在真机上连过 Stellar / Shizuku 服务或真 su）、KSU 模块管理的真机效果（真 su 授权弹窗、读取与读写 `/data/adb/modules`、启用/禁用/删除重启后是否生效、模块 `action.sh`、模块 WebUI 的实际显示与 `ksu.*` 接口兼容性；网页端只用模拟桥接和临时目录测试过）、内置 Ghostlock 的真机效果（系统安装器是否正常弹出并能点“安装”、首次“允许安装未知应用”的设置页跳转、FileProvider 授权、装好后能否启动 Ghostlock、实际越狱效果；网页端只用模拟桥接测试过），以及两个小游戏在真实浏览器/手机上的手感、触摸连发和画面帧率（自动测试里 Canvas 是假上下文，只检查画了什么，不检查实际显示效果）。这些需要在浏览器或手机上手动验证。

## 第三方

- [lamejs](https://github.com/zhuker/lamejs) 1.2.1（LGPL-3.0）：`vendor/lame.min.js`，许可证全文见 `vendor/lamejs.LICENSE.txt`。
- [Shizuku](https://github.com/RikkaApps/Shizuku-API) API / Provider 13.1.5（Apache-2.0）：只在构建安卓 APK 时由 gradle 从 Maven Central 下载，用于“命令”分区的原生桥接；网页版不包含也不加载它。
- [Stellar-API](https://github.com/roro2239/Stellar-API)（Apache-2.0，commit `e22b3a0`）：只在构建安卓 APK 时由 gradle 从 JitPack 下载，用于“命令”分区的 Stellar 桥接；网页版不包含也不加载它。
