'use strict';

process.on('uncaughtException', (err) => {
    console.error('Kritik Hata Yakalandi:', err && err.message);
});
process.on('unhandledRejection', (reason) => {
    console.error('Promise Hatasi:', reason);
});

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// ==========================================
// 1. ORTAM DEĞİŞKENLERİ (TOKEN ARTIK KODDA YOK)
// ==========================================
// Render > Environment bölümünde şunları tanımlayın:
//   TELEGRAM_TOKEN = yeni_token
//   CHAT_ID        = -100xxxxxxxxxx
// (Opsiyonel) DATA_DIR = Render Disk bağladıysanız o klasör (örn. /data)
// >>> SADECE BURAYI DEĞİŞTİRİN: tırnakların içine BotFather'dan aldığınız YENİ token'ı yapıştırın <<<
const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN || "8930276912:AAF8E7GMcem0tAQFdagV0EaQXIRu2DTM93g";
const CHAT_ID = String(process.env.CHAT_ID || "-1004412694884");
const TOKEN_MISSING = !TELEGRAM_TOKEN || TELEGRAM_TOKEN === "BURAYA_YENI_TOKEN_YAZ" || !CHAT_ID;
const PORT = process.env.PORT || 10000;
const DATA_DIR = process.env.DATA_DIR || __dirname;

http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ScalpPro Quant V6 Pro - Aktif\n');
}).listen(PORT, '0.0.0.0', () => {
    console.log(`Sunucu ${PORT} portunda dinlemede.`);
});

if (TOKEN_MISSING) {
    console.error("HATA: Token girilmemiş. index.js üstündeki BURAYA_YENI_TOKEN_YAZ yerine yeni token yapıştırın.");
    setTimeout(() => process.exit(1), 1500);
}

// Uyku modunu önlemek için (Render otomatik RENDER_EXTERNAL_URL verir)
if (process.env.RENDER_EXTERNAL_URL) {
    setInterval(() => {
        https.get(process.env.RENDER_EXTERNAL_URL, (r) => r.resume()).on('error', () => {});
    }, 10 * 60 * 1000);
}

let maxTotalActiveTrades = 12;
let maxSameSideTrades = 8;

const TP1_CLOSE_FRACTION = 0.5;          // TP1'de pozisyonun %50'si kapanır
const MAX_MARGIN_UTILIZATION = 0.85;     // Açık marjinler kasanın en fazla %85'i
const STARS = { 5: "🔥⭐⭐⭐⭐⭐", 4: "⭐⭐⭐⭐", 3: "⭐⭐⭐" };

// Maliyet modeli (işlem hacmi üzerinden, her yön için). Rakamları isterseniz değiştirebilirsiniz.
const TAKER_FEE_PER_SIDE = 0.0005;      // %0.05 taker komisyonu
const SLIPPAGE_PER_SIDE = 0.0002;       // %0.02 kayma
const ROUND_TRIP_COST = 2 * (TAKER_FEE_PER_SIDE + SLIPPAGE_PER_SIDE); // giriş + çıkış
const STOP_EXTRA_SLIPPAGE = 0.0005;     // stop emirleri piyasa emri olduğu için ek kayma
const SIGNAL_LOG_FILE = path.join(DATA_DIR, 'sinyal_log.json');

// Pozisyon boyutu: yıldız puanı sonuçları ayırt etmediği için, veri birikene kadar SABİT boyut.
// (false yaparsanız eski yıldıza bağlı boyutlandırmaya döner)
const FLAT_SIZING = true;
const FLAT_MARGIN_PCT = 5;     // kasanın %5'i
const FLAT_LEVERAGE = 10;      // 10x

// Aşırı hacim filtresi: hacim oranı bu değer ve üstündeyse sinyal AÇILMAZ, sadece sanal takip edilir.
// (kapatmak için çok büyük bir sayı yazın, örn. 999)
const MAX_VOLUME_RATIO = 2.0;

// MEME grubu: gerçek işlem AÇILMAZ, sadece sanal takip edilir (3 ayrı bakışta eksi çıktı; yanılmışsak sonucu görürüz).
// (false yaparsanız memeler tekrar gerçek açılır)
const BLOCK_MEME = true;

// Fiyat yolu kaydı: her işlem için bu aralıkla fiyat (işlem yönünde % olarak) saklanır
const PATH_INTERVAL_MS = 5 * 60 * 1000;
const PATH_MAX_POINTS = 76;

// ==========================================
// 2. ADAPTİF PROFİLLER VE SEÇİCİ SEPET
// ==========================================
const BASE_PROFILES = {
    MAJOR: { category: "💎 Majör / Trend Sadık", stochLong: 22, stochShort: 78, atrMultiplier: 1.85, maxLsRatio: 64 },
    MEME: { category: "🐸 Meme / Ekstrem Volatilite", stochLong: 25, stochShort: 75, atrMultiplier: 2.30, maxLsRatio: 60 },
    VOLATILE_ALT: { category: "⚡ Sığ Tahta / Yüksek Oynaklık", stochLong: 24, stochShort: 76, atrMultiplier: 2.10, maxLsRatio: 60 }
};

const COIN_ASSIGNMENTS = {
    "BTCUSDT": "MAJOR", "ETHUSDT": "MAJOR", "SOLUSDT": "MAJOR", "AVAXUSDT": "MAJOR",
    "NEARUSDT": "MAJOR", "LINKUSDT": "MAJOR", "UNIUSDT": "MAJOR", "LTCUSDT": "MAJOR",
    "BCHUSDT": "MAJOR", "ETCUSDT": "MAJOR", "ATOMUSDT": "MAJOR", "FILUSDT": "MAJOR",
    "ALGOUSDT": "MAJOR", "XRPUSDT": "MAJOR", "ADAUSDT": "MAJOR", "BNBUSDT": "MAJOR",
    "ICPUSDT": "MAJOR", "TRXUSDT": "MAJOR", "HYPEUSDT": "MAJOR", "ZECUSDT": "MAJOR",

    "DOGEUSDT": "MEME", "1000PEPEUSDT": "MEME", "WIFUSDT": "MEME", "1000SHIBUSDT": "MEME",
    "1000FLOKIUSDT": "MEME", "1000BONKUSDT": "MEME", "NEIROUSDT": "MEME", "NOTUSDT": "MEME",
    "POPCATUSDT": "MEME", "BOMEUSDT": "MEME",

    "DYMUSDT": "VOLATILE_ALT", "STRKUSDT": "VOLATILE_ALT", "WLDUSDT": "VOLATILE_ALT",
    "SUIUSDT": "VOLATILE_ALT", "APTUSDT": "VOLATILE_ALT", "TAOUSDT": "VOLATILE_ALT",
    "FETUSDT": "VOLATILE_ALT", "SEIUSDT": "VOLATILE_ALT", "ARKMUSDT": "VOLATILE_ALT",
    "RENDERUSDT": "VOLATILE_ALT", "INJUSDT": "VOLATILE_ALT", "ARBUSDT": "VOLATILE_ALT",
    "OPUSDT": "VOLATILE_ALT", "TIAUSDT": "VOLATILE_ALT", "PENDLEUSDT": "VOLATILE_ALT",
    "GALAUSDT": "VOLATILE_ALT", "STXUSDT": "VOLATILE_ALT", "ORDIUSDT": "VOLATILE_ALT",
    "RUNEUSDT": "VOLATILE_ALT", "AAVEUSDT": "VOLATILE_ALT", "LDOUSDT": "VOLATILE_ALT",
    "JUPUSDT": "VOLATILE_ALT", "ENAUSDT": "VOLATILE_ALT", "ARUSDT": "VOLATILE_ALT",
    "CFXUSDT": "VOLATILE_ALT", "JTOUSDT": "VOLATILE_ALT", "CRVUSDT": "VOLATILE_ALT",
    "DYDXUSDT": "VOLATILE_ALT", "GMXUSDT": "VOLATILE_ALT", "FTMUSDT": "VOLATILE_ALT",
    "SANDUSDT": "VOLATILE_ALT", "MANAUSDT": "VOLATILE_ALT", "THETAUSDT": "VOLATILE_ALT",
    "ZROUSDT": "VOLATILE_ALT", "PYTHUSDT": "VOLATILE_ALT", "WUSDT": "VOLATILE_ALT",
    "POLUSDT": "VOLATILE_ALT", "HBARUSDT": "VOLATILE_ALT", "SANTOSUSDT": "VOLATILE_ALT",
    "OMUSDT": "VOLATILE_ALT", "IMXUSDT": "VOLATILE_ALT", "AXSUSDT": "VOLATILE_ALT",
    "CHZUSDT": "VOLATILE_ALT", "GMTUSDT": "VOLATILE_ALT", "KASUSDT": "VOLATILE_ALT",
    "MANTAUSDT": "VOLATILE_ALT", "ALTUSDT": "VOLATILE_ALT", "NTRNUSDT": "VOLATILE_ALT",
    "PORTALUSDT": "VOLATILE_ALT", "SAGAUSDT": "VOLATILE_ALT", "TNSRUSDT": "VOLATILE_ALT",
    "BBUSDT": "VOLATILE_ALT", "IOUSDT": "VOLATILE_ALT", "ZKUSDT": "VOLATILE_ALT", "REZUSDT": "VOLATILE_ALT"
};

const dynamicCoinMemory = new Map();
const klineCache = new Map();

function getCoinProfile(symbol) {
    if (!dynamicCoinMemory.has(symbol)) {
        const group = COIN_ASSIGNMENTS[symbol] || "VOLATILE_ALT";
        const base = BASE_PROFILES[group];
        dynamicCoinMemory.set(symbol, { ...base, group, consecutiveStops: 0, totalTps: 0, totalStops: 0, quarantineUntil: 0 });
    }
    return dynamicCoinMemory.get(symbol);
}

// resultType: 'STOP' | 'TP'  (TP sadece TP1'de çağrılır, TP2 ayrıca sayılmaz)
function handleTradeResult(symbol, resultType) {
    const prof = getCoinProfile(symbol);
    const base = BASE_PROFILES[prof.group];
    if (resultType === 'STOP') {
        prof.totalStops++;
        prof.consecutiveStops++;
        prof.stochLong = Math.max(10, prof.stochLong - 3);
        prof.stochShort = Math.min(90, prof.stochShort + 3);
        prof.atrMultiplier = Math.min(3.2, parseFloat((prof.atrMultiplier + 0.15).toFixed(2)));
        if (prof.consecutiveStops >= 3) {
            prof.quarantineUntil = Date.now() + (24 * 60 * 60 * 1000);
            prof.consecutiveStops = 0; // karantina bitince tek stopla tekrar kilitlenmesin
            sendTelegramMessage(`🛡️ <b>${symbol} 24 Saat Karantinaya Alındı!</b>\nPeş peşe 3 stop nedeniyle parametreler sıkılaştırıldı.`);
        }
    } else if (resultType === 'TP') {
        prof.totalTps++;
        prof.consecutiveStops = 0;
        // Başarıda sıkılaştırmayı yavaşça gevşet (temel değerlere doğru)
        prof.stochLong = Math.min(base.stochLong, prof.stochLong + 1);
        prof.stochShort = Math.max(base.stochShort, prof.stochShort - 1);
        prof.atrMultiplier = Math.max(base.atrMultiplier, parseFloat((prof.atrMultiplier - 0.05).toFixed(2)));
    }
    saveWalletState();
}

// ==========================================
// 3. KALICI BİLEŞİK KASA & OTOMATİK BULUT YEDEKLEME
// ==========================================
const WALLET_FILE = path.join(DATA_DIR, 'kasa_yedek.json');
let lastUpdateId = 0;
const alertedCoins = new Map();
const lastEvalSlot = new Map();   // coin -> en son değerlendirilen 15 dk dilimi
const activeTrades = new Map();
let tradeHistory = [];                                   // Son işlem olayları (detaylı)
let walletArchive = { imp: 0, w: 0, t2: 0, s: 0 };       // Eski olayların özeti (kasa + sayaçlar)
let walletStartTime = Date.now();
let customStartingBalance = 1000;
let lastStatusReportTime = 0;
let cloudMessageId = null;
let cloudSyncTimer = null;
let lastSavedAt = 0;
let stateLoaded = false;
let logBackupFileId = null;   // Telegram'a yedeklenen son sinyal kaydı dosyası

// Olay tipleri:
//  TP1, MANUAL_WIN        -> kazanç sayılır
//  TP2                    -> TP1'e ek bilgi (ayrı kazanç sayılmaz)
//  STOP, MANUAL_LOSS      -> kayıp sayılır
//  TRAIL_CLOSE, BREAKEVEN, MANUAL_REST -> sadece dolar etkisi (win rate'e girmez)
function classifyEvent(type) {
    if (type === 'TP1' || type === 'MANUAL_WIN') return 'w';
    if (type === 'TP2') return 't2';
    if (type === 'STOP' || type === 'MANUAL_LOSS') return 's';
    return null;
}

function tallyEvents(list) {
    const c = { w: 0, t2: 0, s: 0 };
    for (const e of list) {
        const k = classifyEvent(e.type);
        if (k) c[k]++;
    }
    return c;
}

function foldInto(archive, events) {
    for (const e of events) {
        archive.imp += (e.dollarImpact || 0);
        const k = classifyEvent(e.type);
        if (k) archive[k]++;
    }
    archive.imp = parseFloat(archive.imp.toFixed(4));
}

function compactHistory() {
    if (tradeHistory.length > 400) {
        const old = tradeHistory.splice(0, tradeHistory.length - 250);
        foldInto(walletArchive, old);
    }
}

function getAllTimeCounts() {
    const c = tallyEvents(tradeHistory);
    return { w: c.w + walletArchive.w, t2: c.t2 + walletArchive.t2, s: c.s + walletArchive.s };
}

function collectMemEntries() {
    const memEntries = [];
    for (const [k, v] of dynamicCoinMemory.entries()) {
        if (v.consecutiveStops > 0 || v.totalTps > 0 || v.totalStops > 0 || v.quarantineUntil > Date.now()) {
            memEntries.push([k, { cs: v.consecutiveStops, tp: v.totalTps, st: v.totalStops, q: v.quarantineUntil, sl: v.stochLong, ss: v.stochShort, atr: v.atrMultiplier }]);
        }
    }
    return memEntries;
}

function applyMemEntries(arr) {
    if (!Array.isArray(arr)) return;
    for (const [sym, m] of arr) {
        const prof = getCoinProfile(sym);
        prof.consecutiveStops = m.cs || 0;
        prof.totalTps = m.tp || 0;
        prof.totalStops = m.st || 0;
        prof.quarantineUntil = m.q || 0;
        if (m.sl) prof.stochLong = m.sl;
        if (m.ss) prof.stochShort = m.ss;
        if (m.atr) prof.atrMultiplier = m.atr;
    }
}

function compactTrade(t) {
    return {
        sd: t.side === 'LONG' ? 1 : 0,
        e: t.entry, sl: t.sl, t1: t.tp1, t2: t.tp2,
        h: t.tp1Hit ? 1 : 0, tr: t.trailingHit ? 1 : 0, sp: t.shockProtected ? 1 : 0,
        tier: t.tier || 3, lv: t.leverage, mg: t.margin, mp: t.marginPct, tm: t.time, ht: t.tp1HitTime || 0
    };
}

function expandTrade(c) {
    const tier = c.tier || 3;
    return {
        side: c.sd === 1 ? 'LONG' : 'SHORT',
        entry: c.e, lastPrice: c.e, sl: c.sl, tp1: c.t1, tp2: c.t2,
        tp1Hit: !!c.h, trailingHit: !!c.tr, shockProtected: !!c.sp,
        tier, stars: STARS[tier] || STARS[3],
        leverage: c.lv, margin: c.mg, marginPct: c.mp, time: c.tm, tp1HitTime: c.ht || 0
    };
}

function buildCloudObject(keepN) {
    const dropCount = Math.max(0, tradeHistory.length - keepN);
    const dropped = tradeHistory.slice(0, dropCount);
    const kept = tradeHistory.slice(dropCount);
    const arch = { ...walletArchive };
    foldInto(arch, dropped);
    return {
        t: Date.now(),
        ws: walletStartTime,
        bal: customStartingBalance,
        act: Array.from(activeTrades.entries()).map(([s, t]) => [s.replace('USDT', ''), compactTrade(t)]),
        hist: kept.map(e => [e.type, (e.symbol || '').replace('USDT', ''), e.dollarImpact, Math.round(e.time / 1000)]),
        arch: [arch.imp, arch.w, arch.t2, arch.s],
        mem: collectMemEntries().map(([k, v]) => [k.replace('USDT', ''), v]),
        cMsgId: cloudMessageId,
        lf: logBackupFileId,
        maxSide: maxSameSideTrades,
        maxTotal: maxTotalActiveTrades
    };
}

// Telegram mesaj sınırı (4096) için: gerekirse eski olaylar özete katlanır, kasa değişmez.
function encodeCloudState() {
    try {
        let last = "";
        for (const keepN of [80, 50, 30, 15, 6, 0]) {
            last = zlib.deflateSync(Buffer.from(JSON.stringify(buildCloudObject(keepN)), 'utf8')).toString('base64');
            if (last.length <= 3000) return last;
        }
        return last;
    } catch (e) {
        return "";
    }
}

function parseCloudCode(base64Str) {
    try {
        const rawJson = zlib.inflateSync(Buffer.from(String(base64Str).trim(), 'base64')).toString('utf8');
        const p = JSON.parse(rawJson);
        return (p && typeof p === 'object') ? p : null;
    } catch (e) {
        return null;
    }
}

function applyCloudObject(p) {
    if (p.ws) walletStartTime = p.ws;
    if (p.bal !== undefined) customStartingBalance = p.bal;
    if (Array.isArray(p.arch) && p.arch.length === 4) {
        walletArchive = { imp: Number(p.arch[0]) || 0, w: p.arch[1] || 0, t2: p.arch[2] || 0, s: p.arch[3] || 0 };
    } else {
        walletArchive = { imp: 0, w: 0, t2: 0, s: 0 };
    }
    if (Array.isArray(p.hist)) {
        tradeHistory = p.hist.map(h => ({ type: h[0], symbol: h[1] ? h[1] + 'USDT' : '', dollarImpact: h[2], time: (h[3] || 0) * 1000 }));
    }
    if (p.cMsgId) cloudMessageId = p.cMsgId;
    if (p.lf) logBackupFileId = p.lf;
    if (p.maxSide && p.maxSide >= 1) maxSameSideTrades = p.maxSide;
    if (p.maxTotal && p.maxTotal >= 1) maxTotalActiveTrades = p.maxTotal;
    if (Array.isArray(p.act)) {
        activeTrades.clear();
        for (const [sym, c] of p.act) activeTrades.set(sym + 'USDT', expandTrade(c));
    }
    if (Array.isArray(p.mem)) applyMemEntries(p.mem.map(([k, v]) => [k + 'USDT', v]));
    stateLoaded = true;
    saveLocalFileOnly();
}

