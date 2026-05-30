// Simulasi Pengisian Tempat Duduk Kantin — Model Stokastik (v2)
// Perubahan utama:
//   1. Durasi makan: Erlang(3) menggantikan Eksponensial murni
//   2. Ukuran rombongan: Zero-Truncated Poisson menggantikan Binomial
//   3. Pemilihan meja: Multinomial Logit (tepi/tengah, tepi-atas, colokan, keramaian)
//   4. Rombongan 30% butuh colokan → prioritaskan tepi bawah col 2 & 7
//   5. Kapasitas antrian sekarang bisa diatur via slider
//   6. Perbaikan weightedChoice (epsilon guard)

// ─── Konstanta ────────────────────────────────────────────────────────────────
const START = 480;          // 08:00 dalam menit
const END   = 1080;         // 18:00 dalam menit
const SOCKET_COLS = [2, 7]; // kolom yang punya colokan (hanya baris 3 / tepi bawah)
const SOCKET_ROW  = 3;      // tepi bawah
const PROB_NEEDS_SOCKET = 0.30;

const GROUP_COLORS = [
    '#fb923c','#60a5fa','#34d399','#f472b6',
    '#a78bfa','#fbbf24','#22d3ee','#f87171'
];

// ─── RNG ──────────────────────────────────────────────────────────────────────
function mulberry32(a) {
    return function () {
        a |= 0; a = a + 0x6D2B79F5 | 0;
        let t = Math.imul(a ^ a >>> 15, 1 | a);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

const Rand = {
    rng: Math.random,

    seed(s) {
        this.rng = (s === null || s === undefined || s === '')
            ? Math.random
            : mulberry32((s >>> 0) || 1);
    },

    // Eksponensial — masih dipakai di dalam Erlang
    exp(rate) {
        const u = Math.max(1e-12, this.rng()); // hindari log(0)
        return -Math.log(u) / rate;
    },

    // Erlang(k, mean) = jumlah k Eksponensial(k/mean)
    // Lebih realistis: durasi makan punya "fase" (ambil makanan, makan, ngobrol)
    erlang(k, mean) {
        const rate = k / mean;
        let sum = 0;
        for (let i = 0; i < k; i++) sum += this.exp(rate);
        return sum;
    },

    poisson(lam) {
        if (lam <= 0) return 0;
        let L = Math.exp(-lam), k = 0, p = 1;
        do { k++; p *= this.rng(); } while (p > L);
        return k - 1;
    },

    // Zero-Truncated Poisson: G >= 1, maks 4 (kapasitas meja)
    // Lebih natural untuk ukuran rombongan dibanding Binomial
    ztPoisson(lam) {
        let k;
        let iter = 0;
        do {
            k = this.poisson(lam);
            iter++;
            if (iter > 100) { k = 1; break; } // safety fallback
        } while (k === 0);
        return Math.min(k, 4);
    },

    // Weighted choice dengan epsilon guard supaya tidak off-by-one
    weightedChoice(w) {
        const sum = w.reduce((a, b) => a + b, 0);
        if (sum <= 0) return -1;
        let r = this.rng() * sum, acc = 0;
        for (let i = 0; i < w.length; i++) {
            acc += w[i];
            if (r < acc + 1e-10) return i;
        }
        return w.length - 1;
    }
};

// ─── Simulasi ─────────────────────────────────────────────────────────────────
class Simulation {
    constructor() {
        this.params = {
            arrival:  2.0,  // λ base (romb/mnt)
            peak:     3.0,  // pengali puncak
            edge:     2.0,  // bonus utilitas tepi (log-scale di logit)
            topBonus: 0.5,  // bonus tambahan tepi atas vs tepi bawah
            socketBonus: 1.2, // bonus utilitas dekat colokan (bagi yg butuh)
            crowdPenalty: 0.8, // penalti tiap meja tetangga terisi
            duration: 20,   // rata-rata durasi makan (mnt), Erlang(3)
            group:    1.5,  // λ ZT-Poisson ukuran rombongan
            maxQueue: 15,   // kapasitas antrian (bisa diubah)
            rows: 4,
            cols: 10
        };
        this.speed   = 1;
        this.running = false;
        this.reset();
    }

    reset() {
        this.time           = START;
        this.seats          = [];
        this.groups         = [];
        this.queue          = [];
        this.totalArr       = 0;
        this.totalGroups    = 0;
        this.served         = 0;
        this.rejected       = 0;
        this.waitTimes      = [];
        this.occHistory     = [];
        this.groupSizeCounts = [0, 0, 0, 0];
        this.peakOcc        = 0;
        this.lastTick       = null;
        this.buildSeats();
    }

    buildSeats() {
        this.seats = [];
        const { rows, cols } = this.params;
        let id = 0;
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const isEdge   = (r === 0 || r === rows - 1);
                const isTop    = (r === 0);
                const isBottom = (r === rows - 1);
                const hasSocket = isBottom && SOCKET_COLS.includes(c);
                const type = isEdge ? 'tepi' : 'tengah';
                for (let s = 0; s < 4; s++) {
                    this.seats.push({
                        id, row: r, col: c, pos: s,
                        type, isTop, isBottom, hasSocket,
                        occupied: false, person: null, uses: 0
                    });
                    id++;
                }
            }
        }
    }

    // Pola kedatangan — Gaussian tunggal memuncak jam 12:00 (t=720)
    lambda(t) {
        const g = Math.exp(-Math.pow(t - 720, 2) / 7200);
        return this.params.arrival * (1 + (this.params.peak - 1) * g);
    }

    // Hitung jumlah meja tetangga (kiri/kanan/atas/bawah) yang ada orangnya
    countOccupiedNeighbors(ti) {
        const { cols } = this.params;
        const row = Math.floor(ti / cols);
        const col = ti % cols;
        let count = 0;
        const dirs = [[-1,0],[1,0],[0,-1],[0,1]];
        for (const [dr, dc] of dirs) {
            const r2 = row + dr, c2 = col + dc;
            if (r2 < 0 || r2 >= this.params.rows || c2 < 0 || c2 >= cols) continue;
            const ti2 = r2 * cols + c2;
            const nb = this.seats.slice(ti2 * 4, ti2 * 4 + 4);
            if (nb.some(s => s.occupied)) count++;
        }
        return count; // 0–4
    }

    // ── Multinomial Logit pemilihan meja ─────────────────────────────────────
    // U(meja) = edge_bonus * isTepi
    //         + topBonus  * isTepiAtas
    //         + socketBonus * (hasSocket && needsSocket)
    //         + socketBonus * 0.05 * (hasSocket && !needsSocket)  ← sedikit saja
    //         - crowdPenalty * nTetanggaTerisi  [penalti lunak jika terpaksa]
    // P(meja_j) = exp(U_j) / Σ exp(U_k)
    pickTable(size, needsSocket) {
        const { edge, topBonus, socketBonus, crowdPenalty } = this.params;
        const nTables = this.params.rows * this.params.cols;

        const cand    = [];
        const rawU    = [];

        for (let ti = 0; ti < nTables; ti++) {
            const tableSeats = this.seats.slice(ti * 4, ti * 4 + 4);
            const free = tableSeats.filter(s => !s.occupied);
            if (free.length < size) continue;

            const s0 = tableSeats[0]; // representatif untuk properti meja
            let u = 0;

            // Bonus tepi
            if (s0.type === 'tepi') u += edge;

            // Bonus tepi atas tambahan
            if (s0.isTop) u += topBonus;

            // Bonus colokan
            if (s0.hasSocket) {
                u += needsSocket ? socketBonus : socketBonus * 0.05;
            }

            // Penalti keramaian (diterapkan setelah cek fallback di bawah)
            const nNeighbors = this.countOccupiedNeighbors(ti);
            cand.push({ ti, free, nNeighbors, u });
            rawU.push(u);
        }

        if (cand.length === 0) return null;

        // Fallback: jika SEMUA kandidat punya tetangga terisi,
        // kurangi penalti menjadi 30% supaya tetap bisa duduk
        const anyIsolated = cand.some(c => c.nNeighbors === 0);
        const penaltyScale = anyIsolated ? 1.0 : 0.3;

        const weights = cand.map(c => {
            const finalU = c.u - crowdPenalty * penaltyScale * c.nNeighbors;
            return Math.exp(finalU); // softmax numerically stable enough di skala ini
        });

        const i = Rand.weightedChoice(weights);
        return i >= 0 ? cand[i] : null;
    }

    seatGroupAt(group, table) {
        group.seats = [];
        for (let i = 0; i < group.size; i++) {
            const seat = table.free[i];
            seat.occupied  = true;
            seat.person    = { color: group.color, group };
            seat.uses++;
            group.seats.push(seat);
        }
        group.seatedAt = this.time;
        this.groups.push(group);
    }

    update(dtMs) {
        if (!this.running) return;
        const dt = (dtMs / 1000) * this.speed * 2;
        this.step(dt);
    }

    step(dt) {
        this.time += dt;
        if (this.time >= END) { this.time = END; this.running = false; return; }

        const n = Rand.poisson(this.lambda(this.time) * dt);

        for (let i = 0; i < n; i++) {
            // Ukuran rombongan: Zero-Truncated Poisson
            const size = Rand.ztPoisson(this.params.group);
            this.groupSizeCounts[Math.min(size, 4) - 1]++;
            this.totalGroups++;
            this.totalArr += size;

            // 30% rombongan butuh colokan
            const needsSocket = Rand.rng() < PROB_NEEDS_SOCKET;

            // Durasi makan: Erlang(3, duration) — lebih realistis, tidak terlalu pendek
            const dur = Math.max(10, Rand.erlang(3, this.params.duration));

            const group = {
                id: this.totalGroups,
                size,
                needsSocket,
                color: GROUP_COLORS[this.totalGroups % GROUP_COLORS.length],
                dur,
                seats: [], seatedAt: null, queuedAt: null
            };

            const table = this.pickTable(size, needsSocket);
            if (table) {
                this.seatGroupAt(group, table);
            } else if (this.queue.length < this.params.maxQueue) {
                group.queuedAt = this.time;
                this.queue.push(group);
            } else {
                this.rejected += size;
            }
        }

        // Lepaskan rombongan yang sudah selesai makan
        this.groups = this.groups.filter(g => {
            if (this.time - g.seatedAt >= g.dur) {
                g.seats.forEach(s => { s.occupied = false; s.person = null; });
                this.served += g.size;
                return false;
            }
            return true;
        });

        // Proses antrian
        while (this.queue.length > 0) {
            const g = this.queue[0];
            const table = this.pickTable(g.size, g.needsSocket);
            if (!table) break;
            this.queue.shift();
            this.seatGroupAt(g, table);
            this.waitTimes.push(this.time - g.queuedAt);
        }

        const occFrac = this.seats.filter(s => s.occupied).length / this.seats.length;
        if (occFrac > this.peakOcc) this.peakOcc = occFrac;
        const waiting = this.queue.reduce((a, g) => a + g.size, 0);
        this.occHistory.push({ t: this.time, v: occFrac, q: waiting, rej: this.rejected });
    }

    stats() {
        const filled  = this.seats.filter(s => s.occupied).length;
        const avgW    = this.waitTimes.length
            ? (this.waitTimes.reduce((a, b) => a + b, 0) / this.waitTimes.length).toFixed(1)
            : '0.0';
        const waiting = this.queue.reduce((a, g) => a + g.size, 0);
        return {
            occ: Math.round(filled / this.seats.length * 100),
            queue: waiting, arrived: this.totalArr,
            served: this.served, rejected: this.rejected, avgWait: avgW
        };
    }

    timeStr(t) {
        const h = Math.floor(t / 60), m = Math.floor(t % 60);
        return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;
    }
}

