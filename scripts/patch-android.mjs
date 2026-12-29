// 在 `npx cap add android` 之后运行：给生成的 Android 工程补上录音权限、largeHeap，
// 以及“命令”/“模块”分区用的原生桥接（Shizuku + Stellar + Root）：
// 清单里的两个 Provider / meta-data / queries、KsuWebUiActivity、FileProvider（安装内置提权工具用）、
// gradle 仓库与依赖（Shizuku、Stellar-API）、原生插件、MainActivity 注册，
// 并把 android-native/{ghostlock,iqoo-tool,kernelsu}.apk 原样放进 assets/。
// 可重复执行，不会重复插入。运行：node scripts/patch-android.mjs
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ANDROID = join(ROOT, 'android');
const MANIFEST = join(ANDROID, 'app', 'src', 'main', 'AndroidManifest.xml');
const SHIZUKU_PACKAGE = 'moe.shizuku.privileged.api';
const SHIZUKU_VERSION = '13.1.5';
// Stellar 管理器包名和 Stellar-API 依赖（JitPack）。版本固定为 Stellar 主仓库 submodule 指向的 commit
// e22b3a0（2026-07-24 修复 API 连接和原生 Shizuku 兼容），不要用会漂移的 -SNAPSHOT / main。
const STELLAR_PACKAGE = 'roro.stellar.manager';
const STELLAR_API_VERSION = 'e22b3a0c76305c57a36696b069938d3c356a290b';
const STELLAR_API_COORD = `com.github.roro2239:Stellar-API:${STELLAR_API_VERSION}`;
const JITPACK_URL = 'https://jitpack.io';
// 提权面板里按包名检测 / 打开的内置应用：清单的 <queries> 要声明它们，
// 否则 Android 11+ 查不到是否已安装，也拿不到启动 Intent。
const GHOSTLOCK_PACKAGE = 'dev.pd2118.ghostlock'; // Ghostlock（仅 iQOO Neo5 活力版 PD2118）
const IQOO_PACKAGE = 'com.iqoo.escalate'; // iQOO 提权工具（仅 iQOO Neo6 SE）
const KERNELSU_PACKAGE = 'me.weishu.kernelsu'; // KernelSU（v3.3.1，通用）

if (!existsSync(MANIFEST)) {
  console.error('找不到 android/app/src/main/AndroidManifest.xml，请先运行：npx cap add android');
  process.exit(1);
}

const changes = [];