function saveLocalFileOnly() {
    try {
        lastSavedAt = Date.now();
        const payload = {
            savedAt: lastSavedAt,
            walletStartTime,
            customStartingBalance,
            walletArchive,
            tradeHistory,
            activeTrades: Array.from(activeTrades.entries()),
            cloudMessageId,
            logBackupFileId,
            maxSameSideTrades,
            maxTotalActiveTrades,
            mem: collectMemEntries()
        };
        const tmp = WALLET_FILE + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
        fs.renameSync(tmp, WALLET_FILE);
    } catch (e) {}
}

function loadWalletState() {
    try {
        if (fs.existsSync(WALLET_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(WALLET_FILE, 'utf8'));
            if (Array.isArray(parsed.tradeHistory)) tradeHistory = parsed.tradeHistory;
            if (parsed.walletArchive) walletArchive = parsed.walletArchive;
            if (parsed.walletStartTime) walletStartTime = parsed.walletStartTime;
            if (parsed.customStartingBalance) customStartingBalance = parsed.customStartingBalance;
            if (parsed.cloudMessageId) cloudMessageId = parsed.cloudMessageId;
            if (parsed.logBackupFileId) logBackupFileId = parsed.logBackupFileId;
            if (parsed.maxSameSideTrades) maxSameSideTrades = parsed.maxSameSideTrades;
            if (parsed.maxTotalActiveTrades) maxTotalActiveTrades = parsed.maxTotalActiveTrades;
            if (Array.isArray(parsed.activeTrades)) {
                for (const [sym, t] of parsed.activeTrades) {
                    if (t && !t.tier) t.tier = 3;
                    if (t && !t.stars) t.stars = STARS[t.tier] || STARS[3];
                    activeTrades.set(sym, t);
                }
            }
            applyMemEntries(parsed.mem);
            lastSavedAt = parsed.savedAt || 0;
            stateLoaded = true;
        }
    } catch (e) {}
}

function scheduleCloudBackup() {
    if (cloudSyncTimer) clearTimeout(cloudSyncTimer);
    cloudSyncTimer = setTimeout(() => { syncStateToTelegramCloud(); }, 1500);
}

function saveWalletState() {
    saveLocalFileOnly();
    scheduleCloudBackup();
}

function recordTradeEvent(type, symbol = '', dollarImpact = 0) {
    tradeHistory.push({ type, symbol, dollarImpact: parseFloat(Number(dollarImpact).toFixed(4)), time: Date.now() });
    logTradeEvent(type, symbol, dollarImpact);
    compactHistory();
    saveWalletState();
}

function resetPermanentWallet(newBalance = 1000) {
    tradeHistory = [];
    walletArchive = { imp: 0, w: 0, t2: 0, s: 0 };
    customStartingBalance = newBalance;
    walletStartTime = Date.now();
    saveWalletState();
}

function calculateCurrentBalance() {
    let balance = customStartingBalance + (walletArchive.imp || 0);
    for (const t of tradeHistory) {
        if (t.dollarImpact !== undefined && !isNaN(t.dollarImpact)) balance += t.dollarImpact;
    }
    return Math.max(0, parseFloat(balance.toFixed(2)));
}

function getCommittedMargin() {
    let sum = 0;
    for (const t of activeTrades.values()) sum += Number(t.margin) || 0;
    return sum;
}

loadWalletState();

// ==========================================
// SİNYAL KAYDI (hangi filtre kazandırıyor ölçmek için)
// ==========================================
let signalLog = [];
let signalLogTimer = null;
const FINAL_EVENT_TYPES = new Set(['TP2', 'STOP', 'TRAIL_CLOSE', 'BREAKEVEN', 'MANUAL_WIN', 'MANUAL_LOSS', 'MANUAL_REST']);

function loadSignalLog() {
    try {
        if (fs.existsSync(SIGNAL_LOG_FILE)) {
            const arr = JSON.parse(fs.readFileSync(SIGNAL_LOG_FILE, 'utf8'));
            if (Array.isArray(arr)) signalLog = arr;
        }
    } catch (e) {}
}

function flushSignalLog() {
    try {
        const tmp = SIGNAL_LOG_FILE + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(signalLog), 'utf8');
        fs.renameSync(tmp, SIGNAL_LOG_FILE);
    } catch (e) {}
}

function saveSignalLogSoon() {
    if (signalLogTimer) return;
    signalLogTimer = setTimeout(() => { signalLogTimer = null; flushSignalLog(); }, 2000);
}

function logSignalOpen(rec) {
    signalLog.push(rec);
    if (signalLog.length > 1500) signalLog.splice(0, signalLog.length - 1500);
    saveSignalLogSoon();
}

// Her kasa olayı, o coinin açık sinyal kaydına net dolar etkisiyle işlenir
function logTradeEvent(type, symbol, impact) {
    for (let i = signalLog.length - 1; i >= 0; i--) {
        const r = signalLog[i];
        if (r.sym === symbol && !r.closed && !r.blocked && (Date.now() - r.t) < 7 * 60 * 60 * 1000) {
            r.pnl = parseFloat(((r.pnl || 0) + (Number(impact) || 0)).toFixed(4));
            if (!r.ev) r.ev = [];
            r.ev.push(type);
            if (FINAL_EVENT_TYPES.has(type)) { r.closed = true; r.result = type; r.closeT = Date.now(); }
            saveSignalLogSoon();
            return;
        }
    }
}

loadSignalLog();

const round2 = (x) => parseFloat(Number(x).toFixed(2));
let lastExtremeSave = 0;

// Açık gerçek işlemin fiyat yolunu kaydeder: mae = en kötü, mfe = en iyi nokta (giriş fiyatına göre %, yön düzeltmeli)
// Her PATH_INTERVAL_MS'de bir, işlem yönündeki % değişimi kayda ekler (çıkış kurallarını sonradan test etmek için)
function samplePath(r, curPct) {
    const now = Date.now();
    if (!r.pth) { r.pth = []; r.pthT = r.t; }
    if (now - r.pthT >= PATH_INTERVAL_MS && r.pth.length < PATH_MAX_POINTS) {
        r.pth.push(round2(curPct));
        r.pthT = now;
        return true;
    }
    return false;
}

function updateLogExtremes(symbol, curPct) {
    for (let i = signalLog.length - 1; i >= 0; i--) {
        const r = signalLog[i];
        if (r.sym === symbol && !r.closed && !r.blocked && (Date.now() - r.t) < 7 * 60 * 60 * 1000) {
            let changed = samplePath(r, curPct);
            if (curPct > (r.mfe || 0)) { r.mfe = round2(curPct); changed = true; }
            if (curPct < (r.mae || 0)) { r.mae = round2(curPct); changed = true; }
            if (changed && Date.now() - lastExtremeSave > 60000) { lastExtremeSave = Date.now(); saveSignalLogSoon(); }
            return;
        }
    }
}

// ---- Sanal (gölge) takip: filtreyle engellenen sinyaller gerçek açılmaz ama sonucu simüle edilir
const shadowCooldown = new Map();

function registerShadowSignal(rec) {
    const last = shadowCooldown.get(rec.sym) || 0;
    if (Date.now() - last < 60 * 60 * 1000) return;
    if (signalLog.filter(r => r.blocked && !r.sDone).length >= 40) return;
    shadowCooldown.set(rec.sym, Date.now());
    rec.sStage = 0;
    rec.sDone = false;
    logSignalOpen(rec);
}

// R birimi: stop mesafesi = 1R (maliyetler dahil). Gerçek işlemle aynı mantık: TP1'de yarı kapanır, kalan yarı TP2 / girişte stop.
function updateShadowTrades(prices) {
    const now = Date.now();
    let changed = false;
    for (const r of signalLog) {
        if (!r.blocked || r.sDone || !r.slPct) continue;
        const price = prices.get(r.sym);
        if (!price) continue;
        const dir = r.side === 'LONG' ? 1 : -1;
        const cur = dir * ((price - r.entry) / r.entry) * 100;
        if (samplePath(r, cur)) changed = true;
        if (cur > (r.mfe || 0)) { r.mfe = round2(cur); changed = true; }
        if (cur < (r.mae || 0)) { r.mae = round2(cur); changed = true; }

        const costR = (ROUND_TRIP_COST * 100) / r.slPct;
        const extraR = (STOP_EXTRA_SLIPPAGE * 100) / r.slPct;
        const tp1R = r.tp1Pct / r.slPct;
        const tp2R = (r.tp2Pct || r.tp1Pct * 2) / r.slPct;
        const finish = (res, R) => { r.sDone = true; r.sResult = res; r.sR = round2(R); r.closeT = now; changed = true; saveSignalLogSoon(); };

        if (r.sStage === 0) {
            if (cur <= -r.slPct) finish('STOP', -1 - costR - extraR);
            else if (cur >= r.tp1Pct) { r.sStage = 1; changed = true; }
        } else {
            if (cur >= (r.tp2Pct || r.tp1Pct * 2)) finish('TP2', 0.5 * tp1R + 0.5 * tp2R - costR);
            else if (cur <= 0) finish('BREAKEVEN', 0.5 * tp1R - costR - 0.5 * extraR);
        }
        if (!r.sDone && now - r.t > 6 * 60 * 60 * 1000) {
            const curR = cur / r.slPct;
            finish('TIMEOUT', r.sStage === 0 ? (curR - costR) : (0.5 * tp1R + 0.5 * curR - costR));
        }
    }
    if (changed && Date.now() - lastExtremeSave > 60000) { lastExtremeSave = Date.now(); saveSignalLogSoon(); }
}

// ---- Gecikme izi: sinyalden 1/3/5/10/15 dk sonraki fiyat kaydedilir (elle giriş gecikmesini ölçmek için)
const LATENCY_DELAYS_MIN = [1, 3, 5, 10, 15];

function hasPendingLatency() {
    const now = Date.now();
    for (let i = signalLog.length - 1; i >= 0; i--) {
        const r = signalLog[i];
        if (now - r.t > 20 * 60 * 1000) break;
        if (!r.latDone) return true;
    }
    return false;
}

function updateLatencySnapshots(prices) {
    const now = Date.now();
    let changed = false;
    for (let i = signalLog.length - 1; i >= 0; i--) {
        const r = signalLog[i];
        const age = now - r.t;
        if (age > 20 * 60 * 1000) break;
        if (r.latDone) continue;
        const price = prices.get(r.sym);
        if (!r.lat) r.lat = {};
        let pending = 0;
        for (const m of LATENCY_DELAYS_MIN) {
            const key = 'm' + m;
            if (r.lat[key] !== undefined) continue;
            const due = m * 60 * 1000;
            if (age < due) { pending++; continue; }
            if (age - due > 2 * 60 * 1000) { r.lat[key] = null; changed = true; }   // zamanında alınamadı
            else if (price) { r.lat[key] = price; changed = true; }
            else pending++;
        }
        if (pending === 0) { r.latDone = true; changed = true; }
    }
    if (changed) saveSignalLogSoon();
}

// ---- Hayalet takip: erken başabaş koruması tetiklenince, "koruma olmasaydı" senaryosu (orijinal stop) sanal olarak sürdürülür
function startGhost(symbol) {
    for (let i = signalLog.length - 1; i >= 0; i--) {
        const r = signalLog[i];
        if (r.sym === symbol && !r.closed && !r.blocked && (Date.now() - r.t) < 7 * 60 * 60 * 1000) {
            if (!r.ghost) { r.ghost = { t: Date.now(), st: 0, done: false }; saveSignalLogSoon(); }
            return;
        }
    }
}

function updateGhostTrades(prices) {
    const now = Date.now();
    let changed = false;
    for (const r of signalLog) {
        const g = r.ghost;
        if (!g || g.done || !r.slPct) continue;
        const price = prices.get(r.sym);
        if (!price) continue;
        const dir = r.side === 'LONG' ? 1 : -1;
        const cur = dir * ((price - r.entry) / r.entry) * 100;
        const costR = (ROUND_TRIP_COST * 100) / r.slPct;
        const extraR = (STOP_EXTRA_SLIPPAGE * 100) / r.slPct;
        const tp1R = r.tp1Pct / r.slPct;
        const tp2Pct = r.tp2Pct || r.tp1Pct * 2;
        const tp2R = tp2Pct / r.slPct;
        const finish = (res, R) => { g.done = true; g.res = res; g.R = round2(R); changed = true; saveSignalLogSoon(); };

        if (g.st === 0) {
            if (cur <= -r.slPct) finish('STOP', -1 - costR - extraR);
            else if (cur >= r.tp1Pct) { g.st = 1; changed = true; }
        } else {
            if (cur >= tp2Pct) finish('TP2', 0.5 * tp1R + 0.5 * tp2R - costR);
            else if (cur <= 0) finish('BREAKEVEN', 0.5 * tp1R - costR - 0.5 * extraR);
        }
        if (!g.done && now - r.t > 6 * 60 * 60 * 1000) {
            const curR = cur / r.slPct;
            finish('TIMEOUT', g.st === 0 ? (curR - costR) : (0.5 * tp1R + 0.5 * curR - costR));
        }
    }
    if (changed && Date.now() - lastExtremeSave > 60000) { lastExtremeSave = Date.now(); saveSignalLogSoon(); }
}

function mergeSignalLog(arr) {
    if (!Array.isArray(arr)) return 0;
    const have = new Set(signalLog.map(r => r.id));
    let added = 0;
    for (const r of arr) {
        if (r && r.id && r.sym && !have.has(r.id)) { signalLog.push(r); have.add(r.id); added++; }
    }
    signalLog.sort((a, b) => (a.t || 0) - (b.t || 0));
    if (signalLog.length > 1500) signalLog.splice(0, signalLog.length - 1500);
    if (added > 0) flushSignalLog();
    return added;
}

const TARGET_COINS = Object.keys(COIN_ASSIGNMENTS);
const FUZZY_MAP = {
    "DMY": "DYM", "PEP": "1000PEPE", "PEPE": "1000PEPE", "SHIBA": "1000SHIB", "SHIB": "1000SHIB",
    "DOG": "DOGE", "FLOK": "1000FLOKI", "FLOKI": "1000FLOKI", "BON": "1000BONK", "BONK": "1000BONK",
    "LNK": "LINK", "AVX": "AVAX", "NOTC": "NOT", "STR": "STRK", "APTOS": "APT", "POL": "POL",
    "MATIC": "POL", "RNDR": "RENDER", "ASI": "FET", "TRX": "TRX", "HYPE": "HYPE", "ZEC": "ZEC"
};

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function getTurkishTimeString() {
    return new Date().toLocaleTimeString('tr-TR', { timeZone: 'Europe/Istanbul' });
}

function getTurkishDateTimeString(ts) {
    return new Date(ts).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' });
}

function formatPrice(val, basePrice) {
    if (!val || isNaN(val)) return "0.00";
    const ref = basePrice || val;
    let decimals = ref < 0.001 ? 7 : ref < 0.1 ? 6 : ref < 1 ? 5 : ref < 10 ? 4 : ref < 1000 ? 2 : 1;
    return Number(val).toFixed(decimals);
}

function normalizeCommandText(text) {
    if (!text) return "";
    return text.trim().toLowerCase()
        .replace(/ç/g, 'c')
        .replace(/ğ/g, 'g')
        .replace(/ı/g, 'i')
        .replace(/i̇/g, 'i')
        .replace(/ö/g, 'o')
        .replace(/ş/g, 's')
        .replace(/ü/g, 'u');
}

function getWindowCountsText(hours) {
    const cutoff = Date.now() - (hours * 60 * 60 * 1000);
    const c = tallyEvents(tradeHistory.filter(t => t.time >= cutoff));
    const total = c.w + c.s;
    if (total === 0) return `• <b>Son ${hours} Saat:</b> Henüz sonuçlanan işlem yok`;
    const winRate = ((c.w / total) * 100).toFixed(1);
    return `• <b>Son ${hours} Saat:</b> ${c.w} TP1 | ${c.t2} TP2 | ${c.s} Stop (%${winRate} Win Rate)`;
}

function getStatsText() {
    const c = getAllTimeCounts();
    const totalTrades = c.w + c.s;

    const currentBal = calculateCurrentBalance();
    const netDiff = currentBal - customStartingBalance;
    const netGainPct = customStartingBalance > 0 ? ((netDiff / customStartingBalance) * 100).toFixed(2) : "0.00";
    const sign = netDiff >= 0 ? "+" : "";
    const colorIcon = netDiff >= 0 ? "🟢" : "🔴";
    const totalWinRate = totalTrades > 0 ? ((c.w / totalTrades) * 100).toFixed(1) : "0.0";

    return `📊 <b>Canlı Başarı & Bileşik Kasa Simülasyonu:</b>\n${getWindowCountsText(1)}\n${getWindowCountsText(12)}\n• <b>Toplam Genel:</b> ${c.w} TP1 | ${c.t2} TP2 | ${c.s} Stop (%${totalWinRate} Win Rate)\n  ↳ ${colorIcon} <b>Güncel Bileşik Kasa:</b> <b>$${currentBal.toFixed(2)}</b> <i>(Başlangıç: $${customStartingBalance} | Net: <b>${sign}$${netDiff.toFixed(2)} / ${sign}%${netGainPct}</b>)</i>`;
}

function getActiveSessionName() {
    const trHour = (new Date().getUTCHours() + 3) % 24;
    return trHour >= 2 && trHour < 10 ? "🌏 Asya Seansı" : trHour >= 10 && trHour < 16 ? "🇪🇺 Londra Seansı" : "🗽 New York Seansı";
}

// ==========================================
// 4. TELEGRAM API & OTOMATİK BULUT SENKRONİZASYON
// ==========================================
function fetchJSON(url, customHeaders = {}, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
        const headers = Object.assign({ 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, customHeaders);
        const req = https.get(url, { headers, timeout: timeoutMs }, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
            });
            res.on('error', reject);
        });
        req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
        req.on('error', reject);
    });
}

function telegramApiCallOnce(method, payloadObj) {
    return new Promise((resolve) => {
        const payload = JSON.stringify(payloadObj);
        const req = https.request({
            hostname: 'api.telegram.org', port: 443, path: `/bot${TELEGRAM_TOKEN}/${method}`, method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
            timeout: 8000
        }, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                try { resolve(JSON.parse(data)); } catch (e) { resolve({ ok: false }); }
            });
        });
        req.on('timeout', () => { req.destroy(); resolve({ ok: false }); });
        req.on('error', () => resolve({ ok: false }));
        req.write(payload);
        req.end();
    });
}

async function telegramApiCall(method, payloadObj) {
    let res = await telegramApiCallOnce(method, payloadObj);
    if (res && res.ok === false && res.error_code === 429) {
        const wait = Math.min(10, (res.parameters && res.parameters.retry_after) || 2);
        await sleep(wait * 1000 + 200);
        res = await telegramApiCallOnce(method, payloadObj);
    }
    return res;
}

