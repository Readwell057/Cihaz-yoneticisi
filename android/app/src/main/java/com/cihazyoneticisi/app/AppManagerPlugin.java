package com.cihazyoneticisi.app;

import android.Manifest;
import android.app.Activity;
import android.app.AppOpsManager;
import android.app.usage.StorageStats;
import android.app.usage.StorageStatsManager;
import android.os.Process;
import android.os.UserHandle;
import android.os.storage.StorageManager;
import android.app.DownloadManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.PermissionInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.drawable.Drawable;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.Window;

import androidx.activity.result.ActivityResult;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.Deflater;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

@CapacitorPlugin(
    name = "AppManager",
    permissions = {
        @Permission(alias = "storage", strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class AppManagerPlugin extends Plugin {

    private static final String BACKUP_FOLDER = "AppManager_Backups";
    private static final String CHANNEL_ID = "backups";
    private static final String APK_MIME = "application/vnd.android.package-archive";
    private static final int ICON_SIZE = 96;

    private final ExecutorService executor = Executors.newFixedThreadPool(3);

    @Override
    protected void handleOnDestroy() {
        executor.shutdown();
    }

    private interface Task {
        void run() throws Exception;
    }

    /** İşi arka planda çalıştırır; hata olursa çağrıyı reddeder. */
    private void background(PluginCall call, Task task) {
        executor.execute(() -> {
            try {
                task.run();
            } catch (PackageManager.NameNotFoundException e) {
                call.reject("Uygulama bulunamadı", "NOT_FOUND");
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : e.toString(), e);
            }
        });
    }

    private PackageManager pm() {
        return getContext().getPackageManager();
    }

    private String requirePackage(PluginCall call) {
        String pkg = call.getString("packageName");
        if (pkg == null || pkg.isEmpty()) {
            call.reject("packageName gerekli");
            return null;
        }
        return pkg;
    }

    // ---------------------------------------------------------------- Listeleme

    @PluginMethod
    public void getApps(PluginCall call) {
        background(call, () -> {
            JSArray apps = new JSArray();
            for (PackageInfo info : pm().getInstalledPackages(0)) {
                if (info.applicationInfo == null) continue;
                apps.put(summary(info));
            }
            JSObject result = new JSObject();
            result.put("apps", apps);
            call.resolve(result);
        });
    }

    // Uygulama adını ve açılabilirliğini okumak yavaştır; sürüm değişmedikçe saklanır
    private final Map<String, Object[]> labelCache = new ConcurrentHashMap<>();

    private Object[] labelOf(PackageInfo info) {
        ApplicationInfo ai = info.applicationInfo;
        String key = info.packageName + "|" + info.lastUpdateTime + "|" + ai.enabled + "|" + Locale.getDefault();
        Object[] cached = labelCache.get(key);
        if (cached == null) {
            cached = new Object[] {
                String.valueOf(ai.loadLabel(pm())),
                pm().getLaunchIntentForPackage(info.packageName) != null
            };
            labelCache.put(key, cached);
        }
        return cached;
    }

    private JSObject summary(PackageInfo info) {
        ApplicationInfo ai = info.applicationInfo;
        JSObject app = new JSObject();
        app.put("packageName", info.packageName);
        Object[] label = labelOf(info);
        app.put("name", (String) label[0]);
        app.put("versionName", info.versionName != null ? info.versionName : "-");
        app.put("versionCode", PackageInfoCompat.getLongVersionCode(info));
        long size = 0;
        List<File> files = apkFiles(ai);
        for (File f : files) size += f.length();
        app.put("size", size);
        app.put("splitCount", Math.max(0, files.size() - 1));
        app.put("firstInstall", info.firstInstallTime);
        app.put("lastUpdate", info.lastUpdateTime);
        app.put("system", (ai.flags & ApplicationInfo.FLAG_SYSTEM) != 0);
        app.put("updatedSystem", (ai.flags & ApplicationInfo.FLAG_UPDATED_SYSTEM_APP) != 0);
        app.put("enabled", ai.enabled);
        app.put("launchable", (boolean) (Boolean) label[1]);
        app.put("isSelf", info.packageName.equals(getContext().getPackageName()));
        File icon = iconFile(info);
        app.put("icon", icon.exists() ? icon.getAbsolutePath() : "");
        return app;
    }

    private List<File> apkFiles(ApplicationInfo ai) {
        List<File> files = new ArrayList<>();
        if (ai.sourceDir != null) files.add(new File(ai.sourceDir));
        if (ai.splitSourceDirs != null) {
            for (String path : ai.splitSourceDirs) files.add(new File(path));
        }
        return files;
    }

    // ---------------------------------------------------------------- İkonlar

    private File iconFile(PackageInfo info) {
        File dir = new File(getContext().getCacheDir(), "icons");
        return new File(dir, info.packageName + "_" + info.lastUpdateTime + ".png");
    }

    /** İkonları PNG olarak önbelleğe yazar ve dosya yollarını döndürür. */
    @PluginMethod
    public void getIcons(PluginCall call) {
        JSArray packages = call.getArray("packages");
        if (packages == null) {
            call.reject("packages gerekli");
            return;
        }
        background(call, () -> {
            JSObject icons = new JSObject();
            for (int i = 0; i < packages.length(); i++) {
                String pkg = packages.getString(i);
                try {
                    PackageInfo info = pm().getPackageInfo(pkg, 0);
                    File file = iconFile(info);
                    if (!file.exists()) writeIcon(info.applicationInfo.loadIcon(pm()), file);
                    icons.put(pkg, file.getAbsolutePath());
                } catch (Exception ignored) {
                    // İkonu okunamayan uygulama arayüzde harf simgesiyle gösterilir
                }
            }
            JSObject result = new JSObject();
            result.put("icons", icons);
            call.resolve(result);
        });
    }

    private void writeIcon(Drawable drawable, File file) throws IOException {
        File dir = file.getParentFile();
        if (dir != null && !dir.exists() && !dir.mkdirs() && !dir.exists()) {
            throw new IOException("İkon klasörü oluşturulamadı");
        }
        Bitmap bitmap = Bitmap.createBitmap(ICON_SIZE, ICON_SIZE, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        drawable.setBounds(0, 0, ICON_SIZE, ICON_SIZE);
        drawable.draw(canvas);
        File temp = File.createTempFile("icon", ".tmp", dir);
        try (OutputStream out = new FileOutputStream(temp)) {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, out);
        } finally {
            bitmap.recycle();
        }
        if (!temp.renameTo(file)) temp.delete();
    }

    // ---------------------------------------------------------------- Detaylar

    @PluginMethod
    public void getDetails(PluginCall call) {
        String pkg = requirePackage(call);
        if (pkg == null) return;
        background(call, () -> {
            PackageInfo info = pm().getPackageInfo(pkg, PackageManager.GET_PERMISSIONS);
            JSObject app = summary(info);
            app.put("targetSdk", info.applicationInfo.targetSdkVersion);
            app.put("minSdk", info.applicationInfo.minSdkVersion);
            app.put("installer", installerName(pkg));

            JSArray permissions = new JSArray();
            if (info.requestedPermissions != null) {
                for (int i = 0; i < info.requestedPermissions.length; i++) {
                    String name = info.requestedPermissions[i];
                    JSObject p = new JSObject();
                    p.put("name", name);
                    p.put("label", permissionLabel(name));
                    boolean granted = info.requestedPermissionsFlags != null
                        && (info.requestedPermissionsFlags[i] & PackageInfo.REQUESTED_PERMISSION_GRANTED) != 0;
                    p.put("granted", granted);
                    permissions.put(p);
                }
            }
            app.put("permissions", permissions);
            call.resolve(app);
        });
    }

    private String permissionLabel(String name) {
        try {
            PermissionInfo info = pm().getPermissionInfo(name, 0);
            return String.valueOf(info.loadLabel(pm()));
        } catch (PackageManager.NameNotFoundException e) {
            return name.substring(name.lastIndexOf('.') + 1);
        }
    }

    @SuppressWarnings("deprecation")
    private String installerName(String pkg) {
        try {
            String installer = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                ? pm().getInstallSourceInfo(pkg).getInstallingPackageName()
                : pm().getInstallerPackageName(pkg);
            if (installer == null) return "";
            try {
                return String.valueOf(pm().getApplicationInfo(installer, 0).loadLabel(pm()));
            } catch (PackageManager.NameNotFoundException e) {
                return installer;
            }
        } catch (Exception e) {
            return "";
        }
    }

    // ---------------------------------------------------------------- Eylemler

    @PluginMethod
    public void openApp(PluginCall call) {
        String pkg = requirePackage(call);
        if (pkg == null) return;
        Intent intent = pm().getLaunchIntentForPackage(pkg);
        if (intent == null) {
            call.reject("Bu uygulamanın açılabilir bir ekranı yok veya devre dışı");
            return;
        }
        start(call, intent);
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        String pkg = requirePackage(call);
        if (pkg == null) return;
        start(call, new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.fromParts("package", pkg, null)));
    }

    private void start(PluginCall call, Intent intent) {
        try {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException | SecurityException e) {
            call.reject("Ekran açılamadı: " + e.getMessage());
        }
    }

    @PluginMethod
    public void uninstall(PluginCall call) {
        String pkg = requirePackage(call);
        if (pkg == null) return;
        try {
            ApplicationInfo ai = pm().getApplicationInfo(pkg, 0);
            boolean system = (ai.flags & ApplicationInfo.FLAG_SYSTEM) != 0;
            boolean updated = (ai.flags & ApplicationInfo.FLAG_UPDATED_SYSTEM_APP) != 0;
            if (system && !updated) {
                call.reject("Sistem uygulamaları kaldırılamaz. Sistem Ayarları'ndan devre dışı bırakabilirsiniz.");
                return;
            }
            call.getData().put("wasUpdatedSystem", updated);
            Intent intent = new Intent(Intent.ACTION_DELETE, Uri.fromParts("package", pkg, null));
            intent.putExtra(Intent.EXTRA_RETURN_RESULT, true);
            startActivityForResult(call, intent, "uninstallResult");
        } catch (PackageManager.NameNotFoundException e) {
            call.reject("Uygulama bulunamadı", "NOT_FOUND");
        } catch (ActivityNotFoundException e) {
            call.reject("Kaldırma ekranı açılamadı");
        }
    }

    @ActivityCallback
    private void uninstallResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        String pkg = call.getString("packageName");
        boolean wasUpdatedSystem = Boolean.TRUE.equals(call.getBoolean("wasUpdatedSystem", false));
        boolean removed = result.getResultCode() == Activity.RESULT_OK;
        try {
            ApplicationInfo ai = pm().getApplicationInfo(pkg, 0);
            if (wasUpdatedSystem && (ai.flags & ApplicationInfo.FLAG_UPDATED_SYSTEM_APP) == 0) {
                removed = true;
            }
        } catch (PackageManager.NameNotFoundException e) {
            removed = true;
        }
        JSObject data = new JSObject();
        data.put("removed", removed);
        call.resolve(data);
    }

    // ---------------------------------------------------------------- Yedekleme

    @PluginMethod
    public void exportApk(PluginCall call) {
        if (requirePackage(call) == null) return;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "storagePermissionResult");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            PermissionState state = getPermissionState("notifications");
            if (state == PermissionState.PROMPT || state == PermissionState.PROMPT_WITH_RATIONALE) {
                requestPermissionForAlias("notifications", call, "notificationPermissionResult");
                return;
            }
        }
        doExport(call);
    }

    @PermissionCallback
    private void storagePermissionResult(PluginCall call) {
        if (getPermissionState("storage") == PermissionState.GRANTED) {
            doExport(call);
        } else {
            call.reject("Yedekleme için depolama izni gerekli");
        }
    }

    @PermissionCallback
    private void notificationPermissionResult(PluginCall call) {
        // Bildirim izni reddedilse de yedekleme yapılır
        doExport(call);
    }

    private void doExport(PluginCall call) {
        String pkg = call.getString("packageName");
        background(call, () -> {
            PackageInfo info = pm().getPackageInfo(pkg, 0);
            String fileName = backupName(info);
            String savedName = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? saveWithMediaStore(info.applicationInfo, fileName)
                : saveLegacy(info.applicationInfo, fileName);
            notifyBackup(savedName);

            JSObject result = new JSObject();
            result.put("fileName", savedName);
            result.put("location", "Downloads/" + BACKUP_FOLDER);
            result.put("split", isSplit(info.applicationInfo));
            call.resolve(result);
        });
    }

    private boolean isSplit(ApplicationInfo ai) {
        return ai.splitSourceDirs != null && ai.splitSourceDirs.length > 0;
    }

    /** UygulamaAdi_Surum.apk (parçalı uygulamalarda .apks) */
    private String backupName(PackageInfo info) {
        String label = String.valueOf(info.applicationInfo.loadLabel(pm()));
        String base = label + "_" + (info.versionName != null ? info.versionName : "0");
        base = base.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        if (base.length() > 80) base = base.substring(0, 80);
        return base + (isSplit(info.applicationInfo) ? ".apks" : ".apk");
    }

    /**
     * Tek parçalı uygulamada kaynak APK'yı kopyalar. Parçalı (split) uygulamada
     * yalnızca base.apk kurulamayacağı için tüm parçaları tek arşive koyar.
     */
    private void writePackage(ApplicationInfo ai, OutputStream out) throws IOException {
        if (!isSplit(ai)) {
            copy(new File(ai.sourceDir), out);
            return;
        }
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            zip.setLevel(Deflater.NO_COMPRESSION);
            for (File file : apkFiles(ai)) {
                zip.putNextEntry(new ZipEntry(file.getName()));
                copy(file, zip);
                zip.closeEntry();
            }
        }
    }

    private void copy(File source, OutputStream out) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        try (InputStream in = new FileInputStream(source)) {
            int read;
            while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
        }
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.Q)
    private String saveWithMediaStore(ApplicationInfo ai, String fileName) throws IOException {
        ContentResolver resolver = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
        values.put(MediaStore.MediaColumns.MIME_TYPE,
            isSplit(ai) ? "application/octet-stream" : APK_MIME);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH,
            Environment.DIRECTORY_DOWNLOADS + "/" + BACKUP_FOLDER);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);

        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (uri == null) throw new IOException("Downloads klasöründe dosya oluşturulamadı");
        try {
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) throw new IOException("Dosya yazılamadı");
                writePackage(ai, out);
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(uri, done, null, null);
        } catch (IOException | RuntimeException e) {
            resolver.delete(uri, null, null);
            throw e;
        }

        // Aynı ad varsa sistem " (1)" ekleyebilir; gerçek adı oku
        try (android.database.Cursor cursor = resolver.query(uri,
                new String[] { MediaStore.MediaColumns.DISPLAY_NAME }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) return cursor.getString(0);
        }
        return fileName;
    }

    @SuppressWarnings("deprecation")
    private String saveLegacy(ApplicationInfo ai, String fileName) throws IOException {
        File dir = new File(Environment.getExternalStoragePublicDirectory(
            Environment.DIRECTORY_DOWNLOADS), BACKUP_FOLDER);
        if (!dir.exists() && !dir.mkdirs()) throw new IOException("Yedek klasörü oluşturulamadı");
        int dot = fileName.lastIndexOf('.');
        File target = new File(dir, fileName);
        for (int i = 1; target.exists(); i++) {
            target = new File(dir, fileName.substring(0, dot) + " (" + i + ")" + fileName.substring(dot));
        }
        try (OutputStream out = new FileOutputStream(target)) {
            writePackage(ai, out);
        } catch (IOException e) {
            target.delete();
            throw e;
        }
        MediaScannerConnection.scanFile(getContext(), new String[] { target.getAbsolutePath() }, null, null);
        return target.getName();
    }

    private void notifyBackup(String fileName) {
        Context context = getContext();
        NotificationManagerCompat manager = NotificationManagerCompat.from(context);
        if (!manager.areNotificationsEnabled()) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.getSystemService(NotificationManager.class).createNotificationChannel(
                new NotificationChannel(CHANNEL_ID, "APK yedekleri", NotificationManager.IMPORTANCE_DEFAULT));
        }
        PendingIntent open = PendingIntent.getActivity(context, 0,
            new Intent(DownloadManager.ACTION_VIEW_DOWNLOADS), PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_backup)
            .setContentTitle("APK yedeklendi")
            .setContentText("Downloads/" + BACKUP_FOLDER + "/" + fileName)
            .setStyle(new NotificationCompat.BigTextStyle()
                .bigText("Downloads/" + BACKUP_FOLDER + "/" + fileName))
            .setContentIntent(open)
            .setAutoCancel(true);
        try {
            manager.notify(fileName.hashCode(), builder.build());
        } catch (SecurityException ignored) {
            // İzin geri alınmış olabilir; yedek yine de kaydedildi
        }
    }

    // ---------------------------------------------------------------- Paylaşım

    @PluginMethod
    public void shareApk(PluginCall call) {
        String pkg = requirePackage(call);
        if (pkg == null) return;
        background(call, () -> {
            PackageInfo info = pm().getPackageInfo(pkg, 0);
            File dir = new File(getContext().getCacheDir(), "shared");
            if (!dir.exists() && !dir.mkdirs()) throw new IOException("Geçici klasör oluşturulamadı");

            // Eski paylaşım kopyalarını temizle (alıcının okuması bitmiş olsun diye 1 saat bekle)
            File[] old = dir.listFiles();
            if (old != null) {
                for (File f : old) {
                    if (System.currentTimeMillis() - f.lastModified() > 3600_000L) f.delete();
                }
            }

            File target = new File(dir, backupName(info));
            try (OutputStream out = new FileOutputStream(target)) {
                writePackage(info.applicationInfo, out);
            }
            Uri uri = FileProvider.getUriForFile(getContext(),
                getContext().getPackageName() + ".fileprovider", target);

            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType(isSplit(info.applicationInfo) ? "application/octet-stream" : APK_MIME);
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.setClipData(ClipData.newRawUri(target.getName(), uri));
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(send, "APK paylaş");
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

            getActivity().runOnUiThread(() -> start(call, chooser));
        });
    }

    // ---------------------------------------------------------------- Gerçek boyutlar

    @SuppressWarnings("deprecation")
    private boolean hasUsageAccess() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        AppOpsManager ops = (AppOpsManager) getContext().getSystemService(Context.APP_OPS_SERVICE);
        int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
            ? ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), getContext().getPackageName())
            : ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), getContext().getPackageName());
        return mode == AppOpsManager.MODE_ALLOWED;
    }

    @PluginMethod
    public void usageAccess(PluginCall call) {
        JSObject result = new JSObject();
        result.put("granted", hasUsageAccess());
        call.resolve(result);
    }

    @PluginMethod
    public void requestUsageAccess(PluginCall call) {
        start(call, new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS,
            Uri.parse("package:" + getContext().getPackageName())));
    }

    /** Uygulama, veri ve önbellek boyutları (Kullanım erişimi izni gerekir). */
    @PluginMethod
    public void getSizes(PluginCall call) {
        if (!hasUsageAccess()) {
            call.reject("Kullanım erişimi verilmemiş", "NO_ACCESS");
            return;
        }
        background(call, () -> {
            StorageStatsManager manager =
                (StorageStatsManager) getContext().getSystemService(Context.STORAGE_STATS_SERVICE);
            UserHandle user = Process.myUserHandle();
            JSObject sizes = new JSObject();
            for (PackageInfo info : pm().getInstalledPackages(0)) {
                try {
                    StorageStats stats = manager.queryStatsForPackage(StorageManager.UUID_DEFAULT, info.packageName, user);
                    long cache = stats.getCacheBytes();
                    JSObject entry = new JSObject();
                    entry.put("app", stats.getAppBytes());
                    entry.put("data", Math.max(0L, stats.getDataBytes() - cache));
                    entry.put("cache", cache);
                    entry.put("total", stats.getAppBytes() + stats.getDataBytes());
                    sizes.put(info.packageName, entry);
                } catch (Exception ignored) {
                    // Bu uygulamanın boyutu okunamadı; APK boyutu gösterilir
                }
            }
            JSObject result = new JSObject();
            result.put("sizes", sizes);
            call.resolve(result);
        });
    }

    // ---------------------------------------------------------------- Yardımcılar

    @PluginMethod
    public void copyText(PluginCall call) {
        String text = call.getString("text", "");
        getActivity().runOnUiThread(() -> {
            ClipboardManager clipboard =
                (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
            clipboard.setPrimaryClip(ClipData.newPlainText("Paket adı", text));
            call.resolve();
        });
    }

    /** Durum ve gezinme çubuklarını arayüz temasına uydurur. */
    @PluginMethod
    @SuppressWarnings("deprecation")
    public void setTheme(PluginCall call) {
        boolean dark = Boolean.TRUE.equals(call.getBoolean("dark", true));
        getActivity().runOnUiThread(() -> {
            Window window = getActivity().getWindow();
            int color = Color.parseColor(dark ? "#121416" : "#F4F5F6");
            window.getDecorView().setBackgroundColor(color);
            window.setStatusBarColor(color);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) window.setNavigationBarColor(color);
            WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(window, window.getDecorView());
            controller.setAppearanceLightStatusBars(!dark);
            controller.setAppearanceLightNavigationBars(!dark);
            call.resolve();
        });
    }
}
