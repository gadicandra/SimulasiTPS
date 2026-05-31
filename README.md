# Simulasi Pengisian Tempat Duduk Kantin SGLC

**Mata kuliah:** Pemodelan & Simulasi Stokastik — Teknik Informasi, Universitas Gadjah Mada
**Jenis:** Simulasi kejadian-diskrit berbasis agen yang berjalan di browser, tanpa proses build.

Simulasi stokastik yang memodelkan bagaimana kantin SGLC terisi sepanjang hari (**08:00–16:00**): siapa datang, kapan, berapa orang, memilih meja mana, dan berapa lama duduk — lalu mengamati metrik agregat (okupansi, antrean, penolakan, waktu tunggu).

## Tautan

- 🌐 **Aplikasi (live):** https://simulasi-kantin-sglc.vercel.app/
- 📝 **Artikel Notion:** https://www.notion.so/Simulasi-Pengisian-Tempat-Duduk-Kantin-SGLC-dengan-Model-Stokastik-3710cb166a5f8073b948d4764200e7c1
- 💻 **Kode sumber:** https://github.com/gadicandra/SimulasiTPS

## Anggota Kelompok

- 24/535330/TK/59377 — Garjita Adicandra
- 24/539797/TK/59872 — Arnold Gavrael B. S.
- 24/545232/TK/60628 — M. Nabil Fitriansyah Boernama

---

## 1. Apa Projek Ini

Alih-alih memakai rumus antrean tertutup (mis. M/M/c), kita **mensimulasikan langsung** tiap kejadian acak lalu mengamati perilaku sistem yang muncul. "Stokastik" berarti melibatkan keacakan — tiap run berbeda, seperti hari yang berbeda di kantin sungguhan. Tujuannya bukan satu angka pasti, melainkan melihat **bagaimana sistem berubah** saat parameter diubah, dan lewat mode Monte Carlo **seberapa yakin** kita pada rata-ratanya.

Empat sumber keacakan yang dimodelkan:

| Pertanyaan | Proses / model | Distribusi |
|---|---|---|
| Kapan rombongan datang? | Proses Poisson tak-homogen (puncak jam 12:00) | Poisson |
| Berapa orang per rombongan? | Ukuran rombongan acak (1–4) | Zero-Truncated Poisson |
| Memilih meja yang mana? | Pilihan diskret berbasis bobot meja | Conditional Logit (softmax) |
| Berapa lama mereka duduk? | Durasi makan tiga-fase | Erlang(3) |

---

## 2. Cara Menjalankan

Tidak ada proses build. Dependensi diambil dari CDN (Chart.js untuk grafik, KaTeX untuk rumus, Inter untuk font).

```bash
# disarankan: lewat server lokal agar CDN/CORS aman
python3 -m http.server 8000   # lalu buka http://localhost:8000

# atau langsung
xdg-open index.html
```

---

## 3. Dua Mode

**Simulasi Langsung** — menjalankan satu hari (satu realisasi acak) secara beranimasi di atas denah kantin, ditemani 6 grafik real-time dan panel statistik. Cocok untuk memahami mekanisme.

> ⚠️ Satu run = satu sampel acak, hasilnya berderau. Untuk kesimpulan yang sahih, pakai mode Monte Carlo.

**Monte Carlo** — menjalankan banyak hari (mis. 100 replikasi) tanpa animasi (*headless*) dengan parameter sama, lalu melaporkan **rata-rata ± selang kepercayaan 95% (CI)**.

---

## 4. Model Pemilihan Meja

Semua rombongan **diperlakukan sama** (homogen) dalam berperilaku — yang membedakan hanya ukuran dan durasi makan yang acak. Pemilihan meja **murni berdasar bobot/skor meja**: tiap meja diberi skor daya tarik, dan peluang dipilih sebanding dengan `e^skor` (softmax / Conditional Logit, McFadden 1974):

$$ P(\text{meja } j) = \frac{e^{\text{skor}_j}}{\sum_k e^{\text{skor}_k}} $$

Skor disusun dari **dua bonus terpisah yang bisa diatur via slider**:

| Jenis meja | Skor | Catatan |
|---|---|---|
| **Colokan** (4 meja barisan bawah) | `socketBonus` (default 3.2) | Bobot tertinggi |
| **Dekat penjual** (barisan atas) | `sellerBonus` (default 2.0) | Disukai semua |
| **Meja lainnya** | 0 | Netral |

Selama `socketBonus > sellerBonus`, urutan prioritasnya **colokan > dekat penjual > lainnya**. Keduanya bebas diubah untuk analisis sensitivitas. Sebuah meja hanya menjadi kandidat bila kursi kosongnya cukup untuk ukuran rombongan.

---

## 5. Tata Letak Kantin

Grid **4 baris × 10 kolom = 40 meja**, tiap meja **4 kursi** → **160 kursi**. Konter makanan ada di paling atas.