function splitMessage(text, max = 3900) {
    if (text.length <= max) return [text];
    const parts = [];
    let cur = '';
    for (const line of text.split('\n')) {
        if ((cur + line + '\n').length > max && cur) {
            parts.push(cur);
            cur = '';
        }
        cur += line + '\n';
    }
    if (cur) parts.push(cur);
    return parts;
}

async function sendTelegramMessage(text, replyToId = null, noSplit = false) {
    const parts = noSplit ? [text] : splitMessage(text);
    let first = null;
    for (let i = 0; i < parts.length; i++) {
        const payloadObj = { chat_id: CHAT_ID, text: parts[i], parse_mode: 'HTML', disable_web_page_preview: true };
        if (replyToId && i === 0) payloadObj.reply_to_message_id = replyToId;
        const res = await telegramApiCall('sendMessage', payloadObj);
        if (i === 0) first = (res && res.ok) ? res.result : null;
        if (i < parts.length - 1) await sleep(300);
    }
    return first;
}

let syncRunning = false;
let syncQueued = false;

async function syncStateToTelegramCloud() {
    if (syncRunning) { syncQueued = true; return; }
    syncRunning = true;
    try {
        const code = encodeCloudState();
        if (!code) return;
        const currentBal = calculateCurrentBalance();
        const cloudText = `☁️ <b>[SCALPPRO BULUT HAFIZA SİSTEMİ]</b>\n<i>Bu sabitlenmiş mesaj, bot güncellendiğinde açık işlemlerin ve kasanın silinmemesi için otomatik güncellenir.</i>\n\n💼 <b>Güncel Bileşik Kasa:</b> $${currentBal.toFixed(2)} | 📂 <b>Açık İşlem:</b> ${activeTrades.size}/${maxTotalActiveTrades} (Tek Yön: ${maxSameSideTrades})\n⏱ <b>Son Yedek:</b> ${getTurkishTimeString()}\n\n<pre>[CLOUD_STATE:${code}]</pre>`;

        if (cloudMessageId) {
            const editRes = await telegramApiCall('editMessageText', {
                chat_id: CHAT_ID,
                message_id: cloudMessageId,
                text: cloudText,
                parse_mode: 'HTML'
            });
            if (editRes && editRes.ok) return;
            if (editRes && editRes.description && /not modified/i.test(editRes.description)) return;
        }

        const sentMsg = await sendTelegramMessage(cloudText, null, true);
        if (sentMsg && sentMsg.message_id) {
            cloudMessageId = sentMsg.message_id;
            saveLocalFileOnly();
            await telegramApiCall('pinChatMessage', {
                chat_id: CHAT_ID,
                message_id: cloudMessageId,
                disable_notification: true
            });
        }
    } catch (e) {
    } finally {
        syncRunning = false;
        if (syncQueued) {
            syncQueued = false;
            scheduleCloudBackup();
        }
    }
}

async function restoreFromTelegramCloudOnStartup() {
    try {
        const chatRes = await fetchJSON(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/getChat?chat_id=${encodeURIComponent(CHAT_ID)}`);
        if (chatRes && chatRes.ok && chatRes.result && chatRes.result.pinned_message) {
            const pinned = chatRes.result.pinned_message;
            const txt = pinned.text || "";
            const match = txt.match(/\[CLOUD_STATE:([A-Za-z0-9+/=]+)\]/);
            if (match && match[1]) {
                const parsed = parseCloudCode(match[1]);
                if (parsed) {
                    // Yerel dosya daha yeniyse onu koru, değilse buluttan yükle
                    if ((parsed.t || 0) > lastSavedAt) {
                        applyCloudObject(parsed);
                        console.log(`☁️ Bulut Hafıza Geri Yüklendi! Açık İşlem: ${activeTrades.size}`);
                    }
                    cloudMessageId = pinned.message_id;
                }
            }
        }
    } catch (e) {}
    return stateLoaded;
}

// ==========================================
// 5. İNDİKATÖRLER, L/S SIZE & MAKRO DOMİNANS MOTORU
// ==========================================
let cachedGlobalDom = { btcDom: 56.5, ethDom: 13.5, mcapChange24h: 0, updatedAt: 0 };

async function checkDominanceCondition(btcTrend = "NEUTRAL") {
    if (Date.now() - cachedGlobalDom.updatedAt > 3 * 60 * 1000) {
        try {
            const gRes = await fetchJSON("https://api.coingecko.com/api/v3/global", {}, 5000);
            if (gRes && gRes.data && gRes.data.market_cap_percentage) {
                cachedGlobalDom.btcDom = parseFloat((gRes.data.market_cap_percentage.btc || 56.5).toFixed(2));
                cachedGlobalDom.ethDom = parseFloat((gRes.data.market_cap_percentage.eth || 13.5).toFixed(2));
                cachedGlobalDom.mcapChange24h = parseFloat((gRes.data.market_cap_change_percentage_24h_usd || 0).toFixed(2));
                cachedGlobalDom.updatedAt = Date.now();
            }
        } catch (e) {
            cachedGlobalDom.updatedAt = Date.now() - (2 * 60 * 1000); // başarısızsa 1 dk sonra tekrar dene
        }
    }

    let domChange15m = 0;
    let domChange1h = 0;
    let domIndexPrice = 0;
    try {
        const domKlines = await fetchJSON("https://fapi.binance.com/fapi/v1/klines?symbol=BTCDOMUSDT&interval=15m&limit=6", {}, 5000);
        if (Array.isArray(domKlines) && domKlines.length >= 5) {
            const curClose = parseFloat(domKlines[domKlines.length - 1][4]);
            const curOpen = parseFloat(domKlines[domKlines.length - 1][1]);
            const prevOpen = parseFloat(domKlines[domKlines.length - 2][1]);
            const open1hAgo = parseFloat(domKlines[domKlines.length - 5][1]);

            domIndexPrice = curClose;
            const c1 = ((curClose - curOpen) / curOpen) * 100;
            const c2 = ((curClose - prevOpen) / prevOpen) * 100;
            domChange15m = parseFloat((Math.abs(c1) > Math.abs(c2) ? c1 : c2).toFixed(2));
            domChange1h = parseFloat((((curClose - open1hAgo) / open1hAgo) * 100).toFixed(2));
        }
    } catch (e) {}

    if (!domIndexPrice || isNaN(domIndexPrice)) {
        domIndexPrice = parseFloat((cachedGlobalDom.btcDom * 100).toFixed(1));
        try {
            const [btcK, ethK] = await Promise.all([
                fetchUniversalKlines("BTCUSDT", "15", 6, true),
                fetchUniversalKlines("ETHUSDT", "15", 6, true)
            ]);
            if (btcK && ethK && btcK.length >= 5 && ethK.length >= 5) {
                const btcClose = parseFloat(btcK[btcK.length - 1][4]);
                const btcOpen15 = parseFloat(btcK[btcK.length - 1][1]);
                const btcOpen1h = parseFloat(btcK[btcK.length - 5][1]);
                const ethClose = parseFloat(ethK[ethK.length - 1][4]);
                const ethOpen15 = parseFloat(ethK[ethK.length - 1][1]);
                const ethOpen1h = parseFloat(ethK[ethK.length - 5][1]);

                const btcChg15 = ((btcClose - btcOpen15) / btcOpen15) * 100;
                const ethChg15 = ((ethClose - ethOpen15) / ethOpen15) * 100;
                const btcChg1h = ((btcClose - btcOpen1h) / btcOpen1h) * 100;
                const ethChg1h = ((ethClose - ethOpen1h) / ethOpen1h) * 100;

                domChange15m = parseFloat(((btcChg15 - ethChg15) * 0.45).toFixed(2));
                domChange1h = parseFloat(((btcChg1h - ethChg1h) * 0.45).toFixed(2));
            }
        } catch (e) {}
    }

    const isDomRisingFast = domChange15m >= 0.28 || domChange1h >= 0.45;
    const isDomFalling = domChange15m <= -0.15 || domChange1h <= -0.25;

    let regime = "NEUTRAL";
    let badge = `⚖️ Dengeli Akış (BTC.D: %${cachedGlobalDom.btcDom} | 1s: ${domChange1h >= 0 ? '+' : ''}%${domChange1h})`;
    let blockAltLongs = false;
    let boostAltLongs = false;
    let boostAltShorts = false;

    if (isDomRisingFast && btcTrend === "DUMP") {
        regime = "ALT_BLEED";
        blockAltLongs = true;
        boostAltShorts = true;
        badge = `🩸 Altcoin Kanama Kalkanı (BTC.D: %${cachedGlobalDom.btcDom} ⬆️ +%${domChange1h})`;
    } else if (isDomRisingFast) {
        regime = "BTC_SUCKING_LIQUIDITY";
        blockAltLongs = true;
        boostAltShorts = true;
        badge = `⚠️ BTC Likidite Emiyor / Alt Ezilmesi (BTC.D: %${cachedGlobalDom.btcDom} ⬆️ +%${domChange1h})`;
    } else if (isDomFalling && btcTrend !== "DUMP") {
        regime = "ALT_SEASON_FLOW";
        boostAltLongs = true;
        badge = `🚀 Altcoin Para Girişi (BTC.D: %${cachedGlobalDom.btcDom} ⬇️ %${domChange1h})`;
    }

    return {
        btcDom: cachedGlobalDom.btcDom,
        ethDom: cachedGlobalDom.ethDom,
        mcapChange24h: cachedGlobalDom.mcapChange24h,
        domIndexPrice, domChange15m, domChange1h,
        regime, blockAltLongs, boostAltLongs, boostAltShorts, badge
    };
}

async function fetchLongShortSizeData(symbol, currentPrice) {
    try {
        const [json, ratioJson] = await Promise.all([
            fetchJSON(`https://api.bybit.com/v5/market/open-interest?category=linear&symbol=${symbol}&intervalTime=5min&limit=1`, {}, 5000).catch(() => null),
            fetchJSON(`https://api.bybit.com/v5/market/account-ratio?category=linear&symbol=${symbol}&period=1h&limit=1`, {}, 5000).catch(() => null)
        ]);

        let longPct = 50, shortPct = 50;
        if (ratioJson && ratioJson.retCode === 0 && ratioJson.result?.list?.length > 0) {
            longPct = Math.round(parseFloat(ratioJson.result.list[0].buyRatio) * 100);
            shortPct = Math.round(parseFloat(ratioJson.result.list[0].sellRatio) * 100);
        } else {
            try {
                const bData = await fetchJSON(`https://fapi.binance.com/futures/data/topLongShortAccountRatio?symbol=${symbol}&period=1h&limit=1`, {}, 4500);
                if (Array.isArray(bData) && bData.length > 0) {
                    longPct = Math.round(parseFloat(bData[0].longAccount) * 100);
                    shortPct = Math.round(parseFloat(bData[0].shortAccount) * 100);
                }
            } catch (e) {}
        }

        let totalOIUSD = 1500000;
        if (json && json.retCode === 0 && json.result?.list?.length > 0) {
            const oiCoin = parseFloat(json.result.list[0].openInterest || "0");
            if (oiCoin > 0 && currentPrice > 0) totalOIUSD = oiCoin * currentPrice;
        }

        const longSizeVal = totalOIUSD * (longPct / 100);
        const shortSizeVal = totalOIUSD * (shortPct / 100);

        const formatSizeUSD = (val) => {
            if (val >= 1e9) return (val / 1e9).toFixed(2) + 'B';
            if (val >= 1e6) return (val / 1e6).toFixed(2) + 'M';
            if (val >= 1e3) return (val / 1e3).toFixed(2) + 'K';
            return val.toFixed(2);
        };

        const filled = Math.max(0, Math.min(15, Math.round((longPct / 100) * 15)));
        const bar = '█'.repeat(filled) + '░'.repeat(15 - filled);
        const text = `⚖️ <b>Tahta Dolar Dağılımı (Long/Short Size):</b>\n[${bar}]\n🟢 <b>Long:</b> %${longPct} (${formatSizeUSD(longSizeVal)} size)\n🔴 <b>Short:</b> %${shortPct} (${formatSizeUSD(shortSizeVal)} size)`;

        return { longPct, shortPct, longSizeUSD: formatSizeUSD(longSizeVal), shortSizeUSD: formatSizeUSD(shortSizeVal), text };
    } catch (e) {}

    return {
        longPct: 50, shortPct: 50, longSizeUSD: "1.50M", shortSizeUSD: "1.50M",
        text: `⚖️ <b>Tahta Dolar Dağılımı (Long/Short Size):</b>\n[███████░░░░░░░░]\n🟢 <b>Long:</b> %50 (1.50M size)\n🔴 <b>Short:</b> %50 (1.50M size)`
    };
}

async function fetchFundingRate(symbol) {
    try {
        const json = await fetchJSON(`https://api.bybit.com/v5/market/tickers?category=linear&symbol=${symbol}`, {}, 5000);
        if (json.retCode === 0 && json.result?.list?.length > 0) {
            const rateRaw = parseFloat(json.result.list[0].fundingRate || "0");
            const ratePct = rateRaw * 100;
            const blockLong = ratePct >= 0.055;
            const blockShort = ratePct <= -0.055;
            let status = blockLong ? "⚠️ Aşırı Pozitif (Long Riskli)" : blockShort ? "⚠️ Aşırı Negatif (Short Riskli)" : "Normal / Sağlıklı ✅";
            return { ratePct, blockLong, blockShort, text: `${ratePct >= 0 ? "+" : ""}%${ratePct.toFixed(4)} (${status})` };
        }
    } catch (e) {}
    return { ratePct: 0.01, blockLong: false, blockShort: false, text: `+%0.0100 (Normal ✅)` };
}

async function fetchOpenInterestData(symbol) {
    try {
        const json = await fetchJSON(`https://api.bybit.com/v5/market/open-interest?category=linear&symbol=${symbol}&intervalTime=15min&limit=4`, {}, 5000);
        if (json.retCode === 0 && json.result?.list?.length >= 3) {
            const list = json.result.list;
            const latestOI = parseFloat(list[0].openInterest);
            const oldOI = parseFloat(list[list.length - 1].openInterest);
            if (oldOI > 0) {
                const changePct = ((latestOI - oldOI) / oldOI) * 100;
                const isInflow = changePct >= 0.45;
                const badge = isInflow ? `🐋 Balina Girişi (+%${changePct.toFixed(2)} OI)` : `${changePct >= 0 ? '+' : ''}%${changePct.toFixed(2)} OI`;
                return { changePct, isInflow, badge };
            }
        }
    } catch (e) {}
    return { changePct: 0, isInflow: false, badge: "Dengeli OI" };
}

function analyze15MVolume(klines15m) {
    if (!klines15m || klines15m.length < 22) return { isAlive: true, isSpike: false, ratio: 1.0, badge: "Normal Hacim ✅" };
    const volumes = klines15m.map(k => parseFloat(k[5] || 0));
    const prev20 = volumes.slice(-22, -2);
    const avgVol = prev20.reduce((a, b) => a + b, 0) / prev20.length;
    if (avgVol <= 0) return { isAlive: true, isSpike: false, ratio: 1.0, badge: "Normal Hacim ✅" };

    const curVol = volumes[volumes.length - 1];
    const prevClosedVol = volumes[volumes.length - 2];
    const effectiveVol = Math.max(curVol, prevClosedVol);
    const ratio = effectiveVol / avgVol;

    const isAlive = ratio >= 0.72;
    const isSpike = ratio >= 1.25;
    const badge = isSpike ? `🔥 Yüksek Hacim / Balina Girişi (${ratio.toFixed(1)}x)` : isAlive ? `Canlı Hacim ✅ (${ratio.toFixed(1)}x)` : `⚠️ Cılız / Ölü Hacim (${ratio.toFixed(1)}x)`;
    return { isAlive, isSpike, ratio, badge };
}

function calculateADX(highs, lows, closes, period = 14) {
    if (!closes || closes.length < period * 2) return { adx: 25, isChoppy: false, isStrongTrend: false, badge: "Normal Trend (ADX: 25)" };
    const tr = [], plusDM = [], minusDM = [];
    for (let i = 1; i < closes.length; i++) {
        const upMove = highs[i] - highs[i - 1];
        const downMove = lows[i - 1] - lows[i];
        plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
        minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);
        tr.push(Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1])));
    }

    let smoothTR = tr.slice(0, period).reduce((a, b) => a + b, 0);
    let smoothPlusDM = plusDM.slice(0, period).reduce((a, b) => a + b, 0);
    let smoothMinusDM = minusDM.slice(0, period).reduce((a, b) => a + b, 0);

    const dxList = [];
    for (let i = period; i < tr.length; i++) {
        smoothTR = smoothTR - (smoothTR / period) + tr[i];
        smoothPlusDM = smoothPlusDM - (smoothPlusDM / period) + plusDM[i];
        smoothMinusDM = smoothMinusDM - (smoothMinusDM / period) + minusDM[i];

        const plusDI = smoothTR === 0 ? 0 : (smoothPlusDM / smoothTR) * 100;
        const minusDI = smoothTR === 0 ? 0 : (smoothMinusDM / smoothTR) * 100;
        const sumDI = plusDI + minusDI;
        dxList.push(sumDI === 0 ? 0 : (Math.abs(plusDI - minusDI) / sumDI) * 100);
    }

    if (dxList.length < period) return { adx: 25, isChoppy: false, isStrongTrend: false, badge: "Normal Trend" };
    let adx = dxList.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < dxList.length; i++) adx = ((adx * (period - 1)) + dxList[i]) / period;

    const roundedAdx = Math.round(adx);
    const isChoppy = roundedAdx < 19;
    const isStrongTrend = roundedAdx >= 26;
    const badge = isStrongTrend ? `🔥 Güçlü Trend (ADX: ${roundedAdx})` : isChoppy ? `⚠️ Yatay / Testere (ADX: ${roundedAdx})` : `✅ Dengeli Trend (ADX: ${roundedAdx})`;
    return { adx: roundedAdx, isChoppy, isStrongTrend, badge };
}

function detectLiquiditySweep(klines) {
    if (!klines || klines.length < 20) return { bullSweep: false, bearSweep: false, badge: "Yok" };
    const priorCandles = klines.slice(-18, -3);
    const recentCandles = klines.slice(-3);

    let swingLow = Infinity;
    let swingHigh = -Infinity;
    for (const c of priorCandles) {
        const h = parseFloat(c[2]);
        const l = parseFloat(c[3]);
        if (l < swingLow) swingLow = l;
        if (h > swingHigh) swingHigh = h;
    }

    let bullSweep = false;
    let bearSweep = false;
    for (const c of recentCandles) {
        const high = parseFloat(c[2]);
        const low = parseFloat(c[3]);
        const close = parseFloat(c[4]);
        if (low < swingLow && close > swingLow) bullSweep = true;
        if (high > swingHigh && close < swingHigh) bearSweep = true;
    }

    let badge = "Standart Likidite";
    if (bullSweep) badge = "🧲 Dip Likidite Avı (Stop Hunt Onaylı!)";
    else if (bearSweep) badge = "🧲 Tepe Likidite Avı (Stop Hunt Onaylı!)";
    return { bullSweep, bearSweep, badge };
}