// ─── Headless runner (Monte Carlo) ────────────────────────────────────────────
function runHeadless(params, seed, dt = 1) {
    Rand.seed(seed);
    const sim    = new Simulation();
    sim.params   = { ...params };
    sim.reset();
    sim.running  = true;
    while (sim.running && sim.time < END) sim.step(dt);
    return {
        peakOcc:    sim.peakOcc * 100,
        rejRate:    sim.totalArr ? sim.rejected / sim.totalArr * 100 : 0,
        avgWait:    sim.waitTimes.length
            ? sim.waitTimes.reduce((a,b)=>a+b,0) / sim.waitTimes.length
            : 0,
        throughput: sim.served
    };
}

// ─── Statistik ────────────────────────────────────────────────────────────────
function summarize(arr) {
    const n        = arr.length;
    const mean     = arr.reduce((a, b) => a + b, 0) / n;
    const variance = n > 1
        ? arr.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)
        : 0;
    const std = Math.sqrt(variance);
    return { mean, std, ci: 1.96 * std / Math.sqrt(n) };
}

function histogram(values, nbins, min, max) {
    const w      = (max - min) / nbins || 1;
    const counts = new Array(nbins).fill(0);
    for (const v of values) {
        let idx = Math.floor((v - min) / w);
        idx = Math.max(0, Math.min(nbins - 1, idx));
        counts[idx]++;
    }
    const edges = Array.from({ length: nbins }, (_, i) => min + i * w);
    return { counts, edges, w };
}

