package com.openfinlens.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ContentValues;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.view.KeyEvent;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/* OpenFinLens 安卓壳：WebView 加载 GitHub Pages 站点（与网页版同一份数据源/降级链）。
   DOM Storage 打开——网页版的收藏/设置存 localStorage，App 里同样生效。
   刻意不做原生功能面（推送/定位等）：保持"纯前端 + 零权限收集"的家规（仅 INTERNET）。
   启动时后台检查同源 apk-update.json，发现 versionCode 更高则弹窗引导点击更新。
   站内/blob:/data: 下载通过 DownloadListener + JS 桥保存到系统下载目录。 */
public class MainActivity extends Activity {

    private static final String TAG = "OpenFinLens";
    private static final String HOST = "5777-wq.github.io";
    private static final String SITE_PREFIX = "/openfinlens";
    private static final String HOME = "https://" + HOST + SITE_PREFIX + "/";
    private static final String META_URL = HOME + "apk-update.json";
    private static final String APK_FALLBACK_URL =
            "https://github.com/5777-wq/openfinlens/releases/download/apk-latest/OpenFinLens.apk";
    private static final String ALLOWED_APK_PREFIX = "https://github.com/5777-wq/openfinlens/releases/";
    private static final String JS_BRIDGE_NAME = "OpenFinLensAndroid";
    private static final String PREFS = "ofl_android_update";
    private static final String PREF_DISMISSED_CODE = "dismissed_code";
    private static final int MAX_DOWNLOAD_CHARS = 16 * 1024 * 1024;