function detectSmartMoneyStructure(klines) {
    if (!klines || klines.length < 10) return { hasOB: false, hasFVG: false, smcBadge: "Standart Yapı ⚙️" };
    let hasOB = false;
    let hasFVG = false;

    for (let i = klines.length - 3; i < klines.length; i++) {
        if (i < 2) continue;
        const m1High = parseFloat(klines[i - 2][2]);
        const m3Low = parseFloat(klines[i][3]);
        const m1Low = parseFloat(klines[i - 2][3]);
        const m3High = parseFloat(klines[i][2]);
        if (m3Low > m1High) { hasFVG = true; break; }
        if (m3High < m1Low) { hasFVG = true; break; }
    }

    for (let i = klines.length - 5; i < klines.length - 1; i++) {
        if (i < 0) continue;
        const open = parseFloat(klines[i][1]);
        const close = parseFloat(klines[i][4]);
        const nextClose = parseFloat(klines[i + 1][4]);
        const nextOpen = parseFloat(klines[i + 1][1]);

        const isRed = close < open;
        const isGreen = close > open;
        const nextIsStrongPump = nextClose > nextOpen && (nextClose - nextOpen) > Math.abs(close - open) * 1.5;
        const nextIsStrongDump = nextClose < nextOpen && (nextOpen - nextClose) > Math.abs(close - open) * 1.5;

        if ((isRed && nextIsStrongPump) || (isGreen && nextIsStrongDump)) {
            hasOB = true;
            break;
        }
    }

    let badge = "Standart Yapı ⚙️";
    if (hasOB && hasFVG) badge = "💎 Bullish/Bearish OB + FVG (Smart Money)";
    else if (hasOB) badge = "🧱 Order Block (Kurumsal Blok)";
    else if (hasFVG) badge = "🕳️ Fair Value Gap (Adil Değer Boşluğu)";
    return { hasOB, hasFVG, smcBadge: badge };
}

function evaluateSignalQuality(side, stoch15m, volData, lsData, candleData, smc, adxData, sweepData, oiData, rsStrong, domData) {
    let score = 0;
    if (volData.ratio >= 1.15) score++;
    if ((side === 'LONG' && stoch15m.k <= 18) || (side === 'SHORT' && stoch15m.k >= 82)) score++;
    if ((side === 'LONG' && lsData.longPct <= 58) || (side === 'SHORT' && lsData.shortPct <= 58)) score++;
    if (smc.hasOB || smc.hasFVG) score += 2;
    if ((side === 'LONG' && sweepData.bullSweep) || (side === 'SHORT' && sweepData.bearSweep)) score += 2;
    if (adxData.isStrongTrend) score++;
    if (oiData.isInflow) score++;
    if (rsStrong) score++;
    if ((side === 'LONG' && domData && domData.boostAltLongs) || (side === 'SHORT' && domData && domData.boostAltShorts)) score++;

    if (score >= 5) return { stars: STARS[5], title: "A+ KURUMSAL QUANT & BALİNA SİNYALİ", score, qualityTier: 5 };
    if (score >= 3) return { stars: STARS[4], title: "GÜÇLÜ MOMENTUM & SMC SİNYALİ", score, qualityTier: 4 };
    return { stars: STARS[3], title: "STANDART ONAYLI SİNYAL", score, qualityTier: 3 };
}

function analyze4HCandles(klines4h) {
    if (!klines4h || klines4h.length < 3) return { reportText: "⚠️ 4H Verisi Yetersiz", netGain: 0, lastCandleChange: 0, isBearDominance: false, isBullDominance: false, isRanging: true };
    const last3 = klines4h.slice(-3);
    const labels = ["Mum 1 (8-12s)", "Mum 2 (4-8s) ", "Mum 3 (Son 4s)"];
    const lines = [];
    let netGain = 0;
    let lastCandleChange = 0;
    for (let i = 0; i < 3; i++) {
        const open = parseFloat(last3[i][1]), high = parseFloat(last3[i][2]), low = parseFloat(last3[i][3]), close = parseFloat(last3[i][4]);
        const changePct = ((close - open) / open) * 100;
        netGain += changePct;
        if (i === 2) lastCandleChange = changePct;
        const rangePct = Math.abs(((high - low) / open) * 100);
        const barFill = Math.min(8, Math.max(1, Math.round(rangePct * 2)));
        lines.push(` ${labels[i]}: ${changePct >= 0 ? "🟢" : "🔴"} [${'█'.repeat(barFill) + '░'.repeat(8 - barFill)}] ${changePct >= 0 ? "+" : ""}${changePct.toFixed(1)}% | Genişlik: %${rangePct.toFixed(1)}`);
    }
    const isBullDominance = netGain >= 2.6 || lastCandleChange >= 1.35;
    const isBearDominance = netGain <= -2.6 || lastCandleChange <= -1.35;
    const isRanging = !isBullDominance && !isBearDominance;
    const netTrendText = isBullDominance ? "🟢 Güçlü Boğa Baskısı (4H)" : isBearDominance ? "🔴 Güçlü Ayı Baskısı (4H)" : "⚪ Yatay / Kararsız Seyir";
    return { reportText: `🕯️ <b>4H Makro Mum Yapısı (Bilgilendirme):</b>\n<pre>${lines.join('\n')}\n ↳ 4H Net Yön: ${netTrendText}</pre>`, netGain, lastCandleChange, isBullDominance, isBearDominance, isRanging };
}

function analyze1HMomentum(klines1h) {
    if (!klines1h || klines1h.length < 2) return { isWaterfall: false, isRocket: false, curChange: 0, prevChange: 0 };
    const cur = klines1h[klines1h.length - 1];
    const prev = klines1h[klines1h.length - 2];

    const curOpen = parseFloat(cur[1]), curClose = parseFloat(cur[4]);
    const prevOpen = parseFloat(prev[1]), prevClose = parseFloat(prev[4]);

    const curChange = ((curClose - curOpen) / curOpen) * 100;
    const prevChange = ((prevClose - prevOpen) / prevOpen) * 100;

    const isWaterfall = curChange <= -0.95 || (prevChange <= -1.10 && curChange < 0.15);
    const isRocket = curChange >= 0.95 || (prevChange >= 1.10 && curChange > -0.15);

    return { isWaterfall, isRocket, curChange: parseFloat(curChange.toFixed(2)), prevChange: parseFloat(prevChange.toFixed(2)) };
}

// Wilder RSI serisi (tek geçişte, O(n))
function calculateRSISeries(closes, period = 14) {
    const out = [];
    if (!Array.isArray(closes) || closes.length < period + 1) return out;
    const toRsi = (g, l) => (l === 0 ? (g === 0 ? 50 : 100) : 100 - (100 / (1 + (g / l))));
    let gains = 0, losses = 0;
    for (let i = 1; i <= period; i++) {
        const change = closes[i] - closes[i - 1];
        if (change > 0) gains += change; else losses += Math.abs(change);
    }
    let avgGain = gains / period, avgLoss = losses / period;
    out.push(toRsi(avgGain, avgLoss));
    for (let i = period + 1; i < closes.length; i++) {
        const change = closes[i] - closes[i - 1];
        avgGain = (avgGain * (period - 1) + (change > 0 ? change : 0)) / period;
        avgLoss = (avgLoss * (period - 1) + (change < 0 ? Math.abs(change) : 0)) / period;
        out.push(toRsi(avgGain, avgLoss));
    }
    return out;
}

function calculateRSI(closes, period = 14) {
    const s = calculateRSISeries(closes, period);
    return s.length ? s[s.length - 1] : 50;
}

function calculateStochRSI(closes, period = 14, kSmooth = 3, dSmooth = 3) {
    if (!Array.isArray(closes) || closes.length < period * 2 + 5) {
        return { k: 50, d: 50, prevK: 50, prevD: 50, bullCross: false, bearCross: false };
    }
    const rsiValues = calculateRSISeries(closes, period);
    const stochValues = [];
    for (let i = period - 1; i < rsiValues.length; i++) {
        const rsiSlice = rsiValues.slice(i - period + 1, i + 1);
        const lowestRsi = Math.min(...rsiSlice);
        const highestRsi = Math.max(...rsiSlice);
        const currentRsi = rsiValues[i];
        stochValues.push(highestRsi === lowestRsi ? 50 : ((currentRsi - lowestRsi) / (highestRsi - lowestRsi)) * 100);
    }
    const kValues = [];
    for (let i = kSmooth - 1; i < stochValues.length; i++) {
        kValues.push(stochValues.slice(i - kSmooth + 1, i + 1).reduce((a, b) => a + b, 0) / kSmooth);
    }
    const dValues = [];
    for (let i = dSmooth - 1; i < kValues.length; i++) {
        dValues.push(kValues.slice(i - dSmooth + 1, i + 1).reduce((a, b) => a + b, 0) / dSmooth);
    }
    const k = Math.round(kValues[kValues.length - 1] ?? 50);
    const d = Math.round(dValues[dValues.length - 1] ?? 50);
    const prevK = Math.round(kValues[kValues.length - 2] ?? 50);
    const prevD = Math.round(dValues[dValues.length - 2] ?? 50);

    const bullCross = (k > d && k >= prevK + 2 && (prevK <= prevD + 2 || k - d >= 3));
    const bearCross = (k < d && k <= prevK - 2 && (prevK >= prevD - 2 || d - k >= 3));
    return { k, d, prevK, prevD, bullCross, bearCross };
}

function calculateEMA(closes, period = 50) {
    if (!Array.isArray(closes) || closes.length < period) return null;
    const k = 2 / (period + 1);
    let ema = closes.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < closes.length; i++) ema = (closes[i] * k) + (ema * (1 - k));
    return ema;
}

function calculateATR(highs, lows, closes, period = 14) {
    if (closes.length < period + 1) return null;
    const trs = [];
    for (let i = 1; i < closes.length; i++) {
        trs.push(Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1])));
    }
    return trs.slice(-period).reduce((a, b) => a + b, 0) / period;
}

// ==========================================
// 4 KATMANLI YEDEK VERİ HATTI + AKILLI ÖNBELLEK
// ==========================================
async function fetchUniversalKlines(symbol, interval, limit, allowCacheFallback = true) {
    const cacheKey = `${symbol}_${interval}`;
    const minRequired = Math.min(limit, 20);
    const binanceInt = interval === "15" ? "15m" : (interval === "60" ? "1h" : (interval === "240" ? "4h" : interval));
    const spotSym = symbol.startsWith("1000") ? symbol.replace(/^1000/, "") : symbol;

    for (let attempt = 1; attempt <= 2; attempt++) {
        // 1. Katman: Bybit V5 Linear Futures
        try {
            const url = `https://api.bybit.com/v5/market/kline?category=linear&symbol=${symbol}&interval=${interval}&limit=${limit}`;
            const json = await fetchJSON(url, {}, 5500);
            if (json && json.retCode === 0 && json.result?.list?.length >= minRequired) {
                const res = json.result.list.slice().reverse();
                klineCache.set(cacheKey, { data: res, ts: Date.now() });
                return res;
            }
        } catch (e) {}

        // 2. Katman: Binance Futures
        try {
            const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${binanceInt}&limit=${limit}`;
            const data = await fetchJSON(url, {}, 5500);
            if (Array.isArray(data) && data.length >= minRequired) {
                const res = data.map(k => [k[0], k[1], k[2], k[3], k[4], k[5]]);
                klineCache.set(cacheKey, { data: res, ts: Date.now() });
                return res;
            }
        } catch (e) {}

        // 3. Katman: Binance Vision (spot)
        try {
            const url = `https://data-api.binance.vision/api/v3/klines?symbol=${spotSym}&interval=${binanceInt}&limit=${limit}`;
            const data = await fetchJSON(url, {}, 5500);
            if (Array.isArray(data) && data.length >= minRequired) {
                const is1000 = symbol.startsWith("1000") && !spotSym.startsWith("1000");
                const mult = is1000 ? 1000 : 1;
                const res = data.map(k => [
                    k[0],
                    String(parseFloat(k[1]) * mult),
                    String(parseFloat(k[2]) * mult),
                    String(parseFloat(k[3]) * mult),
                    String(parseFloat(k[4]) * mult),
                    k[5]
                ]);
                klineCache.set(cacheKey, { data: res, ts: Date.now() });
                return res;
            }
        } catch (e) {}

        if (attempt === 1) await sleep(250);
    }

    // 4. Katman: Önbellek (en fazla 15 dk eski)
    if (allowCacheFallback && klineCache.has(cacheKey)) {
        const cached = klineCache.get(cacheKey);
        if (Date.now() - cached.ts <= 15 * 60 * 1000 && cached.data.length >= minRequired) return cached.data;
    }
    return null;
}

// Tüm pariteler için tek istekte canlı fiyat (açık işlem takibi için hızlı ve ucuz)
const priceCache = { ts: 0, map: new Map() };

async function refreshAllPrices(maxAgeMs = 3000) {
    if (priceCache.map.size && Date.now() - priceCache.ts < maxAgeMs) return priceCache.map;
    let map = null;
    try {
        const j = await fetchJSON('https://api.bybit.com/v5/market/tickers?category=linear', {}, 6000);
        if (j && j.retCode === 0 && Array.isArray(j.result?.list)) {
            map = new Map();
            for (const it of j.result.list) {
                const p = parseFloat(it.lastPrice);
                if (p > 0) map.set(it.symbol, p);
            }
        }
    } catch (e) {}
    if (!map || map.size < 20) {
        try {
            const arr = await fetchJSON('https://fapi.binance.com/fapi/v1/ticker/price', {}, 6000);
            if (Array.isArray(arr)) {
                map = new Map();
                for (const it of arr) {
                    const p = parseFloat(it.price);
                    if (p > 0) map.set(it.symbol, p);
                }
            }
        } catch (e) {}
    }
    if (map && map.size) {
        priceCache.map = map;
        priceCache.ts = Date.now();
    }
    return (Date.now() - priceCache.ts < 60000) ? priceCache.map : new Map();
}

async function fetchLivePrice(symbol, fallbackPrice) {
    try {
        const map = await refreshAllPrices(3000);
        if (map.has(symbol)) return map.get(symbol);
    } catch (e) {}
    try {
        const k = await fetchUniversalKlines(symbol, "15", 2, true);
        if (k && k.length > 0) return parseFloat(k[k.length - 1][4]);
    } catch (e) {}
    return fallbackPrice;
}

async function checkBtcCondition() {
    const list = await fetchUniversalKlines("BTCUSDT", "15", 30);
    if (!list || list.length < 5) return { safe: true, btcTrend: "NEUTRAL", change15m: "0.00", change1h: 0, shockDump: false, shockPump: false };
    const currentPrice = parseFloat(list[list.length - 1][4]);
    const openCurrent = parseFloat(list[list.length - 1][1]);
    const openPrev = parseFloat(list[list.length - 2][1]);
    const open1hAgo = parseFloat(list[Math.max(0, list.length - 4)][1]);

    const changeCur = ((currentPrice - openCurrent) / openCurrent) * 100;
    const changeTwo = ((currentPrice - openPrev) / openPrev) * 100;
    const change1h = ((currentPrice - open1hAgo) / open1hAgo) * 100;
    const worstChange = Math.abs(changeCur) > Math.abs(changeTwo) ? changeCur : changeTwo;

    let btcTrend = "NEUTRAL";
    if (changeCur <= -0.35 || changeTwo <= -0.45) btcTrend = "DUMP";
    else if (changeCur >= 0.35 || changeTwo >= 0.45) btcTrend = "PUMP";

    const shockDump = changeCur <= -0.45 || changeTwo <= -0.60;
    const shockPump = changeCur >= 0.45 || changeTwo >= 0.60;

    return { safe: Math.abs(worstChange) < 1.8, btcTrend, change15m: worstChange.toFixed(2), change1h: parseFloat(change1h.toFixed(2)), shockDump, shockPump };
}

const btcCache = { ts: 0, val: null };
async function getBtcCached(maxAgeMs = 20000) {
    if (btcCache.val && Date.now() - btcCache.ts < maxAgeMs) return btcCache.val;
    try {
        btcCache.val = await checkBtcCondition();
        btcCache.ts = Date.now();
    } catch (e) {}
    return btcCache.val || { safe: true, btcTrend: "NEUTRAL", change15m: "0.00", change1h: 0, shockDump: false, shockPump: false };
}

// ==========================================
// 6. TELEGRAM KOMUTLARI
// ==========================================
function tradePnlPct(t, price) {
    const dir = t.side === 'LONG' ? 1 : -1;
    return dir * ((price - t.entry) / t.entry) * 100;
}

