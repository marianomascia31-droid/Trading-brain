package it.tradingbrain.app;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.view.WindowInsets;
import android.widget.FrameLayout;
import android.widget.Toast;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.time.Instant;
import java.util.Map;
import java.util.HashMap;
import java.util.Collections;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;

public final class MainActivity extends Activity {
    private static final String HOST = "trading-brain-p1h0.onrender.com";
    private static final Uri ORIGIN = Uri.parse("https://" + HOST);
    private static final int IMPORT = 81, EXPORT = 82, NOTIFICATIONS = 83;
    private static final long EXPORT_LIMIT = 48L * 1024 * 1024;
    private WebView web;
    private android.window.OnBackInvokedCallback systemBack;
    private WebMessagePort port;
    private ValueCallback<Uri[]> chooser;
    private File export;
    private FileOutputStream writing;
    private long written;
    private String notificationRoute, notificationPosition;
    private boolean resumed, bridgeReady;
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        setNotificationChannels();
        readNotice(getIntent());
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(16, 24, 39));
        if (Build.VERSION.SDK_INT >= 30) root.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 33) {
            systemBack = this::handleBack;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, systemBack);
        }
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setTextZoom(Math.round(100 * getResources().getConfiguration().fontScale));
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setUserAgentString(settings.getUserAgentString() + " TradingBrainAndroid/4.0.5");
        settings.setSupportMultipleWindows(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String path = uri.getPath();
                if (!trusted(uri) || !"GET".equals(request.getMethod()) || path == null) return null;
                if (path.equals("/")) path = "/index.html";
                if (!path.matches("/(?:index\\.html|mobile\\.css|manifest\\.webmanifest|pwa-assets\\.js|icons/[\\w-]+\\.png|src/(?:[\\w-]+/)*[\\w-]+\\.js)"))
                    return null;
                try {
                    String mime = path.endsWith(".js") ? "text/javascript" : path.endsWith(".png") ? "image/png" :
                        path.endsWith(".webmanifest") ? "application/manifest+json" : path.endsWith(".css") ? "text/css" : "text/html";
                    return new WebResourceResponse(mime, "UTF-8", 200, "OK",
                        responseHeaders(),
                        getAssets().open("web" + path));
                } catch (Exception missing) {
                    return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                        Collections.emptyMap(), new java.io.ByteArrayInputStream(new byte[0]));
                }
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!request.isForMainFrame()) return !"https".equals(uri.getScheme());
                if (trusted(uri)) return false;
                if ("https".equals(uri.getScheme()) && uri.getPort() == -1 && "id.ctrader.com".equals(uri.getHost())) return false;
                if ("https".equals(uri.getScheme())) toast("Indirizzo esterno non aperto nell’app. Per OAuth usa l’accesso cTrader.");
                return true;
            }
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) { closePort(); }
            @Override public void onPageFinished(WebView view, String url) {
                if (port == null && trusted(Uri.parse(url))) connectBridge();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (view.getUrl() == null || !trusted(Uri.parse(view.getUrl()))) return false;
                if (chooser != null) chooser.onReceiveValue(null);
                chooser = callback;
                Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE);
                pick.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"text/*","application/json","application/zip","application/octet-stream"});
                try { startActivityForResult(pick, IMPORT); }
                catch (RuntimeException error) { chooser.onReceiveValue(null); chooser = null; }
                return true;
            }
        });
        web.loadUrl(ORIGIN + "/");
    }

    private static boolean validCategory(String value) {
        return "market".equals(value) || "signals".equals(value) || "system".equals(value) || "test".equals(value);
    }
    private static boolean validRoute(String value) {
        return validCategory(value) || "macro".equals(value) || "connection".equals(value) ||
            "capital".equals(value) || "notifications".equals(value) || "monitor".equals(value);
    }
    private static Map<String,String> responseHeaders() {
        Map<String,String> headers = new HashMap<>();
        headers.put("X-Content-Type-Options","nosniff");
        headers.put("Referrer-Policy","no-referrer");
        headers.put("Content-Security-Policy","frame-src 'none'; object-src 'none'; base-uri 'self'");
        return headers;
    }
    private boolean trusted(Uri uri) {
        return uri != null && "https".equals(uri.getScheme()) && HOST.equals(uri.getHost()) &&
            (uri.getPort() == -1 || uri.getPort() == 443) && uri.getUserInfo() == null;
    }
    private void connectBridge() {
        closePort();
        WebMessagePort[] channels = web.createWebMessageChannel();
        WebMessagePort local = channels[0];
        port = local;
        local.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override public void onMessage(WebMessagePort from, WebMessage message) {
                if (port == from && web.getUrl() != null && trusted(Uri.parse(web.getUrl()))) handle(message.getData());
            }
        });
        web.postWebMessage(new WebMessage("TradingBrainAndroid", new WebMessagePort[]{channels[1]}), ORIGIN);
    }
    private void closePort() { bridgeReady = false; if (port != null) { port.close(); port = null; } }
    private void send(JSONObject payload) { if (port != null) port.postMessage(new WebMessage(payload.toString())); }
    private void sendStatus(String type, String value) {
        try { send(new JSONObject().put("type", type).put("value", value)); } catch (Exception ignored) { }
    }
    private void toast(String message) { Toast.makeText(this, message, Toast.LENGTH_SHORT).show(); }
    private boolean notifyAllowed() {
        return getSystemService(NotificationManager.class).areNotificationsEnabled() &&
            (Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED);
    }
    private void permissionStatus() { sendStatus("permission", notifyAllowed() ? "granted" : "denied"); }
    private void setNotificationChannels() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("signals", "Segnali e posizioni", NotificationManager.IMPORTANCE_DEFAULT));
        manager.createNotificationChannel(new NotificationChannel("test", "Notifica di prova", NotificationManager.IMPORTANCE_HIGH));
        manager.createNotificationChannel(new NotificationChannel("market", "Calendario e mercato", NotificationManager.IMPORTANCE_DEFAULT));
        manager.createNotificationChannel(new NotificationChannel("system", "Rischio e connessione", NotificationManager.IMPORTANCE_HIGH));
    }
    private boolean notifyEvent(JSONObject data) throws Exception {
        if (!notifyAllowed()) return false;
        String id = data.getString("id"), category = data.optString("channel");
        if (id.isEmpty() || id.length() > 350 || !validCategory(category)) return false;
        NotificationChannel selectedChannel = getSystemService(NotificationManager.class).getNotificationChannel(category);
        if (selectedChannel == null || selectedChannel.getImportance() == NotificationManager.IMPORTANCE_NONE) {
            throw new IllegalStateException("Canale notifiche disattivato nelle impostazioni Android.");
        }
        android.content.SharedPreferences seen = getSharedPreferences("alerts", MODE_PRIVATE);
        String recent = seen.getString("recent","");
        String safe = Base64.encodeToString(java.security.MessageDigest.getInstance("SHA-256")
            .digest(id.getBytes(java.nio.charset.StandardCharsets.UTF_8)), Base64.NO_WRAP);
        if (recent.contains(safe)) return true;
        if (recent.length() > 13000) recent = recent.substring(4400);

        String destination = data.optString("route", category);
        Intent show = new Intent(this, MainActivity.class).setAction("it.tradingbrain.OPEN_NOTICE")
            .putExtra("section", validRoute(destination) ? destination : category);
        String position = data.optString("positionId", "");
        if (!position.isEmpty() && position.length() <= 240) show.putExtra("position", position);
        if (Build.VERSION.SDK_INT >= 29) show.setIdentifier(safe);
        PendingIntent route = PendingIntent.getActivity(this, id.hashCode(), show, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String title = bounded(data.getString("title"),100), body = bounded(data.getString("body"),600);
        Notification notification = new Notification.Builder(this, category).setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title).setContentText(body).setStyle(new Notification.BigTextStyle().bigText(body))
            .setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE).setContentIntent(route)
            .setWhen(Instant.now().toEpochMilli()).build();
        getSystemService(NotificationManager.class).notify(safe, 1, notification);
        seen.edit().putString("recent", recent + safe + "\n").apply();
        return true;
    }
    private static String bounded(String value, int max) { return value.substring(0, Math.min(value.length(), max)); }
    private boolean exporting;

    private void deliverWhenFocused(WebMessagePort expected, JSONObject data, long deadline) {
        if (port == null || port != expected || isFinishing() || web.getUrl() == null ||
                !trusted(Uri.parse(web.getUrl()))) return;
        if ((!resumed || !hasWindowFocus()) && android.os.SystemClock.uptimeMillis() < deadline) {
            web.postDelayed(() -> deliverWhenFocused(expected, data, deadline), 100);
            return;
        }
        boolean delivered = false;
        String reason = "Trading Brain deve essere in primo piano per ricevere notifiche locali.";
        if (resumed && hasWindowFocus()) {
            try {
                delivered = notifyEvent(data);
                if (!delivered) reason = "Controlla il permesso e il canale notifiche nelle impostazioni Android.";
            } catch (IllegalStateException error) { reason = error.getMessage(); }
            catch (Exception ignored) { reason = "Android non ha consegnato la notifica."; }
        }
        try {
            send(new JSONObject().put("type","notifyAck").put("id",data.optString("id"))
                .put("ok",delivered).put("reason",reason));
        } catch (Exception ignored) { }
    }

    private void handle(String raw) {
        if (raw == null || raw.length() > 210000) return;
        String kind = "";
        try {
            JSONObject data = new JSONObject(raw);
            kind = data.getString("type");
            switch (kind) {
                case "hello": bridgeReady = true; permissionStatus(); sendRoute(); break;
                case "notify":
                    deliverWhenFocused(port, data, android.os.SystemClock.uptimeMillis() + 2500);
                    break;
                case "askPermission":
                    if (Build.VERSION.SDK_INT >= 33 && !notifyAllowed())
                        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATIONS);
                    else sendStatus("permissionResult", notifyAllowed() ? "granted" : "denied");
                    break;
                case "notificationSettings":
                    boolean opened = false;
                    if (resumed && hasWindowFocus()) {
                        try {
                            startActivity(new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                                .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getPackageName()));
                            opened = true;
                        } catch (RuntimeException ignored) { }
                    }
                    send(new JSONObject().put("type","actionAck").put("id",data.optString("id"))
                        .put("ok",opened).put("reason","Apri le impostazioni notifiche di Trading Brain in Android."));
                    break;
                case "copyTrade":
                case "openCtrader":
                    boolean actionOk = false;
                    String actionReason = "Azione Android non disponibile";
                    if (hasWindowFocus() && kind.equals("copyTrade")) {
                        String text = data.optString("text", "");
                        if (!text.isEmpty() && text.length() <= 8000) {
                            getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Scheda Trading Brain", text));
                            actionOk = true;
                        }
                    } else if (hasWindowFocus()) {
                        for (String packageName : new String[]{"com.pepperstoneuk.ct", "com.spotware.ct"}) {
                            Intent launch = getPackageManager().getLaunchIntentForPackage(packageName);
                            if (launch == null) continue;
                            try { startActivity(launch); actionOk = true; break; }
                            catch (android.content.ActivityNotFoundException | SecurityException ignored) { }
                        }
                        actionReason = "cTrader non rilevato. Puoi copiare i livelli e aprirlo manualmente.";
                    }
                    send(new JSONObject().put("type", "actionAck").put("id", data.optString("id"))
                        .put("ok", actionOk).put("reason", actionReason));
                    break;
                case "exportStart":
                    if (!hasWindowFocus() || exporting || writing != null) throw new IllegalStateException();
                    export = File.createTempFile("tb-export-", ".bin",getCacheDir());
                    writing = new FileOutputStream(export);
                    written = 0;
                    sendStatus("exportAck", "start");
                    break;
                case "exportChunk":
                    if (writing == null) throw new IllegalStateException();
                    byte[] bytes = Base64.decode(data.getString("data"), Base64.NO_WRAP);
                    if (written + bytes.length > EXPORT_LIMIT) throw new IllegalStateException();
                    writing.write(bytes);
                    written += bytes.length;
                    sendStatus("exportAck", "chunk");
                    break;
                case "exportFinish":
                    if (writing == null || written <= 0) throw new IllegalStateException();
                    writing.close();
                    writing = null;
                    String filename = data.getString("name");
                    if (!filename.matches("[a-zA-Z0-9._-]{1,90}\\.(?:csv|zip|json)")) throw new IllegalStateException();
                    exporting = true;
                    Intent create = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                        .setType(filename.endsWith(".zip") ? "application/zip" : filename.endsWith(".json") ? "application/json" : "text/csv")
                        .addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_TITLE, filename);
                    startActivityForResult(create, EXPORT);
                    sendStatus("exportAck", "finish");
                    break;
                case "exportAbort":
                    if (!exporting) deleteExport();
                    break;
                default: break;
            }
        } catch (Exception error) {
            if (kind.startsWith("export") && (!exporting || "exportFinish".equals(kind))) {
                exporting = false;
                deleteExport();
                sendStatus("exportAck", "error");
                toast("Impossibile preparare il file.");
            }
        }
    }
    private void deleteExport() {
        if (writing != null) try { writing.close(); } catch (Exception ignored) { }
        writing = null;
        if (export != null) export.delete();
        export = null;
    }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request,result,data);
        if (request == IMPORT && chooser != null) {
            Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
            chooser.onReceiveValue(uri != null && "content".equals(uri.getScheme()) ? new Uri[]{uri} : null);
            chooser = null;
        }
        if (request == EXPORT) {
            File source = export;
            Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
            export = null;
            exporting = false;
            if (source == null) return;
            if (uri == null) { source.delete(); return; }
            io.execute(() -> {
                boolean ok;
                try (InputStream input = new java.io.FileInputStream(source); OutputStream out = getContentResolver().openOutputStream(uri)) {
                    if (out == null) throw new java.io.IOException();
                    byte[] bytes = new byte[16384];
                    for (int n; (n = input.read(bytes)) != -1;) out.write(bytes, 0, n);
                    ok = true;
                } catch (Exception error) { ok = false; }
                source.delete();
                final boolean saved = ok;
                runOnUiThread(() -> toast(saved ? "File salvato." : "Salvataggio non riuscito."));
            });
        }
    }
    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] result) {
        super.onRequestPermissionsResult(request,permissions,result);
        if (request == NOTIFICATIONS) sendStatus("permissionResult", notifyAllowed() ? "granted" : "denied");
    }
    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        readNotice(intent);
        sendRoute();
    }
    private void readNotice(Intent intent) {
        notificationRoute = "it.tradingbrain.OPEN_NOTICE".equals(intent.getAction()) ? intent.getStringExtra("section") : null;
        notificationPosition = notificationRoute == null ? null : intent.getStringExtra("position");
    }
    private void sendRoute() {
        if (port != null && bridgeReady && validRoute(notificationRoute)) {
            try {
                JSONObject notice = new JSONObject().put("type","section").put("value",notificationRoute);
                if (notificationPosition != null && notificationPosition.length() <= 240) notice.put("positionId",notificationPosition);
                send(notice);
                notificationRoute = notificationPosition = null;
            } catch (Exception ignored) { }
        }
    }
    @Override protected void onResume() { super.onResume(); resumed = true; if (web != null) web.onResume(); permissionStatus(); }
    @Override protected void onPause() { resumed = false; CookieManager.getInstance().flush(); if (web != null) web.onPause(); super.onPause(); }
    @Override public void onBackPressed() { handleBack(); }
    private void handleBack() {
        if (web.getUrl() != null && trusted(Uri.parse(web.getUrl()))) {
            web.evaluateJavascript("typeof window.tradingBrainBack === 'function' && window.tradingBrainBack()", handled -> {
                if (!"true".equals(handled) && !isFinishing()) finish();
            });
        } else if (web.canGoBack()) web.goBack(); else super.onBackPressed();
    }
    @Override protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= 33 && systemBack != null) getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(systemBack);
        closePort();
        deleteExport();
        io.shutdown();
        web.destroy();
        super.onDestroy();
    }
}