```
            ┌──────── TEMPAT PEMBELIAN MAKANAN ────────┐

  Baris 0   ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢   ← Dekat penjual (disukai semua)
  Baris 1   ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣   ┐
                                    ├ Meja biasa
  Baris 2   ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣   ┘
  Baris 3   ▢ ▢ ⚡⚡▢ ▢ ⚡⚡▢ ▢   ← 4 meja colokan (ke-3,4,7,8 dari kiri)
```

Horizon simulasi: **08:00–16:00** (8 jam operasional).

---

## 6. Kontrol & Parameter

**Tombol:** ▶/⏸ play-pause · ⟲ reset (kosongkan kantin, terapkan ulang seed) · 1×/3×/5×/10× kecepatan (pada 10× ≈ 20 menit-simulasi/detik, sehari ≈ 24 detik).

**Slider parameter (7):**

| Parameter | Kunci | Default | Rentang | Peran |
|---|---|---|---|---|
| Laju Kedatangan (λ) | `arrival` | 2.0 | 0,5–4 | Laju dasar (rombongan/menit), Poisson |
| Pengali Jam Siang | `peak` | 3.0 | 1–6 | Tinggi lonjakan pukul 12:00 |
| Ukuran Rombongan | `group` | 1.5 | 0,5–3,5 | Parameter ZT-Poisson |
| Kapasitas Antrian | `maxQueue` | 15 | 0–50 | Ambang penolakan (rombongan) |
| Bonus Tepi Atas | `sellerBonus` | 2.0 | 0–5 | Skor meja dekat penjual |
| Bonus Colokan | `socketBonus` | 3.2 | 0–5 | Skor 4 meja colokan |
| Durasi Makan (μ) | `duration` | 20 | 10–60 | Rata-rata lama makan (Erlang 3 fase), menit |

Plus input **Seed RNG** (kosong = acak) dan, di mode Monte Carlo, slider **Jumlah Replikasi (N)** (10–1000).

> Ukuran kantin tetap 4 × 10 dan tidak diatur lewat slider.

---

## 7. Model Matematis (ringkas)

- **Kedatangan:** $\lambda(t) = \lambda_0\,[1 + (A-1)\,e^{-(t-720)^2/7200}]$, lalu jumlah kedatangan per langkah $\sim \text{Poisson}(\lambda(t)\,\Delta t)$. Puncak Gaussian di pukul 12:00, lebar $\sigma = 60$ menit.
- **Ukuran rombongan:** Zero-Truncated Poisson, $P(G=k) = \frac{e^{-\mu}\mu^k}{k!(1-e^{-\mu})}$, dibatasi $k \le 4$.
- **Durasi makan:** $D = \max(10,\ \text{Erlang}(3, \mu))$, rata-rata $\mu$ menit.
- **Pemilihan meja:** softmax atas skor `sellerBonus` / `socketBonus` (lihat §4).
- **Antrean:** FIFO; bila semua meja penuh dan antrean penuh, rombongan **ditolak** (loss system).

Penjelasan lengkap + referensi ada di [artikel Notion](https://www.notion.so/Simulasi-Pengisian-Tempat-Duduk-Kantin-SGLC-dengan-Model-Stokastik-3710cb166a5f8073b948d4764200e7c1).

---

## 8. Hasil Monte Carlo (parameter default, N = 100, seed 42)

| Metrik | Rata-rata | 95% CI | Std |
|---|---|---|---|
| Okupansi puncak (%) | 99.22 | ± 0.12 | 0.61 |
| Laju penolakan (%) | 13.41 | ± 0.37 | 1.90 |
| Waktu tunggu rata-rata (mnt) | 11.00 | ± 0.30 | 1.51 |
| Throughput (orang dilayani) | 2488.68 | ± 10.69 | 54.56 |

**Insight:** kantin praktis saturasi penuh (~99%) saat jam puncak — bottleneck-nya kapasitas fisik, bukan keacakan. Sekitar 1 dari 8 rombongan ditolak. Meja colokan jadi yang paling laris (~82×/meja), di atas meja dekat penjual (~75×) dan meja biasa (~57×).

---

## 9. Asumsi & Keterbatasan

- Satu rombongan menempati **satu meja** dan butuh kursi sebanyak anggotanya (maks 4).
- Antrean FIFO tanpa prioritas; pemilihan meja dievaluasi ulang tiap kali ada meja tersedia.
- Preferensi meja bersifat **kecondongan peluang**, bukan syarat keras — meja colokan tidak "dipesan".
- RNG memakai seed (mulberry32) sehingga hasil **reproducible** untuk seed + parameter yang sama.
- Ukuran kantin dan pola kedatangan (Gaussian tunggal) tetap.

---

## 10. Struktur Berkas

| Berkas | Isi |
|---|---|
| `index.html` | Markup + kontrol UI, muat CDN (Chart.js, KaTeX, Inter) |
| `app.js` | Seluruh logika: RNG, `Simulation`, `runHeadless` (Monte Carlo), `Renderer` (canvas), `Charts` |
| `style.css` | Gaya tampilan |
| `README.md` | Dokumen ini |

Tanpa dependensi build — cukup buka `index.html` lewat server statis.
