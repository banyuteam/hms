# Menambah medan di API akuntansi adalah perubahan yang merusak

Catatan kasus, 23 Desember 2026. Pendampingnya ADR-SVC-014 Keputusan 15.

Dokumen ini ada karena aturannya berlawanan dengan dugaan yang wajar. Menambah
medan ke sebuah API biasanya aman — klien lama mengabaikan yang tidak dikenalnya.
Di sini tidak, dan sebabnya disengaja.

---

## Apa yang terjadi

Siang 23 Desember, Daftar Billing dan Banding Billing di HMS dua-duanya menjawab
503. Tidak ada kode yang salah, tidak ada data yang rusak, dan seluruh tes di dua
sisi hijau.

Yang terjadi: aplikasi akuntansi sudah mengirim dua medan baru —
`penjamin.bpjs` dan `rasio_acuan_periode` — sementara `hms-services.exe` yang
sedang berjalan dibangun sebelum commit yang menambahkan kedua medan itu ke
struct Go-nya.

Pembaca HTTP di `hms_services` memakai `DisallowUnknownFields`. Satu medan yang
tidak dikenal membatalkan **seluruh** respons, bukan medan itu saja. Lognya:

```
json: unknown field "bpjs"
json: unknown field "rasio_acuan_periode"
```

Perbaikannya satu perintah: `go build -o hms-services.exe ./cmd/hms-services`,
lalu jalankan ulang.

## Kenapa ini bukan kelalaian sekali lewat

Ini sifat struktural, bukan kecelakaan. Selama `DisallowUnknownFields` dipakai,
**setiap penambahan medan di API akuntansi akan mematikan setiap biner
hms-services yang belum dibangun ulang.** Hari itu kebetulan pertama kalinya
kita menambah medan ke API yang sudah dipakai, dan layarnya langsung mati.

Di satu laptop akibatnya sepuluh menit. Di pemasangan yang sebenarnya, dengan
aplikasi akuntansi dan hms_services dirilis terpisah, akibatnya seluruh layar
keuangan mati sampai ada yang menyadari urutannya terbalik.

## Kenapa `DisallowUnknownFields` tetap dipertahankan

Godaan yang wajar: cabut saja, biar Go memaafkan medan yang tidak dikenal.
Jangan.

Tanpa penjaga itu, medan hulu yang **diganti nama** akan lewat diam-diam sebagai
nilai nol. Kolomnya kosong, tidak ada galat, tidak ada yang curiga. Itu persis
kelas kegagalan yang paling mahal di proyek ini, dan sudah terjadi berkali-kali:

- Hierarki COA hilang tiga belas hari tanpa gejala karena totalnya tetap benar.
- Dua izin akun layanan tidak pernah diberikan, dan tesnya hijau karena tes
  membuat izinnya sendiri.
- Spec API menyebut medan `nomor` yang sebenarnya bernama `no_jurnal` —
  ditemukan 23 Desember dengan membandingkan ke respons sungguhan, bukan oleh
  satu pun tes.

`DisallowUnknownFields` membeli kegagalan yang berisik dengan harga urutan rilis
yang harus diingat. Itu pertukaran yang benar: 503 yang jelas pada menit pertama
lebih murah daripada kolom kosong yang baru ketahuan berbulan-bulan kemudian,
setelah angkanya dipakai orang.

## Aturannya

**Bangun ulang dan jalankan `hms_services` LEBIH DULU. Baru aplikasi akuntansi
mengirim medan barunya.**

Urutan terbalik selalu 503, tanpa kecuali.

Konkretnya, saat menambah medan ke respons API akuntansi:

1. Gabungkan perubahan sisi Go dulu — struct-nya menerima medan baru itu.
   Mengurai respons yang **belum** memuat medan itu tidak masalah: yang tidak
   ada hanya bernilai kosong, dan `DisallowUnknownFields` tidak mempersoalkan
   medan yang hilang.
2. Bangun ulang dan jalankan ulang hms-services.
3. Baru gabungkan dan jalankan sisi akuntansi.

Kalau keduanya dirilis bersamaan, keduanya harus dirilis **sebagai satu paket**,
dan Go harus sudah hidup sebelum permintaan pertama sampai.

## Gejalanya, supaya tidak dicari di tempat yang salah

503 dari jalur akuntansi, dan log hms-services menyebut `unknown field`.

Yang **bukan** penyebabnya, dan sudah disingkirkan satu per satu pada hari itu —
berguna supaya penelusuran berikutnya tidak mengulang jalan yang sama:

