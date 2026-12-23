# Khanza mana yang dibaca hms_services

Catatan kasus, 23 Desember 2026.

Dokumen ini ada karena satu kegagalan yang terlihat seperti cacat kode ternyata
soal konfigurasi, dan karena cara memisahkan keduanya tidak akan terpikir lagi
nanti.

---

## Apa yang terjadi

Panel rincian di Daftar Billing — yang membaca tagihan satu kunjungan langsung
dari Khanza — menjawab 404 pada setiap nota yang dicoba. Tidak ada kode yang
salah, seluruh tes di dua sisi hijau, dan izin `billing.read` sudah diberikan.

Log hms-services hanya mencetak ini, berulang:

```
"method":"GET","path":"/api/v1/encounters/2026/11/30/000339/bill","status":404
"method":"GET","path":"/api/v1/encounters/2026/11/30/000338/bill","status":404
```

## Mengapa lognya tidak bisa dipakai

Nomor rawat Khanza mengandung garis miring, dan klien mengirimkannya ter-escape
(`2026%2F11%2F30%2F000339`). Log mencetak `r.URL.Path`, yang sudah ter-decode.
Jadi baris log itu terlihat **persis sama** baik ketika rutenya cocok maupun
ketika mux-nya tidak menemukan pola yang pas. Lognya tidak membedakan apa pun.

Tiga dugaan berdiri sejajar dan tidak satu pun bisa digugurkan dari log:

1. Rutenya tidak cocok — `{number}` tidak bisa membawa garis miring ter-escape.
2. Rutenya cocok, tapi pembacanya tidak menemukan kunjungan itu.
3. Rutenya cocok, kunjungannya ada, tapi memang belum ada tagihan tersimpan.

## Yang memisahkannya: 403 melawan 404

Pemisahnya satu permintaan ke endpoint **tetangga** pada nomor rawat yang sama,
dari Console peramban, oleh pengguna yang **tidak** memegang `encounter.read`:

```js
await fetch('/api/v1/encounters/2026%2F11%2F30%2F000339',
            {headers:{Accept:'application/json'}}).then(r => r.status)
```

Jawabannya **403**.

403 hanya bisa keluar kalau rutenya sudah cocok dan pemeriksaan izin sempat
berjalan. Satu angka itu menggugurkan dugaan pertama seluruhnya — termasuk
kekhawatiran bahwa `/encounters/{number}` dan `/timeline` tidak pernah bisa
dipakai dengan data sungguhan.

**Tekniknya yang layak diingat:** untuk memisahkan "rute tidak ketemu" dari
"data tidak ketemu", panggil endpoint bersaudara dengan pengguna yang izinnya
kurang. 403 membuktikan rutenya hidup; 404 membuktikan rutenya mati. Status
kode membawa keterangan yang tidak dibawa log.

## Sebab sebenarnya

Dengan routing tergugurkan, pembacanya yang diperiksa. `Bill()` memanggil
`Encounter()` lebih dulu, dan querynya tanpa join dan tanpa saringan:

```sql
SELECT ... FROM `reg_periksa` WHERE `no_rawat` = ? LIMIT 1
```

Tidak ada yang bisa keliru di situ. Jadi barisnya memang tidak ada — dan
pertanyaannya berpindah: tidak ada **di database yang mana**.

Ternyata dua aplikasi membaca dua Khanza yang berbeda:

| Aplikasi | Setelan | Database | Data terakhir |
|---|---|---|---|
| akuntansi-rsb2 | `SIK_PROD_*` | Khanza produksi | hari ini |
| hms_services | `LEGACY_DB_*` | `sik`, salinan | September 2025 |

Daftar Billing menampilkan 59.137 nota, seluruhnya 2026. Salinannya berhenti di
September 2025. Irisannya **nol**. Setiap panel rincian akan 404, selamanya, dan
tidak ada perbaikan di sisi layar yang bisa membuatnya berisi.

Tidak ada yang menjaga kedua setelan itu sejalan, dan tidak ada yang
memberitahu bahwa keduanya berbeda.

## Keputusan

hms_services diarahkan ke Khanza produksi, read-only. Panel rincian langsung
hidup.

Dua pilihan lain ditolak, dan sebabnya perlu tercatat:

**Tetap di salinan.** Panel rincian harus dicabut, bukan diperhalus pesannya.
Fitur yang tidak akan pernah berisi lebih buruk daripada fitur yang tidak ada.