// ─── Renderer ─────────────────────────────────────────────────────────────────
class Renderer {
    constructor(canvas, sim) {
        this.c   = canvas;
        this.ctx = canvas.getContext('2d');
        this.sim = sim;
        this.resize();
        // Setel ulang ukuran buffer mengosongkan kanvas, jadi gambar ulang.
        // Penting saat rotasi layar di HP/tablet agar denah kantin tidak hilang.
        window.addEventListener('resize', () => { this.resize(); this.draw(); });
    }

    resize() {
        const w = this.c.parentElement.clientWidth;
        if (w <= 0) return;
        const dpr  = window.devicePixelRatio || 1;
        this.W     = w;
        this.H     = w * 0.65;
        this.c.width  = this.W * dpr;
        this.c.height = this.H * dpr;
        this.c.style.width  = this.W + 'px';
        this.c.style.height = this.H + 'px';
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        // Sejajarkan controls-bar dengan kursi paling kiri
        const cols      = this.sim.params.cols || 10;
        const pad       = Math.max(14, Math.min(40, this.W * 0.05));
        const cw        = w - pad * 2;
        const cellW     = cw / cols;
        const padTop    = pad + 30 + 10;
        const ch        = this.H - pad - padTop;
        const cellBaseH = (ch - 2 * (ch * 0.02)) / 4;
        const tW        = cellW * 0.3;
        const sr        = Math.min(cellW, cellBaseH) * 0.09;
        const offX      = tW / 2 + sr + 3;
        const leftmost  = pad + cellW / 2 - offX - sr;
        const padPx     = Math.max(0, leftmost) + 'px';
        const cb = document.querySelector('.controls-bar');
        if (cb) cb.style.paddingLeft = padPx;
    }

