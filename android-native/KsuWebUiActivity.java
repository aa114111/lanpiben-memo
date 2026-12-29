package com.lanpiben.memo;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import com.getcapacitor.JSObject;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * KSU 模块 WebUI 页面（参考 KsuWebUI / KernelSU 管理器的 WebUI 容器）。
 *
 * 流程：
 *   1. 用 su 把 /data/adb/modules/<id>/webroot 复制到应用私有缓存目录（模块目录普通应用读不了）；
 *   2. 在 WebView 里加载 https://mui.kernelsu.org/index.html，shouldInterceptRequest 把该域名下的请求
 *      映射到复制出来的本地文件，这样模块页面里以 / 开头的绝对路径、相对路径和 localStorage 都能正常工作；
 *   3. 注入名为 ksu 的 JS 接口，提供 exec / spawn / toast / fullScreen / moduleInfo / exit 等 KernelSU
 *      模块页面常用的方法（模块页面本来就能以 root 运行脚本，这里只暴露这些必要接口）。
 *
 * 由 scripts/patch-android.mjs 复制到 android/app/src/main/java/<appId>/ 并在 AndroidManifest 里注册，
 * 只允许应用内部通过 ShizukuBridge.openWebUi 启动（exported=false）。
 */
public class KsuWebUiActivity extends Activity {
    public static final String EXTRA_MODULE_ID = "moduleId";
    public static final String EXTRA_MODULE_NAME = "moduleName";
    public static final String EXTRA_MODULE_VERSION = "moduleVersion";
    public static final String EXTRA_MODULE_VERSION_CODE = "moduleVersionCode";
    public static final String EXTRA_MODULE_AUTHOR = "moduleAuthor";
    public static final String EXTRA_MODULE_DESCRIPTION = "moduleDescription";

    private static final String WEB_HOST = "mui.kernelsu.org";
    private static final String START_URL = "https://mui.kernelsu.org/index.html";
    private static final String CACHE_SUBDIR = "ksu-webui";
    private static final String OK_MARKER = "__LBP_KSU_OK__";
    private static final String ERR_MARKER = "__LBP_KSU_ERR__";
    private static final int FILE_CHOOSER_REQUEST = 4720;
    private static final int MAX_EXEC_OUTPUT = 256 * 1024;
    private static final int EXEC_TIMEOUT_SECONDS = 120;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newCachedThreadPool();

    private WebView webView;
    private TextView loadingView;
    private File webRoot;
    private String moduleId = "";
    private String moduleName = "";
    private JSONObject moduleInfoJson = new JSONObject();
    private android.webkit.ValueCallback<Uri[]> fileChooserCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent intent = getIntent();
        moduleId = intent == null ? null : intent.getStringExtra(EXTRA_MODULE_ID);
        if (moduleId == null || !moduleId.matches("[A-Za-z0-9_][A-Za-z0-9._-]{0,127}")) {
            Toast.makeText(this, "模块 ID 不合法", Toast.LENGTH_SHORT).show();
            finish();
            return;
        }
        moduleName = safeExtra(intent, EXTRA_MODULE_NAME, moduleId);
        if (moduleName.isEmpty()) moduleName = moduleId;
        setTitle(moduleName + " · 模块 WebUI");

        webView = new WebView(this);
        webView.setBackgroundColor(Color.WHITE);
        webView.setVisibility(View.INVISIBLE);

