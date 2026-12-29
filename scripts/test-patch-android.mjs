// 用一份和 Capacitor 模板一致的清单样本验证 patch-android.mjs（不依赖 Android SDK）。
// 运行：node scripts/test-patch-android.mjs
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, cpSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const work = join(tmpdir(), `lanpiben-patch-test-${Date.now()}`);
const target = join(work, 'android', 'app', 'src', 'main');
const javaDir = join(target, 'java', 'com', 'lanpiben', 'memo');
mkdirSync(target, { recursive: true });
mkdirSync(javaDir, { recursive: true });

const SAMPLE = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <application
        android:allowBackup="true"
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:roundIcon="@mipmap/ic_launcher_round"
        android:supportsRtl="true"
        android:theme="@style/AppTheme">
        <activity
            android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode"
            android:name=".MainActivity"
            android:label="@string/title_activity_main"
            android:theme="@style/AppTheme.NoActionBarLaunch"
            android:launchMode="singleTask"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>

    <!-- Permissions -->
    <uses-permission android:name="android.permission.INTERNET" />
</manifest>
`;
writeFileSync(join(target, 'AndroidManifest.xml'), SAMPLE);

const SAMPLE_GRADLE = `apply plugin: 'com.android.application'

android {
    namespace "com.lanpiben.memo"
    compileSdk 35
    defaultConfig {
        applicationId "com.lanpiben.memo"
        versionCode 1
        versionName "1.0"
    }
}

dependencies {
    implementation fileTree(dir: 'libs', include: ['*.jar'])
    implementation project(':capacitor-android')
    implementation project(':capacitor-filesystem')
}
`;
writeFileSync(join(work, 'android', 'app', 'build.gradle'), SAMPLE_GRADLE);

// Capacitor 7 模板的根 build.gradle（allprojects 里有 google() / mavenCentral()）
const SAMPLE_ROOT_GRADLE = `// Top-level build file where you can add configuration options common to all sub-projects/modules.

buildscript {
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        classpath 'com.android.tools.build:gradle:8.7.2'
    }
}

apply from: "variables.gradle"

allprojects {
    repositories {
        google()
        mavenCentral()
    }
}