    draw() {
        if (!this.W) return;
        const ctx = this.ctx, W = this.W, H = this.H;
        const { rows, cols } = this.sim.params;
        const counterH  = 30;
        const pad       = Math.max(14, Math.min(40, W * 0.05));
        const padTop    = pad + counterH + 10;
        const cw        = W - pad * 2;
        const ch        = H - pad - padTop;
        const cellW     = cw / cols;
        const normalGap = ch * 0.02;
        const cellBaseH = (ch - 2 * normalGap) / 4;

        // Posisi pusat tiap baris
        const rowY = [];
        rowY[0] = padTop + cellBaseH / 2;
        rowY[1] = rowY[0] + cellBaseH / 2 + normalGap + cellBaseH / 2;
        rowY[2] = rowY[1] + cellBaseH;
        rowY[3] = rowY[2] + cellBaseH / 2 + normalGap + cellBaseH / 2;

        const tW = cellW * 0.3, tH = cellBaseH * 0.55;
        const sr = Math.min(cellW, cellBaseH) * 0.09;

        // Background
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, W, H);

        // Konter makanan
        ctx.fillStyle = '#222';
        ctx.beginPath();
        ctx.roundRect(pad + 10, pad + 6, cw - 20, counterH, 4);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = '600 10px Inter';
        ctx.textAlign = 'center';
        ctx.fillText('TEMPAT PEMBELIAN MAKANAN', W / 2, pad + 6 + counterH / 2 + 4);

        // Meja tengah (baris 1 & 2 — digabung)
        for (let c = 0; c < cols; c++) {
            const cx         = pad + c * cellW + cellW / 2;
            const mergedTop  = rowY[1] - tH / 2;
            const mergedBot  = rowY[2] + tH / 2;
            ctx.fillStyle = '#1a1a1a';
            ctx.beginPath();
            ctx.roundRect(cx - tW / 2, mergedTop, tW, mergedBot - mergedTop, 3);
            ctx.fill();
            // Garis pemisah antar baris tengah
            const divY = (rowY[1] + rowY[2]) / 2;
            ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(cx - tW / 2, divY);
            ctx.lineTo(cx + tW / 2, divY);
            ctx.stroke();
        }

        // Meja tepi (baris 0 & 3)
        for (const r of [0, 3]) {
            for (let c = 0; c < cols; c++) {
                const cx = pad + c * cellW + cellW / 2;
                const cy = rowY[r];
                ctx.fillStyle = '#555';
                ctx.beginPath();
                ctx.roundRect(cx - tW / 2, cy - tH / 2, tW, tH, 3);
                ctx.fill();

                // Ikon colokan ⚡ di tepi bawah (baris 3) kolom 2 & 7
                if (r === 3 && SOCKET_COLS.includes(c)) {
                    ctx.fillStyle = '#fbbf24';
                    ctx.font = `bold ${Math.max(8, tH * 0.55)}px sans-serif`;
                    ctx.textAlign = 'center';
                    ctx.fillText('⚡', cx, cy + tH * 0.22);
                }
            }
        }

