package com.cihazyoneticisi.app;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;

/** Android'e bağımlı olmayan dosya işlemleri (kopyalama, taşıma, silme, ZIP). */
final class FileOps {

    interface Progress {
        void step(String name);
    }

    private final AtomicBoolean cancelled;
    private final Progress progress;

    FileOps(AtomicBoolean cancelled, Progress progress) {
        this.cancelled = cancelled;
        this.progress = progress;
    }

    private void checkCancelled() throws IOException {
        if (cancelled.get()) throw new IOException("İşlem iptal edildi");
    }

    /** Aynı ad varsa "ad (1).uzantı" biçiminde boş bir ad bulur. */
    static File unique(File dir, String name, boolean isDir) {
        File target = new File(dir, name);
        int dot = isDir ? -1 : name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; target.exists(); i++) {
            target = new File(dir, base + " (" + i + ")" + ext);
        }
        return target;
    }

    static boolean isInside(File child, File parent) throws IOException {
        String c = child.getCanonicalPath();
        String p = parent.getCanonicalPath();
        return c.equals(p) || c.startsWith(p + File.separator);
    }

    static boolean deleteTree(File file) {
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) deleteTree(child);
        }
        return file.delete();
    }

    /** {toplam boyut, dosya sayısı, klasör sayısı} */
    static void measure(File file, long[] totals) {
        if (!file.isDirectory()) {
            totals[0] += file.length();
            totals[1]++;
            return;
        }
        File[] children = file.listFiles();
        if (children == null) return;
        for (File child : children) {
            if (child.isDirectory()) totals[2]++;
            measure(child, totals);
        }
    }

    File copyInto(File source, File destDir) throws IOException {
        if (source.isDirectory() && isInside(destDir, source)) {
            throw new IOException("Klasör kendi içine kopyalanamaz: " + source.getName());
        }
        File target = unique(destDir, source.getName(), source.isDirectory());
        try {
            copyTree(source, target);
        } catch (IOException e) {
            deleteTree(target); // yarım kalan kopyayı temizle (hedef yeni oluşturuldu)
            throw e;
        }
        return target;
    }

    File moveInto(File source, File destDir) throws IOException {
        File parent = source.getParentFile();
        if (parent != null && parent.getCanonicalPath().equals(destDir.getCanonicalPath())) return source;
        if (source.isDirectory() && isInside(destDir, source)) {
            throw new IOException("Klasör kendi içine taşınamaz: " + source.getName());
        }
        File target = unique(destDir, source.getName(), source.isDirectory());
        progress.step(source.getName());
        if (source.renameTo(target)) return target;

        // Farklı depolama birimi: önce tamamen kopyala, sonra kaynağı sil
        File copied = copyInto(source, destDir);
        if (!deleteTree(source)) throw new IOException("Kopyalandı ama kaynak silinemedi: " + source.getName());
        return copied;
    }

    private void copyTree(File source, File target) throws IOException {
        checkCancelled();
        if (source.isDirectory()) {
            if (!target.mkdirs() && !target.isDirectory()) {
                throw new IOException("Klasör oluşturulamadı: " + target.getName());
            }
            File[] children = source.listFiles();
            if (children == null) throw new IOException("Klasör okunamadı: " + source.getName());
            for (File child : children) copyTree(child, new File(target, child.getName()));
        } else {
            progress.step(source.getName());
            try (InputStream in = new FileInputStream(source);
                 OutputStream out = new FileOutputStream(target)) {
                pump(in, out);
            }
        }
        long modified = source.lastModified();
        if (modified > 0) target.setLastModified(modified);
    }

    private void pump(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        int read;
        while ((read = in.read(buffer)) != -1) {
            checkCancelled();
            out.write(buffer, 0, read);
        }
    }

    void zip(List<File> sources, File target) throws IOException {
        try (ZipOutputStream out = new ZipOutputStream(new FileOutputStream(target))) {
            for (File source : sources) addToZip(out, source, source.getName(), target);
        } catch (IOException e) {
            target.delete();
            throw e;
        }
    }

    private void addToZip(ZipOutputStream out, File file, String entryName, File archive) throws IOException {
        checkCancelled();
        if (file.getCanonicalPath().equals(archive.getCanonicalPath())) return;
        if (file.isDirectory()) {
            out.putNextEntry(new ZipEntry(entryName + "/"));
            out.closeEntry();
            File[] children = file.listFiles();
            if (children == null) throw new IOException("Klasör okunamadı: " + file.getName());
            for (File child : children) addToZip(out, child, entryName + "/" + child.getName(), archive);
        } else {
            progress.step(file.getName());
            out.putNextEntry(new ZipEntry(entryName));
            try (InputStream in = new FileInputStream(file)) {
                pump(in, out);
            }
            out.closeEntry();
        }
    }

    /** Arşivi, yanında yeni bir klasöre çıkarır. */
    File unzip(File archive) throws IOException {
        String name = archive.getName();
        int dot = name.lastIndexOf('.');
        File dest = unique(archive.getParentFile(), dot > 0 ? name.substring(0, dot) : name + "_icerik", true);
        try (ZipFile zip = new ZipFile(archive)) {
            if (!dest.mkdirs()) throw new IOException("Hedef klasör oluşturulamadı");
            Enumeration<? extends ZipEntry> entries = zip.entries();
            List<ZipEntry> all = new ArrayList<>();
            while (entries.hasMoreElements()) all.add(entries.nextElement());
            for (ZipEntry entry : all) {
                checkCancelled();
                File out = new File(dest, entry.getName());
                // Zip Slip koruması: hedef klasörün dışına yazılmasına izin verme
                if (!isInside(out, dest)) throw new IOException("Güvensiz arşiv yolu: " + entry.getName());
                File parent = entry.isDirectory() ? out : out.getParentFile();
                if (!parent.isDirectory() && !parent.mkdirs()) throw new IOException("Klasör oluşturulamadı");
                if (entry.isDirectory()) continue;
                progress.step(out.getName());
                try (InputStream in = zip.getInputStream(entry);
                     OutputStream os = new FileOutputStream(out)) {
                    pump(in, os);
                }
            }
        } catch (IOException | RuntimeException e) {
            deleteTree(dest);
            throw new IOException("Arşiv açılamadı: " + e.getMessage(), e);
        }
        return dest;
    }
}