async function sendDominanceReport(replyToId = null) {
    const btc = await getBtcCached(5000);
    const dom = await checkDominanceCondition(btc.btcTrend);

    const othersDom = Math.max(0, parseFloat((100 - dom.btcDom - dom.ethDom).toFixed(2)));

    const makeBar = (pct, maxVal = 100) => {
        const filled = Math.min(12, Math.max(1, Math.round((pct / maxVal) * 12)));
        return '█'.repeat(filled) + '░'.repeat(12 - filled);
    };

    let btcDomComment = "";
    if (dom.btcDom >= 58) btcDomComment = "⚠️ <i>(Yüksek Hakimiyet: Paranın büyük kısmı BTC'de, altcoinler seçici hareket eder)</i>";
    else if (dom.btcDom >= 52) btcDomComment = "⚖️ <i>(Dengeli Hakimiyet: BTC ve altcoinler arasında dengeli sermaye dağılımı)</i>";
    else btcDomComment = "🚀 <i>(Düşük Hakimiyet: Sermaye altcoinlere kaymış durumda, altcoin rallisine uygun)</i>";

    let ethDomComment = "";
    if (dom.ethDom <= 12) ethDomComment = "🥶 <i>(Zayıf Görünüm: ETH pazar payı düşük, majör altcoinlerde henüz tam güçlenme yok)</i>";
    else if (dom.ethDom <= 16) ethDomComment = "⚡ <i>(Normal Güç: Majör altcoinlere standart para girişi var)</i>";
    else ethDomComment = "🔥 <i>(Güçlü ETH: Altcoin piyasasına liderlik ediyor, Long iştahı yüksek)</i>";

    const othersComment = othersDom >= 32
        ? "🟢 <i>(Altcoinlerde güçlü para tutunması var, altcoin tahtaları canlı)</i>"
        : "🟡 <i>(BTC ve ETH dışındaki tüm altcoinlerin toplam pazar payı)</i>";

    const chg15Icon = dom.domChange15m > 0.05 ? "🔺" : dom.domChange15m < -0.05 ? "🔻" : "➖";
    const chg1hIcon = dom.domChange1h > 0.08 ? "🔺" : dom.domChange1h < -0.08 ? "🔻" : "➖";

    let domFlowMeaning = "";
    if (dom.domChange1h >= 0.30 || dom.domChange15m >= 0.20) {
        domFlowMeaning = "🩸 <b>Anlamı:</b> BTC dominansı hızla yükseliyor! BTC piyasadaki likiditeyi emiyor, altcoinlerde <b>SHORT</b> baskısı artar.";
    } else if (dom.domChange1h <= -0.20 || dom.domChange15m <= -0.15) {
        domFlowMeaning = "💸 <b>Anlamı:</b> Dominans düşüyor! Para BTC'den çıkıp altcoinlere akıyor, altcoinlerde <b>LONG</b> fırsatları güçlenir.";
    } else {
        domFlowMeaning = "🧘‍♂️ <b>Anlamı:</b> Dominans şu an yatay ve sakin. Altcoinler BTC baskısı olmadan kendi iç hacmi ve tekniğiyle hareket ediyor.";
    }

    let mcapIcon = "⚪";
    let mcapMeaning = "";
    if (dom.mcapChange24h <= -3.0) { mcapIcon = "🔴📉"; mcapMeaning = "<i>(Son 24 saatte piyasadan sert para çıkışı / küçülme var — Seçici olunmalı)</i>"; }
    else if (dom.mcapChange24h < 0) { mcapIcon = "🟠↘️"; mcapMeaning = "<i>(Piyasada hafif kâr satışı / para çıkışı hakim)</i>"; }
    else if (dom.mcapChange24h >= 2.5) { mcapIcon = "🟢🚀"; mcapMeaning = "<i>(Kripto piyasasına güçlü taze para girişi var — Boğa iştahı yüksek)</i>"; }
    else { mcapIcon = "🟢↗️"; mcapMeaning = "<i>(Piyasaya pozitif para girişi devam ediyor)</i>"; }

    const btcIcon = btc.btcTrend === "DUMP" ? "🔴 Satış Baskılı" : btc.btcTrend === "PUMP" ? "🟢 Alım Yönlü" : "⚪ Sakin / Dengeli";

    let strategyAdvice = "⚖️ <b>AKTİF BOT STRATEJİSİ (ÇİFT YÖNLÜ DENGE):</b>\n• Piyasada tek yönlü bir dominans ezilmesi yok.\n• Bot şu an hem <b>🟢 LONG</b> hem de <b>🔴 SHORT</b> yönlü kurumsal sinyalleri eşit ağırlıkla tarıyor.";
    if (dom.regime === "ALT_SEASON_FLOW") {
        strategyAdvice = "🟢🚀 <b>AKTİF BOT STRATEJİSİ (ALTCOİN RALLİ AKIŞI):</b>\n• Sermaye BTC'den altcoinlere akıyor!\n• Altcoin <b>🟢 LONG</b> işlemleri ekstra kalite puanı (+1⭐) alıyor.";
    } else if (dom.regime === "BTC_SUCKING_LIQUIDITY") {
        strategyAdvice = "⚠️🛡️ <b>AKTİF BOT STRATEJİSİ (LİKİDİTE EMİLİM KALKANI):</b>\n• BTC dominansı sert yükseldiği için altcoinler ezilme riskinde.\n• Sıradan altcoin <b>LONG</b> işlemleri durduruldu! Sadece A+ Dip Likidite Avı ve <b>🔴 SHORT</b> fırsatları açılıyor.";
    } else if (dom.regime === "ALT_BLEED") {
        strategyAdvice = "🩸🚨 <b>AKTİF BOT STRATEJİSİ (ALTCOİN KANAMA KALKANI):</b>\n• BTC düşerken Dominans yükseliyor (Altcoinler için en tehlikeli senaryo)!\n• Altcoin <b>LONG</b> sinyalleri kilitlendi (sadece A+ dip avı geçer), bot <b>🔴 SHORT</b> yönlü işlemlere odaklandı.";
    }

    const msg = `👑 <b>MAKRO DOMİNANS & PARA AKIŞI RAPORU</b>\n━━━━━━━━━━━━━━━━━━━━━━\n\n` +
        `🟠 <b>Bitcoin Dominansı (BTC.D):</b> <b>%${dom.btcDom}</b>\n` +
        `  ↳ <code>[${makeBar(dom.btcDom, 80)}]</code>\n` +
        `  ↳ 💬 ${btcDomComment}\n\n` +
        `🔵 <b>Ethereum Dominansı (ETH.D):</b> <b>%${dom.ethDom}</b>\n` +
        `  ↳ <code>[${makeBar(dom.ethDom, 30)}]</code>\n` +
        `  ↳ 💬 ${ethDomComment}\n\n` +
        `🟣 <b>Diğer Altcoinler (OTHERS.D):</b> <b>%${othersDom}</b>\n` +
        `  ↳ <code>[${makeBar(othersDom, 50)}]</code>\n` +
        `  ↳ 💬 ${othersComment}\n\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `📊 <b>BTCDOM Vadeli Endeksi:</b> <b>$${dom.domIndexPrice ? dom.domIndexPrice.toFixed(1) : '5650.0'}</b>\n` +
        `  • ⏱ <b>15 Dakikalık:</b> ${chg15Icon} <b>${dom.domChange15m >= 0 ? '+' : ''}%${dom.domChange15m}</b> <i>(Kısa vadeli anlık para yönü)</i>\n` +
        `  • 🕐 <b>1 Saatlik:</b> ${chg1hIcon} <b>${dom.domChange1h >= 0 ? '+' : ''}%${dom.domChange1h}</b> <i>(Saatlik ana likidite akışı)</i>\n` +
        `  ↳ ${domFlowMeaning}\n\n` +
        `🌍 <b>24S Toplam Market Cap:</b> ${mcapIcon} <b>${dom.mcapChange24h >= 0 ? '+' : ''}%${dom.mcapChange24h}</b>\n` +
        `  ↳ 💬 ${mcapMeaning}\n\n` +
        `⚡ <b>BTC 15D Durumu:</b> %${btc.change15m} (${btcIcon})\n` +
        `🧭 <b>Anlık Piyasa Rejimi:</b> ${dom.badge}\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `${strategyAdvice}\n\n` +
        `⏱ <i>Rapor Saati: ${getTurkishTimeString()}</i>`;

    await sendTelegramMessage(msg, replyToId);
}

async function sendOpenTradesReport(replyToId = null) {
    if (activeTrades.size === 0) {
        return sendTelegramMessage(`📂 <b>AÇIK İŞLEMLER RAPORU</b>\n\nŞu anda takip edilen açık işlem bulunmuyor. (Kontenjan: 0/${maxTotalActiveTrades})`, replyToId);
    }
    let longCount = 0, shortCount = 0;
    const entries = Array.from(activeTrades.entries());
    for (const [, t] of entries) {
        if (t.side === 'LONG') longCount++; else shortCount++;
    }

    await refreshAllPrices(0);
    await Promise.all(entries.map(async ([sym, t]) => {
        t.lastPrice = await fetchLivePrice(sym, t.lastPrice || t.entry);
    }));

    const lines = [`📂 <b>AKTİF AÇIK İŞLEMLER (${activeTrades.size}/${maxTotalActiveTrades})</b>\n↳ 🟢 Long: ${longCount}/${maxSameSideTrades} | 🔴 Short: ${shortCount}/${maxSameSideTrades}\n`];

    for (const [sym, t] of entries) {
        const clean = sym.replace('USDT', '');
        const livePrice = t.lastPrice || t.entry;
        const pnlPct = tradePnlPct(t, livePrice);
        const openFrac = t.tp1Hit ? (1 - TP1_CLOSE_FRACTION) : 1;
        const levPnl = (pnlPct * t.leverage).toFixed(1);
        const dollarPnl = (t.margin * (pnlPct / 100) * t.leverage * openFrac).toFixed(2);
        const pnlSign = pnlPct >= 0 ? "+" : "";
        const pnlIcon = pnlPct >= 0 ? "🟢" : "🔴";

        let targetInfo = "";
        if (!t.tp1Hit) {
            const distTp1 = Math.max(0, Math.abs(((t.tp1 - livePrice) / livePrice) * 100));
            targetInfo = `🎯 TP1'e Kalan: %${distTp1.toFixed(2)}`;
        } else {
            const distTp2 = Math.max(0, Math.abs(((t.tp2 - livePrice) / livePrice) * 100));
            targetInfo = `✅ TP1 alındı | 🚀 TP2'ye Kalan: %${distTp2.toFixed(2)}`;
        }

        lines.push(`• <b>#${clean}</b> (${t.side === 'LONG' ? '🟢 LONG' : '🔴 SHORT'}) | 📝 [SİMÜLE] | ${t.stars || STARS[3]}\n  ↳ Giriş: $${formatPrice(t.entry, t.entry)} ➔ <b>Anlık: $${formatPrice(livePrice, t.entry)}</b>\n  ↳ ${pnlIcon} <b>Anlık PNL: ${pnlSign}%${pnlPct.toFixed(2)}</b> (${t.leverage}x: <b>${pnlSign}%${levPnl}</b> | Açık kısım: <b>${pnlSign}$${dollarPnl}</b> | Marjin: $${Number(t.margin).toFixed(2)})\n  ↳ 🛑 Stop: $${formatPrice(t.sl, t.entry)} | ${targetInfo}\n`);
    }
    lines.push(`💡 <i>Kapatmak için: <b>/kapat coinadı</b> veya <b>/kapat hepsi</b> | Limit: <b>/kalkan ${maxSameSideTrades} ${maxTotalActiveTrades}</b></i>`);
    await sendTelegramMessage(lines.join('\n'), replyToId);
}

// Açık bir işlemi verilen fiyattan kapatır (manuel / zaman aşımı), kasaya işler.
function settleOpenTrade(symbol, price) {
    const t = activeTrades.get(symbol);
    const pnlPct = tradePnlPct(t, price);
    let type, impact;
    if (t.tp1Hit) {
        // Pozisyonun yarısı TP1'de zaten kapandı; kalan yarının sonucu yazılır
        type = 'MANUAL_REST';
        impact = t.margin * t.leverage * (1 - TP1_CLOSE_FRACTION) * ((pnlPct / 100) - ROUND_TRIP_COST);
    } else {
        impact = t.margin * t.leverage * ((pnlPct / 100) - ROUND_TRIP_COST);
        type = impact >= 0 ? 'MANUAL_WIN' : 'MANUAL_LOSS';
    }
    activeTrades.delete(symbol);
    recordTradeEvent(type, symbol, impact);
    return { t, pnlPct, impact, type };
}

async function closeManualTradeCommand(rawTarget, replyToId = null) {
    if (!rawTarget) {
        return sendTelegramMessage(`⚠️ Lütfen kapatmak istediğiniz coini yazın. Örnek: <b>/kapat gmx</b> veya <b>/kapat hepsi</b>`, replyToId);
    }
    const cleanArg = normalizeCommandText(rawTarget).toUpperCase();
    const oldBalance = calculateCurrentBalance();

    if (cleanArg === 'HEPSI' || cleanArg === 'TUMU' || cleanArg === 'ALL') {
        if (activeTrades.size === 0) return sendTelegramMessage(`ℹ️ Kapatılacak açık işlem bulunmuyor.`, replyToId);
        const closedSummary = [];
        const symbols = Array.from(activeTrades.keys());
        await refreshAllPrices(0);
        const prices = new Map();
        await Promise.all(symbols.map(async (sym) => {
            const t = activeTrades.get(sym);
            prices.set(sym, await fetchLivePrice(sym, t.lastPrice || t.entry));
        }));

        for (const sym of symbols) {
            if (!activeTrades.has(sym)) continue;
            const r = settleOpenTrade(sym, prices.get(sym));
            closedSummary.push(`• <b>#${sym.replace('USDT', '')}</b> (${r.t.side}): ${r.pnlPct >= 0 ? '+' : ''}%${r.pnlPct.toFixed(2)} (${r.impact >= 0 ? '+' : ''}$${r.impact.toFixed(2)})`);
        }
        const newBalance = calculateCurrentBalance();
        const diff = newBalance - oldBalance;
        const diffSign = diff >= 0 ? "+" : "";
        return sendTelegramMessage(`🖐️ <b>TÜMÜ MANUEL KAPATILDI!</b>\n\n${closedSummary.join('\n')}\n\n💼 <b>Kasa Hareketi:</b> $${oldBalance.toFixed(2)} ➔ <b>$${newBalance.toFixed(2)}</b> (<b>${diffSign}$${diff.toFixed(2)}</b>)\n\n${getStatsText()}`, replyToId);
    }

    let sym = cleanArg.replace(/[^A-Z0-9]/g, '');
    if (FUZZY_MAP[sym]) sym = FUZZY_MAP[sym];
    if (!sym.endsWith('USDT')) sym += 'USDT';

    if (!activeTrades.has(sym) && activeTrades.has('1000' + sym)) sym = '1000' + sym;
    if (!activeTrades.has(sym)) {
        return sendTelegramMessage(`⚠️ <b>#${cleanArg}</b> adında açık işlem bulunamadı.`, replyToId);
    }

    const t0 = activeTrades.get(sym);
    await refreshAllPrices(0);
    const livePrice = await fetchLivePrice(sym, t0.lastPrice || t0.entry);
    if (!activeTrades.has(sym)) return; // bu arada otomatik kapanmış olabilir
    const r = settleOpenTrade(sym, livePrice);

    const newBalance = calculateCurrentBalance();
    const diff = newBalance - oldBalance;
    const diffSign = diff >= 0 ? "+" : "";
    const sign = r.pnlPct >= 0 ? "+" : "";
    const note = r.type === 'MANUAL_REST' ? `\nℹ️ <i>TP1'de pozisyonun %${TP1_CLOSE_FRACTION * 100}'i zaten kapanmıştı, burada kalan kısım yazıldı.</i>` : "";

    await sendTelegramMessage(`🖐️ <b>İŞLEM KAPATILDI | #${sym.replace('USDT', '')}</b>\n\n🎯 <b>Yön:</b> ${r.t.side === 'LONG' ? '🟢 LONG' : '🔴 SHORT'}\n💰 <b>PNL:</b> <b>${sign}%${r.pnlPct.toFixed(2)}</b> (${r.t.leverage}x: ${sign}%${(r.pnlPct * r.t.leverage).toFixed(1)})\n💵 <b>Net Dolar Etkisi:</b> <b>${diffSign}$${r.impact.toFixed(2)}</b>\n💼 <b>Kasa Hareketi:</b> $${oldBalance.toFixed(2)} ➔ <b>$${newBalance.toFixed(2)}</b>${note}\n\n${getStatsText()}`, replyToId);
}

async function sendCoinPerformanceReport(replyToId = null) {
    if (tradeHistory.length === 0) {
        return sendTelegramMessage(`🏆 <b>COİN PERFORMANS KARNESİ</b>\n\nHenüz sonuçlanmış işlem verisi yok.`, replyToId);
    }
    const stats = new Map();
    for (const item of tradeHistory) {
        if (!item.symbol) continue;
        const clean = item.symbol.replace('USDT', '');
        if (!stats.has(clean)) stats.set(clean, { wins: 0, stops: 0, tp2s: 0 });
        const st = stats.get(clean);
        if (item.type === 'TP1' || item.type === 'MANUAL_WIN') st.wins++;
        else if (item.type === 'TP2') st.tp2s++;
        else if (item.type === 'STOP' || item.type === 'MANUAL_LOSS') st.stops++;
    }

    const arr = Array.from(stats.entries()).map(([coin, data]) => ({
        coin, ...data, score: (data.wins * 2) + (data.tp2s * 2) - (data.stops * 3)
    }));

    const best = arr.filter(x => x.wins > 0).sort((a, b) => b.score - a.score).slice(0, 6);
    const worst = arr.filter(x => x.stops > 0).sort((a, b) => b.stops - a.stops).slice(0, 5);

    let msg = `🏆 <b>COİN PERFORMANS LİDERLİK KARNESİ</b>\n<i>(Son işlem kayıtlarına göre)</i>\n\n`;
    if (best.length > 0) {
        msg += `🌟 <b>En Çok Kazandıranlar:</b>\n`;
        for (const b of best) msg += `• <b>#${b.coin}:</b> ${b.wins} Kâr (${b.tp2s} TP2) | ${b.stops} Stop\n`;
        msg += `\n`;
    }
    if (worst.length > 0) {
        msg += `⚠️ <b>En Çok Stop Edenler:</b>\n`;
        for (const w of worst) msg += `• <b>#${w.coin}:</b> ${w.stops} Stop | ${w.wins} Kâr\n`;
    }
    await sendTelegramMessage(msg, replyToId);
}

async function sendQuarantineReport(replyToId = null) {
    const quarantined = [];
    const risky = [];
    for (const [sym, prof] of dynamicCoinMemory.entries()) {
        const clean = sym.replace('USDT', '');
        if (prof.quarantineUntil > Date.now()) {
            const remHours = ((prof.quarantineUntil - Date.now()) / (3600 * 1000)).toFixed(1);
            quarantined.push(`• 🚫 <b>#${clean}:</b> Karantinada (${remHours} saat kaldı)`);
        } else if (prof.consecutiveStops > 0) {
            risky.push(`• ⚠️ <b>#${clean}:</b> Peş peşe ${prof.consecutiveStops} Stop`);
        }
    }
    let text = `🛡️ <b>KARANTİNA VE RİSK DURUMU</b>\n\n`;
    if (quarantined.length === 0 && risky.length === 0) {
        text += `✅ Karantinada hiçbir parite yok. Tüm ${TARGET_COINS.length} parite aktif.`;
    } else {
        if (quarantined.length > 0) text += `<b>Karantinadakiler:</b>\n${quarantined.join('\n')}\n\n`;
        if (risky.length > 0) text += `<b>Sıkılaştırılmışlar:</b>\n${risky.join('\n')}`;
    }
    await sendTelegramMessage(text, replyToId);
}

async function sendWalletReport(replyToId = null) {
    const startStr = getTurkishDateTimeString(walletStartTime);
    const currentBal = calculateCurrentBalance();
    const committed = getCommittedMargin();
    const msg = `💰 <b>KALICI BİLEŞİK KASA RAPORU</b>\n\n🗓️ <b>Başlangıç Tarihi:</b> ${startStr}\n💵 <b>İlk Başlangıç Bakiyesi:</b> $${customStartingBalance}\n💵 <b>Güncel Bileşik Bakiye:</b> <b>$${currentBal.toFixed(2)}</b>\n🔒 <b>Açık İşlemlerde Kilitli Marjin:</b> $${committed.toFixed(2)} (Üst sınır: %${MAX_MARGIN_UTILIZATION * 100})\n📈 <b>Yeni İşlem Boyutu:</b> ${FLAT_SIZING ? `%${FLAT_MARGIN_PCT} marjin = $${(currentBal * FLAT_MARGIN_PCT / 100).toFixed(2)} | ${FLAT_LEVERAGE}x (sabit)` : 'yıldıza bağlı (3⭐ %5 | 4⭐ %7.5 | 5⭐ %10)'}\n📂 <b>Açık İşlem:</b> ${activeTrades.size} / ${maxTotalActiveTrades} (Tek Yön Limiti: ${maxSameSideTrades})\n☁️ <b>Bulut Senkronizasyon:</b> Aktif ✅\n💸 <b>Maliyet Modeli:</b> komisyon+kayma %${(ROUND_TRIP_COST * 100).toFixed(2)} (gidiş-dönüş, işlem hacmi üzerinden) | Stop ek kayma %${(STOP_EXTRA_SLIPPAGE * 100).toFixed(2)}\n📝 <b>Kayıtlı Sinyal:</b> ${signalLog.length}\n\n${getStatsText()}`;
    await sendTelegramMessage(msg, replyToId);
}