        // Kursi
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const cx  = pad + c * cellW + cellW / 2;
                const cy  = rowY[r];
                const ti  = r * cols + c;
                const offX = tW / 2 + sr + 3;
                const gap  = tH * 0.28;
                const positions = [
                    [cx - offX, cy - gap], [cx - offX, cy + gap],
                    [cx + offX, cy - gap], [cx + offX, cy + gap]
                ];

                for (let s = 0; s < 4; s++) {
                    const [sx, sy] = positions[s];
                    const seat = this.sim.seats[ti * 4 + s];
                    ctx.beginPath();
                    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
                    if (seat.occupied) {
                        ctx.fillStyle = seat.person.color;
                        ctx.fill();
                        ctx.strokeStyle = 'rgba(0,0,0,0.35)';
                        ctx.lineWidth = 1;
                        ctx.stroke();
                        // Tanda kecil jika rombongan ini butuh colokan
                        if (seat.person.group.needsSocket) {
                            ctx.fillStyle = '#fbbf24';
                            ctx.font = `${sr * 1.1}px sans-serif`;
                            ctx.textAlign = 'center';
                            ctx.fillText('·', sx, sy + sr * 0.4);
                        }
                    } else {
                        ctx.fillStyle = '#e8e8e8';
                        ctx.fill();
                        ctx.strokeStyle = '#999';
                        ctx.lineWidth = 0.8;
                        ctx.stroke();
                    }
                }
            }
        }

        // Antrian — titik berwarna per orang
        const waiting = [];
        for (const g of this.sim.queue) {
            for (let k = 0; k < g.size; k++) waiting.push(g.color);
        }
        if (waiting.length > 0) {
            const qn = Math.min(waiting.length, 8);
            for (let i = 0; i < qn; i++) {
                const qx = W / 2 - (qn - 1) * 8 + i * 16;
                ctx.beginPath();
                ctx.arc(qx, H - pad + 14, 4, 0, Math.PI * 2);
                ctx.fillStyle = waiting[i]; ctx.fill();
                ctx.strokeStyle = 'rgba(0,0,0,0.3)';
                ctx.lineWidth = 0.5; ctx.stroke();
            }
            if (waiting.length > qn) {
                ctx.fillStyle = '#000';
                ctx.font = '9px Inter';
                ctx.textAlign = 'left';
                ctx.fillText(`+${waiting.length - qn}`, W / 2 + qn * 8, H - pad + 17);
            }
        }
    }
}

// ─── Charts ───────────────────────────────────────────────────────────────────
class Charts {
    constructor(sim) {
        this.sim = sim;
        const base = {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                x: { ticks: { color: '#000', font: { size: 9 } }, grid: { color: 'rgba(0,0,0,0.06)' } },
                y: { ticks: { color: '#000', font: { size: 9 } }, grid: { color: 'rgba(0,0,0,0.06)' } }
            }
        };
        const legendOpt = {
            display: true,
            labels: { color: '#555', font: { size: 9 }, boxWidth: 8 }
        };

        // Grafik λ(t)
        const aLabels = [], aData = [];
        for (let t = START; t <= END; t += 10) {
            aLabels.push(sim.timeStr(t));
            aData.push(sim.lambda(t));
        }
        this.arrival = new Chart(document.getElementById('chart-arrival'), {
            type: 'line',
            data: { labels: aLabels, datasets: [{ data: aData, borderColor: '#000', backgroundColor: 'rgba(0,0,0,0.05)', fill: true, borderWidth: 1.5, pointRadius: 0, tension: 0.4 }] },
            options: base
        });

        // Grafik Okupansi
        this.occ = new Chart(document.getElementById('chart-occupancy'), {
            type: 'line',
            data: { labels: [], datasets: [{ data: [], borderColor: '#000', backgroundColor: 'rgba(0,0,0,0.04)', fill: true, borderWidth: 1.5, pointRadius: 0, tension: 0.3 }] },
            options: { ...base, scales: { ...base.scales, y: { ...base.scales.y, min: 0, max: 100 } } }
        });