    private WebView web;
    private SharedPreferences prefs;
    private int appVersionCode = 0;
    private String appVersionName = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        try {
            PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            appVersionCode = pi.versionCode;
            appVersionName = pi.versionName == null ? "" : pi.versionName;
        } catch (Exception e) {
            Log.w(TAG, "读取应用版本失败（跳过更新提示）", e);
        }
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        // 让网页版可识别「运行在 OpenFinLens 安卓壳内」及当前构建版本（设置页展示 / 更新提示）
        if (appVersionCode > 0) {
            String uaName = appVersionName.replaceAll("\\s+", "_");
            if (uaName.length() == 0) uaName = "app";
            s.setUserAgentString(s.getUserAgentString() + " OpenFinLensApp/" + appVersionCode + "/" + uaName);
        }
        // targetSdk 33 默认禁止混合内容（MIXED_CONTENT_NEVER_ALLOW），Manifest 另显式 usesCleartextTraffic=false
        web.setBackgroundColor(0xFF0A0A0B);
        web.setWebChromeClient(new WebChromeClient());
        web.addJavascriptInterface(new DownloadBridge(), JS_BRIDGE_NAME);
        web.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimetype, long contentLength) {
                handleDownload(url, contentDisposition, mimetype);
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, String url) {
                // 部分 WebView 内核会把 data:/blob: 下载链接先送进这里，必须直接转给下载处理，
                // 否则会被 external 分支拒绝，永远进不到 DownloadListener。
                if (url != null && (url.startsWith("data:") || url.startsWith("blob:"))) {
                    handleDownload(url, "", "");
                    return true;
                }
                // 仅本站 /openfinlens/ 路径留在壳里；其余域名/协议交给系统浏览器
                if (url != null && isInternalUrl(url)) return false;
                openExternal(url);
                return true;
            }

            @Override
            public void onReceivedError(WebView v, int code, String desc, String failingUrl) {
                // API 23+ 系统默认仅在主文档失败时回调旧签名；API 21/22 子资源也走这里，
                // 因此必须精确匹配主文档 URL，避免 data/*.json 等偶发失败覆写整个主界面。
                if (!isMainDocumentUrl(failingUrl)) return;
                offline();
            }
        });
        web.loadUrl(HOME);
        setContentView(web);
        checkForUpdate();
    }

    /** 站内路由：仅 https://5777-wq.github.io/openfinlens/ 留在 WebView。 */
    private static boolean isInternalUrl(String url) {
        if (url == null) return false;
        Uri u = Uri.parse(url);
        if (!"https".equalsIgnoreCase(u.getScheme())) return false;
        if (!HOST.equalsIgnoreCase(u.getHost())) return false;
        String p = u.getPath();
        return p != null && (p.equals(SITE_PREFIX) || p.startsWith(SITE_PREFIX + "/"));
    }

    /** 主文档地址（首页/index.html/desktop.html）；子资源失败绝不能触发整页离线覆盖。 */
    private static boolean isMainDocumentUrl(String url) {
        if (url == null) return false;
        Uri u = Uri.parse(url);
        if (!"https".equalsIgnoreCase(u.getScheme())) return false;
        if (!HOST.equalsIgnoreCase(u.getHost())) return false;
        String p = u.getPath();
        if (p == null) return false;
        return (SITE_PREFIX + "/").equals(p)
                || SITE_PREFIX.equals(p)
                || (SITE_PREFIX + "/index.html").equals(p)
                || (SITE_PREFIX + "/desktop.html").equals(p);
    }

    private static boolean isAllowedApkUrl(String url) {
        return url != null && url.startsWith(ALLOWED_APK_PREFIX);
    }

    private void openExternal(String url) {
        if (url == null || url.length() == 0) return;
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme();
        if (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) {
            Log.w(TAG, "拒绝打开非 http(s) 外部链接: " + url);
            return;
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (Exception e) {
            Log.w(TAG, "无法打开外部链接: " + url, e);
        }
    }

    private void handleDownload(String url, String contentDisposition, String mimetype) {
        if (url == null) return;
        // 文件名保留原始值，等 saveDataUrlPayload 从 data: 头部解析出真实 MIME 后再补正确扩展名
        String rawName = parseFileName(contentDisposition);
        if (url.startsWith("data:")) {
            final String dataUrl = url;
            final String fileName = rawName;
            final String mime = mimetype == null ? "" : mimetype;
            new Thread(new Runnable() {
                @Override
                public void run() {
                    saveDataUrlPayload(dataUrl, fileName, mime);
                }
            }).start();
            return;
        }
        if (url.startsWith("blob:")) {
            requestBlobDownload(url, rawName, mimetype == null ? "" : mimetype);
            return;
        }
        // 其他外链下载（https 文件等）交给系统浏览器
        openExternal(url);
    }

    private void requestBlobDownload(String blobUrl, String name, String mimeType) {
        if (web == null) return;
        String js = "(function(){var u=" + jsStringLiteral(blobUrl) + ";"
                + "fetch(u).then(function(r){return r.blob();}).then(function(b){"
                + "var fr=new FileReader();fr.onload=function(){"
                + JS_BRIDGE_NAME + ".saveDataUrl(String(fr.result)," + jsStringLiteral(name) + ","
                + jsStringLiteral(mimeType) + ");};fr.readAsDataURL(b);"
                + "}).catch(function(e){console.warn('OpenFinLens blob download failed',e);});})();";
        web.evaluateJavascript(js, null);
    }

    private static String jsStringLiteral(String s) {
        if (s == null) s = "";
        StringBuilder sb = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '\\': sb.append("\\\\"); break;
                case '"': sb.append("\\\""); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
                    else sb.append(c);
                    break;
            }
        }
        sb.append('"');
        return sb.toString();
    }

    private static String parseFileName(String contentDisposition) {
        if (contentDisposition == null) return "";
        int i = contentDisposition.toLowerCase().indexOf("filename=");
        if (i < 0) return "";
        String s = contentDisposition.substring(i + 9).trim();
        if (s.startsWith("\"")) {
            int end = s.indexOf('"', 1);
            return end > 0 ? s.substring(1, end) : s.substring(1);
        }
        int semi = s.indexOf(';');
        if (semi >= 0) s = s.substring(0, semi);
        return s.trim();
    }

    private static String sanitizeFileName(String raw, String mimeType) {
        String name = raw == null ? "" : raw.trim();
        int slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
        if (slash >= 0) name = name.substring(slash + 1);
        name = name.replaceAll("[\\p{Cntrl}<>:\"|?*]", "_").replaceAll("^\\.+", "");
        if (name.length() == 0) {
            name = "openfinlens-" + System.currentTimeMillis() + extensionForMime(mimeType);
        } else if (name.lastIndexOf('.') <= 0) {
            name = name + extensionForMime(mimeType);
        }
        if (name.length() > 120) {
            int dot = name.lastIndexOf('.');
            String ext = dot > 0 ? name.substring(dot) : "";
            if (ext.length() > 12) ext = "";
            name = name.substring(0, 120 - ext.length()) + ext;
        }
        return name;
    }

    private static String extensionForMime(String mimeType) {
        String m = mimeType == null ? "" : mimeType.toLowerCase();
        int semi = m.indexOf(';');
        if (semi >= 0) m = m.substring(0, semi).trim();
        if ("image/png".equals(m)) return ".png";
        if ("image/jpeg".equals(m) || "image/jpg".equals(m)) return ".jpg";
        if ("image/webp".equals(m)) return ".webp";
        if ("text/csv".equals(m)) return ".csv";
        if ("application/json".equals(m)) return ".json";
        if ("text/plain".equals(m)) return ".txt";
        return ".bin";
    }

    private final class DownloadBridge {
        @JavascriptInterface
        public void saveDataUrl(String dataUrl, String fileName, String mimeType) {
            saveDataUrlPayload(dataUrl, fileName, mimeType);
        }
    }

    /** 解码 data: URL 并保存（JS 桥线程 / 下载线程调用，不阻塞 UI）。 */
    private void saveDataUrlPayload(String dataUrl, String fileName, String mimeType) {
        try {
            if (dataUrl == null || !dataUrl.startsWith("data:")) {
                Log.w(TAG, "忽略非 data: 下载地址");
                return;
            }
            if (dataUrl.length() > MAX_DOWNLOAD_CHARS) {
                Log.w(TAG, "下载内容过大，已拒绝: " + dataUrl.length());
                toastOnUi("文件过大，已取消保存");
                return;
            }
            int comma = dataUrl.indexOf(',');
            if (comma < 0) {
                Log.w(TAG, "非法 data URL：缺少逗号");
                return;
            }
            String header = dataUrl.substring(5, comma);
            String mime = mimeType == null ? "" : mimeType;
            int semi = header.indexOf(';');
            String headerMime = semi >= 0 ? header.substring(0, semi) : header;
            if (headerMime.length() > 0) mime = headerMime;
            if (mime.length() == 0) mime = "application/octet-stream";
            String safeName = sanitizeFileName(fileName, mime);
            boolean isBase64 = header.toLowerCase().contains(";base64");
            String payload = dataUrl.substring(comma + 1);
            byte[] bytes;
            if (isBase64) {
                bytes = Base64.decode(payload, Base64.DEFAULT);
            } else {
                bytes = Uri.decode(payload).getBytes("UTF-8");
            }
            saveBytes(bytes, safeName, mime);
        } catch (OutOfMemoryError oom) {
            // 超大载荷导致的 OOM 不属于 Exception，单独兜住避免闪退
            Log.w(TAG, "下载内容过大导致内存不足: " + fileName, oom);
            toastOnUi("文件过大，已取消保存");
        } catch (Exception e) {
            Log.w(TAG, "保存下载失败: " + fileName, e);
            toastOnUi("保存失败：" + e.getMessage());
        }
    }

    private void saveBytes(byte[] bytes, String fileName, String mime) throws Exception {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            saveToPublicDownloads(bytes, fileName, mime);
            return;
        }
        File base = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        File dir = new File(base != null ? base : getFilesDir(), "OpenFinLens");
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("无法创建下载目录: " + dir);
        }
        File outFile = new File(dir, fileName);
        FileOutputStream fos = new FileOutputStream(outFile);
        try {
            fos.write(bytes);
            fos.flush();
        } finally {
            try {
                fos.close();
            } catch (Exception e) {
                Log.w(TAG, "关闭下载文件失败", e);
            }
        }
        toastOnUi("已保存到 " + outFile.getAbsolutePath());
    }

    /** Android 10+ 写入公共下载目录（MediaStore，无需存储权限、仅保留 INTERNET 权限）。 */
    private void saveToPublicDownloads(byte[] bytes, String fileName, String mime) throws Exception {
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/OpenFinLens");
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri item = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (item == null) throw new IOException("MediaStore 插入失败");
        OutputStream os = null;
        try {
            os = getContentResolver().openOutputStream(item);
            if (os == null) throw new IOException("无法打开下载输出流");
            os.write(bytes);
            os.flush();
        } catch (Exception e) {
            try {
                getContentResolver().delete(item, null, null);
            } catch (Exception cleanupError) {
                Log.w(TAG, "清理失败的下载条目出错", cleanupError);
            }
            throw e;
        } finally {
            if (os != null) {
                try {
                    os.close();
                } catch (Exception e) {
                    Log.w(TAG, "关闭下载输出流失败", e);
                }
            }
        }
        ContentValues done = new ContentValues();
        done.put(MediaStore.MediaColumns.IS_PENDING, 0);
        getContentResolver().update(item, done, null, null);
        toastOnUi("已保存到 下载/OpenFinLens/" + fileName);
    }

    private void toastOnUi(final String msg) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show();
                } catch (Exception e) {
                    Log.w(TAG, "Toast 显示失败", e);
                }
            }
        });
    }

    private void checkForUpdate() {
        if (appVersionCode <= 0) return;
        new Thread(new Runnable() {
            @Override
            public void run() {
                UpdateInfo info = fetchLatestRelease();
                if (info == null || info.versionCode <= appVersionCode) return;
                int dismissed = prefs == null ? 0 : prefs.getInt(PREF_DISMISSED_CODE, 0);
                if (dismissed >= info.versionCode) return;
                showUpdateDialog(info);
            }
        }).start();
    }

    private UpdateInfo fetchLatestRelease() {
        HttpURLConnection conn = null;
        InputStream in = null;
        try {
            // 加时间戳查询参数，绕过 GitHub Pages CDN 最多 600s 的静态缓存，确保刚发布的新版本尽快可检测
            URL url = new URL(META_URL + "?ts=" + System.currentTimeMillis());
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("User-Agent", "OpenFinLensAndroid/" + appVersionCode);
            if (conn.getResponseCode() != 200) return null;
            in = conn.getInputStream();
            BufferedReader br = new BufferedReader(new InputStreamReader(in, "UTF-8"));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line).append('\n');
            // android-33 平台 jar 不含 org.json：apk-update.json 字段固定且无嵌套，
            // 直接纯字符串解析 versionCode / versionName / apkUrl，避免引入第三方 JSON 库。
            String raw = sb.toString();
            int latestCode = parseJsonInt(raw, "versionCode");
            if (latestCode <= 0) return null;
            String latestName = parseJsonString(raw, "versionName");
            if (latestName.length() == 0) latestName = "v" + latestCode;
            String apkUrl = parseJsonString(raw, "apkUrl");
            if (!isAllowedApkUrl(apkUrl)) apkUrl = APK_FALLBACK_URL;
            UpdateInfo info = new UpdateInfo();
            info.versionCode = latestCode;
            info.versionName = latestName;
            info.apkUrl = apkUrl;
            return info;
        } catch (Exception e) {
            // 网络/限流/解析异常：静默降级（仅记日志，不打扰正常启动）
            Log.w(TAG, "检查 APK 更新失败", e);
            return null;
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (Exception e) {
                    Log.w(TAG, "关闭更新检查响应流失败", e);
                }
            }
            if (conn != null) conn.disconnect();
        }
    }

    private static int parseJsonInt(String json, String key) {
        String needle = "\"" + key + "\"";
        int idx = json.indexOf(needle);
        if (idx < 0) return 0;
        int p = idx + needle.length();
        while (p < json.length() && json.charAt(p) != ':') p++;
        if (p >= json.length()) return 0;
        p++;
        while (p < json.length() && Character.isWhitespace(json.charAt(p))) p++;
        int start = p;
        while (p < json.length() && Character.isDigit(json.charAt(p))) p++;
        if (p <= start) return 0;
        try {
            return Integer.parseInt(json.substring(start, p));
        } catch (NumberFormatException e) {
            Log.w(TAG, "versionCode 解析失败", e);
            return 0;
        }
    }

    /** 解析简单 JSON 字符串值，支持常见转义（引号、反斜杠、斜杠、换行、制表符、Unicode 码点）。 */
    private static String parseJsonString(String json, String key) {
        String needle = "\"" + key + "\"";
        int idx = json.indexOf(needle);
        if (idx < 0) return "";
        int p = idx + needle.length();
        while (p < json.length() && json.charAt(p) != ':') p++;
        if (p >= json.length()) return "";
        p++;
        while (p < json.length() && Character.isWhitespace(json.charAt(p))) p++;
        if (p >= json.length() || json.charAt(p) != '"') return "";
        p++;
        StringBuilder sb = new StringBuilder();
        while (p < json.length()) {
            char c = json.charAt(p++);
            if (c == '"') break;
            if (c != '\\') {
                sb.append(c);
                continue;
            }
            if (p >= json.length()) break;
            char e = json.charAt(p++);
            switch (e) {
                case '"': sb.append('"'); break;
                case '\\': sb.append('\\'); break;
                case '/': sb.append('/'); break;
                case 'b': sb.append('\b'); break;
                case 'f': sb.append('\f'); break;
                case 'n': sb.append('\n'); break;
                case 'r': sb.append('\r'); break;
                case 't': sb.append('\t'); break;
                case 'u':
                    if (p + 4 <= json.length()) {
                        try {
                            sb.append((char) Integer.parseInt(json.substring(p, p + 4), 16));
                            p += 4;
                        } catch (NumberFormatException ex) {
                            Log.w(TAG, "非法 \\u 转义: " + json.substring(p, p + 4), ex);
                        }
                    }
                    break;
                default:
                    sb.append(e);
                    break;
            }
        }
        return sb.toString().trim();
    }

    private void showUpdateDialog(final UpdateInfo info) {
        final String downloadUrl = isAllowedApkUrl(info.apkUrl) ? info.apkUrl : APK_FALLBACK_URL;
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (isFinishing()) return;
                try {
                    String curName = appVersionName.length() > 0 ? appVersionName : ("v" + appVersionCode);
                    new AlertDialog.Builder(MainActivity.this)
                            .setTitle("发现新版本 " + info.versionName)
                            .setMessage("当前版本：" + curName + "（build " + appVersionCode + "）"
                                    + "\n最新版本：" + info.versionName + "（build " + info.versionCode + "）"
                                    + "\n\n点击「立即更新」将在系统浏览器中下载最新 APK，下载完成后按提示安装即可覆盖升级。")
                            .setPositiveButton("立即更新", new DialogInterface.OnClickListener() {
                                @Override
                                public void onClick(DialogInterface dialog, int which) {
                                    try {
                                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(downloadUrl)));
                                    } catch (Exception e) {
                                        Log.w(TAG, "无法打开 APK 下载地址: " + downloadUrl, e);
                                    }
                                }
                            })
                            .setNegativeButton("稍后", new DialogInterface.OnClickListener() {
                                @Override
                                public void onClick(DialogInterface dialog, int which) {
                                    if (prefs != null) {
                                        prefs.edit().putInt(PREF_DISMISSED_CODE, info.versionCode).apply();
                                    }
                                }
                            })
                            .show();
                } catch (Exception e) {
                    Log.w(TAG, "显示更新弹窗失败", e);
                }
            }
        });
    }

    private static class UpdateInfo {
        int versionCode;
        String versionName;
        String apkUrl;
    }

    private void offline() {
        web.loadDataWithBaseURL(null,
                "<body style=\"background:#0a0a0b;color:#9a9aa2;font-family:monospace;"
                        + "text-align:center;padding-top:40%\">网络不可用，10 秒后自动重试…</body>",
                "text/html", "utf-8", null);
        web.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (web != null) web.loadUrl(HOME);
            }
        }, 10000);
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.removeJavascriptInterface(JS_BRIDGE_NAME);
            web.removeCallbacks(null);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && web != null && web.canGoBack()) {
            web.goBack();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }
}