**Menyegarkan salinannya secara berkala.** Ini yang paling berbahaya. Hari ini
ketidakcocokannya bersuara keras — 404. Begitu salinannya disegarkan sebagian,
nota 2026 bisa bertemu kunjungan 2025 dan HMS akan menampilkan rincian yang
salah **tanpa tanda apa pun**. Kegagalan yang diam lebih buruk daripada
kegagalan yang berisik.

## Syarat yang melekat pada keputusan ini

Root `CLAUDE.md` §7 memperlakukan MySQL legacy sebagai sumber eksternal
terlindungi. Karena hms_services kini membaca produksi, syaratnya mengikat:

- Kredensialnya **SELECT-only**, ditegakkan oleh GRANT database, bukan oleh
  niat baik kode. Periksa dengan `SHOW GRANTS FOR CURRENT_USER()`; yang boleh
  muncul hanya `GRANT SELECT`.
- Identitas terpisah dari identitas yang dipakai aplikasi akuntansi, supaya
  jejak aksesnya bisa dibedakan.
- Tidak ada perubahan skema, trigger, indeks, stored procedure, maupun
  penulisan apa pun — termasuk "sekali saja untuk memperbaiki data".
- `LEGACY_DB_MAX_CONNS` dijaga kecil. Ini database yang dipakai rumah sakit
  untuk bekerja; HMS menumpang membaca.
- Waktu pengamatan bukan waktu kejadian bisnisnya.

**Keadaan sebenarnya, 23 Desember 2026.** Dari lima syarat di atas, baru yang
terakhir dan separuh yang pertama terpenuhi. Akun yang dipakai `api`@`%` dengan
`GRANT SELECT ON *.*`:

| Syarat | Keadaan |
|---|---|
| Tidak bisa menulis | **terpenuhi** — tidak ada INSERT/UPDATE/DELETE/DDL |
| Terbatas satu database | belum — `*.*` mencakup seluruh server, `mysql` termasuk |
| Terbatas satu host | belum — `%` berarti dari mana saja di jaringan |
| Identitas terpisah | belum — `api` dipakai bersama integrasi lain |
| `LEGACY_DB_MAX_CONNS` kecil | terpenuhi — 5 |

Yang tertutup adalah bahaya terbesarnya: HMS tidak bisa merusak data rumah
sakit. Yang tersisa adalah luas kerusakan kalau kredensialnya bocor — `SELECT`
pada `mysql.user` berarti hash kata sandi setiap akun MySQL di server itu, root
termasuk, dan hash gaya lama dipecahkan luring dengan cepat. "Hanya SELECT" di
sini batas yang lebih longgar daripada kedengarannya.

Membuat akun khusus memerlukan wewenang di server produksi yang tidak dipegang
pengembang proyek ini. Jadi ini **permintaan kepada pemilik database, bukan
pekerjaan yang bisa dijadwalkan sendiri.** Sampai dikabulkan, pembacaan Khanza
produksi oleh HMS berstatus *development-ready* saja; release gate di root
`CLAUDE.md` §13 belum terpenuhi.

Satu hal yang tidak boleh dilakukan sambil menunggu: mencabut `*.*` dari `api`
untuk merapikannya. Akun itu kemungkinan dipakai sistem lain, dan yang bisa
memastikannya hanya pemegang root di server itu.

## Yang belum beres

404 masih ditampilkan sebagai "Tagihan tidak dapat dimuat" dengan tombol
"Coba lagi". Setelah perpindahan ini sebagian besar kunjungan punya tagihan,
tapi tidak semuanya — registrasi yang dibatalkan atau dihapus tetap akan 404.
Kunjungan tanpa tagihan tercatat bukan kegagalan, dan menyuruh orang mencoba
lagi menyuruhnya mengulangi sesuatu yang hasilnya selalu sama.

## Klaim yang dicabut

Kalimat di panel rincian berbunyi "Rincian ini dibaca dari Khanza — keadaan
sekarang". Saat ditulis, kalimat itu **tidak benar**: yang dibacanya keadaan
September 2025. Kalimatnya benar sekarang, tapi benarnya karena konfigurasi
berubah, bukan karena pernyataannya pernah diperiksa. Pernyataan tentang
kesegaran data tidak boleh ditulis tanpa memeriksa sumbernya lebih dulu.