        // Grafik penggunaan per tipe meja (Tepi Atas / Tepi Bawah / Tengah)
        this.stype = new Chart(document.getElementById('chart-seattype'), {
            type: 'bar',
            data: {
                labels: ['Tepi Atas', 'Tepi Bawah (Colokan)', 'Tepi Bawah', 'Tengah'],
                datasets: [{
                    data: [0, 0, 0, 0],
                    backgroundColor: [
                        'rgba(251,146,60,0.7)',
                        'rgba(251,191,36,0.8)',
                        'rgba(251,146,60,0.4)',
                        'rgba(100,100,100,0.4)'
                    ],
                    borderRadius: 3
                }]
            },
            options: base
        });

        // Grafik antrian & penolakan
        this.queue = new Chart(document.getElementById('chart-queue'), {
            type: 'line',
            data: {
                labels: [],
                datasets: [
                    { label: 'Antre (org)',    data: [], borderColor: '#60a5fa', backgroundColor: 'rgba(96,165,250,0.08)', fill: true, borderWidth: 1.5, pointRadius: 0, tension: 0.3, yAxisID: 'y' },
                    { label: 'Ditolak (kum.)', data: [], borderColor: '#f87171', borderWidth: 1.5, pointRadius: 0, tension: 0.3, yAxisID: 'y1' }
                ]
            },
            options: {
                ...base,
                plugins: { legend: legendOpt },
                scales: {
                    x:  base.scales.x,
                    y:  { ...base.scales.y, position: 'left',  min: 0 },
                    y1: { ...base.scales.y, position: 'right', min: 0, grid: { display: false } }
                }
            }
        });

        // Histogram waktu tunggu
        this.waitHist = new Chart(document.getElementById('chart-waithist'), {
            type: 'bar',
            data: { labels: [], datasets: [{ data: [], backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: 2 }] },
            options: base
        });

        // Histogram ukuran rombongan (empiris vs teoretis ZT-Poisson)
        this.groupHist = new Chart(document.getElementById('chart-grouphist'), {
            type: 'bar',
            data: {
                labels: ['1', '2', '3', '4'],
                datasets: [
                    { label: 'Empiris',            data: [0,0,0,0], backgroundColor: 'rgba(251,146,60,0.7)', borderRadius: 2 },
                    { label: 'Teoretis (ZT-Pois)', data: [0,0,0,0], backgroundColor: 'rgba(100,100,100,0.35)', borderRadius: 2 }
                ]
            },
            options: { ...base, plugins: { legend: legendOpt } }
        });

