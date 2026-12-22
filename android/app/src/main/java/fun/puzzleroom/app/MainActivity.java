package fun.puzzleroom.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

public class MainActivity extends Activity {
    private static final String TAG = "PuzzleRoom";
    private static final String WEB_TAG = "PuzzleRoomWeb";
    private static final String APP_VERSION = "0.10.0";
    private static final String APP_HOST = "app.puzzleroom.local";
    private static final String APP_ORIGIN = "https://" + APP_HOST;
    private static final String START_URL = APP_ORIGIN + "/renderer/index.html";
    private static final int FILE_CHOOSER_REQ = 4781;
    private static final int MAX_PROXY_BYTES = 64 * 1024 * 1024;

    private WebView webView;
    private ValueCallback<Uri[]> fileCallback;
    private boolean immersive = false;
    private OnBackInvokedCallback backCallback;
    private int safeTopDp = 0;
    private int safeBottomDp = 0;
    private int safeLeftDp = 0;
    private int safeRightDp = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#1e1915"));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        setContentView(webView);

        webView.setOnApplyWindowInsetsListener((v, insets) -> {
            float density = getResources().getDisplayMetrics().density;
            if (density <= 0f) density = 1f;
            if (Build.VERSION.SDK_INT >= 30) {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                safeTopDp = Math.round(bars.top / density);
                safeBottomDp = Math.round(bars.bottom / density);
                safeLeftDp = Math.round(bars.left / density);
                safeRightDp = Math.round(bars.right / density);
            } else {
                @SuppressWarnings("deprecation") int t = insets.getSystemWindowInsetTop();
                @SuppressWarnings("deprecation") int b = insets.getSystemWindowInsetBottom();
                @SuppressWarnings("deprecation") int l = insets.getSystemWindowInsetLeft();
                @SuppressWarnings("deprecation") int r = insets.getSystemWindowInsetRight();
                safeTopDp = Math.round(t / density);
                safeBottomDp = Math.round(b / density);
                safeLeftDp = Math.round(l / density);
                safeRightDp = Math.round(r / density);
            }
            pushSafeInsetsToWeb();
            return insets;
        });
        webView.requestApplyInsets();

