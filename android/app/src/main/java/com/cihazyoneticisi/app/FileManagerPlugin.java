package com.cihazyoneticisi.app;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.database.Cursor;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.drawable.Drawable;
import android.media.MediaScannerConnection;
import android.media.ThumbnailUtils;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.StatFs;
import android.util.Size;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.Window;
import android.webkit.MimeTypeMap;

import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.PriorityQueue;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingDeque;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(
    name = "FileManager",
    permissions = {
        @Permission(alias = "storage", strings = {
            Manifest.permission.READ_EXTERNAL_STORAGE,
            Manifest.permission.WRITE_EXTERNAL_STORAGE
        })
    }
)
public class FileManagerPlugin extends Plugin {

    private static final String TRASH = ".dy_cop";
    private static final String ORIGIN = ".dy_kaynak";
    private static final int MAX_RESULTS = 1000;
    private static final int MAX_TEXT = 1024 * 1024;
    private static final int THUMB = 192;
    private static final int MAX_CATEGORY = 3000;

    private static final Set<String> IMAGES = set("jpg", "jpeg", "png", "gif", "webp", "bmp", "heic", "heif");
    private static final Set<String> VIDEOS = set("mp4", "mkv", "avi", "mov", "webm", "3gp", "m4v");
    private static final Set<String> AUDIO = set("mp3", "m4a", "aac", "wav", "ogg", "opus", "flac", "amr");
    private static final Set<String> DOCUMENTS = set("pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt",
        "csv", "odt", "ods", "odp", "rtf", "md", "epub");
    private static final Set<String> ARCHIVES = set("zip", "rar", "7z", "tar", "gz");
    private static final Set<String> APKS = set("apk", "apks", "xapk");

    // Uzun işlemler sırayla; listeleme ve küçük resimler bunları beklemez
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ExecutorService reader = Executors.newFixedThreadPool(3);
    private final AtomicBoolean cancelled = new AtomicBoolean(false);
    private final ExecutorService scanner = Executors.newSingleThreadExecutor();
    private final AtomicBoolean scanning = new AtomicBoolean(false);
    private static final String[] KINDS = { "image", "video", "audio", "document", "archive", "apk", "other" };
    private static final int TOP_PER_KIND = 100;

    private static final class Entry {
        final File file;
        final long size;

        Entry(File file, long size) {
            this.file = file;
            this.size = size;
        }
    }
    // Küçük resimlerde en son istenen (ekranda görünen) önce hazırlanır
    private final ExecutorService thumbs = new ThreadPoolExecutor(3, 3, 0L, TimeUnit.MILLISECONDS,
        new LinkedBlockingDeque<Runnable>() {
            @Override
            public boolean offer(Runnable task) {
                return offerFirst(task);
            }
        });

    private static Set<String> set(String... values) {
        return new HashSet<>(Arrays.asList(values));
    }

    private interface Task {
        void run() throws Exception;
    }

    private void run(ExecutorService executor, PluginCall call, Task task) {
        executor.execute(() -> {
            try {
                task.run();
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : e.toString(), e);
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        cancelled.set(true);
        worker.shutdown();
        reader.shutdown();
        thumbs.shutdown();
        scanner.shutdown();
    }

    // ---------------------------------------------------------------- İzin

    private boolean granted() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) return Environment.isExternalStorageManager();
        return getPermissionState("storage") == PermissionState.GRANTED;
    }

    private void resolveAccess(PluginCall call) {
        JSObject result = new JSObject();
        result.put("granted", granted());
        call.resolve(result);
    }

    @PluginMethod
    public void hasAccess(PluginCall call) {
        resolveAccess(call);
    }