        FrameLayout container = new FrameLayout(this);
        container.setBackgroundColor(Color.WHITE);
        container.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        FrameLayout loadingBox = new FrameLayout(this);
        loadingBox.setBackgroundColor(Color.WHITE);
        ProgressBar progress = new ProgressBar(this);
        FrameLayout.LayoutParams progressLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
        loadingBox.addView(progress, progressLp);
        loadingView = new TextView(this);
        loadingView.setText("正在准备模块页面…");
        loadingView.setTextColor(Color.parseColor("#4f5a75"));
        loadingView.setTextSize(14);
        loadingView.setGravity(Gravity.CENTER_HORIZONTAL);
        FrameLayout.LayoutParams textLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
        textLp.topMargin = Math.round(56 * getResources().getDisplayMetrics().density);
        loadingBox.addView(loadingView, textLp);
        container.addView(loadingBox, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(container);

        try {
            moduleInfoJson.put("id", moduleId);
            moduleInfoJson.put("name", moduleName);
            moduleInfoJson.put("version", safeExtra(intent, EXTRA_MODULE_VERSION, ""));
            String versionCode = safeExtra(intent, EXTRA_MODULE_VERSION_CODE, "");
            try {
                moduleInfoJson.put("versionCode", versionCode.isEmpty() ? 0 : Long.parseLong(versionCode));
            } catch (NumberFormatException e) {
                moduleInfoJson.put("versionCode", versionCode);
            }
            moduleInfoJson.put("author", safeExtra(intent, EXTRA_MODULE_AUTHOR, ""));
            moduleInfoJson.put("description", safeExtra(intent, EXTRA_MODULE_DESCRIPTION, ""));
            moduleInfoJson.put("enabled", true);
            moduleInfoJson.put("update", false);
            moduleInfoJson.put("remove", false);
            moduleInfoJson.put("webui", true);
            moduleInfoJson.put("moduleDir", "/data/adb/modules/" + moduleId);
        } catch (Throwable ignored) { /* JSONObject.put 不会因普通字符串失败 */ }

        // 复制 webroot 可能要等 su 授权，放到后台线程，避免卡住界面
        io.execute(() -> {
            try {
                File dest = new File(new File(getCacheDir(), CACHE_SUBDIR), moduleId);
                copyWebroot(dest);
                webRoot = dest;
                runOnUiThread(this::setupWebViewAndLoad);
            } catch (Throwable t) {
                final String message = t.getMessage() == null ? "未知错误" : t.getMessage();
                runOnUiThread(() -> showFatal("无法打开模块页面：" + message));
            }
        });
    }

    private static String safeExtra(Intent intent, String key, String fallback) {
        String v = intent == null ? null : intent.getStringExtra(key);
        if (v == null) return fallback;
        return v.length() > 2000 ? v.substring(0, 2000) : v;
    }

    private static String shellQuote(String s) {
        return "'" + (s == null ? "" : s).replace("'", "'\\''") + "'";
    }

    /** 用 su 把模块的 webroot 复制到应用缓存目录，并确认 index.html 存在 */
    private void copyWebroot(File dest) throws IOException, InterruptedException {
        String script = "[ \"$(id -u)\" = \"0\" ] || { printf '" + ERR_MARKER + "NO_ROOT\\n'; exit 126; }\n"
                + "SRC=\"/data/adb/modules/" + moduleId + "/webroot\"\n"
                + "DST=" + shellQuote(dest.getAbsolutePath()) + "\n"
                + "if [ ! -f \"$SRC/index.html\" ]; then printf '" + ERR_MARKER + "NO_INDEX\\n'; exit 3; fi\n"
                + "rm -rf \"$DST\" && mkdir -p \"$DST\" && cp -R \"$SRC\"/. \"$DST\"/ && chmod -R u+rwX,go+rX \"$DST\" "
                + "|| { printf '" + ERR_MARKER + "COPY_FAILED\\n'; exit 4; }\n"
                + "printf '" + OK_MARKER + "\\n'\n";
        JSObject res = ShizukuBridgePlugin.runSuScript(script, 30000);
        String out = res.optString("stdout", "");
        if (out.contains(OK_MARKER) && res.optInt("code", -1) == 0) return;
        if (res.optBoolean("timedOut", false)) throw new IOException("等待 Root 授权超时，请在 su 弹窗里点“允许”后重试");
        if (out.contains(ERR_MARKER + "NO_ROOT") || res.optInt("code", -1) == 126) {
            throw new IOException("没有拿到 Root 权限，请在 su 弹窗里点“允许”");
        }
        if (out.contains(ERR_MARKER + "NO_INDEX")) throw new IOException("这个模块没有 webroot/index.html");
        String err = res.optString("stderr", "").trim();
        throw new IOException(err.isEmpty() ? "复制 webroot 失败（退出码 " + res.optInt("code", -1) + "）" : err);
    }

