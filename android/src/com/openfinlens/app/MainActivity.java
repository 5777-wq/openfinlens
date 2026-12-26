package com.openfinlens.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Bundle;
import android.view.KeyEvent;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;

/* OpenFinLens 安卓壳：WebView 加载 GitHub Pages 站点（与网页版同一份数据源/降级链）。
   DOM Storage 打开——网页版的收藏/设置存 localStorage，App 里同样生效。
   刻意不做原生功能面（推送/定位等）：保持"纯前端 + 零权限收集"的家规。
   启动时后台检查滚动 Release（apk-latest）元数据，发现 versionCode 更高则弹窗引导点击更新。 */
public class MainActivity extends Activity {

    private static final String HOME = "https://5777-wq.github.io/openfinlens/";
    private static final String RELEASE_API =
            "https://api.github.com/repos/5777-wq/openfinlens/releases/tags/apk-latest";
    private static final String APK_FALLBACK_URL =
            "https://github.com/5777-wq/openfinlens/releases/download/apk-latest/OpenFinLens.apk";
    private static final String PREFS = "ofl_android_update";
    private static final String PREF_DISMISSED_CODE = "dismissed_code";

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
        } catch (Exception ignored) {
            // 理论上不会失败；失败时不弹更新提示，不影响壳加载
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
        // targetSdk 29 默认禁止混合内容（MIXED_CONTENT_NEVER_ALLOW），无需显式设置
        web.setBackgroundColor(0xFF0A0A0B);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, String url) {
                // 站内（含页内 hash 路由）留在壳里；其他域名（含 GitHub Releases APK 下载）交给系统浏览器
                if (url != null && url.startsWith("https://5777-wq.github.io/")) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                } catch (Exception ignored) {
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView v, int code, String desc, String failingUrl) {
                // 只对主页面报错生效（favicon 之类的子资源失败不触发）
                if (failingUrl == null || !failingUrl.startsWith("https://5777-wq.github.io/")) return;
                offline();
            }
        });
        web.loadUrl(HOME);
        setContentView(web);
        checkForUpdate();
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
            URL url = new URL(RELEASE_API);
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            conn.setRequestProperty("Accept", "application/vnd.github+json");
            conn.setRequestProperty("User-Agent", "OpenFinLensAndroid/" + appVersionCode);
            if (conn.getResponseCode() != 200) return null;
            in = conn.getInputStream();
            BufferedReader br = new BufferedReader(new InputStreamReader(in, "UTF-8"));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line).append('\n');
            JSONObject rel = new JSONObject(sb.toString());
            String body = rel.optString("body", "");
            int latestCode = parseIntField(body, "apk-version-code=");
            if (latestCode <= 0) return null;
            String latestName = parseStringField(body, "apk-version-name=");
            if (latestName.length() == 0) latestName = "v" + latestCode;
            String apkUrl = "";
            JSONArray assets = rel.optJSONArray("assets");
            if (assets != null) {
                for (int i = 0; i < assets.length(); i++) {
                    JSONObject asset = assets.optJSONObject(i);
                    if (asset != null && "OpenFinLens.apk".equals(asset.optString("name", ""))) {
                        apkUrl = asset.optString("browser_download_url", "");
                        break;
                    }
                }
            }
            if (apkUrl.length() == 0) apkUrl = APK_FALLBACK_URL;
            UpdateInfo info = new UpdateInfo();
            info.versionCode = latestCode;
            info.versionName = latestName;
            info.apkUrl = apkUrl;
            return info;
        } catch (Exception ignored) {
            // 网络/限流/JSON 异常：静默降级，不打扰正常启动
            return null;
        } finally {
            try {
                if (in != null) in.close();
            } catch (Exception ignored) {
            }
            if (conn != null) conn.disconnect();
        }
    }

    private static int parseIntField(String body, String key) {
        int idx = body.indexOf(key);
        if (idx < 0) return 0;
        int start = idx + key.length();
        int end = start;
        while (end < body.length() && Character.isDigit(body.charAt(end))) end++;
        if (end <= start) return 0;
        try {
            return Integer.parseInt(body.substring(start, end));
        } catch (NumberFormatException ignored) {
            return 0;
        }
    }

    private static String parseStringField(String body, String key) {
        int idx = body.indexOf(key);
        if (idx < 0) return "";
        int start = idx + key.length();
        int end = start;
        while (end < body.length() && body.charAt(end) != '\n' && body.charAt(end) != '\r') end++;
        return body.substring(start, end).trim();
    }

    private void showUpdateDialog(final UpdateInfo info) {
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
                                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(info.apkUrl)));
                                    } catch (Exception ignored) {
                                        // 无可用浏览器时由用户稍后手动前往 Releases 下载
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
                } catch (Exception ignored) {
                    // 极端 ROM 弹窗失败不影响主流程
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