        // remote debugging of the page only in debuggable builds: otherwise any computer with USB access could drive the app
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);

        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setAllowFileAccess(false);
        ws.setAllowContentAccess(true);
        ws.setSupportZoom(false);
        ws.setBuiltInZoomControls(false);
        ws.setDisplayZoomControls(false);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);

        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && APP_HOST.equalsIgnoreCase(uri.getHost())) {
                    String path = uri.getPath();
                    if (path == null) path = "/";
                    if ("/__fetch__".equals(path)) {
                        return handleProxyFetch(uri, request.getMethod());
                    }
                    return serveAsset(path);
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                pushSafeInsetsToWeb();
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && APP_HOST.equalsIgnoreCase(uri.getHost())) {
                    return false;
                }
                if (uri != null && ("http".equalsIgnoreCase(uri.getScheme()) || "https".equalsIgnoreCase(uri.getScheme()))) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception ignored) {}
                    return true;
                }
                return false;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage msg) {
                Log.d(WEB_TAG, msg.messageLevel() + " [" + msg.sourceId() + ":" + msg.lineNumber() + "] " + msg.message());
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                cancelFileCallback();
                fileCallback = cb;
                try {
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");

                    List<String> mimes = new ArrayList<>();
                    if (params != null && params.getAcceptTypes() != null) {
                        for (String raw : params.getAcceptTypes()) {
                            if (raw == null) continue;
                            for (String part : raw.split(",")) {
                                String m = part.trim();
                                if (!m.isEmpty() && !"*/*".equals(m)) mimes.add(m);
                            }
                        }
                    }
                    if (mimes.isEmpty()) {
                        mimes.add("image/*");
                        mimes.add("video/*");
                    }
                    intent.putExtra(Intent.EXTRA_MIME_TYPES, mimes.toArray(new String[0]));
                    boolean multi = params != null && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multi);

                    startActivityForResult(intent, FILE_CHOOSER_REQ);
                    return true;
                } catch (Exception e) {
                    Log.e(TAG, "Failed to open file chooser", e);
                    cancelFileCallback();
                    return false;
                }
            }
        });

        if (Build.VERSION.SDK_INT >= 33) {
            backCallback = this::handleBackAction;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, backCallback);
        }

        webView.loadUrl(START_URL);
    }

    @Override
    protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= 33 && backCallback != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backCallback);
        }
        cancelFileCallback();
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
        if (immersive) applyImmersive(true);
    }

    @Override
    protected void onPause() {
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        handleBackAction();
    }

    private void handleBackAction() {
        if (webView == null) {
            finish();
            return;
        }
        webView.evaluateJavascript("window.__prBack ? Boolean(window.__prBack()) : false", val -> {
            if (!"true".equals(val)) {
                moveTaskToBack(true);
            }
        });
    }

    private void cancelFileCallback() {
        if (fileCallback != null) {
            try {
                fileCallback.onReceiveValue(null);
            } catch (Exception ignored) {}
            fileCallback = null;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQ) {
            ValueCallback<Uri[]> cb = fileCallback;
            fileCallback = null;
            if (cb == null) return;
            if (resultCode != RESULT_OK || data == null) {
                cb.onReceiveValue(null);
                return;
            }
            List<Uri> out = new ArrayList<>();
            ClipData clip = data.getClipData();
            if (clip != null) {
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri u = clip.getItemAt(i).getUri();
                    if (u != null) out.add(u);
                }
            } else if (data.getData() != null) {
                out.add(data.getData());
            }
            cb.onReceiveValue(out.isEmpty() ? null : out.toArray(new Uri[0]));
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    private WebResourceResponse serveAsset(String rawPath) {
        String rel = rawPath;
        while (rel.startsWith("/")) rel = rel.substring(1);
        if (rel.isEmpty()) rel = "renderer/index.html";
        if ("favicon.ico".equals(rel)) {
            return new WebResourceResponse("image/x-icon", null, 204, "No Content",
                    new HashMap<>(), new ByteArrayInputStream(new byte[0]));
        }
        if (rel.contains("..")) {
            return textResponse(403, "Forbidden", "Forbidden");
        }
        String assetPath = "www/" + rel;
        try {
            InputStream is = getAssets().open(assetPath);
            String mime = guessMime(rel);
            String charset = isTextMime(mime) ? "utf-8" : null;
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-cache");
            headers.put("Access-Control-Allow-Origin", APP_ORIGIN);
            return new WebResourceResponse(mime, charset, 200, "OK", headers, is);
        } catch (IOException e) {
            Log.w(TAG, "Asset not found: " + assetPath);
            return textResponse(404, "Not Found", "Not found: " + rel);
        }
    }

    private WebResourceResponse handleProxyFetch(Uri reqUri, String method) {
        Map<String, String> cors = new HashMap<>();
        cors.put("Access-Control-Allow-Origin", APP_ORIGIN);
        cors.put("Access-Control-Allow-Methods", "GET, OPTIONS");
        cors.put("Access-Control-Allow-Headers", "*");
        if ("OPTIONS".equalsIgnoreCase(method)) {
            return new WebResourceResponse("text/plain", "utf-8", 204, "No Content", cors,
                    new ByteArrayInputStream(new byte[0]));
        }

        String target = reqUri.getQueryParameter("url");
        if (target == null || target.trim().isEmpty()) {
            return textResponse(400, "Bad Request", "Missing url");
        }
        String ref = reqUri.getQueryParameter("ref");

        HttpURLConnection conn = null;
        try {
            String cur = target.trim();
            for (int hop = 0; hop < 6; hop++) {
                URL u = new URL(cur);
                if (!isAllowedPublicUrl(u)) {
                    return textResponse(403, "Forbidden", "Blocked URL");
                }
                conn = (HttpURLConnection) u.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(45000);
                conn.setRequestMethod("GET");
                conn.setRequestProperty("User-Agent", "PuzzleRoom/" + APP_VERSION + " (Android)");
                conn.setRequestProperty("Accept", "*/*");
                if (ref != null && !ref.isEmpty()) {
                    conn.setRequestProperty("Referer", ref);
                }

                int code = conn.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    conn = null;
                    if (loc == null || loc.isEmpty()) {
                        return textResponse(502, "Bad Gateway", "Empty redirect");
                    }
                    cur = new URL(u, loc).toString();
                    continue;
                }

                InputStream raw = (code >= 400) ? conn.getErrorStream() : conn.getInputStream();
                byte[] body = readCapped(raw, MAX_PROXY_BYTES);
                String ct = conn.getContentType();
                String mime = "application/octet-stream";
                String charset = null;
                if (ct != null && !ct.isEmpty()) {
                    String[] parts = ct.split(";");
                    mime = parts[0].trim();
                    for (int i = 1; i < parts.length; i++) {
                        String kv = parts[i].trim();
                        if (kv.toLowerCase(Locale.US).startsWith("charset=")) {
                            charset = kv.substring(8).trim();
                        }
                    }
                }
                String reason = conn.getResponseMessage();
                if (reason == null || reason.isEmpty()) reason = "OK";
                conn.disconnect();
                conn = null;
                return new WebResourceResponse(mime, charset, code, reason, cors,
                        new ByteArrayInputStream(body));
            }
            return textResponse(502, "Bad Gateway", "Too many redirects");
        } catch (Exception e) {
            Log.w(TAG, "Proxy fetch failed for " + target + ": " + e.getMessage());
            return textResponse(502, "Bad Gateway", "Proxy error: " + e.getMessage());
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static boolean isAllowedPublicUrl(URL u) {
        String proto = u.getProtocol();
        if (!"http".equalsIgnoreCase(proto) && !"https".equalsIgnoreCase(proto)) return false;
        String host = u.getHost();
        if (host == null || host.isEmpty()) return false;
        String lh = host.toLowerCase(Locale.US);
        if ("localhost".equals(lh) || lh.endsWith(".local") || lh.endsWith(".internal")) return false;
        try {
            InetAddress[] addrs = InetAddress.getAllByName(host);
            if (addrs == null || addrs.length == 0) return false;
            for (InetAddress a : addrs) {
                if (a.isAnyLocalAddress() || a.isLoopbackAddress() || a.isLinkLocalAddress()
                        || a.isSiteLocalAddress() || a.isMulticastAddress()) {
                    return false;
                }
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static byte[] readCapped(InputStream is, int maxBytes) throws IOException {
        if (is == null) return new byte[0];
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int total = 0;
        int n;
        while ((n = is.read(buf)) >= 0) {
            total += n;
            if (total > maxBytes) {
                throw new IOException("Response exceeds limit");
            }
            bos.write(buf, 0, n);
        }
        is.close();
        return bos.toByteArray();
    }

    private static WebResourceResponse textResponse(int code, String reason, String body) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Access-Control-Allow-Origin", APP_ORIGIN);
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        return new WebResourceResponse("text/plain", "utf-8", code, reason, headers,
                new ByteArrayInputStream(bytes));
    }

    private static String guessMime(String path) {
        String p = path.toLowerCase(Locale.US);
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".gif")) return "image/gif";
        if (p.endsWith(".mp4")) return "video/mp4";
        if (p.endsWith(".webm")) return "video/webm";
        if (p.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    private static boolean isTextMime(String mime) {
        return mime.startsWith("text/") || "application/json".equals(mime) || "image/svg+xml".equals(mime);
    }

    private void pushSafeInsetsToWeb() {
        if (webView == null) return;
        final String js = "try{var s=document.documentElement.style;"
                + "s.setProperty('--safe-top','" + safeTopDp + "px');"
                + "s.setProperty('--safe-bottom','" + safeBottomDp + "px');"
                + "s.setProperty('--safe-left','" + safeLeftDp + "px');"
                + "s.setProperty('--safe-right','" + safeRightDp + "px');"
                + "window.dispatchEvent(new Event('resize'));}catch(e){}";
        runOnUiThread(() -> {
            if (webView != null) webView.evaluateJavascript(js, null);
        });
    }

    private void applyImmersive(boolean enable) {
        immersive = enable;
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController ctrl = getWindow().getInsetsController();
            if (ctrl != null) {
                if (enable) {
                    ctrl.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                    ctrl.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                } else {
                    ctrl.show(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                }
            }
        } else {
            @SuppressWarnings("deprecation")
            int flags = enable
                    ? (View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION)
                    : View.SYSTEM_UI_FLAG_VISIBLE;
            getWindow().getDecorView().setSystemUiVisibility(flags);
        }
    }

    private final class AndroidBridge {
        @JavascriptInterface
        public String getVersion() {
            return APP_VERSION;
        }

        @JavascriptInterface
        public void copyText(String text) {
            runOnUiThread(() -> {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) {
                    cm.setPrimaryClip(ClipData.newPlainText("Puzzle Room", text == null ? "" : text));
                }
            });
        }

        @JavascriptInterface
        public void toggleFullscreen() {
            runOnUiThread(() -> applyImmersive(!immersive));
        }
    }
}
