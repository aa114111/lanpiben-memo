package com.lanpiben.memo;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.ParcelFileDescriptor;
import android.os.RemoteException;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import moe.shizuku.server.IRemoteProcess;
import moe.shizuku.server.IShizukuService;
import rikka.shizuku.Shizuku;
import roro.stellar.Stellar;

/**
 * 蓝皮本的原生桥接插件：把网页端 js/shell.js 的调用转给三种特权执行方式之一：
 *   1. Stellar（roro.stellar.manager，Shizuku 的分支，服务可能以 root 或 shell 身份运行）
 *   2. Shizuku（moe.shizuku.privileged.api，shell 身份，uid 2000）
 *   3. Root（直接调用设备上的 su，例如 Magisk / KernelSU / APatch）
 *
 * 由 scripts/patch-android.mjs 复制到 android/app/src/main/java/com/lanpiben/memo/ 并在 MainActivity 里注册。
 * 需要 AndroidManifest 里的 rikka.shizuku.ShizukuProvider、roro.stellar.StellarProvider、
 * meta-data roro.stellar.permissions=stellar，以及 gradle 依赖 dev.rikka.shizuku:api / :provider
 * 和 com.github.roro2239:Stellar-API。
 *
 * 几个实现上的注意点：
 * - Shizuku 13.1.5 里 Shizuku.newProcess(...) 是 private 方法，不能直接调用；这里走公开 AIDL 接口
 *   （Shizuku.getBinder() → IShizukuService.newProcess），再用 RemoteProcess 包装成 java.lang.Process。
 * - 同一个 APK 同时声明了 .shizuku 和 .stellar 两个 Provider：Stellar 服务只会把 Binder 发给声明了
 *   Stellar 的应用（.stellar provider），原版 Shizuku 只会发给 .shizuku provider，两边互不干扰。
 * - Root 方式统一走 `su -c "sh -s"` 并从标准输入喂脚本：先在脚本开头打印一行 uid 标记
 *   （__LBP_UID__0），结束后从 stdout 里把这一行剥掉，用它确认确实拿到了 root（uid 0）。
 */
@CapacitorPlugin(name = "ShizukuBridge")
public class ShizukuBridgePlugin extends Plugin {
    private static final String SHIZUKU_PACKAGE = "moe.shizuku.privileged.api";
    private static final String STELLAR_PACKAGE = "roro.stellar.manager";
    private static final String STELLAR_PERMISSION = "stellar";
    // 提权面板里按包名检测的应用；asset 不为 null 的安装包原样打进 APK assets，安装时先解到 cacheDir/apps/
    private static final String GHOSTLOCK_PACKAGE = "dev.pd2118.ghostlock";
    private static final String APPS_DIR = "apps";
    private static final String INSTALL_PERMISSION_MESSAGE =
            "请先在打开的设置页里允许“蓝皮本”安装未知应用，返回后再点一次“安装”。";

    private static final class BuiltinApp {
        final String id;
        final String name;
        final String packageName;
        final String asset; // null 表示没有内置安装包（只检测 / 打开）
        BuiltinApp(String id, String name, String packageName, String asset) {
            this.id = id;
            this.name = name;
            this.packageName = packageName;
            this.asset = asset;
        }
    }

    private static final BuiltinApp[] BUILTIN_APPS = {
            new BuiltinApp("ghostlock", "Ghostlock", GHOSTLOCK_PACKAGE, "ghostlock.apk"),
            new BuiltinApp("iqoo", "iQOO 提权工具", "com.iqoo.escalate", "iqoo-tool.apk"),
            new BuiltinApp("kernelsu", "KernelSU", "me.weishu.kernelsu", "kernelsu.apk"),
            new BuiltinApp("shizuku", "Shizuku", "moe.shizuku.privileged.api", null),
            new BuiltinApp("stellar", "Stellar", "roro.stellar.manager", null),
    };
    private static final int PERMISSION_REQUEST_CODE = 4711;
    private static final long PERMISSION_TIMEOUT_MS = 120000;
    private static final int DEFAULT_TIMEOUT_MS = 15000;
    private static final int MAX_TIMEOUT_MS = 60000;
    private static final int MAX_OUTPUT_BYTES = 256 * 1024;
    private static final int MAX_SCRIPT_BYTES = 64 * 1024;
    private static final int MAX_COMMAND_CHARS = 500;
    private static final String UID_MARKER = "__LBP_UID__";

    /** 常见 su 路径：只用来探测设备有没有 su（File.exists，不执行 su，因此不会弹授权框） */
    private static final String[] SU_PATHS = {
            "/system/bin/su",
            "/system/xbin/su",
            "/sbin/su",
            "/su/bin/su",
            "/system/sbin/su",
            "/vendor/bin/su",
            "/data/adb/ksu/bin/su",
            "/data/adb/magisk/su",
            "/data/adb/ap/bin/su",
    };

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final Object permissionLock = new Object();
    private PluginCall pendingPermissionCall;
    private volatile boolean rootVerified = false;

    private final Shizuku.OnRequestPermissionResultListener shizukuPermissionListener = (requestCode, grantResult) -> {
        if (requestCode != PERMISSION_REQUEST_CODE) return;
        resolvePendingPermission("shizuku", grantResult == PackageManager.PERMISSION_GRANTED);
    };