async function analyzeSpecificCoin(rawSymbol, replyToId = null) {
    let clean = normalizeCommandText(rawSymbol).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean.endsWith('USDT')) clean = clean.replace(/USDT$/, '');
    if (FUZZY_MAP[clean]) clean = FUZZY_MAP[clean];
    const baseSym = clean + 'USDT';

    let symbol = baseSym;
    let klines15m = await fetchUniversalKlines(symbol, "15", 55, true);
    if ((!klines15m || klines15m.length < 25) && !symbol.startsWith('1000')) {
        symbol = '1000' + baseSym;
        klines15m = await fetchUniversalKlines(symbol, "15", 55, true);
    }
    if (!klines15m || klines15m.length < 25) {
        return sendTelegramMessage(`⚠️ <b>#${baseSym}</b> için borsalardan şu an yanıt alınamadı, lütfen 5 saniye sonra tekrar deneyin.`, replyToId);
    }

    const currentPrice = parseFloat(klines15m[klines15m.length - 1][4]);

    const [klines1h, klines4h, fundingData, lsSizeData, oiData, domData] = await Promise.all([
        fetchUniversalKlines(symbol, "60", 55, true),
        fetchUniversalKlines(symbol, "240", 55, true),
        fetchFundingRate(symbol),
        fetchLongShortSizeData(symbol, currentPrice),
        fetchOpenInterestData(symbol),
        checkDominanceCondition()
    ]);

    const highs15 = klines15m.map(k => parseFloat(k[2]));
    const lows15 = klines15m.map(k => parseFloat(k[3]));
    const closes15 = klines15m.map(k => parseFloat(k[4]));
    const stoch15m = calculateStochRSI(closes15);
    const volData = analyze15MVolume(klines15m);
    const smc = detectSmartMoneyStructure(klines15m);
    const adxData = calculateADX(highs15, lows15, closes15);
    const sweepData = detectLiquiditySweep(klines15m);

    let rsi1h = 50, ema50_1h = currentPrice;
    if (klines1h && klines1h.length >= 20) {
        const closes1h = klines1h.map(k => parseFloat(k[4]));
        rsi1h = Math.round(calculateRSI(closes1h, 14));
        ema50_1h = calculateEMA(closes1h, 50) || calculateEMA(closes1h, 20) || currentPrice;
    }

    const isBull1H = (currentPrice >= ema50_1h * 0.996 && rsi1h >= 46);
    const isBear1H = (currentPrice <= ema50_1h * 1.004 && rsi1h <= 54);
    const trendText = isBull1H ? "🟢 Yükseliş / EMA50 Üzeri" : isBear1H ? "🔴 Düşüş Eğilimi / EMA50 Altı" : "⚪ Yatay / Kararsız";

    const candleData = analyze4HCandles(klines4h);
    const crossText = stoch15m.bullCross ? "🟢 Yukarı Kesişim" : stoch15m.bearCross ? "🔴 Aşağı Kesişim" : "⏳ Kesişim Bekleniyor";

    let openTradeNote = "";
    if (activeTrades.has(symbol)) {
        const t = activeTrades.get(symbol);
        const pnlPct = tradePnlPct(t, currentPrice);
        const sign = pnlPct >= 0 ? "+" : "";
        openTradeNote = `\n📂 <b>Açık İşlem Durumu:</b> ${t.side} | Giriş: $${formatPrice(t.entry, t.entry)} | PNL: <b>${sign}%${pnlPct.toFixed(2)}</b> (Marjin: $${Number(t.margin).toFixed(2)})\n`;
    }

    const reportMsg = `👋 <b>Merhaba Uşak. Şansınız bilginiz daim olsun.</b>\n\n🔍 <b>ÖZEL COİN ANALİZİ | #${symbol.replace('USDT', '')}</b>${openTradeNote}\n💵 <b>Anlık Fiyat:</b> $${formatPrice(currentPrice, currentPrice)}\n🧭 <b>1H Trend:</b> ${trendText} (RSI: ${rsi1h})\n📐 <b>Trend Gücü (ADX):</b> ${adxData.badge}\n⚡ <b>15M Stoch:</b> %K: ${stoch15m.k} | %D: ${stoch15m.d} (${crossText})\n📊 <b>Hacim:</b> ${volData.badge}\n🐋 <b>Açık Pozisyon (OI):</b> ${oiData.badge}\n🏛️ <b>SMC:</b> ${smc.smcBadge}\n🧲 <b>Likidite:</b> ${sweepData.badge}\n👑 <b>Dominans Akışı:</b> ${domData.badge}\n💸 <b>Funding:</b> ${fundingData.text}\n\n${lsSizeData.text}\n\n${candleData.reportText}\n\n⚠️ <i>"YTD" HEPSİ.</i>`;
    await sendTelegramMessage(reportMsg, replyToId);
}

async function scanExtremes(type, replyToId = null) {
    await sendTelegramMessage(`🔍 <b>${type === 'DIP' ? 'Stoch Dip (%K <= 35)' : 'Stoch Tepe (%K >= 65)'} Pariteler Taranıyor...</b>`, replyToId);
    const valid = [];
    for (const sym of TARGET_COINS.slice(0, 45)) {
        try {
            const k15 = await fetchUniversalKlines(sym, "15", 50, true);
            await sleep(15);
            if (!k15 || k15.length < 30) continue;
            const closes = k15.map(k => parseFloat(k[4]));
            const stoch = calculateStochRSI(closes);
            const cur = closes[closes.length - 1];
            if (type === 'DIP' && stoch.k <= 35) valid.push({ sym: sym.replace('USDT', ''), k: stoch.k, d: stoch.d, price: cur });
            else if (type === 'TEPE' && stoch.k >= 65) valid.push({ sym: sym.replace('USDT', ''), k: stoch.k, d: stoch.d, price: cur });
        } catch (e) {}
    }
    valid.sort((a, b) => type === 'DIP' ? a.k - b.k : b.k - a.k);
    if (valid.length === 0) return sendTelegramMessage(`ℹ️ Uygun parite bulunamadı.`, replyToId);

    let text = `🎯 <b>${type === 'DIP' ? '🟢 DİPTEKİ PARİTELER' : '🔴 TEPEDEKİ PARİTELER'}</b>\n\n`;
    for (const r of valid.slice(0, 8)) {
        text += `• <b>#${r.sym}:</b> %K:${r.k} / %D:${r.d} | $${formatPrice(r.price, r.price)}\n`;
    }
    await sendTelegramMessage(text, replyToId);
}