| Dugaan | Kenapa bukan |
|---|---|
| Konfigurasi `.env` | Rute akuntansi hanya didaftarkan kalau `cfg.Accounting.Enabled`. Kalau mati, jawabannya 404, bukan 503. |
| Audit gagal | Neraca tetap jalan, dan setiap handler memanggil `record()` yang sama. |
| Izin IAM kurang | `Authorize` menjawab 403, bukan 503. |
| Batas ukuran respons | Batasnya 8 MiB; responsnya jauh di bawah itu. |
| Token kedaluwarsa | Token di `.env` sah; panggilan langsung ke aplikasi akuntansi menjawab dalam 1,2 detik. |

Sisi akuntansi tidak akan menunjukkan apa pun: dari sana permintaannya berhasil
dan responsnya terkirim utuh. Yang gagal pembacanya.

---

## Kejadian kedua, hari yang sama: Aging

Sore 23 Desember, saat hendak membuat layar Aging, ketahuan bahwa
`GET /api/v1/accounting/aging` **tidak pernah berfungsi sejak dibuat**. Struct
`Ageing` tertinggal empat medan dari apa yang dikirim aplikasi akuntansi:
`tanpa_tanggal` (di setiap baris dan di grand total), `cakupan`,
`cakupan_hutang`, dan `kelebihan_bayar`.

Tidak ada yang melaporkannya karena belum ada layar yang memanggilnya. Rute ada,
izin terdaftar, tes hijau — dan endpoint-nya 503 pada permintaan pertama yang
sungguhan.

### Kenapa tesnya tidak menangkapnya

Fixture-nya ditulis dari sisi ini:

```go
`{"type":"receivable","rows":[],"buckets":{}, ...}`
```

Baris kosong, ember kosong. Tubuh yang disusun sendiri hanya bisa memuat apa
yang sisi ini **sudah** tahu, jadi ia tidak akan pernah memuat medan yang
membuatnya gagal. Ditambah lagi, stub reader memakai `json.Unmarshal` biasa,
bukan `DisallowUnknownFields` seperti klien sungguhannya — jadi walaupun
fixture-nya lengkap, tesnya tetap lebih longgar daripada kenyataan.

**Aturannya:** setiap kontrak yang dibaca dari aplikasi akuntansi butuh satu tes
yang membaca bentuk yang benar-benar dikirim, dengan `DisallowUnknownFields`,
bukan subset yang disusun dari sisi pembaca. Untuk Aging tesnya
`TestAgeingContractReadsTheWholePayload`. Enam kontrak lain belum punya
padanannya, dan tidak ada yang menjamin mereka tidak sedang dalam keadaan yang
sama.

### Yang membedakannya dari kejadian pertama

Yang pertama ketahuan dalam hitungan menit karena ada dua layar yang memakainya.
Yang kedua diam berminggu-minggu karena tidak ada yang memakainya. Endpoint yang
belum punya pemakai tidak terbukti bekerja hanya karena tesnya hijau.

---

## Perintah pemeriksa: `check-accounting-contracts`

Dua kejadian di atas sama-sama ditemukan dengan membaca sumber sisi seberang
dengan tangan. Itu tidak bisa diandalkan berulang, jadi sekarang ada
perintahnya:

```
hms-services -env-file .env check-accounting-contracts [-year N -month N] [-account-id N]
```

Ia meminta setiap laporan yang dibaca servis ini dari aplikasi akuntansi yang
**sedang berjalan**, lalu membandingkan jawabannya dengan struct yang
menerimanya. Tanpa `-year`/`-month` ia memakai bulan lalu — periode berjalan
bisa sah-sah saja kosong, dan laporan kosong tidak punya baris, padahal di
barislah medan-medan yang merepotkan tinggal.

Tiga ketidakcocokan yang dilaporkannya:

| Laporan | Artinya |
|---|---|
| `UNKNOWN` | server mengirim medan yang tidak dikenal — seluruh respons dibuang, endpointnya 503 |
| `MISSING` | kita mengharapkan medan yang tidak dikirim — tiba sebagai nilai kosong, tanpa galat |
| `FLATTENED` | server mengirim null, kita menjawab dengan nilai |

Yang pertama berisik dan murah ditemukan. Dua yang lain diam, dan dua-duanya
sudah pernah terjadi di sistem ini.

Keluarannya **jalur dan hitungan saja** — tidak ada satu pun nilai dari respons
yang dicetak, jadi laporannya aman ditempel ke chat atau issue tanpa ikut
membawa pasien, pihak ketiga, atau angka.

Perbandingannya dilakukan atas **hasil decode yang ditulis kembali**, bukan
atas struct lewat refleksi. Yang diukur jawaban yang benar-benar sampai ke
pembaca, lengkap dengan apa pun yang dilakukan tag json, pointer dan medan yang
dihilangkan terhadapnya.

Jalankan sebelum rilis, dan sesudah aplikasi akuntansi berubah. Logika
pembandingnya ada di `integrations/accounting/contractdiff.go` dengan tesnya
sendiri; perintahnya hanya mengambil dan mencetak.