        // Monte Carlo
        this.mcPeak = new Chart(document.getElementById('chart-mc-peak'), {
            type: 'bar',
            data: { labels: [], datasets: [{ data: [], backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: 2 }] },
            options: base
        });
        this.mcRej = new Chart(document.getElementById('chart-mc-rej'), {
            type: 'bar',
            data: { labels: [], datasets: [{ data: [], backgroundColor: 'rgba(248,113,113,0.6)', borderRadius: 2 }] },
            options: base
        });
    }

    updateArrival() {
        const d = [];
        for (let t = START; t <= END; t += 10) d.push(this.sim.lambda(t));
        this.arrival.data.datasets[0].data = d;
        this.arrival.update('none');
    }

    updateOcc() {
        const h    = this.sim.occHistory;
        const step = Math.max(1, Math.floor(h.length / 60));
        const labels = [], data = [];
        for (let i = 0; i < h.length; i += step) {
            labels.push(this.sim.timeStr(h[i].t));
            data.push(Math.round(h[i].v * 100));
        }
        this.occ.data.labels             = labels;
        this.occ.data.datasets[0].data   = data;
        this.occ.update('none');
    }

    updateStype() {
        // Pecah tepi jadi: tepi-atas, tepi-bawah-colokan, tepi-bawah, tengah
        let tepiAtas = 0, tepiBawahSocket = 0, tepiBawah = 0, tengah = 0;
        for (const s of this.sim.seats) {
            if (s.type === 'tengah')       { tengah += s.uses; continue; }
            if (s.isTop)                   { tepiAtas += s.uses; continue; }
            if (s.isBottom && s.hasSocket) { tepiBawahSocket += s.uses; continue; }
            tepiBawah += s.uses;
        }
        this.stype.data.datasets[0].data = [tepiAtas, tepiBawahSocket, tepiBawah, tengah];
        this.stype.update('none');
    }

    updateQueue() {
        const h    = this.sim.occHistory;
        const step = Math.max(1, Math.floor(h.length / 60));
        const labels = [], q = [], rej = [];
        for (let i = 0; i < h.length; i += step) {
            labels.push(this.sim.timeStr(h[i].t));
            q.push(h[i].q);
            rej.push(h[i].rej);
        }
        this.queue.data.labels             = labels;
        this.queue.data.datasets[0].data   = q;
        this.queue.data.datasets[1].data   = rej;
        this.queue.update('none');
    }

    updateWaitHist() {
        const wt = this.sim.waitTimes;
        if (!wt.length) {
            this.waitHist.data.labels           = [];
            this.waitHist.data.datasets[0].data = [];
            this.waitHist.update('none');
            return;
        }
        const max = Math.max(Math.max(...wt), 8);
        const { counts, edges, w } = histogram(wt, 8, 0, max);
        this.waitHist.data.labels           = edges.map(e => Math.round(e) + '–' + Math.round(e + w));
        this.waitHist.data.datasets[0].data = counts;
        this.waitHist.update('none');
    }

    // Teoretis Zero-Truncated Poisson
    updateGroupHist() {
        const emp   = this.sim.groupSizeCounts;
        const total = this.sim.totalGroups;
        const lam   = this.sim.params.group;

        // P(G=k | G>=1) = e^{-λ} λ^k / (k! (1 - e^{-λ})), k = 1..4
        const expNegLam = Math.exp(-lam);
        const denom     = 1 - expNegLam;
        const fact      = [1, 1, 2, 6, 24]; // 0! .. 4!
        const theo      = [];
        for (let k = 1; k <= 4; k++) {
            const p = (expNegLam * Math.pow(lam, k)) / (fact[k] * denom);
            theo.push(Math.round(total * p));
        }

        this.groupHist.data.datasets[0].data = [...emp];
        this.groupHist.data.datasets[1].data = theo;
        this.groupHist.update('none');
    }

    updateLiveExtras() {
        this.updateQueue();
        this.updateWaitHist();
        this.updateGroupHist();
    }

    resetOcc() {
        this.occ.data.labels           = [];
        this.occ.data.datasets[0].data = [];
        this.occ.update('none');

        this.stype.data.datasets[0].data = [0, 0, 0, 0];
        this.stype.update('none');

        this.queue.data.labels           = [];
        this.queue.data.datasets[0].data = [];
        this.queue.data.datasets[1].data = [];
        this.queue.update('none');

        this.waitHist.data.labels           = [];
        this.waitHist.data.datasets[0].data = [];
        this.waitHist.update('none');

        this.groupHist.data.datasets[0].data = [0, 0, 0, 0];
        this.updateGroupHist();
    }

    showMC(peaks, rejs) {
        const fill = (chart, vals, suffix) => {
            const min = Math.min(...vals), max = Math.max(...vals);
            const { counts, edges, w } = histogram(vals, 10, min, max + (max === min ? 1 : 0.0001));
            const dec = w < 1 ? 1 : 0;
            chart.data.labels           = edges.map(e => e.toFixed(dec) + suffix);
            chart.data.datasets[0].data = counts;
            chart.resize(); chart.update();
        };
        fill(this.mcPeak, peaks, '%');
        fill(this.mcRej,  rejs,  '%');
    }

    resizeMC() { this.mcPeak.resize(); this.mcRej.resize(); }
}