task clean(type: Delete) {
    delete rootProject.buildDir
}
`;
writeFileSync(join(work, 'android', 'build.gradle'), SAMPLE_ROOT_GRADLE);

// Capacitor 7 模板的 variables.gradle（默认 minSdkVersion = 23，Shizuku 13.1.5 要求 24）
const SAMPLE_VARIABLES = `ext {
    minSdkVersion = 23
    compileSdkVersion = 35
    targetSdkVersion = 35
    androidxActivityVersion = '1.9.2'
    androidxAppCompatVersion = '1.7.0'
}
`;
writeFileSync(join(work, 'android', 'variables.gradle'), SAMPLE_VARIABLES);

writeFileSync(join(javaDir, 'MainActivity.java'), `package com.lanpiben.memo;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {}
`);
writeFileSync(join(work, 'capacitor.config.json'), JSON.stringify({ appId: 'com.lanpiben.memo', appName: '蓝皮本' }));
// 版本号从 package.json 读取，测试环境里也放一份（只带 version 字段）
writeFileSync(join(work, 'package.json'), JSON.stringify({ version: JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version }));

// 补丁脚本按自身位置定位项目根目录，这里把脚本和原生插件一起复制到临时 work 下运行
mkdirSync(join(work, 'scripts'), { recursive: true });
writeFileSync(join(work, 'scripts', 'patch-android.mjs'), readFileSync(join(ROOT, 'scripts', 'patch-android.mjs')));
cpSync(join(ROOT, 'android-native'), join(work, 'android-native'), { recursive: true });

const run = () => execFileSync(process.execPath, [join(work, 'scripts', 'patch-android.mjs')], { encoding: 'utf8' });
console.log(run().trim());
const first = readFileSync(join(target, 'AndroidManifest.xml'), 'utf8');
const gradle1 = readFileSync(join(work, 'android', 'app', 'build.gradle'), 'utf8');
const rootGradle1 = readFileSync(join(work, 'android', 'build.gradle'), 'utf8');
const activity1 = readFileSync(join(javaDir, 'MainActivity.java'), 'utf8');
const pluginPath = join(javaDir, 'ShizukuBridgePlugin.java');
const variables1 = readFileSync(join(work, 'android', 'variables.gradle'), 'utf8');

function assert(cond, msg) {
  if (!cond) { console.error(`✗ ${msg}`); process.exitCode = 1; } else console.log(`✓ ${msg}`);
}
assert((first.match(/RECORD_AUDIO/g) || []).length === 1, '插入了一次 RECORD_AUDIO 权限');
assert((first.match(/MODIFY_AUDIO_SETTINGS/g) || []).length === 1, '插入了一次 MODIFY_AUDIO_SETTINGS 权限（Capacitor 录音必需）');
assert(first.includes('<uses-feature android:name="android.hardware.microphone" android:required="false" />'), '插入了麦克风非必需声明');
assert(/<application android:largeHeap="true"\s/.test(first), 'application 上开启了 largeHeap');
assert(first.indexOf('RECORD_AUDIO') > first.indexOf('</application>'), '权限节点位于 manifest 层级（application 之外）');
assert(first.indexOf('MODIFY_AUDIO_SETTINGS') > first.indexOf('</application>'), 'MODIFY_AUDIO_SETTINGS 位于 manifest 层级');
assert((first.match(/android\.permission\.VIBRATE/g) || []).length === 1, '插入了一次 VIBRATE 权限（闹钟震动）');
assert(first.indexOf('VIBRATE') > first.indexOf('</application>'), 'VIBRATE 位于 manifest 层级');

// Shizuku 桥接
assert((first.match(/<package android:name="moe\.shizuku\.privileged\.api" \/>/g) || []).length === 1, '添加了 Shizuku 的 <queries> 包声明');
assert(first.indexOf('<queries>') < first.indexOf('<application'), '<queries> 位于 application 之前');
assert(first.includes('android:name="rikka.shizuku.ShizukuProvider"'), '添加了 ShizukuProvider');
assert(first.includes('android:authorities="${applicationId}.shizuku"'), 'Provider authority 用 ${applicationId}.shizuku');
assert(first.includes('android:permission="android.permission.INTERACT_ACROSS_USERS_FULL"'), 'Provider 带 Shizuku 要求的权限');
assert(first.indexOf('ShizukuProvider') > first.indexOf('<application') && first.indexOf('ShizukuProvider') < first.indexOf('</application>'), 'ShizukuProvider 位于 application 内部');
assert((gradle1.match(/dev\.rikka\.shizuku:api:13\.1\.5/g) || []).length === 1, 'build.gradle 添加了 Shizuku API 依赖');
assert((gradle1.match(/dev\.rikka\.shizuku:provider:13\.1\.5/g) || []).length === 1, 'build.gradle 添加了 Shizuku Provider 依赖');
assert(/dependencies\s*\{[\s\S]*dev\.rikka\.shizuku:api/.test(gradle1), 'Shizuku 依赖在 dependencies 块内');
assert(existsSync(pluginPath) && readFileSync(pluginPath, 'utf8').includes('@CapacitorPlugin(name = "ShizukuBridge")'), '复制了 ShizukuBridge 原生插件');
assert(readFileSync(pluginPath, 'utf8').startsWith('package com.lanpiben.memo;'), '原生插件包名与 appId 一致');
assert(readFileSync(pluginPath, 'utf8').includes('IShizukuService.Stub.asInterface') && readFileSync(pluginPath, 'utf8').includes('service.newProcess('), '原生插件通过公开 AIDL 接口（IShizukuService.newProcess）创建进程');
assert(!/(=\s*|return\s+)Shizuku\.newProcess\s*\(/.test(readFileSync(pluginPath, 'utf8')), '原生插件不再调用 private 的 Shizuku.newProcess（13.1.5 编译不过）');
assert(activity1.includes('registerPlugin(ShizukuBridgePlugin.class);') && activity1.includes('public void onCreate('), 'MainActivity 里注册了 ShizukuBridgePlugin');
assert(activity1.indexOf('registerPlugin(ShizukuBridgePlugin.class);') < activity1.indexOf('super.onCreate(savedInstanceState);'), 'registerPlugin 在 super.onCreate 之前调用');
assert(/^\s*minSdkVersion\s*=\s*24\s*$/m.test(variables1), 'variables.gradle 的 minSdkVersion 提到 24（Shizuku 13.1.5 要求至少 24）');
assert(!/minSdkVersion\s*=\s*23\b/.test(variables1), 'variables.gradle 里不再有 minSdkVersion 23');
assert(variables1.includes("compileSdkVersion = 35") && variables1.includes("targetSdkVersion = 35"), 'variables.gradle 其余配置保持不变');

// Stellar（Shizuku 分支）
assert((first.match(/<package android:name="roro\.stellar\.manager" \/>/g) || []).length === 1, '添加了 Stellar 的 <queries> 包声明');
assert((first.match(/<queries>/g) || []).length === 1, '只生成一个 <queries> 块');
const queriesBlock = first.slice(first.indexOf('<queries>'), first.indexOf('</queries>'));
assert(queriesBlock.includes('moe.shizuku.privileged.api') && queriesBlock.includes('roro.stellar.manager'), '<queries> 里同时有 Shizuku 和 Stellar 包名');
assert(queriesBlock.includes('com.iqoo.escalate') && queriesBlock.includes('me.weishu.kernelsu'), '<queries> 里有 iQOO 提权工具和 KernelSU 包名（提权面板要按包名检测）');
assert((first.match(/<package android:name=/g) || []).length === 5, '<queries> 里正好五个包声明（Shizuku、Stellar、Ghostlock、iQOO 提权工具、KernelSU）');
assert(first.includes('android:name="roro.stellar.StellarProvider"'), '添加了 StellarProvider');
assert(first.includes('android:authorities="${applicationId}.stellar"'), 'StellarProvider authority 用 ${applicationId}.stellar');
assert((first.match(/android:name="roro\.stellar\.StellarProvider"[\s\S]*?\/>/g) || []).length === 1, 'StellarProvider 只出现一次');
const stellarProviderTag = first.slice(first.indexOf('roro.stellar.StellarProvider'), first.indexOf('/>', first.indexOf('roro.stellar.StellarProvider')));
assert(stellarProviderTag.includes('android:multiprocess="false"') && stellarProviderTag.includes('android:exported="true"') && stellarProviderTag.includes('android:enabled="true"'), 'StellarProvider 要求 multiprocess=false、exported=true（StellarProvider 启动时会检查）');
assert(stellarProviderTag.includes('android:permission="android.permission.INTERACT_ACROSS_USERS_FULL"'), 'StellarProvider 带权限声明');
assert(first.indexOf('StellarProvider') > first.indexOf('<application') && first.indexOf('StellarProvider') < first.indexOf('</application>'), 'StellarProvider 位于 application 内部');
assert(first.includes('android:name="roro.stellar.permissions"') && first.includes('android:value="stellar"'), '添加了 meta-data roro.stellar.permissions=stellar');
assert((first.match(/roro\.stellar\.permissions/g) || []).length === 1, 'meta-data roro.stellar.permissions 只出现一次');
assert(first.indexOf('roro.stellar.permissions') > first.indexOf('<application') && first.indexOf('roro.stellar.permissions') < first.indexOf('</application>'), 'meta-data 位于 application 内部');
assert(first.includes('rikka.shizuku.ShizukuProvider') && first.includes('${applicationId}.shizuku'), '同时保留 ShizukuProvider（原版 Shizuku 设备走这里）');

// 依赖与仓库
assert((gradle1.match(/com\.github\.roro2239:Stellar-API:e22b3a0c76305c57a36696b069938d3c356a290b/g) || []).length === 1, 'build.gradle 添加了固定 commit 的 Stellar-API 依赖');
assert(/dependencies\s*\{[\s\S]*com\.github\.roro2239:Stellar-API/.test(gradle1), 'Stellar-API 依赖在 dependencies 块内');
assert(/Stellar-API[\s\S]*?exclude group: 'androidx\.core', module: 'core-ktx'/.test(gradle1), 'Stellar-API 排除了不兼容的 core-ktx 1.17+（要求 compileSdk 36 / AGP 8.9.1）');
assert((gradle1.match(/implementation "androidx\.core:core-ktx:1\.15\.0"/g) || []).length === 1, '补上与模板匹配的 core-ktx 1.15.0（StellarProvider 的 toUri 需要）');
assert(/dependencies\s*\{[\s\S]*androidx\.core:core-ktx:1\.15\.0/.test(gradle1), 'core-ktx 依赖在 dependencies 块内');
assert((gradle1.match(/https:\/\/jitpack\.io/g) || []).length === 1 && /repositories\s*\{[\s\S]*https:\/\/jitpack\.io[\s\S]*\}/.test(gradle1), 'app/build.gradle 添加了 JitPack 仓库');
assert(rootGradle1.includes("https://jitpack.io"), '根 build.gradle 添加了 JitPack 仓库');
assert(/allprojects\s*\{[\s\S]*repositories\s*\{[\s\S]*https:\/\/jitpack\.io/.test(rootGradle1.slice(rootGradle1.indexOf('由 scripts/patch-android.mjs 添加'))), '根 build.gradle 的 JitPack 在 allprojects 里（否则子模块看不到）');
assert((rootGradle1.match(/google\(\)/g) || []).length === 2 && (rootGradle1.match(/mavenCentral\(\)/g) || []).length === 2, '根 build.gradle 原有的 google() / mavenCentral() 保持不变');
const pkgVer = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
assert(gradle1.includes(`versionName "${pkgVer}"`), 'app/build.gradle 的 versionName 与 package.json 版本一致');
const [vmaj, vmin, vpat] = pkgVer.split('.').map(Number);
assert(new RegExp(`versionCode ${vmaj * 10000 + vmin * 100 + vpat}\\b`).test(gradle1), 'app/build.gradle 的 versionCode 按版本号算出');
assert(/defaultConfig\s*\{[\s\S]*versionCode \d+[\s\S]*versionName "[^"]+"/.test(gradle1), '版本号仍在 defaultConfig 块内');
const pluginSrc1 = readFileSync(pluginPath, 'utf8');
assert(pluginSrc1.includes('import roro.stellar.Stellar;') && pluginSrc1.includes('Stellar.INSTANCE.newProcess('), '原生插件通过 Stellar.INSTANCE.newProcess 启动 Stellar 进程');
assert(pluginSrc1.includes('Stellar.INSTANCE.requestPermission(STELLAR_PERMISSION, PERMISSION_REQUEST_CODE)'), '原生插件支持申请 Stellar 授权');
assert(pluginSrc1.includes('new ProcessBuilder("su", "-c", "sh -s")'), '原生插件支持 Root（su -c "sh -s" + 标准输入脚本）');
assert(pluginSrc1.includes('"sh", "-s"'), '原生插件以 sh -s 从标准输入执行脚本');
assert(pluginSrc1.includes('"__LBP_UID__"'), 'Root 方式用 uid 标记确认真的拿到了 uid 0');
assert(pluginSrc1.includes('public void openWebUi(PluginCall call)') && pluginSrc1.includes('@PluginMethod'), '原生插件注册了 openWebUi 方法（@PluginMethod）');
assert(pluginSrc1.includes('new Intent(getContext(), KsuWebUiActivity.class)') && pluginSrc1.includes('EXTRA_MODULE_ID'), 'openWebUi 通过 KsuWebUiActivity 打开模块 WebUI');
assert(pluginSrc1.includes('static JSObject runSuScript(String script, int timeoutMs)') && pluginSrc1.includes('new ProcessBuilder("su", "-c", "sh -s")'), 'runSuScript 以包级可见供 KsuWebUiActivity 复用（su -c "sh -s"）');

// KSU 模块 WebUI（KsuWebUiActivity）
assert((first.match(/android:name="\.KsuWebUiActivity"/g) || []).length === 1, '清单里只注册了一个 KsuWebUiActivity');
const ksuActivityIdx = first.indexOf('.KsuWebUiActivity');
assert(ksuActivityIdx > first.indexOf('<application') && ksuActivityIdx < first.indexOf('</application>'), 'KsuWebUiActivity 位于 application 内部');
const ksuActivityTag = first.slice(first.lastIndexOf('<activity', ksuActivityIdx), first.indexOf('/>', ksuActivityIdx) + 2);
assert(ksuActivityTag.includes('android:exported="false"'), 'KsuWebUiActivity 设为 exported=false（只允许应用内部启动）');
assert(ksuActivityTag.includes('android:theme="@style/AppTheme.NoActionBar"'), 'KsuWebUiActivity 使用 AppTheme.NoActionBar 主题');
assert(ksuActivityTag.includes('android:windowSoftInputMode="adjustResize"'), 'KsuWebUiActivity 软键盘使用 adjustResize（模块网页里的输入框不被遮挡）');
assert(/android:configChanges="[^"]*orientation[^"]*screenSize[^"]*"/.test(ksuActivityTag), 'KsuWebUiActivity 声明 configChanges，旋转屏幕不重建页面');
assert((first.match(/android:name="\.MainActivity"/g) || []).length === 1 && (first.match(/<activity\b/g) || []).length === 2, '只新增了一个 <activity> 节点（原来的 MainActivity 保留且唯一）');
const ksuPath = join(javaDir, 'KsuWebUiActivity.java');
const ksuSrc1 = existsSync(ksuPath) ? readFileSync(ksuPath, 'utf8') : '';
assert(ksuSrc1.startsWith('package com.lanpiben.memo;'), '复制了 KsuWebUiActivity.java，包名与 appId 一致');
assert(ksuSrc1.includes('public class KsuWebUiActivity extends Activity'), 'KsuWebUiActivity 继承 Activity');
assert(ksuSrc1.includes('addJavascriptInterface(new KsuBridge(), "ksu")'), 'KsuWebUiActivity 注入名为 ksu 的 JS 接口');
assert(ksuSrc1.includes('import com.getcapacitor.JSObject;') && ksuSrc1.includes('ShizukuBridgePlugin.runSuScript('), 'KsuWebUiActivity 复用同包的 ShizukuBridgePlugin.runSuScript');
assert(ksuSrc1.includes('https://mui.kernelsu.org/index.html') && ksuSrc1.includes('shouldInterceptRequest'), 'WebUI 加载 https://mui.kernelsu.org/index.html，并把该域名映射到缓存的 webroot 副本');
assert(ksuSrc1.includes('getCanonicalPath()') && ksuSrc1.includes('startsWith(rootPath + File.separator)'), '本地资源映射用 canonical path 防目录穿越');
assert(ksuSrc1.includes('public void exec(') && ksuSrc1.includes('public void spawn(') && ksuSrc1.includes('public String moduleInfo()') && ksuSrc1.includes('public void toast('), 'KsuBridge 提供 exec / spawn / moduleInfo / toast 等接口');
assert(ksuSrc1.includes('EXTRA_MODULE_ID') && ksuSrc1.includes('FILE_CHOOSER_REQUEST') && ksuSrc1.includes('onShowFileChooser'), 'KsuWebUiActivity 支持模块信息参数和网页文件选择');
assert(ksuSrc1.includes('[A-Za-z0-9_][A-Za-z0-9._-]{0,127}'), 'KsuWebUiActivity 再次校验模块 ID');

// 提权面板内置应用（Ghostlock / iQOO 提权工具 / KernelSU）：权限、包可见性、FileProvider、路径 XML、assets 安装包
assert((first.match(/android\.permission\.REQUEST_INSTALL_PACKAGES/g) || []).length === 1, '插入了一次 REQUEST_INSTALL_PACKAGES 权限（调起系统安装器）');
assert(first.indexOf('REQUEST_INSTALL_PACKAGES') > first.indexOf('</application>'), 'REQUEST_INSTALL_PACKAGES 位于 manifest 层级');
const queriesAll = first.slice(first.indexOf('<queries>'), first.indexOf('</queries>'));
for (const [pkg, name] of [['dev.pd2118.ghostlock', 'Ghostlock'], ['com.iqoo.escalate', 'iQOO 提权工具'], ['me.weishu.kernelsu', 'KernelSU']]) {
  assert(queriesAll.includes(`<package android:name="${pkg}" />`), `<queries> 声明了 ${name} 的包名 ${pkg}（Android 11+ 才能查到是否已安装）`);
  assert((first.match(new RegExp(`<package android:name="${pkg.replace(/\./g, '\\.')}" \\/>`, 'g')) || []).length === 1, `${name} 的 <queries> 声明只出现一次`);
}
assert((first.match(/android:name="androidx\.core\.content\.FileProvider"/g) || []).length === 1, '清单里只注册了一个 FileProvider');
const fpIdx = first.indexOf('androidx.core.content.FileProvider');
assert(fpIdx > first.indexOf('<application') && fpIdx < first.indexOf('</application>'), 'FileProvider 位于 application 内部');
const fpTag = first.slice(first.lastIndexOf('<provider', fpIdx), first.indexOf('</provider>', fpIdx) + '</provider>'.length);
assert(fpTag.includes('android:authorities="${applicationId}.fileprovider"'), 'FileProvider authority 用 ${applicationId}.fileprovider');
assert(fpTag.includes('android:exported="false"'), 'FileProvider 设为 exported=false');
assert(fpTag.includes('android:grantUriPermissions="true"'), 'FileProvider 允许临时授予 URI 读取权限');
assert(fpTag.includes('android:name="android.support.FILE_PROVIDER_PATHS"') && fpTag.includes('android:resource="@xml/lbp_file_paths"'), 'FileProvider 的路径配置指向 @xml/lbp_file_paths');
const filePathsPath = join(target, 'res', 'xml', 'lbp_file_paths.xml');
const filePaths1 = existsSync(filePathsPath) ? readFileSync(filePathsPath, 'utf8') : '';
assert(filePaths1.includes('<cache-path name="apps" path="apps/" />'), '写入了 res/xml/lbp_file_paths.xml，只共享 cacheDir/apps/');
assert(!/external-path|external-files-path|external-cache-path|files-path|root-path/.test(filePaths1), 'FileProvider 不暴露外部存储或整个内部目录');
const builtinApks = ['ghostlock.apk', 'iqoo-tool.apk', 'kernelsu.apk'];
for (const file of builtinApks) {
  const srcPath = join(ROOT, 'android-native', file);
  const assetPath = join(target, 'assets', file);
  assert(existsSync(srcPath) && existsSync(assetPath), `android-native/${file} 已复制到 assets/${file}`);
  assert(readFileSync(assetPath).equals(readFileSync(srcPath)), `assets/${file} 与 android-native/${file} 逐字节一致`);
}
assert((first.match(/<package android:name=/g) || []).length === 5, '补丁后清单里正好 5 个 <queries> 包声明（不会重复复制出额外的）');
assert(pluginSrc1.includes('GHOSTLOCK_PACKAGE = "dev.pd2118.ghostlock"'), '原生插件的 Ghostlock 包名正确');
assert(pluginSrc1.includes('new BuiltinApp("ghostlock", "Ghostlock", GHOSTLOCK_PACKAGE, "ghostlock.apk")')
  && pluginSrc1.includes('new BuiltinApp("iqoo", "iQOO 提权工具", "com.iqoo.escalate", "iqoo-tool.apk")')
  && pluginSrc1.includes('new BuiltinApp("kernelsu", "KernelSU", "me.weishu.kernelsu", "kernelsu.apk")'), '原生插件的内置应用表：Ghostlock / iQOO 提权工具 / KernelSU 的包名和 assets 文件名正确');
assert(pluginSrc1.includes('new BuiltinApp("shizuku", "Shizuku", "moe.shizuku.privileged.api", null)')
  && pluginSrc1.includes('new BuiltinApp("stellar", "Stellar", "roro.stellar.manager", null)'), '原生插件里 Shizuku / Stellar 只检测、没有内置安装包（asset 为 null）');
for (const m of ['appStatus', 'checkApps', 'installApp', 'openApp', 'ghostlockStatus', 'installGhostlock', 'openGhostlock']) {
  assert(pluginSrc1.includes(`public void ${m}(PluginCall call)`), `原生插件注册了 ${m} 方法`);
}
assert((pluginSrc1.match(/@PluginMethod/g) || []).length === 11, '原生插件一共 11 个 @PluginMethod 方法（status / requestPermission / run / openWebUi + appStatus / checkApps / installApp / openApp + 3 个兼容旧版网页端的 Ghostlock 方法）');
assert(pluginSrc1.includes('FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk)'), '原生插件用与 appId 对应的 authority 生成 FileProvider URI（不写死包名）');
assert(pluginSrc1.includes('application/vnd.android.package-archive') && pluginSrc1.includes('Intent.ACTION_VIEW') && pluginSrc1.includes('FLAG_GRANT_READ_URI_PERMISSION'), '安装时用 ACTION_VIEW + APK MIME + 临时读取授权调起系统安装器');
assert(pluginSrc1.includes('ClipData.newRawUri('), '安装 Intent 在 ClipData 里也带上 URI（兼容只从 ClipData 取授权的安装器）');
assert(pluginSrc1.includes('new File(ctx.getCacheDir(), APPS_DIR)') && pluginSrc1.includes('ctx.getAssets().open(app.asset)'), '安装时从 assets 解到 cacheDir/apps/');
assert(pluginSrc1.includes('Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES') && pluginSrc1.includes('canRequestPackageInstalls()'), '没有“安装未知应用”权限时打开系统设置页，并查询 canRequestPackageInstalls');
assert(pluginSrc1.includes('getLaunchIntentForPackage(app.packageName)'), '打开应用用 getLaunchIntentForPackage（包名来自内置应用表 / 白名单）');
assert(pluginSrc1.includes('if (!isValidPackageName(pkg))') && pluginSrc1.includes('if (list.length() > 20)'), 'checkApps / appStatus 校验包名格式，checkApps 限制一次最多 20 个包名');
assert(!pluginSrc1.includes('com.lanpiben.memo.fileprovider'), '原生插件里没有写死 authority 包名');

// 换成非默认 appId：两个原生文件的 package 都要跟着改写
{
  const work2 = mkdtempSync(join(tmpdir(), 'lbp-patch-'));
  try {
    const target2 = join(work2, 'android', 'app', 'src', 'main');
    const javaDir2 = join(target2, 'java', 'com', 'example', 'demo');
    mkdirSync(javaDir2, { recursive: true });
    writeFileSync(join(target2, 'AndroidManifest.xml'), SAMPLE);
    cpSync(join(work, 'android', 'app', 'build.gradle'), join(work2, 'android', 'app', 'build.gradle'));
    cpSync(join(work, 'android', 'build.gradle'), join(work2, 'android', 'build.gradle'));
    cpSync(join(work, 'android', 'variables.gradle'), join(work2, 'android', 'variables.gradle'));
    writeFileSync(join(javaDir2, 'MainActivity.java'), 'package com.example.demo;\n\nimport com.getcapacitor.BridgeActivity;\n\npublic class MainActivity extends BridgeActivity {}\n');
    writeFileSync(join(work2, 'capacitor.config.json'), JSON.stringify({ appId: 'com.example.demo', appName: 'Demo' }));
    writeFileSync(join(work2, 'package.json'), JSON.stringify({ version: '9.9.9' }));
    mkdirSync(join(work2, 'scripts'), { recursive: true });
    writeFileSync(join(work2, 'scripts', 'patch-android.mjs'), readFileSync(join(ROOT, 'scripts', 'patch-android.mjs')));
    cpSync(join(ROOT, 'android-native'), join(work2, 'android-native'), { recursive: true });
    execFileSync(process.execPath, [join(work2, 'scripts', 'patch-android.mjs')], { encoding: 'utf8' });
    const p2 = readFileSync(join(javaDir2, 'ShizukuBridgePlugin.java'), 'utf8');
    const k2 = readFileSync(join(javaDir2, 'KsuWebUiActivity.java'), 'utf8');
    assert(p2.startsWith('package com.example.demo;') && k2.startsWith('package com.example.demo;'), '换 appId 时两个原生 Java 文件的 package 都会改写');
    assert(!p2.includes('package com.lanpiben.memo;') && !k2.includes('package com.lanpiben.memo;'), '换 appId 后两个原生文件里不残留旧包名');
    const g2 = readFileSync(join(work2, 'android', 'app', 'build.gradle'), 'utf8');
    assert(g2.includes('versionName "9.9.9"') && /versionCode 90909\b/.test(g2), '另一个版本号也能正确写入 versionName / versionCode');
    const m2 = readFileSync(join(target2, 'AndroidManifest.xml'), 'utf8');
    assert(m2.includes('android:authorities="${applicationId}.fileprovider"'), '换 appId 时 FileProvider authority 仍用 ${applicationId}.fileprovider（不写死包名）');
    assert(existsSync(join(target2, 'res', 'xml', 'lbp_file_paths.xml')), '换 appId 时也会写 res/xml/lbp_file_paths.xml');
    for (const file of builtinApks) {
      const a2 = join(target2, 'assets', file);
      assert(existsSync(a2) && readFileSync(a2).equals(readFileSync(join(ROOT, 'android-native', file))), `换 appId 时 assets/${file} 同样逐字节一致`);
    }
  } finally {
    rmSync(work2, { recursive: true, force: true });
  }
}

console.log(run().trim());
const second = readFileSync(join(target, 'AndroidManifest.xml'), 'utf8');
const gradle2 = readFileSync(join(work, 'android', 'app', 'build.gradle'), 'utf8');
const rootGradle2 = readFileSync(join(work, 'android', 'build.gradle'), 'utf8');
const activity2 = readFileSync(join(javaDir, 'MainActivity.java'), 'utf8');
const variables2 = readFileSync(join(work, 'android', 'variables.gradle'), 'utf8');
assert(second === first, '重复执行不会产生重复节点（清单）');
assert(gradle2 === gradle1, '重复执行不会重复添加 gradle 依赖');
assert(rootGradle2 === rootGradle1, '重复执行不会重复添加 JitPack 仓库');
assert(activity2 === activity1, '重复执行不会重复注册插件');
assert(variables2 === variables1, '重复执行不会重复改 minSdkVersion');

// 已经手动提高到 26 的工程：不能被降回 24
writeFileSync(join(work, 'android', 'variables.gradle'), 'ext {\n    minSdkVersion = 26\n}\n');
run();
assert(/minSdkVersion\s*=\s*26\b/.test(readFileSync(join(work, 'android', 'variables.gradle'), 'utf8')), 'minSdkVersion 已经高于 24 时保持不变');

// 清单里已经有 <queries>（只有 Shizuku）时：只在里面补其余 4 个包声明，不新建第二个 <queries>
writeFileSync(join(target, 'AndroidManifest.xml'), SAMPLE.replace(
  '<application',
  '<queries>\n        <package android:name="moe.shizuku.privileged.api" />\n    </queries>\n\n    <application',
));
run();
const third = readFileSync(join(target, 'AndroidManifest.xml'), 'utf8');
assert((third.match(/<queries>/g) || []).length === 1 && (third.match(/<\/queries>/g) || []).length === 1, '已有 <queries> 时不会重复生成');
const queries3 = third.slice(third.indexOf('<queries>'), third.indexOf('</queries>'));
assert(['moe.shizuku.privileged.api', 'roro.stellar.manager', 'dev.pd2118.ghostlock', 'com.iqoo.escalate', 'me.weishu.kernelsu'].every((pkg) => queries3.includes(`<package android:name="${pkg}" />`)), '已有 <queries> 时补上了 Stellar、Ghostlock、iQOO 提权工具、KernelSU 的包声明');
assert((third.match(/<package android:name=/g) || []).length === 5, '已有 <queries> 时五个包各一次');
assert(first.includes('ShizukuProvider') && third.includes('ShizukuProvider') && third.includes('StellarProvider'), '已有 <queries> 时两个 Provider 都保留');

rmSync(work, { recursive: true, force: true });
console.log(process.exitCode ? '\n权限补丁测试失败' : '\n权限补丁测试全部通过');
