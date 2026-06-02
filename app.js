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
const END = 960;          // 16:00 dalam menit
const SOCKET_COLS = [2, 3, 6, 7]; // meja 3,4,7,8 dari kiri

const GROUP_COLORS = [
    '#fb923c', '#60a5fa', '#34d399', '#f472b6',
    '#a78bfa', '#fbbf24', '#22d3ee', '#f87171'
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
            arrival: 2.0,  // λ base (romb/mnt)
            peak: 2.0,  // pengali puncak
            sellerBonus: 2.0,  // bonus daya tarik meja tepi atas (dekat penjual)
            socketBonus: 4.0,  // bonus daya tarik meja colokan
            duration: 20,   // rata-rata durasi makan (mnt), Erlang(3)
            group: 2.0,  // λ ZT-Poisson ukuran rombongan
            maxQueue: 2,   // kapasitas antrian (bisa diubah)
            rows: 4,
            cols: 10
        };
        this.speed = 1;
        this.running = false;
        this.reset();
    }

    reset() {
        this.time = START;
        this.seats = [];
        this.groups = [];
        this.queue = [];
        this.totalArr = 0;
        this.totalGroups = 0;
        this.served = 0;
        this.rejected = 0;
        this.waitTimes = [];
        this.occHistory = [];
        this.groupSizeCounts = [0, 0, 0, 0];
        this.peakOcc = 0;
        this.lastTick = null;
        this.buildSeats();
    }

    buildSeats() {
        this.seats = [];
        const { rows, cols } = this.params;
        let id = 0;
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const isBottom = (r === rows - 1);
                const hasSocket = isBottom && SOCKET_COLS.includes(c);
                const type = (r === 0) ? 'tepi' : 'tengah';
                for (let s = 0; s < 4; s++) {
                    this.seats.push({
                        id, row: r, col: c, pos: s,
                        type, hasSocket,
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

    pickTable(size) {
        const { sellerBonus, socketBonus } = this.params;
        const nTables = this.params.rows * this.params.cols;

        const cand = [];

        for (let ti = 0; ti < nTables; ti++) {
            const tableSeats = this.seats.slice(ti * 4, ti * 4 + 4);
            const free = tableSeats.filter(s => !s.occupied);
            if (free.length < size) continue;

            const s0 = tableSeats[0]; // representatif untuk properti meja
            let u = 0;

            // Tepi atas (baris 0): dekat penjual
            if (s0.type === 'tepi') u += sellerBonus;

            // Colokan (4 meja tepi bawah): bobot terpisah, bisa diatur via slider.
            // Default socketBonus > sellerBonus → urutan: colokan > tepi atas > lainnya.
            if (s0.hasSocket) u += socketBonus;

            cand.push({ ti, free, u });
        }

        if (cand.length === 0) return null;

        const weights = cand.map(c => Math.exp(c.u));

        const i = Rand.weightedChoice(weights);
        return i >= 0 ? cand[i] : null;
    }

    seatGroupAt(group, table) {
        group.seats = [];
        for (let i = 0; i < group.size; i++) {
            const seat = table.free[i];
            seat.occupied = true;
            seat.person = { color: group.color, group };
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

            // Durasi makan: Erlang(3, duration) dengan pelacakan 3 fase
            const rate = 3 / this.params.duration;
            let p1 = Rand.exp(rate), p2 = Rand.exp(rate), p3 = Rand.exp(rate);
            const sum = p1 + p2 + p3;
            if (sum < 10) {
                const scale = 10 / sum;
                p1 *= scale; p2 *= scale; p3 *= scale;
            }
            const dur = p1 + p2 + p3;

            const group = {
                id: this.totalGroups,
                size,
                color: GROUP_COLORS[this.totalGroups % GROUP_COLORS.length],
                dur, phases: [p1, p2, p3],
                seats: [], seatedAt: null, queuedAt: null
            };

            const table = this.pickTable(size);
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
            const table = this.pickTable(g.size);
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
        const filled = this.seats.filter(s => s.occupied).length;
        const avgW = this.waitTimes.length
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
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    }
}

// ─── Headless runner (Monte Carlo) ────────────────────────────────────────────
function runHeadless(params, seed, dt = 1) {
    Rand.seed(seed);
    const sim = new Simulation();
    sim.params = { ...params };
    sim.reset();
    sim.running = true;
    while (sim.running && sim.time < END) sim.step(dt);
    return {
        peakOcc: sim.peakOcc * 100,
        rejRate: sim.totalArr ? sim.rejected / sim.totalArr * 100 : 0,
        avgWait: sim.waitTimes.length
            ? sim.waitTimes.reduce((a, b) => a + b, 0) / sim.waitTimes.length
            : 0,
        throughput: sim.served
    };
}

// ─── Statistik ────────────────────────────────────────────────────────────────
function summarize(arr) {
    const n = arr.length;
    const mean = arr.reduce((a, b) => a + b, 0) / n;
    const variance = n > 1
        ? arr.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)
        : 0;
    const std = Math.sqrt(variance);
    return { mean, std, ci: 1.96 * std / Math.sqrt(n) };
}

function histogram(values, nbins, min, max) {
    const w = (max - min) / nbins || 1;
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
        this.c = canvas;
        this.ctx = canvas.getContext('2d');
        this.sim = sim;
        this.animating = {};
        this.resize();
        // Setel ulang ukuran buffer mengosongkan kanvas, jadi gambar ulang.
        // Penting saat rotasi layar di HP/tablet agar denah kantin tidak hilang.
        window.addEventListener('resize', () => { this.resize(); this.draw(); });
    }

    resetAnimations() {
        this.animating = {};
    }

    getPath(seatId) {
        const { rows, cols } = this.sim.params;
        const pad = Math.max(14, Math.min(40, this.W * 0.05));
        const counterH = 30;
        const padTop = pad + counterH + 10;
        const cw = this.W - pad * 2;
        const ch = this.H - pad - padTop;
        const cellW = cw / cols;
        const normalGap = ch * 0.02;
        const cellBaseH = (ch - 2 * normalGap) / 4;

        const rowY = [];
        rowY[0] = padTop + cellBaseH / 2;
        rowY[1] = rowY[0] + cellBaseH / 2 + normalGap + cellBaseH / 2;
        rowY[2] = rowY[1] + cellBaseH;
        rowY[3] = rowY[2] + cellBaseH / 2 + normalGap + cellBaseH / 2;

        const tW = cellW * 0.3, tH = cellBaseH * 0.55;
        const sr = Math.min(cellW, cellBaseH) * 0.09;

        const seat = this.sim.seats[seatId];
        const r = seat.row, c = seat.col, s = seat.pos;
        const cx = pad + c * cellW + cellW / 2;
        const cy = rowY[r];
        const offX = tW / 2 + sr + 3;
        const gap = tH * 0.28;

        const sx = (s < 2) ? cx - offX : cx + offX;
        const sy = (s % 2 === 0) ? cy - gap : cy + gap;

        const vx = pad + (s < 2 ? c : c + 1) * cellW;

        const yAisle1 = (rowY[0] + rowY[1]) / 2;
        const yAisle2 = (rowY[2] + rowY[3]) / 2;
        const aisleY = r < 2 ? yAisle1 : yAisle2;

        return [
            { x: this.W + 20, y: this.H / 2 },
            { x: this.W - 5, y: this.H / 2 },
            { x: this.W - 5, y: aisleY },
            { x: vx, y: aisleY },
            { x: vx, y: sy },
            { x: sx, y: sy }
        ];
    }

    updateAnimations(simDt) {
        if (!this.animating) this.animating = {};

        for (const seat of this.sim.seats) {
            if (seat.occupied) {
                const key = seat.person.group.id + '_' + seat.id;
                if (!this.animating[key]) {
                    const targetPath = this.getPath(seat.id);
                    this.animating[key] = {
                        groupId: seat.person.group.id,
                        seatId: seat.id,
                        color: seat.person.color,
                        state: 'entering',
                        phase: 0,
                        x: targetPath[0].x,
                        y: targetPath[0].y,
                        leaveTime: seat.person.group.seatedAt + seat.person.group.dur
                    };
                }
            }
        }

        for (const key in this.animating) {
            const p = this.animating[key];
            const seat = this.sim.seats[p.seatId];
            const stillHere = seat.occupied && seat.person.group.id === p.groupId;

            if (!stillHere && p.state !== 'leaving') {
                p.state = 'leaving';
            }
        }

        // Set constant fast speed for everyone (walk in and walk out the same speed)
        // bounded to a very fast pace so they never become "ghosts"
        const v_fast = (this.H + this.W) / 3;

        for (const key in this.animating) {
            const p = this.animating[key];
            const targetPath = this.getPath(p.seatId);
            const lastIdx = targetPath.length - 1;

            if (p.state === 'seated') {
                p.x = targetPath[lastIdx].x;
                p.y = targetPath[lastIdx].y;
                continue;
            }

            let distToMove = v_fast * simDt;

            if (p.state === 'entering') {
                while (distToMove > 0 && p.phase < lastIdx) {
                    const target = targetPath[p.phase + 1];
                    const d = Math.hypot(target.x - p.x, target.y - p.y);
                    if (distToMove >= d) {
                        p.x = target.x; p.y = target.y;
                        distToMove -= d;
                        p.phase++;
                    } else {
                        if (d > 0) {
                            p.x += (target.x - p.x) / d * distToMove;
                            p.y += (target.y - p.y) / d * distToMove;
                        }
                        distToMove = 0;
                    }
                }
                if (p.phase === lastIdx) p.state = 'seated';
            }
            else if (p.state === 'leaving') {
                while (distToMove > 0 && p.phase > 0) {
                    const target = targetPath[p.phase - 1];
                    const d = Math.hypot(target.x - p.x, target.y - p.y);
                    if (distToMove >= d) {
                        p.x = target.x; p.y = target.y;
                        distToMove -= d;
                        p.phase--;
                    } else {
                        if (d > 0) {
                            p.x += (target.x - p.x) / d * distToMove;
                            p.y += (target.y - p.y) / d * distToMove;
                        }
                        distToMove = 0;
                    }
                }
                if (p.phase === 0) {
                    delete this.animating[key];
                }
            }
        }
    }

    resize() {
        const w = this.c.parentElement.clientWidth;
        if (w <= 0) return;
        const dpr = window.devicePixelRatio || 1;
        this.W = w;
        this.H = w * 0.65;
        this.c.width = this.W * dpr;
        this.c.height = this.H * dpr;
        this.c.style.width = this.W + 'px';
        this.c.style.height = this.H + 'px';
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const cols = this.sim.params.cols || 10;
        const pad = Math.max(14, Math.min(40, this.W * 0.05));
        const cw = w - pad * 2;
        const cellW = cw / cols;
        const padTop = pad + 30 + 10;
        const ch = this.H - pad - padTop;
        const cellBaseH = (ch - 2 * (ch * 0.02)) / 4;
        const tW = cellW * 0.3;
        const sr = Math.min(cellW, cellBaseH) * 0.09;
        const offX = tW / 2 + sr + 3;
        const leftmost = pad + cellW / 2 - offX - sr;
        const padPx = Math.max(0, leftmost) + 'px';
        const cb = document.querySelector('.controls-bar');
        if (cb) cb.style.paddingLeft = padPx;
    }

    draw() {
        if (!this.W) return;
        const ctx = this.ctx, W = this.W, H = this.H;
        const { rows, cols } = this.sim.params;
        const counterH = 30;
        const pad = Math.max(14, Math.min(40, W * 0.05));
        const padTop = pad + counterH + 10;
        const cw = W - pad * 2;
        const ch = H - pad - padTop;
        const cellW = cw / cols;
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
            const cx = pad + c * cellW + cellW / 2;
            const mergedTop = rowY[1] - tH / 2;
            const mergedBot = rowY[2] + tH / 2;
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

        // Meja luar (baris 0 & 3)
        for (const r of [0, 3]) {
            for (let c = 0; c < cols; c++) {
                const cx = pad + c * cellW + cellW / 2;
                const cy = rowY[r];
                ctx.fillStyle = (r === 0 || (r === 3 && SOCKET_COLS.includes(c))) ? '#555' : '#1a1a1a';
                ctx.beginPath();
                ctx.roundRect(cx - tW / 2, cy - tH / 2, tW, tH, 3);
                ctx.fill();
            }
        }

        // Kursi
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const cx = pad + c * cellW + cellW / 2;
                const cy = rowY[r];
                const ti = r * cols + c;
                const offX = tW / 2 + sr + 3;
                const gap = tH * 0.28;
                const positions = [
                    [cx - offX, cy - gap], [cx - offX, cy + gap],
                    [cx + offX, cy - gap], [cx + offX, cy + gap]
                ];

                for (let s = 0; s < 4; s++) {
                    const [sx, sy] = positions[s];
                    ctx.beginPath();
                    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
                    ctx.fillStyle = '#e8e8e8';
                    ctx.fill();
                    ctx.strokeStyle = '#999';
                    ctx.lineWidth = 0.8;
                    ctx.stroke();

                    const seat = this.sim.seats[ti * 4 + s];
                    if (seat.occupied) {
                        const animKey = seat.person.group.id + '_' + seat.id;
                        const anim = this.animating[animKey];
                        if (anim && anim.state === 'seated') {
                            const group = seat.person.group;
                            const t = this.sim.time - group.seatedAt;
                            const [p1, p2, p3] = group.phases;

                            if (t >= p1) {
                                const plateX = (s < 2) ? cx - tW * 0.25 : cx + tW * 0.25;
                                const py = (s % 2 === 0) ? cy - tH * 0.15 : cy + tH * 0.15;
                                const plateR = sr * 0.7;

                                ctx.beginPath();
                                ctx.arc(plateX, py, plateR, 0, Math.PI * 2);

                                if (t < p1 + p2) {
                                    ctx.fillStyle = '#ffffff';
                                    ctx.fill();
                                    ctx.strokeStyle = 'rgba(0,0,0,0.2)';
                                    ctx.lineWidth = 0.5;
                                    ctx.stroke();
                                } else {
                                    ctx.fillStyle = 'rgba(255,255,255,0.3)';
                                    ctx.fill();
                                    ctx.strokeStyle = 'rgba(0,0,0,0.1)';
                                    ctx.lineWidth = 0.5;
                                    ctx.stroke();
                                }
                            }
                        }
                    }
                }
            }
        }

        // Gambar ulang ikon colokan ⚡ agar posisinya menimpa piring (z-index)
        for (let c = 0; c < cols; c++) {
            if (SOCKET_COLS.includes(c)) {
                const cx = pad + c * cellW + cellW / 2;
                const cy = rowY[3];
                ctx.fillStyle = '#fbbf24';
                ctx.font = `bold ${Math.max(8, tH * 0.55)}px sans-serif`;
                ctx.textAlign = 'center';
                ctx.fillText('⚡', cx, cy + tH * 0.22);
            }
        }

        // Draw animated people
        for (const key in this.animating) {
            const p = this.animating[key];
            ctx.beginPath();
            ctx.arc(p.x, p.y, sr, 0, Math.PI * 2);
            ctx.fillStyle = p.color;
            ctx.fill();
            ctx.strokeStyle = 'rgba(0,0,0,0.35)';
            ctx.lineWidth = 1;
            ctx.stroke();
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

// ─── Helper warna chart ─────────────────────────────────────────────────────────
// Warna okupansi berbasis ambang kepadatan: hijau (lega) → kuning (sibuk) → merah (penuh)
function occColor(v, alpha) {
    const c = v >= 90 ? [220, 38, 38] : v >= 70 ? [245, 158, 11] : [16, 185, 129];
    return alpha == null ? `rgb(${c[0]},${c[1]},${c[2]})` : `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;
}

function lerp(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

// Gradien hijau → kuning → merah untuk skala severity (0 = baik, 1 = buruk)
function gradColor(frac, alpha = 0.85) {
    frac = Math.max(0, Math.min(1, frac));
    const c = frac < 0.5
        ? lerp([16, 185, 129], [245, 158, 11], frac / 0.5)
        : lerp([245, 158, 11], [220, 38, 38], (frac - 0.5) / 0.5);
    return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${alpha})`;
}

// Sorot titik puncak pada dataset (untuk menandai jam tersibuk λ(t))
function isPeakPoint(ctx) {
    const d = ctx.dataset.data;
    if (!d || !d.length) return false;
    let max = -Infinity;
    for (const p of d) { const y = (p && p.y != null) ? p.y : p; if (y > max) max = y; }
    return (ctx.parsed ? ctx.parsed.y : (ctx.raw && ctx.raw.y)) === max;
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
                y: { beginAtZero: true, ticks: { color: '#000', font: { size: 9 } }, grid: { color: 'rgba(0,0,0,0.06)' } }
            }
        };
        const legendOpt = {
            display: true,
            labels: { color: '#555', font: { size: 9 }, boxWidth: 8 }
        };
        const timeScale = {
            type: 'linear', min: START, max: END,
            ticks: { stepSize: 60, color: '#000', font: { size: 9 }, callback: v => sim.timeStr(v) },
            grid: { color: 'rgba(0,0,0,0.06)' }
        };

        // Skala-y khusus okupansi (0–100%)
        const occYScale = {
            ...base.scales.y, min: 0, max: 100,
            ticks: { ...base.scales.y.ticks, callback: v => v + '%' }
        };

        // Grafik λ(t) — kurva amber, puncak jam makan siang ditandai titik merah
        const aData = [];
        for (let t = START; t <= END; t += 10) {
            aData.push({ x: t, y: sim.lambda(t) });
        }
        this.arrival = new Chart(document.getElementById('chart-arrival'), {
            type: 'line',
            data: {
                datasets: [{
                    data: aData,
                    borderColor: '#f59e0b',
                    backgroundColor: 'rgba(245,158,11,0.12)',
                    fill: true, borderWidth: 2, tension: 0.4,
                    pointRadius: ctx => isPeakPoint(ctx) ? 4 : 0,
                    pointHoverRadius: ctx => isPeakPoint(ctx) ? 5 : 0,
                    pointBackgroundColor: '#dc2626',
                    pointBorderColor: '#fff', pointBorderWidth: 1.5
                }]
            },
            options: {
                ...base,
                scales: {
                    x: timeScale,
                    y: { ...base.scales.y, title: { display: true, text: 'romb/mnt', color: '#888', font: { size: 9 } } }
                }
            }
        });

        // Grafik Okupansi — warna ruas mengikuti kepadatan (hijau→kuning→merah)
        this.occ = new Chart(document.getElementById('chart-occupancy'), {
            type: 'line',
            data: {
                datasets: [{
                    data: [],
                    borderColor: '#10b981',
                    borderWidth: 2, fill: true, tension: 0.3, pointRadius: 0,
                    segment: {
                        borderColor: c => occColor(c.p1.parsed.y),
                        backgroundColor: c => occColor(c.p1.parsed.y, 0.12)
                    }
                }]
            },
            options: {
                ...base,
                scales: { x: timeScale, y: occYScale }
            }
        });

        // Grafik penggunaan per tipe meja
        this.stype = new Chart(document.getElementById('chart-seattype'), {
            type: 'bar',
            data: {
                labels: ['Tepi Atas', 'Colokan', 'Tengah/Bawah'],
                datasets: [{
                    data: [0, 0, 0],
                    backgroundColor: [
                        'rgba(245,158,11,0.85)', // Tepi Atas — dekat penjual
                        'rgba(59,130,246,0.85)', // Colokan
                        'rgba(156,163,175,0.75)' // Tengah/Bawah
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
                datasets: [
                    { label: 'Antre (org)', data: [], borderColor: '#60a5fa', backgroundColor: 'rgba(96,165,250,0.08)', fill: true, borderWidth: 1.5, pointRadius: 0, tension: 0.3, yAxisID: 'y' },
                    { label: 'Ditolak (kum.)', data: [], borderColor: '#f87171', borderWidth: 1.5, pointRadius: 0, tension: 0.3, yAxisID: 'y1' }
                ]
            },
            options: {
                ...base,
                plugins: { legend: legendOpt },
                scales: {
                    x: timeScale,
                    y: { ...base.scales.y, position: 'left', min: 0 },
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

        // Histogram ukuran rombongan (empiris)
        this.groupHist = new Chart(document.getElementById('chart-grouphist'), {
            type: 'bar',
            data: {
                labels: ['1', '2', '3', '4'],
                datasets: [
                    { label: 'Empiris', data: [0, 0, 0, 0], backgroundColor: GROUP_COLORS.slice(0, 4), borderRadius: 3 }
                ]
            },
            options: base
        });

        // Monte Carlo
        this.mcPeak = new Chart(document.getElementById('chart-mc-peak'), {
            type: 'bar',
            data: { labels: [], datasets: [{ data: [], backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: 2 }] },
            options: base
        });
        this.mcRej = new Chart(document.getElementById('chart-mc-rej'), {
            type: 'bar',
            data: { labels: [], datasets: [{ data: [], backgroundColor: 'rgba(100,100,100,0.6)', borderRadius: 2 }] },
            options: base
        });
    }

    updateArrival() {
        const d = [];
        for (let t = START; t <= END; t += 10) d.push({ x: t, y: this.sim.lambda(t) });
        this.arrival.data.datasets[0].data = d;
        this.arrival.update('none');
    }

    updateOcc() {
        const h = this.sim.occHistory;
        const step = Math.max(1, Math.floor(h.length / 100));
        const data = [];
        for (let i = 0; i < h.length; i += step) {
            data.push({ x: h[i].t, y: Math.round(h[i].v * 100) });
        }
        if (h.length > 0 && (h.length - 1) % step !== 0) {
            const last = h[h.length - 1];
            data.push({ x: last.t, y: Math.round(last.v * 100) });
        }
        this.occ.data.datasets[0].data = data;
        this.occ.update('none');
    }

    updateStype() {
        let atas = 0, colokan = 0, lain = 0;
        for (const s of this.sim.seats) {
            if (s.type === 'tepi') { atas += s.uses; continue; }
            if (s.hasSocket) { colokan += s.uses; continue; }
            lain += s.uses;
        }
        this.stype.data.datasets[0].data = [atas, colokan, lain];
        this.stype.update('none');
    }

    updateQueue() {
        const h = this.sim.occHistory;
        const step = Math.max(1, Math.floor(h.length / 100));
        const q = [], rej = [];
        for (let i = 0; i < h.length; i += step) {
            q.push({ x: h[i].t, y: h[i].q });
            rej.push({ x: h[i].t, y: h[i].rej });
        }
        if (h.length > 0 && (h.length - 1) % step !== 0) {
            const last = h[h.length - 1];
            q.push({ x: last.t, y: last.q });
            rej.push({ x: last.t, y: last.rej });
        }
        this.queue.data.datasets[0].data = q;
        this.queue.data.datasets[1].data = rej;
        this.queue.update('none');
    }

    updateWaitHist() {
        const wt = this.sim.waitTimes;
        if (!wt.length) {
            this.waitHist.data.labels = [];
            this.waitHist.data.datasets[0].data = [];
            this.waitHist.update('none');
            return;
        }
        const max = Math.max(Math.max(...wt), 8);
        const { counts, edges, w } = histogram(wt, 8, 0, max);
        this.waitHist.data.labels = edges.map(e => Math.round(e) + '–' + Math.round(e + w));
        this.waitHist.data.datasets[0].data = counts;
        // Bar makin merah seiring waktu tunggu makin lama
        this.waitHist.data.datasets[0].backgroundColor = edges.map(e => gradColor((e + w / 2) / max));
        this.waitHist.update('none');
    }

    updateGroupHist() {
        const emp = this.sim.groupSizeCounts;
        this.groupHist.data.datasets[0].data = [...emp];
        this.groupHist.update('none');
    }

    updateLiveExtras() {
        this.updateQueue();
        this.updateWaitHist();
        this.updateGroupHist();
    }

    resetOcc() {
        this.occ.data.datasets[0].data = [];
        this.occ.update('none');

        this.stype.data.datasets[0].data = [0, 0, 0];
        this.stype.update('none');

        this.queue.data.datasets[0].data = [];
        this.queue.data.datasets[1].data = [];
        this.queue.update('none');

        this.waitHist.data.labels = [];
        this.waitHist.data.datasets[0].data = [];
        this.waitHist.update('none');

        this.groupHist.data.datasets[0].data = [0, 0, 0, 0];
        this.updateGroupHist();
    }

    showMC(peaks, rejs) {
        const fill = (chart, vals, suffix, colorer) => {
            const min = Math.min(...vals), max = Math.max(...vals);
            const { counts, edges, w } = histogram(vals, 10, min, max + (max === min ? 1 : 0.0001));
            const dec = w < 1 ? 1 : 0;
            chart.data.labels = edges.map(e => e.toFixed(dec) + suffix);
            chart.data.datasets[0].data = counts;
            chart.data.datasets[0].backgroundColor = edges.map(e => colorer(e, edges));
            chart.resize(); chart.update();
        };
        // Okupansi puncak: warnai per ambang kepadatan (run yang sering penuh = merah)
        fill(this.mcPeak, peaks, '%', e => occColor(e, 0.85));
        // Laju penolakan: makin tinggi = makin merah (relatif terhadap rentang antar-run)
        fill(this.mcRej, rejs, '%', (e, edges) => {
            const lo = edges[0], hi = edges[edges.length - 1];
            return gradColor(hi > lo ? (e - lo) / (hi - lo) : 0);
        });
    }

    resizeMC() { this.mcPeak.resize(); this.mcRej.resize(); }
}

// ─── Main ─────────────────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
    const sim = new Simulation();
    const renderer = new Renderer(document.getElementById('canteen-canvas'), sim);
    const charts = new Charts(sim);
    let frame = 0;

    const $ = id => document.getElementById(id);
    const seedVal = () => { const v = $('param-seed').value.trim(); return v === '' ? null : (+v >>> 0); };
    const applySeed = () => Rand.seed(seedVal());

    const ui = () => {
        const s = sim.stats();
        $('time-display').textContent = sim.timeStr(sim.time);
        $('stat-occupancy').textContent = s.occ + '%';
        $('stat-queue').textContent = s.queue;
        $('stat-arrived').textContent = s.arrived;
        $('stat-served').textContent = s.served;
        $('stat-rejected').textContent = s.rejected;
        $('stat-avgwait').textContent = s.avgWait + ' min';
        $('progress-fill').style.width = ((sim.time - START) / (END - START) * 100) + '%';
    };

    function loop() {
        if (!sim.running) return;
        const now = performance.now(), dt = now - (sim.lastTick || now);
        sim.lastTick = now;

        const prevSimTime = sim.time;
        sim.update(dt);
        const simDt = sim.time - prevSimTime;

        renderer.updateAnimations(simDt);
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
        renderer.resetAnimations();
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
    bind('param-arrival', 'arrival', 'val-arrival', 1);
    bind('param-peak', 'peak', 'val-peak', 1);
    bind('param-seller-bonus', 'sellerBonus', 'val-seller-bonus', 1);
    bind('param-socket-bonus', 'socketBonus', 'val-socket-bonus', 1);

    bind('param-duration', 'duration', 'val-duration', 0);
    bind('param-group', 'group', 'val-group', 1);
    bind('param-maxqueue', 'maxQueue', 'val-maxqueue', 0);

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
            const N = Math.max(2, Math.min(2000, +$('mc-n').value || 100));
            const baseSeed = seedVal();
            const peaks = [], rejs = [], waits = [], thru = [];
            const t0 = performance.now();
            for (let i = 0; i < N; i++) {
                const seed = baseSeed === null ? null : baseSeed + i;
                const r = runHeadless({ ...sim.params }, seed);
                peaks.push(r.peakOcc);
                rejs.push(r.rejRate);
                waits.push(r.avgWait);
                thru.push(r.throughput);
            }
            const ms = performance.now() - t0;
            const rows = [
                ['Okupansi puncak (%)', summarize(peaks)],
                ['Laju penolakan (%)', summarize(rejs)],
                ['Waktu tunggu rata-rata (mnt)', summarize(waits)],
                ['Throughput (orang dilayani)', summarize(thru)]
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
