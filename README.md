# Cihaz Yöneticisi (Android, Capacitor 8)

Dosya yöneticisi ve uygulama yöneticisi tek uygulamada. Telefonda alt sekmeler, tablette sol ray.

## Dosyalar
Depolama durumu, kategoriler, arama, kopyala/taşı/sil, ZIP, çöp kutusu, metin düzenleyici, sık kullanılanlar.

## Uygulamalar
Listeleme, filtre, sıralama, toplu kaldırma, izin denetleyici, APK yedekleme ve paylaşma.
Yedeklemeden sonra "Dosyalarda göster" ile yedek klasörüne geçilir.

## APK alma
1. ZIP dosyasını deponun ana dizinine yükleyin (depoda `.github/workflows/build-apk.yml` bulunmalı).
2. **Actions** sekmesinde işin bitmesini bekleyin.
3. **Artifacts** bölümünden APK'yı indirin.

## İstatistik
Tür başına GB (resim, video, müzik…), boş alan, telefondaki en büyük dosyalar ve boyuta göre uygulamalar. Veri ve önbellek boyutları için "Kullanım erişimi" izni gerekir.

## Son dosyalar
Dosyalar ana ekranında son 4 öğe ve "Tümünü gör" bağlantısı bulunur. Liste, telefona en son eklenen veya değişen dosyaları (kaydedilen, indirilen, aktarılan) gösterir; Resimler, Videolar, Müzik, Belgeler, Arşivler, APK ve Klasörler olarak süzülebilir. Bir öğeyi seçip "Klasörde göster" ile bulunduğu klasöre gidilir.

## Tema
Üstteki 🎨 düğmesi: sistem/açık/koyu/siyah görünüm, arka plan tonu, vurgu rengi, yazı boyutu, köşeler, liste sıklığı.

## Notlar
- Dosyalar sekmesi için Android 11+ cihazlarda "Tüm dosyalara erişim" izni gerekir.
- Gösterilen uygulama boyutu APK boyutudur. Parçalı uygulamalar `.apks` olarak yedeklenir.
- `QUERY_ALL_PACKAGES` ve `MANAGE_EXTERNAL_STORAGE` Google Play'de özel onaya tabidir.