    private final Stellar.OnRequestPermissionResultListener stellarPermissionListener = (requestCode, allowed, onetime) -> {
        if (requestCode != PERMISSION_REQUEST_CODE) return;
        resolvePendingPermission("stellar", allowed);
    };

    private void resolvePendingPermission(String provider, boolean granted) {
        PluginCall call;
        synchronized (permissionLock) {
            call = pendingPermissionCall;
            pendingPermissionCall = null;
        }
        if (call == null) return;
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        ret.put("provider", provider);
        call.resolve(ret);
    }

    @Override
    public void load() {
        try {
            Shizuku.addRequestPermissionResultListener(shizukuPermissionListener);
        } catch (Throwable ignored) { /* Shizuku API 没加载出来也不影响其它方式 */ }
        try {
            Stellar.INSTANCE.addRequestPermissionResultListener(stellarPermissionListener);
        } catch (Throwable ignored) { /* 没装 Stellar 也没关系，申请授权时会再判断 */ }
    }

    @Override
    protected void handleOnDestroy() {
        try {
            Shizuku.removeRequestPermissionResultListener(shizukuPermissionListener);
        } catch (Throwable ignored) { /* 忽略 */ }
        try {
            Stellar.INSTANCE.removeRequestPermissionResultListener(stellarPermissionListener);
        } catch (Throwable ignored) { /* 忽略 */ }
        PluginCall call;
        synchronized (permissionLock) {
            call = pendingPermissionCall;
            pendingPermissionCall = null;
        }
        if (call != null) {
            JSObject ret = new JSObject();
            ret.put("granted", false);
            ret.put("provider", "");
            call.resolve(ret);
        }
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    /* ---------- 探测 ---------- */

    private static boolean isPackageInstalled(Context ctx, String pkg) {
        try {
            return ctx.getPackageManager().getPackageInfo(pkg, 0) != null;
        } catch (Throwable t) {
            return false;
        }
    }

    private static boolean stellarAlive() {
        try {
            return Stellar.INSTANCE.pingBinder();
        } catch (Throwable t) {
            return false;
        }
    }

    private static boolean shizukuAlive() {
        try {
            return Shizuku.pingBinder();
        } catch (Throwable t) {
            return false;
        }
    }

    private static boolean stellarGranted() {
        try {
            return stellarAlive() && Stellar.INSTANCE.checkSelfPermission(STELLAR_PERMISSION);
        } catch (Throwable t) {
            return false;
        }
    }

    private static boolean shizukuGranted() {
        try {
            return shizukuAlive() && Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable t) {
            return false;
        }
    }

    /** 探测单个服务：{ alive, granted, uid }（Stellar 的 uid 0 表示 root 模式，2000 表示 ADB/shell） */
    private static JSObject probeProvider(String provider) {
        boolean alive = false;
        boolean granted = false;
        int uid = -1;
        if ("stellar".equals(provider)) {
            alive = stellarAlive();
            if (alive) {
                try {
                    granted = Stellar.INSTANCE.checkSelfPermission(STELLAR_PERMISSION);
                } catch (Throwable ignored) { /* 视为未授权 */ }
                try {
                    uid = Stellar.INSTANCE.getUid();
                } catch (Throwable ignored) { /* 未知 */ }
            }
        } else {
            alive = shizukuAlive();
            if (alive) {
                try {
                    granted = Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED;
                } catch (Throwable ignored) { /* 视为未授权 */ }
                try {
                    uid = Shizuku.getUid();
                } catch (Throwable ignored) { /* 未知 */ }
            }
        }
        JSObject o = new JSObject();
        o.put("alive", alive);
        o.put("granted", granted);
        o.put("uid", uid);
        return o;
    }

    /** 选当前“活动”的服务：已授权的优先（Stellar 先），其次正在运行的（Stellar 先），最后才是已安装未运行的 */
    private static String pickActiveProvider(JSObject stellar, JSObject shizuku) {
        boolean sa = stellar.getBoolean("alive", false);
        boolean sha = shizuku.getBoolean("alive", false);
        boolean sg = stellar.getBoolean("granted", false);
        boolean shg = shizuku.getBoolean("granted", false);
        if (sa && sg) return "stellar";
        if (sha && shg) return "shizuku";
        if (sa) return "stellar";
        if (sha) return "shizuku";
        if (stellar.getBoolean("installed", false)) return "stellar";
        if (shizuku.getBoolean("installed", false)) return "shizuku";
        return "";
    }

    /** 找 su：先看常见路径，再用不调用 su 的方式问一下 PATH（command -v su） */
    private static String findSuPath() {
        for (String p : SU_PATHS) {
            try {
                if (new File(p).exists()) return p;
            } catch (Throwable ignored) { /* 忽略 */ }
        }
        Process proc = null;
        try {
            ProcessBuilder pb = new ProcessBuilder("sh", "-c", "command -v su 2>/dev/null || which su 2>/dev/null");
            pb.redirectErrorStream(true);
            proc = pb.start();
            final ByteArrayOutputStream buf = new ByteArrayOutputStream();
            final Process p = proc;
            Thread reader = new Thread(() -> drain(p.getInputStream(), buf));
            reader.setDaemon(true);
            reader.start();
            boolean finished = proc.waitFor(1500, TimeUnit.MILLISECONDS);
            if (!finished) {
                try { proc.destroy(); } catch (Throwable ignored) { /* 忽略 */ }
            }
            reader.join(200);
            String out = buf.toString("UTF-8").trim();
            if (out.isEmpty()) return null;
            String first = out.split("\\r?\\n")[0].trim();
            return first.startsWith("/") ? first : null;
        } catch (Throwable t) {
            return null;
        } finally {
            if (proc != null) {
                try { proc.destroy(); } catch (Throwable ignored) { /* 忽略 */ }
            }
        }
    }

    /* ---------- 插件方法 ---------- */

    /**
     * 返回：
     * {
     *   installed, binderAlive, granted, provider, uid, isRoot, suFound, rootVerified,
     *   stellar: { installed, alive, granted, uid },
     *   shizuku: { installed, alive, granted, uid }
     * }
     * 顶层字段描述“当前活动的服务”，旧版前端只认顶层字段也能工作。
     */
    @PluginMethod
    public void status(PluginCall call) {
        final Context ctx = getContext();
        executor.execute(() -> {
            try {
                JSObject stellar = probeProvider("stellar");
                JSObject shizuku = probeProvider("shizuku");
                stellar.put("installed", isPackageInstalled(ctx, STELLAR_PACKAGE));
                shizuku.put("installed", isPackageInstalled(ctx, SHIZUKU_PACKAGE));

                boolean suAvailable = findSuPath() != null;
                String active = pickActiveProvider(stellar, shizuku);
                JSObject chosen = "stellar".equals(active) ? stellar : "shizuku".equals(active) ? shizuku : null;
                boolean installed = chosen != null;
                boolean alive = chosen != null && chosen.getBoolean("alive", false);
                boolean granted = chosen != null && chosen.getBoolean("granted", false);
                Integer uidBox = chosen != null ? chosen.getInteger("uid", -1) : null;
                int uid = uidBox != null ? uidBox : -1;

                JSObject ret = new JSObject();
                ret.put("installed", installed);
                ret.put("binderAlive", alive);
                ret.put("granted", granted);
                ret.put("provider", active);
                ret.put("uid", uid);
                ret.put("isRoot", uid == 0);
                ret.put("suFound", suAvailable || rootVerified);
                ret.put("rootVerified", rootVerified);
                ret.put("stellar", stellar);
                ret.put("shizuku", shizuku);
                call.resolve(ret);
            } catch (Throwable t) {
                call.reject("检测运行环境失败：" + t.getMessage());
            }
        });
    }

    /**
     * 申请授权：优先 Stellar（正在运行且未授权），否则 Shizuku。
     * 已授权或都没运行时立即 resolve { granted, provider }；否则等用户在弹窗里点完再 resolve。
     */
    @PluginMethod
    public void requestPermission(PluginCall call) {
        executor.execute(() -> {
            boolean sAlive = stellarAlive();
            boolean sGranted = sAlive && stellarGranted();
            boolean zAlive = shizukuAlive();
            boolean zGranted = zAlive && shizukuGranted();

            JSObject ret = new JSObject();
            if (sGranted) {
                ret.put("granted", true);
                ret.put("provider", "stellar");
                call.resolve(ret);
                return;
            }
            if (zGranted) {
                ret.put("granted", true);
                ret.put("provider", "shizuku");
                call.resolve(ret);
                return;
            }
            String provider = sAlive ? "stellar" : (zAlive ? "shizuku" : "");
            if (provider.isEmpty()) {
                ret.put("granted", false);
                ret.put("provider", "");
                call.resolve(ret);
                return;
            }
            PluginCall previous;
            synchronized (permissionLock) {
                previous = pendingPermissionCall;
                pendingPermissionCall = call;
            }
            if (previous != null) {
                JSObject old = new JSObject();
                old.put("granted", false);
                old.put("provider", "");
                previous.resolve(old);
            }
            // 兜底：授权弹窗被系统吞掉、始终没有回调时，别让网页端一直卡在“执行中”
            Thread watchdog = new Thread(() -> {
                try {
                    Thread.sleep(PERMISSION_TIMEOUT_MS);
                } catch (InterruptedException ignored) {
                    return; // 已经拿到结果（或界面销毁）时会被中断
                }
                synchronized (permissionLock) {
                    if (pendingPermissionCall == call) pendingPermissionCall = null;
                    else return;
                }
                JSObject ret2 = new JSObject();
                ret2.put("granted", false);
                ret2.put("provider", "");
                call.resolve(ret2);
            }, "lbp-permission-watchdog");
            watchdog.setDaemon(true);
            watchdog.start();
            try {
                if ("stellar".equals(provider)) {
                    Stellar.INSTANCE.requestPermission(STELLAR_PERMISSION, PERMISSION_REQUEST_CODE);
                } else {
                    Shizuku.requestPermission(PERMISSION_REQUEST_CODE);
                }
            } catch (Throwable t) {
                synchronized (permissionLock) {
                    if (pendingPermissionCall == call) pendingPermissionCall = null;
                }
                call.reject("无法申请 " + ("stellar".equals(provider) ? "Stellar" : "Shizuku") + " 授权：" + t.getMessage());
            }
        });
    }

    /**
     * 执行命令或脚本。
     * 参数：{ command, script, name, mode: auto|root|stellar|shizuku, timeoutMs }
     * 返回：{ code, stdout, stderr, timedOut, via, uid }
     *   via ∈ stellar | shizuku | root；uid 是实际执行身份（root/stellar 能拿到，shizuku/非 root 为 -1）
     */
    @PluginMethod
    public void run(PluginCall call) {
        String commandRaw = call.getString("command", "");
        String scriptRaw = call.getString("script", "");
        String modeRaw = call.getString("mode", "auto");
        String mode = modeRaw == null ? "auto" : modeRaw.trim().toLowerCase();
        if (!"stellar".equals(mode) && !"shizuku".equals(mode) && !"root".equals(mode)) mode = "auto";

        final String command = commandRaw == null ? "" : commandRaw.trim();
        final String script = scriptRaw == null ? "" : scriptRaw;
        final boolean isScript = !script.trim().isEmpty();
        if (!isScript) {
            if (command.isEmpty()) {
                call.reject("命令不能为空");
                return;
            }
            if (command.length() > MAX_COMMAND_CHARS) {
                call.reject("命令太长（最多 " + MAX_COMMAND_CHARS + " 个字符）");
                return;
            }
        } else {
            if (script.length() > MAX_SCRIPT_BYTES * 2 || script.getBytes(StandardCharsets.UTF_8).length > MAX_SCRIPT_BYTES) {
                call.reject("脚本太大（最多 64 KB）");
                return;
            }
        }
        final String runMode = mode;
        final int requestedTimeout = call.getInt("timeoutMs", -1);

        executor.execute(() -> {
            try {
                String via;
                if ("stellar".equals(runMode)) {
                    if (!stellarAlive()) {
                        call.reject("Stellar 未运行或未安装，请先安装并启动 Stellar 服务");
                        return;
                    }
                    if (!stellarGranted()) {
                        call.reject("还没有获得 Stellar 授权，请先点“申请 Stellar 授权”");
                        return;
                    }
                    via = "stellar";
                } else if ("shizuku".equals(runMode)) {
                    if (!shizukuAlive()) {
                        call.reject("Shizuku 未运行或未安装，请先安装并启动 Shizuku 服务");
                        return;
                    }
                    if (!shizukuGranted()) {
                        call.reject("还没有获得 Shizuku 授权，请先点“申请 Shizuku 授权”");
                        return;
                    }
                    via = "shizuku";
                } else if ("root".equals(runMode)) {
                    via = "root";
                } else {
                    if (stellarGranted()) via = "stellar";
                    else if (shizukuGranted()) via = "shizuku";
                    else if (findSuPath() != null) via = "root";
                    else {
                        call.reject("没有可用的执行方式：请安装并启动 Stellar 或 Shizuku 并完成授权；如果用 Root，请确认手机已 root 且系统里有 su");
                        return;
                    }
                }

                // Root 第一次执行可能弹出 su 授权框，默认给 60 秒让用户点“允许”
                int timeout;
                if (requestedTimeout < 0) {
                    timeout = ("root".equals(via) && !rootVerified) ? MAX_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
                } else {
                    timeout = Math.max(1000, Math.min(requestedTimeout, MAX_TIMEOUT_MS));
                }

                boolean useRootMarker = "root".equals(via);
                String payload = isScript ? script : command + "\n";
                if (!payload.endsWith("\n")) payload += "\n";
                if (useRootMarker) payload = uidMarkerPrintf() + payload;

                Process process;
                String stdinText;
                try {
                    if ("stellar".equals(via)) {
                        String[] cmd = isScript ? new String[] { "sh", "-s" } : new String[] { "sh", "-c", command };
                        process = Stellar.INSTANCE.newProcess(cmd, null, null);
                        if (process == null) throw new IllegalStateException("Stellar 拒绝了创建进程的请求");
                        stdinText = isScript ? payload : null;
                    } else if ("shizuku".equals(via)) {
                        String[] cmd = isScript ? new String[] { "sh", "-s" } : new String[] { "sh", "-c", command };
                        process = newShizukuProcess(cmd);
                        stdinText = isScript ? payload : null;
                    } else {
                        ProcessBuilder pb = new ProcessBuilder("su", "-c", "sh -s");
                        process = pb.start();
                        stdinText = payload;
                    }
                } catch (IOException e) {
                    if ("root".equals(via)) {
                        call.reject("没有找到可用的 su（设备可能未 root，或没装 Magisk / KernelSU / APatch）：" + e.getMessage());
                    } else {
                        call.reject("执行失败：" + e.getMessage());
                    }
                    return;
                }

                JSObject ret = runProcess(process, stdinText, timeout);
                int uid = -1;
                if (useRootMarker) {
                    String stdout = ret.getString("stdout", "");
                    String stderr = ret.getString("stderr", "");
                    boolean timedOut = ret.getBoolean("timedOut", false);
                    // 标记是脚本的第一条命令打印的；逐个找“以标记开头”的行（连同换行一起去掉），
                    // 这样即使 su 自己先往 stdout 打了一行欢迎语也不会误判
                    int from = 0;
                    boolean found = false;
                    while (from <= stdout.length()) {
                        int nl = stdout.indexOf('\n', from);
                        String line = nl >= 0 ? stdout.substring(from, nl) : stdout.substring(from);
                        if (line.startsWith(UID_MARKER)) {
                            uid = parseIntOr(line.substring(UID_MARKER.length()).trim(), -1);
                            found = true;
                            stdout = stdout.substring(0, from) + (nl >= 0 ? stdout.substring(nl + 1) : "");
                            break;
                        }
                        if (nl < 0) break;
                        from = nl + 1;
                    }
                    if (found) ret.put("stdout", stdout);
                    if (uid == 0) {
                        rootVerified = true;
                    } else if (!timedOut) {
                        rootVerified = false;
                        if (stderr.trim().isEmpty()) {
                            stderr = "su 没有返回 root 身份（可能被拒绝授权，或设备的 root 不完整）";
                            ret.put("stderr", stderr);
                        }
                    } else if (stderr.trim().isEmpty()) {
                        stderr = "等待 su 授权超时：如果是第一次使用 Root，请在手机的 su 弹窗里点“允许”后重试";
                        ret.put("stderr", stderr);
                    }
                }
                ret.put("via", via);
                ret.put("uid", uid);
                call.resolve(ret);
            } catch (Throwable t) {
                call.reject("执行失败：" + t.getMessage());
            }
        });
    }

    /**
     * 打开 KSU 模块的 WebUI（KsuWebUiActivity）。页面文件和 ksu.* 接口都在那个 Activity 里处理。
     * 参数：{ moduleId, name, version, versionCode, author, description }
     */
    @PluginMethod
    public void openWebUi(PluginCall call) {
        String moduleId = call.getString("moduleId", "");
        if (moduleId == null || !moduleId.matches("[A-Za-z0-9_][A-Za-z0-9._-]{0,127}")) {
            call.reject("模块 ID 不合法");
            return;
        }
        String name = call.getString("name", moduleId);
        String version = call.getString("version", "");
        String versionCode = call.getString("versionCode", "");
        String author = call.getString("author", "");
        String description = call.getString("description", "");
        try {
            Intent intent = new Intent(getContext(), KsuWebUiActivity.class);
            intent.putExtra(KsuWebUiActivity.EXTRA_MODULE_ID, moduleId);
            intent.putExtra(KsuWebUiActivity.EXTRA_MODULE_NAME, clipText(name == null ? moduleId : name, 200));
            intent.putExtra(KsuWebUiActivity.EXTRA_MODULE_VERSION, clipText(version, 120));
            intent.putExtra(KsuWebUiActivity.EXTRA_MODULE_VERSION_CODE, clipText(versionCode, 40));
            intent.putExtra(KsuWebUiActivity.EXTRA_MODULE_AUTHOR, clipText(author, 160));
            intent.putExtra(KsuWebUiActivity.EXTRA_MODULE_DESCRIPTION, clipText(description, 1200));
            Activity activity = getActivity();
            if (activity != null) {
                activity.startActivity(intent);
            } else {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Throwable t) {
            call.reject("打开模块 WebUI 失败：" + t.getMessage());
        }
    }

    /* ---------- 提权面板：按包名检测 / 安装内置应用 / 打开应用 ---------- */

    private static BuiltinApp findBuiltinApp(String id) {
        if (id == null) return null;
        for (BuiltinApp app : BUILTIN_APPS) {
            if (app.id.equals(id)) return app;
        }
        return null;
    }

    private static BuiltinApp findBuiltinAppByPackage(String pkg) {
        if (pkg == null) return null;
        for (BuiltinApp app : BUILTIN_APPS) {
            if (app.packageName.equals(pkg)) return app;
        }
        return null;
    }

    /** 包名只允许字母、数字、下划线和点，长度 3～128（校验通过后才会传给 PackageManager） */
    private static boolean isValidPackageName(String pkg) {
        if (pkg == null) return false;
        int n = pkg.length();
        if (n < 3 || n > 128) return false;
        for (int i = 0; i < n; i++) {
            char c = pkg.charAt(i);
            boolean ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '.';
            if (!ok) return false;
        }
        return true;
    }

    /**
     * 查询一个包名是否已安装（不抛异常：没装就是 installed=false）。
     * 返回 { packageName, installed, versionName, versionCode, canInstall }，canInstall 表示蓝皮本是否已被允许“安装未知应用”。
     */
    private static JSObject buildAppStatus(Context ctx, String pkg) {
        JSObject ret = new JSObject();
        ret.put("packageName", pkg);
        ret.put("installed", false);
        ret.put("versionName", "");
        ret.put("versionCode", 0);
        ret.put("canInstall", canInstallPackages(ctx));
        try {
            PackageInfo info = ctx.getPackageManager().getPackageInfo(pkg, 0);
            if (info != null) {
                ret.put("installed", true);
                ret.put("versionName", info.versionName == null ? "" : info.versionName);
                long code = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? info.getLongVersionCode() : info.versionCode;
                ret.put("versionCode", code);
            }
        } catch (PackageManager.NameNotFoundException ignored) {
            // 没安装：保持 installed=false
        } catch (Throwable ignored) {
            // 个别系统对某些包名会抛别的异常，同样当作未安装
        }
        return ret;
    }

    /** 兼容旧版网页端：只查 Ghostlock */
    private static JSObject buildGhostlockStatus(Context ctx) {
        return buildAppStatus(ctx, GHOSTLOCK_PACKAGE);
    }

    /** 检测单个包名：appStatus({ packageName }) → { packageName, installed, versionName, versionCode, canInstall } */
    @PluginMethod
    public void appStatus(PluginCall call) {
        final Context ctx = getContext();
        final String pkg = call.getString("packageName", "");
        executor.execute(() -> {
            try {
                if (!isValidPackageName(pkg)) {
                    call.reject("包名不合法");
                    return;
                }
                call.resolve(buildAppStatus(ctx, pkg));
            } catch (Throwable t) {
                call.reject("查询应用信息失败：" + t.getMessage());
            }
        });
    }

    /** 一次自检多个包名：checkApps({ packages }) → { ok:true, results:[...] }（最多 20 个，不合法的包名跳过） */
    @PluginMethod
    public void checkApps(PluginCall call) {
        final Context ctx = getContext();
        executor.execute(() -> {
            try {
                JSArray list = call.getArray("packages");
                if (list == null) list = new JSArray();
                if (list.length() > 20) {
                    call.reject("一次最多检测 20 个包名");
                    return;
                }
                JSArray results = new JSArray();
                for (int i = 0; i < list.length(); i++) {
                    String pkg;
                    try {
                        pkg = list.getString(i);
                    } catch (Throwable t) {
                        pkg = null;
                    }
                    if (!isValidPackageName(pkg)) continue;
                    results.put(buildAppStatus(ctx, pkg));
                }
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("results", results);
                call.resolve(ret);
            } catch (Throwable t) {
                call.reject("自检失败：" + t.getMessage());
            }
        });
    }

    /** 兼容旧版网页端：检测内置 Ghostlock */
    @PluginMethod
    public void ghostlockStatus(PluginCall call) {
        final Context ctx = getContext();
        executor.execute(() -> {
            try {
                call.resolve(buildGhostlockStatus(ctx));
            } catch (Throwable t) {
                call.reject("查询应用信息失败：" + t.getMessage());
            }
        });
    }

    /**
     * 安装内置应用：installApp({ app })（app 为 ghostlock / iqoo / kernelsu）。
     * 把打进 APK assets 的安装包解到 cacheDir/apps/<文件>，再通过 FileProvider 把文件 URI 交给系统安装器（ACTION_VIEW）。
     * 没有 root 时不能静默安装，必须由用户在系统安装界面点“安装”确认。
     * 若蓝皮本还没有“安装未知应用”的权限，会先打开对应的系统设置页，并返回
     * { started:false, needsPermission:true, message }；调起成功返回 { started:true, app }。
     */
    @PluginMethod
    public void installApp(PluginCall call) {
        final BuiltinApp app = findBuiltinApp(call.getString("app", ""));
        if (app == null) {
            call.reject("未知的内置应用：" + call.getString("app", ""));
            return;
        }
        if (app.asset == null) {
            call.reject(app.name + " 没有内置安装包，请自行安装");
            return;
        }
        launchInstaller(getContext(), call, app);
    }

    /** 兼容旧版网页端：安装内置 Ghostlock */
    @PluginMethod
    public void installGhostlock(PluginCall call) {
        launchInstaller(getContext(), call, findBuiltinApp("ghostlock"));
    }

    private void launchInstaller(Context ctx, PluginCall call, final BuiltinApp app) {
        executor.execute(() -> {
            final boolean allowed = canInstallPackages(ctx);
            final File apk;
            if (allowed) {
                try {
                    apk = extractAssetApk(ctx, app);
                } catch (Throwable t) {
                    call.reject("解出内置安装包失败：" + t.getMessage());
                    return;
                }
            } else {
                apk = null;
            }
            final Activity activity = getActivity();
            final Runnable launch = () -> {
                try {
                    if (!allowed) {
                        String msg = INSTALL_PERMISSION_MESSAGE;
                        try {
                            Intent settings = new Intent(
                                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:" + ctx.getPackageName()));
                            startIntent(ctx, settings);
                        } catch (Throwable ignored) {
                            msg = "请先在系统设置里允许“蓝皮本”安装未知应用，返回后再点一次“安装”。";
                        }
                        JSObject ret = new JSObject();
                        ret.put("started", false);
                        ret.put("needsPermission", true);
                        ret.put("message", msg);
                        call.resolve(ret);
                        return;
                    }
                    // authority 与清单里的 ${applicationId}.fileprovider 保持一致，不写死包名
                    Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
                    Intent intent = new Intent(Intent.ACTION_VIEW);
                    intent.setDataAndType(uri, "application/vnd.android.package-archive");
                    // 有些系统安装器只从 ClipData 里取 URI 的读取权限
                    intent.setClipData(ClipData.newRawUri(app.asset, uri));
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startIntent(ctx, intent);
                    JSObject ret = new JSObject();
                    ret.put("started", true);
                    ret.put("app", app.id);
                    call.resolve(ret);
                } catch (ActivityNotFoundException e) {
                    call.reject("没有找到可用的系统安装器，无法安装" + app.name);
                } catch (Throwable t) {
                    call.reject("调起系统安装器失败：" + t.getMessage());
                }
            };
            if (activity != null) activity.runOnUiThread(launch);
            else launch.run();
        });
    }

    /**
     * 打开已安装的应用：openApp({ packageName })，只允许提权面板里列出的 5 个包名。
     * 返回 { installed:true, opened:true }；没安装（或已被停用）时返回
     * { installed:false, opened:false, message }，由网页端提示先安装。
     */
    @PluginMethod
    public void openApp(PluginCall call) {
        final BuiltinApp app = findBuiltinAppByPackage(call.getString("packageName", ""));
        if (app == null) {
            call.reject("只能打开提权面板里列出的应用");
            return;
        }
        launchApp(getContext(), call, app);
    }

    /** 兼容旧版网页端：打开 Ghostlock */
    @PluginMethod
    public void openGhostlock(PluginCall call) {
        launchApp(getContext(), call, findBuiltinApp("ghostlock"));
    }

    private void launchApp(Context ctx, PluginCall call, final BuiltinApp app) {
        executor.execute(() -> {
            final Intent launchIntent;
            try {
                launchIntent = ctx.getPackageManager().getLaunchIntentForPackage(app.packageName);
            } catch (Throwable t) {
                call.reject("查询应用信息失败：" + t.getMessage());
                return;
            }
            if (launchIntent == null) {
                JSObject ret = new JSObject();
                ret.put("installed", false);
                ret.put("opened", false);
                ret.put("message", "没有检测到 " + app.name + "（或它已被停用），请先点“安装”或“自检”。");
                call.resolve(ret);
                return;
            }
            final Activity activity = getActivity();
            final Runnable launch = () -> {
                try {
                    startIntent(ctx, launchIntent);
                    JSObject ret = new JSObject();
                    ret.put("installed", true);
                    ret.put("opened", true);
                    call.resolve(ret);
                } catch (ActivityNotFoundException e) {
                    call.reject("没有找到 " + app.name + " 的启动页面，可能安装不完整，请重新安装");
                } catch (Throwable t) {
                    call.reject("无法启动界面：" + t.getMessage());
                }
            };
            if (activity != null) activity.runOnUiThread(launch);
            else launch.run();
        });
    }

    /** 蓝皮本是否已被允许“安装未知应用”。Android 8 以下默认允许；查不到时交给系统安装器自己判断 */
    private static boolean canInstallPackages(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true;
        try {
            return ctx.getPackageManager().canRequestPackageInstalls();
        } catch (Throwable t) {
            return true;
        }
    }

    /** 把 assets 里的内置安装包解到 cacheDir/apps/<文件名>（先写 .tmp 再改名，避免留下半截文件） */
    private static File extractAssetApk(Context ctx, BuiltinApp app) throws IOException {
        File dir = new File(ctx.getCacheDir(), APPS_DIR);
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建缓存目录");
        File apk = new File(dir, app.asset);
        File tmp = new File(dir, app.asset + ".tmp");
        try (InputStream in = ctx.getAssets().open(app.asset);
             OutputStream out = new FileOutputStream(tmp)) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            out.flush();
        } catch (IOException e) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            throw new IOException("内置的 " + app.name + " 安装包缺失或无法读取（" + e.getMessage() + "）", e);
        }
        if (!tmp.renameTo(apk)) {
            // 个别文件系统不允许改名覆盖已有文件：删掉旧缓存再试一次
            //noinspection ResultOfMethodCallIgnored
            apk.delete();
            if (!tmp.renameTo(apk)) {
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
                throw new IOException("无法写入安装包缓存文件");
            }
        }
        return apk;
    }

    /** 调起系统界面：有前台 Activity 就直接启动（叠在当前任务上），否则用应用上下文并加 NEW_TASK */
    private void startIntent(Context ctx, Intent intent) {
        Activity activity = getActivity();
        if (activity != null && !activity.isFinishing() && !activity.isDestroyed()) {
            activity.startActivity(intent);
        } else {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
        }
    }

    private static String clipText(String s, int max) {
        if (s == null) return "";
        return s.length() > max ? s.substring(0, max) : s;
    }

    /* ---------- 进程执行 ---------- */

    /**
     * 用 su 执行一段 sh 脚本（脚本从标准输入喂给 `su -c "sh -s"`），不检查 uid 标记。
     * 给 KsuWebUiActivity 复制 webroot、执行模块 WebUI 里的 ksu.exec / ksu.spawn 用。
     */
    static JSObject runSuScript(String script, int timeoutMs) throws IOException, InterruptedException {
        Process proc = new ProcessBuilder("su", "-c", "sh -s").start();
        return runProcess(proc, script, timeoutMs);
    }

    /** 在 root shell 里打印 uid 标记的那一行（结果形如 __LBP_UID__0） */
    private static String uidMarkerPrintf() {
        return "printf '" + UID_MARKER + "%s\\n' \"$(id -u)\"\n";
    }

    private static int parseIntOr(String s, int fallback) {
        try {
            return Integer.parseInt(s.trim());
        } catch (Throwable t) {
            return fallback;
        }
    }

    /**
     * 启动读输出的线程 → 把 stdinText 写进标准输入并关闭（给子进程 EOF）→ 等结束（超时就 destroy）。
     * 返回 { code, stdout, stderr, timedOut }。
     */
    static JSObject runProcess(Process proc, String stdinText, int timeoutMs) throws InterruptedException {
        final ByteArrayOutputStream outBuf = new ByteArrayOutputStream();
        final ByteArrayOutputStream errBuf = new ByteArrayOutputStream();
        Thread outReader = new Thread(() -> drain(proc.getInputStream(), outBuf));
        Thread errReader = new Thread(() -> drain(proc.getErrorStream(), errBuf));
        outReader.setDaemon(true);
        errReader.setDaemon(true);
        outReader.start();
        errReader.start();

        // 写标准输入放到单独线程：su 在等用户点“允许”时还没开始读管道，
        // 脚本接近 64 KB 时同步写会卡在这里，既拖慢超时计时，也可能让界面一直卡在“执行中”。
        final OutputStream stdin = proc.getOutputStream();
        final byte[] stdinBytes = (stdinText != null && !stdinText.isEmpty())
                ? stdinText.getBytes(StandardCharsets.UTF_8) : null;
        Thread writer = new Thread(() -> {
            try {
                if (stdinBytes != null) {
                    stdin.write(stdinBytes);
                    stdin.flush();
                }
            } catch (IOException ignored) {
                // 例如 su 被拒绝后管道已关闭：不当作致命错误，后面看退出码和 uid 标记
            } finally {
                try { stdin.close(); } catch (IOException ignored) { /* 忽略 */ }
            }
        }, "lbp-stdin-writer");
        writer.setDaemon(true);
        writer.start();

        boolean finished = proc.waitFor(timeoutMs, TimeUnit.MILLISECONDS);
        if (!finished) {
            try { proc.destroy(); } catch (Throwable ignored) { /* 忽略 */ }
            try { proc.waitFor(1, TimeUnit.SECONDS); } catch (Throwable ignored) { /* 忽略 */ }
        }
        outReader.join(800);
        errReader.join(800);

        int code = -1;
        if (finished) {
            try {
                code = proc.exitValue();
            } catch (Throwable t) {
                code = -1;
            }
        }
        JSObject ret = new JSObject();
        ret.put("code", code);
        ret.put("stdout", new String(outBuf.toByteArray(), StandardCharsets.UTF_8));
        ret.put("stderr", new String(errBuf.toByteArray(), StandardCharsets.UTF_8));
        ret.put("timedOut", !finished);
        return ret;
    }

    /** 通过 Shizuku 的公开 AIDL 接口，以 shell 用户（uid 2000）启动进程。 */
    private static Process newShizukuProcess(String[] cmd) {
        IBinder binder = Shizuku.getBinder();
        if (binder == null) {
            throw new IllegalStateException("Shizuku 服务未连接");
        }
        IShizukuService service = IShizukuService.Stub.asInterface(binder);
        IRemoteProcess remote;
        try {
            remote = service.newProcess(cmd, null, null);
        } catch (RemoteException e) {
            throw new IllegalStateException("Shizuku 创建进程失败：" + e.getMessage());
        }
        if (remote == null) {
            throw new IllegalStateException("Shizuku 拒绝了创建进程的请求");
        }
        try {
            return new RemoteProcess(remote);
        } catch (RemoteException e) {
            throw new IllegalStateException("Shizuku 进程通道打开失败：" + e.getMessage());
        }
    }

    /** 把 Shizuku 的 IRemoteProcess 包装成标准 java.lang.Process（流用 AutoClose 管道，销毁时关闭）。 */
    private static final class RemoteProcess extends Process {
        private final IRemoteProcess remote;
        private final InputStream in;
        private final InputStream err;
        private final OutputStream out;

        RemoteProcess(IRemoteProcess remote) throws RemoteException {
            this.remote = remote;
            this.in = new ParcelFileDescriptor.AutoCloseInputStream(remote.getInputStream());
            this.err = new ParcelFileDescriptor.AutoCloseInputStream(remote.getErrorStream());
            this.out = new ParcelFileDescriptor.AutoCloseOutputStream(remote.getOutputStream());
        }

        @Override
        public OutputStream getOutputStream() {
            return out;
        }

        @Override
        public InputStream getInputStream() {
            return in;
        }

        @Override
        public InputStream getErrorStream() {
            return err;
        }

        @Override
        public int waitFor() throws InterruptedException {
            try {
                return remote.waitFor();
            } catch (RemoteException e) {
                throw new RuntimeException(e);
            }
        }

        @Override
        public int exitValue() {
            try {
                return remote.exitValue();
            } catch (RemoteException e) {
                throw new RuntimeException(e);
            }
        }

        @Override
        public void destroy() {
            try {
                remote.destroy();
            } catch (Throwable ignored) { /* 进程可能已结束 */ }
        }
    }

    private static void drain(InputStream in, ByteArrayOutputStream out) {
        byte[] buf = new byte[4096];
        try (InputStream s = in) {
            int n;
            while ((n = s.read(buf)) != -1) {
                int room = MAX_OUTPUT_BYTES - out.size();
                if (room <= 0) {
                    // 超过上限后继续读走输出，避免子进程因为管道写满而卡住
                    continue;
                }
                out.write(buf, 0, Math.min(n, room));
            }
        } catch (Throwable ignored) {
            // 进程被结束时流会抛异常，忽略即可
        }
    }
}