// ─── Main ─────────────────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
    const sim      = new Simulation();
    const renderer = new Renderer(document.getElementById('canteen-canvas'), sim);
    const charts   = new Charts(sim);
    let frame      = 0;

    const $       = id => document.getElementById(id);
    const seedVal = () => { const v = $('param-seed').value.trim(); return v === '' ? null : (+v >>> 0); };
    const applySeed = () => Rand.seed(seedVal());

    const ui = () => {
        const s = sim.stats();
        $('time-display').textContent    = sim.timeStr(sim.time);
        $('stat-occupancy').textContent  = s.occ + '%';
        $('stat-queue').textContent      = s.queue;
        $('stat-arrived').textContent    = s.arrived;
        $('stat-served').textContent     = s.served;
        $('stat-rejected').textContent   = s.rejected;
        $('stat-avgwait').textContent    = s.avgWait;
        $('progress-fill').style.width   = ((sim.time - START) / (END - START) * 100) + '%';
    };

    function loop() {
        if (!sim.running) return;
        const now = performance.now(), dt = now - (sim.lastTick || now);
        sim.lastTick = now;
        sim.update(dt);
        renderer.draw();
        ui();
        if (++frame % 30 === 0) { charts.updateOcc(); charts.updateStype(); charts.updateLiveExtras(); }
        if (sim.time >= END) {
            $('btn-play').textContent = '▶';
            charts.updateOcc(); charts.updateStype(); charts.updateLiveExtras();
            return;
        }
        requestAnimationFrame(loop);
    }

    $('btn-play').addEventListener('click', () => {
        if (sim.time >= END) return;
        if (sim.time === START && !sim.running) applySeed();
        sim.running = !sim.running;
        $('btn-play').textContent = sim.running ? '⏸' : '▶';
        if (sim.running) { sim.lastTick = performance.now(); loop(); }
    });

    $('btn-reset').addEventListener('click', () => {
        sim.running = false;
        $('btn-play').textContent = '▶';
        applySeed();
        sim.reset();
        charts.resetOcc();
        charts.updateArrival();
        ui();
        renderer.draw();
    });

    document.querySelectorAll('.speed').forEach(b => b.addEventListener('click', () => {
        document.querySelectorAll('.speed').forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        sim.speed = +b.dataset.speed;
    }));

    // Bind slider ke parameter simulasi
    const bind = (id, key, valId, dec) => {
        $(id).addEventListener('input', e => {
            sim.params[key] = +e.target.value;
            $(valId).textContent = (+e.target.value).toFixed(dec);
            charts.updateArrival();
        });
    };
    bind('param-arrival',      'arrival',      'val-arrival',      1);
    bind('param-peak',         'peak',         'val-peak',         1);
    bind('param-edge',         'edge',         'val-edge',         1);
    bind('param-top-bonus',    'topBonus',     'val-top-bonus',    1);
    bind('param-socket-bonus', 'socketBonus',  'val-socket-bonus', 1);
    bind('param-crowd-penalty','crowdPenalty', 'val-crowd-penalty',1);
    bind('param-duration',     'duration',     'val-duration',     0);
    bind('param-group',        'group',        'val-group',        1);
    bind('param-maxqueue',     'maxQueue',     'val-maxqueue',     0);

    $('param-group').addEventListener('input', () => charts.updateGroupHist());

    $('param-seed').addEventListener('input', () => {
        const v = $('param-seed').value.trim();
        $('val-seed').textContent = v === '' ? 'acak' : (+v >>> 0);
    });

    $('mc-n').addEventListener('input', e => $('val-mc-n').textContent = e.target.value);

    document.querySelectorAll('.mode').forEach(b => b.addEventListener('click', () => {
        document.querySelectorAll('.mode').forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        const mc = b.dataset.mode === 'mc';
        document.body.classList.toggle('mc', mc);
        if (mc) charts.resizeMC();
        else { renderer.resize(); renderer.draw(); }
    }));

    $('btn-mc-run').addEventListener('click', () => {
        const btn = $('btn-mc-run');
        btn.disabled = true; btn.textContent = 'Menghitung…';
        setTimeout(() => {
            const N        = Math.max(2, Math.min(2000, +$('mc-n').value || 100));
            const baseSeed = seedVal();
            const peaks = [], rejs = [], waits = [], thru = [];
            const t0 = performance.now();
            for (let i = 0; i < N; i++) {
                const seed = baseSeed === null ? null : baseSeed + i;
                const r    = runHeadless({ ...sim.params }, seed);
                peaks.push(r.peakOcc);
                rejs.push(r.rejRate);
                waits.push(r.avgWait);
                thru.push(r.throughput);
            }
            const ms   = performance.now() - t0;
            const rows = [
                ['Okupansi puncak (%)',           summarize(peaks)],
                ['Laju penolakan (%)',             summarize(rejs)],
                ['Waktu tunggu rata-rata (mnt)',   summarize(waits)],
                ['Throughput (orang dilayani)',    summarize(thru)]
            ];
            $('mc-tbody').innerHTML = rows.map(([name, s]) =>
                `<tr><td>${name}</td><td>${s.mean.toFixed(2)}</td><td>±${s.ci.toFixed(2)}</td><td>${s.std.toFixed(2)}</td></tr>`
            ).join('');
            $('mc-meta').textContent = `N = ${N} replikasi · seed = ${baseSeed === null ? 'acak' : baseSeed} · ${ms.toFixed(0)} ms`;
            charts.showMC(peaks, rejs);
            btn.disabled = false; btn.textContent = 'Jalankan';
        }, 20);
    });

    renderer.draw();
    ui();
    charts.updateGroupHist();
});