    private void showFatal(String message) {
        if (isFinishing() || isDestroyed()) return;
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
        finish();
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void setupWebViewAndLoad() {
        if (isFinishing() || isDestroyed() || webView == null) return;
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setLoadWithOverviewMode(false);
        settings.setUseWideViewPort(true);

        webView.addJavascriptInterface(new KsuBridge(), "ksu");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request == null ? null : request.getUrl();
                if (url != null && "https".equalsIgnoreCase(url.getScheme())
                        && WEB_HOST.equalsIgnoreCase(url.getHost())) {
                    return serveLocal(url);
                }
                return null;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request == null ? null : request.getUrl();
                if (url == null) return false;
                String scheme = url.getScheme();
                if ("https".equalsIgnoreCase(scheme) && WEB_HOST.equalsIgnoreCase(url.getHost())) return false;
                if ("about".equalsIgnoreCase(scheme)) return false;
                // 其余链接（外部网站、mailto、tg 等）交给系统处理，避免把模块页面导航走
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (Throwable ignored) { /* 没有应用能打开就忽略 */ }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                main.post(() -> {
                    if (webView == null) return;
                    webView.setVisibility(View.VISIBLE);
                    View parent = loadingView == null ? null : (View) loadingView.getParent();
                    if (parent != null) parent.setVisibility(View.GONE);
                });
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request != null && request.isForMainFrame() && loadingView != null) {
                    final String desc = error == null ? "未知错误" : String.valueOf(error.getDescription());
                    main.post(() -> {
                        if (loadingView != null) loadingView.setText("页面加载失败：" + desc);
                    });
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                if (isFinishing()) { result.cancel(); return true; }
                new AlertDialog.Builder(KsuWebUiActivity.this)
                        .setTitle(moduleName)
                        .setMessage(message == null ? "" : message)
                        .setPositiveButton(android.R.string.ok, (d, w) -> result.confirm())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                if (isFinishing()) { result.cancel(); return true; }
                new AlertDialog.Builder(KsuWebUiActivity.this)
                        .setTitle(moduleName)
                        .setMessage(message == null ? "" : message)
                        .setPositiveButton(android.R.string.ok, (d, w) -> result.confirm())
                        .setNegativeButton(android.R.string.cancel, (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue,
                                      final JsPromptResult result) {
                if (isFinishing()) { result.cancel(); return true; }
                final EditText input = new EditText(KsuWebUiActivity.this);
                input.setInputType(InputType.TYPE_CLASS_TEXT);
                input.setSingleLine(true);
                input.setText(defaultValue == null ? "" : defaultValue);
                input.setSelection(input.getText().length());
                new AlertDialog.Builder(KsuWebUiActivity.this)
                        .setTitle(message == null ? moduleName : message)
                        .setView(input)
                        .setPositiveButton(android.R.string.ok, (d, w) -> result.confirm(input.getText().toString()))
                        .setNegativeButton(android.R.string.cancel, (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView view,
                                             android.webkit.ValueCallback<Uri[]> callback,
                                             android.webkit.WebChromeClient.FileChooserParams params) {
                if (fileChooserCallback != null) {
                    fileChooserCallback.onReceiveValue(null);
                    fileChooserCallback = null;
                }
                fileChooserCallback = callback;
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                pick.setType("*/*");
                try {
                    startActivityForResult(Intent.createChooser(pick, "选择文件"), FILE_CHOOSER_REQUEST);
                    return true;
                } catch (Throwable t) {
                    fileChooserCallback = null;
                    return false;
                }
            }
        });

        webView.loadUrl(START_URL);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (fileChooserCallback != null) {
                Uri[] results = null;
                if (resultCode == RESULT_OK && data != null) {
                    if (data.getClipData() != null && data.getClipData().getItemCount() > 0) {
                        int count = data.getClipData().getItemCount();
                        results = new Uri[count];
                        for (int i = 0; i < count; i++) results[i] = data.getClipData().getItemAt(i).getUri();
                    } else if (data.getData() != null) {
                        results = new Uri[] { data.getData() };
                    }
                }
                fileChooserCallback.onReceiveValue(results);
                fileChooserCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    /* ---------- 本地文件映射（mui.kernelsu.org → 缓存目录里的 webroot 副本） ---------- */

    private WebResourceResponse serveLocal(Uri url) {
        File root = webRoot;
        if (root == null) return notFound();
        try {
            String path = url.getPath();
            if (path == null || path.isEmpty()) path = "/";
            path = Uri.decode(path);
            if (path == null || path.indexOf('\0') >= 0) return notFound();
            while (path.startsWith("/")) path = path.substring(1);
            if (path.isEmpty()) path = "index.html";

            File rootFile = root.getCanonicalFile();
            File file = new File(rootFile, path);
            String rootPath = rootFile.getCanonicalPath();
            String filePath = file.getCanonicalPath();
            if (!filePath.equals(rootPath) && !filePath.startsWith(rootPath + File.separator)) {
                return notFound();
            }
            if (file.isDirectory()) file = new File(file, "index.html");
            String finalPath = file.getCanonicalPath();
            if (!finalPath.equals(rootPath) && !finalPath.startsWith(rootPath + File.separator)) {
                return notFound();
            }
            if (!file.isFile() || !file.canRead()) return notFound();

            String mime = guessMime(file.getName());
            String encoding = mime.startsWith("text/") || mime.contains("javascript")
                    || mime.contains("json") || mime.contains("svg") || mime.contains("xml") ? "utf-8" : null;
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-store");
            headers.put("Access-Control-Allow-Origin", "*");
            InputStream stream = new FileInputStream(file);
            return new WebResourceResponse(mime, encoding, 200, "OK", headers, stream);
        } catch (Throwable t) {
            return notFound();
        }
    }

    private static WebResourceResponse notFound() {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("Access-Control-Allow-Origin", "*");
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers,
                new ByteArrayInputStream("Not Found".getBytes(StandardCharsets.UTF_8)));
    }

    private static String guessMime(String name) {
        String n = name == null ? "" : name.toLowerCase(Locale.ROOT);
        if (n.endsWith(".html") || n.endsWith(".htm")) return "text/html";
        if (n.endsWith(".css")) return "text/css";
        if (n.endsWith(".js") || n.endsWith(".mjs")) return "application/javascript";
        if (n.endsWith(".json") || n.endsWith(".map")) return "application/json";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
        if (n.endsWith(".gif")) return "image/gif";
        if (n.endsWith(".webp")) return "image/webp";
        if (n.endsWith(".ico")) return "image/x-icon";
        if (n.endsWith(".woff")) return "font/woff";
        if (n.endsWith(".woff2")) return "font/woff2";
        if (n.endsWith(".ttf")) return "font/ttf";
        if (n.endsWith(".otf")) return "font/otf";
        if (n.endsWith(".wasm")) return "application/wasm";
        if (n.endsWith(".mp3")) return "audio/mpeg";
        if (n.endsWith(".mp4")) return "video/mp4";
        if (n.endsWith(".txt")) return "text/plain";
        if (n.endsWith(".xml")) return "application/xml";
        return "application/octet-stream";
    }

    /* ---------- 执行 root 命令（给页面里的 ksu.exec / ksu.spawn 用） ---------- */

    /** 把 options 里的 cwd / env 安全地拼到命令前面（值都经过单引号转义，环境变量名只允许合法标识符） */
    private static String buildCommandLine(String cmd, String optionsJson) {
        StringBuilder prefix = new StringBuilder();
        if (optionsJson != null && !optionsJson.trim().isEmpty()) {
            try {
                JSONObject opts = new JSONObject(optionsJson);
                String cwd = opts.optString("cwd", "");
                if (!cwd.isEmpty()) prefix.append("cd ").append(shellQuote(cwd)).append("; ");
                JSONObject env = opts.optJSONObject("env");
                if (env != null) {
                    Iterator<String> keys = env.keys();
                    while (keys.hasNext()) {
                        String key = keys.next();
                        if (key != null && key.matches("[A-Za-z_][A-Za-z0-9_]*")) {
                            prefix.append("export ").append(key).append("=")
                                    .append(shellQuote(env.optString(key, ""))).append("; ");
                        }
                    }
                }
            } catch (Throwable ignored) { /* 选项格式不对就不带 cwd/env */ }
        }
        String c = cmd == null ? "" : cmd;
        if (c.trim().isEmpty()) c = ":";
        return prefix + c;
    }

    private JSObject runRootCommand(String cmd, String optionsJson) {
        String line = buildCommandLine(cmd, optionsJson);
        try {
            JSObject res = ShizukuBridgePlugin.runSuScript(line + "\n", EXEC_TIMEOUT_SECONDS * 1000);
            if (res.optBoolean("timedOut", false) && res.optString("stderr", "").trim().isEmpty()) {
                res.put("stderr", "执行超时（" + EXEC_TIMEOUT_SECONDS + " 秒），已结束");
            }
            return res;
        } catch (Throwable t) {
            JSObject res = new JSObject();
            res.put("code", 127);
            res.put("stdout", "");
            res.put("stderr", "无法执行 su：" + t.getMessage());
            res.put("timedOut", false);
            return res;
        }
    }

    private void evaluateJs(String script) {
        main.post(() -> {
            if (webView != null && !isFinishing()) {
                try {
                    webView.evaluateJavascript(script, null);
                } catch (Throwable ignored) { /* 页面已销毁时忽略 */ }
            }
        });
    }

    private static boolean isSafeCallbackName(String name) {
        return name != null && name.length() <= 200 && name.matches("[A-Za-z_$][A-Za-z0-9_$]*");
    }

    private static String callbackRef(String callbackName) {
        return "window[" + JSONObject.quote(callbackName) + "]";
    }

    /** 读取子进程输出流，按块 emit('data', ...)，同时把前 4 KB 记到 capture 里用于错误提示 */
    private void pumpStream(InputStream in, String streamName, String callbackName, int[] total, StringBuilder capture) {
        char[] buf = new char[2048];
        try (InputStreamReader reader = new InputStreamReader(in, StandardCharsets.UTF_8)) {
            int n;
            while ((n = reader.read(buf)) != -1) {
                if (total[0] >= MAX_EXEC_OUTPUT) continue; // 超过上限后继续读走，避免子进程写管道卡住
                int take = Math.min(n, MAX_EXEC_OUTPUT - total[0]);
                total[0] += take;
                String data = new String(buf, 0, take);
                if (capture != null && capture.length() < 4000) capture.append(data);
                String js = "(function(){try{var o=" + callbackRef(callbackName) + ";if(o&&o." + streamName
                        + "&&typeof o." + streamName + ".emit==='function'){o." + streamName
                        + ".emit('data'," + JSONObject.quote(data) + ");}}catch(e){console.error(e);}})();";
                evaluateJs(js);
            }
        } catch (Throwable ignored) { /* 子进程被结束时流会抛异常，忽略 */ }
    }

    /** KernelSU 模块 WebUI 的 ksu.* 接口（页面以 root 权限运行，只暴露模块页面需要的功能） */
    private final class KsuBridge {
        @JavascriptInterface
        public void toast(String msg) {
            main.post(() -> {
                if (!isFinishing()) Toast.makeText(KsuWebUiActivity.this, String.valueOf(msg), Toast.LENGTH_SHORT).show();
            });
        }

        @JavascriptInterface
        public void fullScreen(final boolean enable) {
            main.post(() -> {
                if (isFinishing()) return;
                WindowManager.LayoutParams lp = getWindow().getAttributes();
                if (enable) lp.flags |= WindowManager.LayoutParams.FLAG_FULLSCREEN;
                else lp.flags &= ~WindowManager.LayoutParams.FLAG_FULLSCREEN;
                getWindow().setAttributes(lp);
                View decor = getWindow().getDecorView();
                if (enable) {
                    decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
                } else {
                    decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
                }
            });
        }

        @JavascriptInterface
        public void enableEdgeToEdge(boolean enable) {
            // Android 15 默认 edge-to-edge；页面里常用的是 fullScreen，这里不需要额外处理
        }

        @JavascriptInterface
        public String moduleInfo() {
            return moduleInfoJson.toString();
        }

        @JavascriptInterface
        public void exit() {
            main.post(() -> {
                if (!isFinishing()) finish();
            });
        }

        /** 旧式同步接口：ksu.exec(cmd) 直接返回 stdout */
        @JavascriptInterface
        public String exec(String cmd) {
            JSObject res = runRootCommand(cmd, null);
            return res.optString("stdout", "");
        }

        /** ksu.exec(cmd, callbackName) */
        @JavascriptInterface
        public void exec(String cmd, String callbackName) {
            exec(cmd, null, callbackName);
        }

        /** ksu.exec(cmd, optionsJson, callbackName) → window[callbackName](errno, stdout, stderr) */
        @JavascriptInterface
        public void exec(final String cmd, final String optionsJson, final String callbackName) {
            if (!isSafeCallbackName(callbackName)) return;
            io.execute(() -> {
                JSObject res = runRootCommand(cmd, optionsJson);
                int code = res.optInt("code", -1);
                String out = res.optString("stdout", "");
                String err = res.optString("stderr", "");
                String js = "(function(){try{var cb=" + callbackRef(callbackName) + ";if(typeof cb==='function'){cb("
                        + code + "," + JSONObject.quote(out) + "," + JSONObject.quote(err) + ");}}catch(e){console.error(e);}})();";
                evaluateJs(js);
            });
        }

        /** ksu.spawn(command, argsJson, optionsJson, callbackName)：流式输出，回调对象由页面上的 kernelsu 库创建 */
        @JavascriptInterface
        public void spawn(final String command, final String argsJson, final String optionsJson, final String callbackName) {
            if (!isSafeCallbackName(callbackName)) return;
            io.execute(() -> {
                String line = buildSpawnLine(command, argsJson, optionsJson);
                Process proc = null;
                try {
                    proc = new ProcessBuilder("su", "-c", "sh -s").start();
                    final Process p = proc;
                    final byte[] stdin = (line + "\n").getBytes(StandardCharsets.UTF_8);
                    Thread writer = new Thread(() -> {
                        try (OutputStream os = p.getOutputStream()) {
                            os.write(stdin);
                            os.flush();
                        } catch (IOException ignored) { /* su 被拒绝时管道会关闭 */ }
                    }, "ksu-webui-stdin");
                    writer.setDaemon(true);
                    writer.start();

                    final int[] total = new int[] { 0 };
                    final StringBuilder errBuf = new StringBuilder();
                    Thread outThread = new Thread(
                            () -> pumpStream(p.getInputStream(), "stdout", callbackName, total, null), "ksu-webui-stdout");
                    Thread errThread = new Thread(
                            () -> pumpStream(p.getErrorStream(), "stderr", callbackName, total, errBuf), "ksu-webui-stderr");
                    outThread.setDaemon(true);
                    errThread.setDaemon(true);
                    outThread.start();
                    errThread.start();

                    boolean finished = p.waitFor(EXEC_TIMEOUT_SECONDS, TimeUnit.SECONDS);
                    int code;
                    if (!finished) {
                        try { p.destroy(); } catch (Throwable ignored) { /* 忽略 */ }
                        try { p.waitFor(1, TimeUnit.SECONDS); } catch (Throwable ignored) { /* 忽略 */ }
                        code = 124;
                    } else {
                        code = p.exitValue();
                    }
                    outThread.join(700);
                    errThread.join(700);

                    if (code != 0) {
                        String message = errBuf.toString().trim();
                        if (message.isEmpty()) message = finished ? ("退出码 " + code) : "执行超时（" + EXEC_TIMEOUT_SECONDS + " 秒），已结束";
                        String errJs = "(function(){try{var o=" + callbackRef(callbackName)
                                + ";if(o&&typeof o.emit==='function'){var err=new Error(" + JSONObject.quote(message)
                                + ");err.exitCode=" + code + ";o.emit('error',err);}}catch(e){console.error(e);}})();";
                        evaluateJs(errJs);
                    }
                    String exitJs = "(function(){try{var o=" + callbackRef(callbackName)
                            + ";if(o&&typeof o.emit==='function'){o.emit('exit'," + code + ");}}catch(e){console.error(e);}})();";
                    evaluateJs(exitJs);
                } catch (Throwable t) {
                    try { if (proc != null) proc.destroy(); } catch (Throwable ignored) { /* 忽略 */ }
                    String msg = t.getMessage() == null ? "无法执行 su" : t.getMessage();
                    String errJs = "(function(){try{var o=" + callbackRef(callbackName)
                            + ";if(o&&typeof o.emit==='function'){var err=new Error(" + JSONObject.quote("无法执行 su：" + msg)
                            + ");err.exitCode=-1;o.emit('error',err);o.emit('exit',-1);}}catch(e){console.error(e);}})();";
                    evaluateJs(errJs);
                }
            });
        }
    }

    /** 把 command + JSON 数组里的 args 拼成一行 shell 命令（每个参数单独做单引号转义） */
    private static String buildSpawnLine(String command, String argsJson, String optionsJson) {
        StringBuilder line = new StringBuilder(buildCommandLine(command, optionsJson));
        if (argsJson != null && !argsJson.trim().isEmpty()) {
            try {
                org.json.JSONArray args = new org.json.JSONArray(argsJson);
                for (int i = 0; i < args.length(); i++) {
                    line.append(' ').append(shellQuote(args.optString(i, "")));
                }
            } catch (Throwable ignored) { /* args 不是 JSON 数组就不追加 */ }
        }
        return line.toString();
    }

    /* ---------- 生命周期 ---------- */

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (fileChooserCallback != null) {
            try { fileChooserCallback.onReceiveValue(null); } catch (Throwable ignored) { /* 忽略 */ }
            fileChooserCallback = null;
        }
        if (webView != null) {
            try {
                webView.stopLoading();
                webView.removeJavascriptInterface("ksu");
                ViewGroup parent = (ViewGroup) webView.getParent();
                if (parent != null) parent.removeView(webView);
                webView.destroy();
            } catch (Throwable ignored) { /* 忽略 */ }
            webView = null;
        }
        io.shutdownNow();
        super.onDestroy();
    }
}