function sendTelegramDocument(filename, content, caption, replyToId = null) {
    return new Promise((resolve) => {
        const boundary = '----scalppro' + Date.now();
        const field = (n, v) => `--${boundary}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}\r\n`;
        let head = field('chat_id', CHAT_ID);
        if (caption) head += field('caption', caption);
        if (replyToId) head += field('reply_to_message_id', replyToId);
        head += `--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="${filename}"\r\nContent-Type: application/json\r\n\r\n`;
        const body = Buffer.concat([Buffer.from(head, 'utf8'), Buffer.from(content, 'utf8'), Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')]);
        const req = https.request({
            hostname: 'api.telegram.org', port: 443, path: `/bot${TELEGRAM_TOKEN}/sendDocument`, method: 'POST',
            headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': body.length },
            timeout: 20000
        }, (res) => {
            let data = '';
            res.on('data', c => data += c);
            res.on('end', () => { try { const j = JSON.parse(data); resolve(j && j.ok ? j.result : null); } catch (e) { resolve(null); } });
        });
        req.on('timeout', () => { req.destroy(); resolve(false); });
        req.on('error', () => resolve(false));
        req.write(body);
        req.end();
    });
}

async function restoreSignalLogFromFileId(fileId) {
    try {
        if (!fileId) return 0;
        const info = await fetchJSON(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`, {}, 8000);
        if (!info || !info.ok || !info.result || !info.result.file_path) return 0;
        const arr = await fetchJSON(`https://api.telegram.org/file/bot${TELEGRAM_TOKEN}/${info.result.file_path}`, {}, 20000);
        return mergeSignalLog(arr);
    } catch (e) {
        return 0;
    }
}

async function restoreSignalLogFromDocument(message) {
    const doc = message.document;
    if (!doc || (doc.file_size || 0) > 5 * 1024 * 1024) {
        return sendTelegramMessage(`⚠️ Dosya okunamadı veya çok büyük.`, message.message_id);
    }
    const before = signalLog.length;
    const added = await restoreSignalLogFromFileId(doc.file_id);
    if (signalLog.length === before && added === 0) {
        return sendTelegramMessage(`ℹ️ Yeni kayıt eklenmedi (dosya boş, bozuk ya da kayıtlar zaten yüklü). Toplam: ${signalLog.length}`, message.message_id);
    }
    return sendTelegramMessage(`✅ <b>Sinyal kaydı yüklendi:</b> ${added} yeni kayıt eklendi (toplam ${signalLog.length}).`, message.message_id);
}

// Sinyal kaydını Telegram'a yedekler; dosya kimliği bulut hafızaya yazılır, deploy sonrası otomatik geri yüklenir
async function backupSignalLogToTelegram(caption) {
    if (signalLog.length === 0) return;
    const res = await sendTelegramDocument('sinyal_log_yedek.json', JSON.stringify(signalLog), caption);
    if (res && res.document && res.document.file_id) {
        logBackupFileId = res.document.file_id;
        saveLocalFileOnly();
        await syncStateToTelegramCloud();
    }
}

let lastLogBackupAt = Date.now();
let lastLogBackupSig = '';
async function autoBackupSignalLog() {
    if (signalLog.length === 0) return;
    if (Date.now() - lastLogBackupAt < 6 * 60 * 60 * 1000) return;
    const sig = `${signalLog.length}:${signalLog.filter(r => r.closed || r.sDone).length}`;
    if (sig === lastLogBackupSig) return;
    lastLogBackupSig = sig;
    lastLogBackupAt = Date.now();
    await backupSignalLogToTelegram(`💾 Otomatik sinyal kaydı yedeği (${signalLog.length} kayıt)`);
}

async function sendSignalLogFile(replyToId = null) {
    if (signalLog.length === 0) {
        return sendTelegramMessage(`📝 Kayıtlı sinyal yok. Yeni sinyaller geldikçe burada birikir.`, replyToId);
    }
    const closed = signalLog.filter(r => r.closed).length;
    await sendTelegramDocument('sinyal_log.json', JSON.stringify(signalLog), `📝 Sinyal kaydı: ${signalLog.length} sinyal (${closed} sonuçlanmış)`, replyToId);
}

async function sendFilterReport(replyToId = null) {
    const closed = signalLog.filter(r => r.closed);
    if (closed.length < 1) {
        return sendTelegramMessage(`🔬 <b>FİLTRE ANALİZİ</b>\n\nHenüz sonuçlanmış kayıtlı sinyal yok.\nKayıtlı: ${signalLog.length} | Açık: ${signalLog.filter(r => !r.closed && !r.blocked && (Date.now() - r.t) < 7 * 60 * 60 * 1000).length}`, replyToId);
    }
    const cls = (r) => {
        const ev = r.ev || [];
        if (ev.includes('TP1') || ev.includes('MANUAL_WIN')) return 'W';
        if (ev.includes('STOP') || ev.includes('MANUAL_LOSS')) return 'L';
        return 'N';
    };
    const sum = (arr) => {
        let w = 0, l = 0, pnl = 0, rs = 0, nr = 0;
        for (const r of arr) {
            const c = cls(r);
            if (c === 'W') w++; else if (c === 'L') l++;
            pnl += r.pnl || 0;
            if (r.risk > 0) { rs += (r.pnl || 0) / r.risk; nr++; }
        }
        const dec = w + l;
        return { n: arr.length, wr: dec ? (w / dec) * 100 : null, avg: arr.length ? pnl / arr.length : 0, pnl, avgR: nr ? rs / nr : null };
    };
    const fmt = (st) => st.n === 0 ? 'veri yok' : `${st.n} işlem | %${st.wr === null ? '-' : st.wr.toFixed(0)} win | ort ${st.avg >= 0 ? '+' : ''}$${st.avg.toFixed(2)}${st.avgR === null ? '' : ` (${st.avgR >= 0 ? '+' : ''}${st.avgR.toFixed(2)}R)`}`;

    const all = sum(closed);
    let msg = `🔬 <b>FİLTRE ANALİZİ</b> <i>(maliyet dahil, net)</i>\n\n📊 <b>Genel:</b> ${fmt(all)}\n💵 <b>Toplam net:</b> ${all.pnl >= 0 ? '+' : ''}$${all.pnl.toFixed(2)}\n`;
    if (closed.length < 30) msg += `\n⚠️ <i>Örnek az (${closed.length}/30). Sonuçlar henüz güvenilir değil, en az 30-50 işlem bekleyin.</i>\n`;

    const flags = [
        ['sweep', '🧲 Likidite Avı'], ['smc', '🏛️ SMC (OB/FVG)'], ['spike', '🔥 Hacim Patlaması'],
        ['strong', '📐 Güçlü Trend'], ['chop', '⚠️ Yatay (ADX &lt;19)'], ['oi', '🐋 OI Girişi'],
        ['rs', '💪 Rölatif Güç'], ['dom', '👑 Dominans Desteği'], ['fast', '⚡ Hızlı Mod']
    ];
    msg += `\n<b>Filtre bazında:</b>\n`;
    for (const [k, label] of flags) {
        msg += `${label}\n  Var: ${fmt(sum(closed.filter(r => r[k] === 1)))}\n  Yok: ${fmt(sum(closed.filter(r => r[k] !== 1)))}\n`;
    }

    msg += `\n<b>Kalite yıldızı:</b>\n`;
    for (const tier of [3, 4, 5]) msg += `${STARS[tier]}: ${fmt(sum(closed.filter(r => r.tier === tier)))}\n`;

    msg += `\n<b>Yön:</b>\n🟢 Long: ${fmt(sum(closed.filter(r => r.side === 'LONG')))}\n🔴 Short: ${fmt(sum(closed.filter(r => r.side === 'SHORT')))}\n`;

    msg += `\n<b>Profil:</b>\n`;
    for (const g of ['MAJOR', 'MEME', 'VOLATILE_ALT']) msg += `${g}: ${fmt(sum(closed.filter(r => r.grp === g)))}\n`;

    const reasons = [['VOL', `hacim ≥ ${MAX_VOLUME_RATIO}x`], ['MEME', 'MEME grubu']];
    msg += `\n🚫 <b>Engellenen sinyaller, sanal takip:</b>\n`;
    if (!signalLog.some(r => r.blocked)) {
        msg += `Henüz engellenen sinyal yok.\n`;
    } else {
        for (const [code, label] of reasons) {
            const sh = signalLog.filter(r => r.blocked === code);
            if (sh.length === 0) continue;
            const shDone = sh.filter(r => r.sDone);
            let w = 0, l = 0, sumR = 0;
            for (const r of shDone) {
                const win = (r.sStage >= 1) || (r.sResult === 'TIMEOUT' && (r.sR || 0) >= 0);
                if (win) w++; else l++;
                sumR += r.sR || 0;
            }
            const slots = new Set(shDone.map(r => Math.floor(r.t / 900000))).size;
            msg += `• <b>${label}:</b> toplam ${sh.length} | sonuçlanan ${shDone.length} (${slots} farklı mum; ${w} kâra geçti, ${l} stop)` + (shDone.length ? ` | ort ${sumR / shDone.length >= 0 ? '+' : ''}${(sumR / shDone.length).toFixed(2)}R` : '') + `\n`;
        }
        msg += `<i>Bunlar gerçek açılmadı. Engel doğruysa buradaki sonuç gerçek işlemlerden kötü olmalı.</i>\n`;
    }

    // Erken başabaş koruması: korumalı gerçek sonuç ile korumasız sanal sonuç karşılaştırması
    const gh = signalLog.filter(r => r.ghost);
    const ghDone = gh.filter(r => r.ghost.done && r.closed && r.risk > 0);
    msg += `\n🛡️ <b>Erken başabaş koruması:</b>\n`;
    if (gh.length === 0) {
        msg += `Henüz koruma tetiklenmedi (veri bekleniyor).\n`;
    } else if (ghDone.length === 0) {
        msg += `${gh.length} işlemde tetiklendi, sonuçlar bekleniyor.\n`;
    } else {
        const realR = ghDone.reduce((x, r) => x + r.pnl / r.risk, 0) / ghDone.length;
        const ghostR = ghDone.reduce((x, r) => x + r.ghost.R, 0) / ghDone.length;
        const diff = realR - ghostR;
        msg += `${ghDone.length} işlem karşılaştırıldı (${gh.length - ghDone.length} bekliyor)\n`;
        msg += `Korumalı (gerçek): ort ${realR >= 0 ? '+' : ''}${realR.toFixed(2)}R | Korumasız (sanal): ort ${ghostR >= 0 ? '+' : ''}${ghostR.toFixed(2)}R\n`;
        msg += diff >= 0 ? `✅ Koruma işlem başına yaklaşık +${diff.toFixed(2)}R kazandırıyor.\n` : `⚠️ Koruma işlem başına yaklaşık ${diff.toFixed(2)}R kaybettiriyor.\n`;
        if (ghDone.length < 20) msg += `<i>Örnek az (${ghDone.length}/20), henüz karar vermeyin.</i>\n`;
    }

    msg += `\n💡 <i>Bir filtrede "Var" ile "Yok" arasında belirgin fark yoksa o filtre değer katmıyor demektir.</i>`;
    await sendTelegramMessage(msg, replyToId);
}

async function handleSingleTelegramCommand(message) {
    const rawTxt = (message.text || "").trim();
    const normTxt = normalizeCommandText(rawTxt);
    const msgId = message.message_id;

    if (normTxt === 'acik' || normTxt === '/acik') return sendOpenTradesReport(msgId);
    if (normTxt === 'kasa' || normTxt === '/kasa') return sendWalletReport(msgId);
    if (normTxt === 'dominans' || normTxt === '/dominans' || normTxt === 'dom' || normTxt === '/dom') return sendDominanceReport(msgId);
    if (normTxt === 'karantina' || normTxt === '/karantina') return sendQuarantineReport(msgId);
    if (normTxt === 'karne' || normTxt === '/karne') return sendCoinPerformanceReport(msgId);
    if (normTxt === 'filtre' || normTxt === '/filtre') return sendFilterReport(msgId);
    if (normTxt === 'log' || normTxt === '/log') return sendSignalLogFile(msgId);
    if ((normTxt === 'logyukle' || normTxt === '/logyukle') && message.reply_to_message && message.reply_to_message.document) {
        return restoreSignalLogFromDocument({ document: message.reply_to_message.document, message_id: msgId });
    }
    if (normTxt === 'dip' || normTxt === '/dip') return scanExtremes('DIP', msgId);
    if (normTxt === 'tepe' || normTxt === '/tepe') return scanExtremes('TEPE', msgId);

    if (normTxt.startsWith('/kalkan') || normTxt.startsWith('kalkan')) {
        const parts = rawTxt.trim().split(/\s+/);
        const n1 = parseInt(parts[1], 10);
        const n2 = parseInt(parts[2], 10);
        const okText = () => `🛡️ <b>RİSK KALKANI LİMİTLERİ GÜNCELLENDİ!</b>\n\n• <b>Toplam Maksimum Açık İşlem:</b> ${maxTotalActiveTrades} adet\n• <b>Tek Yön (Long/Short) Limiti:</b> ${maxSameSideTrades} adet\n☁️ <i>Yeni limitler bulut hafızaya kaydedildi.</i>`;

        if (!isNaN(n1) && !isNaN(n2) && n1 > 0 && n2 > 0) {
            maxSameSideTrades = Math.min(n1, n2);
            maxTotalActiveTrades = Math.max(n1, n2);
            saveWalletState();
            return sendTelegramMessage(okText(), msgId);
        } else if (!isNaN(n1) && n1 > 0) {
            maxTotalActiveTrades = n1;
            maxSameSideTrades = Math.max(1, Math.ceil(n1 * 0.65));
            saveWalletState();
            return sendTelegramMessage(okText(), msgId);
        } else {
            return sendTelegramMessage(`🛡️ <b>AKTİF KALKAN LİMİTLERİ</b>\n\n• <b>Toplam Maksimum İşlem:</b> ${maxTotalActiveTrades}\n• <b>Tek Yön Limiti:</b> ${maxSameSideTrades}\n\n💡 <i>Değiştirmek için: <b>/kalkan 8 12</b> veya <b>/kalkan 10 15</b> yazabilirsiniz.</i>`, msgId);
        }
    }

    if (normTxt === 'yedek' || normTxt === '/yedek') {
        await syncStateToTelegramCloud();
        const code = encodeCloudState();
        return sendTelegramMessage(`☁️ <b>BULUT YEDEK GÜNCELLENDİ!</b>\nSabitlenmiş mesaja otomatik kaydedildi.\n\nManuel Yedek Kodu:\n<code>/yukle ${code}</code>`, msgId, true);
    }

    if (normTxt.startsWith('/yukle ') || normTxt.startsWith('yukle ')) {
        const base64Part = rawTxt.split(/\s+/)[1];
        const parsed = base64Part ? parseCloudCode(base64Part) : null;
        if (parsed) {
            applyCloudObject(parsed);
            scheduleCloudBackup();
            return sendTelegramMessage(`✅ <b>YEDEK BAŞARIYLA GERİ YÜKLENDİ!</b>\nAçık İşlem: ${activeTrades.size} | Güncel Kasa: $${calculateCurrentBalance().toFixed(2)}`, msgId);
        }
        return sendTelegramMessage(`⚠️ Geçersiz yedek kodu.`, msgId);
    }

    if (normTxt.startsWith('/bakiye') || normTxt.startsWith('bakiye') || normTxt.startsWith('/kasaguncelle')) {
        const parts = rawTxt.split(/\s+/);
        const val = parseFloat(parts[1]);
        if (!isNaN(val) && val > 0) {
            resetPermanentWallet(val);
            return sendTelegramMessage(`💰 <b>KASA BAKİYESİ BAŞARIYLA GÜNCELLENDİ!</b>\n\nSimüle kasa bütçesi <b>$${val.toFixed(2)}</b> olarak ayarlandı ve buluta kaydedildi.\n⏱ <b>${getTurkishTimeString()}</b>`, msgId);
        }
        return sendTelegramMessage(`⚠️ Lütfen geçerli bir tutar yazın. Örnek: <b>/bakiye 1000</b>`, msgId);
    }

    if (normTxt.startsWith('/kapat') || normTxt.startsWith('kapat ')) {
        const arg = rawTxt.split(/\s+/)[1];
        return closeManualTradeCommand(arg, msgId);
    }

    if (normTxt === 'sifirla' || normTxt === '/sifirla') {
        resetPermanentWallet(1000);
        return sendTelegramMessage(`🔄 <b>SİMÜLE KASA $1000 OLARAK SIFIRLANDI!</b>\nGeçmiş istatistikler temizlendi.\n⏱ <b>${getTurkishTimeString()}</b>`, msgId);
    }

    if (normTxt === 'yardim' || normTxt === '/yardim' || normTxt === 'komutlar' || normTxt === '/komutlar') {
        return sendTelegramMessage(`🤖 <b>KOMUT LİSTESİ:</b>\n\n• <b>/acik</b> : Açık işlemleri anında listeler.\n• <b>/dominans</b> : Canlı BTC.D, ETH.D ve Altcoin Para Akışı raporunu gösterir.\n• <b>/kalkan 8 12</b> : Tek yön ve toplam açık işlem sınırını günceller.\n• <b>/kapat coin</b> : İşlemi kapatır ve kasaya ekler (Örn: <code>/kapat gmx</code> veya <code>/kapat hepsi</code>).\n• <b>/bakiye 1000</b> : Kasayı istediğiniz tutara günceller.\n• <b>/kasa</b> : Bileşik kasa raporunu ve yeni marjin oranlarını gösterir.\n• <b>/yedek</b> : Açık işlemleri ve kasayı buluta yedekler.\n• <b>/karne</b> : Coin performans karnesini gösterir.\n• <b>/karantina</b> : Cezalı coinleri gösterir.\n• <b>/sifirla</b> : Kasayı $1000 yapar.\n• <b>/dip /tepe</b> : Taramalar.\n• <b>/filtre</b> : Hangi filtre kazandırıyor raporu.\n• <b>/log</b> : Sinyal kaydını dosya olarak gönderir.\n• Adı <b>sinyal_log</b> ile başlayan .json dosyasını gruba atmanız yeterli, kayıt otomatik geri yüklenir.\n• <b>/analiz coin</b> veya sadece coin adı: Özel analiz.`, msgId);
    }

    let targetCoin = null;
    if (normTxt.startsWith('/analiz')) targetCoin = rawTxt.split(/\s+/)[1];
    else if (rawTxt.length >= 2 && rawTxt.length <= 12 && !rawTxt.includes(' ') && !rawTxt.startsWith('/') && /^[A-Za-z0-9]+$/.test(rawTxt)) targetCoin = rawTxt;

    if (targetCoin) return analyzeSpecificCoin(targetCoin, msgId);
}

async function initTelegramOffset() {
    try {
        const res = await fetchJSON(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/getUpdates?offset=-1&timeout=1`, {}, 5000);
        if (res && res.ok && Array.isArray(res.result) && res.result.length > 0) {
            lastUpdateId = res.result[res.result.length - 1].update_id;
        }
    } catch (e) {}
}

async function pollTelegramUpdates() {
    try {
        const res = await fetchJSON(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/getUpdates?offset=${lastUpdateId + 1}&timeout=4`, {}, 7000);
        if (res && res.ok && Array.isArray(res.result)) {
            for (const upd of res.result) {
                lastUpdateId = upd.update_id;
                const message = upd.message || upd.channel_post;
                if (!message) continue;
                // Güvenlik: sadece kendi grubunuzdan gelen komutlar işlenir
                if (!message.chat || String(message.chat.id) !== CHAT_ID) continue;
                const docName = (message.document && message.document.file_name) || '';
                if (message.document && (/^sinyal_log.*\.json$/i.test(docName) || normalizeCommandText(message.caption || '').replace('/', '').startsWith('logyukle'))) {
                    restoreSignalLogFromDocument(message).catch(() => {});
                    continue;
                }
                if (!message.text) continue;
                handleSingleTelegramCommand(message).catch(() => {});
            }
        }
    } catch (e) {}
}

// ==========================================
// 7. AÇIK İŞLEM TAKİBİ (AYRI DÖNGÜ, TOPLU FİYAT)
// ==========================================
// Muhasebe modeli: TP1'de pozisyonun %50'si kapanır, kalan %50 TP2'ye / girişe stop / iz süren stopa kadar taşınır.
//   TP1            -> marjin x kaldıraç x TP1% x 0.5
//   TP2            -> marjin x kaldıraç x TP2% x 0.5
//   İz süren stop  -> kalan yarı TP1 seviyesinden kapanır (+0.5 x TP1%)
//   Girişten stop  -> kalan yarı 0 (başabaş)
//   TP1 öncesi stop-> tam zarar
async function checkActiveTrades(symbol, price, btc) {
    const trade = activeTrades.get(symbol);
    if (!trade) return;

    trade.lastPrice = price;
    updateLogExtremes(symbol, tradePnlPct(trade, price));
    if (Date.now() - trade.time < 15000) return;

    const F = TP1_CLOSE_FRACTION;
    const cleanSymbol = symbol.replace('USDT', '');
    const nowTime = getTurkishTimeString();
    const pct = (p) => tradePnlPct(trade, p);
    // Net etki = brüt kâr/zarar - komisyon/kayma (kapanan pozisyon payı kadar)
    const dollars = (p, frac, isStop = false) => trade.margin * trade.leverage * frac * ((p / 100) - ROUND_TRIP_COST - (isStop ? STOP_EXTRA_SLIPPAGE : 0));

    const curPct = pct(price);
    const tp1Pct = pct(trade.tp1);
    const tp2Pct = pct(trade.tp2);
    const slPct = pct(trade.sl);

    // --- Erken başabaş (risk-free) koruması
    if (!trade.tp1Hit && !trade.shockProtected && curPct < tp1Pct) {
        const btcAdverse = trade.side === 'LONG' ? (btc.btcTrend === 'DUMP' || btc.shockDump) : (btc.btcTrend === 'PUMP' || btc.shockPump);
        if ((tp1Pct > 0 && curPct >= tp1Pct * 0.70) || (curPct >= 0.50 && btcAdverse)) {
            trade.shockProtected = true;
            trade.sl = trade.entry;
            startGhost(symbol);
            saveWalletState();
            await sendTelegramMessage(`⚡🛡️ <b>ERKEN BAŞABAŞ (RİSK-FREE) KORUMASI | #${cleanSymbol}/USDT</b>\nFiyat hedefe yaklaştı (+%${curPct.toFixed(2)}), stop giriş seviyesine ($${formatPrice(trade.entry, trade.entry)}) çekildi!`);
            return;
        }
    }

    // --- TP2
    if (curPct >= tp2Pct) {
        const prevBal = calculateCurrentBalance();
        const wasTp1Hit = trade.tp1Hit;
        activeTrades.delete(symbol);
        if (!wasTp1Hit) {
            recordTradeEvent('TP1', symbol, dollars(tp1Pct, F));
            handleTradeResult(symbol, 'TP');
        }
        const dollarImpact = dollars(tp2Pct, 1 - F);
        recordTradeEvent('TP2', symbol, dollarImpact);
        const newBal = calculateCurrentBalance();

        await sendTelegramMessage(`👋 <b>Merhaba Uşak. Şansınız bilginiz daim olsun.</b>\n\n✅✅ <b>TP2 TAMAMLANDI! | #${cleanSymbol}/USDT</b>\n🚀 <b>Kalan Kısımdan Kazanım:</b> +$${dollarImpact.toFixed(2)} (Hedef: +%${tp2Pct.toFixed(2)})\n💼 <b>Kasa Hareketi:</b> $${prevBal.toFixed(2)} ➔ <b>$${newBal.toFixed(2)}</b>\n\n${getStatsText()}\n⏱ <b>${nowTime}</b>`);
        return;
    }

    // --- TP1
    if (!trade.tp1Hit && curPct >= tp1Pct) {
        trade.tp1Hit = true;
        trade.tp1HitTime = Date.now();
        trade.sl = trade.entry;
        const prevBal = calculateCurrentBalance();
        const dollarImpact = dollars(tp1Pct, F);
        recordTradeEvent('TP1', symbol, dollarImpact);
        handleTradeResult(symbol, 'TP');
        const newBal = calculateCurrentBalance();

        await sendTelegramMessage(`👋 <b>Merhaba Uşak. Şansınız bilginiz daim olsun.</b>\n\n✅ <b>TP1 ALINDI! | #${cleanSymbol}/USDT</b>\n💰 <b>Kazanılan (pozisyonun %${F * 100}'si):</b> +%${tp1Pct.toFixed(2)} (<b>+$${dollarImpact.toFixed(2)}</b> | Marjin: $${Number(trade.margin).toFixed(2)})\n💼 <b>Kasa Hareketi:</b> $${prevBal.toFixed(2)} ➔ <b>$${newBal.toFixed(2)}</b>\n🛡️ Stop girişe çekildi (Risk-Free). Kalan yarı TP2 için devam ediyor!\n\n${getStatsText()}\n⏱ <b>${nowTime}</b>`);
        return;
    }

    // --- İz süren stop (TP1 ile TP2 arasının yarısı)
    if (trade.tp1Hit && !trade.trailingHit && curPct >= tp1Pct + ((tp2Pct - tp1Pct) * 0.5)) {
        trade.trailingHit = true;
        trade.sl = trade.tp1;
        saveWalletState();
        await sendTelegramMessage(`🔒 <b>KÂR KİLİTLENDİ (İZ SÜREN) | #${cleanSymbol}/USDT</b>\nStop TP1 seviyesine ($${formatPrice(trade.tp1, trade.entry)}) çekildi.`);
        return;
    }

    // --- Stop
    if (curPct <= slPct) {
        const prevBal = calculateCurrentBalance();
        activeTrades.delete(symbol);

        if (trade.trailingHit) {
            const dollarImpact = dollars(tp1Pct, 1 - F);
            recordTradeEvent('TRAIL_CLOSE', symbol, dollarImpact);
            const newBal = calculateCurrentBalance();
            await sendTelegramMessage(`🔒✅ <b>İZ SÜREN STOP (TP1 SEVİYESİNDE) KAPANDI | #${cleanSymbol}/USDT</b>\nKalan yarı TP1 seviyesinden kapandı (+$${dollarImpact.toFixed(2)}).\n💼 <b>Kasa Hareketi:</b> $${prevBal.toFixed(2)} ➔ <b>$${newBal.toFixed(2)}</b>\n\n${getStatsText()}\n⏱ <b>${nowTime}</b>`);
        } else if (trade.tp1Hit || trade.shockProtected) {
            recordTradeEvent('BREAKEVEN', symbol, dollars(0, trade.tp1Hit ? (1 - F) : 1, true));
            await sendTelegramMessage(`🛡️ <b>GİRİŞTEN KORUNARAK KAPANDI | #${cleanSymbol}/USDT</b> (Sadece komisyon/kayma | Kasa: $${prevBal.toFixed(2)})\n\n${getStatsText()}\n⏱ <b>${nowTime}</b>`);
        } else {
            const dollarImpact = dollars(slPct, 1, true);
            recordTradeEvent('STOP', symbol, dollarImpact);
            handleTradeResult(symbol, 'STOP');
            const newBal = calculateCurrentBalance();
            await sendTelegramMessage(`❌ <b>STOP TETİKLENDİ | #${cleanSymbol}/USDT</b>\nZarar: %${slPct.toFixed(2)} (<b>-$${Math.abs(dollarImpact).toFixed(2)}</b> | Marjin: $${Number(trade.margin).toFixed(2)})\n💼 <b>Kasa Hareketi:</b> $${prevBal.toFixed(2)} ➔ <b>$${newBal.toFixed(2)}</b>\n\n${getStatsText()}\n⏱ <b>${nowTime}</b>`);
        }
        return;
    }

    // --- Zaman aşımı (6 saat)
    if (Date.now() - trade.time > 6 * 60 * 60 * 1000) {
        const prevBal = calculateCurrentBalance();
        settleOpenTrade(symbol, price);
        const newBal = calculateCurrentBalance();
        await sendTelegramMessage(`⌛ <b>ZAMAN AŞIMI (6 SAAT) | #${cleanSymbol}/USDT</b> güncel fiyattan kapatıldı.\n💼 <b>Kasa Hareketi:</b> $${prevBal.toFixed(2)} ➔ <b>$${newBal.toFixed(2)}</b>\n\n${getStatsText()}\n⏱ <b>${nowTime}</b>`);
    }
}

async function monitorLoop() {
    while (true) {
        try {
            const hasShadow = signalLog.some(r => (r.blocked && !r.sDone) || (r.ghost && !r.ghost.done));
            const hasLat = hasPendingLatency();
            if (activeTrades.size > 0 || hasShadow || hasLat) {
                const prices = await refreshAllPrices(3000);
                if (activeTrades.size > 0) {
                    const btc = await getBtcCached(20000);
                    for (const sym of Array.from(activeTrades.keys())) {
                        let price = prices.get(sym);
                        if (!price) price = await fetchLivePrice(sym, null);
                        if (!price) continue;
                        await checkActiveTrades(sym, price, btc);
                    }
                }
                if (hasShadow) { updateShadowTrades(prices); updateGhostTrades(prices); }
                if (hasLat) updateLatencySnapshots(prices);
            }
        } catch (e) {
            console.error('Takip döngüsü hatası:', e && e.message);
        }
        await sleep(4000);
    }
}

function canOpenNewTrade(side) {
    if (activeTrades.size >= maxTotalActiveTrades) return false;
    let sameSideCount = 0;
    for (const t of activeTrades.values()) {
        if (t.side === side) sameSideCount++;
    }
    return sameSideCount < maxSameSideTrades;
}

// ==========================================
// 8. QUANT V6 PRO TARAMA MOTORU
// ==========================================
async function scanMarket() {
    try {
        const session = getActiveSessionName();
        const btc = await getBtcCached(10000);
        if (!btc.safe) return;

        const domData = await checkDominanceCondition(btc.btcTrend);
        let signalSentInThisCycle = false;
        let signalsInThisCycle = 0;
        let scannedCount = 0;
        const slot = Math.floor(Date.now() / (15 * 60 * 1000)); // içinde bulunulan 15 dk dilimi

        for (const symbol of TARGET_COINS) {
            const prof = getCoinProfile(symbol);
            if (activeTrades.has(symbol)) continue;            // açık işlem varsa yeni sinyal aranmaz
            if (prof.quarantineUntil > Date.now()) continue;
            if (signalsInThisCycle >= 2) break;

            // Her coin her 15 dk diliminde bir kez, KAPANMIŞ mumlara göre değerlendirilir
            if (lastEvalSlot.get(symbol) === slot) continue;

            const klines15mRaw = await fetchUniversalKlines(symbol, "15", 56, true);
            await sleep(35);
            if (!klines15mRaw || klines15mRaw.length < 41) continue;

            const lastOpenTime = Number(klines15mRaw[klines15mRaw.length - 1][0]);
            if (Date.now() - lastOpenTime > 31 * 60 * 1000) continue; // bayat veri, tekrar denenecek
            const lastIsForming = Date.now() < lastOpenTime + 15 * 60 * 1000;
            const klines15m = lastIsForming ? klines15mRaw.slice(0, -1) : klines15mRaw; // oluşmakta olan mumu at
            lastEvalSlot.set(symbol, slot);
            scannedCount++;

            const opens15 = klines15m.map(k => parseFloat(k[1]));
            const highs15 = klines15m.map(k => parseFloat(k[2]));
            const lows15 = klines15m.map(k => parseFloat(k[3]));
            const closes15 = klines15m.map(k => parseFloat(k[4]));

            const currentOpen = opens15[opens15.length - 1];
            const currentHigh = highs15[highs15.length - 1];
            const currentLow = lows15[lows15.length - 1];
            const closedClose = closes15[closes15.length - 1];

            const stoch15m = calculateStochRSI(closes15);

            const prevOpen = opens15[opens15.length - 2];
            const prevClose = closes15[closes15.length - 2];
            const bodySize = Math.abs(closedClose - currentOpen);
            const lowerWick = Math.min(currentOpen, closedClose) - currentLow;
            const upperWick = currentHigh - Math.max(currentOpen, closedClose);

            const hasBullReversalCandle = (closedClose > currentOpen && upperWick <= bodySize * 1.8) || (prevClose > prevOpen && closedClose >= prevClose && lowerWick >= upperWick);
            const hasBearReversalCandle = (closedClose < currentOpen && lowerWick <= bodySize * 1.8) || (prevClose < prevOpen && closedClose <= prevClose && upperWick >= lowerWick);

            const isPotentialLong = (stoch15m.k <= prof.stochLong && stoch15m.bullCross && hasBullReversalCandle && btc.btcTrend !== "DUMP");
            const isPotentialShort = (stoch15m.k >= prof.stochShort && stoch15m.bearCross && hasBearReversalCandle && btc.btcTrend !== "PUMP");

            if (!isPotentialLong && !isPotentialShort) continue;

            // Giriş fiyatı: sinyal kapanmış mumdan gelir, giriş canlı fiyattan yapılır
            let currentPrice = closedClose;
            try {
                const lp = (await refreshAllPrices(3000)).get(symbol);
                if (lp > 0) currentPrice = lp;
            } catch (e) {}
            if (Math.abs(currentPrice - closedClose) / closedClose > 0.005) continue; // fiyat sinyalden %0.5'ten fazla uzaklaştı, kovalama

            const volData = analyze15MVolume(klines15m);
            if (!volData.isAlive) continue;

            const adxData = calculateADX(highs15, lows15, closes15);
            const smc = detectSmartMoneyStructure(klines15m);
            const sweepData = detectLiquiditySweep(klines15m);

            const isAltcoin = symbol !== "BTCUSDT" && symbol !== "ETHUSDT";
            if (isAltcoin && isPotentialLong && domData.blockAltLongs) {
                const hasAPlusReversal = sweepData.bullSweep && (smc.hasOB || smc.hasFVG) && volData.isSpike;
                if (!hasAPlusReversal) continue;
            }

            if (adxData.isChoppy) {
                const hasInstitutionalSetup = (isPotentialLong && sweepData.bullSweep) || (isPotentialShort && sweepData.bearSweep) || ((smc.hasOB || smc.hasFVG) && volData.isSpike);
                if (!hasInstitutionalSetup) continue;
            }

            const desiredSide = isPotentialLong ? 'LONG' : 'SHORT';
            if (!canOpenNewTrade(desiredSide)) continue;

            const lastAlertTime = alertedCoins.get(symbol) || 0;
            if (Date.now() - lastAlertTime < 60 * 60 * 1000) continue;

            const klines1h = await fetchUniversalKlines(symbol, "60", 55, true);
            const klines4h = await fetchUniversalKlines(symbol, "240", 55, true);
            if (!klines1h || klines1h.length < 25) continue;

            const closes1h = klines1h.map(k => parseFloat(k[4]));
            const rsi1h = Math.round(calculateRSI(closes1h, 14));
            const ema50_1h = calculateEMA(closes1h, 50) || calculateEMA(closes1h, 20);
            const currentPrice1h = closes1h[closes1h.length - 1];
            const mom1h = analyze1HMomentum(klines1h);

            const rsDiff = mom1h.curChange - btc.change1h;
            const rsStrong = (isPotentialLong && rsDiff >= 0.15) || (isPotentialShort && rsDiff <= -0.15);
            const rsBadge = isPotentialLong
                ? (rsDiff >= 0 ? `💪 BTC'den Güçlü (+%${rsDiff.toFixed(2)})` : `⚪ Nötr Korelasyon (%${rsDiff.toFixed(2)})`)
                : (rsDiff <= 0 ? `📉 BTC'den Zayıf (%${rsDiff.toFixed(2)})` : `⚪ Nötr Korelasyon (+%${rsDiff.toFixed(2)})`);

            if ((isPotentialLong && rsDiff < -0.85 && !sweepData.bullSweep) || (isPotentialShort && rsDiff > 0.85 && !sweepData.bearSweep)) continue;

            const canLong1H = ((currentPrice1h >= ema50_1h * 0.996 && rsi1h >= 46 && rsi1h <= 72) || (sweepData.bullSweep && rsi1h >= 42)) && !mom1h.isWaterfall;
            const canShort1H = ((currentPrice1h <= ema50_1h * 1.004 && rsi1h <= 54 && rsi1h >= 28) || (sweepData.bearSweep && rsi1h <= 58)) && !mom1h.isRocket;

            let candleData = { reportText: "⚠️ 4H Verisi Alınamadı", netGain: 0, lastCandleChange: 0, isBearDominance: false, isBullDominance: false, isRanging: true };
            if (klines4h && klines4h.length >= 20) candleData = analyze4HCandles(klines4h);

            if (isPotentialLong && (!canLong1H || candleData.isBearDominance || candleData.lastCandleChange <= -1.10)) continue;
            if (isPotentialShort && (!canShort1H || candleData.isBullDominance || candleData.lastCandleChange >= 1.10)) continue;

            const [lsSizeData, fundingData, oiData] = await Promise.all([
                fetchLongShortSizeData(symbol, currentPrice),
                fetchFundingRate(symbol),
                fetchOpenInterestData(symbol)
            ]);

            if ((isPotentialLong && fundingData.blockLong) || (isPotentialShort && fundingData.blockShort)) continue;

            const lsOk = isPotentialLong ? lsSizeData.longPct < prof.maxLsRatio : lsSizeData.shortPct < prof.maxLsRatio;
            if (!lsOk) continue;

            const atr15 = calculateATR(highs15, lows15, closes15, 14);
            const cleanSymbol = symbol.replace('USDT', '');

            const isFastRiskFreeMode = adxData.adx < 24 || candleData.isRanging;
            const tp1Mult = isFastRiskFreeMode ? 0.85 : (adxData.isStrongTrend ? 1.05 : 0.95);
            const tp2Mult = isFastRiskFreeMode ? 1.90 : (adxData.isStrongTrend ? 2.40 : 2.10);

            const rawAtrDist = atr15 ? (atr15 * prof.atrMultiplier) : (currentPrice * 0.015);
            const minSafeDist = currentPrice * 0.0110;
            const maxSafeDist = currentPrice * 0.0320;
            const stopDist = Math.min(maxSafeDist, Math.max(minSafeDist, rawAtrDist));

            const dir = isPotentialLong ? 1 : -1;
            const side = isPotentialLong ? "LONG" : "SHORT";
            const rawSl = currentPrice - dir * stopDist;
            const rawTp1 = currentPrice + dir * stopDist * tp1Mult;
            const rawTp2 = currentPrice + dir * stopDist * tp2Mult;
            const tp1Pct = (stopDist * tp1Mult / currentPrice * 100);
            const slPct = (stopDist / currentPrice * 100);
            const tp2Pct = (stopDist * tp2Mult / currentPrice * 100);

            const quality = evaluateSignalQuality(side, stoch15m, volData, lsSizeData, candleData, smc, adxData, sweepData, oiData, rsStrong, domData);
            if (quality.score < 3 && !sweepData.bullSweep && !sweepData.bearSweep && !smc.hasOB) continue;

            const makeRec = (extra) => Object.assign({
                id: `${symbol}_${Date.now()}`, ver: 'v5', t: Date.now(), sym: symbol, side, grp: prof.group,
                tier: quality.qualityTier, score: quality.score,
                entry: currentPrice, slPct: parseFloat(slPct.toFixed(2)), tp1Pct: parseFloat(tp1Pct.toFixed(2)), tp2Pct: parseFloat(tp2Pct.toFixed(2)), fast: isFastRiskFreeMode ? 1 : 0,
                adx: adxData.adx, strong: adxData.isStrongTrend ? 1 : 0, chop: adxData.isChoppy ? 1 : 0,
                vol: parseFloat(volData.ratio.toFixed(2)), spike: volData.isSpike ? 1 : 0,
                smc: (smc.hasOB || smc.hasFVG) ? 1 : 0, ob: smc.hasOB ? 1 : 0, fvg: smc.hasFVG ? 1 : 0,
                sweep: (isPotentialLong ? sweepData.bullSweep : sweepData.bearSweep) ? 1 : 0,
                oi: oiData.isInflow ? 1 : 0, oiChg: parseFloat(oiData.changePct.toFixed(2)),
                rs: rsStrong ? 1 : 0, rsDiff: parseFloat(rsDiff.toFixed(2)),
                dom: ((isPotentialLong && domData.boostAltLongs) || (!isPotentialLong && domData.boostAltShorts)) ? 1 : 0, domReg: domData.regime,
                ls: isPotentialLong ? lsSizeData.longPct : lsSizeData.shortPct, k: stoch15m.k,
                fr: parseFloat(fundingData.ratePct.toFixed(4)), btc: btc.btcTrend, lev: 0,
                pnl: 0, ev: [], closed: false, mae: 0, mfe: 0
            }, extra);

            // Aşırı hacim filtresi: sinyal açılmaz, sonucu sanal olarak takip edilir (/filtre raporunda görünür)
            if (volData.ratio >= MAX_VOLUME_RATIO) {
                registerShadowSignal(makeRec({ blocked: 'VOL' }));
                continue;
            }

            // MEME grubu: gerçek açılmaz, sanal takip
            if (BLOCK_MEME && prof.group === 'MEME') {
                registerShadowSignal(makeRec({ blocked: 'MEME' }));
                continue;
            }

            const liveWalletBalance = calculateCurrentBalance();
            if (liveWalletBalance < 10) continue; // kasa tükendi

            let leverage = 9;
            let marginPct = 5;
            if (FLAT_SIZING) { leverage = FLAT_LEVERAGE; marginPct = FLAT_MARGIN_PCT; }
            else if (quality.qualityTier === 5) { leverage = 14; marginPct = 10; }
            else if (quality.qualityTier === 4) { leverage = 12; marginPct = 7.5; }

            const margin = parseFloat(((liveWalletBalance * marginPct) / 100).toFixed(2));
            if (getCommittedMargin() + margin > liveWalletBalance * MAX_MARGIN_UTILIZATION) continue; // toplam marjin sınırı

            const expectedTp1Dollar = (margin * leverage * TP1_CLOSE_FRACTION * ((tp1Pct / 100) - ROUND_TRIP_COST)).toFixed(2);

            activeTrades.set(symbol, {
                side,
                entry: currentPrice,
                lastPrice: currentPrice,
                sl: rawSl,
                tp1: rawTp1,
                tp2: rawTp2,
                tp1Hit: false,
                trailingHit: false,
                shockProtected: false,
                tier: quality.qualityTier,
                stars: quality.stars,
                leverage,
                margin,
                marginPct,
                time: Date.now()
            });
            alertedCoins.set(symbol, Date.now());
            saveWalletState();

            logSignalOpen(makeRec({ lev: leverage, mgn: margin, risk: parseFloat((margin * leverage * slPct / 100).toFixed(2)) }));

            const modeBadge = isFastRiskFreeMode ? `⚡ Hızlı Risk-Free (${tp1Mult}R)` : `🚀 Trend Takip (${tp1Mult}R)`;
            const typeText = isPotentialLong ? "🟢 LONG" : "🔴 SHORT";

            const msg = `👋 <b>Merhaba Uşak. Şansınız bilginiz daim olsun.</b>\n\n${quality.stars} <b>${quality.title}</b>\n\n🪙 <b>Coin:</b> #${cleanSymbol}/USDT\n🎯 <b>Yön:</b> ${typeText}\n💵 <b>Giriş Fiyatı:</b> $${formatPrice(currentPrice, currentPrice)}\n🛑 <b>Doğal ATR Stop (-%${slPct.toFixed(2)}):</b> $${formatPrice(rawSl, currentPrice)}\n\n💼 <b>Güncel Kasa:</b> $${liveWalletBalance.toFixed(2)}\n💵 <b>Bileşik Marjin (Kasanın %${marginPct}'i):</b> <b>$${margin.toFixed(2)}</b>\n⚖️ <b>Dinamik Kaldıraç:</b> <b>${leverage}x</b> (Pozisyon: $${(margin * leverage).toFixed(1)})\n\n🎯 <b>Kademeli Kâr Hedefleri (${modeBadge}):</b>\n• <b>TP1 (+%${tp1Pct.toFixed(2)} | +$${expectedTp1Dollar} | pozisyonun %${TP1_CLOSE_FRACTION * 100}'i):</b> $${formatPrice(rawTp1, currentPrice)}\n• <b>TP2:</b> $${formatPrice(rawTp2, currentPrice)}\n\n⚙️ <b>Kurumsal Onaylar (8 Filtre):</b>\n• Profil: ${prof.category}\n• Dominans Akışı: ${domData.badge}\n• Trend Gücü: ${adxData.badge}\n• Likidite: ${sweepData.badge}\n• Açık Pozisyon (OI): ${oiData.badge}\n• Rölatif Güç: ${rsBadge}\n• 15M Hacim: ${volData.badge}\n• Smart Money (SMC): ${smc.smcBadge}\n\n${lsSizeData.text}\n\n${candleData.reportText}\n\n${getStatsText()}\n\n🔗 <a href="https://www.binance.com/tr/futures/${symbol}">Binance Futures'ta Aç</a>\n\n⚠️ <i>"YTD" HEPSİ.</i>`;
            await sendTelegramMessage(msg);
            signalSentInThisCycle = true;
            signalsInThisCycle++;
        }

        if (!signalSentInThisCycle && (Date.now() - lastStatusReportTime >= 10 * 60 * 1000)) {
            const btcBadge = btc.btcTrend === "DUMP" ? "🔴 BTC Satışta" : btc.btcTrend === "PUMP" ? "🟢 BTC Alımda" : "⚪ Güvenli";
            await sendTelegramMessage(`👋 <b>Merhaba Uşak. Şansınız bilginiz daim olsun.</b>\n\n⏳ <b>[${getTurkishTimeString()}] TARAMA RAPORU</b>\n🌐 Seans: ${session} | Mum Taraması: ${TARGET_COINS.filter(s => lastEvalSlot.get(s) === slot).length}/${TARGET_COINS.length} | Açık: ${activeTrades.size}/${maxTotalActiveTrades}\n⚡ BTC Kalkanı: %${btc.change15m} (${btcBadge})\n👑 Dominans: ${domData.badge}\n☁️ Bulut Hafıza & Akıllı Önbellek: Aktif ✅\n\n${getStatsText()}\n\n⌨️ <i>Komutlar: /acik | /dominans | /kalkan | /kapat | /bakiye <miktar> | /sifirla | /kasa | /karne</i>`);
            lastStatusReportTime = Date.now();
        }
    } catch (err) {
        console.error('Tarama hatası:', err && err.message);
    }
}

// ==========================================
// 9. ANA ÇALIŞTIRICI, KAPANIŞTA YEDEKLEME
// ==========================================
let shuttingDown = false;
async function gracefulShutdown(sig) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${sig} alındı, son yedek alınıyor...`);
    try {
        saveLocalFileOnly();
        flushSignalLog();
        await Promise.race([backupSignalLogToTelegram('💾 Deploy öncesi otomatik sinyal kaydı yedeği').then(() => syncStateToTelegramCloud()), sleep(9000)]);
    } catch (e) {}
    process.exit(0);
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

async function runLoop() {
    if (TOKEN_MISSING) return;
    console.log("🚀 ScalpPro Quant V6 Pro Başlatılıyor...");
    await initTelegramOffset();
    const restored = await restoreFromTelegramCloudOnStartup();
    const logRestored = await restoreSignalLogFromFileId(logBackupFileId);
    if (logRestored > 0) console.log(`📝 Sinyal kaydı yedekten geri yüklendi: ${logRestored} kayıt`);
    const domInit = await checkDominanceCondition();

    if (restored) {
        const curBal = calculateCurrentBalance();
        await sendTelegramMessage(`☁️🔄 <b>QUANT V6 PRO GÜNCELLENDİ!</b>\n\n📂 <b>Korunan Açık İşlem:</b> ${activeTrades.size} / ${maxTotalActiveTrades} adet (Tek Yön: ${maxSameSideTrades})\n💼 <b>Korunan Bileşik Kasa:</b> <b>$${curBal.toFixed(2)}</b>\n👑 <b>Canlı Dominans Filtresi:</b> ${domInit.badge}\n🛡️ <b>Yenilikler:</b> MEME grubu artık gerçek açılmıyor (sanal takipte). Her işlem için 5 dk'lık fiyat yolu kaydediliyor. Erken başabaş korumasında 'koruma olmasaydı' senaryosu sanal olarak izleniyor. Diğer ayarlar aynı.`);
    } else {
        await syncStateToTelegramCloud();
        await sendTelegramMessage(`💎⚡ <b>QUANT V6 PRO: YÜKSEK WIN-RATE & MAKRO DOMİNANS AKTİF!</b>\n\n1️⃣ <b>Erken Başabaş & Hızlı TP1:</b> İşlemler TP1'e %70 yaklaştığında otomatik girişe çekilir.\n2️⃣ <b>Sıkı Trend Kalkanı:</b> 1H EMA50 + RSI ve 4H mum yönü onaylamadan ters işlem açılmaz.\n3️⃣ <b>Esnek Kalkan Limitleri:</b> Toplam <b>${maxTotalActiveTrades}</b> (Tek Yön: <b>${maxSameSideTrades}</b>) açık işlem sınırı aktif.`);
    }

    setInterval(() => { autoBackupSignalLog().catch(() => {}); }, 30 * 60 * 1000);
    (async () => { while (true) { try { await pollTelegramUpdates(); } catch (e) {} await sleep(1200); } })();
    monitorLoop();
    while (true) {
        await scanMarket();
        await sleep(10000);
    }
}

runLoop();