function readIfExists(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

/* ---------- AndroidManifest.xml ---------- */

let xml = readFileSync(MANIFEST, 'utf8');

function insertAfterLastPermission(source, snippet) {
  const idx = source.lastIndexOf('<uses-permission');
  if (idx === -1) {
    return source.replace('<application', `${snippet}    <application`);
  }
  const end = source.indexOf('/>', idx);
  if (end === -1) return source;
  const pos = end + 2;
  return source.slice(0, pos) + '\n' + snippet.replace(/\n$/, '') + source.slice(pos);
}

// 注意：Capacitor 在网页调用 getUserMedia 时，会同时向系统申请 RECORD_AUDIO 和
// MODIFY_AUDIO_SETTINGS，两个都被授予才放行；少声明任何一个，WebView 都会拒绝录音。
const PERMISSIONS = [
  ['android.permission.RECORD_AUDIO', '添加 RECORD_AUDIO 权限（录音）'],
  ['android.permission.MODIFY_AUDIO_SETTINGS', '添加 MODIFY_AUDIO_SETTINGS 权限（Capacitor 授予麦克风时必须同时声明）'],
  ['android.permission.VIBRATE', '添加 VIBRATE 权限（闹钟响铃时震动）'],
  // 调起系统安装器安装内置的 Ghostlock 需要它；用户仍要在系统界面里点“安装”，不能静默安装。
  ['android.permission.REQUEST_INSTALL_PACKAGES', '添加 REQUEST_INSTALL_PACKAGES 权限（调起系统安装器安装内置 Ghostlock）'],
];

for (const [name, label] of PERMISSIONS) {
  if (!xml.includes(name)) {
    xml = insertAfterLastPermission(xml, `    <uses-permission android:name="${name}" />`);
    changes.push(label);
  }
}

if (!xml.includes('android.hardware.microphone')) {
  xml = insertAfterLastPermission(
    xml,
    '    <uses-feature android:name="android.hardware.microphone" android:required="false" />',
  );
  changes.push('声明麦克风为非必需硬件（没有麦克风的设备也能安装）');
}

if (!xml.includes('android:largeHeap')) {
  xml = xml.replace(/<application(\s)/, '<application android:largeHeap="true"$1');
  changes.push('开启 largeHeap，给长录音转 MP3 留出更多内存');
}

// Android 11+ 的包可见性限制：不声明 <queries> 就发现不了 Shizuku / Stellar / Ghostlock / iQOO 提权工具 / KernelSU
const QUERY_PACKAGES = [
  [SHIZUKU_PACKAGE, 'Shizuku'],
  [STELLAR_PACKAGE, 'Stellar'],
  [GHOSTLOCK_PACKAGE, 'Ghostlock'],
  [IQOO_PACKAGE, 'iQOO 提权工具'],
  [KERNELSU_PACKAGE, 'KernelSU'],
];
if (!xml.includes('<queries>')) {
  const lines = QUERY_PACKAGES.map(([pkg]) => `        <package android:name="${pkg}" />`).join('\n');
  xml = xml.replace(/^([ \t]*)(<application\b)/m, (m, indent, tag) => (
    `${indent}<queries>\n${lines}\n${indent}</queries>\n\n${indent}${tag}`
  ));
  changes.push('添加 <queries> 声明，允许发现 Shizuku、Stellar、Ghostlock、iQOO 提权工具和 KernelSU');
} else {
  for (const [pkg, name] of QUERY_PACKAGES) {
    if (xml.includes(`<package android:name="${pkg}"`)) continue;
    xml = xml.replace(/^([ \t]*)(<\/queries>)/m, (m, indent, tag) => (
      `${indent}    <package android:name="${pkg}" />\n${indent}${tag}`
    ));
    changes.push(`补上 <queries> 里的 ${name} 包声明`);
  }
}

// Shizuku 官方要求的 Provider：负责绑定 Shizuku 服务、把 binder 传给应用
if (!xml.includes('rikka.shizuku.ShizukuProvider')) {
  const provider = `
        <provider
            android:name="rikka.shizuku.ShizukuProvider"
            android:authorities="\${applicationId}.shizuku"
            android:multiprocess="false"
            android:enabled="true"
            android:exported="true"
            android:permission="android.permission.INTERACT_ACROSS_USERS_FULL" />
`;
  xml = xml.replace(/^([ \t]*)(<\/application>)/m, (m, indent, tag) => `${provider}${indent}${tag}`);
  changes.push('添加 ShizukuProvider（连接 Shizuku 服务）');
}

// Stellar 要求的 Provider 和 meta-data：Stellar 服务看到 .stellar Provider（或 meta-data 里的 stellar）时，
// 会把 Stellar Binder 发到这里的 .stellar Provider；原版 Shizuku 仍然只发给 .shizuku Provider，互不干扰。
if (!xml.includes('roro.stellar.StellarProvider')) {
  const provider = `
        <provider
            android:name="roro.stellar.StellarProvider"
            android:authorities="\${applicationId}.stellar"
            android:multiprocess="false"
            android:enabled="true"
            android:exported="true"
            android:permission="android.permission.INTERACT_ACROSS_USERS_FULL" />
`;
  xml = xml.replace(/^([ \t]*)(<\/application>)/m, (m, indent, tag) => `${provider}${indent}${tag}`);
  changes.push('添加 StellarProvider（连接 Stellar 服务）');
}

if (!xml.includes('roro.stellar.permissions')) {
  const meta = `
        <meta-data
            android:name="roro.stellar.permissions"
            android:value="stellar" />
`;
  xml = xml.replace(/^([ \t]*)(<\/application>)/m, (m, indent, tag) => `${meta}${indent}${tag}`);
  changes.push('添加 meta-data roro.stellar.permissions=stellar（向 Stellar 声明使用 stellar 权限）');
}

// KSU 模块 WebUI 页面：只允许应用内部通过 ShizukuBridge.openWebUi 启动，所以 exported=false
if (!xml.includes('KsuWebUiActivity')) {
  const activity = `
        <activity
            android:name=".KsuWebUiActivity"
            android:exported="false"
            android:configChanges="orientation|screenSize|screenLayout|keyboardHidden|smallestScreenSize|uiMode"
            android:windowSoftInputMode="adjustResize"
            android:theme="@style/AppTheme.NoActionBar" />
`;
  xml = xml.replace(/^([ \t]*)(<\/application>)/m, (m, indent, tag) => `${activity}${indent}${tag}`);
  changes.push('添加 KsuWebUiActivity（KSU 模块 WebUI 页面，仅应用内部可启动）');
}

// 内置提权工具的安装：把解到 cacheDir/apps/ 的 APK 通过 FileProvider 交给系统安装器。
// exported=false + grantUriPermissions=true：只有拿到临时读取授权的安装器能读这一个缓存目录；
// authority 用 ${applicationId}.fileprovider，跟随 capacitor.config.json 的 appId。
if (!xml.includes('androidx.core.content.FileProvider')) {
  const provider = `
        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="\${applicationId}.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/lbp_file_paths" />
        </provider>
`;
  xml = xml.replace(/^([ \t]*)(<\/application>)/m, (m, indent, tag) => `${provider}${indent}${tag}`);
  changes.push('添加 FileProvider（把内置提权工具安装包交给系统安装器，仅共享缓存目录 apps/）');
}

/* ---------- 资源文件：FileProvider 路径 ---------- */

const XML_DIR = join(ANDROID, 'app', 'src', 'main', 'res', 'xml');
const FILE_PATHS = join(XML_DIR, 'lbp_file_paths.xml');
const FILE_PATHS_CONTENT = `<?xml version="1.0" encoding="utf-8"?>
<paths>
    <cache-path name="apps" path="apps/" />
</paths>
`;
if (readIfExists(FILE_PATHS) !== FILE_PATHS_CONTENT) {
  mkdirSync(XML_DIR, { recursive: true });
  writeFileSync(FILE_PATHS, FILE_PATHS_CONTENT);
  changes.push('写入 res/xml/lbp_file_paths.xml（FileProvider 只共享 cacheDir/apps/）');
}

/* ---------- 原生插件与工程配置 ---------- */

let appId = 'com.lanpiben.memo';
try {
  const cfg = JSON.parse(readFileSync(join(ROOT, 'capacitor.config.json'), 'utf8'));
  if (cfg && typeof cfg.appId === 'string' && cfg.appId) appId = cfg.appId;
} catch (_) { /* 用默认包名 */ }
const pkgPath = appId.split('.').join('/');
const javaDir = join(ANDROID, 'app', 'src', 'main', 'java', pkgPath);

// 1) 复制原生 Java 文件（包名跟随 capacitor.config.json 的 appId）：
//    ShizukuBridgePlugin.java（Shizuku / Stellar / Root 桥接 + openWebUi）和 KsuWebUiActivity.java（模块 WebUI 容器）
const NATIVE_FILES = [
  ['ShizukuBridgePlugin.java', '复制 ShizukuBridgePlugin.java（Shizuku / Stellar / Root 原生桥接插件）'],
  ['KsuWebUiActivity.java', '复制 KsuWebUiActivity.java（KSU 模块 WebUI 页面）'],
];
for (const [fileName, label] of NATIVE_FILES) {
  const srcPath = join(ROOT, 'android-native', fileName);
  const dstPath = join(javaDir, fileName);
  if (!existsSync(srcPath)) {
    console.warn(`未找到 android-native/${fileName}，跳过`);
    continue;
  }
  const src = readFileSync(srcPath, 'utf8').replace(/^package\s+[^;]+;/m, `package ${appId};`);
  if (readIfExists(dstPath) !== src) {
    mkdirSync(javaDir, { recursive: true });
    copyFileSync(srcPath, dstPath);
    // 包名不一致时改写目标文件里的 package 声明
    if (appId !== 'com.lanpiben.memo') writeFileSync(dstPath, src);
    changes.push(label);
  }
}

// 1.5) 把内置提权工具安装包原样复制到 assets/（逐字节比较，内容一致就不动；原文件不做任何修改）
const BUILTIN_APKS = [
  ['ghostlock.apk', 'Ghostlock（仅 iQOO Neo5 活力版 PD2118）'],
  ['iqoo-tool.apk', 'iQOO 提权工具（仅 iQOO Neo6 SE）'],
  ['kernelsu.apk', 'KernelSU（v3.3.1，通用）'],
];
const ASSETS_DIR = join(ANDROID, 'app', 'src', 'main', 'assets');
for (const [file, label] of BUILTIN_APKS) {
  const srcPath = join(ROOT, 'android-native', file);
  const dstPath = join(ASSETS_DIR, file);
  if (!existsSync(srcPath)) {
    console.warn(`未找到 android-native/${file}，跳过内置 ${label}（提权面板将无法安装它）`);
  } else if (!existsSync(dstPath) || !readFileSync(srcPath).equals(readFileSync(dstPath))) {
    mkdirSync(ASSETS_DIR, { recursive: true });
    copyFileSync(srcPath, dstPath);
    changes.push(`复制 ${file} 到 assets/${file}（内置 ${label}，供提权面板安装）`);
  }
}

// 2) MainActivity 里注册插件（Capacitor 本地插件需要在 super.onCreate 之前 registerPlugin）
const mainActivityPath = join(javaDir, 'MainActivity.java');
let activity = readIfExists(mainActivityPath);
if (activity !== null && !activity.includes('ShizukuBridgePlugin.class')) {
  if (/^[ \t]*super\.onCreate\(savedInstanceState\)\s*;/m.test(activity)) {
    activity = activity.replace(
      /^([ \t]*)(super\.onCreate\(savedInstanceState\)\s*;)/m,
      (m, indent, stmt) => `${indent}registerPlugin(ShizukuBridgePlugin.class);\n${indent}${stmt}`,
    );
  } else {
    const idx = activity.lastIndexOf('}');
    if (idx !== -1) {
      const block = `\n    @Override\n    public void onCreate(android.os.Bundle savedInstanceState) {\n`
        + '        registerPlugin(ShizukuBridgePlugin.class);\n'
        + '        super.onCreate(savedInstanceState);\n'
        + '    }\n';
      activity = activity.slice(0, idx) + block + activity.slice(idx);
    }
  }
  writeFileSync(mainActivityPath, activity);
  changes.push('在 MainActivity 里注册 ShizukuBridgePlugin');
} else if (activity === null) {
  console.warn(`未找到 ${mainActivityPath}，跳过 MainActivity 注册`);
}

// 3) app/build.gradle 加 Shizuku 和 Stellar-API 依赖
const gradlePath = join(ANDROID, 'app', 'build.gradle');
let gradle = readIfExists(gradlePath);
if (gradle !== null) {
  let gradleChanged = false;
  for (const artifact of ['api', 'provider']) {
    const coord = `dev.rikka.shizuku:${artifact}:${SHIZUKU_VERSION}`;
    if (gradle.includes(coord)) continue;
    const next = gradle.replace(
      /^([ \t]*dependencies\s*\{\s*\r?\n)/m,
      `$1    implementation "${coord}"\n`,
    );
    if (next === gradle) {
      console.warn('build.gradle 里没找到 dependencies { ... } 块，无法添加 Shizuku 依赖');
      break;
    }
    gradle = next;
    gradleChanged = true;
    changes.push(`添加 gradle 依赖 dev.rikka.shizuku:${artifact}（Shizuku ${artifact === 'api' ? 'API' : 'Provider'}）`);
  }

  // Stellar-API 在 JitPack 上，版本固定为 commit；它传递依赖的 androidx.core:core-ktx:1.17.0
  // 要求 compileSdk 36 / AGP 8.9.1，而 Capacitor 7 模板是 compileSdk 35 / AGP 8.7.2，
  // 不排除会直接构建失败，所以排除掉，改用模板同系列的 core-ktx 1.15.0（StellarProvider 只用到 toUri）。
  if (!gradle.includes('com.github.roro2239:Stellar-API')) {
    const snippet = [
      `    implementation("${STELLAR_API_COORD}") {`,
      "        exclude group: 'androidx.core', module: 'core-ktx'",
      '    }',
      '    implementation "androidx.core:core-ktx:1.15.0"',
      '',
    ].join('\n');
    const next = gradle.replace(/^([ \t]*dependencies\s*\{\s*\r?\n)/m, `$1${snippet}`);
    if (next === gradle) {
      console.warn('build.gradle 里没找到 dependencies { ... } 块，无法添加 Stellar-API 依赖');
    } else {
      gradle = next;
      gradleChanged = true;
      changes.push(`添加 gradle 依赖 ${STELLAR_API_COORD}（Stellar API，core-ktx 固定为 1.15.0）`);
    }
  }
  if (gradleChanged) writeFileSync(gradlePath, gradle);
} else {
  console.warn(`未找到 ${gradlePath}，跳过 Shizuku / Stellar 依赖`);
}

// 3.5) JitPack 仓库：根 build.gradle 加 allprojects、app/build.gradle 加模块级 repositories。
// 模板里已有 google() / mavenCentral()，这里只在文件末尾追加独立块，不动模板原有内容（Gradle 允许多个 repositories 块叠加）。
function ensureJitpack(path, block) {
  const src = readIfExists(path);
  if (src === null) {
    console.warn(`未找到 ${path}，无法添加 JitPack 仓库`);
    return false;
  }
  if (src.includes(JITPACK_URL)) return false;
  const next = `${src.replace(/\s*$/, '\n')}\n// 由 scripts/patch-android.mjs 添加：Stellar-API 托管在 JitPack\n${block}`;
  writeFileSync(path, next);
  return true;
}
if (ensureJitpack(join(ANDROID, 'build.gradle'), `allprojects {\n    repositories {\n        maven { url '${JITPACK_URL}' }\n    }\n}\n`)) {
  changes.push('根 build.gradle 添加 JitPack 仓库（下载 Stellar-API）');
}
if (ensureJitpack(gradlePath, `repositories {\n    maven { url '${JITPACK_URL}' }\n}\n`)) {
  changes.push('app/build.gradle 添加 JitPack 仓库（下载 Stellar-API）');
}

// 4) variables.gradle：Shizuku 13.1.5 的 AAR 声明 minSdk 24，Capacitor 7 模板默认是 23。
// 不提上去的话 Gradle 在 processDebugMainManifest 就会失败（uses-sdk:minSdkVersion 23 cannot be
// smaller than version 24 declared in library [dev.rikka.shizuku:api:13.1.5]），Shizuku 的类进不了
// classpath，接着 javac 报 cannot find symbol: variable Shizuku。
const MIN_SDK_VERSION = 24;
const variablesPath = join(ANDROID, 'variables.gradle');
let variables = readIfExists(variablesPath);
if (variables !== null) {
  let oldMin = null;
  const next = variables.replace(
    /^([ \t]*minSdkVersion\s*=\s*)(\d+)(.*)$/m,
    (m, head, num, tail) => {
      if (Number(num) >= MIN_SDK_VERSION) return m;
      oldMin = num;
      return `${head}${MIN_SDK_VERSION}${tail}`;
    },
  );
  if (oldMin !== null) {
    writeFileSync(variablesPath, next);
    changes.push(`把 minSdkVersion 从 ${oldMin} 提到 ${MIN_SDK_VERSION}（Shizuku 13.1.5 要求至少 24）`);
  }
  // 另外确认清单里没有写死更低的 minSdkVersion
  if (/<uses-sdk\b[^>]*android:minSdkVersion\s*=\s*"(\d+)"/.test(xml)) {
    const m = xml.match(/<uses-sdk\b[^>]*android:minSdkVersion\s*=\s*"(\d+)"/);
    if (Number(m[1]) < MIN_SDK_VERSION) {
      xml = xml.replace(m[0], m[0].replace(/(android:minSdkVersion\s*=\s*")\d+(")/, `$1${MIN_SDK_VERSION}$2`));
      changes.push(`把 AndroidManifest 里的 minSdkVersion 从 ${m[1]} 提到 ${MIN_SDK_VERSION}`);
    }
  }
} else {
  console.warn(`未找到 ${variablesPath}，跳过 minSdkVersion 检查（Shizuku 要求 minSdk ≥ ${MIN_SDK_VERSION}）`);
}

// 4.5) 版本号：app/build.gradle 的 versionName 跟着 package.json 的 version 走，
// versionCode 用 major*10000 + minor*100 + patch（1.0.0 → 10000，1.0.1 → 10001），
// 这样装到手机上能在应用信息里看出是新版，也能正常覆盖安装。
// 注意重新读一次 app/build.gradle：前面 ensureJitpack 可能刚往文件里追加了 repositories 块。
gradle = readIfExists(gradlePath);
if (gradle !== null) {
  let pkgVersion = null;
  try {
    const pv = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
    if (typeof pv === 'string' && /^\d+\.\d+\.\d+$/.test(pv)) pkgVersion = pv;
  } catch (_) { /* 读不到 package.json 就跳过 */ }
  if (pkgVersion) {
    const [maj, min, pat] = pkgVersion.split('.').map(Number);
    const code = maj * 10000 + min * 100 + pat;
    let next = gradle;
    next = next.replace(/^([ \t]*versionName\s+)"[^"]*"/m, `$1"${pkgVersion}"`);
    next = next.replace(/^([ \t]*versionCode\s+)\d+/m, `$1${code}`);
    if (next !== gradle) {
      writeFileSync(gradlePath, next);
      gradle = next;
      changes.push(`把版本号设为 ${pkgVersion}（versionCode ${code}）`);
    }
  }
}

/* ---------- 写回清单并输出 ---------- */

if (!changes.length) {
  console.log('Android 工程无需修改');
} else {
  writeFileSync(MANIFEST, xml);
  console.log('已更新安卓工程：');
  for (const c of changes) console.log(`  - ${c}`);
}