    @PluginMethod
    public void requestAccess(PluginCall call) {
        if (granted()) {
            resolveAccess(call);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                    Uri.parse("package:" + getContext().getPackageName())));
            } catch (ActivityNotFoundException e) {
                getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
            }
            resolveAccess(call);
        } else {
            requestPermissionForAlias("storage", call, "storageResult");
        }
    }

    @PermissionCallback
    private void storageResult(PluginCall call) {
        resolveAccess(call);
    }

    // ---------------------------------------------------------------- Yol güvenliği

    /** Dahili depolama ve takılı SD kartların kök klasörleri. */
    private List<File> roots() {
        List<File> roots = new ArrayList<>();
        roots.add(Environment.getExternalStorageDirectory());
        for (File dir : getContext().getExternalFilesDirs(null)) {
            if (dir == null) continue;
            String path = dir.getAbsolutePath();
            int index = path.indexOf("/Android/");
            if (index <= 0) continue;
            File root = new File(path.substring(0, index));
            if (!roots.contains(root)) roots.add(root);
        }
        return roots;
    }

    /** Yalnızca depolama birimleri içindeki yollara izin verir. */
    private File safe(String path) throws IOException {
        if (path == null || path.isEmpty()) throw new IOException("Yol gerekli");
        File file = new File(path);
        for (File root : roots()) {
            if (FileOps.isInside(file, root)) return file;
        }
        throw new IOException("Bu konuma erişilemez");
    }

    /** Değiştirilecek öğe: var olmalı ve depolamanın kökü olmamalı. */
    private File target(String path) throws IOException {
        File file = safe(path);
        for (File root : roots()) {
            if (file.getCanonicalPath().equals(root.getCanonicalPath())) {
                throw new IOException("Depolama kökü değiştirilemez");
            }
        }
        if (!file.exists()) throw new IOException("Bulunamadı: " + file.getName());
        return file;
    }

    private List<File> targets(PluginCall call) throws Exception {
        JSArray paths = call.getArray("paths");
        if (paths == null || paths.length() == 0) throw new IOException("Seçili öğe yok");
        List<File> files = new ArrayList<>();
        for (int i = 0; i < paths.length(); i++) files.add(target(paths.getString(i)));
        return files;
    }

    private String validName(String name) throws IOException {
        String value = name == null ? "" : name.trim();
        if (value.isEmpty() || value.equals(".") || value.equals("..") || value.contains("/")
                || value.indexOf('\0') >= 0) {
            throw new IOException("Geçersiz ad");
        }
        return value;
    }

    // ---------------------------------------------------------------- Okuma

    private static String extension(String name) {
        int dot = name.lastIndexOf('.');
        return dot > 0 ? name.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
    }

    private static String kind(File file) {
        if (file.isDirectory()) return "folder";
        String ext = extension(file.getName());
        if (IMAGES.contains(ext)) return "image";
        if (VIDEOS.contains(ext)) return "video";
        if (AUDIO.contains(ext)) return "audio";
        if (DOCUMENTS.contains(ext)) return "document";
        if (ARCHIVES.contains(ext)) return "archive";
        if (APKS.contains(ext)) return "apk";
        return "other";
    }

    private JSObject item(File file) {
        JSObject object = new JSObject();
        boolean dir = file.isDirectory();
        object.put("name", file.getName());
        object.put("path", file.getAbsolutePath());
        object.put("dir", dir);
        object.put("kind", kind(file));
        object.put("size", dir ? 0L : file.length());
        object.put("modified", file.lastModified());
        if (dir) {
            String[] children = file.list();
            object.put("children", children == null ? -1 : children.length);
        }
        return object;
    }

    private void resolveItems(PluginCall call, JSArray items, boolean truncated) {
        JSObject result = new JSObject();
        result.put("items", items);
        result.put("truncated", truncated);
        call.resolve(result);
    }

    @PluginMethod
    public void getRoots(PluginCall call) {
        run(reader, call, () -> {
            JSArray array = new JSArray();
            List<File> roots = roots();
            for (int i = 0; i < roots.size(); i++) {
                File root = roots.get(i);
                StatFs stat = new StatFs(root.getAbsolutePath());
                JSObject object = new JSObject();
                object.put("name", i == 0 ? "Dahili depolama" : "SD kart / USB");
                object.put("path", root.getAbsolutePath());
                object.put("total", stat.getTotalBytes());
                object.put("free", stat.getAvailableBytes());
                array.put(object);
            }
            JSObject result = new JSObject();
            result.put("roots", array);
            result.put("downloads", Environment.getExternalStoragePublicDirectory(
                Environment.DIRECTORY_DOWNLOADS).getAbsolutePath());
            call.resolve(result);
        });
    }

    @PluginMethod
    public void list(PluginCall call) {
        run(reader, call, () -> {
            File dir = safe(call.getString("path"));
            File[] children = dir.listFiles();
            if (children == null) throw new IOException("Klasör okunamadı");
            JSArray items = new JSArray();
            for (File child : children) {
                if (!child.getName().equals(TRASH)) items.put(item(child));
            }
            resolveItems(call, items, false);
        });
    }

    private interface Match {
        boolean test(File file);
    }

    /** Genişlik öncelikli tarama; çöp, gizli klasörler ve Android/ atlanır. */
    private void walk(PluginCall call, List<File> starts, Match match) {
        ArrayDeque<File> queue = new ArrayDeque<>(starts);
        List<File> found = new ArrayList<>();
        boolean truncated = false;
        while (!queue.isEmpty() && !truncated) {
            File[] children = queue.poll().listFiles();
            if (children == null) continue;
            for (File child : children) {
                String name = child.getName();
                if (name.startsWith(".")) continue;
                if (match.test(child)) {
                    if (found.size() >= MAX_RESULTS) {
                        truncated = true;
                        break;
                    }
                    found.add(child);
                }
                if (child.isDirectory() && !name.equals("Android")) queue.add(child);
            }
        }
        JSArray items = new JSArray();
        for (File file : found) items.put(item(file));
        resolveItems(call, items, truncated);
    }

    @PluginMethod
    public void search(PluginCall call) {
        run(reader, call, () -> {
            Locale tr = new Locale("tr", "TR");
            String query = call.getString("query", "").toLowerCase(tr);
            walk(call, Collections.singletonList(safe(call.getString("path"))),
                file -> file.getName().toLowerCase(tr).contains(query));
        });
    }

    @PluginMethod
    public void category(PluginCall call) {
        run(reader, call, () -> {
            String type = call.getString("type", "");
            if (!queryIndex(call, type)) {
                walk(call, roots(), file -> !file.isDirectory() && kind(file).equals(type));
            }
        });
    }

    private static Set<String> extensionsOf(String type) {
        switch (type) {
            case "image": return IMAGES;
            case "video": return VIDEOS;
            case "audio": return AUDIO;
            case "document": return DOCUMENTS;
            case "archive": return ARCHIVES;
            case "apk": return APKS;
            default: return Collections.emptySet();
        }
    }

    /**
     * Android'in hazır medya dizininden en yeni dosyaları okur; tüm depolamayı taramaktan çok daha hızlıdır.
     * Dizin sonuç vermezse false döner ve klasör taraması yapılır.
     */
    private boolean queryIndex(PluginCall call, String type) {
        Set<String> extensions = extensionsOf(type);
        if (extensions.isEmpty()) return false;
        StringBuilder where = new StringBuilder();
        List<String> args = new ArrayList<>();
        for (String ext : extensions) {
            if (where.length() > 0) where.append(" OR ");
            where.append(MediaStore.MediaColumns.DATA).append(" LIKE ?");
            args.add("%." + ext);
        }
        String[] columns = {
            MediaStore.MediaColumns.DATA,
            MediaStore.MediaColumns.SIZE,
            MediaStore.MediaColumns.DATE_MODIFIED
        };
        JSArray items = new JSArray();
        boolean truncated = false;
        try (Cursor cursor = getContext().getContentResolver().query(
                MediaStore.Files.getContentUri("external"), columns, where.toString(),
                args.toArray(new String[0]), MediaStore.MediaColumns.DATE_MODIFIED + " DESC")) {
            if (cursor == null) return false;
            while (cursor.moveToNext()) {
                String path = cursor.getString(0);
                if (path == null || path.contains("/.") || path.contains("/Android/")) continue;
                File file = new File(path);
                if (!file.isFile()) continue; // dizinde kalmış eski kayıt
                if (items.length() >= MAX_CATEGORY) {
                    truncated = true;
                    break;
                }
                JSObject object = new JSObject();
                object.put("name", file.getName());
                object.put("path", path);
                object.put("dir", false);
                object.put("kind", type);
                object.put("size", cursor.getLong(1));
                object.put("modified", cursor.getLong(2) * 1000L);
                items.put(object);
            }
        } catch (RuntimeException e) {
            return false;
        }
        if (items.length() == 0) return false;
        resolveItems(call, items, truncated);
        return true;
    }

    @PluginMethod
    public void details(PluginCall call) {
        run(reader, call, () -> {
            File file = safe(call.getString("path"));
            long[] totals = new long[3];
            FileOps.measure(file, totals);
            JSObject result = item(file);
            result.put("totalSize", totals[0]);
            result.put("files", totals[1]);
            result.put("folders", totals[2]);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void readText(PluginCall call) {
        run(reader, call, () -> {
            File file = safe(call.getString("path"));
            if (file.length() > MAX_TEXT) throw new IOException("Dosya düzenleyici için çok büyük (en fazla 1 MB)");
            byte[] data = new byte[(int) file.length()];
            try (InputStream in = new FileInputStream(file)) {
                int offset = 0;
                while (offset < data.length) {
                    int read = in.read(data, offset, data.length - offset);
                    if (read < 0) break;
                    offset += read;
                }
            }
            String text;
            try {
                text = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(data)).toString();
            } catch (CharacterCodingException e) {
                throw new IOException("Bu dosya UTF-8 metin değil; başka bir uygulamayla açın");
            }
            JSObject result = new JSObject();
            result.put("text", text);
            call.resolve(result);
        });
    }

    // ---------------------------------------------------------------- Küçük resimler

    @PluginMethod
    public void thumbnail(PluginCall call) {
        run(thumbs, call, () -> {
            File file = safe(call.getString("path"));
            File dir = new File(getContext().getCacheDir(), "thumbs");
            if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) throw new IOException("Önbellek yok");
            boolean apk = kind(file).equals("apk");
            String key = Integer.toHexString(file.getAbsolutePath().hashCode())
                + "_" + file.lastModified() + "_" + file.length() + (apk ? ".png" : ".jpg");
            File out = new File(dir, key);
            if (!out.exists()) {
                Bitmap bitmap = makeThumbnail(file);
                if (bitmap == null) throw new IOException("Küçük resim oluşturulamadı");
                File temp = File.createTempFile("thumb", ".tmp", dir);
                try (OutputStream os = new FileOutputStream(temp)) {
                    bitmap.compress(apk ? Bitmap.CompressFormat.PNG : Bitmap.CompressFormat.JPEG, 85, os);
                } finally {
                    bitmap.recycle();
                }
                if (!temp.renameTo(out)) temp.delete();
            }
            JSObject result = new JSObject();
            result.put("thumb", out.getAbsolutePath());
            call.resolve(result);
        });
    }

    @SuppressWarnings("deprecation")
    private Bitmap makeThumbnail(File file) throws IOException {
        String type = kind(file);
        if (type.equals("image") || type.equals("video")) {
            Bitmap source;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                // Varsa fotoğrafın gömülü önizlemesini kullanır ve yönünü düzeltir
                Size size = new Size(THUMB, THUMB);
                source = type.equals("image")
                    ? ThumbnailUtils.createImageThumbnail(file, size, null)
                    : ThumbnailUtils.createVideoThumbnail(file, size, null);
            } else if (type.equals("video")) {
                source = ThumbnailUtils.createVideoThumbnail(file.getAbsolutePath(),
                    MediaStore.Images.Thumbnails.MINI_KIND);
            } else {
                BitmapFactory.Options options = new BitmapFactory.Options();
                options.inJustDecodeBounds = true;
                BitmapFactory.decodeFile(file.getAbsolutePath(), options);
                if (options.outWidth <= 0) return null;
                int sample = 1;
                while (Math.min(options.outWidth, options.outHeight) / (sample * 2) >= THUMB) sample *= 2;
                options.inJustDecodeBounds = false;
                options.inSampleSize = sample;
                source = BitmapFactory.decodeFile(file.getAbsolutePath(), options);
            }
            return source == null ? null : ThumbnailUtils.extractThumbnail(source, THUMB, THUMB);
        }
        if (type.equals("apk")) {
            PackageInfo info = getContext().getPackageManager().getPackageArchiveInfo(file.getAbsolutePath(), 0);
            if (info == null || info.applicationInfo == null) return null;
            ApplicationInfo ai = info.applicationInfo;
            ai.sourceDir = file.getAbsolutePath();
            ai.publicSourceDir = file.getAbsolutePath();
            Drawable icon = ai.loadIcon(getContext().getPackageManager());
            Bitmap bitmap = Bitmap.createBitmap(THUMB, THUMB, Bitmap.Config.ARGB_8888);
            icon.setBounds(0, 0, THUMB, THUMB);
            icon.draw(new Canvas(bitmap));
            return bitmap;
        }
        return null;
    }

    // ---------------------------------------------------------------- İstatistik

    /** Tüm depolamayı gezer: tür başına toplam boyut ve her türün en büyük dosyaları. */
    @PluginMethod
    public void scanStorage(PluginCall call) {
        if (!scanning.compareAndSet(false, true)) {
            call.reject("Tarama sürüyor");
            return;
        }
        run(scanner, call, () -> {
            try {
                long[] bytes = new long[KINDS.length];
                long[] counts = new long[KINDS.length];
                List<PriorityQueue<Entry>> heaps = new ArrayList<>();
                for (int i = 0; i < KINDS.length; i++) {
                    heaps.add(new PriorityQueue<>(TOP_PER_KIND + 1, (a, b) -> Long.compare(a.size, b.size)));
                }
                long trashBytes = 0;
                long total = 0;
                long free = 0;
                ArrayDeque<File> stack = new ArrayDeque<>();
                for (File root : roots()) {
                    StatFs stat = new StatFs(root.getAbsolutePath());
                    total += stat.getTotalBytes();
                    free += stat.getAvailableBytes();
                    stack.push(root);
                }
                while (!stack.isEmpty()) {
                    File[] children = stack.pop().listFiles();
                    if (children == null) continue;
                    for (File child : children) {
                        if (child.isDirectory()) {
                            if (child.getName().equals(TRASH)) {
                                long[] t = new long[3];
                                FileOps.measure(child, t);
                                trashBytes += t[0];
                            } else if (child.getAbsolutePath().length() < 600) {
                                stack.push(child); // çok uzun yol: olası döngü, atlanır
                            }
                            continue;
                        }
                        long size = child.length();
                        int index = Arrays.asList(KINDS).indexOf(kind(child));
                        if (index < 0) index = KINDS.length - 1;
                        bytes[index] += size;
                        counts[index]++;
                        PriorityQueue<Entry> heap = heaps.get(index);
                        if (heap.size() < TOP_PER_KIND) {
                            heap.add(new Entry(child, size));
                        } else if (size > heap.peek().size) {
                            heap.poll();
                            heap.add(new Entry(child, size));
                        }
                    }
                }
                JSObject kinds = new JSObject();
                JSObject top = new JSObject();
                for (int i = 0; i < KINDS.length; i++) {
                    JSObject summary = new JSObject();
                    summary.put("bytes", bytes[i]);
                    summary.put("count", counts[i]);
                    kinds.put(KINDS[i], summary);
                    List<Entry> entries = new ArrayList<>(heaps.get(i));
                    Collections.sort(entries, (a, b) -> Long.compare(b.size, a.size));
                    JSArray array = new JSArray();
                    for (Entry entry : entries) array.put(item(entry.file));
                    top.put(KINDS[i], array);
                }
                JSObject result = new JSObject();
                result.put("kinds", kinds);
                result.put("top", top);
                result.put("trash", trashBytes);
                result.put("total", total);
                result.put("free", free);
                call.resolve(result);
            } finally {
                scanning.set(false);
            }
        });
    }

    // ---------------------------------------------------------------- Son dosyalar

    private static final int MAX_RECENT = 1000;

    /** Telefona en son eklenen veya değişen dosyalar (kaydedilen, indirilen, aktarılan). */
    @PluginMethod
    public void recent(PluginCall call) {
        run(reader, call, () -> {
            List<JSObject> found = new ArrayList<>();
            String[] columns = {
                MediaStore.MediaColumns.DATA,
                MediaStore.MediaColumns.DATE_ADDED,
                MediaStore.MediaColumns.DATE_MODIFIED
            };
            try (Cursor cursor = getContext().getContentResolver().query(
                    MediaStore.Files.getContentUri("external"), columns,
                    MediaStore.MediaColumns.DATA + " IS NOT NULL", null,
                    MediaStore.MediaColumns.DATE_ADDED + " DESC")) {
                int scanned = 0;
                while (cursor != null && cursor.moveToNext() && scanned++ < 20000 && found.size() < MAX_RECENT) {
                    String path = cursor.getString(0);
                    if (path == null || path.contains("/.") || path.contains("/Android/")) continue;
                    File file = new File(path);
                    if (!file.isFile()) continue;
                    JSObject object = item(file);
                    long stamp = Math.max(cursor.getLong(1), cursor.getLong(2)) * 1000L;
                    object.put("modified", Math.max(stamp, file.lastModified()));
                    found.add(object);
                }
            } catch (RuntimeException ignored) {
                // dizin okunamazsa klasör taramasına geçilir
            }
            if (found.isEmpty()) {
                for (Entry entry : newest(false, MAX_RECENT)) found.add(item(entry.file));
            }
            Collections.sort(found, (a, b) -> Long.compare(b.optLong("modified"), a.optLong("modified")));
            JSArray items = new JSArray();
            for (JSObject object : found) items.put(object);
            resolveItems(call, items, false);
        });
    }

    /** En son değişen klasörler. */
    @PluginMethod
    public void recentFolders(PluginCall call) {
        run(scanner, call, () -> {
            JSArray items = new JSArray();
            for (Entry entry : newest(true, 60)) items.put(item(entry.file));
            resolveItems(call, items, false);
        });
    }

    /** Depolamayı gezip en yeni dosyaları ya da klasörleri bulur; Entry.size burada değişme zamanıdır. */
    private List<Entry> newest(boolean folders, int limit) {
        PriorityQueue<Entry> heap = new PriorityQueue<>((a, b) -> Long.compare(a.size, b.size));
        ArrayDeque<File> queue = new ArrayDeque<>(roots());
        int visited = 0;
        while (!queue.isEmpty() && visited++ < 200000) {
            File[] children = queue.poll().listFiles();
            if (children == null) continue;
            for (File child : children) {
                String name = child.getName();
                if (name.startsWith(".") || name.equals("Android")) continue;
                boolean dir = child.isDirectory();
                if (dir && child.getAbsolutePath().length() < 600) queue.add(child);
                if (dir != folders) continue;
                Entry entry = new Entry(child, child.lastModified());
                if (heap.size() < limit) heap.add(entry);
                else if (entry.size > heap.peek().size) { heap.poll(); heap.add(entry); }
            }
        }
        List<Entry> result = new ArrayList<>(heap);
        Collections.sort(result, (a, b) -> Long.compare(b.size, a.size));
        return result;
    }

    // ---------------------------------------------------------------- Değiştirme

    /** Galeri ve diğer uygulamalar değişikliği görsün. */
    private void scan(File... files) {
        String[] paths = new String[files.length];
        for (int i = 0; i < files.length; i++) paths[i] = files[i].getAbsolutePath();
        MediaScannerConnection.scanFile(getContext(), paths, null, null);
    }

    private void scanTree(File file) {
        File[] children = file.listFiles();
        if (children == null) {
            scan(file);
            return;
        }
        for (File child : children) scanTree(child);
    }

    private FileOps ops() {
        cancelled.set(false);
        long[] last = { 0 };
        int[] count = { 0 };
        return new FileOps(cancelled, name -> {
            count[0]++;
            long now = System.currentTimeMillis();
            if (now - last[0] < 150) return;
            last[0] = now;
            JSObject event = new JSObject();
            event.put("name", name);
            event.put("count", count[0]);
            notifyListeners("progress", event);
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        cancelled.set(true);
        call.resolve();
    }

    @PluginMethod
    public void create(PluginCall call) {
        run(worker, call, () -> {
            File parent = safe(call.getString("path"));
            File file = new File(parent, validName(call.getString("name")));
            if (file.exists()) throw new IOException("Bu adda bir öğe zaten var");
            boolean ok = Boolean.TRUE.equals(call.getBoolean("folder", false)) ? file.mkdir() : file.createNewFile();
            if (!ok) throw new IOException("Oluşturulamadı");
            scan(file);
            call.resolve();
        });
    }

    @PluginMethod
    public void rename(PluginCall call) {
        run(worker, call, () -> {
            File source = target(call.getString("path"));
            String name = validName(call.getString("name"));
            File dest = new File(source.getParentFile(), name);
            // Yalnızca büyük/küçük harf değişimi "zaten var" sayılmaz
            if (dest.exists() && !source.getName().equalsIgnoreCase(name)) {
                throw new IOException("Bu adda bir öğe zaten var");
            }
            if (!source.renameTo(dest)) throw new IOException("Yeniden adlandırılamadı");
            scan(source);
            scanTree(dest);
            call.resolve();
        });
    }

    @PluginMethod
    public void writeText(PluginCall call) {
        run(worker, call, () -> {
            File file = target(call.getString("path"));
            byte[] data = call.getString("text", "").getBytes(StandardCharsets.UTF_8);
            // Önce geçici dosyaya yaz; yarıda kalırsa asıl dosya bozulmasın
            File temp = File.createTempFile("dy", ".tmp", file.getParentFile());
            try {
                try (FileOutputStream out = new FileOutputStream(temp)) {
                    out.write(data);
                    out.getFD().sync();
                }
                if (!temp.renameTo(file)) throw new IOException("Kaydedilemedi");
            } finally {
                if (temp.exists()) temp.delete();
            }
            scan(file);
            call.resolve();
        });
    }

    @PluginMethod
    public void transfer(PluginCall call) {
        run(worker, call, () -> {
            List<File> sources = targets(call);
            File dest = safe(call.getString("dest"));
            if (!dest.isDirectory()) throw new IOException("Hedef klasör bulunamadı");
            boolean move = Boolean.TRUE.equals(call.getBoolean("move", false));
            FileOps ops = ops();
            for (File source : sources) {
                File result = move ? ops.moveInto(source, dest) : ops.copyInto(source, dest);
                if (move) scan(source);
                scanTree(result);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void zip(PluginCall call) {
        run(worker, call, () -> {
            List<File> sources = targets(call);
            String name = validName(call.getString("name"));
            if (!name.toLowerCase(Locale.ROOT).endsWith(".zip")) name += ".zip";
            File archive = FileOps.unique(sources.get(0).getParentFile(), name, false);
            ops().zip(sources, archive);
            scan(archive);
            call.resolve();
        });
    }

    @PluginMethod
    public void unzip(PluginCall call) {
        run(worker, call, () -> {
            File dest = ops().unzip(target(call.getString("path")));
            scanTree(dest);
            call.resolve();
        });
    }

    // ---------------------------------------------------------------- Çöp kutusu

    private File rootOf(File file) throws IOException {
        for (File root : roots()) {
            if (FileOps.isInside(file, root)) return root;
        }
        throw new IOException("Depolama birimi bulunamadı");
    }

    @PluginMethod
    public void trash(PluginCall call) {
        run(worker, call, () -> {
            long stamp = System.currentTimeMillis();
            int index = 0;
            for (File source : targets(call)) {
                File bin = new File(rootOf(source), TRASH);
                File slot = new File(bin, stamp + "_" + (index++));
                if (!slot.mkdirs()) throw new IOException("Çöp klasörü oluşturulamadı");
                new File(bin, ".nomedia").createNewFile();
                try (OutputStream out = new FileOutputStream(new File(slot, ORIGIN))) {
                    out.write(source.getAbsolutePath().getBytes(StandardCharsets.UTF_8));
                }
                if (!source.renameTo(new File(slot, source.getName()))) {
                    FileOps.deleteTree(slot);
                    throw new IOException("Çöpe taşınamadı: " + source.getName());
                }
                scan(source);
            }
            call.resolve();
        });
    }

    private String origin(File slot) throws IOException {
        File file = new File(slot, ORIGIN);
        byte[] data = new byte[(int) file.length()];
        try (InputStream in = new FileInputStream(file)) {
            if (in.read(data) != data.length) throw new IOException("Çöp kaydı okunamadı");
        }
        return new String(data, StandardCharsets.UTF_8);
    }

    @PluginMethod
    public void listTrash(PluginCall call) {
        run(reader, call, () -> {
            JSArray items = new JSArray();
            for (File root : roots()) {
                File[] slots = new File(root, TRASH).listFiles();
                if (slots == null) continue;
                for (File slot : slots) {
                    if (!slot.isDirectory()) continue;
                    String from = origin(slot);
                    File content = new File(slot, new File(from).getName());
                    if (!content.exists()) continue;
                    JSObject object = item(content);
                    object.put("origin", from);
                    long deleted = slot.lastModified();
                    try {
                        deleted = Long.parseLong(slot.getName().split("_")[0]);
                    } catch (NumberFormatException ignored) {
                        // klasör adı beklenen biçimde değilse değişiklik tarihi kullanılır
                    }
                    object.put("modified", deleted);
                    items.put(object);
                }
            }
            resolveItems(call, items, false);
        });
    }

    /** Verilen yolun gerçekten çöp içindeki bir öğe olduğunu doğrular; kayıt klasörünü döndürür. */
    private File slotOf(File file) throws IOException {
        File slot = file.getParentFile();
        File bin = slot == null ? null : slot.getParentFile();
        if (bin == null || !bin.getName().equals(TRASH)) throw new IOException("Çöp öğesi değil");
        return slot;
    }

    @PluginMethod
    public void restore(PluginCall call) {
        run(worker, call, () -> {
            for (File file : targets(call)) {
                File slot = slotOf(file);
                File original = safe(origin(slot));
                File parent = original.getParentFile();
                if (!parent.isDirectory() && !parent.mkdirs()) throw new IOException("Eski klasör oluşturulamadı");
                File dest = FileOps.unique(parent, original.getName(), file.isDirectory());
                if (!file.renameTo(dest)) throw new IOException("Geri yüklenemedi: " + file.getName());
                FileOps.deleteTree(slot);
                scanTree(dest);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void deleteForever(PluginCall call) {
        run(worker, call, () -> {
            for (File file : targets(call)) {
                File slot = slotOf(file);
                if (!FileOps.deleteTree(slot)) throw new IOException("Silinemedi: " + file.getName());
            }
            call.resolve();
        });
    }

    // ---------------------------------------------------------------- Açma ve paylaşma

    private String mime(File file) {
        String ext = extension(file.getName());
        if (ext.equals("apk")) return "application/vnd.android.package-archive";
        String type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return type != null ? type : "*/*";
    }

    private Uri uriFor(File file) {
        return FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
    }

    @PluginMethod
    public void open(PluginCall call) {
        try {
            File file = target(call.getString("path"));
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uriFor(file), mime(file));
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("Bu dosyayı açabilecek bir uygulama yok");
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void share(PluginCall call) {
        try {
            ArrayList<Uri> uris = new ArrayList<>();
            String type = null;
            for (File file : targets(call)) {
                if (file.isDirectory()) throw new IOException("Klasör paylaşılamaz; önce ZIP yapın");
                uris.add(uriFor(file));
                String current = mime(file);
                type = type == null || type.equals(current) ? current : "*/*";
            }
            Intent intent;
            if (uris.size() == 1) {
                intent = new Intent(Intent.ACTION_SEND);
                intent.putExtra(Intent.EXTRA_STREAM, uris.get(0));
            } else {
                intent = new Intent(Intent.ACTION_SEND_MULTIPLE);
                intent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
            }
            intent.setType(type);
            ClipData clip = ClipData.newRawUri("dosya", uris.get(0));
            for (int i = 1; i < uris.size(); i++) clip.addItem(new ClipData.Item(uris.get(i)));
            intent.setClipData(clip);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(intent, "Paylaş");
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(chooser);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    @SuppressWarnings("deprecation")
    public void setTheme(PluginCall call) {
        boolean dark = Boolean.TRUE.equals(call.getBoolean("dark", true));
        String background = call.getString("color", dark ? "#121416" : "#F4F5F6");
        Double requested = call.getDouble("textScale", 1.0);
        double textScale = requested == null ? 1.0 : Math.max(0.8, Math.min(1.4, requested));
        getActivity().runOnUiThread(() -> {
            Window window = getActivity().getWindow();
            int color;
            try {
                color = Color.parseColor(background);
            } catch (IllegalArgumentException e) {
                color = Color.parseColor(dark ? "#121416" : "#F4F5F6");
            }
            window.getDecorView().setBackgroundColor(color);
            window.setStatusBarColor(color);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) window.setNavigationBarColor(color);
            WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(window, window.getDecorView());
            controller.setAppearanceLightStatusBars(!dark);
            controller.setAppearanceLightNavigationBars(!dark);
            // Telefonun yazı boyutu ayarı korunur, üzerine uygulama tercihi uygulanır
            float system = getContext().getResources().getConfiguration().fontScale;
            getBridge().getWebView().getSettings().setTextZoom((int) Math.round(100 * system * textScale));
            call.resolve();
        });
    }
}
