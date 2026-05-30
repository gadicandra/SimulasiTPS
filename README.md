# Simulasi Pengisian Tempat Duduk Kantin

**Mata kuliah:** Pemodelan & Simulasi Stokastik — Teknik (Informasi), Universitas Gadjah Mada
**Jenis:** Simulasi kejadian-diskrit berbasis agen (*agent-based discrete-event simulation*) yang berjalan di browser, tanpa proses build.
**Ciri khas versi ini:** model pemilihan meja **Multinomial Logit**, durasi makan **Erlang(3)**, dan ukuran rombongan **Zero-Truncated Poisson** — plus preferensi **colokan listrik** dan **penghindaran keramaian**.

---

## Daftar Isi

1. [Apa Projek Ini](#1-apa-projek-ini)
2. [Cara Menjalankan](#2-cara-menjalankan)
3. [Dua Mode: Langsung & Monte Carlo](#3-dua-mode-langsung--monte-carlo)
4. [Fitur & Kontrol](#4-fitur--kontrol)
5. [Tata Letak Kantin](#5-tata-letak-kantin)
6. [Membaca Angka — Panel Statistik](#6-membaca-angka--panel-statistik)
7. [Membaca Angka — Grafik](#7-membaca-angka--grafik)
8. [Membaca Angka — Tabel Monte Carlo](#8-membaca-angka--tabel-monte-carlo)
9. [Model Matematis & Perhitungan](#9-model-matematis--perhitungan)
10. [Mengapa Distribusi-Distribusi Ini?](#10-mengapa-distribusi-distribusi-ini)
11. [Apa yang Berbeda dari Versi Sebelumnya](#11-apa-yang-berbeda-dari-versi-sebelumnya)
12. [Glosarium Istilah](#12-glosarium-istilah)
13. [Asumsi & Keterbatasan](#13-asumsi--keterbatasan)
14. [Struktur Berkas & Arsitektur](#14-struktur-berkas--arsitektur)

---

## 1. Apa Projek Ini

Ini adalah **simulasi stokastik** yang memodelkan bagaimana sebuah kantin terisi sepanjang hari (**08:00–18:00**). Alih-alih memakai rumus antrean tertutup (mis. M/M/c), kita **mensimulasikan langsung** tiap kejadian acak — siapa datang, kapan, berapa orang, memilih meja mana, berapa lama makan — lalu mengamati metrik agregat yang muncul: okupansi, panjang antrean, jumlah yang tertolak, dan waktu tunggu.

Kata kunci **"stokastik"** berarti *melibatkan keacakan*. Hasil tiap kali dijalankan akan berbeda, persis seperti hari yang berbeda di kantin sungguhan. Tujuannya bukan memprediksi satu angka pasti, melainkan memperlihatkan **bagaimana perilaku sistem berubah** saat parameter diubah, dan — lewat mode Monte Carlo — **seberapa yakin** kita terhadap angka rata-ratanya.

Empat sumber keacakan / pengambilan keputusan yang dimodelkan:

| Pertanyaan | Proses / model | Distribusi |
|---|---|---|
| Kapan rombongan datang? | Proses Poisson tak-homogen | Poisson |
| Berapa orang per rombongan? | Ukuran rombongan acak (1–4) | Zero-Truncated Poisson |
| Memilih meja yang mana? | Pilihan diskret berbasis utilitas | Multinomial Logit (softmax) |
| Berapa lama mereka duduk? | Durasi makan tiga-fase | Erlang(3) |

---

## 2. Cara Menjalankan

Tidak ada proses build. Dependensi diambil dari CDN (Chart.js untuk grafik, KaTeX untuk rumus, Inter untuk font).

```bash
# paling sederhana
xdg-open index.html

# disarankan: lewat server lokal agar CDN/CORS aman
python3 -m http.server 8000   # buka http://localhost:8000
```

---

## 3. Dua Mode: Langsung & Monte Carlo

Toggle di bagian atas halaman berpindah antara dua cara memakai simulasi yang sama:

### Mode "Simulasi Langsung"
Menjalankan **satu hari** (satu realisasi acak) secara beranimasi di atas denah kantin. Cocok untuk **memahami mekanisme** — melihat rombongan datang, memilih meja (mempertimbangkan tepi, colokan, dan keramaian), antre, dan pergi. Ditemani 6 grafik *real-time* dan panel statistik.

> ⚠️ Satu run = satu sampel acak. Angka yang muncul **berderau** (*noisy*) dan tidak boleh dijadikan kesimpulan tunggal. Untuk kesimpulan yang sahih, pakai mode Monte Carlo.

### Mode "Monte Carlo"
Menjalankan **banyak hari sekaligus** (mis. 100 replikasi) tanpa animasi (*headless*), memakai parameter yang sama di panel samping, lalu melaporkan **rata-rata ± selang kepercayaan 95%**. Inilah cara mengubah animasi yang berderau menjadi **statistik yang bisa dipertahankan**. (Lihat [§8](#8-membaca-angka--tabel-monte-carlo).)

---

## 4. Fitur & Kontrol

### Tombol
- **▶ / ⏸** — Play/Pause animasi (mode Langsung).
- **⟲** — Reset ke 08:00, kosongkan kantin (juga menerapkan ulang seed).
- **1× / 3× / 5× / 10×** — Kecepatan waktu simulasi. Tiap detik nyata memajukan kira-kira `2 × kecepatan` menit-simulasi (pada 10× ≈ 20 menit-simulasi/detik, sehari penuh ≈ 30 detik).

### Slider parameter

**Kedatangan**
| Parameter | Lambang | Arti | Rentang |
|---|---|---|---|
| Laju Kedatangan | λ (`arrival`) | Laju kedatangan **dasar**, satuan **rombongan/menit** | 0,5–4 |
| Pengali Jam Siang | A (`peak`) | Berapa kali lipat laju memuncak pukul 12:00 | 1–6 |
| Ukuran Rombongan | λ𝓰 (`group`) | Parameter ZT-Poisson ukuran rombongan | 0,5–3,5 |
| Kapasitas Antrian | — | Maksimum **rombongan** yang boleh menunggu | 0–50 |

**Preferensi Meja (koefisien utilitas logit)**
| Parameter | Lambang | Arti | Rentang |
|---|---|---|---|
| Bonus Tepi | β_e (`edge`) | Tambahan utilitas untuk meja di tepi ruangan | 0–5 |
| Bonus Tepi Atas | β_t (`topBonus`) | Tambahan utilitas tepi **atas** vs tepi bawah | 0–2 |
| Bonus Colokan | β_s (`socketBonus`) | Tambahan utilitas meja ber-colokan (bagi yang butuh) | 0–3 |
| Penalti Keramaian | β_c (`crowdPenalty`) | Pengurang utilitas per **meja tetangga** yang terisi | 0–3 |

**Lainnya**
| Parameter | Lambang | Arti | Rentang |
|---|---|---|---|
| Durasi Makan | μ (`duration`) | Rata-rata lama makan (Erlang 3 fase), menit | 10–60 |
| Seed RNG | — | Benih pembangkit acak; kosong = acak tiap run | bebas (angka) |

> Ukuran kantin **tetap 4 × 10 meja** (lihat [§5](#5-tata-letak-kantin)) dan tidak diatur lewat slider pada versi ini.

---

## 5. Tata Letak Kantin

Kantin adalah grid **4 baris × 10 kolom = 40 meja**, tiap meja **4 kursi** → **160 kursi**. Konter makanan ada di paling atas.

```
            ┌──────── TEMPAT PEMBELIAN MAKANAN ────────┐

  Baris 0   ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢   ← Tepi Atas
  Baris 1   ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣   ┐
                                    ├ Tengah (digabung secara visual)
  Baris 2   ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣   ┘
  Baris 3   ▢ ▢ ⚡▢ ▢ ▢ ▢ ⚡▢ ▢ ▢   ← Tepi Bawah (⚡ colokan di kolom 2 & 7)
```

- **Tepi** = baris terluar (baris 0 dan baris 3). **Tengah** = baris 1 dan 2.
- **Colokan listrik (⚡)** hanya ada di **tepi bawah, kolom 2 dan 7**. Inilah meja yang diperebutkan rombongan pembawa laptop.
- Tiap rombongan diberi **warna** berbeda sehingga terlihat duduk bersama; kursi kosong digambar abu-abu. Titik amber kecil pada kursi menandai rombongan yang **butuh colokan**.

---

## 6. Membaca Angka — Panel Statistik

Panel "Statistik" di mode Langsung menampilkan **keadaan saat ini** (kecuali yang bertanda kumulatif). Penting: **"datang/dilayani/ditolak" dihitung dalam ORANG**, sedangkan antrean internal disimpan per **rombongan**.

| Metrik | Satuan | Arti persis |
|---|---|---|
| **Okupansi** | % | Persentase kursi yang **sedang** terisi (`kursi terisi ÷ 160 × 100`). |
| **Antrean** | orang | Jumlah **orang** yang sedang menunggu (gabungan ukuran semua rombongan di antrean). |
| **Datang** | orang | Total orang yang tiba **sejak 08:00** (kumulatif). |
| **Dilayani** | orang | Total orang yang **sudah selesai makan dan pergi** (kumulatif). |
| **Ditolak** | orang | Total orang yang batal karena antrean penuh (kumulatif). |
| **Tunggu (m)** | menit | Rata-rata waktu tunggu **rombongan yang sempat antre** (lihat catatan). |

> **Catatan "Tunggu":** hanya rombongan yang *pernah masuk antrean* yang dihitung. Rombongan yang langsung dapat meja (tunggu 0) **tidak** ikut dirata-rata. Jadi angka ini adalah "rata-rata tunggu bagi yang harus menunggu", bukan seluruh pengunjung.

---

## 7. Membaca Angka — Grafik

Karena sumbu di UI tidak selalu mencantumkan satuan, berikut makna tiap grafik. **Frekuensi** di histogram artinya "berapa banyak kejadian yang jatuh di rentang itu".

### Mode Langsung (6 grafik)

**① Laju Kedatangan λ(t)**
- Sumbu-X: waktu (08:00–18:00). Sumbu-Y: laju kedatangan dalam **rombongan per menit**.
- Kurva **teoretis** (rumus), bukan hasil acak. Berubah seketika saat slider digeser. Bentuk lonceng yang memuncak pukul 12:00 = efek jam makan siang.

**② Okupansi (%)**
- Sumbu-X: waktu. Sumbu-Y: persen kursi terisi (0–100).
- Hasil **empiris** (terukur dari simulasi), jadi bergerigi/berderau. Bandingkan dengan kurva ①: okupansi naik mengikuti lonjakan kedatangan, lalu turun saat orang pergi.

**③ Penggunaan per Tipe Meja** — **4 batang**
- **Tepi Atas · Tepi Bawah (Colokan) · Tepi Bawah · Tengah**. Sumbu-Y: **jumlah kumulatif pemakaian kursi** (berapa kali kursi tipe itu diduduki sejak 08:00) — bukan okupansi sesaat.
- Memperlihatkan efek koefisien logit: naikkan *Bonus Tepi* → batang tepi membesar; naikkan *Bonus Colokan* → batang "Tepi Bawah (Colokan)" menonjol meski hanya ada 2 meja colokan.

**④ Dinamika Antrean** (dua sumbu-Y)
- Sumbu-X: waktu.
- Garis biru (sumbu kiri): jumlah **orang yang sedang antre** pada tiap waktu.
- Garis merah (sumbu kanan): **penolakan kumulatif** (total orang ditolak, hanya naik).
- Lonjakan biru saat 12:00 = penumpukan; jika garis merah ikut naik berarti kapasitas + antrean sudah jebol.

**⑤ Histogram Waktu Tunggu**
- Sumbu-X: rentang menit tunggu (8 bin, mis. `0–4`, `4–9`, …). Sumbu-Y: **frekuensi** = berapa **rombongan** yang waktu tunggunya jatuh di rentang itu.
- Menjawab "tunggunya seberapa lama, dan apakah ada ekor panjang?" — informasi yang hilang kalau hanya melihat rata-rata di panel statistik.

**⑥ Ukuran Rombongan: Empiris vs ZT-Poisson**
- Sumbu-X: ukuran rombongan 1, 2, 3, 4. Sumbu-Y: **jumlah rombongan** (count).
- Batang **Empiris** (amber) = yang benar-benar muncul di simulasi. Batang **Teoretis** (abu) = ekspektasi distribusi Zero-Truncated Poisson × total rombongan.
- Kalau keduanya berhimpit, itu **validasi visual** bahwa pembangkit acak menghasilkan distribusi yang benar.

### Mode Monte Carlo (2 grafik)

**⑦ Sebaran Okupansi Puncak antar-Run** — Sumbu-X: rentang okupansi puncak (%); Sumbu-Y: berapa run yang puncaknya jatuh di rentang itu.

**⑧ Sebaran Laju Penolakan antar-Run** — Sumbu-X: rentang laju penolakan (%); Sumbu-Y: berapa run yang jatuh di rentang itu.

> Kedua histogram ini memperlihatkan **variasi antar-hari**. Jika hanya satu batang (mis. okupansi puncak selalu 100%), artinya pada parameter itu sistem konsisten jenuh setiap hari — turunkan λ untuk melihat sebaran yang lebih kaya.

---

## 8. Membaca Angka — Tabel Monte Carlo

Setiap baris adalah satu metrik, dirangkum dari **N replikasi** (slider *Jumlah Replikasi*, 10–1000):

| Kolom | Arti |
|---|---|
| **Rata-rata** | Nilai harapan metrik di seluruh N run. |
| **95% CI** | Setengah-lebar selang kepercayaan (±). Kita 95% yakin **rata-rata sebenarnya** ada di `rata-rata ± CI`. Makin banyak N → CI makin sempit. |
| **Std** | Simpangan baku **antar-run** — variasi dari satu hari ke hari lain. Beda dari CI: Std mengukur sebaran data, CI mengukur ketidakpastian estimasi rata-rata. |

Metrik & satuannya:
- **Okupansi puncak (%)** — okupansi tertinggi yang dicapai dalam satu run.
- **Laju penolakan (%)** — `orang ditolak ÷ total orang datang × 100`.
- **Waktu tunggu rata-rata (mnt)** — rata-rata tunggu (di antara yang antre) per run.
- **Throughput (orang dilayani)** — total orang yang selesai dilayani dalam satu run. (Orang yang masih duduk saat 18:00 belum dihitung.)

Baris meta di bawah tombol menunjukkan `N · seed · waktu komputasi (ms)`.

**Rumus CI** (aproksimasi normal, layak karena rata-rata dari banyak run mendekati normal — Teorema Limit Pusat):

$$
\text{CI}_{95\%} = \bar{x} \pm 1{,}96 \cdot \frac{s}{\sqrt{N}}
$$

dengan $\bar{x}$ rata-rata, $s$ simpangan baku sampel, $N$ jumlah replikasi.

---

## 9. Model Matematis & Perhitungan

Satuan waktu internal = **menit sejak tengah malam** (08:00 = 480, 18:00 = 1080). Tiap langkah simulasi maju `dt` menit (kecil & bervariasi di mode Langsung; tetap `dt = 1` di mode headless).

### 9.1 Kedatangan — Proses Poisson Tak-Homogen

Banyaknya **rombongan** yang datang pada selang kecil `dt` mengikuti Poisson dengan laju bergantung waktu:

$$
\lambda(t) = \lambda_{\text{base}} \left(1 + (A-1)\, e^{-\frac{(t - t_{\text{peak}})^2}{2\sigma^2}}\right)
$$

- $\lambda_{\text{base}}$ — slider *Laju Kedatangan* (rombongan/menit).
- $A$ — slider *Pengali Jam Siang*; saat $t = t_{\text{peak}}$ laju menjadi $\lambda_{\text{base}} \cdot A$.
- $t_{\text{peak}} = 720$ (12:00), $\sigma = 60$ menit → lonceng Gauss selebar ±1 jam di sekitar makan siang.
- Per langkah: `n ~ Poisson(λ(t) · dt)` rombongan datang.

### 9.2 Ukuran Rombongan — Zero-Truncated Poisson

Tiap kedatangan adalah **satu rombongan**, ukurannya ditarik dari Poisson yang dibuang nilai nolnya, lalu ditrunkasi atas di 4:

$$
P(G = k) = \frac{e^{-\lambda_g}\,\lambda_g^{\,k}}{k!\,\left(1 - e^{-\lambda_g}\right)}, \qquad k \ge 1, \quad G = \min(k, 4)
$$

- $\lambda_g$ — slider *Ukuran Rombongan*. Implementasi: tarik `Poisson(λ_g)` berulang sampai $\ge 1$, lalu batasi maksimum 4 (kapasitas satu meja).
- Berbeda dari versi Binomial sebelumnya — lebih natural untuk ukuran kelompok sosial (lihat [§10](#10-mengapa-distribusi-distribusi-ini)).

### 9.3 Pemilihan Meja — Multinomial Logit

Tidak lagi sekadar pemilihan berbobot tepi-vs-tengah. Tiap meja kandidat (yang punya **kursi kosong ≥ $G$**) diberi skor **utilitas** $U_j$, lalu dipilih dengan probabilitas **softmax**:

$$
P(\text{meja}_j) = \frac{e^{U_j}}{\sum_k e^{U_k}}
$$

$$
U_j = \beta_e \mathbf{1}_{\text{tepi}} + \beta_t \mathbf{1}_{\text{atas}} + \beta_s \cdot s_j - \beta_c \cdot \rho \cdot n_{\text{tetangga}}
$$

- $\beta_e$ (*Bonus Tepi*) — utilitas ekstra untuk meja di baris terluar.
- $\beta_t$ (*Bonus Tepi Atas*) — utilitas ekstra khusus tepi atas (dekat konter).
- $\beta_s$ (*Bonus Colokan*) — utilitas meja ber-colokan; $s_j = 1$ jika rombongan **butuh colokan** dan meja punya colokan, $s_j = 0{,}05$ jika meja punya colokan tetapi rombongan tak butuh (daya tarik kecil), $s_j = 0$ jika tak ada colokan.
- $\beta_c$ (*Penalti Keramaian*) — pengurang per **meja tetangga** (kiri/kanan/atas/bawah) yang terisi, $n_{\text{tetangga}} \in \{0,\dots,4\}$.
- $\rho$ (**skala penalti fallback**) — $\rho = 1$ jika masih ada minimal satu meja kandidat **tanpa tetangga terisi**; jika semua kandidat ramai, $\rho = 0{,}3$ agar penalti melunak dan orang tetap mau duduk daripada antre.

**Kebutuhan colokan:** tiap rombongan punya peluang **30%** (`PROB_NEEDS_SOCKET = 0.30`) membawa laptop → memprioritaskan dua meja ber-colokan (tepi bawah kolom 2 & 7).

### 9.4 Durasi Makan — Erlang(3)

Durasi makan dimodelkan sebagai **tiga fase berturut-turut** (ambil makanan, makan, istirahat/ngobrol), masing-masing eksponensial:

$$
T_{\text{makan}} \sim \text{Erlang}(3, \mu) = \sum_{i=1}^{3} \text{Exp}\!\left(\tfrac{3}{\mu}\right), \qquad T_{\text{makan}} \ge 10 \text{ menit}
$$

- $\mu$ — slider *Durasi Makan* (rata-rata total, menit). Tiap fase berlaju $3/\mu$ sehingga ekspektasi total tepat $\mu$.
- Dibatasi minimum 10 menit. Satu rombongan **datang, makan, dan pergi bersama**; saat $t - t_{\text{duduk}} \ge T_{\text{makan}}$, semua kursinya dibebaskan serentak.

### 9.5 Antrean & Penolakan

Jika tak ada meja muat saat rombongan datang:
- **Antre** bila antrean < `maxQueue` rombongan (slider *Kapasitas Antrian*) — model **FIFO dengan *head-of-line blocking***: rombongan terdepan dilayani lebih dulu; jika ia belum dapat meja, yang di belakang ikut menunggu meski mungkin muat.
- **Ditolak** (seluruh rombongan, tak dipecah) bila antrean penuh.

### 9.6 Pembangkit Acak Ber-seed (RNG)

Semua keacakan ditarik dari satu PRNG **mulberry32** ber-seed. Dengan seed yang sama, urutan acak identik → run **reproducible**. Di Monte Carlo, replikasi ke-$i$ memakai `seed + i` agar tiap run berbeda namun keseluruhan eksperimen tetap bisa diulang persis. Kalau kolom Seed dikosongkan, dipakai `Math.random` (acak murni, tidak reproducible).

---

## 10. Mengapa Distribusi-Distribusi Ini?

Bukan pilihan sembarang — tiap distribusi adalah model baku untuk fenomena yang diwakilinya.

**Poisson untuk kedatangan.** Proses Poisson adalah model standar untuk **kejadian langka yang saling bebas** sepanjang waktu kontinu. Kita pakai versi **tak-homogen** (laju $\lambda(t)$ berubah terhadap waktu) karena kantin punya jam sibuk — laju konstan tak bisa menangkap lonjakan makan siang.

**Zero-Truncated Poisson untuk ukuran rombongan.** Ukuran rombongan harus **diskret dan minimal 1** (tak ada rombongan beranggota 0 yang datang). Poisson biasa memberi peluang pada nol; mentrunkasi nol membuatnya sesuai untuk "berapa orang yang datang bersama". Trunkasi atas di 4 menjaga rombongan muat di satu meja. Dibanding Binomial(3) versi lama, ZT-Poisson terasa lebih natural untuk ukuran kelompok sosial — ekornya lebih luwes dan parameternya satu ($\lambda_g$).

**Erlang(3) untuk durasi makan.** Eksponensial murni bersifat *memoryless* sehingga banyak menghasilkan durasi sangat pendek (tidak realistis — orang jarang makan 1 menit lalu pergi). **Erlang adalah jumlah beberapa eksponensial**, jadi memodelkan makan sebagai rangkaian fase. Hasilnya distribusi yang **memuncak di tengah** dan jarang terlalu singkat — jauh lebih masuk akal untuk durasi makan, sambil tetap punya ekor panjang yang wajar.

**Multinomial Logit untuk pemilihan meja.** Orang tidak memilih meja secara seragam, juga tidak hanya berdasar satu faktor. Logit (softmax atas utilitas) adalah **model pilihan diskret baku** dalam ekonometrika: tiap atribut meja (tepi, dekat konter, ada colokan, sepi/ramai) menyumbang ke utilitas lewat koefisien yang bisa disetel, dan peluang memilih sebanding dengan $e^{U}$. Ini menangkap *trade-off* realistis — mis. rela meja tengah yang sepi daripada tepi yang ramai — yang tak bisa diungkap pemilihan berbobot sederhana.

---

## 11. Apa yang Berbeda dari Versi Sebelumnya

Versi ini (oleh Nabil) mengembangkan model dasar simulasi kantin dengan beberapa peningkatan:

| Aspek | Versi sebelumnya | Versi ini |
|---|---|---|
| Ukuran rombongan | Binomial tergeser $1 + \text{Bin}(3,p)$ | **Zero-Truncated Poisson**, trunkasi atas di 4 |
| Durasi makan | Eksponensial murni | **Erlang(3)** — tiga fase, jarang terlalu pendek |
| Pemilihan meja | Berbobot tepi vs tengah | **Multinomial Logit** atas utilitas multi-atribut |
| Atribut meja | Tepi / tengah | + **tepi atas**, **colokan listrik**, **keramaian tetangga** |
| Colokan | — | 30% rombongan butuh colokan; 2 meja ber-colokan |
| Penalti keramaian | — | Penalti per meja tetangga, dengan **fallback** $\rho=0{,}3$ |
| Kapasitas antrian | Tetap 15 | **Slider** 0–50 |
| Ukuran kantin | Slider baris × kolom | **Tetap 4 × 10** |

---

## 12. Glosarium Istilah

- **Stokastik** — melibatkan keacakan; lawannya *deterministik* (hasil selalu sama).
- **Okupansi (*occupancy*)** — proporsi/persentase kursi yang terisi.
- **RNG / PRNG** — pembangkit angka acak; *Pseudo*-RNG deterministik namun tampak acak; seed sama → urutan sama.
- **Seed** — nilai awal RNG. Seed sama → hasil simulasi **reproducible**.
- **Proses Poisson** — model kedatangan kejadian acak independen dengan laju tertentu. *Tak-homogen* = lajunya berubah terhadap waktu.
- **Zero-Truncated Poisson** — distribusi Poisson yang dibuang nilai nolnya, sehingga $G \ge 1$.
- **Distribusi Erlang($k$, μ)** — jumlah $k$ eksponensial; memodelkan waktu yang terdiri dari $k$ fase berurutan. $k=1$ identik dengan eksponensial.
- **Eksponensial / *memoryless*** — distribusi waktu antar/lama kejadian; peluang selesai tak bergantung sudah berapa lama berlalu.
- **Multinomial Logit / softmax** — model pilihan diskret: peluang memilih opsi $j$ sebanding dengan $e^{U_j}$, dengan $U_j$ utilitas opsi itu.
- **Utilitas** — skor numerik daya tarik suatu opsi, dirakit dari atribut-atributnya lewat koefisien yang bisa disetel.
- **Monte Carlo** — menjalankan **banyak replikasi acak** lalu merata-ratakan untuk mengestimasi besaran yang sulit dihitung analitis.
- **Replikasi** — satu kali jalan simulasi penuh (satu "hari").
- **Selang Kepercayaan / CI** — rentang di sekitar rata-rata yang, dengan keyakinan 95%, memuat rata-rata sebenarnya.
- **Simpangan baku / Std** — ukuran sebaran data terhadap rata-ratanya.
- **Throughput** — banyak orang yang berhasil dilayani sampai selesai.
- **FIFO / *head-of-line blocking*** — yang datang duluan dilayani duluan; jika rombongan terdepan belum dapat meja, yang di belakang ikut menunggu walau muat.
- **Headless** — berjalan tanpa antarmuka/animasi; dipakai mode Monte Carlo agar ratusan run cepat.
- **Teorema Limit Pusat (*CLT*)** — rata-rata banyak sampel acak cenderung normal; membenarkan rumus CI di §8.
- **λ (lambda)** — laju kedatangan. **μ (mu)** — rata-rata durasi. **β (beta)** — koefisien utilitas dalam logit.

---

## 13. Asumsi & Keterbatasan

- **Satu realisasi acak per run** (mode Langsung). Jalankan ulang memberi hasil berbeda; pakai Monte Carlo untuk kesimpulan.
- **Rombongan utuh** — tak ada pemecahan ke beberapa meja, tak ada perilaku batal-antre setelah lama menunggu (*reneging*) atau menolak masuk antrean panjang (*balking*).
- **Preferensi level meja** — "tepi"/"atas" mengacu posisi meja di ruangan, bukan kursi spesifik.
- **Colokan disederhanakan** — hanya 2 meja ber-colokan (tepi bawah kolom 2 & 7); kebutuhan colokan ditarik sekali per rombongan (30%) dan tidak mengubah durasi makan.
- **Pelayanan makanan tak dimodelkan** — konter hanya elemen visual; fokus murni pada okupansi tempat duduk.
- **Tata letak tetap 4 × 10 meja**, **1 meja = 4 kursi**, dan durasi simulasi **08:00–18:00** bersifat tetap.

---

## 14. Struktur Berkas & Arsitektur

| Berkas | Isi |
|---|---|
| `index.html` | Struktur halaman: toggle mode, panel parameter, statistik, legenda, grafik, rumus model. |
| `style.css` | Tata letak grid responsif (sidebar melipat di layar < 900px). |
| `app.js` | Seluruh logika: RNG, `Simulation`, `Renderer` (canvas), `Charts`, runner Monte Carlo. |

Arsitektur `app.js`:

- **`mulberry32` / `Rand`** — PRNG ber-seed + utilitas acak: `exp` (eksponensial via *inverse transform*), `erlang(k, mean)` (jumlah $k$ eksponensial), `poisson` (algoritma Knuth), `ztPoisson` (Poisson dibuang-nol, ditrunkasi di 4), `weightedChoice` (pemilihan berbobot dengan *epsilon guard*).
- **`Simulation`** — *state* & dinamika murni (tanpa DOM): kedatangan, `pickTable` (Multinomial Logit + fallback keramaian), `countOccupiedNeighbors`, keberangkatan, antrean. `step(dt)` adalah satu langkah waktu, dipakai bersama oleh mode Langsung dan headless.
- **`runHeadless(params, seed)`** — menjalankan satu replikasi penuh tanpa animasi, mengembalikan metrik akhir (okupansi puncak, laju penolakan, rata-rata tunggu, throughput).
- **`summarize(arr)`** — rata-rata, Std, dan 95% CI. **`histogram(...)`** — pembagian nilai ke bin.
- **`Renderer`** — menggambar denah, konter, meja (tepi/tengah, ikon ⚡ colokan), kursi (berwarna per rombongan, tanda butuh-colokan), antrean, dan jam ke `<canvas>`.
- **`Charts`** — membungkus instance Chart.js (6 grafik mode Langsung + 2 grafik Monte Carlo) dan memperbaruinya, termasuk overlay teoretis ZT-Poisson pada histogram ukuran rombongan.

---

*Dokumen ini menjelaskan model & implementasi versi dengan pemilihan meja Multinomial Logit (tepi, colokan, keramaian), durasi makan Erlang(3), ukuran rombongan Zero-Truncated Poisson, RNG ber-seed, dan mode analisis Monte Carlo.*
