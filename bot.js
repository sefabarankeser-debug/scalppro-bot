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
let cloudBootStatus = 'unknown';   // ok | none | nocloud | corrupt | error  (açılışta sabitli hafıza mesajının okunma sonucu)
let cloudWritesBlocked = false;    // hafıza okunamadıysa eski kasayı ezmemek için buluta hiçbir şey yazılmaz
let cloudSyncFails = 0;            // üst üste başarısız bulut güncellemesi sayacı
let freshSince = 0;                // örnek hafızasız (sıfırdan) açıldıysa açılış zamanı: geri yüklemede bu andan sonraki işlemler korunur
let lspInitDeferred = false;       // hafıza çözülene kadar kâğıt üstü test başlatılmaz
let trdInitDeferred = false;       // hafıza çözülene kadar trend denemesi başlatılmaz
const CLOUD_RE = /\[CLOUD_STATE:([A-Za-z0-9+/=]+)\]/;
const CLOUD_SECOND_LOOK_MS = 45000;
let logBackupFileId = null;   // Telegram'a yedeklenen son sinyal kaydı dosyası
let lsBackupFileId = null;    // Telegram'a yedeklenen kâğıt üstü test (/ls) kayıt dosyası
let trBackupFileId = null;    // Telegram'a yedeklenen günlük trend denemesi (/trend) kayıt dosyası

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
        lsf: lsBackupFileId,
        trf: trBackupFileId,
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
    if (p.lsf) lsBackupFileId = p.lsf;
    if (p.trf) trBackupFileId = p.trf;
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
            lsBackupFileId,
            trBackupFileId,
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
            if (parsed.lsBackupFileId) lsBackupFileId = parsed.lsBackupFileId;
            if (parsed.trBackupFileId) trBackupFileId = parsed.trBackupFileId;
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

function scheduleCloudBackup(delayMs = 1500) {
    if (cloudSyncTimer) clearTimeout(cloudSyncTimer);
    cloudSyncTimer = setTimeout(() => { syncStateToTelegramCloud(); }, delayMs);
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

// editMessageText yanıtını sınıflar: ok | gone (mesaj gerçekten yok) | transient (ağ, limit, geçici hata)
function classifyCloudEdit(res) {
    if (res && res.ok) return 'ok';
    const d = (res && res.description) || '';
    if (/not modified/i.test(d)) return 'ok';
    if (res && res.error_code === 400 && /message to edit not found|message can't be edited|MESSAGE_ID_INVALID/i.test(d)) return 'gone';
    return 'transient';
}

async function waitSyncIdle() {
    for (let i = 0; i < 50 && syncRunning; i++) await sleep(100);
}

function cloudSyncRetry() {
    cloudSyncFails++;
    if (cloudSyncFails <= 8) scheduleCloudBackup(Math.min(60000, 3000 * Math.pow(2, cloudSyncFails - 1)));
}

async function syncStateToTelegramCloud(opts = {}) {
    if (cloudWritesBlocked) return;
    if (syncRunning) {
        if (!opts.final) { syncQueued = true; return; }
        for (let i = 0; i < 50 && syncRunning; i++) await sleep(100);
        if (syncRunning) return;
    }
    syncRunning = true;
    try {
        const code = encodeCloudState();
        if (!code) return;
        const currentBal = calculateCurrentBalance();
        const cloudText = `☁️ <b>[SCALPPRO BULUT HAFIZA SİSTEMİ]</b>\n<i>Bu sabitlenmiş mesaj, bot güncellendiğinde açık işlemlerin ve kasanın silinmemesi için otomatik güncellenir.</i>\n\n💼 <b>Güncel Bileşik Kasa:</b> $${currentBal.toFixed(2)} | 📂 <b>Açık İşlem:</b> ${activeTrades.size}/${maxTotalActiveTrades} (Tek Yön: ${maxSameSideTrades})\n⏱ <b>Son Yedek:</b> ${getTurkishTimeString()}\n\n<pre>[CLOUD_STATE:${code}]</pre>`;

        if (cloudMessageId) {
            let kind = 'transient';
            for (let attempt = 0; attempt < (opts.final ? 2 : 1); attempt++) {
                const editRes = await telegramApiCall('editMessageText', {
                    chat_id: CHAT_ID,
                    message_id: cloudMessageId,
                    text: cloudText,
                    parse_mode: 'HTML'
                });
                kind = classifyCloudEdit(editRes);
                if (kind !== 'transient') break;
                if (attempt === 0 && opts.final) await sleep(1000);
            }
            if (kind === 'ok') { cloudSyncFails = 0; return; }
            if (kind === 'transient') {
                // Geçici hata: yeni mesaj AÇMA (sabitlenen hafızanın yerine başka bir durum geçmesin); biraz sonra yeniden dene
                console.log(`☁️ Bulut hafıza güncellenemedi (geçici hata, deneme ${cloudSyncFails + 1})`);
                if (!opts.final) cloudSyncRetry();
                return;
            }
            console.log('☁️ Hafıza mesajı bulunamadı, yenisi oluşturuluyor');
        }

        const sentMsg = await sendTelegramMessage(cloudText, null, true);
        if (sentMsg && sentMsg.message_id) {
            cloudMessageId = sentMsg.message_id;
            cloudSyncFails = 0;
            saveLocalFileOnly();
            await telegramApiCall('pinChatMessage', {
                chat_id: CHAT_ID,
                message_id: cloudMessageId,
                disable_notification: true
            });
        } else if (!opts.final) {
            cloudSyncRetry();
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

// Sabitlenmiş mesajı okur; geçici hatalarda yeniden dener.
// Durum: ok (geçerli hafıza) | none (sabitli mesaj yok) | nocloud (sabitli mesaj hafıza değil) | corrupt (kod bozuk) | error (okunamadı)
async function cloudReadPinned(maxAttempts = 1) {
    const delays = [1500, 3000, 5000, 8000, 12000];
    let lastErr = '';
    for (let i = 0; i < maxAttempts; i++) {
        try {
            const r = await fetchJSON(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/getChat?chat_id=${encodeURIComponent(CHAT_ID)}`, {}, 8000);
            if (r && r.ok && r.result) {
                const pinned = r.result.pinned_message || null;
                if (!pinned) return { status: 'none' };
                const m = String(pinned.text || '').match(CLOUD_RE);
                if (!m) return { status: 'nocloud', pinned };
                const parsed = parseCloudCode(m[1]);
                if (!parsed) return { status: 'corrupt', pinned };
                return { status: 'ok', pinned, parsed };
            }
            lastErr = (r && r.description) || 'geçersiz yanıt';
        } catch (e) {
            lastErr = (e && e.message) || 'hata';
        }
        if (i < maxAttempts - 1) await sleep(delays[Math.min(i, delays.length - 1)]);
    }
    return { status: 'error', error: lastErr };
}

async function restoreFromTelegramCloudOnStartup() {
    let r = await cloudReadPinned(6);                       // ~30 sn'ye kadar yeniden dener
    if (r.status === 'error' && !stateLoaded) {             // Telegram yanıt vermiyor: kasayı sıfırlamamak için 3 dk sabırla dene
        const until = Date.now() + 180000;
        while (r.status === 'error' && Date.now() < until) {
            await sleep(15000);
            r = await cloudReadPinned(1);
        }
    }
    if ((r.status === 'none' || r.status === 'nocloud' || r.status === 'corrupt') && !stateLoaded) {
        // Hafıza yok gibi görünüyor. Eski sürüm kapanırken son durumunu yeni bir mesaja yazmış olabilir: bir kez daha bak.
        await sleep(CLOUD_SECOND_LOOK_MS);
        const r2 = await cloudReadPinned(3);
        if (r2.status === 'ok') r = r2;
    }
    cloudBootStatus = r.status;
    if (r.status === 'ok') {
        // Yerel dosya daha yeniyse onu koru, değilse buluttan yükle
        if ((r.parsed.t || 0) > lastSavedAt) {
            applyCloudObject(r.parsed);
            console.log(`☁️ Bulut Hafıza Geri Yüklendi! Açık İşlem: ${activeTrades.size}`);
        }
        cloudMessageId = r.pinned.message_id;
    } else if (!stateLoaded) {
        freshSince = Date.now();
        if (r.status === 'error') cloudWritesBlocked = true;
    }
    console.log(`☁️ Hafıza okuma sonucu: ${r.status}${r.error ? ' (' + r.error + ')' : ''}${cloudWritesBlocked ? ' | buluta yazma kilitli' : ''}`);
    return stateLoaded;
}

// "Hafızasız açılma" penceresi: örnek hafızasız açıldıysa, geri yüklemede açılıştan sonraki işlemler korunur.
function inFreshWindow(ms) { return freshSince > 0 && Date.now() - freshSince < ms; }

// Yedeği çalışan örneğe uygular. Hafızasız açılmış örnekte açılıştan sonra oluşan işlemler yedeğin üstüne korunur.
// opts.liveId verilirse o mesaj hafıza mesajı olarak benimsenir; verilmezse örneğin kendi mesajı korunur.
function adoptCloudState(parsed, opts = {}) {
    const merge = inFreshWindow(6 * 3600 * 1000);
    const keepOpen = merge ? Array.from(activeTrades.entries()).filter(([, t]) => (t.time || 0) >= freshSince) : [];
    const keepEvents = merge ? tradeHistory.filter(e => (e.time || 0) >= freshSince) : [];
    const ownMsgId = cloudMessageId, ownLsf = lsBackupFileId, ownTrf = trBackupFileId;
    applyCloudObject(parsed);
    cloudMessageId = opts.liveId || ownMsgId || null;
    if (lsp && ownLsf) lsBackupFileId = ownLsf;               // çalışan kâğıt üstü testin yedek kimliği korunur (aşağıda eski olan seçilir)
    if (trd && ownTrf) trBackupFileId = ownTrf;               // çalışan trend denemesinin yedek kimliği korunur (aşağıda eski olan seçilir)
    let keptTrades = 0;
    for (const [sym, t] of keepOpen) {
        if (!activeTrades.has(sym)) { activeTrades.set(sym, t); keptTrades++; }
    }
    if (keepEvents.length) tradeHistory = tradeHistory.concat(keepEvents);
    saveLocalFileOnly();
    return { keptTrades, keptEvents: keepEvents.length, cloudLsf: parsed.lsf || null, ownLsf, cloudTrf: parsed.trf || null, ownTrf };
}

// Kâğıt üstü test: hem çalışan hem yedekteki kayıt varsa DAHA ESKİ başlayan (uzun süredir süren) test korunur.
async function reconcileLs(info) {
    try {
        if (!info || !info.cloudLsf || info.cloudLsf === info.ownLsf) return;
        if (!lsp) return;                                      // henüz başlatılmadı: lspInit buluttaki kimlikten yükler
        const j = await lspRestoreFromFileId(info.cloudLsf);
        if (j && (j.startedAt || j.createdAt || Infinity) < (lsp.startedAt || lsp.createdAt || Infinity)) {
            lsp = j; lsBackupFileId = info.cloudLsf; lspSaveLocal(); saveLocalFileOnly();
            console.log('🧪 Kâğıt üstü test: daha eski kayıt yedekten geri yüklendi');
        }
    } catch (e) {}
}

// getChat'in verdiği "sabitli mesaj" = sabitli mesajlar içinde EN SON GÖNDERİLEN (en büyük kimlik). Yeniden sabitlemek sırayı değiştirmez.
// Bekçi: canlı hafıza mesajı bu işaretçi değilse düzeltir. Yeniden başlatmada geri yüklenecek mesaj bu olduğu için önemlidir.
let cloudKeeperBusy = false;
async function ensureCloudPin() {
    if (!cloudMessageId || cloudWritesBlocked || cloudKeeperBusy) return;
    cloudKeeperBusy = true;
    try {
        const r = await cloudReadPinned(1);
        if (r.status === 'error') return;
        const pid = r.pinned ? r.pinned.message_id : null;
        if (pid === cloudMessageId) return;                    // canlı mesaj zaten işaretçi
        if (r.status === 'ok' && inFreshWindow(30 * 60 * 1000)) {
            // Bu örnek hafızasız açıldı ama sabitli listede geçerli bir hafıza var: onu benimse
            const own = cloudMessageId;
            const info = adoptCloudState(r.parsed, { liveId: pid });
            await reconcileLs(info);
    await reconcileTr(info);
            let added = 0;
            try { added = await restoreSignalLogFromFileId(logBackupFileId); } catch (e) {}
            await syncStateToTelegramCloud();
            if (own && own !== pid) await telegramApiCall('unpinChatMessage', { chat_id: CHAT_ID, message_id: own });
            await sendTelegramMessage(`✅ <b>BULUT HAFIZA BULUNDU, KASA GERİ YÜKLENDİ!</b>\n💼 Kasa: <b>$${calculateCurrentBalance().toFixed(2)}</b> | 📂 Açık işlem: ${activeTrades.size}\n📝 Sinyal kaydı: +${added} (toplam ${signalLog.length})${(info.keptTrades || info.keptEvents) ? `\n🔸 Hafızasız çalışırken oluşan ${info.keptTrades} işlem / ${info.keptEvents} olay korundu.` : ''}`);
            return;
        }
        if (pid === null || pid < cloudMessageId) {            // işaretçi eski ya da yok: canlı mesaj sabitlenince en yeni olur
            const res = await telegramApiCall('pinChatMessage', { chat_id: CHAT_ID, message_id: cloudMessageId, disable_notification: true });
            if (res && res.ok) { console.log('☁️ Hafıza mesajı yeniden sabitlendi'); return; }
            if (res && res.error_code === 400 && /not found/i.test(res.description || '')) {
                cloudMessageId = null;                         // hafıza mesajı silinmiş: yenisini oluştur ve sabitle
                await syncStateToTelegramCloud();
            }
            return;
        }
        // Daha yeni bir sabitli mesaj canlı mesajı gölgeliyor (ör. başka bir mesaj sabitlenmiş): yeni hafıza mesajıyla işaretçiyi geri al
        console.log('☁️ Sabitli liste başka bir mesajla gölgelenmiş, hafıza mesajı yenileniyor');
        const old = cloudMessageId;
        await waitSyncIdle();
        cloudMessageId = null;
        await syncStateToTelegramCloud();
        if (cloudMessageId === null) cloudMessageId = old;     // oluşturulamadıysa eskisi kalsın
        else await telegramApiCall('unpinChatMessage', { chat_id: CHAT_ID, message_id: old });
    } catch (e) {
    } finally {
        cloudKeeperBusy = false;
    }
}

// Hafıza açılışta okunamadıysa (kilitli mod): arka planda okumayı dener; okununca kasayı geri yükler.
let cloudDegradedBusy = false;
async function cloudDegradedTick() {
    if (!cloudWritesBlocked || cloudDegradedBusy) return;
    cloudDegradedBusy = true;
    try {
        const r = await cloudReadPinned(1);
        if (r.status === 'error') return;
        cloudBootStatus = r.status;
        let note;
        if (r.status === 'ok') {
            const info = adoptCloudState(r.parsed, { liveId: r.pinned.message_id });
            cloudWritesBlocked = false;
            await reconcileLs(info);
    await reconcileTr(info);
            let added = 0;
            try { added = await restoreSignalLogFromFileId(logBackupFileId); } catch (e) {}
            await syncStateToTelegramCloud();
            note = `✅ <b>BULUT HAFIZA OKUNDU, KASA GERİ YÜKLENDİ!</b>\n💼 Kasa: <b>$${calculateCurrentBalance().toFixed(2)}</b> | 📂 Açık işlem: ${activeTrades.size}\n📝 Sinyal kaydı: +${added} (toplam ${signalLog.length})${(info.keptTrades || info.keptEvents) ? `\n🔸 Hafıza okunamazken oluşan ${info.keptTrades} işlem / ${info.keptEvents} olay korundu.` : ''}`;
        } else {
            cloudWritesBlocked = false;
            await syncStateToTelegramCloud();
            note = `ℹ️ <b>Bulut hafıza okunabildi ama kayıtlı bir hafıza yok.</b> Kasa $${calculateCurrentBalance().toFixed(2)} ile devam ediyor. Eski bir kasanız varsa ☁️ [SCALPPRO BULUT HAFIZA SİSTEMİ] mesajına yanıt olarak <b>/yukle</b> yazın.`;
        }
        if (lspInitDeferred) {
            lspInitDeferred = false;
            try { await lspInit(); } catch (e) { console.error('Kâğıt üstü test başlatma hatası:', e && e.message); }
        }
        await trdRunDeferredInit();
        await sendTelegramMessage(note);
    } catch (e) {
    } finally {
        cloudDegradedBusy = false;
    }
}

// /yukle: ☁️ hafıza mesajına YANIT olarak (en kolayı), ya da kodla birlikte. Ham kod, [CLOUD_STATE:...] ya da bütün mesaj kabul edilir.
async function handleRestoreCommand(rawTxt, message) {
    const msgId = message.message_id;
    const rest = rawTxt.replace(/^\S+\s*/, '');
    let code = null, srcMsgId = null;
    const mInline = rest.match(CLOUD_RE);
    if (mInline) code = mInline[1];
    else {
        const tok = rest.split(/\s+/)[0];
        if (tok && /^[A-Za-z0-9+/=]{40,}$/.test(tok)) code = tok;
    }
    const rep = message.reply_to_message;
    if (!code && rep) {
        const mRep = String(rep.text || rep.caption || '').match(CLOUD_RE);
        if (mRep) { code = mRep[1]; srcMsgId = rep.message_id; }
    }
    if (!code) {
        return sendTelegramMessage(`⚠️ <b>Yedek kodu bulunamadı.</b>\nKanalda ☁️ [SCALPPRO BULUT HAFIZA SİSTEMİ] başlıklı bir mesaja uzun basın, <b>Yanıtla</b> deyin ve sadece <b>/yukle</b> yazıp gönderin.`, msgId);
    }
    const parsed = parseCloudCode(code);
    if (!parsed) return sendTelegramMessage(`⚠️ Geçersiz ya da bozuk yedek kodu. Başka bir ☁️ hafıza mesajına yanıt olarak <b>/yukle</b> yazmayı deneyin.`, msgId);

    const info = adoptCloudState(parsed);
    cloudWritesBlocked = false;
    await reconcileLs(info);
    await reconcileTr(info);
    let added = 0;
    try { added = await restoreSignalLogFromFileId(logBackupFileId); } catch (e) {}
    // İşaretçiyi geri yüklenen duruma taşı: yeni hafıza mesajı (en yeni olur ve sabitlenir). Kaynak yedek mesajı olduğu gibi kalır.
    await waitSyncIdle();
    const oldLive = cloudMessageId;
    cloudMessageId = null;
    await syncStateToTelegramCloud();
    const moved = cloudMessageId !== null;
    if (moved) { if (oldLive && oldLive !== srcMsgId) await telegramApiCall('unpinChatMessage', { chat_id: CHAT_ID, message_id: oldLive }); }
    else cloudMessageId = oldLive;
    if (lspInitDeferred) {
        lspInitDeferred = false;
        try { await lspInit(); } catch (e) { console.error('Kâğıt üstü test başlatma hatası:', e && e.message); }
    }
    await trdRunDeferredInit();
    let msg = `✅ <b>YEDEK BAŞARIYLA GERİ YÜKLENDİ!</b>\n💼 Kasa: <b>$${calculateCurrentBalance().toFixed(2)}</b> | 📂 Açık işlem: ${activeTrades.size}\n📜 İşlem geçmişi: ${tradeHistory.length} olay\n📝 Sinyal kaydı: +${added} eklendi (toplam ${signalLog.length})`;
    if (info.keptTrades || info.keptEvents) msg += `\n🔸 Yedekten bağımsız, açılıştan sonra oluşan ${info.keptTrades} işlem / ${info.keptEvents} olay korundu.`;
    msg += moved ? `\n☁️ Yeni hafıza mesajı oluşturuldu ve sabitlendi; yedek mesajınız olduğu gibi duruyor.` : `\n⚠️ Hafıza mesajı şu an yazılamadı, birkaç dakika içinde otomatik yeniden denenecek.`;
    return sendTelegramMessage(msg, msgId);
}

function cloudDebugState() {
    return { cloudBootStatus, cloudWritesBlocked, cloudSyncFails, freshSince, cloudMessageId, lspInitDeferred, trdInitDeferred, logBackupFileId, lsBackupFileId, trBackupFileId };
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

function sendTelegramDocument(filename, content, caption, replyToId = null, silent = false) {
    return new Promise((resolve) => {
        const boundary = '----scalppro' + Date.now();
        const field = (n, v) => `--${boundary}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}\r\n`;
        let head = field('chat_id', CHAT_ID);
        if (caption) head += field('caption', caption);
        if (replyToId) head += field('reply_to_message_id', replyToId);
        if (silent) head += field('disable_notification', 'true');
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
    if (normTxt.startsWith('/backtest') || normTxt.startsWith('backtest')) return btHandleCommand(rawTxt, msgId);
    if (normTxt.startsWith('/veri') || normTxt === 'veri' || normTxt.startsWith('veri ')) return dxHandleCommand(rawTxt, msgId);
    if (/^\/?(ls|kalabalik)(@\w+)?(\s|$)/.test(normTxt)) return lspHandleCommand(rawTxt, msgId);
    if (/^\/?trend(@\w+)?(\s|$)/.test(normTxt)) return trdHandleCommand(rawTxt, msgId);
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
        if (cloudWritesBlocked) return sendTelegramMessage(`⚠️ Bulut hafıza okunamadığı için şu an buluta yazılmıyor (eski kasanızı ezmemek için). Hafıza okunabilir olunca otomatik düzelecek.`, msgId);
        await syncStateToTelegramCloud();
        const code = encodeCloudState();
        return sendTelegramMessage(`☁️ <b>BULUT YEDEK GÜNCELLENDİ!</b>\nSabitlenmiş mesaja otomatik kaydedildi.\n\nManuel Yedek Kodu:\n<code>/yukle ${code}</code>`, msgId, true);
    }

    if (normTxt === '/yukle' || normTxt === 'yukle' || normTxt.startsWith('/yukle ') || normTxt.startsWith('yukle ')) {
        return handleRestoreCommand(rawTxt, message);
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
        return sendTelegramMessage(`🤖 <b>KOMUT LİSTESİ:</b>\n\n• <b>/acik</b> : Açık işlemleri anında listeler.\n• <b>/dominans</b> : Canlı BTC.D, ETH.D ve Altcoin Para Akışı raporunu gösterir.\n• <b>/kalkan 8 12</b> : Tek yön ve toplam açık işlem sınırını günceller.\n• <b>/kapat coin</b> : İşlemi kapatır ve kasaya ekler (Örn: <code>/kapat gmx</code> veya <code>/kapat hepsi</code>).\n• <b>/bakiye 1000</b> : Kasayı istediğiniz tutara günceller.\n• <b>/kasa</b> : Bileşik kasa raporunu ve yeni marjin oranlarını gösterir.\n• <b>/yedek</b> : Açık işlemleri ve kasayı buluta yedekler.\n• <b>/yukle</b> : ☁️ hafıza mesajına yanıt olarak yazın; kasayı ve açık işlemleri o yedekten geri yükler.\n• <b>/karne</b> : Coin performans karnesini gösterir.\n• <b>/karantina</b> : Cezalı coinleri gösterir.\n• <b>/sifirla</b> : Kasayı $1000 yapar.\n• <b>/dip /tepe</b> : Taramalar.\n• <b>/filtre</b> : Hangi filtre kazandırıyor raporu.\n• <b>/log</b> : Sinyal kaydını dosya olarak gönderir.\n• <b>/backtest</b> : Geçmiş 6 ayda sinyal kurallarını sınar, rastgele girişle kıyaslar (<b>/backtest 12</b> = 12 ay, <b>/backtest iptal</b> = durdur).\n• <b>/veri</b> : Geçmiş fiyat, fonlama, açık pozisyon ve uzun/kısa verisini dosya olarak gönderir (<b>/veri iptal</b> = durdur).\n• <b>/ls</b> : Kalabalık tersleme kâğıt üstü testi (gerçek işlem açmaz): <b>/ls liste</b>, <b>/ls rapor</b>, <b>/ls dosya</b>, <b>/ls durdur</b>.\n• <b>/trend</b> : Günlük trend şeridi (SuperTrend) kâğıt üstü denemesi, gerçek işlem açmaz: <b>/trend acik</b>, <b>/trend rapor</b>, <b>/trend son</b>, <b>/trend dosya</b>, <b>/trend durdur</b>. Herhangi bir coinin 4 saatlik trend grafiği (resim; pivot, kanal, destek/direnç çizgileriyle): <b>/trend truth</b>, günlük: <b>/trend truth gunluk</b>, çizgisiz: <b>/trend truth sade</b>. Yeni AL/SAT girişinde özetin ardından en fazla 3 coinin 4 saatlik grafiği kendiliğinden gelir.\n• Adı <b>sinyal_log</b> ile başlayan .json dosyasını gruba atmanız yeterli, kayıt otomatik geri yüklenir.\n• <b>/analiz coin</b> veya sadece coin adı: Özel analiz.`, msgId);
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
// 10. BACKTEST MOTORU (/backtest)
// ==========================================
// Amaç: botun KANDİL TABANLI kurallarını geçmiş veride aynen çalıştırmak ve sonucu aynı coin / aynı gün
// RASTGELE girişlerle kıyaslamak ("sinyal rastgeleden iyi mi?"). Canlıda olup geçmişte bulunamayan filtreler
// (açık pozisyon, fonlama, uzun/kısa oranı, BTC dominansı) burada yok sayılır.
// Canlı akışa dokunmaz (kasa, kayıt, açık işlemler değişmez); aynı anda tek backtest çalışır.
// ÖNEMLİ: scanMarket / checkActiveTrades kurallarını değiştirirseniz buradaki btTrigger / btFull / btSimTrade
// fonksiyonlarını da aynı şekilde güncelleyin.
const BT_STEP = 5 * 60 * 1000;              // taban veri: 5 dk mum
const BT_SLOT = 15 * 60 * 1000;
const BT_HOLD_BARS = 72;                    // canlıdaki 6 saatlik zaman aşımı = 72 adet 5 dk mum
const BT_WARMUP_MS = 8 * 24 * 60 * 60 * 1000; // gösterge ısınması + 7 günlük BTC rejimi için
const BT_RANDOM_PER_SIGNAL = 4;             // her sinyale karşılık aynı coin/aynı gün rastgele giriş sayısı
const BT_MAX_RUN_MS = 90 * 60 * 1000;       // güvenlik: en fazla 90 dk
const BTS = { running: false, cancel: false, startedAt: 0, msgId: null, lastEdit: 0, phase: '', done: 0, total: 0, srcOrder: [], srcOk: {}, srcFail: {} };
const btYield = () => new Promise(r => setImmediate(r));
const btEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function btRng(seed) {
    let a = seed >>> 0;
    return function () {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// ---------- Veri indirme (Bybit -> Binance Futures -> Binance Vision) ----------
function btGet(url, timeoutMs = 15000) {
    return new Promise((resolve) => {
        let done = false;
        const fin = (v) => { if (!done) { done = true; resolve(v); } };
        try {
            const req = https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, timeout: timeoutMs }, (res) => {
                let data = '';
                res.on('data', c => { data += c; });
                res.on('end', () => {
                    let json = null;
                    try { json = JSON.parse(data); } catch (e) {}
                    fin({ status: res.statusCode, json });
                });
                res.on('error', () => fin({ status: 0, json: null }));
            });
            req.on('timeout', () => { req.destroy(); fin({ status: 0, json: null }); });
            req.on('error', () => fin({ status: 0, json: null }));
        } catch (e) { fin({ status: 0, json: null }); }
    });
}

async function btGetRetry(url) {
    for (let a = 0; a < 4; a++) {
        if (BTS.cancel) return null;
        const r = await btGet(url, 15000);
        if (r.status === 200 && r.json) {
            if (r.json.retCode === 10006 || r.json.retCode === 10016 || r.json.retCode === 10018) { await sleep(2000 * (a + 1)); continue; }   // Bybit: istek sınırı / geçici hata -> bekle, tekrar dene
            return r;
        }
        if (r.status === 403 || r.status === 451) { if (a >= 1) return r; await sleep(1000); continue; }   // bölge/erişim engeli: uzun bekleme boşuna
        if (r.status === 429 || r.status === 418) { await sleep(1500 * (a + 1) * (a + 1)); continue; }       // hız sınırı: giderek artan bekleme
        if (r.status >= 400 && r.status < 500) return r;      // örn. geçersiz sembol: çağıran karar verir
        await sleep(500 * (a + 1));
    }
    return null;
}

// Veri, sondan başa doğru 1000 mumluk SABİT pencerelerle çekilir (borsanın sıralama/sınır davranışına bağımlı değildir) ve
// ara dizi oluşturmadan doğrudan 5 dk ızgarasına (Float64Array) yazılır: bellek tasarrufu için.
// Başarılıysa eklenen mum sayısını, kaynak hatalıysa -1 döndürür.
async function btFetchRange(symbol, src, g, gridStart, startMs, endMs) {
    const W = 1000;
    const spotSym = symbol.startsWith('1000') ? symbol.replace(/^1000/, '') : symbol;
    const mult = (symbol.startsWith('1000') && !spotSym.startsWith('1000')) ? 1000 : 1;
    let wEnd = endMs, gotAny = false, emptyStreak = 0, total = 0;
    for (let page = 0; page < 600; page++) {
        if (BTS.cancel) return -1;
        const wStart = Math.max(startMs, wEnd - (W - 1) * BT_STEP);
        let list = null, m = 1;
        if (src === 'bybit') {
            const r = await btGetRetry(`https://api.bybit.com/v5/market/kline?category=linear&symbol=${symbol}&interval=5&start=${wStart}&end=${wEnd}&limit=${W}`);
            if (!r || !r.json || r.json.retCode !== 0 || !r.json.result || !Array.isArray(r.json.result.list)) return -1;
            list = r.json.result.list;
        } else if (src === 'binance') {
            const r = await btGetRetry(`https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=5m&startTime=${wStart}&endTime=${wEnd}&limit=${W}`);
            if (!r || !Array.isArray(r.json)) return -1;
            list = r.json;
        } else {
            const r = await btGetRetry(`https://data-api.binance.vision/api/v3/klines?symbol=${spotSym}&interval=5m&startTime=${wStart}&endTime=${wEnd}&limit=${W}`);
            if (!r || !Array.isArray(r.json)) return -1;
            list = r.json; m = mult;
        }
        let added = 0;
        for (const k of list) {
            const t = Number(k[0]);
            if (t >= wStart && t <= wEnd && btPut(g, gridStart, t, +k[1] * m, +k[2] * m, +k[3] * m, +k[4] * m, +k[5])) added++;
        }
        total += added;
        if (list.length === 0) {
            emptyStreak++;
            if (gotAny || emptyStreak >= 3) break;      // listelenmeden önceki döneme ulaşıldı (ya da coin yok)
        } else { gotAny = true; emptyStreak = 0; }
        if (wStart <= startMs) break;
        wEnd = wStart;                                  // 1 mumluk bindirme: sınırda mum kaybı olmasın (çift kayıt btPut'ta atılır)
        await sleep(src === 'bybit' ? 60 : 120);
    }
    return total;
}

// Kaynakları sırayla dener; ilk yeterli (>=300 mum) olanı biten ızgara olarak döndürür, yoksa null
async function btFetchCoin(symbol, gridStart, nBars, endMs) {
    const order = BTS.srcOrder.filter(s => !((BTS.srcFail[s] || 0) >= 4 && !(BTS.srcOk[s] || 0)));
    for (const src of order) {
        if (BTS.cancel) return null;
        const g = btNewGrid(nBars);
        const cnt = await btFetchRange(symbol, src, g, gridStart, gridStart, endMs);
        if (cnt >= 300) { BTS.srcOk[src] = (BTS.srcOk[src] || 0) + 1; return btFinishGrid(g); }
        BTS.srcFail[src] = (BTS.srcFail[src] || 0) + 1;
    }
    return null;
}

// ---------- 5 dk ızgara, 15m/1H/4H birleştirme ----------
function btNewGrid(nBars) {
    return { o: new Float64Array(nBars), h: new Float64Array(nBars), l: new Float64Array(nBars), c: new Float64Array(nBars), v: new Float64Array(nBars),
        have: new Uint8Array(nBars), first: -1, last: -1, n: nBars, missing: 0 };
}

// Tek bir 5 dk mumu ızgaraya yazar; bozuk/çift/aralık dışı mumu atar (false döner)
function btPut(g, gridStart, t, o, h, l, c, v) {
    if (!(h >= l) || !(o > 0) || !(c > 0) || !(v >= 0)) return false;
    const idx = (t - gridStart) / BT_STEP;
    if (idx < 0 || idx >= g.n || idx !== Math.floor(idx) || g.have[idx]) return false;
    g.o[idx] = o; g.h[idx] = h; g.l[idx] = l; g.c[idx] = c; g.v[idx] = v; g.have[idx] = 1;
    if (g.first < 0 || idx < g.first) g.first = idx;
    if (idx > g.last) g.last = idx;
    return true;
}

// Aradaki eksik mumları önceki kapanışla (hacim 0) doldurur; ilk ile son gerçek mum arası
function btFinishGrid(g) {
    if (g.first < 0) return null;
    let missing = 0;
    for (let i = g.first + 1; i <= g.last; i++) {
        if (!g.have[i]) { const pc = g.c[i - 1]; g.o[i] = pc; g.h[i] = pc; g.l[i] = pc; g.c[i] = pc; g.v[i] = 0; missing++; }
    }
    g.missing = missing;
    g.have = null;
    return g;
}

// Testler ve dosyadan yükleme için: satır dizisi [t,o,h,l,c,v] -> ızgara
function btBuildGrid(rows, gridStart, nBars) {
    const g = btNewGrid(nBars);
    for (const r of rows) btPut(g, gridStart, r[0], r[1], r[2], r[3], r[4], r[5]);
    return btFinishGrid(g);
}

// factor: 3 = 15m, 12 = 1H, 48 = 4H. Satır r, 5 dk barları [r*factor, (r+1)*factor) kapsar. Satır: [başlangıç ms, o, h, l, c, v]
// Sadece tamamı gerçek veriyle dolu satırlar üretilir (firstRow'dan önce ve son gerçek barın ötesi boş kalır).
function btAgg(g, factor, gridStart) {
    const nRows = Math.floor(g.n / factor);
    const rows = new Array(nRows);
    const firstRow = Math.ceil(g.first / factor);
    const lastRow = Math.floor((g.last + 1) / factor) - 1;
    for (let r = firstRow; r <= lastRow; r++) {
        const b0 = r * factor;
        let hi = -Infinity, lo = Infinity, vol = 0;
        for (let b = b0; b < b0 + factor; b++) {
            if (g.h[b] > hi) hi = g.h[b];
            if (g.l[b] < lo) lo = g.l[b];
            vol += g.v[b];
        }
        rows[r] = [gridStart + b0 * BT_STEP, g.o[b0], hi, lo, g.c[b0 + factor - 1], vol];
    }
    return { rows, firstRow, lastRow };
}

function btCols(rows, n) {
    const o = new Float64Array(n), h = new Float64Array(n), l = new Float64Array(n), c = new Float64Array(n);
    for (let i = 0; i < n; i++) { const k = rows[i]; if (k) { o[i] = k[1]; h[i] = k[2]; l[i] = k[3]; c[i] = k[4]; } }
    return { o, h, l, c };
}

// 15m satırlarından (from..to) oluşmakta olan 1H/4H mumu. Hiç satır yoksa (tam saat başı) fiyatla başlayan boş mum
function btPartial(rows15, from, to, price) {
    if (from > to) return [0, price, price, price, price, 0];
    let hi = -Infinity, lo = Infinity, vol = 0;
    for (let i = from; i <= to; i++) {
        const k = rows15[i];
        if (k[2] > hi) hi = k[2];
        if (k[3] < lo) lo = k[3];
        vol += k[5];
    }
    return [rows15[from][0], rows15[from][1], hi, lo, rows15[to][4], vol];
}

function btWin1h(rows1h, rows15, r, first1h) {
    const hs = Math.floor((r + 1) / 4);
    const h1 = hs - 1;
    const w = rows1h.slice(Math.max(first1h, h1 - 53), h1 + 1);
    w.push(btPartial(rows15, hs * 4, r, rows15[r][4]));
    return w;
}

function btWin4h(rows4h, rows15, r, first4h) {
    const q = Math.floor((r + 1) / 16);
    const h4 = q - 1;
    const w = rows4h.slice(Math.max(first4h, h4 - 53), h4 + 1);
    w.push(btPartial(rows15, q * 16, r, rows15[r][4]));
    return w;
}

// BTC: erken başabaş koruması için her 5 dk barda canlıdaki DUMP/PUMP durumu; sinyal anı için 15 dk satır bağlamı ve 7 günlük rejim
function btBuildBtc(gb) {
    const n = gb.n;
    const dump = new Uint8Array(n), pump = new Uint8Array(n);
    for (let j = 0; j < n; j++) {
        const r3 = Math.floor(j / 3) * 3;
        const P = gb.c[j];
        const oCur = gb.o[r3];
        const oPrev = r3 >= 3 ? gb.o[r3 - 3] : oCur;
        if (!(oCur > 0) || !(oPrev > 0)) continue;
        const cc = (P - oCur) / oCur * 100, ct = (P - oPrev) / oPrev * 100;
        if (cc <= -0.35 || ct <= -0.45) dump[j] = 1;
        if (cc >= 0.35 || ct >= 0.45) pump[j] = 1;
    }
    const nRows = Math.floor(n / 3);
    const rows = new Array(nRows).fill(null);
    const reg = new Uint8Array(nRows);
    for (let r = 2; r < nRows; r++) {
        const b = (r + 1) * 3;
        if (b - 1 >= n) break;
        const P = gb.c[b - 1], oR = gb.o[r * 3], o2 = gb.o[(r - 2) * 3];
        if (!(oR > 0) || !(o2 > 0)) continue;
        // canlıda sinyal anında oluşmakta olan 15 dk mum yeni başlamıştır (değişim ~0); karar kapanan mumun gövdesinden gelir
        const ch2 = (P - oR) / oR * 100;
        rows[r] = { btcTrend: ch2 <= -0.45 ? 'DUMP' : (ch2 >= 0.45 ? 'PUMP' : 'NEUTRAL'), safe: Math.abs(ch2) < 1.8, change1h: (P - o2) / o2 * 100 };
        const ref = b - 1 - 2016;     // 7 gün = 2016 adet 5 dk bar
        if (ref >= 0 && gb.c[ref] > 0) {
            const ret = (P / gb.c[ref] - 1) * 100;
            reg[r] = ret > 3 ? 1 : (ret < -3 ? 2 : 0);   // 0 yatay, 1 yükseliş, 2 düşüş
        }
    }
    return { dump, pump, rows, reg };
}

// ---------- Hızlı StochRSI: calculateStochRSI ile BİREBİR aynı sonuç (55 kapanış penceresi, sıfır bellek tahsisi) ----------
const BT_RSI = new Float64Array(64), BT_STO = new Float64Array(64), BT_KV = new Float64Array(64), BT_DV = new Float64Array(64);
const BT_ST = { k: 50, d: 50, prevK: 50, prevD: 50, bull: false, bear: false };
function btStoch(c, e) {
    const s = e - 54;
    let gains = 0, losses = 0;
    for (let i = 1; i <= 14; i++) {
        const ch = c[s + i] - c[s + i - 1];
        if (ch > 0) gains += ch; else losses += Math.abs(ch);
    }
    let avgGain = gains / 14, avgLoss = losses / 14;
    BT_RSI[0] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - (100 / (1 + (avgGain / avgLoss)));
    for (let i = 15; i <= 54; i++) {
        const ch = c[s + i] - c[s + i - 1];
        avgGain = (avgGain * 13 + (ch > 0 ? ch : 0)) / 14;
        avgLoss = (avgLoss * 13 + (ch < 0 ? Math.abs(ch) : 0)) / 14;
        BT_RSI[i - 14] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - (100 / (1 + (avgGain / avgLoss)));
    }
    for (let i = 13; i <= 40; i++) {
        let lo = BT_RSI[i - 13], hi = lo;
        for (let j = i - 12; j <= i; j++) { const v = BT_RSI[j]; if (v < lo) lo = v; if (v > hi) hi = v; }
        BT_STO[i - 13] = hi === lo ? 50 : ((BT_RSI[i] - lo) / (hi - lo)) * 100;
    }
    for (let i = 2; i <= 27; i++) BT_KV[i - 2] = (BT_STO[i - 2] + BT_STO[i - 1] + BT_STO[i]) / 3;
    for (let i = 2; i <= 25; i++) BT_DV[i - 2] = (BT_KV[i - 2] + BT_KV[i - 1] + BT_KV[i]) / 3;
    const k = Math.round(BT_KV[25]), d = Math.round(BT_DV[23]), prevK = Math.round(BT_KV[24]), prevD = Math.round(BT_DV[22]);
    BT_ST.k = k; BT_ST.d = d; BT_ST.prevK = prevK; BT_ST.prevD = prevD;
    BT_ST.bull = (k > d && k >= prevK + 2 && (prevK <= prevD + 2 || k - d >= 3));
    BT_ST.bear = (k < d && k <= prevK - 2 && (prevK >= prevD - 2 || d - k >= 3));
    return BT_ST;
}

// ---------- Çıkış simülatörü: checkActiveTrades kurallarının 5 dk mum karşılığı ----------
// Sıra (canlıdakiyle aynı): erken başabaş -> TP2 -> TP1 -> iz süren stop -> stop; 6 saat sonra kapanış fiyatından zaman aşımı.
// Mum içi yol: yeşil mumda açılış->dip->tepe->kapanış, kırmızı mumda açılış->tepe->dip->kapanış (sinyal ve rastgele girişlere aynı kural).
// Çıktı: R (risk = stop mesafesi), tip kodu, çıkış mum indeksi, TP1 olup olmadığı, erken başabaş, MFE/MAE (R), olay listesi [mumİndeksi, R katkısı]
const BT_TYPE = { STOP: 0, EARLY_BE: 1, TP1_BE: 2, TRAIL: 3, TP2: 4, TIMEOUT: 5, TIMEOUT_TP1: 6 };
const BT_TYPE_NAMES = ['STOP', 'ERKEN_BA', 'TP1_BA', 'IZ_SUREN', 'TP2', 'ZAMAN_ASIMI', 'ZAMAN_ASIMI_TP1'];
const BT_RES = { R: 0, type: 0, exitBar: 0, tp1: 0, early: 0, mfe: 0, mae: 0, ev: null };
function btSimTrade(g, adv, i0, E, dir, slPct, tp1Pct, tp2Pct, wantEv) {
    const F = TP1_CLOSE_FRACTION, RT = ROUND_TRIP_COST, XS = STOP_EXTRA_SLIPPAGE;
    const risk = slPct / 100;
    const trailLvl = tp1Pct + (tp2Pct - tp1Pct) * 0.5;
    const last = i0 + BT_HOLD_BARS - 1;
    const ev = wantEv ? [] : null;
    let sl = -slPct, tp1Hit = false, trail = false, shock = false;
    let acc = 0, type = -1, exitBar = -1, mfe = 0, mae = 0;
    const book = (b, frac, x, isStop) => { const v = frac * ((x / 100) - RT - (isStop ? XS : 0)); acc += v; if (ev) ev.push([b, v / risk]); };

    // true dönerse işlem kapandı
    const apply = (p, b) => {
        for (let guard = 0; guard < 8; guard++) {
            if (!tp1Hit && !shock && p < tp1Pct) {
                if (p >= tp1Pct * 0.70 || (p >= 0.50 && adv[b] === 1)) { shock = true; sl = 0; continue; }
            }
            if (p >= tp2Pct) {
                if (!tp1Hit) { book(b, F, tp1Pct, false); tp1Hit = true; }
                book(b, 1 - F, tp2Pct, false);
                type = BT_TYPE.TP2; exitBar = b; return true;
            }
            if (!tp1Hit && p >= tp1Pct) { tp1Hit = true; sl = 0; book(b, F, tp1Pct, false); continue; }
            if (tp1Hit && !trail && p >= trailLvl) { trail = true; sl = tp1Pct; continue; }
            if (p <= sl) {
                if (trail) { book(b, 1 - F, tp1Pct, false); type = BT_TYPE.TRAIL; }
                else if (tp1Hit || shock) { book(b, tp1Hit ? (1 - F) : 1, 0, true); type = tp1Hit ? BT_TYPE.TP1_BE : BT_TYPE.EARLY_BE; }
                else { book(b, 1, -slPct, true); type = BT_TYPE.STOP; }
                exitBar = b; return true;
            }
            return false;
        }
        return false;
    };

    for (let b = i0; b <= last; b++) {
        const o = g.o[b], h = g.h[b], l = g.l[b], c = g.c[b];
        const xa = c >= o ? l : h, xb = c >= o ? h : l;
        const pa = dir * (xa / E - 1) * 100, pb = dir * (xb / E - 1) * 100, pc = dir * (c / E - 1) * 100;
        if (pa > mfe) mfe = pa; if (pa < mae) mae = pa;
        if (apply(pa, b)) break;
        if (pb > mfe) mfe = pb; if (pb < mae) mae = pb;
        if (apply(pb, b)) break;
        if (pc > mfe) mfe = pc; if (pc < mae) mae = pc;
        if (apply(pc, b)) break;
        if (b === last) {
            // 6 saatlik zaman aşımı: kapanış fiyatından (TP1 alındıysa sadece kalan yarı)
            if (tp1Hit) { book(b, 1 - F, pc, false); type = BT_TYPE.TIMEOUT_TP1; }
            else { book(b, 1, pc, false); type = BT_TYPE.TIMEOUT; }
            exitBar = b;
        }
    }
    BT_RES.R = acc / risk; BT_RES.type = type; BT_RES.exitBar = exitBar;
    BT_RES.tp1 = tp1Hit ? 1 : 0; BT_RES.early = shock ? 1 : 0;
    BT_RES.mfe = mfe / slPct; BT_RES.mae = mae / slPct; BT_RES.ev = ev;
    return BT_RES;
}

// ---------- Sinyal özellikleri ve filtreler (scanMarket ile aynı fonksiyonlar, aynı pencereler) ----------
// rej bitleri: 1 hacim ölü, 2 testere (ADX<19, kurumsal onay yok), 8 göreli zayıflık (RS), 16 1H trend/momentum, 32 4H baskı, 64 kalite eşiği
// Not: canlıdaki dominans, fonlama, uzun/kısa oranı ve OI filtreleri geçmişte yok; kalite puanında "uzun/kısa oranı ≤58" +1 varsayılır
// (canlı kayıtlarda sinyallerin %94'ünde doğruydu), OI ve dominans +0 sayılır.
function btMakeEvent(cx, r, isLong, prof, stk) {
    const rows15 = cx.rows15;
    const w15 = rows15.slice(r - 54, r + 1);
    const highs = w15.map(k => k[2]), lows = w15.map(k => k[3]), closes = w15.map(k => k[4]);
    const price = closes[closes.length - 1];
    const brow = cx.btc.rows[r];
    const volData = analyze15MVolume(w15);
    const adxData = calculateADX(highs, lows, closes);
    const smc = detectSmartMoneyStructure(w15);
    const sweep = detectLiquiditySweep(w15);
    let rej = 0;
    if (!volData.isAlive) rej |= 1;
    if (adxData.isChoppy) {
        const inst = (isLong && sweep.bullSweep) || (!isLong && sweep.bearSweep) || ((smc.hasOB || smc.hasFVG) && volData.isSpike);
        if (!inst) rej |= 2;
    }
    const w1h = btWin1h(cx.rows1h, rows15, r, cx.first1h);
    if (w1h.length < 25) return null;
    const w4h = btWin4h(cx.rows4h, rows15, r, cx.first4h);
    const closes1h = w1h.map(k => k[4]);
    const rsi1h = Math.round(calculateRSI(closes1h, 14));
    const ema50 = calculateEMA(closes1h, 50) || calculateEMA(closes1h, 20);
    const cp1h = closes1h[closes1h.length - 1];
    const mom1h = analyze1HMomentum(w1h);
    const rsDiff = mom1h.curChange - parseFloat(brow.change1h.toFixed(2));
    const rsStrong = (isLong && rsDiff >= 0.15) || (!isLong && rsDiff <= -0.15);
    if ((isLong && rsDiff < -0.85 && !sweep.bullSweep) || (!isLong && rsDiff > 0.85 && !sweep.bearSweep)) rej |= 8;
    const canLong1H = ((cp1h >= ema50 * 0.996 && rsi1h >= 46 && rsi1h <= 72) || (sweep.bullSweep && rsi1h >= 42)) && !mom1h.isWaterfall;
    const canShort1H = ((cp1h <= ema50 * 1.004 && rsi1h <= 54 && rsi1h >= 28) || (sweep.bearSweep && rsi1h <= 58)) && !mom1h.isRocket;
    let candle = { netGain: 0, lastCandleChange: 0, isBearDominance: false, isBullDominance: false, isRanging: true };
    if (w4h.length >= 20) candle = analyze4HCandles(w4h);
    if (isLong ? !canLong1H : !canShort1H) rej |= 16;
    if (isLong ? (candle.isBearDominance || candle.lastCandleChange <= -1.10) : (candle.isBullDominance || candle.lastCandleChange >= 1.10)) rej |= 32;

    const atr15 = calculateATR(highs, lows, closes, 14);
    const fast = adxData.adx < 24 || candle.isRanging;
    const tp1Mult = fast ? 0.85 : (adxData.isStrongTrend ? 1.05 : 0.95);
    const tp2Mult = fast ? 1.90 : (adxData.isStrongTrend ? 2.40 : 2.10);
    const rawAtrDist = atr15 ? (atr15 * prof.atrMultiplier) : (price * 0.015);
    const stopDist = Math.min(price * 0.0320, Math.max(price * 0.0110, rawAtrDist));
    const slPct = stopDist / price * 100, tp1Pct = stopDist * tp1Mult / price * 100, tp2Pct = stopDist * tp2Mult / price * 100;

    const q = evaluateSignalQuality(isLong ? 'LONG' : 'SHORT', stk, volData, { longPct: 50, shortPct: 50 }, candle, smc, adxData, sweep, { isInflow: false }, rsStrong, null);
    if (q.score < 3 && !sweep.bullSweep && !sweep.bearSweep && !smc.hasOB) rej |= 64;
    const blk = (volData.ratio >= MAX_VOLUME_RATIO) ? 1 : ((BLOCK_MEME && prof.group === 'MEME') ? 2 : 0);

    return {
        price, rej, blk, slPct, tp1Pct, tp2Pct, sc: q.score,
        k: stk.k, adx: adxData.adx, vol: volData.ratio, spike: volData.isSpike ? 1 : 0,
        smc: (smc.hasOB || smc.hasFVG) ? 1 : 0, ob: smc.hasOB ? 1 : 0,
        sweep: (isLong ? sweep.bullSweep : sweep.bearSweep) ? 1 : 0,
        rsDiff, rsi1h, e50d: ema50 ? (cp1h / ema50 - 1) * 100 : 0, c4: candle.lastCandleChange, n4: candle.netGain,
        fast: fast ? 1 : 0, strong: adxData.isStrongTrend ? 1 : 0
    };
}

// Karşılaştırma ölçüsü: aynı coin, aynı yön, sinyalin işlem süresi (6 saat) BİTTİKTEN sonraki 2 gün içinde rastgele zamanlarda girişler
// (BTC güvenlik koşulları aynı), sinyalle AYNI stop/TP mesafeleri ve AYNI çıkış kuralları. Dönen: [ortalama R, TP1 oranı, adet]
// Neden sinyalden SONRA: sinyal bir dip/tepe anında seçildiği için ondan önceki saatlerin fiyat yolu o harekete bağlıdır (koşullu yol),
// bu da "öncesi" girişleri adil olmaktan çıkarır. Sonrasındaki fiyat yolu ise sinyalden bağımsız ve adil bir referanstır.
function btRandomBaseline(cx, r, isLong, ev, seed) {
    const g = cx.g, dir = isLong ? 1 : -1, adv = isLong ? cx.btc.dump : cx.btc.pump;
    const lo = Math.max(r + 25, cx.rMinRandom), hi = Math.min(r + 25 + 191, cx.rMaxRandom);
    const cand = [];
    for (let q = lo; q <= hi; q++) {
        const br = cx.btc.rows[q];
        if (!br || !br.safe) continue;
        if (isLong ? br.btcTrend === 'DUMP' : br.btcTrend === 'PUMP') continue;
        cand.push(q);
    }
    if (cand.length === 0) return [0, 0, 0];
    const rng = btRng(seed);
    const m = Math.min(BT_RANDOM_PER_SIGNAL, cand.length);
    let sumR = 0, sumH = 0;
    for (let i = 0; i < m; i++) {
        const j = i + Math.floor(rng() * (cand.length - i));
        const t = cand[j]; cand[j] = cand[i]; cand[i] = t;
        const i0 = (t + 1) * 3;
        const E = g.c[i0 - 1];
        const res = btSimTrade(g, adv, i0, E, dir, ev.slPct, ev.tp1Pct, ev.tp2Pct, false);
        sumR += res.R; sumH += res.tp1;
    }
    return [sumR / m, sumH / m, m];
}

// ---------- Sütunlar (dosya ve istatistik için) ----------
const BT_COLS = ['t', 'si', 'd', 'g', 'k', 'adx', 'vol', 'sp', 'smc', 'ob', 'sw', 'rsd', 'rsi1', 'e50', 'c4', 'n4', 'btc', 'reg', 'fast', 'str',
    'sl', 'tp1', 'tp2', 'sc', 'rej', 'blk', 'live', 'R', 'ty', 'hit', 'erl', 'xb', 'mfe', 'mae', 'rr', 'rh', 'rn'];
const BC = {};
BT_COLS.forEach((n, i) => { BC[n] = i; });

// ---------- Tek coin: tüm 15 dk mumları sırayla gez, sinyalleri üret, simüle et, rastgele giriş kıyasını ekle ----------
async function btProcessCoin(cx, symIdx, sym, grp, out) {
    const g = cx.g;
    const prof = Object.assign({}, BASE_PROFILES[grp], { group: grp, consecutiveStops: 0, quarantineUntil: 0 });
    const base = BASE_PROFILES[grp];
    const c15 = cx.cols15.c, o15 = cx.cols15.o, h15 = cx.cols15.h, l15 = cx.cols15.l;
    let openUntil = 0, lastOpenT = -Infinity, nlLast = -Infinity;
    let cnt = 0;
    const rFrom = Math.max(cx.rEvalFrom, cx.firstRow15 + 54 + 4);
    for (let r = rFrom; r <= cx.rEvalTo; r++) {
        if ((r & 255) === 0) { await btYield(); if (BTS.cancel && !BTS.timedOut) return cnt; }
        const T = cx.gridStart + (r + 1) * BT_SLOT;
        if (openUntil > T) continue;                          // coinde açık işlem varken yeni sinyal aranmaz
        if (prof.quarantineUntil > T) continue;
        const brow = cx.btc.rows[r];
        if (!brow || !brow.safe) continue;
        if (T - lastOpenT < 60 * 60 * 1000) continue;         // aynı coine 60 dk bekleme
        const cO = o15[r], cC = c15[r], cH = h15[r], cL = l15[r], pO = o15[r - 1], pC = c15[r - 1];
        const body = Math.abs(cC - cO), lowW = Math.min(cO, cC) - cL, upW = cH - Math.max(cO, cC);
        const bullRev = (cC > cO && upW <= body * 1.8) || (pC > pO && cC >= pC && lowW >= upW);
        const bearRev = (cC < cO && lowW <= body * 1.8) || (pC < pO && cC <= pC && upW >= lowW);
        const longOK = bullRev && brow.btcTrend !== 'DUMP';
        const shortOK = bearRev && brow.btcTrend !== 'PUMP';
        if (!longOK && !shortOK) continue;
        const st = btStoch(c15, r);
        const isLong = longOK && st.k <= prof.stochLong && st.bull;
        const isShort = shortOK && st.k >= prof.stochShort && st.bear;
        if (!isLong && !isShort) continue;

        const ev = btMakeEvent(cx, r, isLong, prof, st);
        if (!ev) continue;
        const isLive = ev.rej === 0 && ev.blk === 0;
        if (!isLive && (T - nlLast < 60 * 60 * 1000)) continue;   // elenen/gölge sinyallerde de aynı coine 60 dk aralık
        const i0 = (r + 1) * 3;
        if (i0 + BT_HOLD_BARS - 1 > g.last) continue;             // verinin son 6 saati: sonuç bilinmiyor
        const dir = isLong ? 1 : -1;
        const res = btSimTrade(g, isLong ? cx.btc.dump : cx.btc.pump, i0, ev.price, dir, ev.slPct, ev.tp1Pct, ev.tp2Pct, isLive);
        const R = res.R, type = res.type, exitBar = res.exitBar, tp1 = res.tp1, early = res.early, mfe = res.mfe, mae = res.mae;
        const evList = res.ev;                                    // BT_RES yeniden kullanılır; değerleri hemen kopyaladık
        const exitEnd = cx.gridStart + (exitBar + 1) * BT_STEP;

        if (isLive) {
            openUntil = exitEnd;
            lastOpenT = T;
            // handleTradeResult karşılığı (sadece gerçek STOP ve TP1 profili etkiler)
            if (type === BT_TYPE.STOP) {
                prof.consecutiveStops++;
                prof.stochLong = Math.max(10, prof.stochLong - 3);
                prof.stochShort = Math.min(90, prof.stochShort + 3);
                prof.atrMultiplier = Math.min(3.2, parseFloat((prof.atrMultiplier + 0.15).toFixed(2)));
                if (prof.consecutiveStops >= 3) { prof.quarantineUntil = exitEnd + 24 * 60 * 60 * 1000; prof.consecutiveStops = 0; }
            } else if (tp1) {
                prof.consecutiveStops = 0;
                prof.stochLong = Math.min(base.stochLong, prof.stochLong + 1);
                prof.stochShort = Math.max(base.stochShort, prof.stochShort - 1);
                prof.atrMultiplier = Math.max(base.atrMultiplier, parseFloat((prof.atrMultiplier - 0.05).toFixed(2)));
            }
        } else {
            nlLast = T;
        }

        const rb = btRandomBaseline(cx, r, isLong, ev, ((symIdx + 1) * 1000003 + r * 7919 + (isLong ? 1 : 2)) >>> 0);
        const f2 = (x) => Math.round(x * 100) / 100;
        const row = [
            Math.round(T / 1000), symIdx, dir, grp === 'MAJOR' ? 0 : (grp === 'MEME' ? 1 : 2),
            ev.k, ev.adx, f2(ev.vol), ev.spike, ev.smc, ev.ob, ev.sweep, f2(ev.rsDiff), ev.rsi1h, f2(ev.e50d), f2(ev.c4), f2(ev.n4),
            brow.btcTrend === 'DUMP' ? 1 : (brow.btcTrend === 'PUMP' ? 2 : 0), cx.btc.reg[r], ev.fast, ev.strong,
            f2(ev.slPct), f2(ev.tp1Pct), f2(ev.tp2Pct), ev.sc, ev.rej, ev.blk, isLive ? 1 : 0,
            Math.round(R * 1000) / 1000, type, tp1, early, exitBar - i0 + 1, f2(mfe), f2(mae),
            Math.round(rb[0] * 1000) / 1000, Math.round(rb[1] * 100) / 100, rb[2]
        ];
        out.rows.push(row);
        if (isLive) {
            // kasa simülasyonu için olay zamanları (ms) ve R katkıları
            out.live.push({ T, end: exitEnd, dir, si: symIdx, slPct: ev.slPct, evs: evList.map(e => [cx.gridStart + (e[0] + 1) * BT_STEP, e[1]]), R });
        }
        cnt++;
    }
    return cnt;
}

// ---------- İstatistik: gün bazlı kümeli bootstrap (aynı gündeki sinyaller birbirine bağlıdır) ----------
function btBoot(vals, days, B = 800, seed = 20261224) {
    const n = vals.length;
    if (n === 0) return { mean: NaN, lo: NaN, hi: NaN, n: 0, nc: 0 };
    const idx = new Map(), S = [], N = [];
    for (let i = 0; i < n; i++) {
        let c = idx.get(days[i]);
        if (c === undefined) { c = S.length; idx.set(days[i], c); S.push(0); N.push(0); }
        S[c] += vals[i]; N[c]++;
    }
    const nc = S.length;
    let tS = 0, tN = 0;
    for (let c = 0; c < nc; c++) { tS += S[c]; tN += N[c]; }
    const mean = tS / tN;
    if (nc < 5) return { mean, lo: NaN, hi: NaN, n, nc };
    const rng = btRng(seed);
    const bs = new Float64Array(B);
    for (let b = 0; b < B; b++) {
        let s = 0, m = 0;
        for (let i = 0; i < nc; i++) { const c = Math.floor(rng() * nc); s += S[c]; m += N[c]; }
        bs[b] = m > 0 ? s / m : 0;
    }
    bs.sort();
    return { mean, lo: bs[Math.floor(B * 0.025)], hi: bs[Math.min(B - 1, Math.floor(B * 0.975))], n, nc };
}

function btSummarize(sel, withCI) {
    const n = sel.length;
    if (!n) return { n: 0, mean: NaN, edge: NaN, hit: NaN, stop: NaN, early: NaN, rr: NaN, rh: NaN, lo: NaN, hi: NaN, elo: NaN, ehi: NaN, nc: 0 };
    const R = new Array(n), D = new Array(n), ed = [], edD = [];
    let hit = 0, stop = 0, early = 0, tp2 = 0, rrS = 0, rhS = 0, rn = 0, sumR = 0;
    for (let i = 0; i < n; i++) {
        const r = sel[i];
        R[i] = r[BC.R]; D[i] = Math.floor(r[BC.t] / 86400); sumR += R[i];
        if (r[BC.hit]) hit++;
        if (r[BC.ty] === BT_TYPE.STOP) stop++;
        if (r[BC.ty] === BT_TYPE.TP2) tp2++;
        if (r[BC.erl] && !r[BC.hit]) early++;
        if (r[BC.rn] > 0) { rrS += r[BC.rr]; rhS += r[BC.rh]; rn++; ed.push(R[i] - r[BC.rr]); edD.push(D[i]); }
    }
    const b = withCI ? btBoot(R, D) : { mean: sumR / n, lo: NaN, hi: NaN, nc: 0 };
    let e = { mean: NaN, lo: NaN, hi: NaN };
    if (rn > 0) e = withCI ? btBoot(ed, edD, 800, 777) : { mean: ed.reduce((a, x) => a + x, 0) / rn, lo: NaN, hi: NaN };
    return { n, mean: b.mean, lo: b.lo, hi: b.hi, nc: b.nc, hit: hit / n, stop: stop / n, early: early / n, tp2: tp2 / n, rr: rn ? rrS / rn : NaN, rh: rn ? rhS / rn : NaN, edge: e.mean, elo: e.lo, ehi: e.hi, ne: rn, sumR };
}

const btFr = (x, d = 2) => (x === undefined || x === null || Number.isNaN(x)) ? '—' : ((x >= 0 ? '+' : '') + x.toFixed(d));
const btPc = (x, d = 0) => (x === undefined || x === null || Number.isNaN(x)) ? '—' : ((x * 100).toFixed(d) + '%');
const btDate = (ms) => new Date(ms).toISOString().slice(0, 10);

// ---------- Kasa simülasyonu: canlıdaki limitlerle (toplam/tek yön), sabit %5 marjin x10, bileşik ----------
function btPortfolio(liveList, startBal) {
    const L = liveList.slice().sort((a, b) => a.T - b.T || a.si - b.si);
    const acc = [];
    let skipped = 0;
    const open = [];
    for (const t of L) {
        for (let i = open.length - 1; i >= 0; i--) if (open[i].end <= t.T) open.splice(i, 1);
        let same = 0;
        for (const o of open) if (o.dir === t.dir) same++;
        if (open.length >= maxTotalActiveTrades || same >= maxSameSideTrades) { skipped++; continue; }
        open.push({ end: t.end, dir: t.dir });
        acc.push(t);
    }
    const tl = [];
    acc.forEach((t, i) => { tl.push([t.T, 0, i, 0]); for (const e of t.evs) tl.push([e[0], 1, i, e[1]]); });
    tl.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    let bal = startBal, peak = startBal, maxDD = 0, minBal = startBal;
    const mgn = new Float64Array(acc.length);
    const dayStart = new Map(), dayEnd = new Map();
    for (const [t, kind, i, rc] of tl) {
        if (kind === 0) { mgn[i] = bal >= 10 ? bal * FLAT_MARGIN_PCT / 100 : 0; continue; }
        const day = Math.floor(t / 86400000);
        if (!dayStart.has(day)) dayStart.set(day, bal);
        bal += rc * mgn[i] * FLAT_LEVERAGE * acc[i].slPct / 100;
        dayEnd.set(day, bal);
        if (bal > peak) peak = bal;
        const dd = (peak - bal) / peak;
        if (dd > maxDD) maxDD = dd;
        if (bal < minBal) minBal = bal;
    }
    let worstDay = 0;
    for (const [d, s] of dayStart) { const ch = dayEnd.get(d) / s - 1; if (ch < worstDay) worstDay = ch; }
    let sumR = 0;
    for (const t of acc) sumR += t.R;
    return { n: acc.length, skipped, final: bal, ret: bal / startBal - 1, maxDD, worstDay, sumR, minBal };
}

// ---------- Rapor ----------
function btBuildReport(out, meta) {
    const rows = out.rows;
    const live = rows.filter(r => r[BC.live] === 1);
    const S = btSummarize(live, true);
    const days = Math.max(1, Math.round((meta.endMs - meta.evalStart) / 86400000));
    const lines1 = [];
    lines1.push(`📊 <b>BACKTEST RAPORU</b>`);
    lines1.push(`📅 ${btDate(meta.evalStart)} → ${btDate(meta.endMs)} (${meta.months} ay) | Veri: ${meta.okCount}/${meta.totalCount} coin | Kaynak: ${Object.keys(meta.srcOk).map(s => `${s} ${meta.srcOk[s]}`).join(', ') || '—'}`);
    if (meta.missing.length) lines1.push(`⚠️ Verisi alınamayan: ${btEsc(meta.missing.slice(0, 12).join(', '))}${meta.missing.length > 12 ? ` (+${meta.missing.length - 12})` : ''}`);
    if (meta.timedOut) lines1.push(`⏱️ Süre sınırı doldu, sadece ${meta.okCount} coin işlendi.`);
    lines1.push(`⏱ Süre: ${Math.round(meta.elapsedMs / 60000)} dk | Toplam kayıtlı tetik: ${rows.length} (canlı kurallara uyan: ${live.length})`);
    lines1.push('');
    lines1.push(`<b>1) CANLI KURALLARA UYAN SİNYALLER</b> <i>(limit yok, her sinyal bağımsız)</i>`);
    if (S.n === 0) {
        lines1.push(`Hiç sinyal üretilmedi (veri yetersiz olabilir).`);
    } else {
        lines1.push(`• Sayı: <b>${S.n}</b> (günde ~${(S.n / days).toFixed(1)}) | farklı gün: ${S.nc}`);
        lines1.push(`• Ortalama: <b>${btFr(S.mean, 3)}R</b>  [%95 aralık: ${btFr(S.lo, 3)} ; ${btFr(S.hi, 3)}]`);
        lines1.push(`• TP1'e ulaşan: ${btPc(S.hit)} | Stop: ${btPc(S.stop)} | Erken başabaş: ${btPc(S.early)} | TP2: ${btPc(S.tp2)}`);
        if (S.ne > 0) {
            lines1.push(`• Rastgele giriş (aynı coin/yön/stop/TP, sinyalden 6 saat–2.5 gün sonra rastgele zaman): ${btFr(S.rr, 3)}R | TP1: ${btPc(S.rh)}`);
            lines1.push(`• <b>FARK (sinyal − rastgele): ${btFr(S.edge, 3)}R</b>  [%95: ${btFr(S.elo, 3)} ; ${btFr(S.ehi, 3)}]`);
        }
        let v;
        if (S.ne === 0) v = `⚪ Rastgele karşılaştırma üretilemedi.`;
        else if (S.elo > 0) v = `✅ Sinyaller bu veride rastgele girişten istatistiksel olarak daha iyi (aralığın alt ucu 0'ın üstünde).`;
        else if (S.ehi < 0) v = `🔴 Sinyaller bu veride rastgele girişten daha KÖTÜ (aralığın üst ucu 0'ın altında).`;
        else v = `⚪ Fark 0'dan ayırt edilemiyor: bu veriyle sinyalin rastgele girişten iyi olduğu söylenemez.`;
        lines1.push(v);
        if (S.hi < 0) lines1.push(`🔻 Ortalama R'nin aralığı tamamen negatif: maliyetler sonrası bu kurallar bu dönemde kaybettiriyor.`);
        else if (S.lo > 0) lines1.push(`🟢 Ortalama R'nin aralığı tamamen pozitif: maliyetler sonrası bu dönemde kazandırıyor.`);
    }

    // --- dilimler
    const tbl = [];
    const hdr = `${'Dilim'.padEnd(17)}${'n'.padStart(6)}${'R'.padStart(8)}${'fark'.padStart(8)}${'TP1'.padStart(6)}`;
    tbl.push(hdr);
    const addLine = (label, sel) => {
        if (!sel.length) return;
        const s = btSummarize(sel, false);
        tbl.push(`${label.padEnd(17)}${String(s.n).padStart(6)}${btFr(s.mean).padStart(8)}${btFr(s.edge).padStart(8)}${btPc(s.hit).padStart(6)}`);
    };
    addLine('Long', live.filter(r => r[BC.d] === 1));
    addLine('Short', live.filter(r => r[BC.d] === -1));
    addLine('MAJOR', live.filter(r => r[BC.g] === 0));
    addLine('VOLATILE_ALT', live.filter(r => r[BC.g] === 2));
    addLine('BTC 7g yatay', live.filter(r => r[BC.reg] === 0));
    addLine('BTC 7g yükseliş', live.filter(r => r[BC.reg] === 1));
    addLine('BTC 7g düşüş', live.filter(r => r[BC.reg] === 2));
    addLine('ADX>=26 (güçlü)', live.filter(r => r[BC.str] === 1));
    addLine('Süpürme (sweep)', live.filter(r => r[BC.sw] === 1));
    addLine('Hacim >=1.25x', live.filter(r => r[BC.sp] === 1));
    const monthMap = new Map();
    for (const r of live) { const m = new Date(r[BC.t] * 1000).toISOString().slice(0, 7); if (!monthMap.has(m)) monthMap.set(m, []); monthMap.get(m).push(r); }
    for (const m of Array.from(monthMap.keys()).sort()) addLine(m, monthMap.get(m));
    const lines2 = [`<b>2) DİLİMLER</b> <i>(canlı kurallara uyanlar; fark = sinyal − rastgele, R cinsinden)</i>`, `<pre>${tbl.join('\n')}</pre>`];

    // --- filtre değeri
    const ft = [`${'Filtre kaldırılsaydı'.padEnd(21)}${'n'.padStart(6)}${'R'.padStart(8)}${'fark'.padStart(8)}`];
    const addF = (label, sel) => {
        if (!sel.length) return;
        const s = btSummarize(sel, false);
        ft.push(`${label.padEnd(21)}${String(s.n).padStart(6)}${btFr(s.mean).padStart(8)}${btFr(s.edge).padStart(8)}`);
    };
    const only = (bit) => rows.filter(r => r[BC.rej] === bit);
    addF('Canlı (referans)', live);
    addF('1H trend/momentum', only(16));
    addF('4H mum baskısı', only(32));
    addF('Testere (ADX düşük)', only(2));
    addF('Ölü hacim', only(1));
    addF('Göreli zayıflık (RS)', only(8));
    addF('Kalite eşiği', only(64));
    addF('Aşırı hacim >=2x', rows.filter(r => r[BC.rej] === 0 && r[BC.blk] === 1));
    addF('MEME grubu', rows.filter(r => r[BC.rej] === 0 && r[BC.blk] === 2));
    addF('Çok filtre elenen', rows.filter(r => r[BC.rej] !== 0 && (r[BC.rej] & (r[BC.rej] - 1)) !== 0));
    const lines3 = [`<b>3) FİLTRE DEĞERİ</b> <i>(bir filtre tek başına eleseydi bu işlemler açılırdı; R'leri canlıdan iyiyse o filtre değer katmıyor demektir)</i>`, `<pre>${ft.join('\n')}</pre>`];

    // --- kasa simülasyonu
    const P = btPortfolio(out.live, 1000);
    const lines4 = [];
    lines4.push(`<b>4) KASA SİMÜLASYONU</b> <i>(limit ${maxTotalActiveTrades}/${maxSameSideTrades}, işlem başı kasanın %${FLAT_MARGIN_PCT}'i x${FLAT_LEVERAGE}, bileşik, $1000 başlangıç)</i>`);
    lines4.push(`• Açılan: ${P.n} işlem | limite takılan: ${P.skipped}`);
    lines4.push(`• Son kasa: <b>$${P.final.toFixed(0)}</b> (${btFr(P.ret * 100, 1)}%) | En düşük: $${P.minBal.toFixed(0)}`);
    lines4.push(`• En büyük düşüş: %${(P.maxDD * 100).toFixed(1)} | En kötü gün: %${(P.worstDay * 100).toFixed(1)} | Toplam R: ${btFr(P.sumR, 1)}`);
    lines4.push('');
    lines4.push(`<b>Sınırlar:</b> fonlama, uzun/kısa oranı, açık pozisyon ve BTC dominansı geçmişte yok (test edilmedi; kalite puanında uzun/kısa +1 varsayıldı). Çıkışlar 5 dk mumla simüle edilir: mum içi sıra kestirimi ve fitil algısı canlıdan farklı olabilir. Giriş = sinyal mumunun kapanışı.`);
    return { parts: [lines1.join('\n'), lines2.join('\n'), lines3.join('\n'), lines4.join('\n')], S, P };
}

// ---------- Telegram: ilerleme mesajı ve ikili dosya gönderimi ----------
async function btProgress(force) {
    const now = Date.now();
    if (!BTS.msgId) return;
    if (!force && now - BTS.lastEdit < 25000) return;
    BTS.lastEdit = now;
    const el = Math.round((now - BTS.startedAt) / 1000);
    const frac = BTS.total ? Math.min(1, BTS.done / BTS.total) : 0;
    const filled = Math.round(frac * 12);
    const bar = '█'.repeat(filled) + '░'.repeat(12 - filled);
    const eta = (frac > 0.05 && frac < 1) ? ` | kalan ~${Math.max(1, Math.round(el * (1 - frac) / frac / 60))} dk` : '';
    const text = `🧪 <b>BACKTEST ÇALIŞIYOR</b>\n${bar} ${BTS.done}/${BTS.total}\n📌 ${btEsc(BTS.phase)}\n⏱ ${Math.floor(el / 60)} dk ${el % 60} sn${eta}\n🧮 Bulunan tetik: ${BTS.found || 0}\n\n<i>Durdurmak için: /backtest iptal</i>`;
    try { await telegramApiCall('editMessageText', { chat_id: CHAT_ID, message_id: BTS.msgId, text, parse_mode: 'HTML' }); } catch (e) {}
}

function btSendDocument(filename, buf, caption, mime) {
    return new Promise((resolve) => {
        const boundary = '----scalppro' + Date.now();
        const field = (n, v) => `--${boundary}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}\r\n`;
        let head = field('chat_id', CHAT_ID);
        if (caption) head += field('caption', caption);
        head += `--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`;
        const body = Buffer.concat([Buffer.from(head, 'utf8'), buf, Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')]);
        const req = https.request({
            hostname: 'api.telegram.org', port: 443, path: `/bot${TELEGRAM_TOKEN}/sendDocument`, method: 'POST',
            headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': body.length },
            timeout: 120000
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

// Bir coinin 5 dk ızgarasından 15m/1H/4H satırlarını ve işlem bağlamını (cx) kurar
function btBuildCx(g, gridStart, nBars, btc, rEvalFrom) {
    const nRows15 = Math.floor(nBars / 3);
    const a15 = btAgg(g, 3, gridStart), a1 = btAgg(g, 12, gridStart), a4 = btAgg(g, 48, gridStart);
    const rLast = Math.floor((g.last - (BT_HOLD_BARS - 1)) / 3) - 1;
    return {
        g, gridStart, btc, rows15: a15.rows, firstRow15: a15.firstRow, rows1h: a1.rows, first1h: a1.firstRow, rows4h: a4.rows, first4h: a4.firstRow,
        cols15: btCols(a15.rows, nRows15), rEvalFrom, rEvalTo: rLast, rMinRandom: a15.firstRow + 1, rMaxRandom: rLast
    };
}

// ---------- Ana akış ----------
async function btRun(months, replyToId) {
    BTS.running = true; BTS.cancel = false; BTS.timedOut = false; BTS.startedAt = Date.now(); BTS.lastEdit = 0;
    BTS.phase = 'hazırlık'; BTS.done = 0; BTS.total = 0; BTS.found = 0;
    BTS.srcOrder = ['bybit', 'binance', 'vision']; BTS.srcOk = {}; BTS.srcFail = {};
    try {
        const first = await sendTelegramMessage(`🧪 <b>BACKTEST BAŞLADI</b> (${months} ay, ${TARGET_COINS.length} coin)\nGeçmiş 5 dk mumları indirilip bot kuralları birebir çalıştırılacak ve rastgele girişlerle kıyaslanacak.\n⏳ Tahmini süre: sunucu hızına göre 10-60 dk (en fazla 90 dk). Bot bu sırada normal çalışmaya devam eder.\n\n<i>Durdurmak için: /backtest iptal</i>`, replyToId);
        BTS.msgId = first && first.message_id ? first.message_id : null;

        const endMs = Math.floor(Date.now() / BT_SLOT) * BT_SLOT;
        const evalStart = endMs - months * 30 * 86400000;
        const H4 = 4 * 3600000;
        const gridStart = Math.floor((evalStart - BT_WARMUP_MS) / H4) * H4;
        const nBars = Math.floor((endMs - gridStart) / BT_STEP);
        const nRows15 = Math.floor(nBars / 3);
        const rEvalFrom = Math.ceil((evalStart - gridStart) / BT_SLOT) - 1;

        BTS.phase = 'BTC verisi indiriliyor (referans)';
        BTS.total = TARGET_COINS.length + 1;
        await btProgress(true);
        const gb = await btFetchCoin('BTCUSDT', gridStart, nBars, endMs - BT_STEP);
        if (BTS.cancel) return await btFinishCancelled();
        if (!gb) throw new Error('BTC verisi indirilemedi (Bybit ve Binance erişilemiyor olabilir)');
        if (gb.last < nBars - 400) throw new Error('BTC verisi eksik veya eski');
        const btc = btBuildBtc(gb);
        BTS.done = 1;

        const out = { rows: [], live: [] };
        const missing = [];
        let okCount = 0, nextIdx = 0;
        BTS.phase = 'coin verileri indiriliyor ve sinyaller hesaplanıyor';
        const worker = async () => {
            while (!BTS.cancel) {
                const i = nextIdx++;
                if (i >= TARGET_COINS.length) return;
                const sym = TARGET_COINS[i];
                try {
                    const g = sym === 'BTCUSDT' ? gb : await btFetchCoin(sym, gridStart, nBars, endMs - BT_STEP);
                    if (BTS.cancel && !BTS.timedOut) return;
                    if (!g) {
                        missing.push(sym.replace('USDT', ''));
                    } else {
                        const cx = btBuildCx(g, gridStart, nBars, btc, rEvalFrom);
                        const grp = COIN_ASSIGNMENTS[sym] || 'VOLATILE_ALT';
                        const before = out.rows.length;
                        await btProcessCoin(cx, i, sym, grp, out);
                        BTS.found += out.rows.length - before;
                        okCount++;
                    }
                } catch (e) {
                    console.error('Backtest coin hatası', sym, e && e.message);
                    missing.push(sym.replace('USDT', '') + '(hata)');
                }
                BTS.done++;
                await btProgress(false);
                if (Date.now() - BTS.startedAt > BT_MAX_RUN_MS) { BTS.timedOut = true; BTS.cancel = true; }
                await btYield();
            }
        };
        await Promise.all([worker(), worker(), worker()]);
        if (BTS.cancel && !BTS.timedOut) return await btFinishCancelled();

        BTS.phase = 'rapor hazırlanıyor';
        BTS.done = BTS.total;
        await btProgress(true);
        await btYield();
        const meta = { months, evalStart, endMs, okCount, totalCount: TARGET_COINS.length, missing, srcOk: BTS.srcOk, timedOut: BTS.timedOut, elapsedMs: Date.now() - BTS.startedAt };
        if (out.rows.length === 0) throw new Error('Hiç sinyal üretilemedi; veri alınamamış olabilir');
        out.rows.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]));   // coin bitiş sırasından bağımsız, tekrarlanabilir rapor/dosya
        const rep = btBuildReport(out, meta);
        for (const part of rep.parts) { await sendTelegramMessage(part, null, true); await sleep(400); }

        const payload = { v: 'bt1', created: new Date().toISOString(), months, evalStart, endMs, syms: TARGET_COINS, cols: BT_COLS, types: BT_TYPE_NAMES, missing, rows: out.rows };
        let buf = Buffer.from(JSON.stringify(payload), 'utf8');
        let fname = `backtest_${months}ay_${btDate(endMs)}.json`;
        let mime = 'application/json';
        if (buf.length > 15 * 1024 * 1024) { buf = zlib.gzipSync(buf); fname += '.gz'; mime = 'application/gzip'; }
        const sent = await btSendDocument(fname, buf, `📎 Backtest ham verisi (${out.rows.length} kayıt). Detaylı inceleme için bu dosyayı sohbete gönderin.`, mime);
        if (!sent) await sendTelegramMessage(`⚠️ Backtest dosyası gönderilemedi (boyut: ${(buf.length / 1048576).toFixed(1)} MB). Rapor yine de yukarıda.`);
        if (BTS.msgId) { try { await telegramApiCall('editMessageText', { chat_id: CHAT_ID, message_id: BTS.msgId, text: `✅ <b>BACKTEST TAMAMLANDI</b> (${Math.round((Date.now() - BTS.startedAt) / 60000)} dk). Rapor aşağıda.`, parse_mode: 'HTML' }); } catch (e) {} }
    } catch (e) {
        console.error('Backtest hatası:', e && e.message);
        await sendTelegramMessage(`⚠️ <b>Backtest durdu:</b> ${btEsc(e && e.message ? e.message : 'bilinmeyen hata')}\nCanlı bot etkilenmedi. Tekrar denemek için /backtest yazın.`);
    } finally {
        BTS.running = false; BTS.cancel = false; BTS.msgId = null;
    }
}

async function btFinishCancelled() {
    if (BTS.msgId) { try { await telegramApiCall('editMessageText', { chat_id: CHAT_ID, message_id: BTS.msgId, text: `🛑 <b>BACKTEST İPTAL EDİLDİ.</b>`, parse_mode: 'HTML' }); } catch (e) {} }
    await sendTelegramMessage(`🛑 Backtest iptal edildi.`);
}

// /backtest, /backtest 12, /backtest iptal, /backtest durum
async function btHandleCommand(rawTxt, msgId) {
    const parts = rawTxt.trim().split(/\s+/);
    const arg = normalizeCommandText(parts[1] || '');
    if (arg === 'iptal' || arg === 'dur' || arg === 'durdur') {
        if (!BTS.running) return sendTelegramMessage(`ℹ️ Çalışan backtest yok.`, msgId);
        BTS.cancel = true;
        return sendTelegramMessage(`🛑 Backtest durduruluyor...`, msgId);
    }
    if (arg === 'durum') {
        if (!BTS.running) return sendTelegramMessage(`ℹ️ Çalışan backtest yok. Başlatmak için: <b>/backtest</b>`, msgId);
        BTS.lastEdit = 0;
        return btProgress(true);
    }
    if (DXS.running) return sendTelegramMessage(`⏳ Veri aktarımı çalışıyor; bitince <b>/backtest</b> yazın (iki iş aynı anda çalışmaz). Durum: <b>/veri durum</b>`, msgId);
    if (BTS.running) return sendTelegramMessage(`⏳ Backtest zaten çalışıyor (${BTS.done}/${BTS.total}). Durum: <b>/backtest durum</b> | Durdurmak: <b>/backtest iptal</b>`, msgId);
    let months = parseInt(arg, 10);
    if (!(months >= 1)) months = 6;
    months = Math.min(12, months);
    btRun(months, msgId).catch(e => console.error('btRun', e && e.message));   // beklemeden arka planda çalışır
}

// ==========================================
// 11. VERİ DIŞA AKTARIMI (/veri)
// ==========================================
// Amaç: bu sunucu borsalara erişebildiği için geçmiş fiyat (OHLCV), fonlama, açık pozisyon ve uzun/kısa oranı verisini
// indirir ve sohbete sıkıştırılmış bir dosya (.zip) olarak gönderir. Dosya başka bir ortamda (botu yeniden yüklemeden)
// strateji fikirlerini hızlıca sınamak için kullanılır. Canlı akışa dokunmaz (kasa, kayıt, açık işlemler değişmez).
// Aynı anda tek /veri veya /backtest çalışır. Zip içindeki tek dosya ("SPV1"):
//   4 bayt 'SPV1' | 4 bayt başlık uzunluğu (uint32 LE) | JSON başlık (UTF-8, boşlukla doldurulmuş) |
//   ohlcv[nSym][5][nBars] | oi[nSym][nEx] | ls[nSym][nEx]  (hepsi float32 LE; o,h,l,c,v; NaN = veri yok; buyRatio 0-1)
// Sıkıştırma verimi için her float32 bölümü "bayt düzlemlerine" ayrılmıştır: önce tüm sayıların 0. baytı, sonra 1. baytı, 2. ve 3. (başlıkta shuffle: 4).
const DX_MAX_RUN_MS = 100 * 60 * 1000;          // güvenlik: en fazla 100 dk
const DX_MAX_FILE = 24 * 1024 * 1024;           // tek dosya üst sınırı (sohbete yükleme sınırının altında kalmak için); aşarsa coinler bölünür
const DX_PACKETS = {
    A: { id: 'A', title: 'İnce paket', stepMin: 15, months: 6, exMin: 60 },     // 15 dk mum x 6 ay; ek seriler saatlik
    B: { id: 'B', title: 'Uzun paket', stepMin: 60, months: 24, exMin: 240 },   // 1 saat mum x 24 ay; ek seriler 4 saatlik
    C: { id: 'C', title: 'Günlük paket', stepMin: 1440, months: 72, exMin: 1440 } // 1 gün mum x 6 yıl; ek seriler günlük (uzun dönem, farklı piyasa rejimleri için)
};
const DX_BYBIT_IV = { 1440: 'D' };
const DX_BINANCE_IV = { 5: '5m', 15: '15m', 30: '30m', 60: '1h', 120: '2h', 240: '4h', 1440: '1d' };
const DX_EX_IV = { 5: '5min', 15: '15min', 30: '30min', 60: '1h', 240: '4h', 1440: '1d' };
const DXS = { running: false, cancel: false, timedOut: false, startedAt: 0, msgId: null, lastEdit: 0, phase: '', done: 0, total: 0, srcOk: {}, srcFail: {}, srcOrder: [] };

async function dxGetRetry(url) {
    for (let a = 0; a < 4; a++) {
        if (DXS.cancel) return null;
        const r = await btGet(url, 15000);
        if (r.status === 200 && r.json) {
            if (r.json.retCode === 10006 || r.json.retCode === 10016 || r.json.retCode === 10018) { await sleep(2000 * (a + 1)); continue; }   // Bybit: istek sınırı / geçici hata
            return r;
        }
        if (r.status === 403 || r.status === 451) { if (a >= 1) return r; await sleep(1000); continue; }
        if (r.status === 429 || r.status === 418) { await sleep(1500 * (a + 1) * (a + 1)); continue; }
        if (r.status >= 400 && r.status < 500) return r;
        await sleep(500 * (a + 1));
    }
    return null;
}

// Sondan başa 1000 mumluk sabit pencerelerle çeker; doğrudan float32 sütunlarına yazar. Eklenen mum sayısı, kaynak hatalıysa -1.
async function dxFetchKlines(symbol, src, stepMin, gridStart, nBars, endBarMs, cols) {
    const stepMs = stepMin * 60000, W = 1000;
    const spotSym = symbol.startsWith('1000') ? symbol.replace(/^1000/, '') : symbol;
    const mult = (symbol.startsWith('1000') && !spotSym.startsWith('1000')) ? 1000 : 1;
    let wEnd = endBarMs, gotAny = false, emptyStreak = 0, total = 0;
    for (let page = 0; page < 400; page++) {
        if (DXS.cancel) return -1;
        const wStart = Math.max(gridStart, wEnd - (W - 1) * stepMs);
        let list = null, m = 1, vm = 1;
        if (src === 'bybit') {
            const r = await dxGetRetry(`https://api.bybit.com/v5/market/kline?category=linear&symbol=${symbol}&interval=${DX_BYBIT_IV[stepMin] || stepMin}&start=${wStart}&end=${wEnd}&limit=${W}`);
            if (!r || !r.json || r.json.retCode !== 0 || !r.json.result || !Array.isArray(r.json.result.list)) return -1;
            list = r.json.result.list;
        } else if (src === 'binance') {
            const r = await dxGetRetry(`https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${DX_BINANCE_IV[stepMin]}&startTime=${wStart}&endTime=${wEnd}&limit=${W}`);
            if (!r || !Array.isArray(r.json)) return -1;
            list = r.json;
        } else {
            const r = await dxGetRetry(`https://data-api.binance.vision/api/v3/klines?symbol=${spotSym}&interval=${DX_BINANCE_IV[stepMin]}&startTime=${wStart}&endTime=${wEnd}&limit=${W}`);
            if (!r || !Array.isArray(r.json)) return -1;
            list = r.json; m = mult; vm = 1 / mult;
        }
        let added = 0;
        for (const k of list) {
            const t = Number(k[0]);
            if (!(t >= wStart && t <= wEnd)) continue;
            const idx = (t - gridStart) / stepMs;
            if (idx < 0 || idx >= nBars || idx !== Math.floor(idx)) continue;
            const o = +k[1] * m, h = +k[2] * m, l = +k[3] * m, c = +k[4] * m, v = +k[5] * vm;
            if (!(h >= l) || !(o > 0) || !(c > 0) || !(v >= 0)) continue;
            if (!Number.isNaN(cols.c[idx])) continue;       // 1 mumluk bindirmeden gelen çift kayıt
            cols.o[idx] = o; cols.h[idx] = h; cols.l[idx] = l; cols.c[idx] = c; cols.v[idx] = v; added++;
        }
        total += added;
        if (list.length === 0) {
            emptyStreak++;
            if ((gotAny && emptyStreak >= 2) || emptyStreak >= 3) break;   // listelenmeden önceki döneme ulaşıldı (ya da coin yok)
        } else { gotAny = true; emptyStreak = 0; }
        if (wStart <= gridStart) break;
        wEnd = wStart;
        await sleep(src === 'bybit' ? 50 : 120);
    }
    return total;
}

// Fonlama oranı geçmişi (Bybit): yalnız endTime verilir, 200'lük sayfalarla geriye gidilir. [[ms, oran], ...] artan sırada.
async function dxFetchFunding(symbol, startMs, endMs) {
    const out = [];
    let end = endMs;
    for (let page = 0; page < 80; page++) {
        if (DXS.cancel) break;
        const r = await dxGetRetry(`https://api.bybit.com/v5/market/funding/history?category=linear&symbol=${symbol}&endTime=${end}&limit=200`);
        if (!r || !r.json || r.json.retCode !== 0 || !r.json.result || !Array.isArray(r.json.result.list)) break;
        const list = r.json.result.list;
        if (list.length === 0) break;
        let oldest = Infinity;
        for (const it of list) {
            const t = Number(it.fundingRateTimestamp), f = Number(it.fundingRate);
            if (!(t > 0) || Number.isNaN(f)) continue;
            if (t < oldest) oldest = t;
            if (t >= startMs && t <= endMs) out.push([t, f]);
        }
        if (!(oldest < Infinity) || oldest <= startMs || list.length < 200) break;
        end = oldest - 1;
        await sleep(50);
    }
    out.sort((a, b) => a[0] - b[0]);
    const res = [];
    let last = -1;
    for (const x of out) if (x[0] !== last) { res.push(x); last = x[0]; }
    return res;
}

// Açık pozisyon (kind='oi') veya hesap uzun oranı (kind='ls', buyRatio) serisi: arr[offset + j], j = ek ızgara indeksi.
// Eklenen nokta sayısı; ilk sayfada hata/yanıtsızlık varsa -1.
async function dxFetchSeries(kind, symbol, exMin, exGridStart, nEx, arr, offset) {
    const stepMs = exMin * 60000, iv = DX_EX_IV[exMin];
    const per = kind === 'oi' ? 200 : 500;
    let wEnd = exGridStart + (nEx - 1) * stepMs, gotAny = false, emptyStreak = 0, total = 0;
    for (let page = 0; page < 200; page++) {
        if (DXS.cancel) return total;
        const wStart = Math.max(exGridStart, wEnd - (per - 1) * stepMs);
        const url = kind === 'oi'
            ? `https://api.bybit.com/v5/market/open-interest?category=linear&symbol=${symbol}&intervalTime=${iv}&startTime=${wStart}&endTime=${wEnd}&limit=${per}`
            : `https://api.bybit.com/v5/market/account-ratio?category=linear&symbol=${symbol}&period=${iv}&startTime=${wStart}&endTime=${wEnd}&limit=${per}`;
        const r = await dxGetRetry(url);
        if (!r || !r.json || r.json.retCode !== 0 || !r.json.result || !Array.isArray(r.json.result.list)) return page === 0 ? -1 : total;
        const list = r.json.result.list;
        for (const it of list) {
            const t = Number(it.timestamp);
            const val = kind === 'oi' ? Number(it.openInterest) : Number(it.buyRatio);
            if (!(t > 0) || Number.isNaN(val)) continue;
            const j = Math.floor((t - exGridStart) / stepMs);
            if (j < 0 || j >= nEx) continue;
            if (Number.isNaN(arr[offset + j])) total++;
            arr[offset + j] = val;
        }
        if (list.length === 0) {
            emptyStreak++;
            if ((gotAny && emptyStreak >= 2) || emptyStreak >= 3) break;
        } else { gotAny = true; emptyStreak = 0; }
        if (wStart <= exGridStart) break;
        wEnd = wStart;
        await sleep(50);
    }
    return total;
}

function dxMakeCtx(packet, nowMs) {
    const stepMs = packet.stepMin * 60000, exMs = packet.exMin * 60000;
    const endMs = Math.floor(nowMs / stepMs) * stepMs;                      // oluşmakta olan mum hariç
    const gridStart = Math.floor((endMs - packet.months * 30 * 86400000) / stepMs) * stepMs;
    const nBars = Math.floor((endMs - gridStart) / stepMs);
    const exGridStart = Math.floor(gridStart / exMs) * exMs;
    const nEx = Math.ceil((endMs - exGridStart) / exMs);
    const syms = TARGET_COINS.slice();
    const nSym = syms.length;
    const ohlcv = new Float32Array(nSym * 5 * nBars); ohlcv.fill(NaN);
    const oi = new Float32Array(nSym * nEx); oi.fill(NaN);
    const ls = new Float32Array(nSym * nEx); ls.fill(NaN);
    return { packet, minBars: Math.max(10, Math.min(100, Math.floor(nBars * 0.01))), stepMs, endMs, gridStart, nBars, exMs, exGridStart, nEx, syms, nSym, ohlcv, oi, ls, funding: {}, src: new Array(nSym).fill(null), has: { oi: new Uint8Array(nSym), ls: new Uint8Array(nSym), fr: new Uint8Array(nSym) } };
}
function dxCols(ctx, i) {
    const n = ctx.nBars, a = ctx.ohlcv, b = i * 5 * n;
    return { o: a.subarray(b, b + n), h: a.subarray(b + n, b + 2 * n), l: a.subarray(b + 2 * n, b + 3 * n), c: a.subarray(b + 3 * n, b + 4 * n), v: a.subarray(b + 4 * n, b + 5 * n) };
}

// Bir coinin tüm verileri: mumlar (Bybit -> Binance Futures -> Binance Vision), sonra fonlama / açık pozisyon / uzun-kısa (Bybit)
async function dxFetchCoin(ctx, i) {
    const sym = ctx.syms[i], cols = dxCols(ctx, i);
    const order = DXS.srcOrder.filter(s => !((DXS.srcFail[s] || 0) >= 4 && !(DXS.srcOk[s] || 0)));
    for (const s of order) {
        if (DXS.cancel) return;
        const cnt = await dxFetchKlines(sym, s, ctx.packet.stepMin, ctx.gridStart, ctx.nBars, ctx.endMs - ctx.stepMs, cols);
        if (cnt >= ctx.minBars) { ctx.src[i] = s; DXS.srcOk[s] = (DXS.srcOk[s] || 0) + 1; break; }
        DXS.srcFail[s] = (DXS.srcFail[s] || 0) + 1;
        cols.o.fill(NaN); cols.h.fill(NaN); cols.l.fill(NaN); cols.c.fill(NaN); cols.v.fill(NaN);   // yarım kalan veriyi at, sonraki kaynağı dene
    }
    if (DXS.cancel) return;
    if (DXS.srcFail.bybit >= 4 && !(DXS.srcOk.bybit || 0)) return;      // Bybit erişilemiyorsa ek seriler alınamaz
    const fr = await dxFetchFunding(sym, ctx.gridStart - 8 * 3600000, ctx.endMs);
    if (fr.length) { ctx.funding[sym] = fr; ctx.has.fr[i] = 1; }
    if (DXS.cancel) return;
    const nOi = await dxFetchSeries('oi', sym, ctx.packet.exMin, ctx.exGridStart, ctx.nEx, ctx.oi, i * ctx.nEx);
    if (nOi > 0) ctx.has.oi[i] = 1;
    if (DXS.cancel) return;
    const nLs = await dxFetchSeries('ls', sym, ctx.packet.exMin, ctx.exGridStart, ctx.nEx, ctx.ls, i * ctx.nEx);
    if (nLs > 0) ctx.has.ls[i] = 1;
}

function dxCoverage(ctx) {
    const n = ctx.nBars, first = [], last = [], valid = [];
    for (let i = 0; i < ctx.nSym; i++) {
        const c = dxCols(ctx, i).c;
        let f = -1, l = -1, v = 0;
        for (let k = 0; k < n; k++) if (!Number.isNaN(c[k])) { if (f < 0) f = k; l = k; v++; }
        first.push(f); last.push(l); valid.push(v);
    }
    return { first, last, valid };
}

function dxHeader(ctx, idxList, cov, suffix) {
    const syms = idxList.map(i => ctx.syms[i]);
    const funding = {};
    for (const i of idxList) if (ctx.funding[ctx.syms[i]]) funding[ctx.syms[i]] = ctx.funding[ctx.syms[i]];
    return {
        v: 1, kind: 'scalppro-veri', paket: ctx.packet.id, parca: suffix || '', created: new Date().toISOString(),
        stepMs: ctx.stepMs, gridStartMs: ctx.gridStart, endMs: ctx.endMs, nBars: ctx.nBars,
        exStepMs: ctx.exMs, exGridStartMs: ctx.exGridStart, nEx: ctx.nEx,
        nSym: syms.length, syms, fields: ['o', 'h', 'l', 'c', 'v'], shuffle: 4,
        src: idxList.map(i => ctx.src[i]), firstBar: idxList.map(i => cov.first[i]), lastBar: idxList.map(i => cov.last[i]), nValid: idxList.map(i => cov.valid[i]),
        hasOI: idxList.map(i => ctx.has.oi[i]), hasLS: idxList.map(i => ctx.has.ls[i]), hasFunding: idxList.map(i => ctx.has.fr[i]),
        funding,
        layout: 'Başlıktan sonra (her bölüm bayt düzlemlerine ayrılmış: shuffle=4): ohlcv[nSym][5][nBars] float32 LE (o,h,l,c,v; NaN=yok); oi[nSym][nEx] float32 (açık pozisyon, coin adedi); ls[nSym][nEx] float32 (buyRatio 0-1). ' +
            'Mum açılış zamanı = gridStartMs + i*stepMs (UTC ms); ek seriler = exGridStartMs + j*exStepMs. funding: [[ms, oran], ...]. src = fiyat kaynağı; fonlama/açık pozisyon/uzun-kısa her zaman Bybit. 1000 önekli coinlerde Vision verisi sözleşme birimine ölçeklenmiştir.'
    };
}

// ---- Sıkıştırma yardımcıları: bayt düzlemlerine ayırma, CRC-32, tek dosyalı zip ----
function dxShuffleInto(f32, out, off) {
    const n = f32.length, src = new Uint8Array(f32.buffer, f32.byteOffset, n * 4);
    for (let i = 0, j = 0; i < n; i++, j += 4) { out[off + i] = src[j]; out[off + n + i] = src[j + 1]; out[off + 2 * n + i] = src[j + 2]; out[off + 3 * n + i] = src[j + 3]; }
}
let DX_CRC_TABLE = null;
async function dxCrc32(buf) {
    if (!DX_CRC_TABLE) {
        DX_CRC_TABLE = new Int32Array(256);
        for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); DX_CRC_TABLE[n] = c; }
    }
    const T = DX_CRC_TABLE, CH = 4 * 1024 * 1024;
    let crc = -1;
    for (let s = 0; s < buf.length; s += CH) {
        const e = Math.min(buf.length, s + CH);
        for (let i = s; i < e; i++) crc = (crc >>> 8) ^ T[(crc ^ buf[i]) & 255];
        await btYield();
    }
    return (crc ^ -1) >>> 0;
}
function dxZipOne(entryName, rawLen, crc, deflated, when) {
    const name = Buffer.from(entryName, 'utf8');
    const dosTime = ((when.getUTCHours() << 11) | (when.getUTCMinutes() << 5) | (when.getUTCSeconds() >> 1)) & 0xFFFF;
    const dosDate = (((when.getUTCFullYear() - 1980) << 9) | ((when.getUTCMonth() + 1) << 5) | when.getUTCDate()) & 0xFFFF;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(dosTime, 10); lh.writeUInt16LE(dosDate, 12); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(deflated.length, 18); lh.writeUInt32LE(rawLen, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x0800, 8); cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(dosTime, 12); cd.writeUInt16LE(dosDate, 14); cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(deflated.length, 20); cd.writeUInt32LE(rawLen, 24); cd.writeUInt16LE(name.length, 28);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(46 + name.length, 12); eocd.writeUInt32LE(30 + name.length + deflated.length, 16);
    return Buffer.concat([lh, name, deflated, cd, name, eocd]);
}

// Seçili coinleri tek bir zip dosyasına paketler (sıkıştırma iş parçacığında yapılır, ana döngüyü kilitlemez)
async function dxPack(ctx, idxList, cov, suffix, entryName) {
    const n = ctx.nBars, ne = ctx.nEx;
    let ohlcv = ctx.ohlcv, oi = ctx.oi, ls = ctx.ls;
    if (idxList.length !== ctx.nSym) {
        ohlcv = new Float32Array(idxList.length * 5 * n); oi = new Float32Array(idxList.length * ne); ls = new Float32Array(idxList.length * ne);
        idxList.forEach((si, k) => {
            ohlcv.set(ctx.ohlcv.subarray(si * 5 * n, (si + 1) * 5 * n), k * 5 * n);
            oi.set(ctx.oi.subarray(si * ne, (si + 1) * ne), k * ne);
            ls.set(ctx.ls.subarray(si * ne, (si + 1) * ne), k * ne);
        });
    }
    let hb = Buffer.from(JSON.stringify(dxHeader(ctx, idxList, cov, suffix)), 'utf8');
    const pad = (4 - ((8 + hb.length) % 4)) % 4;
    if (pad) hb = Buffer.concat([hb, Buffer.alloc(pad, 0x20)]);
    const raw = Buffer.allocUnsafe(8 + hb.length + 4 * (ohlcv.length + oi.length + ls.length));
    raw.write('SPV1', 0, 'ascii'); raw.writeUInt32LE(hb.length, 4); hb.copy(raw, 8);
    let off = 8 + hb.length;
    dxShuffleInto(ohlcv, raw, off); off += 4 * ohlcv.length; await btYield();
    dxShuffleInto(oi, raw, off); off += 4 * oi.length;
    dxShuffleInto(ls, raw, off);
    const crc = await dxCrc32(raw);
    const deflated = await new Promise((resolve, reject) => zlib.deflateRaw(raw, { level: 6 }, (e, b) => e ? reject(e) : resolve(b)));
    return dxZipOne(entryName, raw.length, crc, deflated, new Date());
}

async function dxSendPacked(ctx, idxList, cov, suffix, baseName, caption) {
    const stem = `${baseName}${suffix ? '_' + suffix : ''}`;
    const buf = await dxPack(ctx, idxList, cov, suffix, stem + '.bin');
    if (buf.length > DX_MAX_FILE && idxList.length > 1) {                // çok büyükse coinleri ikiye bölüp ayrı dosyalar gönder
        const h = Math.ceil(idxList.length / 2);
        const a = await dxSendPacked(ctx, idxList.slice(0, h), cov, suffix + 'a', baseName, caption);
        const b = await dxSendPacked(ctx, idxList.slice(h), cov, suffix + 'b', baseName, caption);
        return a.concat(b);
    }
    const fname = stem + '.zip', cap = caption + (suffix ? ` (parça ${suffix})` : '');
    let sent = await btSendDocument(fname, buf, cap, 'application/zip');
    if (!sent) { await sleep(3000); sent = await btSendDocument(fname, buf, cap, 'application/zip'); }
    return [{ fname, bytes: buf.length, ok: !!sent }];
}

async function dxProgress(force) {
    const now = Date.now();
    if (!DXS.msgId) return;
    if (!force && now - DXS.lastEdit < 25000) return;
    DXS.lastEdit = now;
    const el = Math.round((now - DXS.startedAt) / 1000);
    const frac = DXS.total ? Math.min(1, DXS.done / DXS.total) : 0;
    const filled = Math.round(frac * 12);
    const bar = '█'.repeat(filled) + '░'.repeat(12 - filled);
    const eta = (frac > 0.05 && frac < 1) ? ` | kalan ~${Math.max(1, Math.round(el * (1 - frac) / frac / 60))} dk` : '';
    const text = `📦 <b>VERİ AKTARIMI ÇALIŞIYOR</b>\n${bar} ${DXS.done}/${DXS.total}\n📌 ${btEsc(DXS.phase)}\n⏱ ${Math.floor(el / 60)} dk ${el % 60} sn${eta}\n\n<i>Durdurmak için: /veri iptal</i>`;
    try { await telegramApiCall('editMessageText', { chat_id: CHAT_ID, message_id: DXS.msgId, text, parse_mode: 'HTML' }); } catch (e) {}
}

// Tek paket: indir -> kapsam -> paketle -> gönder. Özet satırlarını döndürür.
async function dxRunPacket(packet, packetNo, packetCount) {
    DXS.srcOrder = ['bybit', 'binance', 'vision']; DXS.srcOk = {}; DXS.srcFail = {};
    const ctx = dxMakeCtx(packet, Date.now());
    const label = `Paket ${packet.id} (${packet.stepMin >= 1440 ? (packet.stepMin / 1440) + ' gün' : packet.stepMin >= 60 ? (packet.stepMin / 60) + ' saat' : packet.stepMin + ' dk'} mum × ${packet.months} ay)`;
    DXS.phase = `${label}: veriler indiriliyor`;
    await dxProgress(true);
    let nextIdx = 0;
    const doneSet = new Uint8Array(ctx.nSym);
    const worker = async () => {
        while (!DXS.cancel) {
            const i = nextIdx++;
            if (i >= ctx.nSym) return;
            try { await dxFetchCoin(ctx, i); doneSet[i] = 1; } catch (e) { console.error('Veri aktarımı coin hatası', ctx.syms[i], e && e.message); }
            DXS.done++;
            await dxProgress(false);
            if (Date.now() - DXS.startedAt > DX_MAX_RUN_MS) { DXS.timedOut = true; DXS.cancel = true; }
            await btYield();
        }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (DXS.cancel && !DXS.timedOut) return null;

    DXS.phase = `${label}: paketleniyor ve gönderiliyor`;
    await dxProgress(true);
    const cov = dxCoverage(ctx);
    const have = [], missing = [];
    for (let i = 0; i < ctx.nSym; i++) {
        if (ctx.src[i] && cov.valid[i] >= ctx.minBars) have.push(i); else missing.push(ctx.syms[i].replace('USDT', ''));
    }
    if (have.length === 0) throw new Error('Hiç fiyat verisi indirilemedi (borsalara erişilemiyor olabilir)');
    const srcCnt = {};
    for (const i of have) srcCnt[ctx.src[i]] = (srcCnt[ctx.src[i]] || 0) + 1;
    const short = have.filter(i => cov.valid[i] < 0.9 * ctx.nBars).length;
    const dateStr = new Date(ctx.endMs).toISOString().slice(0, 10);
    const baseName = `veri_${packet.id}_${packet.stepMin}dk_${packet.months}ay_${dateStr}`;
    const caption = `📎 Veri paketi ${packet.id} (${label.replace(/^Paket [A-Z] \(/, '').replace(/\)$/, '')}, ${have.length} coin). Bu dosyayı sohbete gönderin.`;
    const files = await dxSendPacked(ctx, have, cov, '', baseName, caption);
    const mb = (files.reduce((a, f) => a + f.bytes, 0) / 1048576).toFixed(1);
    const okAll = files.every(f => f.ok);
    let msg = `${okAll ? '✅' : '⚠️'} <b>${btEsc(label)}</b> ${okAll ? 'hazır' : 'dosya gönderilemedi'}\n`;
    msg += `Coin: <b>${have.length}/${ctx.nSym}</b> | Kaynak: ${Object.keys(srcCnt).map(s => `${s} ${srcCnt[s]}`).join(', ')}${short ? ` | kısa geçmiş: ${short}` : ''}\n`;
    msg += `Fonlama: ${ctx.has.fr.reduce((a, x) => a + x, 0)} | Açık pozisyon: ${ctx.has.oi.reduce((a, x) => a + x, 0)} | Uzun/kısa oranı: ${ctx.has.ls.reduce((a, x) => a + x, 0)} coin\n`;
    if (missing.length) msg += `⚠️ Verisi alınamayan: ${btEsc(missing.slice(0, 20).join(', '))}${missing.length > 20 ? '…' : ''}\n`;
    msg += `📦 ${files.length} dosya, toplam ${mb} MB${DXS.timedOut ? '\n⏱ Süre sınırı doldu: veri kısmi olabilir.' : ''}`;
    await sendTelegramMessage(msg);
    return { files, have: have.length, ok: okAll };
}

async function dxRun(which, replyToId) {
    DXS.running = true; DXS.cancel = false; DXS.timedOut = false; DXS.startedAt = Date.now(); DXS.lastEdit = 0; DXS.msgId = null;
    DXS.phase = 'hazırlık'; DXS.done = 0; DXS.total = TARGET_COINS.length * which.length;
    let allOk = true, any = false;
    try {
        const first = await sendTelegramMessage(`📦 <b>VERİ AKTARIMI BAŞLADI</b> (${which.map(w => 'Paket ' + w).join(' + ')}, ${TARGET_COINS.length} coin)\nGeçmiş fiyat, fonlama, açık pozisyon ve uzun/kısa oranı indirilip sıkıştırılmış dosya olarak buraya gönderilecek.\n⏳ Tahmini süre: sunucu hızına göre 15-60 dk. Bot bu sırada normal çalışmaya devam eder.\n\n<i>Durdurmak için: /veri iptal</i>`, replyToId);
        DXS.msgId = first && first.message_id ? first.message_id : null;
        let no = 0;
        for (const pid of which) {
            if (DXS.cancel) break;
            no++;
            const r = await dxRunPacket(DX_PACKETS[pid], no, which.length);
            if (r === null) break;
            any = true;
            if (!r.ok) allOk = false;
            if (DXS.timedOut) break;
        }
        if (DXS.cancel && !DXS.timedOut) {
            if (DXS.msgId) { try { await telegramApiCall('editMessageText', { chat_id: CHAT_ID, message_id: DXS.msgId, text: '🛑 <b>VERİ AKTARIMI İPTAL EDİLDİ.</b>', parse_mode: 'HTML' }); } catch (e) {} }
            await sendTelegramMessage('🛑 Veri aktarımı iptal edildi.');
        } else if (any) {
            const el = Math.round((Date.now() - DXS.startedAt) / 60000);
            if (DXS.msgId) { try { await telegramApiCall('editMessageText', { chat_id: CHAT_ID, message_id: DXS.msgId, text: `${allOk ? '✅' : '⚠️'} <b>VERİ AKTARIMI BİTTİ</b> (${el} dk)`, parse_mode: 'HTML' }); } catch (e) {} }
            await sendTelegramMessage(allOk ? `📥 Gelen dosyaların <b>hepsini</b> indirip bu sohbete (Claude'a) gönderin. Dosyaları (.zip) açmanıza gerek yok.` : `⚠️ Bazı dosyalar gönderilemedi. Tekrar denemek için <b>/veri</b> yazın (belirli paket: <b>/veri a</b>, <b>/veri b</b> veya <b>/veri c</b>).`);
        }
    } catch (e) {
        console.error('Veri aktarımı hatası:', e && e.message);
        await sendTelegramMessage(`⚠️ <b>Veri aktarımı durdu:</b> ${btEsc(e && e.message ? e.message : 'bilinmeyen hata')}\nCanlı bot etkilenmedi. Tekrar denemek için /veri yazın.`);
    } finally {
        DXS.running = false; DXS.cancel = false; DXS.msgId = null;
    }
}

async function dxHandleCommand(rawTxt, msgId) {
    const parts = rawTxt.trim().split(/\s+/);
    const arg = normalizeCommandText(parts[1] || '');
    if (arg === 'iptal' || arg === 'dur' || arg === 'durdur') {
        if (!DXS.running) return sendTelegramMessage(`ℹ️ Çalışan veri aktarımı yok.`, msgId);
        DXS.cancel = true;
        return sendTelegramMessage(`🛑 Veri aktarımı durduruluyor...`, msgId);
    }
    if (arg === 'durum') {
        if (!DXS.running) return sendTelegramMessage(`ℹ️ Çalışan veri aktarımı yok. Başlatmak için: <b>/veri</b>`, msgId);
        DXS.lastEdit = 0;
        return dxProgress(true);
    }
    if (DXS.running) return sendTelegramMessage(`⏳ Veri aktarımı zaten çalışıyor (${DXS.done}/${DXS.total}). Durum: <b>/veri durum</b> | Durdurmak: <b>/veri iptal</b>`, msgId);
    if (BTS.running) return sendTelegramMessage(`⏳ Backtest çalışıyor; bitince <b>/veri</b> yazın (iki iş aynı anda çalışmaz).`, msgId);
    let which = ['A', 'B', 'C'];
    if (arg === 'a' || arg === 'ince' || arg === 'kisa') which = ['A'];
    else if (arg === 'b' || arg === 'uzun') which = ['B'];
    else if (arg === 'c' || arg === 'gunluk') which = ['C'];
    dxRun(which, msgId).catch(e => console.error('dxRun', e && e.message));    // beklemeden arka planda çalışır
}

// ==========================================
// 12. KALABALIK TERSLEME: KÂĞIT ÜSTÜ TEST (/ls)
// ==========================================
// Fikir (geçmiş veri araştırmasından): Bybit'te hesapların çoğunun SHORT tuttuğu coinler sonraki haftalarda ortalamada daha iyi,
// çoğunun LONG tuttuğu coinler daha kötü gitti (2023-05 → 2026-12 geçmişinde; 2026'da zayıfladı, kanıt henüz kesin değil).
// Bu bölüm fikri GERÇEK PARA OLMADAN, canlı veriyle sınar: her 7 günde bir listeyi çıkarır ve sanal kasayı tutar.
//  - Emir VERMEZ, borsa anahtarı KULLANMAZ; yalnızca herkese açık fiyat / uzun-kısa oranı / fonlama verisini okur.
//  - Canlı sinyal motoruna, kasaya ve açık işlemlere DOKUNMAZ.
// İki sanal portföy yan yana izlenir (aynı kural, aynı fiyatlar):
//  TAM SEPET : araştırmadaki sepet. 4 ayar (son 3 veya 7 günün ort. oranı; en güncel veya 1 gün eski), her ayarda evrenin en düşük %20'si UZUN,
//              en yüksek %20'si KISA; 4 ayarın ağırlıkları ortalanır (yaklaşık 18+18 coin).
//  SADE LİSTE: 4 ortalamanın ortalamasına göre en düşük 8 coin UZUN, en yüksek 8 coin KISA (elle uygulaması kolay).
// Muhasebe: 7 gün al-tut (hafta içinde yeniden dengeleme yok), tek yön %0.07 maliyet (komisyon + kayma), Bybit fonlama ödemeleri dahil.
const LSP_FILE = path.join(DATA_DIR, 'ls_kagit_test.json');
const LSP_DAY = 86400000;
const LSP_CYCLE_MS = 7 * LSP_DAY;
const LSP_EQUITY0 = 1000;
const LSP_COST_SIDE = 0.0007;
const LSP_Q = 0.2;
const LSP_K = 8;
const LSP_MIN_N = 10;
const LSP_CFGS = [[0, 3], [0, 7], [1, 3], [1, 7]];     // [gecikme (0 = en güncel gün), pencere (gün)]
const LSP_MAX_SNAPS = 60;
const LSP_MAX_WEEKS = 300;
const LSP_GAP_MS = 40;                                   // istekler arası bekleme (Bybit istek sınırına saygı)
let lsp = null;                                          // test durumu (kalıcı)
let lspBusy = false;
let lspRetryAt = 0;
let lspFailCount = 0;
let lspRestoreFailed = false;
let lspLocalCorrupt = false;
let lspBackupSeq = 0;
let lspBackupRetryAt = 0;

// ---------- Saf hesaplar (borsa/ağ gerektirmez; ayrı test edilir) ----------
// Günlük etiketlerden ([[ts, oran], ...]) pencere ortalaması. Hücre = UTC gün. j0 = bugünün hücresi.
// lag=0: [j0-m+1 .. j0] ; lag=1: [j0-m .. j0-1]. Araştırmadaki kural: pencerede en az max(1, floor(m/2)) gözlem gerekir.
function lspWindowMean(labels, j0, lag, m) {
    const lo = j0 - lag - m + 1, hi = j0 - lag;
    let s = 0, c = 0;
    const seen = new Set();
    for (const [ts, v] of labels) {
        const j = Math.floor(ts / LSP_DAY);
        if (j < lo || j > hi || seen.has(j)) continue;
        seen.add(j); s += v; c++;
    }
    return c >= Math.max(1, Math.floor(m / 2)) ? s / c : null;
}

function lspMeansFor(labels, j0) {
    if (!Array.isArray(labels) || labels.length === 0) return null;
    return LSP_CFGS.map(([lag, m]) => lspWindowMean(labels, j0, lag, m));
}

const lspCmp = (a, b) => (a.s - b.s) || (a.sym < b.sym ? -1 : (a.sym > b.sym ? 1 : 0));

// coins: { SYM: { price, labels } }  ->  hedef ağırlıklar (brüt 1: uzun +0.5, kısa -0.5) ve evren satırları
function lspComputeTargets(coins, nowMs) {
    const j0 = Math.floor(nowMs / LSP_DAY);
    const rows = [];
    for (const sym of Object.keys(coins)) {
        const c = coins[sym];
        if (!c || !(c.price > 0)) continue;
        const means = lspMeansFor(c.labels, j0);
        let comb = null;
        if (means && means.every(v => v !== null)) comb = means.reduce((a, b) => a + b, 0) / 4;
        rows.push({ sym, price: c.price, means, comb });
    }
    const full = {};
    const nValid = [];
    let used = 0;
    for (let ci = 0; ci < LSP_CFGS.length; ci++) {
        const valid = rows.filter(r => r.means && r.means[ci] !== null).map(r => ({ sym: r.sym, s: -r.means[ci] }));
        nValid.push(valid.length);
        if (valid.length < LSP_MIN_N) continue;
        valid.sort(lspCmp);                                  // artan skor: en yüksek oran (KISA) başta, en düşük oran (UZUN) sonda
        const nq = Math.max(1, Math.round(valid.length * LSP_Q));
        for (const x of valid.slice(0, nq)) full[x.sym] = (full[x.sym] || 0) - 0.5 / nq;
        for (const x of valid.slice(valid.length - nq)) full[x.sym] = (full[x.sym] || 0) + 0.5 / nq;
        used++;
    }
    if (used > 0) for (const s of Object.keys(full)) full[s] /= used;
    for (const s of Object.keys(full)) if (Math.abs(full[s]) < 1e-15) delete full[s];
    const simple = {};
    const v2 = rows.filter(r => r.comb !== null).map(r => ({ sym: r.sym, s: -r.comb }));
    if (v2.length >= Math.max(LSP_MIN_N, 2 * LSP_K)) {
        v2.sort(lspCmp);
        for (const x of v2.slice(0, LSP_K)) simple[x.sym] = -0.5 / LSP_K;
        for (const x of v2.slice(v2.length - LSP_K)) simple[x.sym] = 0.5 / LSP_K;
    }
    return { full, simple, rows, nValid, used };
}

// Önceki haftanın evren kaydından (satır: [sym, fiyat, o30, o70, o31, o71]) kademe getirileri: düşük oran → yüksek oran, 5 eşit grup
function lspQuintiles(prevRows, prices) {
    const list = [];
    for (const r of prevRows) {
        const comb = (r[2] !== null && r[3] !== null && r[4] !== null && r[5] !== null) ? (r[2] + r[3] + r[4] + r[5]) / 4 : null;
        const pn = prices.get(r[0]);
        if (comb === null || !(pn > 0) || !(r[1] > 0)) continue;
        list.push({ s: comb, sym: r[0], ret: pn / r[1] - 1 });
    }
    if (list.length < 25) return null;
    list.sort((a, b) => (a.s - b.s) || (a.sym < b.sym ? -1 : 1));
    const g = [[], [], [], [], []];
    list.forEach((x, i) => g[Math.min(4, Math.floor(i * 5 / list.length))].push(x.ret));
    const med = (a) => { const b = a.slice().sort((x, y) => x - y); const n = b.length; return n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2; };
    return { m: g.map(a => a.reduce((x, y) => x + y, 0) / a.length), d: g.map(med), n: g.map(a => a.length) };
}

// Bir portföyün haftalık kapanışı: kâr/zarar + fonlama. fundMap: sym -> [[ts, oran], ...] (hafta içi ödemeler)
function lspSettle(pf, prices, fundMap) {
    let pnl = 0, fund = 0;
    const missing = [];
    for (const sym of Object.keys(pf.pos)) {
        const p = pf.pos[sym];
        let pn = prices.get(sym);
        if (!(pn > 0)) { pn = p.entry; missing.push(sym); }
        pnl += p.q * (pn - p.entry);
        const fl = fundMap.get(sym);
        if (fl && fl.length) { const pm = (p.entry + pn) / 2; for (const x of fl) fund += p.q * pm * x[1]; }
    }
    return { pnl, fund, missing };
}

// Hedef ağırlıklara geçiş: işlem hacmi (hedef nominal - eldeki nominal), maliyeti ve yeni pozisyonlar
function lspTrade(pf, targets, prices, eqBase) {
    let trade = 0;
    const newPos = {};
    const all = new Set([...Object.keys(pf.pos), ...Object.keys(targets)]);
    for (const s of all) {
        const pNow = prices.get(s);
        const px = pNow > 0 ? pNow : (pf.pos[s] ? pf.pos[s].entry : 0);
        const cur = pf.pos[s] ? pf.pos[s].q * px : 0;
        const tgt = (targets[s] || 0) * eqBase;
        trade += Math.abs(tgt - cur);
        if (targets[s] && pNow > 0) newPos[s] = { q: tgt / pNow, entry: pNow, w: targets[s] };
    }
    return { cost: trade * LSP_COST_SIDE, trade, newPos };
}

// ---------- Veri çekme (yalnız herkese açık Bybit uçları; fiyat için Binance yedeği) ----------
async function lspGetRetry(url) {
    for (let a = 0; a < 4; a++) {
        const r = await btGet(url, 15000);
        if (r.status === 200 && r.json) {
            if (r.json.retCode === 10006 || r.json.retCode === 10016 || r.json.retCode === 10018) { await sleep(2000 * (a + 1)); continue; }
            return r;
        }
        if (r.status === 429 || r.status === 418) { await sleep(1500 * (a + 1) * (a + 1)); continue; }
        if (r.status >= 400 && r.status < 500 && r.status !== 403) return r;
        await sleep(500 * (a + 1));
    }
    return null;
}

async function lspFetchPrices() {
    const m = new Map();
    const r = await lspGetRetry('https://api.bybit.com/v5/market/tickers?category=linear');
    if (r && r.json && r.json.retCode === 0 && r.json.result && Array.isArray(r.json.result.list)) {
        for (const it of r.json.result.list) { const p = parseFloat(it.lastPrice); if (it.symbol && p > 0) m.set(it.symbol, p); }
    }
    if (m.size >= 30) return m;
    m.clear();
    const b = await lspGetRetry('https://fapi.binance.com/fapi/v1/ticker/price');
    if (b && Array.isArray(b.json)) for (const it of b.json) { const p = parseFloat(it.price); if (it.symbol && p > 0) m.set(it.symbol, p); }
    return m;
}

// [[ts, buyRatio], ...] (yeniden eskiye). Coin Bybit'te yoksa [], istek başarısızsa null.
async function lspFetchLabels(sym) {
    const r = await lspGetRetry(`https://api.bybit.com/v5/market/account-ratio?category=linear&symbol=${sym}&period=1d&limit=14`);
    if (!r || !r.json) return null;
    if (r.json.retCode === 10001) return [];
    if (r.json.retCode !== 0 || !r.json.result || !Array.isArray(r.json.result.list)) return null;
    const out = [];
    for (const it of r.json.result.list) {
        const ts = Number(it.timestamp), v = Number(it.buyRatio);
        if (ts > 0 && v > 0.02 && v <= 1) out.push([ts, v]);
    }
    out.sort((a, b) => b[0] - a[0]);
    return out;
}

async function lspFetchFunding(sym, t0, t1) {
    const r = await lspGetRetry(`https://api.bybit.com/v5/market/funding/history?category=linear&symbol=${sym}&endTime=${t1}&limit=200`);
    if (!r || !r.json || r.json.retCode !== 0 || !r.json.result || !Array.isArray(r.json.result.list)) return null;
    const out = [];
    for (const it of r.json.result.list) {
        const ts = Number(it.fundingRateTimestamp), f = Number(it.fundingRate);
        if (ts > t0 && ts <= t1 && !Number.isNaN(f)) out.push([ts, f]);
    }
    return out;
}

async function lspPool(items, worker, conc = 4) {
    const out = new Array(items.length);
    let next = 0;
    const run = async () => {
        while (true) {
            const i = next++;
            if (i >= items.length) return;
            try { out[i] = await worker(items[i], i); } catch (e) { out[i] = null; }
            if (LSP_GAP_MS > 0) await sleep(LSP_GAP_MS);
        }
    };
    await Promise.all(Array.from({ length: Math.min(conc, items.length) }, run));
    return out;
}

// ---------- Durum, kalıcılık ----------
function lspNewPf() { return { equity: LSP_EQUITY0, peak: LSP_EQUITY0, maxDD: 0, pos: {} }; }
function lspNewState() {
    return { v: 1, active: true, createdAt: Date.now(), startedAt: 0, nextAt: Date.now() + 2 * 60000, savedAt: 0, backupPending: false,
        pf: { full: lspNewPf(), simple: lspNewPf() }, weeks: [], snaps: [], lastT: 0 };
}

function lspSaveLocal() {
    if (!lsp) return;
    try {
        lsp.savedAt = Date.now();
        const tmp = LSP_FILE + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(lsp), 'utf8');
        fs.renameSync(tmp, LSP_FILE);
    } catch (e) {}
}

function lspValidState(j) {
    return j && typeof j === 'object' && j.v === 1 && j.pf && j.pf.full && j.pf.simple && typeof j.pf.full.pos === 'object' && typeof j.pf.simple.pos === 'object' && Array.isArray(j.weeks) && Array.isArray(j.snaps);
}

function lspLoadLocal() {
    lspLocalCorrupt = false;
    try {
        if (fs.existsSync(LSP_FILE)) {
            let j = null;
            try { j = JSON.parse(fs.readFileSync(LSP_FILE, 'utf8')); } catch (e) {}
            if (lspValidState(j)) return j;
            lspLocalCorrupt = true;
            try { fs.renameSync(LSP_FILE, LSP_FILE + '.bozuk'); } catch (e) {}      // bozuk dosya silinmez, yan tarafa alınır
        }
    } catch (e) {}
    return null;
}

async function lspRestoreFromFileId(fileId) {
    try {
        if (!fileId) return null;
        const info = await fetchJSON(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`, {}, 8000);
        if (!info || !info.ok || !info.result || !info.result.file_path) return null;
        const j = await fetchJSON(`https://api.telegram.org/file/bot${TELEGRAM_TOKEN}/${info.result.file_path}`, {}, 20000);
        return lspValidState(j) ? j : null;
    } catch (e) {
        return null;
    }
}

// Yedek: durum dosyası sohbete belge olarak gönderilir; dosya kimliği bulut hafızaya yazılır (deploy sonrası geri yüklenir)
async function lspBackupToTelegram(caption) {
    if (!lsp) return false;
    const my = ++lspBackupSeq;
    lspBackupRetryAt = Date.now() + 10 * 60000;
    const body = JSON.stringify(Object.assign({}, lsp, { backupPending: false }));   // belgenin kendisi "yedeklendi" durumunda yazılır
    lsp.backupPending = true;
    lspSaveLocal();
    const res = await sendTelegramDocument('ls_kagit_test_yedek.json', body, caption);
    if (res && res.document && res.document.file_id) {
        if (my === lspBackupSeq && lsp) {                    // daha yeni bir yedek başladıysa onun sonucu geçerlidir
            lsBackupFileId = res.document.file_id;
            lsp.backupPending = false;
            lspSaveLocal();
            saveLocalFileOnly();
            await syncStateToTelegramCloud();
        }
        return true;
    }
    return false;
}

async function lspFlushBackup() {
    try { if (lsp && lsp.backupPending) await lspBackupToTelegram('💾 Kâğıt üstü test yedeği (deploy öncesi)'); } catch (e) {}
}

async function lspInit() {
    lsp = lspLoadLocal();
    if (!lsp && lsBackupFileId) {
        const j = await lspRestoreFromFileId(lsBackupFileId);
        if (j) { lsp = j; lspSaveLocal(); console.log(`🧪 Kâğıt üstü test yedekten geri yüklendi (${lsp.weeks.length} hafta)`); }
        else lspRestoreFailed = true;
    }
    if (lsp) {
        if (lsp.backupPending) lspBackupToTelegram('💾 Kâğıt üstü test yedeği').catch(() => {});
        return;
    }
    if (lspLocalCorrupt) lspRestoreFailed = true;
    if (lspRestoreFailed) {
        await sendTelegramMessage(`⚠️ <b>Kâğıt üstü test kaydı okunamadı</b> (${lspLocalCorrupt ? 'yerel dosya bozuk' : 'Telegram yedeği alınamadı'}).\nEski kaydı kaybetmemek için yeni test otomatik başlatılmadı. Yeni bir test başlatmak isterseniz: <b>/ls baslat</b>`);
        return;
    }
    lsp = lspNewState();            // ilk kurulum: otomatik başlar (ilk liste ~2 dk sonra; açılış taramasıyla çakışmasın)
    lspSaveLocal();
}

// ---------- Biçimlendirme ----------
const lspName = (s) => btEsc(String(s).replace(/USDT$/, ''));
const lspPct = (x, d = 2) => (x >= 0 ? '+' : '') + (x * 100).toFixed(d) + '%';
const lspUsd = (x) => '$' + x.toFixed(2);
const lsp2 = (n) => String(n).padStart(2, '0');
const lspTR = (t) => new Date(t + 3 * 3600000);          // Türkiye sabit UTC+3 (yaz saati yok); yerel ayar/ICU'ya bağlı değil
const lspDate = (t) => { const d = lspTR(t); return `${lsp2(d.getUTCDate())}.${lsp2(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${lsp2(d.getUTCHours())}:${lsp2(d.getUTCMinutes())}`; };
const lspShort = (t) => { const d = lspTR(t); return `${lsp2(d.getUTCDate())}.${lsp2(d.getUTCMonth() + 1)}`; };
const lspDur = (ms) => { const m = Math.max(0, Math.round(ms / 60000)); const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60); return d > 0 ? `${d} g ${h} sa` : `${h} sa ${m % 60} dk`; };

function lspSideLists(pf) {
    const L = [], S = [];
    for (const [sym, p] of Object.entries(pf.pos)) (p.q > 0 ? L : S).push([sym, p]);
    const key = (a, b) => (Math.abs(b[1].w) - Math.abs(a[1].w)) || (a[0] < b[0] ? -1 : 1);
    L.sort(key); S.sort(key);
    return { L, S };
}

// ---------- Haftalık yeniden dengeleme ----------
async function lspRebalance() {
    const st = lsp;                                           // bu çalışma sırasında kayıt nesnesi değiştirilirse (sıfırlama) işlem iptal edilir
    const now = Date.now();
    const prices = await lspFetchPrices();
    if (!prices || prices.size < 30) throw new Error('fiyatlar alınamadı');
    const universe = TARGET_COINS.filter(s => prices.has(s));
    const labelsArr = await lspPool(universe, (s) => lspFetchLabels(s));
    const coins = {};
    let fail = 0, withLs = 0;
    universe.forEach((s, i) => {
        const lab = labelsArr[i];
        if (lab === null || lab === undefined) { fail++; return; }
        coins[s] = { price: prices.get(s), labels: lab };
        if (lab.length) withLs++;
    });
    if (fail > universe.length * 0.4) throw new Error(`uzun/kısa oranı ${fail}/${universe.length} coin için alınamadı`);
    if (withLs < 30) throw new Error(`yeterli oran verisi yok (${withLs} coin)`);
    const T = lspComputeTargets(coins, now);
    if (T.used === 0 || Object.keys(T.full).length === 0) throw new Error('hedef liste kurulamadı (yetersiz veri)');
    if (Object.keys(T.simple).length === 0) throw new Error('sade liste kurulamadı (yetersiz veri)');

    const first = lsp.lastT === 0;
    const t0 = lsp.lastT;
    // önceki dönemin kapanışı: fonlama ödemeleri (yalnız eldeki coinler)
    const held = new Set([...Object.keys(lsp.pf.full.pos), ...Object.keys(lsp.pf.simple.pos)]);
    const fundMap = new Map();
    let fundMiss = 0;
    if (!first && held.size) {
        const hs = Array.from(held);
        const fr = await lspPool(hs, (s) => lspFetchFunding(s, t0, now));
        hs.forEach((s, i) => { if (fr[i]) fundMap.set(s, fr[i]); else fundMiss++; });
    }
    const rec = { n: lsp.weeks.length + 1, t0, t1: now, days: first ? 0 : (now - t0) / LSP_DAY, fundMiss, miss: [] };
    const pfNew = JSON.parse(JSON.stringify(lsp.pf));          // kopya üzerinde çalış; hata olursa gerçek kayıt bozulmaz
    for (const key of ['full', 'simple']) {
        const pf = pfNew[key];
        let r = { r: 0, pnl: 0, fund: 0, cost: 0 };
        const eq0 = pf.equity;
        let eq1 = eq0;
        if (!first) {
            const st = lspSettle(pf, prices, fundMap);
            eq1 = eq0 + st.pnl - st.fund;
            r.pnl = st.pnl; r.fund = st.fund;
            for (const s of st.missing) if (!rec.miss.includes(s)) rec.miss.push(s);
        }
        const tr = lspTrade(pf, T[key], prices, eq1);
        const eq2 = eq1 - tr.cost;
        r.cost = tr.cost; r.r = eq0 > 0 ? (eq2 / eq0 - 1) : 0; r.eq = eq2;
        r.nL = Object.values(tr.newPos).filter(p => p.q > 0).length; r.nS = Object.values(tr.newPos).filter(p => p.q < 0).length;
        r.turn = eq1 > 0 ? tr.trade / eq1 : 0;
        pf.pos = tr.newPos; pf.equity = eq2;
        if (eq2 > pf.peak) pf.peak = eq2;
        pf.maxDD = Math.min(pf.maxDD, eq2 / pf.peak - 1);
        rec[key] = r;
    }
    // ---- buradan sonrası await içermez: kayıt tek seferde işlenir ----
    if (lsp !== st) throw new Error('kayıt değiştirildi, işlem iptal edildi');
    lsp.pf = pfNew;
    if (!first) {
        const prev = lsp.snaps.length ? lsp.snaps[lsp.snaps.length - 1] : null;
        if (prev) {
            const q = lspQuintiles(prev.rows, prices);
            if (q) rec.q = q;
            const rets = [];
            for (const r of prev.rows) { const pn = prices.get(r[0]); if (pn > 0 && r[1] > 0) rets.push(pn / r[1] - 1); }
            if (rets.length) rec.ew = rets.reduce((a, b) => a + b, 0) / rets.length;
            const b = prev.rows.find(r => r[0] === 'BTCUSDT');
            if (b && prices.get('BTCUSDT') > 0) rec.btc = prices.get('BTCUSDT') / b[1] - 1;
        }
        lsp.weeks.push(rec);
        if (lsp.weeks.length > LSP_MAX_WEEKS) lsp.weeks.splice(0, lsp.weeks.length - LSP_MAX_WEEKS);
    } else {
        lsp.startedAt = now;
    }
    const rnd = (x, d) => (x === null || x === undefined) ? null : Math.round(x * 10 ** d) / 10 ** d;
    lsp.snaps.push({ t: now, rows: T.rows.map(r => [r.sym, r.price, ...(r.means ? r.means.map(v => rnd(v, 4)) : [null, null, null, null])]) });
    if (lsp.snaps.length > LSP_MAX_SNAPS) lsp.snaps.splice(0, lsp.snaps.length - LSP_MAX_SNAPS);
    lsp.lastT = now;
    if (first || now - lsp.nextAt > LSP_DAY) lsp.nextAt = now + LSP_CYCLE_MS;     // ilk kurulum ya da 1 günden uzun gecikme (kapalı kalma): takvim şimdiden başlar
    else { let n = lsp.nextAt + LSP_CYCLE_MS; while (n <= now) n += LSP_CYCLE_MS; lsp.nextAt = n; }   // kısa gecikme: haftalık takvimde kal
    lsp.backupPending = true;
    lspSaveLocal();
    try { await lspAnnounce(first, rec, T); } catch (e) { console.error('LS duyuru hatası:', e && e.message); }
    lspBackupToTelegram(first ? '💾 Kâğıt üstü test yedeği (başlangıç)' : `💾 Kâğıt üstü test yedeği (hafta ${rec.n})`).catch(() => {});
    return rec;
}

function lspListsText(T) {
    const sorted = (obj, sign) => Object.entries(obj).filter(([, w]) => w * sign > 0).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]) || (a[0] < b[0] ? -1 : 1));
    const lsOf = {};
    for (const r of T.rows) lsOf[r.sym] = r.comb;
    const fmt = (arr) => arr.map(([s]) => `${lspName(s)}${lsOf[s] !== null && lsOf[s] !== undefined ? ' ' + lsOf[s].toFixed(2) : ''}`).join(', ');
    return {
        sL: fmt(sorted(T.simple, 1)), sS: fmt(sorted(T.simple, -1)),
        nfL: Object.values(T.full).filter(w => w > 0).length, nfS: Object.values(T.full).filter(w => w < 0).length
    };
}

async function lspAnnounce(first, rec, T) {
    const L = lspListsText(T);
    const when = `Sonraki yeniden dengeleme: <b>${lspDate(lsp.nextAt)}</b> (TR saati)`;
    const lists = `📋 <b>SADE LİSTE (8+8)</b>: kasanın %50'si uzun, %50'si kısa (coin başına %6.25)\n🟢 <b>UZUN</b> (hesapların çoğu short): ${L.sL}\n🔴 <b>KISA</b> (hesapların çoğu long): ${L.sS}\n<i>Coinlerin yanındaki sayı: uzun hesap oranı (0.40 = hesapların %40'ı long).</i>\n\n📦 <b>TAM SEPET</b>: ${L.nfL} uzun + ${L.nfS} kısa coin (ağırlıklarla: <b>/ls liste</b>)`;
    if (first) {
        await sendTelegramMessage(`🧪 <b>KALABALIK TERSLEME: KÂĞIT ÜSTÜ TEST BAŞLADI</b>\n\nSanal kasa: ${lspUsd(LSP_EQUITY0)} (her portföy için ayrı). Emir verilmez, gerçek para kullanılmaz.\nHer 7 günde bir liste yenilenir; sonuç haftalık yazılır.\n${when}\n\n${lists}\n\n⚠️ <i>Araştırmada bu fikir 2023-2025'te işe yaramış, 2026'da zayıflamıştı. Haftalık dalgalanma (yaklaşık %3-4) beklenen ortalama kazançtan (yaklaşık %0.5/hafta) büyük olduğu için kısa sürede sonuç şanstan ayırt edilemez. Asıl bilgi birkaç ay sonra çıkar.</i>`);
        return;
    }
    const f = rec.full, s = rec.simple;
    const q = rec.q ? `\n📊 Kademe getirisi (düşük oran → yüksek oran): ${rec.q.m.map(x => lspPct(x, 1)).join(' | ')}\n<i>Beklenen: soldaki kademeler sağdakilerden iyi.</i>` : '';
    const bench = `BTC ${rec.btc !== undefined ? lspPct(rec.btc, 1) : '-'} | Evren ort. ${rec.ew !== undefined ? lspPct(rec.ew, 1) : '-'}`;
    const wk = lsp.weeks;
    const posRate = (k) => Math.round(wk.filter(w => w[k].r > 0).length / wk.length * 100);
    const tot = (k) => lspPct(lsp.pf[k].equity / LSP_EQUITY0 - 1, 1);
    const warn = [];
    if (rec.miss.length) warn.push(`⚠️ Fiyatı alınamayan coin: ${rec.miss.map(lspName).join(', ')} (kâr/zarar 0 sayıldı)`);
    if (rec.fundMiss) warn.push(`⚠️ ${rec.fundMiss} coinin fonlama kaydı alınamadı (0 sayıldı)`);
    if (rec.days > 8.5 || rec.days < 6.5) warn.push(`ℹ️ Bu dönem ${rec.days.toFixed(1)} gün sürdü.`);
    const short = wk.length < 26 ? `\n\n<i>Şu an ${wk.length} haftalık veri var: sonuçlar rastgele dalgalanmadan ayırt edilemez, aceleyle karar vermeyin.</i>` : '';
    await sendTelegramMessage(`🧪 <b>KALABALIK TERSLEME: HAFTA ${rec.n}</b> (${lspDate(rec.t0)} → ${lspDate(rec.t1)})\n\n📊 <b>Geçen hafta (net, maliyet + fonlama dahil)</b>\n• TAM SEPET: <b>${lspPct(f.r)}</b> | SADE LİSTE: <b>${lspPct(s.r)}</b>\n• ${bench}${q}\n\n💼 <b>Kasa:</b> TAM ${lspUsd(f.eq)} (${tot('full')}) | SADE ${lspUsd(s.eq)} (${tot('simple')})\n📈 ${wk.length} hafta: pozitif hafta oranı TAM %${posRate('full')} | SADE %${posRate('simple')} | en büyük düşüş TAM ${lspPct(lsp.pf.full.maxDD, 1)} | SADE ${lspPct(lsp.pf.simple.maxDD, 1)}\n${warn.length ? '\n' + warn.join('\n') + '\n' : ''}\n${lists}\n${when}${short}`);
}

// ---------- Zamanlayıcı ----------
async function lspTick() {
    if (!lsp) return;
    const now = Date.now();
    if (lsp.backupPending && !lspBusy && now >= lspBackupRetryAt) {      // başarısız yedek: 10 dakikada bir yeniden dene
        lspBackupRetryAt = now + 10 * 60000;
        lspBackupToTelegram('💾 Kâğıt üstü test yedeği (yeniden deneme)').catch(() => {});
    }
    if (!lsp.active || lspBusy) return;
    if (now < lsp.nextAt || now < lspRetryAt) return;
    lspBusy = true;
    try {
        await lspRebalance();
        lspFailCount = 0; lspRetryAt = 0;
    } catch (e) {
        lspFailCount++;
        lspRetryAt = Date.now() + Math.min(60, 5 * lspFailCount) * 60000;
        console.error('LS kâğıt test hatası:', e && e.message);
        if (lspFailCount === 1 || lspFailCount % 6 === 0) {
            await sendTelegramMessage(`⚠️ <b>Kâğıt üstü test:</b> liste hazırlanamadı (${btEsc(e && e.message ? e.message : 'bilinmeyen hata')}).\n${Math.min(60, 5 * lspFailCount)} dk sonra tekrar denenecek. Kayıtlı sonuçlar etkilenmez.`).catch(() => {});
        }
    } finally {
        lspBusy = false;
    }
}

// ---------- Komutlar ----------
async function lspMarks() {
    const prices = await lspFetchPrices();
    const out = {};
    for (const key of ['full', 'simple']) {
        const pf = lsp.pf[key];
        let eq = pf.equity, miss = 0;
        for (const [s, p] of Object.entries(pf.pos)) { const pn = prices && prices.get(s); if (pn > 0) eq += p.q * (pn - p.entry); else miss++; }
        out[key] = { eq, miss };
    }
    out.ok = !!(prices && prices.size >= 30);
    out.prices = prices;
    return out;
}

async function lspStatusText() {
    if (!lsp) return `🧪 Kâğıt üstü test kaydı yok. Başlatmak için: <b>/ls baslat</b>`;
    const m = await lspMarks();
    const wk = lsp.weeks;
    const lineOf = (key, name) => {
        const pf = lsp.pf[key];
        const live = m.ok ? `${lspUsd(m[key].eq)} (${lspPct(m[key].eq / LSP_EQUITY0 - 1, 2)})` : 'anlık fiyat alınamadı';
        return `• <b>${name}:</b> kapanmış haftalar ${lspUsd(pf.equity)} (${lspPct(pf.equity / LSP_EQUITY0 - 1, 2)}) | anlık işaretleme ${live}`;
    };
    const state = !lsp.active ? '⏸ DURDURULDU' : (lsp.lastT === 0 ? '⏳ ilk liste hazırlanıyor' : '✅ ÇALIŞIYOR');
    const nxt = lsp.active ? `\n⏱ Sonraki yeniden dengeleme: <b>${lspDate(lsp.nextAt)}</b> (${lspDur(lsp.nextAt - Date.now())} sonra)` : '';
    return `🧪 <b>KALABALIK TERSLEME: KÂĞIT ÜSTÜ TEST</b>\nDurum: ${state}${lsp.startedAt ? ` | başlangıç ${lspDate(lsp.startedAt)}` : ''}\nTamamlanan hafta: <b>${wk.length}</b>${nxt}\n\n💼 Sanal kasa (başlangıç ${lspUsd(LSP_EQUITY0)})\n${lineOf('full', 'TAM SEPET')}\n${lineOf('simple', 'SADE LİSTE')}\n\n<i>Anlık işaretleme fonlamayı içermez; haftalık kapanışta fonlama ve maliyet işlenir. Komutlar: /ls liste, /ls rapor, /ls dosya, /ls durdur</i>`;
}

async function lspListText() {
    if (!lsp || lsp.lastT === 0) return `🧪 Henüz liste yok (ilk liste hazırlanıyor ya da test başlatılmadı).`;
    const m = await lspMarks();
    const lineFor = (sym, p) => {
        const pn = m.prices && m.prices.get(sym);
        const chg = pn > 0 ? (p.q > 0 ? pn / p.entry - 1 : 1 - pn / p.entry) : null;      // pozisyon yönünde değişim
        return `${lspName(sym)} ${(Math.abs(p.w) * 100).toFixed(1)}%${chg === null ? '' : ' (' + lspPct(chg, 1) + ')'}`;
    };
    let txt = `📋 <b>GÜNCEL LİSTE</b> (açılış ${lspDate(lsp.lastT)})\n<i>Yüzde: kasa içindeki ağırlık; parantez: açılıştan beri pozisyon yönündeki değişim.</i>\n`;
    for (const [key, name] of [['simple', 'SADE LİSTE (8+8)'], ['full', 'TAM SEPET']]) {
        const { L, S } = lspSideLists(lsp.pf[key]);
        txt += `\n<b>${name}</b>\n🟢 UZUN: ${L.map(([s, p]) => lineFor(s, p)).join(', ') || '-'}\n🔴 KISA: ${S.map(([s, p]) => lineFor(s, p)).join(', ') || '-'}\n`;
    }
    return txt;
}

function lspReportText() {
    if (!lsp || lsp.weeks.length === 0) return `🧪 Henüz kapanmış hafta yok. İlk haftalık sonuç ${lsp && lsp.active ? lspDate(lsp.nextAt) + ' (TR saati)' : 'test başladıktan 7 gün sonra'} yazılır.`;
    const wk = lsp.weeks;
    const last = wk.slice(-12);
    const pad = (s, n) => String(s).padStart(n, ' ');
    let rows = `Hf  Tarih  ${pad('TAM', 6)}  ${pad('SADE', 6)}  ${pad('BTC', 6)}  ${pad('Evren', 6)}\n`;
    for (const w of last) {
        const d = lspShort(w.t1);
        rows += `${pad(w.n, 2)}  ${d}  ${pad(lspPct(w.full.r, 1), 6)}  ${pad(lspPct(w.simple.r, 1), 6)}  ${pad(w.btc !== undefined ? lspPct(w.btc, 1) : '-', 6)}  ${pad(w.ew !== undefined ? lspPct(w.ew, 1) : '-', 6)}\n`;
    }
    const st = (key) => {
        const x = wk.map(w => w[key].r), n = x.length, mean = x.reduce((a, b) => a + b, 0) / n;
        const sd = n > 1 ? Math.sqrt(x.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
        return { mean, sd, pos: x.filter(v => v > 0).length, min: Math.min(...x), n };
    };
    const sf = st('full'), ss = st('simple');
    let txt = `🧪 <b>KALABALIK TERSLEME: RAPOR</b> (${wk.length} hafta)\n<pre>${rows}</pre>\n`;
    txt += `<b>TAM SEPET:</b> haftalık ort ${lspPct(sf.mean)} | std ${(sf.sd * 100).toFixed(2)}% | pozitif ${sf.pos}/${sf.n} | en kötü hafta ${lspPct(sf.min, 1)} | kasa ${lspUsd(lsp.pf.full.equity)} | en büyük düşüş ${lspPct(lsp.pf.full.maxDD, 1)}\n`;
    txt += `<b>SADE LİSTE:</b> haftalık ort ${lspPct(ss.mean)} | std ${(ss.sd * 100).toFixed(2)}% | pozitif ${ss.pos}/${ss.n} | en kötü hafta ${lspPct(ss.min, 1)} | kasa ${lspUsd(lsp.pf.simple.equity)} | en büyük düşüş ${lspPct(lsp.pf.simple.maxDD, 1)}\n`;
    const qs = wk.filter(w => w.q);
    if (qs.length) {
        const avg = (k) => [0, 1, 2, 3, 4].map(i => qs.reduce((a, w) => a + w.q[k][i], 0) / qs.length);
        txt += `\n📊 <b>Kademe ortalaması</b> (${qs.length} hafta; düşük oran → yüksek oran)\nOrtalama: ${avg('m').map(x => lspPct(x, 2)).join(' | ')}\nMedyan:   ${avg('d').map(x => lspPct(x, 2)).join(' | ')}\n<i>Fikir doğruysa soldaki kademeler sağdakilerden daha iyi olmalı.</i>\n`;
    }
    txt += `\n📚 <b>Geçmiş referans</b> (2023-05 → 2026-12, aynı kurallarla simülasyon; yalnız bugünkü coinlerle, yani olduğundan iyimser olabilir)\n• TAM SEPET: haftalık ort +0.48%, std %3.2, en kötü hafta -%10, haftaların %57'si pozitif, yıllık ≈ %25, en büyük düşüş -%21.\n• SADE LİSTE: haftalık ort +0.74%, std %4.4, en kötü hafta -%11, yıllık ≈ %40, en büyük düşüş -%28 (liste boyutuna duyarlı: 10+10 olsaydı geçmiş sonuç belirgin zayıftı).\n• Kademe ortalaması (düşük → yüksek oran): +0.89% | +0.33% | +0.14% | -0.17% | +0.11%; medyan hepsinde ≈ -%1.3. Yani ortalamadaki fark tipik bir coinden değil, az sayıda büyük yükselişten geliyordu.\n`;
    txt += wk.length < 26 ? `\n⚠️ <i>${wk.length} hafta çok kısa: haftalık std (%3-4), ortalama kazançtan (%0.5) kat kat büyük. Anlamlı bir yargı için en az 6 ay (26 hafta), güvenli yargı için 1-2 yıl gerekir.</i>` : `\n<i>26+ hafta oldu; yine de tek bir yıl kısa bir örnektir.</i>`;
    return txt;
}

async function lspHandleCommand(rawTxt, msgId) {
    try {
        const parts = normalizeCommandText(rawTxt).split(/\s+/).filter(Boolean);
        const sub = parts[1] || 'durum';
        if (sub === 'durum') return sendTelegramMessage(await lspStatusText(), msgId);
        if (sub === 'liste') return sendTelegramMessage(await lspListText(), msgId);
        if (sub === 'rapor') return sendTelegramMessage(lspReportText(), msgId);
        if (sub === 'dosya') {
            if (!lsp) return sendTelegramMessage(`🧪 Kayıt yok. Başlatmak için: <b>/ls baslat</b>`, msgId);
            const res = await sendTelegramDocument('ls_kagit_test.json', JSON.stringify(lsp), `🧪 Kâğıt üstü test kaydı (${lsp.weeks.length} hafta)`, msgId);
            if (!res) return sendTelegramMessage(`⚠️ Dosya gönderilemedi, birazdan tekrar deneyin.`, msgId);
            return;
        }
        if (sub === 'baslat') {
            if (lspBusy) return sendTelegramMessage(`⏳ Liste şu anda hazırlanıyor, birkaç dakika sonra <b>/ls</b> yazın.`, msgId);
            if (lsp && lsp.active) return sendTelegramMessage(`✅ Kâğıt üstü test zaten çalışıyor. Durum için: <b>/ls</b>`, msgId);
            if (!lsp) lsp = lspNewState();
            lsp.active = true; lsp.nextAt = Date.now() + 5000; lspRetryAt = 0; lspFailCount = 0; lspRestoreFailed = false;
            lspSaveLocal();
            lspBackupToTelegram('💾 Kâğıt üstü test yedeği (başlatıldı)').catch(() => {});
            return sendTelegramMessage(`▶️ <b>Kâğıt üstü test ${lsp.lastT === 0 ? 'başlatılıyor' : 'yeniden başlatılıyor'}.</b> Liste birkaç dakika içinde gelecek.${lsp.lastT === 0 ? '' : '\n<i>Duraklatma süresi boyunca eldeki pozisyonlar güncel fiyatla tek dönem olarak kapatılıp yeniden kurulur.</i>'}`, msgId);
        }
        if (sub === 'durdur') {
            if (!lsp || !lsp.active) return sendTelegramMessage(`ℹ️ Kâğıt üstü test zaten çalışmıyor.`, msgId);
            lsp.active = false; lspSaveLocal();
            lspBackupToTelegram('💾 Kâğıt üstü test yedeği (durduruldu)').catch(() => {});
            return sendTelegramMessage(`⏸ <b>Kâğıt üstü test durduruldu.</b> Kayıtlar silinmedi. Devam etmek için: <b>/ls baslat</b>`, msgId);
        }
        if (sub === 'sifirla') {
            if (lspBusy) return sendTelegramMessage(`⏳ Liste şu anda hazırlanıyor, birkaç dakika sonra tekrar deneyin.`, msgId);
            if (parts[2] !== 'evet') return sendTelegramMessage(`⚠️ Bu komut kâğıt üstü testin <b>tüm kaydını siler</b> (haftalık sonuçlar, kasa). Emin iseniz: <b>/ls sifirla evet</b>`, msgId);
            lsp = lspNewState(); lsp.active = false;
            lspSaveLocal();
            lspBackupToTelegram('💾 Kâğıt üstü test yedeği (sıfırlandı)').catch(() => {});
            return sendTelegramMessage(`🗑 Kâğıt üstü test kaydı silindi. Yeni test için: <b>/ls baslat</b>`, msgId);
        }
        return sendTelegramMessage(`🧪 <b>KALABALIK TERSLEME (kâğıt üstü) KOMUTLARI</b>\n• <b>/ls</b> : durum ve sanal kasa\n• <b>/ls liste</b> : güncel uzun/kısa listeler\n• <b>/ls rapor</b> : haftalık sonuçlar ve istatistik\n• <b>/ls dosya</b> : tüm kaydı dosya olarak gönderir\n• <b>/ls durdur</b> / <b>/ls baslat</b>\n• <b>/ls sifirla evet</b> : kaydı siler`, msgId);
    } catch (e) {
        console.error('LS komut hatası:', e && e.message);
        return sendTelegramMessage(`⚠️ Komut işlenirken hata oluştu, tekrar deneyin.`, msgId).catch(() => {});
    }
}

function lspDebugState() { return lsp; }

// ==========================================
// 13. GÜNLÜK TREND DENEMESİ: KÂĞIT ÜSTÜ (/trend)
// ==========================================
// Fikir (6 yıllık, 85 coinlik geri testten): grafiklerdeki "trend şeridi" sistemi = SuperTrend (ATR 10, çarpan 3), TradingView'ın ta.supertrend'i ile aynı mantık.
//  Şerit yeşile dönünce AL, kırmızıya dönünce SAT. Kapanmış mumda dönüş olursa o mumun kapanışından girilir; işlem ters dönüşe kadar tutulur
//  (ters dönüşte çıkış + ters yöne giriş). Stop çizgisi = şeridin kendisi (bilgi amaçlı; işlem yine dönüşte kapanır).
// İki hat yan yana izlenir (aynı kural, aynı fiyatlar):
//  GÜNLÜK    : günlük mumlarda her dönüş. Geri test: 2021-2026, 2.561 işlem, kazanma %39.7; kazanç az sayıda büyük işlemden geliyor.
//  4S+GÜNLÜK : 4 saatlik mumlarda dönüş; YALNIZ günlük SuperTrend yönüyle aynı yöndeyse girilir. Geri test: son 2 yıl, kanıt zayıf.
// Muhasebe: her işlem kasanın 1/N'i (N = tarama listesindeki coin sayısı), kaldıraçsız, tek yön %0.07 maliyet, Bybit fonlama dahil;
//  kâr/zarar kapanışta kasaya işlenir. Her hat için ayrı $1000 sanal kasa.
//  - Emir VERMEZ, borsa anahtarı KULLANMAZ; yalnızca herkese açık mum ve fonlama verisini okur.
//  - Özet gittikten sonra yeni girişlerin (en çok 3 coin) grafik resmi sessizce gönderilir; yalnız herkese açık mum verisi, kayda dokunmaz.
//  - Canlı sinyal motoruna, kasaya ve açık işlemlere DOKUNMAZ.
const TRD_FILE = path.join(DATA_DIR, 'trend_deneme.json');
const TRD_DAY = 86400000;
const TRD_H4 = 4 * 3600000;
const TRD_EQUITY0 = 1000;
const TRD_COST_SIDE = 0.0007;                 // tek yön: %0.05 komisyon + %0.02 kayma
const TRD_PERIOD = 10;
const TRD_MULT = 3;
const TRD_WARM = 30;                          // gösterge ısınması: ilk 30 çubukta dönüş sayılmaz (geri testteki kural)
const TRD_MIN_R0 = 0.005;                     // stop mesafesi alt sınırı (R hesabı için)
const TRD_D_LIMIT = 1000;                     // günlük mum sayısı (~2,7 yıl; Bybit sınırı 1000)
const TRD_H_LIMIT = 1000;                     // 4 saatlik mum sayısı (~166 gün): bot uzun süre kapalı kalsa bile kaçan dönüşler yakalanır
const TRD_DELAY_MS = 75000;                   // kapanıştan sonra bekleme (borsa mumu kesinleştirsin)
const TRD_MAX_CLOSED = 50000;
const TRD_MAX_OUTBOX = 30;
const TRD_SCAN_BUDGET_MS = 8 * 60000;
const TRD_BACKUP_EVERY_MS = 24 * 3600000;
const TRD_LINES = ['D', 'H'];
const TRD_LINE_NAME = { D: 'GÜNLÜK', H: '4S+GÜNLÜK' };
const TRD_CHART_MAX = 3;                      // özetin ardından en fazla bu kadar coinin grafik resmi gönderilir (0 = kapalı)
const TRD_LATE_MS = 30 * 60000;               // bundan eski dönüşler özette "gecikmeli" sayılır; onlara grafik gönderilmez
let trd = null;                               // deneme durumu (kalıcı)
let trdBusy = false;
let trdTickLock = false;
let trdOutboxBusy = false;
let trdRetryAt = 0;
let trdFailCount = 0;
let trdRestoreFailed = false;
let trdLocalCorrupt = false;
let trdBackupSeq = 0;
let trdBackupRetryAt = 0;
let trdLastWarnAt = 0;
const trdCoinFail = new Map();                // coin -> { n, until }
const trdDailyCache = new Map();              // coin -> { t: Float64Array, dir: Int8Array, last: son kapanmış günlük çubuğun açılış zamanı }

// ---------- Saf hesaplar (borsa/ağ gerektirmez; ayrı test edilir) ----------
// SuperTrend: TradingView ta.supertrend ile aynı (Wilder RMA ATR, hl2 bantları, kapanışta dönüş). dir: +1 yukarı (AL), -1 aşağı (SAT), 0 tanımsız.
function trdSuperTrend(h, l, c, period = TRD_PERIOD, mult = TRD_MULT, warm = TRD_WARM) {
    const m = c.length;
    const dir = new Int8Array(m), line = new Float64Array(m).fill(NaN);
    if (m < period + warm + 2) return { dir, line };
    const tr = new Float64Array(m);
    tr[0] = h[0] - l[0];
    for (let q = 1; q < m; q++) tr[q] = Math.max(h[q] - l[q], Math.abs(h[q] - c[q - 1]), Math.abs(l[q] - c[q - 1]));
    const atr = new Float64Array(m).fill(NaN);
    let s0 = 0;
    for (let q = 0; q < period; q++) s0 += tr[q];
    atr[period - 1] = s0 / period;
    for (let q = period; q < m; q++) atr[q] = (atr[q - 1] * (period - 1) + tr[q]) / period;
    const up = new Float64Array(m), lo = new Float64Array(m), st = new Float64Array(m);
    for (let q = period - 1; q < m; q++) {
        const hl2 = (h[q] + l[q]) / 2;
        const bu = hl2 + mult * atr[q], bl = hl2 - mult * atr[q];
        let pu, pl;
        if (q === period - 1) { pu = 0; pl = 0; } else { pu = up[q - 1]; pl = lo[q - 1]; }
        const pc = c[q - 1];
        lo[q] = (bl > pl || pc < pl) ? bl : pl;
        up[q] = (bu < pu || pc > pu) ? bu : pu;
        let dr;
        if (q === period - 1) dr = 1;                                   // Pine: 1 = düşüş
        else if (st[q - 1] === up[q - 1]) dr = (c[q] > up[q]) ? -1 : 1; // önceki düşüştüyse: kapanış üst bandı aşarsa yukarı
        else dr = (c[q] < lo[q]) ? 1 : -1;                              // önceki yükselişteyse: kapanış alt bandın altına inerse aşağı
        st[q] = (dr === -1) ? lo[q] : up[q];
        if (q >= period - 1 + warm) { dir[q] = -dr; line[q] = st[q]; }
    }
    return { dir, line };
}

// Kapanmış son çubuğun açılış zamanı (ms). now - gecikme zamanındaki son tam çubuk.
function trdLatestClosedOpen(now, step) {
    return Math.floor((now - TRD_DELAY_MS) / step) * step - step;
}

// Günlük yön tablosundan, closeT anında TAMAMLANMIŞ son günlük çubuğun yönü (yoksa 0).
function trdDailyDirAt(dc, closeT) {
    if (!dc || !dc.t || !dc.t.length) return 0;
    let lo = 0, hi = dc.t.length - 1, ans = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (dc.t[mid] + TRD_DAY <= closeT) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans < 0 ? 0 : dc.dir[ans];
}

// Ham mumları ([[açılış, o, h, l, c], ...] herhangi sırada) temizler: kapanmış, geçerli, hizalı, artan, tekrarsız.
function trdCleanRows(rows, step, now) {
    const tmp = [];
    for (const r of rows) {
        const t = Number(r[0]), o = Number(r[1]), h = Number(r[2]), l = Number(r[3]), c = Number(r[4]);
        if (!(t > 0) || !(o > 0) || !(h > 0) || !(l > 0) || !(c > 0) || !(h >= l)) continue;
        if (t % step !== 0) continue;
        if (t + step > now) continue;                     // henüz oluşmakta olan mum
        tmp.push([t, o, h, l, c]);
    }
    tmp.sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const r of tmp) { if (out.length && out[out.length - 1][0] === r[0]) continue; out.push(r); }
    const n = out.length;
    const bars = { t: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n) };
    out.forEach((r, i) => { bars.t[i] = r[0]; bars.o[i] = r[1]; bars.h[i] = r[2]; bars.l[i] = r[3]; bars.c[i] = r[4]; });
    return bars;
}

function trdStats(list) {
    const n = list.length;
    if (!n) return { n: 0 };
    const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    const nets = list.map(t => t.n);
    const Rs = list.map(t => t.n / Math.max(t.r0, TRD_MIN_R0));
    const sorted = nets.slice().sort((a, b) => a - b);
    const med = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
    const wins = nets.filter(x => x > 0).length;
    const desc = nets.slice().sort((a, b) => b - a);
    const k1 = Math.max(1, Math.floor(n * 0.01));
    const exTop = n >= 50 ? mean(desc.slice(k1)) : null;
    const lg = list.filter(t => t.d === 1), sh = list.filter(t => t.d === -1);
    return { n, wins, wr: wins / n, mean: mean(nets), med, avgR: mean(Rs), sumR: Rs.reduce((a, b) => a + b, 0), exTop, k1,
        nL: lg.length, nS: sh.length, meanL: lg.length ? mean(lg.map(t => t.n)) : null, meanS: sh.length ? mean(sh.map(t => t.n)) : null,
        hold: mean(list.map(t => t.t1 - t.t0)) };
}

// ---------- Veri çekme (yalnız herkese açık uçlar: Bybit; yedek Binance) ----------
async function trdFetchBars(sym, kind, now) {
    const step = kind === 'D' ? TRD_DAY : TRD_H4;
    const limit = kind === 'D' ? TRD_D_LIMIT : TRD_H_LIMIT;
    let rows = null;
    const r = await lspGetRetry(`https://api.bybit.com/v5/market/kline?category=linear&symbol=${sym}&interval=${kind === 'D' ? 'D' : '240'}&limit=${limit}`);
    if (r && r.json && r.json.retCode === 0 && r.json.result && Array.isArray(r.json.result.list) && r.json.result.list.length) {
        rows = r.json.result.list.map(x => [x[0], x[1], x[2], x[3], x[4]]);
    } else {
        const b = await lspGetRetry(`https://fapi.binance.com/fapi/v1/klines?symbol=${sym}&interval=${kind === 'D' ? '1d' : '4h'}&limit=${limit}`);
        if (b && Array.isArray(b.json) && b.json.length) rows = b.json.map(x => [x[0], x[1], x[2], x[3], x[4]]);
    }
    if (!rows) return null;
    return trdCleanRows(rows, step, now - TRD_DELAY_MS);          // yalnız gecikme süresi dolmuş (kesinleşmiş) mumlar
}

// (t0, t1] aralığındaki fonlama oranları toplamı. Bybit; olmazsa Binance; o da olmazsa tahmin (8 saatte %0.01).
async function trdFundingSum(sym, t0, t1) {
    if (!(t1 > t0)) return { sum: 0, est: false };
    let cur = t1, sum = 0, ok = true, seenOldest = Infinity;
    for (let page = 0; page < 5; page++) {
        const r = await lspGetRetry(`https://api.bybit.com/v5/market/funding/history?category=linear&symbol=${sym}&endTime=${cur}&limit=200`);
        if (!r || !r.json || r.json.retCode !== 0 || !r.json.result || !Array.isArray(r.json.result.list)) { ok = false; break; }
        const list = r.json.result.list;
        let oldest = Infinity;
        for (const it of list) {
            const ts = Number(it.fundingRateTimestamp), f = Number(it.fundingRate);
            if (!(ts > 0) || Number.isNaN(f)) continue;
            if (ts < oldest) oldest = ts;
            if (ts > t0 && ts <= t1) sum += f;
        }
        if (list.length < 200 || !isFinite(oldest) || oldest <= t0) return { sum, est: false };
        seenOldest = oldest;
        cur = oldest - 1;
    }
    if (ok) {                                                  // sayfa sınırı aşıldı: görülen kısım tüm süreye oranlanır, tahmin işaretli
        const cover = t1 - seenOldest;
        return { sum: cover > 0 ? sum * (t1 - t0) / cover : sum, est: true };
    }
    const b = await lspGetRetry(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${sym}&startTime=${t0 + 1}&endTime=${t1}&limit=1000`);
    if (b && Array.isArray(b.json)) {
        let s2 = 0;
        for (const it of b.json) { const ts = Number(it.fundingTime), f = Number(it.fundingRate); if (ts > t0 && ts <= t1 && !Number.isNaN(f)) s2 += f; }
        return { sum: s2, est: false };
    }
    return { sum: 0.0001 * (t1 - t0) / (8 * 3600000), est: true };
}

// ---------- Tarama: bir coin için (yalnız okur, durumu DEĞİŞTİRMEZ) ----------
// Dönüşleri sırayla gezer; coinin mevcut pozisyonunu yerelde kopyalayıp "çıkış / giriş / alınmadı" olaylarını üretir.
async function trdCollect(line, sym, st, bars, stv, wm, step, dc, res) {
    const t = bars.t, c = bars.c, dir = stv.dir, ln = stv.line;
    let pos = st[line].pos[sym] ? { d: st[line].pos[sym].d, e: st[line].pos[sym].e, t: st[line].pos[sym].t, r0: st[line].pos[sym].r0 } : null;
    const closes = [];
    for (let i = 1; i < t.length; i++) {
        if (t[i] <= wm) continue;
        const d = dir[i], p = dir[i - 1];
        if (d === 0 || p === 0 || d === p) continue;
        const closeT = t[i] + step, px = c[i], sl = ln[i];
        if (pos) {
            const ev = { kind: 'close', line, sym, t: closeT, d: pos.d, e: pos.e, x: px, t0: pos.t, r0: pos.r0 };
            res.ev.push(ev); closes.push(ev); pos = null;
        }
        const allow = line === 'D' ? true : (trdDailyDirAt(dc, closeT) === d);
        if (allow) {
            const r0 = Math.max(Math.abs(px - sl) / px, TRD_MIN_R0);
            const ev = { kind: 'open', line, sym, t: closeT, d, e: px, sl, r0 };
            if (line === 'D') {
                try {                                                      // yalnız bilgi: Stokastik RSI ve EMA200 konumu
                    const sr = calculateStochRSI(Array.from(c.subarray(Math.max(0, i - 150), i + 1)));
                    const e200 = calculateEMA(Array.from(c.subarray(Math.max(0, i - 400), i + 1)), 200);
                    ev.extra = { k: sr.k, d: sr.d, e200: e200 ? (px > e200 ? 'üstünde' : 'altında') : null };
                } catch (e) {}
            }
            res.ev.push(ev);
            pos = { d, e: px, t: closeT, r0 };
        } else {
            res.ev.push({ kind: 'skip', line, sym, t: closeT, d, e: px });
        }
    }
    for (const ev of closes) {
        const f = await trdFundingSum(sym, ev.t0, ev.t);
        ev.fund = f.sum; ev.fe = f.est ? 1 : 0;
        ev.net = ev.d * (ev.x / ev.e - 1) - ev.d * ev.fund - 2 * TRD_COST_SIDE;
    }
}

async function trdProcessCoin(st, sym, tD, tH, now) {
    const res = { sym, ev: [], wmD: null, wmH: null, lastClose: null, behind: false };
    const wD = st.D.t[sym] || 0, wH = st.H.t[sym] || 0;
    if (wD < tD) {
        const bars = await trdFetchBars(sym, 'D', now);
        if (bars) {
            const stv = trdSuperTrend(bars.h, bars.l, bars.c);
            const last = bars.t.length ? bars.t[bars.t.length - 1] : 0;
            trdDailyCache.set(sym, { t: bars.t, dir: stv.dir, last });
            await trdCollect('D', sym, st, bars, stv, wD, TRD_DAY, null, res);
            res.wmD = Math.max(wD, last);
            if (res.wmD < tD) res.behind = true;
        } else res.behind = true;
    }
    if (wH < tH) {
        const bars = await trdFetchBars(sym, 'H', now);
        if (bars) {
            const stv = trdSuperTrend(bars.h, bars.l, bars.c);
            const last = bars.t.length ? bars.t[bars.t.length - 1] : 0;
            // günlük yön: dönüş varsa, dönüş anında tamamlanmış son günlük çubuğu içeren tablo gerekir
            let hasFlip = false, lastFlipClose = 0;
            for (let i = 1; i < bars.t.length; i++) {
                if (bars.t[i] <= wH) continue;
                if (stv.dir[i] !== 0 && stv.dir[i - 1] !== 0 && stv.dir[i] !== stv.dir[i - 1]) { hasFlip = true; lastFlipClose = bars.t[i] + TRD_H4; }
            }
            let dc = trdDailyCache.get(sym) || null, dailyOk = true;
            if (hasFlip) {
                const needOpen = Math.floor(lastFlipClose / TRD_DAY) * TRD_DAY - TRD_DAY;
                if (!dc || dc.last < needOpen) {
                    const db = await trdFetchBars(sym, 'D', now);
                    if (db) {
                        const ds = trdSuperTrend(db.h, db.l, db.c);
                        dc = { t: db.t, dir: ds.dir, last: db.t.length ? db.t[db.t.length - 1] : 0 };
                        trdDailyCache.set(sym, dc);
                    } else dc = null;
                }
                if (!dc || dc.last < needOpen) dailyOk = false;
            }
            if (dailyOk) {
                await trdCollect('H', sym, st, bars, stv, wH, TRD_H4, dc, res);
                res.wmH = Math.max(wH, last);
                if (bars.t.length) res.lastClose = bars.c[bars.t.length - 1];
                if (res.wmH < tH) res.behind = true;
            } else res.behind = true;
        } else res.behind = true;
    }
    return res;
}

// ---------- Durum, kalıcılık ----------
function trdUniverse() {
    const set = new Set(TARGET_COINS);
    if (trd) { for (const s of Object.keys(trd.D.pos)) set.add(s); for (const s of Object.keys(trd.H.pos)) set.add(s); }
    return Array.from(set);
}

function trdNewState() {
    const now = Date.now();
    const tD = trdLatestClosedOpen(now, TRD_DAY), tH = trdLatestClosedOpen(now, TRD_H4);
    const st = { v: 1, active: true, createdAt: now, startedAt: now, savedAt: 0, backupPending: false, lastBackupAt: 0, dirty: true, announced: false,
        D: { t: {}, pos: {} }, H: { t: {}, pos: {} },
        eq: { D: TRD_EQUITY0, H: TRD_EQUITY0 }, peak: { D: TRD_EQUITY0, H: TRD_EQUITY0 }, maxDD: { D: 0, H: 0 },
        closed: [], agg: { D: { n: 0, w: 0, sn: 0 }, H: { n: 0, w: 0, sn: 0 } }, skipped: 0,
        px: {}, pxT: 0, outbox: [], scans: 0, lastScan: null };
    for (const s of TARGET_COINS) { st.D.t[s] = tD; st.H.t[s] = tH; }     // geçmiş dönüşler sayılmaz: yalnız bugünden sonrası
    return st;
}

function trdSaveLocal() {
    if (!trd) return;
    try {
        trd.savedAt = Date.now();
        const tmp = TRD_FILE + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(trd), 'utf8');
        fs.renameSync(tmp, TRD_FILE);
    } catch (e) {}
}

function trdValidState(j) {
    return j && typeof j === 'object' && j.v === 1 && j.D && j.H && typeof j.D.t === 'object' && typeof j.D.pos === 'object' && typeof j.H.t === 'object' && typeof j.H.pos === 'object' &&
        j.eq && typeof j.eq.D === 'number' && typeof j.eq.H === 'number' && Array.isArray(j.closed) && Array.isArray(j.outbox) && j.peak && j.maxDD && j.agg;
}

function trdLoadLocal() {
    trdLocalCorrupt = false;
    try {
        if (fs.existsSync(TRD_FILE)) {
            let j = null;
            try { j = JSON.parse(fs.readFileSync(TRD_FILE, 'utf8')); } catch (e) {}
            if (trdValidState(j)) return j;
            trdLocalCorrupt = true;
            try { fs.renameSync(TRD_FILE, TRD_FILE + '.bozuk'); } catch (e) {}      // bozuk dosya silinmez, yan tarafa alınır
        }
    } catch (e) {}
    return null;
}

async function trdRestoreFromFileId(fileId) {
    try {
        if (!fileId) return null;
        const info = await fetchJSON(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`, {}, 8000);
        if (!info || !info.ok || !info.result || !info.result.file_path) return null;
        const j = await fetchJSON(`https://api.telegram.org/file/bot${TELEGRAM_TOKEN}/${info.result.file_path}`, {}, 20000);
        return trdValidState(j) ? j : null;
    } catch (e) {
        return null;
    }
}

// Yedek: durum dosyası sohbete (sessiz) belge olarak gönderilir; dosya kimliği bulut hafızaya yazılır (deploy sonrası geri yüklenir)
async function trdBackupToTelegram(caption, silent = true) {
    if (!trd) return false;
    const my = ++trdBackupSeq;
    trdBackupRetryAt = Date.now() + 10 * 60000;
    const body = JSON.stringify(Object.assign({}, trd, { backupPending: false, dirty: false }));
    trd.backupPending = true;
    trdSaveLocal();
    const res = await sendTelegramDocument('trend_deneme_yedek.json', body, caption, null, silent);
    if (res && res.document && res.document.file_id) {
        if (my === trdBackupSeq && trd) {                    // daha yeni bir yedek başladıysa onun sonucu geçerlidir
            trBackupFileId = res.document.file_id;
            trd.backupPending = false; trd.dirty = false; trd.lastBackupAt = Date.now();
            trdSaveLocal();
            saveLocalFileOnly();
            await syncStateToTelegramCloud();
        }
        return true;
    }
    return false;
}

async function trdFlushBackup() {
    try { if (trd && (trd.backupPending || trd.dirty)) await trdBackupToTelegram('💾 Trend denemesi yedeği (deploy öncesi)'); } catch (e) {}
}

// Kâğıt üstü test: hem çalışan hem yedekteki kayıt varsa DAHA ESKİ başlayan test korunur.
async function reconcileTr(info) {
    try {
        if (!info || !info.cloudTrf || info.cloudTrf === info.ownTrf) return;
        if (!trd) return;                                      // henüz başlatılmadı: trdInit buluttaki kimlikten yükler
        const j = await trdRestoreFromFileId(info.cloudTrf);
        if (j && (j.startedAt || j.createdAt || Infinity) < (trd.startedAt || trd.createdAt || Infinity)) {
            trd = j; trBackupFileId = info.cloudTrf; trdSaveLocal(); saveLocalFileOnly();
            console.log('📈 Trend denemesi: daha eski kayıt yedekten geri yüklendi');
        }
    } catch (e) {}
}

async function trdInit() {
    trd = trdLoadLocal();
    if (!trd && trBackupFileId) {
        const j = await trdRestoreFromFileId(trBackupFileId);
        if (j) { trd = j; trdSaveLocal(); console.log(`📈 Trend denemesi yedekten geri yüklendi (${trd.closed.length} kapanmış işlem)`); }
        else trdRestoreFailed = true;
    }
    if (trd) {
        if (trd.backupPending) trdBackupToTelegram('💾 Trend denemesi yedeği').catch(() => {});
        return;
    }
    if (trdLocalCorrupt) trdRestoreFailed = true;
    if (trdRestoreFailed) {
        await sendTelegramMessage(`⚠️ <b>Trend denemesi kaydı okunamadı</b> (${trdLocalCorrupt ? 'yerel dosya bozuk' : 'Telegram yedeği alınamadı'}).\nEski kaydı kaybetmemek için yeni deneme otomatik başlatılmadı. Yeni bir deneme başlatmak isterseniz: <b>/trend baslat</b>`);
        return;
    }
    trd = trdNewState();            // ilk kurulum: otomatik başlar (başlangıç mesajı ilk dakikalık kontrolde gönderilir)
    trdSaveLocal();
}

// Bulut hafıza açılışta okunamadıysa trdInit ertelenir; hafıza çözülünce buradan başlatılır.
async function trdRunDeferredInit() {
    if (!trdInitDeferred) return;
    trdInitDeferred = false;
    try { await trdInit(); } catch (e) { console.error('Trend denemesi başlatma hatası:', e && e.message); }
}

// ---------- Biçimlendirme ----------
const trdPctTxt = (x, d = 1) => (x >= 0 ? '+' : '') + (x * 100).toFixed(d) + '%';
const trdN = () => Math.max(1, TARGET_COINS.length);

function trdOpenLine(e, prev, now) {
    const up = e.d === 1;
    let s = `${up ? '🟢 <b>AL</b>' : '🔴 <b>SAT</b>'} · <b>${lspName(e.sym)}</b> [${TRD_LINE_NAME[e.line]}] · giriş ${formatPrice(e.e)} · stop çizgisi ${formatPrice(e.sl, e.e)} (${up ? '−' : '+'}${(Math.abs(e.e - e.sl) / e.e * 100).toFixed(1)}%)`;
    if (e.extra) s += ` · Stoch ${e.extra.k}/${e.extra.d}${e.extra.e200 ? ' · EMA200 ' + e.extra.e200 : ''}`;
    if (prev) s += `\n   ↳ önceki ${prev.d === 1 ? 'AL' : 'SAT'} işlemi kapandı: <b>${trdPctTxt(prev.net)}</b> (${lspDur(prev.t - prev.t0)})`;
    if (now - e.t > 30 * 60000) s += `\n   ⏱ gecikmeli: bu dönüş ${lspDur(now - e.t)} önce oldu`;
    return s;
}

function trdExitLine(e, now) {
    let s = `⚪ <b>ÇIKIŞ</b> · <b>${lspName(e.sym)}</b> [${TRD_LINE_NAME[e.line]}] · önceki ${e.d === 1 ? 'AL' : 'SAT'} işlemi kapandı: <b>${trdPctTxt(e.net)}</b> (${lspDur(e.t - e.t0)})`;
    s += e.line === 'H' ? ' · günlük trende ters dönüş, yeni giriş yok' : '';
    if (now - e.t > 30 * 60000) s += `\n   ⏱ gecikmeli: bu dönüş ${lspDur(now - e.t)} önce oldu`;
    return s;
}

// Özetteki yeni girişlerden grafik resmi gönderilecek coinler: gecikmeli olmayan girişler; GÜNLÜK hat önce, sonra zaman ve coin adı sırası;
// aynı coin için tek resim (resim her zaman 4 saatlik grafiktir; hangi hattın döndüğü özet yazısında). Gönderen ilk TRD_CHART_MAX tanesini alır.
function trdChartPicks(applied, now) {
    const opens = applied.filter(e => e.kind === 'open' && now - e.t <= TRD_LATE_MS);
    opens.sort((a, b) => ((a.line === 'D' ? 0 : 1) - (b.line === 'D' ? 0 : 1)) || (a.t - b.t) || (a.sym < b.sym ? -1 : a.sym > b.sym ? 1 : 0));
    const seen = new Set(), picks = [];
    for (const e of opens) {
        if (seen.has(e.sym)) continue;
        seen.add(e.sym);
        picks.push({ sym: e.sym, kind: e.line, d: e.d });
    }
    return picks;
}

function trdDigestText(applied, skips, tH, now) {
    const closeAt = new Map();
    for (const e of applied) if (e.kind === 'close') closeAt.set(`${e.line}|${e.sym}|${e.t}`, e);
    const used = new Set(), rows = [];
    for (const e of applied) {
        if (e.kind !== 'open') continue;
        const prev = closeAt.get(`${e.line}|${e.sym}|${e.t}`);
        if (prev) used.add(prev);
        rows.push({ t: e.t, line: e.line, sym: e.sym, text: trdOpenLine(e, prev || null, now) });
    }
    for (const e of applied) if (e.kind === 'close' && !used.has(e)) rows.push({ t: e.t, line: e.line, sym: e.sym, text: trdExitLine(e, now) });
    if (!rows.length) return null;
    rows.sort((a, b) => (a.t - b.t) || (a.line < b.line ? -1 : a.line > b.line ? 1 : 0) || (a.sym < b.sym ? -1 : 1));
    const late = rows.some(r => now - r.t > 30 * 60000);
    let txt = `📈 <b>TREND DENEMESİ</b> · ${lspDate(tH + TRD_H4)} kapanışı (TR)\n<i>Kâğıt üstü: gerçek işlem açılmaz.</i>\n\n` + rows.map(r => r.text).join('\n');
    if (skips > 0) txt += `\n\nℹ️ ${skips} dönüş günlük trende ters olduğu için 4S+GÜNLÜK hattında alınmadı.`;
    if (TRD_CHART_MAX > 0 && trdChartPicks(applied, now).length > TRD_CHART_MAX) txt += `\n\n📷 En fazla ${TRD_CHART_MAX} coin için grafik resmi gönderilir; diğerlerinin grafiği için <b>/trend coin</b> yazın (ör. <b>/trend btc</b>).`;
    if (late) txt += `\n<i>⏱ Bot kapalıyken ya da veri gecikince kaçırılan dönüşler de dahildir.</i>`;
    return txt;
}

// ---------- Mesaj kuyruğu (Telegram erişilemezse kaybolmasın) ----------
async function trdFlushOutbox() {
    if (!trd || trdOutboxBusy) return;
    trdOutboxBusy = true;
    try {
        for (let k = 0; k < 5 && trd && trd.outbox.length; k++) {
            const r = await sendTelegramMessage(trd.outbox[0]);
            if (!r) break;
            trd.outbox.shift();
            trdSaveLocal();
            await sleep(300);
        }
    } catch (e) {
    } finally {
        trdOutboxBusy = false;
    }
}

async function trdQueue(text) {
    if (!trd || !text) return;
    trd.outbox.push(text);
    if (trd.outbox.length > TRD_MAX_OUTBOX) trd.outbox.shift();
    trdSaveLocal();
    await trdFlushOutbox();
}

async function trdAnnounceStart() {
    if (!trd || trd.announced) return;
    const now = Date.now();
    const next = (Math.floor((now - TRD_DELAY_MS) / TRD_H4) + 1) * TRD_H4 + TRD_DELAY_MS;
    const r = await sendTelegramMessage(`📈 <b>GÜNLÜK TREND DENEMESİ BAŞLADI (kâğıt üstü)</b>\n\nGrafiklerdeki renkli trend şeridi türünden bir sistem (SuperTrend 10/3) gerçek para olmadan, canlı veriyle sınanıyor. Emir verilmez.\nŞerit yeşile dönünce <b>AL</b>, kırmızıya dönünce <b>SAT</b>; işlem ters dönüşe kadar tutulur (dönüşte eski işlem kapanır, ters yönde yenisi açılır).\n\n<b>İki hat:</b>\n• <b>GÜNLÜK</b>: günlük mumlarda her dönüş. Tarama her gün 03:01 (TR).\n• <b>4S+GÜNLÜK</b>: 4 saatlik dönüş, yalnız günlük trendle aynı yöndeyse alınır. Tarama 4 saatte bir: 03:01, 07:01, 11:01, 15:01, 19:01, 23:01 (TR).\n\n💼 Her hat için ayrı ${lspUsd(TRD_EQUITY0)} sanal kasa; her işlem kasanın 1/${trdN()}'i, kaldıraçsız; maliyet ve fonlama dahil.\n🔸 Başlangıçta açık işlem yok: pozisyonlar ilk dönüşlerle birikir (günlük hatta bu birkaç hafta sürebilir).\n⏱ İlk tarama: <b>${lspDate(next)}</b> (TR). Dönüş olursa özet mesaj gelir.\n\n📚 <b>Geri test referansı</b> (yalnız bugünkü coinlerle, olduğundan iyimser olabilir): GÜNLÜK hat 2021-2026'da 2.561 işlem, kazanma oranı %39.7, tipik (ortadaki) işlem −%6.9; ortalama +%5.8 ama kazancın büyük kısmı en iyi %1'lik işlemlerden (onlar çıkınca +%0.8). 4S+GÜNLÜK yalnız son 2 yılda test edildi: işlem başına ortalama +%0.5, kanıt zayıf (o dönem coinler sert düştü, işlemlerin %70'i kısaydı).\n<i>Anlamlı bir yargı için en az 50 kapanmış işlem, güvenli yargı için aylar gerekir.</i>\n\n⌨️ <b>/trend</b> durum | <b>/trend acik</b> | <b>/trend rapor</b> | <b>/trend son</b>`);
    if (r) {
        trd.announced = true; trd.dirty = true; trdSaveLocal();
        trdBackupToTelegram('💾 Trend denemesi yedeği (başladı)').catch(() => {});
    }
}

// Kasa, işlem listesinin SAF bir işlevidir: olaylar zaman sırasıyla (aynı anda: önce çıkışlar, sonra girişler, coin adı sırasıyla) yeniden oynatılır.
// Her işlemin büyüklüğü = girişteki kapanmış kasanın 1/N'i. Böylece bir coinin verisi geç gelse (kesinti, yeniden deneme) bile sonuç, her şey
// zamanında işlenmiş gibi AYNI çıkar; kapanmış kasa, en büyük düşüş ve açık pozisyonların büyüklüğü hep tutarlıdır.
function trdRecompute(st) {
    for (const line of TRD_LINES) {
        const evs = [];
        for (const t of st.closed) if (t.l === line) { evs.push({ t: t.t0, k: 1, s: t.s, o: t }); evs.push({ t: t.t1, k: 0, s: t.s, o: t, close: true }); }
        for (const [sym, p] of Object.entries(st[line].pos)) evs.push({ t: p.t, k: 1, s: sym, o: p });
        evs.sort((a, b) => (a.t - b.t) || (a.k - b.k) || (a.s < b.s ? -1 : a.s > b.s ? 1 : 0));
        let eq = TRD_EQUITY0, peak = TRD_EQUITY0, mdd = 0;
        for (const ev of evs) {
            if (!ev.close) { ev.o.q = eq; continue; }
            eq += ev.o.q * ev.o.w * ev.o.n;
            if (eq > peak) peak = eq;
            const dd = eq / peak - 1;
            if (dd < mdd) mdd = dd;
        }
        st.eq[line] = eq; st.peak[line] = peak; st.maxDD[line] = mdd;
    }
}

// ---------- Tarama ----------
async function trdScan(now, coins, tD, tH, universeN) {
    const st = trd;
    const t0 = Date.now();
    const out = await lspPool(coins, (s) => (Date.now() - t0 > TRD_SCAN_BUDGET_MS ? { sym: s, skipped: true } : trdProcessCoin(st, s, tD, tH, now)), 4);
    if (trd !== st) return;                                    // tarama sırasında sıfırlandı: sonuç atılır
    const events = [];
    const failed = [];
    coins.forEach((s, i) => {
        const r = out[i];
        if (r && r.skipped) return;                              // süre bütçesi doldu: bir sonraki dakikalık kontrolde devam
        if (!r) { failed.push(s); return; }
        if (r.wmD !== null) st.D.t[s] = r.wmD;
        if (r.wmH !== null) st.H.t[s] = r.wmH;
        for (const e of r.ev) events.push(e);
        if (r.lastClose) st.px[s] = r.lastClose;
        if (r.behind) failed.push(s); else trdCoinFail.delete(s);
    });
    const fail = failed.length;
    const systemic = fail > Math.max(3, universeN * 0.4);        // çoğu coin birden başarısız: borsa/ağ sorunu; tek tek coin sorunu değil
    for (const s of failed) {                                    // tek coin sorununda üstel bekleme (en çok 30 dk); genel kesintide 2 dk'da bir
        const f = trdCoinFail.get(s) || { n: 0, until: 0 };
        if (!systemic) f.n++;
        f.until = now + (systemic ? 120000 : Math.min(30 * 60000, 120000 * Math.pow(2, Math.max(0, f.n - 1))));
        trdCoinFail.set(s, f);
    }
    // olayları zaman sırasıyla kasaya işle (aynı anda: önce çıkış, sonra giriş, sonra alınmayan)
    const KO = { close: 0, open: 1, skip: 2 };
    events.sort((a, b) => (a.t - b.t) || (KO[a.kind] - KO[b.kind]) || (a.line < b.line ? -1 : a.line > b.line ? 1 : 0) || (a.sym < b.sym ? -1 : a.sym > b.sym ? 1 : 0));
    const applied = [];
    let skips = 0;
    for (const e of events) {
        const L = st[e.line];
        if (e.kind === 'skip') { skips++; st.skipped++; continue; }
        if (e.kind === 'open') {
            L.pos[e.sym] = { d: e.d, e: e.e, t: e.t, sl: e.sl, r0: e.r0, w: 1 / trdN(), q: st.eq[e.line] };
            applied.push(e);
            continue;
        }
        const pos = L.pos[e.sym];
        if (!pos || pos.t !== e.t0 || pos.d !== e.d) continue;          // tutarsız kayıt: yoksay (olmamalı)
        st.closed.push({ l: e.line, s: e.sym, d: pos.d, t0: pos.t, t1: e.t, e: pos.e, x: e.x, r0: pos.r0, n: e.net, f: e.fund, fe: e.fe, w: pos.w, q: pos.q });
        delete L.pos[e.sym];
        applied.push(e);
    }
    if (st.closed.length > TRD_MAX_CLOSED) st.closed.splice(0, st.closed.length - TRD_MAX_CLOSED);   // gerçekçi değil (yıllarca sürer); yalnız dosya boyutu sigortası
    if (applied.length) trdRecompute(st);
    st.pxT = now; st.dirty = true;
    if (coins.length >= Math.ceil(universeN * 0.5)) {            // tam tarama; birkaç coinlik yeniden deneme turları sayılmaz
        st.scans++;
        st.lastScan = { t: now, coins: coins.length, fail, events: applied.length, tH, tD };
    } else {
        st.lastRetry = { t: now, coins: coins.length, fail, events: applied.length };
    }
    trdSaveLocal();
    const txt = trdDigestText(applied, skips, tH, now);
    if (txt) await trdQueue(txt);
    // özet gittiyse (kuyrukta bekleyen yoksa): yeni girişlerin grafik resimleri; arka planda gider, tarama ve özet bundan etkilenmez
    if (txt && TRD_CHART_MAX > 0 && trd === st && !st.outbox.length) {
        const picks = trdChartPicks(applied, now).slice(0, TRD_CHART_MAX);
        if (picks.length) chtAutoSchedule(picks);
    }
    if (systemic) {
        trdRetryAt = now + 5 * 60000;
        if (now - trdLastWarnAt > 2 * 3600000) {
            trdLastWarnAt = now;
            await sendTelegramMessage(`⚠️ <b>Trend denemesi:</b> ${fail}/${universeN} coinin mumu alınamadı, 5 dk sonra yeniden denenecek. Kayıtlı sonuçlar etkilenmez; kaçırılan dönüşler geriye dönük işlenir.`).catch(() => {});
        }
    }
    // yedek: günde bir (ya da değişiklik varsa kapanışta); her taramada belge göndermemek için
    if (st.dirty && now - (st.lastBackupAt || 0) >= TRD_BACKUP_EVERY_MS && !st.backupPending) trdBackupToTelegram('💾 Trend denemesi yedeği (günlük)').catch(() => {});
}

// ---------- Zamanlayıcı ----------
async function trdTick() {
    if (!trd || trdTickLock) return;
    trdTickLock = true;
    try {
        const now = Date.now();
        if (trd.backupPending && !trdBusy && now >= trdBackupRetryAt) {      // başarısız yedek: 10 dakikada bir yeniden dene
            trdBackupRetryAt = now + 10 * 60000;
            trdBackupToTelegram('💾 Trend denemesi yedeği (yeniden deneme)').catch(() => {});
        }
        if (trd.outbox.length) await trdFlushOutbox();
        if (!trd || !trd.active || trdBusy) return;
        if (!trd.announced) await trdAnnounceStart();
        if (now < trdRetryAt) return;
        const tD = trdLatestClosedOpen(now, TRD_DAY), tH = trdLatestClosedOpen(now, TRD_H4);
        const universe = trdUniverse();
        let changed = false;
        for (const s of universe) {                                          // listeye sonradan eklenen coin: geçmiş dönüşler sayılmaz
            if (trd.D.t[s] === undefined) { trd.D.t[s] = tD; changed = true; }
            if (trd.H.t[s] === undefined) { trd.H.t[s] = tH; changed = true; }
        }
        const behind = universe.filter(s => ((trd.D.t[s] || 0) < tD || (trd.H.t[s] || 0) < tH) && now >= ((trdCoinFail.get(s) || {}).until || 0));
        if (!behind.length) { if (changed) trdSaveLocal(); return; }
        trdBusy = true;
        try {
            await trdScan(now, behind, tD, tH, universe.length);
            trdFailCount = 0;
        } catch (e) {
            trdFailCount++;
            trdRetryAt = Date.now() + Math.min(60, 5 * trdFailCount) * 60000;
            console.error('Trend denemesi taraması hatası:', e && e.message);
            if (trdFailCount === 1 || trdFailCount % 6 === 0) {
                await sendTelegramMessage(`⚠️ <b>Trend denemesi:</b> tarama tamamlanamadı (${btEsc(e && e.message ? e.message : 'bilinmeyen hata')}).\n${Math.min(60, 5 * trdFailCount)} dk sonra tekrar denenecek. Kayıtlı sonuçlar etkilenmez.`).catch(() => {});
            }
        } finally {
            trdBusy = false;
        }
    } catch (e) {
        console.error('Trend denemesi zamanlayıcı hatası:', e && e.message);
    } finally {
        trdTickLock = false;
    }
}

// ---------- Komutlar ----------
function trdMarks(prices) {
    const mark = (sym) => { const p = prices && prices.get(sym); return p > 0 ? p : (trd.px[sym] || 0); };
    return mark;
}

async function trdStatusText() {
    if (!trd) return `📈 Trend denemesi kaydı yok. Başlatmak için: <b>/trend baslat</b>`;
    let prices = null;
    try { prices = await lspFetchPrices(); } catch (e) {}
    const mark = trdMarks(prices);
    const now = Date.now();
    const next = (Math.floor((now - TRD_DELAY_MS) / TRD_H4) + 1) * TRD_H4 + TRD_DELAY_MS;
    const state = !trd.active ? '⏸ DURDURULDU' : (trdBusy ? '🔄 TARANIYOR' : '✅ ÇALIŞIYOR');
    let txt = `📈 <b>GÜNLÜK TREND DENEMESİ (kâğıt üstü)</b>\nDurum: ${state} | başlangıç ${lspDate(trd.startedAt)}\n`;
    if (trd.active) txt += `⏱ Sonraki tarama: <b>${lspDate(next)}</b> (${lspDur(next - now)} sonra)\n`;
    if (trd.lastScan) txt += `🔎 Son tarama: ${lspDate(trd.lastScan.t)} | ${trd.lastScan.coins} coin${trd.lastScan.fail ? `, ${trd.lastScan.fail} sorunlu` : ''}, ${trd.lastScan.events} olay\n`;
    const bad = Array.from(trdCoinFail.entries()).filter(([, f]) => f.n >= 3).map(([sym]) => lspName(sym));
    if (bad.length) txt += `⚠️ Verisi alınamayan coin: ${bad.slice(0, 12).join(', ')}${bad.length > 12 ? ' …' : ''} (bu coinlerin dönüşleri veri gelene dek bekler, kaçan dönüşler sonradan işlenir)\n`;
    txt += `\n💼 <b>Sanal kasa</b> (başlangıç ${lspUsd(TRD_EQUITY0)}; her işlem kasanın 1/${trdN()}'i, kaldıraçsız)\n`;
    for (const line of TRD_LINES) {
        const L = trd[line], s = trdStats(trd.closed.filter(t => t.l === line));
        let unreal = 0, nL = 0, nS = 0;
        for (const [sym, p] of Object.entries(L.pos)) {
            if (p.d === 1) nL++; else nS++;
            const m = mark(sym);
            if (m > 0) unreal += p.q * p.w * p.d * (m / p.e - 1);
        }
        txt += `• <b>${TRD_LINE_NAME[line]}:</b> kapanmış kasa ${lspUsd(trd.eq[line])} (${trdPctTxt(trd.eq[line] / TRD_EQUITY0 - 1, 2)}) | anlık ${lspUsd(trd.eq[line] + unreal)} | açık ${nL + nS} (${nL} AL, ${nS} SAT) | kapanmış ${s.n} işlem${s.n ? ` | kazanma %${(s.wr * 100).toFixed(0)} | işlem başı ort. ${trdPctTxt(s.mean, 2)}` : ''}\n`;
    }
    txt += `\n<i>Ayrıntı: /trend acik (açık pozisyonlar), /trend rapor (istatistik), /trend son (son kapanan işlemler).</i>`;
    if (trd.closed.length < 50) txt += `\n<i>Şu an ${trd.closed.length} kapanmış işlem var: sonuçlar rastgele dalgalanmadan ayırt edilemez, aceleyle karar vermeyin.</i>`;
    return txt;
}

async function trdOpenText() {
    if (!trd) return `📈 Trend denemesi kaydı yok. Başlatmak için: <b>/trend baslat</b>`;
    let prices = null;
    try { prices = await lspFetchPrices(); } catch (e) {}
    const mark = trdMarks(prices);
    const now = Date.now();
    let txt = `📂 <b>TREND DENEMESİ: AÇIK POZİSYONLAR</b>\n<i>Parantez: girişten beri pozisyon yönündeki değişim, tutma süresi.</i>\n`;
    for (const line of TRD_LINES) {
        const rows = Object.entries(trd[line].pos).map(([sym, p]) => {
            const m = mark(sym);
            const chg = m > 0 ? p.d * (m / p.e - 1) : null;
            return { sym, p, chg };
        });
        rows.sort((a, b) => ((b.chg === null ? -9 : b.chg) - (a.chg === null ? -9 : a.chg)));
        txt += `\n<b>${TRD_LINE_NAME[line]}</b> (${rows.length})\n`;
        for (const [d, nm, em] of [[1, 'AL', '🟢'], [-1, 'SAT', '🔴']]) {
            const g = rows.filter(r => r.p.d === d);
            txt += `${em} ${nm} (${g.length}): ${g.map(r => `${lspName(r.sym)} ${r.chg === null ? '' : trdPctTxt(r.chg, 1) + ' '}(${lspDur(now - r.p.t)})`).join(', ') || '-'}\n`;
        }
    }
    return txt;
}

function trdLastText() {
    if (!trd || !trd.closed.length) return `📈 Henüz kapanmış işlem yok.`;
    const last = trd.closed.slice(-15).reverse();
    let txt = `🧾 <b>TREND DENEMESİ: SON KAPANAN İŞLEMLER</b> (${trd.closed.length} işlemden son ${last.length})\n`;
    for (const t of last) {
        txt += `${lspShort(t.t1)} ${lsp2(lspTR(t.t1).getUTCHours())}:${lsp2(lspTR(t.t1).getUTCMinutes())} · <b>${lspName(t.s)}</b> ${t.d === 1 ? '🟢 AL' : '🔴 SAT'} [${TRD_LINE_NAME[t.l]}] → <b>${trdPctTxt(t.n)}</b> (${lspDur(t.t1 - t.t0)})\n`;
    }
    return txt;
}

function trdReportText() {
    if (!trd) return `📈 Trend denemesi kaydı yok. Başlatmak için: <b>/trend baslat</b>`;
    let txt = `📈 <b>TREND DENEMESİ: RAPOR</b>\n<i>Tüm rakamlar maliyet ve fonlama düşüldükten sonra, işlemin kendi yönünde (AL ise yükseliş, SAT ise düşüş kazandırır).</i>\n`;
    for (const line of TRD_LINES) {
        const s = trdStats(trd.closed.filter(t => t.l === line));
        txt += `\n<b>${TRD_LINE_NAME[line]}</b> — ${s.n} kapanmış, ${Object.keys(trd[line].pos).length} açık\n`;
        if (!s.n) { txt += `Henüz kapanmış işlem yok.\n`; continue; }
        txt += `• kazanma oranı %${(s.wr * 100).toFixed(0)} (${s.wins}/${s.n}) | ortalama işlem ${trdPctTxt(s.mean, 2)} | tipik (ortadaki) işlem ${trdPctTxt(s.med, 2)}\n`;
        if (s.exTop !== null) txt += `• en iyi ${s.k1} işlem hariç ortalama: ${trdPctTxt(s.exTop, 2)} <i>(kazanç birkaç büyük işleme mi bağlı?)</i>\n`;
        txt += `• AL: ${s.nL} işlem${s.meanL !== null ? ' ort. ' + trdPctTxt(s.meanL, 2) : ''} | SAT: ${s.nS} işlem${s.meanS !== null ? ' ort. ' + trdPctTxt(s.meanS, 2) : ''} | ort. tutma ${lspDur(s.hold)}\n`;
        txt += `• kasa ${lspUsd(trd.eq[line])} (${trdPctTxt(trd.eq[line] / TRD_EQUITY0 - 1, 2)}) | en büyük düşüş ${trdPctTxt(trd.maxDD[line], 1)}\n`;
    }
    txt += `\nℹ️ 4S+GÜNLÜK hattında günlük trende ters olduğu için alınmayan dönüş: ${trd.skipped}`;
    const nEst = trd.closed.filter(t => t.fe).length;
    if (nEst) txt += `\nℹ️ ${nEst} işlemde fonlama verisi alınamadı, sabit tahmin kullanıldı (etkisi küçüktür).`;
    txt += `\n\n📚 <b>Geri test referansı</b> (2021-2026, 85 coin, yalnız bugünkü coinler: olduğundan iyimser olabilir)\n• GÜNLÜK: 2.561 işlem, kazanma %39.7, tipik (ortadaki) işlem −%6.9, ortalama +%5.8; en iyi %1'lik işlemler çıkınca +%0.8. Eşit ağırlıklı portföy yıllık ≈ +%8, en büyük düşüş −%64.\n• 4S+GÜNLÜK (yalnız son 2 yıl): işlem başına ortalama +%0.5; fark istatistiksel olarak kanıtlanmış değil ve işlemlerin %70'i kısa (o dönem coinler çöktü).`;
    txt += trd.closed.length < 50 ? `\n\n⚠️ <i>${trd.closed.length} kapanmış işlem çok az: kazanma oranı ve ortalama şansla büyük oynar. En az 50 işlem, güvenli yargı için aylar gerekir.</i>` : `\n\n<i>50+ işlem oldu; yine de ortalamanın birkaç büyük işleme bağlı olup olmadığına (yukarıdaki "en iyi işlemler çıkarılınca" satırı) bakın.</i>`;
    return txt;
}

async function trdHandleCommand(rawTxt, msgId) {
    try {
        const parts = normalizeCommandText(rawTxt).split(/\s+/).filter(Boolean);
        const sub = parts[1] || 'durum';
        if (sub === 'durum') return sendTelegramMessage(await trdStatusText(), msgId);
        if (sub === 'acik') return sendTelegramMessage(await trdOpenText(), msgId);
        if (sub === 'rapor') return sendTelegramMessage(trdReportText(), msgId);
        if (sub === 'son') return sendTelegramMessage(trdLastText(), msgId);
        if (sub === 'dosya') {
            if (!trd) return sendTelegramMessage(`📈 Kayıt yok. Başlatmak için: <b>/trend baslat</b>`, msgId);
            const res = await sendTelegramDocument('trend_deneme.json', JSON.stringify(trd), `📈 Trend denemesi kaydı (${trd.closed.length} kapanmış işlem)`, msgId);
            if (!res) return sendTelegramMessage(`⚠️ Dosya gönderilemedi, birazdan tekrar deneyin.`, msgId);
            return;
        }
        if (sub === 'baslat') {
            if (trdBusy) return sendTelegramMessage(`⏳ Tarama şu anda sürüyor, birkaç dakika sonra <b>/trend</b> yazın.`, msgId);
            if (trd && trd.active) return sendTelegramMessage(`✅ Trend denemesi zaten çalışıyor. Durum için: <b>/trend</b>`, msgId);
            if (trd && trd.fresh) trd = null;                                 // sıfırlamadan sonra: izleme başlangıcı şimdiye alınır
            const fresh = !trd;
            if (!trd) trd = trdNewState();
            trd.active = true; trdRetryAt = 0; trdFailCount = 0; trdRestoreFailed = false; trd.dirty = true;
            if (fresh) trd.announced = false;
            trdSaveLocal();
            trdBackupToTelegram('💾 Trend denemesi yedeği (başlatıldı)').catch(() => {});
            return sendTelegramMessage(`▶️ <b>Trend denemesi ${fresh ? 'başlatılıyor' : 'yeniden başlatılıyor'}.</b>${fresh ? ' Başlangıç mesajı birazdan gelecek.' : '\n<i>Duraklatma sırasında olan dönüşler bir sonraki taramada geriye dönük işlenir.</i>'}`, msgId);
        }
        if (sub === 'durdur') {
            if (!trd || !trd.active) return sendTelegramMessage(`ℹ️ Trend denemesi zaten çalışmıyor.`, msgId);
            trd.active = false; trd.dirty = true; trdSaveLocal();
            trdBackupToTelegram('💾 Trend denemesi yedeği (durduruldu)').catch(() => {});
            return sendTelegramMessage(`⏸ <b>Trend denemesi durduruldu.</b> Kayıtlar silinmedi. Devam etmek için: <b>/trend baslat</b>`, msgId);
        }
        if (sub === 'sifirla') {
            if (trdBusy) return sendTelegramMessage(`⏳ Tarama şu anda sürüyor, birkaç dakika sonra tekrar deneyin.`, msgId);
            if (parts[2] !== 'evet') return sendTelegramMessage(`⚠️ Bu komut trend denemesinin <b>tüm kaydını siler</b> (işlemler, sanal kasalar). Emin iseniz: <b>/trend sifirla evet</b>`, msgId);
            trd = trdNewState(); trd.active = false; trd.fresh = true;       // 'baslat' demeden izleme başlamaz; başlangıç noktası baslat anında yenilenir
            trdSaveLocal();
            trdBackupToTelegram('💾 Trend denemesi yedeği (sıfırlandı)').catch(() => {});
            return sendTelegramMessage(`🗑 Trend denemesi kaydı silindi. Yeni deneme için: <b>/trend baslat</b>`, msgId);
        }
        if (sub !== 'yardim' && sub !== 'help' && sub !== 'komutlar' && !CHT_DETAIL_RE.test(sub) && !CHT_PLAIN_RE.test(sub) && !CHT_DAY_RE.test(sub)) {   // başka bir kelime: coin adı olabilir -> grafik ('/trend sade', '/trend gunluk' coin yazılmamış: yardım)
            const isG = (sub === 'grafik' || sub === 'chart');
            const gTok = isG ? parts[2] : sub;
            const gRest = parts.slice(isG ? 3 : 2);                                      // coinden sonraki sözcükler: günlük / 4s / sade / detay (sırası önemsiz; zaman dilimlerinden sonuncusu geçerli)
            let gKind = 'H';                                                             // varsayılan: 4 saatlik
            for (const x of gRest) { if (CHT_DAY_RE.test(x)) gKind = 'D'; else if (CHT_TF_RE.test(x)) gKind = 'H'; }
            const gPlain = gRest.some(x => CHT_PLAIN_RE.test(x));
            let gWant = null;                                                            // eksen: log / duz (sonuncusu geçerli); yazılmazsa otomatik (fiyat çok oynadıysa logaritmik)
            for (const x of gRest) { if (CHT_LOG_RE.test(x)) gWant = 'log'; else if (CHT_LIN_RE.test(x)) gWant = 'lin'; }
            const gBase = chtCoinToken(gTok);
            if (gBase) return chtCommand(gBase, gKind, msgId, gPlain, gWant);
        }
        return sendTelegramMessage(`📈 <b>TREND DENEMESİ (kâğıt üstü) KOMUTLARI</b>\n• <b>/trend</b> : durum ve sanal kasalar\n• <b>/trend acik</b> : açık pozisyonlar\n• <b>/trend rapor</b> : istatistik ve geri test referansı\n• <b>/trend son</b> : son kapanan işlemler\n• <b>/trend dosya</b> : kaydı dosya olarak gönderir\n• <b>/trend durdur</b> / <b>/trend baslat</b> : duraklat / devam\n• <b>/trend sifirla evet</b> : tüm kaydı siler\n• <b>/trend truth</b> : istediğiniz coinin 4 saatlik trend grafiği (resim; pivot, turuncu ortalama zarfı, sarı kanal, destek/direnç çizgileriyle). Coin adını değiştirin\n• <b>/trend truth gunluk</b> : aynı coinin günlük grafiği\n• <b>/trend truth sade</b> : çizgisiz, sade grafik (sade günlük için: <b>/trend truth gunluk sade</b>)\n• <b>/trend truth log</b> / <b>/trend truth duz</b> : logaritmik / düz fiyat ekseni (yazmazsanız fiyat 3 katından fazla oynamışsa logaritmik, değilse düz gelir)\n• Yeni AL/SAT girişi olunca özetin ardından en fazla 3 coinin 4 saatlik grafiği kendiliğinden gelir.\n\n<i>Gerçek işlem açmaz, borsa anahtarı kullanmaz; canlı sinyal sistemine dokunmaz.</i>`, msgId);
    } catch (e) {
        console.error('Trend komut hatası:', e && e.message);
        return sendTelegramMessage(`⚠️ Komut işlenirken hata oluştu, tekrar deneyin.`, msgId).catch(() => {});
    }
}

function trdDebugState() { return trd; }

// ==========================================
// 14. GRAFİK RESMİ (/trend coin): bağımlılıksız PNG çizici
// ==========================================
// TradingView'e benzeyen koyu grafik: mumlar, SuperTrend şeridi, AL/SAT etiketleri, EMA200 ve Stokastik RSI paneli.
// Yerleşim: üstte 3 satır (ad + kalan süre, A/Y/D/K, gösterge açıklaması), altında grafik; yazılar grafiğin içine binmez, çizgiler panel dışına taşmaz (kırpma kutusu).
// Çizgili görünüm (varsayılan; detail verilirse): haftalık/aylık pivot seviyeleri (mavi), 9'luk EMA zarfı (turuncu: tepe ve dip), eğim kanalı (sarı iki çizgi + koyu kırmızı orta çizgi),
// Yüksek/Düşük ve yakın tepe-dip destek/direnç (noktalı). detail verilmezse sade grafik çizilir (SuperTrend + EMA200 + Stoch).
// Yalnız Node'un kendi zlib'i kullanılır; dış paket yok. Yazı: gömülü harf atlası (Inter yazı tipi, SIL OFL lisansı).
// Saf çizim: ağ ve dosya kullanmaz; aynı girdi her zaman aynı resmi verir (test edilebilir).
const CHT_FONT_B64 = [
    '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'
].join('');
const CHT_W = 1280, CHT_H = 800;
const CHT_MON = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];
const CHT_COL = {
    bg: '#0e1013', grid: '#1b1f25', gridV: '#15181d', axis: '#2b3038', txt: '#e7e9ec', dim: '#8d949e', dark: '#0b0d10',
    up: '#3ddc97', dn: '#ef5350', ema: '#b388ff', k: '#4c9aff', d: '#ff8a3d',
    piv: '#4f8fd6', env: '#ffa53a', chan: '#ffe23a', ctr: '#b71c1c', hl: '#243b6e'
};
const CHT_ENV_MAXD = 52;                                      // turuncu EMA9 (tepe/dip) kutularının seviyesinden en çok kayabileceği piksel (diğer kutular 30)
let chtFontCache = null;

function chtFonts() {
    if (chtFontCache) return chtFontCache;
    const raw = zlib.inflateSync(Buffer.from(CHT_FONT_B64, 'base64'));
    const jl = raw.readUInt32BE(0);
    chtFontCache = { meta: JSON.parse(raw.subarray(4, 4 + jl).toString('utf8')), blob: raw.subarray(4 + jl) };
    return chtFontCache;
}

// ---------- Tuval ve çizim araçları (RGB, 8 bit) ----------
function chtHex(s) { const n = parseInt(s.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }

function chtCanvas(w, h, bg) {
    const buf = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) { buf[i * 3] = bg[0]; buf[i * 3 + 1] = bg[1]; buf[i * 3 + 2] = bg[2]; }
    return { w, h, buf };
}

function chtPut(cv, x, y, col, a) {
    if (x < 0 || y < 0 || x >= cv.w || y >= cv.h || !(a > 0)) return;
    const q = cv.clip;
    if (q && (x < q[0] || x >= q[2] || y < q[1] || y >= q[3])) return;     // kırpma kutusu: [x0, y0, x1, y1)
    const i = (y * cv.w + x) * 3, b = cv.buf;
    if (a >= 1) { b[i] = col[0]; b[i + 1] = col[1]; b[i + 2] = col[2]; return; }
    b[i] = Math.round(b[i] + (col[0] - b[i]) * a);
    b[i + 1] = Math.round(b[i + 1] + (col[1] - b[i + 1]) * a);
    b[i + 2] = Math.round(b[i + 2] + (col[2] - b[i + 2]) * a);
}

// Dikdörtgen (kesirli koordinat: kenar pikselleri oransal karışır)
function chtRect(cv, x0, y0, x1, y1, col, alpha = 1) {
    if (x1 < x0) { const t = x0; x0 = x1; x1 = t; }
    if (y1 < y0) { const t = y0; y0 = y1; y1 = t; }
    const ix0 = Math.max(0, Math.floor(x0)), ix1 = Math.min(cv.w, Math.ceil(x1));
    const iy0 = Math.max(0, Math.floor(y0)), iy1 = Math.min(cv.h, Math.ceil(y1));
    for (let y = iy0; y < iy1; y++) {
        const cy = Math.min(y + 1, y1) - Math.max(y, y0);
        if (!(cy > 0)) continue;
        for (let x = ix0; x < ix1; x++) {
            const cx = Math.min(x + 1, x1) - Math.max(x, x0);
            if (cx > 0) chtPut(cv, x, y, col, alpha * cx * cy);
        }
    }
}

// Kalınlıklı, kenarı yumuşatılmış çizgi (parçaya uzaklığa göre kapsama)
function chtLine(cv, x0, y0, x1, y1, w, col, alpha = 1) {
    if (![x0, y0, x1, y1].every(Number.isFinite)) return;
    const r = w / 2, pad = r + 1;
    const ax = Math.max(0, Math.floor(Math.min(x0, x1) - pad)), bx = Math.min(cv.w - 1, Math.ceil(Math.max(x0, x1) + pad));
    const ay = Math.max(0, Math.floor(Math.min(y0, y1) - pad)), by = Math.min(cv.h - 1, Math.ceil(Math.max(y0, y1) + pad));
    const dx = x1 - x0, dy = y1 - y0, len2 = dx * dx + dy * dy;
    for (let y = ay; y <= by; y++) {
        for (let x = ax; x <= bx; x++) {
            const px = x + 0.5, py = y + 0.5;
            let t = len2 > 0 ? ((px - x0) * dx + (py - y0) * dy) / len2 : 0;
            t = t < 0 ? 0 : (t > 1 ? 1 : t);
            const cov = r + 0.5 - Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
            if (cov > 0) chtPut(cv, x, y, col, alpha * (cov > 1 ? 1 : cov));
        }
    }
}

function chtDashH(cv, y, x0, x1, dash, gap, w, col, alpha = 1) {
    for (let x = x0; x < x1; x += dash + gap) chtRect(cv, x, y - w / 2, Math.min(x + dash, x1), y + w / 2, col, alpha);
}

// Küçük dışbükey çokgen (ok uçları için): piksel başına 4x4 örnek
function chtPoly(cv, pts, col, alpha = 1) {
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), n = pts.length;
    const ax = Math.max(0, Math.floor(Math.min(...xs))), bx = Math.min(cv.w - 1, Math.ceil(Math.max(...xs)));
    const ay = Math.max(0, Math.floor(Math.min(...ys))), by = Math.min(cv.h - 1, Math.ceil(Math.max(...ys)));
    const inside = (px, py) => {
        let s = 0;
        for (let i = 0; i < n; i++) {
            const a = pts[i], b = pts[(i + 1) % n];
            const c = (b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0]);
            if (c > 0) s |= 1; else if (c < 0) s |= 2;
        }
        return s !== 3;
    };
    for (let y = ay; y <= by; y++) {
        for (let x = ax; x <= bx; x++) {
            let cnt = 0;
            for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (inside(x + (sx + 0.5) / 4, y + (sy + 0.5) / 4)) cnt++;
            if (cnt) chtPut(cv, x, y, col, alpha * cnt / 16);
        }
    }
}

// Yuvarlak köşeli dikdörtgen (işaretli uzaklık alanı ile yumuşak kenar)
function chtRRect(cv, x0, y0, x1, y1, r, col, alpha = 1) {
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, hw = (x1 - x0) / 2, hh = (y1 - y0) / 2;
    r = Math.min(r, hw, hh);
    const ax = Math.max(0, Math.floor(x0) - 1), bx = Math.min(cv.w - 1, Math.ceil(x1) + 1);
    const ay = Math.max(0, Math.floor(y0) - 1), by = Math.min(cv.h - 1, Math.ceil(y1) + 1);
    for (let y = ay; y <= by; y++) {
        for (let x = ax; x <= bx; x++) {
            const qx = Math.abs(x + 0.5 - cx) - (hw - r), qy = Math.abs(y + 0.5 - cy) - (hh - r);
            const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
            const cov = 0.5 - d;
            if (cov > 0) chtPut(cv, x, y, col, alpha * (cov > 1 ? 1 : cov));
        }
    }
}

function chtTextWidth(str, font) {
    const f = chtFonts().meta[font];
    let w = 0;
    for (const ch of String(str)) { const g = f.g[String(ch.codePointAt(0))] || f.g['63']; w += g ? g[0] / 16 : 0; }
    return w;
}

// y = taban çizgisi; align: 'l' | 'r' | 'c'
function chtText(cv, str, x, y, font, col, align = 'l', alpha = 1) {
    const F = chtFonts(), f = F.meta[font];
    const w = chtTextWidth(str, font);
    let px = align === 'r' ? x - w : (align === 'c' ? x - w / 2 : x);
    for (const ch of String(str)) {
        const g = f.g[String(ch.codePointAt(0))] || f.g['63'];
        if (!g) continue;
        if (g[3] > 0) {
            const gx = Math.round(px) + g[1], gy = Math.round(y) + g[2], off = g[5];
            for (let j = 0; j < g[4]; j++) {
                for (let i = 0; i < g[3]; i++) {
                    const a = F.blob[off + j * g[3] + i];
                    if (a) chtPut(cv, gx + i, gy + j, col, alpha * a / 255);
                }
            }
        }
        px += g[0] / 16;
    }
    return w;
}

// ---------- PNG kodlayıcı ----------
const CHT_CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0; }
    return t;
})();
function chtCrc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CHT_CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function chtPngChunk(type, data) {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(chtCrc32(td), 0);
    return Buffer.concat([len, td, crc]);
}
function chtEncodePng(cv) {
    const w = cv.w, h = cv.h, bpp = 3, stride = w * bpp;
    const raw = Buffer.alloc((stride + 1) * h);
    const cand = [0, 1, 2, 3, 4].map(() => new Uint8Array(stride));
    for (let y = 0; y < h; y++) {
        const row = cv.buf.subarray(y * stride, (y + 1) * stride);
        const prev = y > 0 ? cv.buf.subarray((y - 1) * stride, y * stride) : null;
        let best = 0, bestSum = Infinity;
        for (let f = 0; f < 5; f++) {
            const out = cand[f];
            let sum = 0;
            for (let i = 0; i < stride; i++) {
                const a = i >= bpp ? row[i - bpp] : 0, b = prev ? prev[i] : 0, c = (i >= bpp && prev) ? prev[i - bpp] : 0;
                let pred;
                if (f === 0) pred = 0;
                else if (f === 1) pred = a;
                else if (f === 2) pred = b;
                else if (f === 3) pred = (a + b) >> 1;
                else { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); pred = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c); }
                const v = (row[i] - pred) & 255;
                out[i] = v; sum += v < 128 ? v : 256 - v;
            }
            if (sum < bestSum) { bestSum = sum; best = f; }
        }
        raw[y * (stride + 1)] = best;
        raw.set(cand[best], y * (stride + 1) + 1);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chtPngChunk('IHDR', ihdr), chtPngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chtPngChunk('IEND', Buffer.alloc(0))]);
}

// ---------- Göstergeler (grafik için seri halinde) ----------
function chtEmaSeries(c, period) {
    const n = c.length, out = new Float64Array(n).fill(NaN);
    if (n < period) return out;
    const k = 2 / (period + 1);
    let s = 0;
    for (let i = 0; i < period; i++) s += c[i];
    let e = s / period;
    out[period - 1] = e;
    for (let i = period; i < n; i++) { e = c[i] * k + e * (1 - k); out[i] = e; }
    return out;
}

// Stokastik RSI (botun calculateStochRSI'siyle aynı hesap; her çubuk için ayrı değer). K ve D: 0..100, tanımsızsa NaN.
function chtStochSeries(c, period = 14, kS = 3, dS = 3) {
    const n = c.length, K = new Float64Array(n).fill(NaN), D = new Float64Array(n).fill(NaN);
    if (n < 2 * period + kS + dS - 2) return { k: K, d: D };
    const rsi = new Float64Array(n).fill(NaN);
    const toRsi = (g, l) => (l === 0 ? (g === 0 ? 50 : 100) : 100 - (100 / (1 + (g / l))));
    let g = 0, l = 0;
    for (let i = 1; i <= period; i++) { const ch = c[i] - c[i - 1]; if (ch > 0) g += ch; else l += -ch; }
    let ag = g / period, al = l / period;
    rsi[period] = toRsi(ag, al);
    for (let i = period + 1; i < n; i++) {
        const ch = c[i] - c[i - 1];
        ag = (ag * (period - 1) + (ch > 0 ? ch : 0)) / period;
        al = (al * (period - 1) + (ch < 0 ? -ch : 0)) / period;
        rsi[i] = toRsi(ag, al);
    }
    const st = new Float64Array(n).fill(NaN);
    for (let i = 2 * period - 1; i < n; i++) {
        let lo = Infinity, hi = -Infinity;
        for (let j = i - period + 1; j <= i; j++) { if (rsi[j] < lo) lo = rsi[j]; if (rsi[j] > hi) hi = rsi[j]; }
        st[i] = hi === lo ? 50 : ((rsi[i] - lo) / (hi - lo)) * 100;
    }
    const k0 = 2 * period - 1 + kS - 1, d0 = k0 + dS - 1;
    for (let i = k0; i < n; i++) { let s = 0; for (let j = i - kS + 1; j <= i; j++) s += st[j]; K[i] = s / kS; }
    for (let i = d0; i < n; i++) { let s = 0; for (let j = i - dS + 1; j <= i; j++) s += K[j]; D[i] = s / dS; }
    return { k: K, d: D };
}

// ---------- Eksen yardımcıları ----------
function chtNiceStep(raw) {
    const e = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / e;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * e;
}
function chtTicks(lo, hi, maxN) {
    const step = chtNiceStep((hi - lo) / Math.max(2, maxN - 1));
    const out = [];
    for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-9; v += step) out.push(Math.round(v / step) * step);
    return { step, ticks: out, dec: Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)) };
}
function chtFmtDefault(val) {
    if (!val || isNaN(val)) return '0.00';
    const ref = Math.abs(val);
    return Number(val).toFixed(ref < 0.001 ? 7 : ref < 0.1 ? 6 : ref < 1 ? 5 : ref < 10 ? 4 : ref < 1000 ? 2 : 1);
}
// Logaritmik eksen çizgileri (fiyat ölçeği "eşit yüzde = eşit yükseklik" iken): 1, 2, 5, sonra 1.5, 3, 7, sonra 4, 6, 8, 2.5, 1.2 (x 10'un kuvvetleri) değerlerinden,
// önem sırasıyla seçilir ve seçilenlerin her biri öbürlerinden en az minPx piksel uzakta kalır. pxPerLn: doğal logaritmada 1 birimin piksel karşılığı.
// Dönüş: { ticks (artan), dec (yazıdaki ondalık sayısı) } ; 3'ten az çizgi çıkarsa null (dar aralıkta çağıran doğrusal çizgilere döner).
const CHT_LOG_CLASSES = [[1], [2, 5], [3, 1.5, 7], [4, 6, 8, 2.5, 1.2]];
function chtLogTicks(lo, hi, pxPerLn, minPx) {
    if (!(lo > 0 && hi > lo && pxPerLn > 0 && Number.isFinite(pxPerLn) && minPx > 0)) return null;
    const e0 = Math.floor(Math.log10(lo)) - 1, e1 = Math.ceil(Math.log10(hi)) + 1, out = [];
    for (const cl of CHT_LOG_CLASSES) {
        const cand = [];
        for (let e = e0; e <= e1; e++) for (const m of cl) { const v = Number((m * Math.pow(10, e)).toPrecision(12)); if (v >= lo && v <= hi) cand.push(v); }
        cand.sort((a, b) => a - b);
        for (const v of cand) if (out.every(u => Math.abs(Math.log(v / u)) * pxPerLn >= minPx - 1e-9)) out.push(v);
    }
    out.sort((a, b) => a - b);
    if (out.length < 3) return null;
    let dec = 0;
    for (const v of out) { let d = 0; while (d < 12 && Math.abs(v - Number(v.toFixed(d))) > 1e-9 * v) d++; if (d > dec) dec = d; }
    return { ticks: out, dec };
}

// Etiket kutularının üst üste binmesini önler (y merkezleri; en az gap aralık)
function chtSpread(items, gap, lo, hi) {
    // Kutular birbirine en az gap piksel uzakta olsun, [lo, hi] içinde kalsın ve toplam kayma (kareler toplamı) en az olsun:
    // z = y - sıra*gap yapılınca sorun "z azalmayan olsun" sorusuna döner (komşu ihlalleri birleştirme yöntemiyle çözülür), sonra sınırlara kırpılır.
    // Böylece yakın iki kutu (K ve D) tek tarafa değil, eşit miktarda iki yana açılır; kutular özgün nesneleri bozmaz (kopya döner, y0 = gerçek seviye).
    const a = items.map(t => Object.assign({}, t, { y0: t.y })).sort((p, q) => p.y - q.y);
    const n = a.length;
    if (!n) return a;
    const blocks = [];
    for (let i = 0; i < n; i++) {
        blocks.push({ sum: a[i].y - i * gap, cnt: 1, i0: i });
        while (blocks.length > 1 && blocks[blocks.length - 2].sum / blocks[blocks.length - 2].cnt > blocks[blocks.length - 1].sum / blocks[blocks.length - 1].cnt) {
            const q = blocks.pop(), p = blocks[blocks.length - 1]; p.sum += q.sum; p.cnt += q.cnt;
        }
    }
    const top = hi - (n - 1) * gap;                                  // en üstteki kutunun en büyük değeri (en alttaki kutu hi'yi aşmasın)
    for (const bl of blocks) {
        const m = Math.min(Math.max(bl.sum / bl.cnt, lo), Math.max(top, lo));
        for (let j = bl.i0; j < bl.i0 + bl.cnt; j++) a[j].y = m + j * gap;
    }
    return a;
}

// Sağ eksen kutularını yerleştirir. items önem sırasındadır: ilki (son fiyat) olduğu yerde kalır. Her kutu kendi seviyesine en yakın boş yere konur:
// diğer kutulara en az gap piksel uzakta, kendi seviyesinden en çok maxD piksel kayık (kutuda kendi maxD değeri varsa o geçerli), [lo, hi] aralığında (eşit uzaklıkta yukarıdaki yer seçilir)
// ve kutuların dikey SIRASI seviyelerin sırasıyla aynı kalır (daha yüksek fiyatın kutusu hiçbir zaman daha alçak fiyatın kutusunun altına düşmez).
// Böyle bir yer yoksa kutu hiç çizilmez (seviye çizgisi yine görünür): hiçbir kutu seviyesinden çok uzağa itilip ya da sırası bozulup yanıltmaz. Dönüş: y'ye göre sıralı, y0 = gerçek seviye.
function chtPlaceTags(items, gap, lo, hi, maxD) {
    const eps = 1e-9, placed = [];
    for (const t of items) {
        const y0 = Math.min(hi, Math.max(lo, t.y));
        const cands = [y0];
        for (const q of placed) cands.push(q.y + gap, q.y - gap);
        const md = Number.isFinite(t.maxD) ? t.maxD : maxD;
        let best = null;
        for (const p of cands) {
            if (p < lo - eps || p > hi + eps || Math.abs(p - y0) > md + eps) continue;
            if (placed.some(q => Math.abs(p - q.y) < gap - eps || (t.y < q.y0 - eps && p > q.y) || (t.y > q.y0 + eps && p < q.y))) continue;
            const d = Math.abs(p - y0), bd = best === null ? Infinity : Math.abs(best - y0);
            if (d < bd - eps || (Math.abs(d - bd) <= eps && p < best)) best = p;
        }
        if (best !== null) placed.push(Object.assign({}, t, { y: best, y0: t.y }));
    }
    return placed.sort((a, b) => a.y - b.y);
}

// ---------- Ek hesaplar (yalnız "detay" görünümü ve kalan süre yazısı için) ----------
// Kalan süreyi okunur yazar: "2 sa 31 dk", "42 dk", "1 gün 3 sa"
function chtFmtDur(ms) {
    const m = Math.max(1, Math.floor(ms / 60000)), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
    if (d > 0) return d + ' gün ' + h + ' sa';
    if (h > 0) return h + ' sa ' + mm + ' dk';
    return mm + ' dk';
}

// Dönem anahtarı: 'M' = takvim ayı (UTC), 'W' = hafta (pazartesi 00:00 UTC'de başlar; 1970-01-05 bir pazartesiydi)
function chtPeriodKey(t, mode) {
    if (mode === 'M') { const d = new Date(t); return d.getUTCFullYear() * 12 + d.getUTCMonth(); }
    return Math.floor((t - 345600000) / 604800000);
}
function chtPeriodStart(key, mode) {
    return mode === 'M' ? Date.UTC(Math.floor(key / 12), key % 12, 1) : key * 604800000 + 345600000;
}

// Klasik pivot seviyeleri: bir dönemin seviyeleri, bir önceki dönemin en yüksek / en düşük / kapanış değerinden hesaplanır.
// Dönüş: [{ k0, k1, edge, lv:{P,R1,R2,R3,S1,S2,S3} }]  (k: görünen aralıktaki mum sırası, s0 = ilk görünen çubuk; edge: son dönem, sağ kenara uzar)
function chtPivotSegs(bars, live, mode, s0) {
    const n = bars.t.length, m = n + (live ? 1 : 0), per = [];
    for (let i = 0; i < m; i++) {
        const cl = i < n;
        const t = cl ? bars.t[i] : live.t, h = cl ? bars.h[i] : live.h, l = cl ? bars.l[i] : live.l, c = cl ? bars.c[i] : live.c;
        const key = chtPeriodKey(t, mode), last = per[per.length - 1];
        if (last && last.key === key) { if (h > last.H) last.H = h; if (l < last.L) last.L = l; last.C = c; last.i1 = i; }
        else per.push({ key, i0: i, i1: i, H: h, L: l, C: c, t0: t });
    }
    const out = [];
    for (let q = 1; q < per.length; q++) {
        const cur = per[q], prv = per[q - 1];
        if (cur.i1 < s0) continue;
        if (q === 1 && prv.t0 > chtPeriodStart(prv.key, mode)) continue;        // veri dönemin ortasından başlıyorsa ilk dönem eksiktir: ondan seviye çıkarılmaz
        const H = prv.H, L = prv.L, C = prv.C, P = (H + L + C) / 3;
        out.push({ k0: Math.max(cur.i0, s0) - s0, k1: cur.i1 - s0, edge: q === per.length - 1, lv: { P, R1: 2 * P - L, S1: 2 * P - H, R2: P + (H - L), S2: P - (H - L), R3: H + 2 * (P - L), S3: L - 2 * (H - P) } });
    }
    return out;
}

// Ortalama gerçek aralık (ATR): son `period` kapanmış mumun gerçek aralıklarının ortalaması; gerçek aralık = en büyüğü (tepe-dip, |tepe-önceki kapanış|, |dip-önceki kapanış|).
// 2 mumdan azında 0 döner; mum sayısı azsa eldeki mumların ortalaması alınır. Fiyatın "bir mumda ne kadar oynadığı"nın ölçüsüdür.
function chtAtr(bars, period = 14) {
    const n = bars.t.length;
    if (n < 2) return 0;
    const m = Math.min(Math.max(1, Math.floor(period) || 14), n - 1);
    let s = 0;
    for (let i = n - m; i < n; i++) s += Math.max(bars.h[i] - bars.l[i], Math.abs(bars.h[i] - bars.c[i - 1]), Math.abs(bars.l[i] - bars.c[i - 1]));
    return s / m;
}

// Destek / direnç: son mumlarda sol ve sağ 5 mumdan daha yüksek tepe (veya daha alçak dip) noktaları. Fiyatın üstündekiler direnç, altındakiler destek;
// birbirine yakın olanlar tek sayılır ("yakın" = fiyatın %1.5'i ya da yarım ATR'nin büyüğü: oynak coinlerde iki çizgi üst üste binmesin); her yönden en yakın maxEach tanesi alınır.
// Dönüş: [{ v, k, side:'R'|'S' }] (k: görünen aralıktaki mum sırası)
function chtSwingLevels(bars, s0, price, maxEach = 2, L = 5, R = 5) {
    const n = bars.t.length, cand = [];
    for (let i = Math.max(s0, L); i <= n - 1 - R; i++) {
        let isH = true, isL = true;
        for (let j = 1; j <= L && (isH || isL); j++) { if (bars.h[i - j] >= bars.h[i]) isH = false; if (bars.l[i - j] <= bars.l[i]) isL = false; }
        for (let j = 1; j <= R && (isH || isL); j++) { if (bars.h[i + j] > bars.h[i]) isH = false; if (bars.l[i + j] < bars.l[i]) isL = false; }
        if (isH) cand.push({ v: bars.h[i], k: i - s0 });
        if (isL) cand.push({ v: bars.l[i], k: i - s0 });
    }
    const atr = chtAtr(bars, 14), tol = Math.max(price > 0 ? 0.015 * price : 0, 0.5 * (Number.isFinite(atr) ? atr : 0));
    const out = [];
    for (const side of ['R', 'S']) {
        const pool = cand.filter(c => (side === 'R' ? c.v > price : c.v < price)).sort((a, b) => Math.abs(a.v - price) - Math.abs(b.v - price) || b.k - a.k);
        const kept = [];
        for (const c of pool) {
            if (kept.length >= maxEach) break;
            if (kept.some(q => Math.abs(q.v - c.v) < tol)) continue;
            kept.push(c);
        }
        for (const c of kept) out.push({ v: c.v, k: c.k, side });
    }
    return out;
}

// Doğrusal regresyon kanalı: son win kapanmış mumun kapanışlarına en küçük kareler doğrusu (orta çizgi); k kat standart sapma yukarı ve aşağı (sarı çizgiler).
// i0 = pencerenin ilk mumunun sırası (tüm veride); çizgi değeri: a + b * (i - i0) ± k * sd. 30'dan az mum varsa kanal çizilmez (null).
// log = true (logaritmik eksen için): aynı hesap kapanışların DOĞAL LOGARİTMASI üzerinde yapılır ve nesneye log: true eklenir; çizgi değeri exp(a + b * (i - i0) ± k * sd) olur
// (logaritmik eksende düz çizgi görünür, değeri hiçbir zaman sıfırın altına inmez). Kapanışlardan biri pozitif değilse null.
function chtRegChannel(bars, win = 100, k = 2, log = false) {
    const n = bars.t.length, m = Math.min(Math.max(0, Math.floor(win)), n);
    if (m < 30) return null;
    const i0 = n - m;
    const yv = (j) => (log ? Math.log(bars.c[i0 + j]) : bars.c[i0 + j]);
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let j = 0; j < m; j++) { const y = yv(j); sx += j; sy += y; sxx += j * j; sxy += j * y; }
    const den = m * sxx - sx * sx;
    if (!(den > 0)) return null;
    const b = (m * sxy - sx * sy) / den, a = (sy - b * sx) / m;
    let ss = 0;
    for (let j = 0; j < m; j++) { const r = yv(j) - (a + b * j); ss += r * r; }
    const sd = Math.sqrt(ss / m);
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(sd)) return null;
    return log ? { a, b, sd, k, i0, log: true } : { a, b, sd, k, i0 };
}

// ---------- Ana çizim ----------
// o: { name, tf, venue, bars:{t,o,h,l,c} (kapanmış), live:{t,o,h,l,c}|null, st:{dir,line}|null, ema:{name,arr}|null, stoch:{k,d}|null,
//      step (ms), show, stamp, fmt, note, now (ms: "kapanışa kalan süre" yazısı için),
//      detail: { env:{hi,lo}|null, channel:{a,b,sd,k,i0,log?}|null, pivots:{label,segs}|null, levels:[{v,k,side}]|null } | null  (null = sade grafik; verilirse Yüksek/Düşük çizgileri de çizilir),
//      scale: 'log' | 'lin' | undefined  ('log': fiyat ekseni logaritmik, eşit yüzde = eşit yükseklik; yalnız tüm mumlar pozitifse uygulanır; aksi halde doğrusal),
//      dbg: {} | undefined  (yalnız testler için: verilirse yerleşim bilgileri, ör. fiyat aralığı ve yerleşen etiketler, bu nesneye yazılır; çizimi değiştirmez) }
function chtRenderChart(o) {
    const C = {}; for (const k of Object.keys(CHT_COL)) C[k] = chtHex(CHT_COL[k]);
    const fmt = o.fmt || chtFmtDefault;
    const cv = chtCanvas(CHT_W, CHT_H, C.bg);
    const bars = o.bars, n = bars.t.length, live = o.live || null;
    const det = o.detail || null;
    const px0 = 14, px1 = CHT_W - 112;
    const mTop = 104, mBot = 520, sTop = 552, sBot = 706, tAxisY = 736, footY = 784;
    const show = Math.max(1, Math.min(o.show || 90, n)), s0 = n - show;
    const total = show + (live ? 1 : 0);
    const slots = Math.max(total, 50) + 4;
    const slotW = (px1 - px0) / slots;
    const cxOf = (k) => px1 - slotW * (4 + (total - 1 - k) + 0.5);
    const item = (k) => (k < show ? { t: bars.t[s0 + k], o: bars.o[s0 + k], h: bars.h[s0 + k], l: bars.l[s0 + k], c: bars.c[s0 + k] } : live);
    const st = o.st || null, ema = o.ema && o.ema.arr ? o.ema.arr : null;
    const runColOf = (d) => (d > 0 ? C.up : C.dn);

    // --- fiyat aralığı: mumlar + (yakınsa) şerit, EMA ve kanal çizgileri ---
    let lo = Infinity, hi = -Infinity, kHi = 0, kLo = 0;
    for (let k = 0; k < total; k++) { const b = item(k); if (b.l <= lo) { lo = b.l; kLo = k; } if (b.h >= hi) { hi = b.h; kHi = k; } }
    const hiV = hi, loV = lo;                                   // görünen en yüksek / en düşük (Yüksek-Düşük çizgileri)
    // ölçek: 'log' istenmişse ve tüm mumlar pozitifse eksen logaritmiktir (T = doğal logaritma: eşit yüzde = eşit yükseklik); değilse doğrusal (T = aynı sayı, hesaplar eskisiyle birebir aynı).
    // lo / hi her zaman FİYAT cinsindendir; yOf, T uzayında doğrusal eşler.
    const useLog = o.scale === 'log' && lo > 0;
    const T = useLog ? (v) => Math.log(v > 0 ? v : 1e-300) : (v) => v;
    const tLo0 = T(lo), tHi0 = T(hi);
    const r0 = (tHi0 - tLo0) > 0 ? (tHi0 - tLo0) : (useLog ? 0.02 : Math.max(hi * 0.02, 1e-9));
    let eLo = tLo0, eHi = tHi0;
    const extend = (v) => { if (!Number.isFinite(v) || (useLog && !(v > 0))) return; const u = T(v); if (u >= tLo0 - 0.35 * r0 && u <= tHi0 + 0.35 * r0) { if (u < eLo) eLo = u; if (u > eHi) eHi = u; } };
    for (let k = 0; k < show; k++) { if (st) extend(st.line[s0 + k]); if (ema) extend(ema[s0 + k]); }
    // kanal: sg = 0 orta, +1 üst, -1 alt çizgi (kanal logaritmik hesaplandıysa değer exp ile fiyata çevrilir)
    const chVal = (ch, i, sg) => { const z = ch.a + ch.b * (i - ch.i0) + sg * ch.k * ch.sd; return ch.log ? Math.exp(z) : z; };
    // kanal çizgileri fiyat aralığını GENİŞLETMEZ (TradingView gibi: ölçeği mumlar belirler, çizgiler panelde kırpılır); sert düşüş/yükselişte mumlar ezilmesin
    const padV = (eHi - eLo) * 0.07 || r0 * 0.07;
    const tLo = eLo - padV, tHi = eHi + padV;
    lo = useLog ? Math.exp(tLo) : tLo; hi = useLog ? Math.exp(tHi) : tHi;
    const yOf = (v) => mTop + (tHi - T(v)) / (tHi - tLo) * (mBot - mTop);
    const inMain = (y) => y >= mTop - 40 && y <= mBot + 40;
    let levels = det && Array.isArray(det.levels) ? det.levels.filter(q => Number.isFinite(q.v) && q.v > lo && q.v < hi) : [];
    if (det) levels = levels.filter(q => Math.abs(q.v - hiV) / hiV > 0.003 && Math.abs(q.v - loV) / loV > 0.003);   // Yüksek/Düşük ile aynı seviye iki kez çizilmez

    // --- sağ eksen etiket kutuları (son fiyat, SuperTrend, EMA, zarf, Yüksek/Düşük, destek/direnç): önce konumlar, tik yazıları çarpışırsa atlanır ---
    const lastB = item(total - 1), lastCol = lastB.c >= lastB.o ? C.up : C.dn;
    const yLast = yOf(lastB.c), iLast = n - 1;
    const axTags = [{ y: yLast, text: fmt(lastB.c), col: lastCol, id: 'last' }];
    if (st && Number.isFinite(st.line[iLast]) && st.dir[iLast]) axTags.push({ y: yOf(st.line[iLast]), text: fmt(st.line[iLast]), col: runColOf(st.dir[iLast]), id: 'st' });
    if (ema && Number.isFinite(ema[iLast]) && inMain(yOf(ema[iLast]))) axTags.push({ y: yOf(ema[iLast]), text: fmt(ema[iLast]), col: C.ema, id: 'ema' });
    if (det && det.env) {
        for (const [arr, id] of [[det.env.hi, 'envH'], [det.env.lo, 'envL']]) {
            const v = arr ? arr[iLast] : NaN;
            if (Number.isFinite(v) && inMain(yOf(v))) axTags.push({ y: yOf(v), text: fmt(v), col: C.env, id, maxD: CHT_ENV_MAXD });
        }
    }
    if (det) { axTags.push({ y: yOf(hiV), text: fmt(hiV), col: C.dn, id: 'hi', lab: 'Yüksek' }); axTags.push({ y: yOf(loV), text: fmt(loV), col: C.up, id: 'lo', lab: 'Düşük' }); }
    for (const q of levels) axTags.push({ y: yOf(q.v), text: fmt(q.v), col: q.side === 'R' ? C.dn : C.up, id: 'lv' });
    // önem sırası: son fiyat, SuperTrend, Yüksek/Düşük, EMA 200, turuncu EMA9 (tepe/dip), destek/direnç (son fiyata yakın olanlar önce). Kutular seviyesinden en çok 30 piksel kayar (bir kutu boyu; turuncu EMA9 kutuları 52), sıraları seviyelerin sırasını bozmaz; yer yoksa çizilmez.
    // Destek/direnç değerinin eksende kutusu çıkmazsa değer zaten çizginin ucuna yazılır; turuncu çizgilerin değeri başka yerde görünmediği için onların kutusu öne alınır.
    const AXPRI = { last: 0, st: 1, hi: 2, lo: 2, ema: 3, envH: 4, envL: 4, lv: 5 };
    const axInMain = axTags.filter(t => t.y >= mTop && t.y <= mBot).map((t, i) => ({ t, i }));
    const isEnv = (id) => id === 'envH' || id === 'envL';
    const axOrder = (list, lowFirst) => list.slice().sort((p, q) => {
        const d = AXPRI[p.t.id] - AXPRI[q.t.id];
        if (d) return d;
        if (p.t.id === 'lv') { const e = Math.abs(p.t.y - yLast) - Math.abs(q.t.y - yLast); if (e) return e; }
        else if (lowFirst && p.t.id !== q.t.id && isEnv(p.t.id) && isEnv(q.t.id)) return p.t.id === 'envL' ? -1 : 1;
        return p.i - q.i;
    }).map(x => x.t);
    const axPlace = (list, lowFirst) => chtPlaceTags(axOrder(list, lowFirst), 26, mTop + 4, mBot - 4, 30);         // kutular 24 piksel yüksekliğinde, aralarında 2 piksel boşluk; en alttaki / en üstteki kutu panel çizgisini en çok 8 piksel aşabilir
    let envLowFirst = false;
    if (axInMain.some(x => x.t.id === 'envH') && axInMain.some(x => x.t.id === 'envL')) {
        // turuncu tepe ve dip çizgileri çoğu zaman birbirine çok yakındır: önce tepe sonra dip konunca ikincisi sığmayabilir. Önce dip konan düzen daha çok kutu yerleştiriyorsa (eşitse toplam kayma azsa) o seçilir.
        // Seçim yalnız destek/direnç dışındaki kutulara bakılarak yapılır: destek/direnç eklemek ya da çıkarmak daha önemli kutuların yerini hiçbir zaman değiştirmesin.
        const core = axInMain.filter(x => AXPRI[x.t.id] <= AXPRI.envL);
        const a = axPlace(core, false), b = axPlace(core, true);
        const shift = (arr) => arr.reduce((sum, t) => sum + Math.abs(t.y - t.y0), 0);
        envLowFirst = b.length > a.length || (b.length === a.length && shift(b) < shift(a) - 1e-9);
    }
    const axPlaced = axPlace(axInMain, envLowFirst);

    const dbg = o.dbg || null;
    if (dbg) Object.assign(dbg, { lo, hi, mTop, mBot, sTop, sBot, px0, px1, slotW, s0, show, total, hiV, loV, axis: axPlaced.map(t => ({ id: t.id, y: t.y, y0: t.y0 })), signal: [], levelLabels: [], scale: useLog ? 'log' : 'lin', tLo, tHi });

    // --- ızgara ve sağ eksen (ana panel) ---
    let tk = useLog ? chtLogTicks(lo, hi, (mBot - mTop) / (tHi - tLo), 46) : null;     // logaritmik eksende 1-2-5 çizgileri; dar aralıkta (3'ten az çizgi) doğrusal çizgilere dönülür
    if (!tk) tk = chtTicks(lo, hi, 9);
    if (dbg) dbg.ticks = tk.ticks.slice();
    for (const v of tk.ticks) {
        const y = yOf(v);
        if (y < mTop + 6 || y > mBot - 6) continue;
        chtRect(cv, px0, Math.round(y) - 0.5, px1, Math.round(y) + 0.5, C.grid, 1);
        if (axPlaced.some(t => Math.abs(t.y - y) < 20)) continue;
        chtText(cv, v.toFixed(tk.dec), px1 + 12, y + 6, 'r18', C.dim, 'l');
    }
    chtRect(cv, px0, mTop - 0.5, px1, mTop + 0.5, C.axis, 1);
    chtRect(cv, px0, mBot - 0.5, px1, mBot + 0.5, C.axis, 1);
    chtRect(cv, px0, sTop - 0.5, px1, sTop + 0.5, C.axis, 1);
    chtRect(cv, px0, sBot - 0.5, px1, sBot + 0.5, C.axis, 1);
    chtRect(cv, px1 - 0.5, mTop, px1 + 0.5, sBot, C.axis, 1);

    // --- zaman ekseni etiketleri ve dikey ızgara ---
    {
        const perDay = o.step >= 86400000 ? 1 : Math.round(86400000 / o.step);
        const dayPx = slotW * perDay, minGap = 66;
        const stride = [1, 2, 5, 10, 15].find(s => s * dayPx >= minGap) || 15;
        const cand = [];
        for (let k = 0; k < total; k++) {
            const q = new Date(item(k).t);
            if (o.step < 86400000 && q.getUTCHours() !== 0) continue;
            cand.push({ x: cxOf(k), day: q.getUTCDate(), mon: q.getUTCMonth() });
        }
        const labs = [];
        for (const c of cand) if (c.day === 1) labs.push({ x: c.x, text: CHT_MON[c.mon], bold: true });
        for (const c of cand) if (c.day !== 1 && (c.day - 1) % stride === 0 && !labs.some(p => Math.abs(p.x - c.x) < minGap)) labs.push({ x: c.x, text: String(c.day), mon: c.mon, bold: false });
        const fits = (lb) => { const w = chtTextWidth(lb.text, lb.bold ? 'b18' : 'r18'); return lb.x - w / 2 >= px0 + 2 && lb.x + w / 2 <= px1 - 2; };
        const vis = labs.filter(fits).sort((a, b) => a.x - b.x);
        if (vis.length && !vis[0].bold) {                       // soldaki ilk gün etiketine ay eklenir (aksi halde '26' iki kez görünür)
            const withMon = { x: vis[0].x, text: vis[0].text + ' ' + CHT_MON[vis[0].mon], bold: false };
            if (fits(withMon)) vis[0].text = withMon.text;
        }
        for (const lb of vis) {
            chtRect(cv, Math.round(lb.x) - 0.5, mTop + 1, Math.round(lb.x) + 0.5, sBot - 1, C.gridV, 1);
            chtText(cv, lb.text, lb.x, tAxisY, lb.bold ? 'b18' : 'r18', lb.bold ? C.txt : C.dim, 'c');
        }
    }

    // ===== ana panelin içi: çizgiler panelin dışına taşmaz =====
    cv.clip = [px0, mTop + 1, px1, mBot];

    // [detay] pivot çizgileri (ince, en altta); etiketleri mumlardan sonra yazılır
    const pivLabels = [];
    if (det && det.pivots) {
        for (const sg of det.pivots.segs) {
            const xa = sg.k0 <= 0 ? px0 : cxOf(sg.k0) - slotW / 2;
            const xb = sg.edge ? px1 - 1 : cxOf(sg.k1) + slotW / 2;
            for (const key of ['R3', 'R2', 'R1', 'P', 'S1', 'S2', 'S3']) {
                const v = sg.lv[key];
                if (!(v > lo && v < hi)) continue;
                const y = yOf(v);
                chtRect(cv, xa, Math.round(y) - 0.5, xb, Math.round(y) + 0.5, C.piv, key === 'P' ? 0.95 : 0.7);
                if (sg.edge && xb - xa >= 30) {                       // yalnız güncel dönemin seviyeleri yazılır (TradingView gibi: çizginin başlangıcında)
                    if (xa > px0 + 44) pivLabels.push({ text: key, x: xa - 4, y: Math.round(y), al: 'r' });
                    else pivLabels.push({ text: key, x: xa + 8, y: Math.round(y), al: 'l' });
                }
            }
        }
    }
    // regresyon kanalı: orta çizgi koyu kırmızı, alt ve üst çizgi sarı; pencerenin başladığı mumdan (solda taşıyorsa sol kenardan) sağ kenara kadar uzar
    if (det && det.channel) {
        const ch = det.channel;
        const xa = Math.max(px0, cxOf(ch.i0 - s0)), xb = px1 - 1;
        const kOfX = (x) => (x - cxOf(0)) / slotW;
        const curved = useLog !== !!ch.log;                          // eksen türü ile kanal türü uyuşmazsa çizgi eğri olur: 6 pikselde bir kırık çizgiyle çizilir (uyuşuyorsa tek düz çizgi)
        const drawCh = (sg, w, col) => {
            if (!curved) { chtLine(cv, xa, yOf(chVal(ch, s0 + kOfX(xa), sg)), xb, yOf(chVal(ch, s0 + kOfX(xb), sg)), w, col, 0.95); return; }
            const N = Math.max(2, Math.ceil((xb - xa) / 6));
            let qx = xa, qy = yOf(chVal(ch, s0 + kOfX(xa), sg));
            for (let q = 1; q <= N; q++) { const x = xa + (xb - xa) * q / N, y = yOf(chVal(ch, s0 + kOfX(x), sg)); chtLine(cv, qx, qy, x, y, w, col, 0.95); qx = x; qy = y; }
        };
        drawCh(0, 3.6, C.ctr); drawCh(1, 3, C.chan); drawCh(-1, 3, C.chan);
    }

    // --- SuperTrend şeridi (çizgi ile gövde ortası arası dolgu), mumlardan önce ---
    if (st) {
        for (let k = 1; k < show; k++) {
            const i = s0 + k, j = i - 1;
            const d = st.dir[i];
            if (!d || st.dir[j] !== d || !Number.isFinite(st.line[i]) || !Number.isFinite(st.line[j])) continue;
            const x0 = cxOf(k - 1), x1 = cxOf(k);
            const yl0 = yOf(st.line[j]), yl1 = yOf(st.line[i]);
            const ym0 = yOf((bars.o[j] + bars.c[j]) / 2), ym1 = yOf((bars.o[i] + bars.c[i]) / 2);
            for (let x = Math.ceil(x0 - 0.5); x < Math.ceil(x1 - 0.5); x++) {
                const t = Math.min(1, Math.max(0, (x + 0.5 - x0) / (x1 - x0)));
                const ya = yl0 + (yl1 - yl0) * t, yb = ym0 + (ym1 - ym0) * t;
                const top = Math.max(mTop + 1, Math.min(ya, yb)), bot = Math.min(mBot - 1, Math.max(ya, yb));
                if (bot > top) chtRect(cv, x, top, x + 1, bot, runColOf(d), 0.2);
            }
        }
    }

    // --- EMA ---
    if (ema) {
        for (let k = 1; k < show; k++) {
            const i = s0 + k, j = i - 1;
            if (!Number.isFinite(ema[i]) || !Number.isFinite(ema[j])) continue;
            const ya = yOf(ema[j]), yb = yOf(ema[i]);
            if (!inMain(ya) && !inMain(yb)) continue;
            chtLine(cv, cxOf(k - 1), ya, cxOf(k), yb, 3, C.ema, 0.95);
        }
    }

    // EMA zarfı: en yüksek ve en düşük fiyatların 9'luk EMA'sı (turuncu); son değerden sağ kenara noktalı çizgi
    if (det && det.env) {
        for (const arr of [det.env.hi, det.env.lo]) {
            for (let k = 1; k < show; k++) {
                const i = s0 + k, j = i - 1;
                if (!Number.isFinite(arr[i]) || !Number.isFinite(arr[j])) continue;
                const ya = yOf(arr[j]), yb = yOf(arr[i]);
                if (!inMain(ya) && !inMain(yb)) continue;
                chtLine(cv, cxOf(k - 1), ya, cxOf(k), yb, 2.2, C.env, 0.95);
            }
            const v = arr[iLast];
            if (Number.isFinite(v) && inMain(yOf(v))) chtDashH(cv, Math.round(yOf(v)), cxOf(total - 1) + 4, px1, 3, 4, 1.4, C.env, 0.8);
        }
    }

    // destek / direnç: tepe veya dip mumundan sağ kenara noktalı çizgi; Yüksek / Düşük: görünen en yüksek ve en düşük fiyat
    for (const q of levels) {
        const y = Math.round(yOf(q.v)), xa = Math.max(px0, cxOf(q.k) - 4);
        chtDashH(cv, y, xa, px1, 3, 5, 1.6, q.side === 'R' ? C.dn : C.up, 0.85);
    }
    if (det) {
        chtDashH(cv, Math.round(yOf(hiV)), Math.max(px0, cxOf(kHi) - 4), px1, 3, 5, 1.6, C.dn, 0.85);
        chtDashH(cv, Math.round(yOf(loV)), Math.max(px0, cxOf(kLo) - 4), px1, 3, 5, 1.6, C.up, 0.85);
    }

    // --- mumlar ---
    const wickW = slotW >= 11 ? 2 : 1;
    let bw = Math.max(3, Math.round(slotW * 0.66));
    if ((bw % 2 === 0) !== (wickW === 2)) bw += 1;
    for (let k = 0; k < total; k++) {
        const b = item(k), cx = cxOf(k);
        const col = b.c >= b.o ? C.up : C.dn;
        const yh = yOf(b.h), yl = yOf(b.l), yo = yOf(b.o), yc = yOf(b.c);
        let yt = Math.min(yo, yc), yb = Math.max(yo, yc);
        if (yb - yt < 2) { const m = (yt + yb) / 2; yt = m - 1; yb = m + 1; }
        const wx = Math.round(cx - wickW / 2), bx = Math.round(cx - bw / 2);
        const isLive = (k >= show);
        chtRect(cv, wx, Math.round(yh), wx + wickW, Math.round(yl), col, 1);
        if (!isLive) chtRect(cv, bx, Math.round(yt), bx + bw, Math.round(yb), col, 1);
        else {                                                   // canlı (kapanmamış) mum: içi boş
            chtRect(cv, bx, Math.round(yt), bx + bw, Math.round(yb), col, 1);
            if (yb - yt > 5 && bw > 5) chtRect(cv, bx + 2, Math.round(yt) + 2, bx + bw - 2, Math.round(yb) - 2, C.bg, 1);
        }
    }

    // --- SuperTrend çizgisi ---
    const tags = [];
    if (st) {
        for (let k = 1; k < show; k++) {
            const i = s0 + k, j = i - 1;
            const d = st.dir[i];
            if (!d || !Number.isFinite(st.line[i])) continue;
            if (st.dir[j] === d && Number.isFinite(st.line[j])) {
                const ya = yOf(st.line[j]), yb = yOf(st.line[i]);
                if (inMain(ya) || inMain(yb)) chtLine(cv, cxOf(k - 1), ya, cxOf(k), yb, 2.6, runColOf(d), 1);
            }
        }
        // dönüş etiketleri (AL / SAT): her dönüşte, görünen aralıkta
        for (let k = 0; k < show; k++) {
            const i = s0 + k;
            if (i < 1) continue;
            const d = st.dir[i], p = st.dir[i - 1];
            if (!d || !p || d === p || !Number.isFinite(st.line[i])) continue;
            const ty = d > 0 ? yOf(bars.l[i]) : yOf(bars.h[i]);                // etiket dönüş mumunun hemen altında (AL) / üstünde (SAT)
            if (!(ty >= mTop - 4 && ty <= mBot + 4)) continue;
            tags.push({ k, d, y: ty });
        }
        const placed = [];
        for (const tg of tags) {
            const text = tg.d > 0 ? 'AL' : 'SAT';
            const w = chtTextWidth(text, 'b18') + 20, h = 28, cx = cxOf(tg.k);
            let rx0 = cx - w / 2;
            if (rx0 < px0 + 2) rx0 = px0 + 2;
            if (rx0 + w > px1 - 2) rx0 = px1 - 2 - w;
            const rx1 = rx0 + w, pcx = Math.min(Math.max(cx, rx0 + 9), rx1 - 9);
            // etiket, altında / üstünde kalan mumların fitillerini kapatmasın: dönüş mumunun ve etiketin yatayda üstüne gelen komşu mumların en uç noktasının 11 piksel ötesine konur
            let clear = tg.y;
            for (let j = 0; j < total; j++) {
                const xj = cxOf(j);
                if (xj + bw / 2 < rx0 || xj - bw / 2 > rx1) continue;
                const bj = item(j), yj = tg.d > 0 ? yOf(bj.l) : yOf(bj.h);
                clear = tg.d > 0 ? Math.max(clear, yj) : Math.min(clear, yj);
            }
            let ty0 = tg.d > 0 ? clear + 11 : clear - 11 - h;
            if (ty0 < mTop + 4) ty0 = mTop + 4;
            if (ty0 + h > mBot - 4) ty0 = mBot - 4 - h;
            if (placed.some(q => rx0 < q.x1 + 4 && rx1 > q.x0 - 4 && ty0 < q.y1 + 4 && ty0 + h > q.y0 - 4)) continue;
            placed.push({ x0: rx0, x1: rx1, y0: ty0, y1: ty0 + h });
            if (dbg) dbg.signal.push({ k: tg.k, d: tg.d, x0: rx0, x1: rx1, y0: ty0, y1: ty0 + h, cx, anchor: tg.y, clear });
            const col = runColOf(tg.d);
            if (tg.d > 0) {
                chtPoly(cv, [[pcx - 6, ty0 + 0.5], [pcx + 6, ty0 + 0.5], [cx, ty0 - 7]], col, 1);
                if (ty0 - 7 > tg.y + 4) { const wxS = Math.round(cx - wickW / 2); chtRect(cv, wxS, tg.y + 3, wxS + wickW, ty0 - 6, col, 1); }     // komşu mumlar yüzünden etiket uzaktaysa dönüş mumuna, mumun fitiliyle aynı kalınlıkta çizgiyle bağlanır
            } else {
                chtPoly(cv, [[pcx - 6, ty0 + h - 0.5], [pcx + 6, ty0 + h - 0.5], [cx, ty0 + h + 7]], col, 1);
                if (ty0 + h + 7 < tg.y - 4) { const wxS = Math.round(cx - wickW / 2); chtRect(cv, wxS, ty0 + h + 6, wxS + wickW, tg.y - 3, col, 1); }
            }
            chtRRect(cv, rx0, ty0, rx1, ty0 + h, 7, col, 1);
            chtText(cv, text, (rx0 + rx1) / 2, ty0 + 20, 'b18', C.dark, 'c');
        }
    }

    // pivot etiketleri (R1, P, S1 ...): okunur kalsın diye arkası hafif koyulur
    for (const lb of pivLabels) {
        const w = chtTextWidth(lb.text, 'r15');
        if (lb.al === 'l') chtRect(cv, lb.x - 4, lb.y - 19, lb.x + w + 4, lb.y - 3, C.bg, 0.8);
        else chtRect(cv, lb.x - w - 4, lb.y - 19, lb.x + 4, lb.y - 3, C.bg, 0.8);
        chtText(cv, lb.text, lb.x, lb.y - 6, 'r15', C.piv, lb.al === 'l' ? 'l' : 'r');
    }

    // SuperTrend çizgisi fiyat aralığının dışındaysa köşede küçük bir bilgi oku yazılır (aşağıda çizilir)
    let stArrow = null;
    if (st && Number.isFinite(st.line[iLast]) && st.dir[iLast]) {
        const yl = yOf(st.line[iLast]);
        if (yl < mTop || yl > mBot) { const up = yl < mTop; stArrow = { text: (up ? '▲ ' : '▼ ') + 'çizgi ' + fmt(st.line[iLast]), y: up ? mTop + 24 : mBot - 12, col: runColOf(st.dir[iLast]) }; }
    }
    if (dbg) dbg.stArrow = stArrow ? { text: stArrow.text, x0: px1 - 10 - chtTextWidth(stArrow.text, 'b18') - 2, x1: px1 - 8, y0: stArrow.y - 18, y1: stArrow.y + 6 } : null;
    // destek / direnç değeri: sağ eksende kutuya yer çıkmadıysa değer çizginin sağ ucuna, çizginin hemen üstüne (olmazsa altına) yazılır; arkası koyulur.
    // Başka bir değerin, "Yüksek" / "Düşük" etiketinin, köşedeki SuperTrend okunun, kapanmamış mumun veya panel kenarının üstüne ya da son fiyat çizgisinin üzerine gelecekse o yere yazılmaz.
    {
        const used = [], lb0 = live ? item(total - 1) : null, lx = cxOf(total - 1);
        for (const t of axPlaced) if (t.lab) { const lw = chtTextWidth(t.lab, 'r15') + 14; used.push({ x0: px1 - 5 - lw, x1: px1 - 5, y0: t.y - 11, y1: t.y + 11 }); }
        if (stArrow) used.push({ x0: px1 - 10 - chtTextWidth(stArrow.text, 'b18') - 2, x1: px1 - 8, y0: stArrow.y - 18, y1: stArrow.y + 6 });                // köşedeki SuperTrend oku
        const liveBox = lb0 ? { x0: lx - bw / 2 - 1, x1: lx + bw / 2 + 1, y0: yOf(lb0.h) - 2, y1: yOf(lb0.l) + 2 } : null;
        const order = levels.slice().sort((p, q) => Math.abs(p.v - lastB.c) - Math.abs(q.v - lastB.c));
        for (const q of order) {
            const y = Math.round(yOf(q.v));
            if (axPlaced.some(t => t.id === 'lv' && Math.abs(t.y0 - yOf(q.v)) < 0.5)) continue;       // kutusu eksende varsa tekrar yazılmaz
            const text = fmt(q.v), w = chtTextWidth(text, 'r15'), xr = px1 - 5;
            for (const dy of [-19, 3]) {
                const b = { x0: xr - w - 4, x1: xr + 4, y0: y + dy, y1: y + dy + 16 };
                if (b.y0 < mTop + 2 || b.y1 > mBot - 2) continue;
                if (yLast >= b.y0 - 1 && yLast <= b.y1 + 1) continue;                                   // son fiyat çizgisi yazının içinden geçmesin
                if (used.some(u => b.x0 < u.x1 && b.x1 > u.x0 && b.y0 < u.y1 && b.y1 > u.y0)) continue;
                if (liveBox && b.x0 < liveBox.x1 && b.x1 > liveBox.x0 && b.y0 < liveBox.y1 && b.y1 > liveBox.y0) continue;
                used.push(b);
                chtRect(cv, b.x0, b.y0, b.x1, b.y1, C.bg, 0.85);
                chtText(cv, text, xr, b.y0 + 13, 'r15', q.side === 'R' ? C.dn : C.up, 'r');
                if (dbg) dbg.levelLabels.push({ v: q.v, side: q.side, text, x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y1, y });
                break;
            }
        }
    }

    // --- son fiyat çizgisi ---
    chtDashH(cv, yLast, cxOf(total - 1) + 4, px1, 4, 4, 1.2, lastCol, 0.8);
    // fiyat aralığı dışında kalan şerit için küçük bilgi oku
    if (stArrow) chtText(cv, stArrow.text, px1 - 10, stArrow.y, 'b18', stArrow.col, 'r');
    if (o.note) chtText(cv, o.note, px0 + 12, mBot - 12, 'r18', C.dim, 'l');
    cv.clip = null;

    // --- sağ eksen etiketleri (son fiyat dolu kutu; SuperTrend, EMA ve seviye değerleri içi boş kutu) ---
    for (const t of axPlaced) {
        const bx0 = px1 + 3, bx1 = CHT_W - 4;
        if (t.lab) {                                                           // "Yüksek" / "Düşük": etiketin hemen solunda lacivert kutu
            const lw = chtTextWidth(t.lab, 'r15') + 14;
            chtRRect(cv, px1 - 5 - lw, t.y - 11, px1 - 5, t.y + 11, 4, C.hl, 1);
            chtText(cv, t.lab, px1 - 5 - lw / 2, t.y + 5, 'r15', C.txt, 'c');
        }
        if (t.id === 'last') {
            chtRRect(cv, bx0, t.y - 12, bx1, t.y + 12, 5, t.col, 1);
            chtText(cv, t.text, (bx0 + bx1) / 2, t.y + 6, 'b18', C.dark, 'c');
        } else {
            chtRRect(cv, bx0, t.y - 12, bx1, t.y + 12, 5, t.col, 1);
            chtRRect(cv, bx0 + 2, t.y - 10, bx1 - 2, t.y + 10, 3, C.bg, 1);
            chtText(cv, t.text, (bx0 + bx1) / 2, t.y + 6, 'b18', t.col, 'c');
        }
    }

    // --- Stokastik RSI paneli ---
    {
        const sy = (v) => sBot - 10 - (v / 100) * (sBot - sTop - 20);
        chtRect(cv, px0, sy(80), px1, sy(20), C.k, 0.06);
        chtDashH(cv, sy(80), px0, px1, 5, 5, 1, C.axis, 1);
        chtDashH(cv, sy(20), px0, px1, 5, 5, 1, C.axis, 1);
        chtDashH(cv, sy(50), px0, px1, 2, 6, 1, C.grid, 1);
        const sk = o.stoch ? o.stoch.k : null, sd = o.stoch ? o.stoch.d : null;
        const kv = sk ? sk[n - 1] : NaN, dv = sd ? sd[n - 1] : NaN;
        const sTags = (Number.isFinite(kv) && Number.isFinite(dv))
            ? chtSpread([{ y: sy(kv), text: kv.toFixed(1), col: C.k }, { y: sy(dv), text: dv.toFixed(1), col: C.d }], 28, sTop + 14, sBot - 14) : [];
        if (dbg) dbg.stochTags = sTags.map(t => ({ text: t.text, y: t.y, y0: t.y0, col: t.col }));
        for (const v of [80, 50, 20]) if (!sTags.some(t => Math.abs(t.y - sy(v)) < 20)) chtText(cv, String(v), px1 + 12, sy(v) + 6, 'r18', C.dim, 'l');
        let has = false;
        if (sk && sd) {
            for (let k = 1; k < show; k++) {
                const i = s0 + k, j = i - 1;
                if (Number.isFinite(sd[i]) && Number.isFinite(sd[j])) chtLine(cv, cxOf(k - 1), sy(sd[j]), cxOf(k), sy(sd[i]), 2.2, C.d, 1);
                if (Number.isFinite(sk[i]) && Number.isFinite(sk[j])) { chtLine(cv, cxOf(k - 1), sy(sk[j]), cxOf(k), sy(sk[i]), 2.2, C.k, 1); has = true; }
            }
        }
        let lx = px0 + 10;
        const stLab = 'Stoch RSI (14, 3, 3)', kTxt = 'K ' + kv.toFixed(1), dTxt = 'D ' + dv.toFixed(1);
        const hasKD = Number.isFinite(kv) && Number.isFinite(dv);
        const labW = chtTextWidth(stLab, 'r18') + (hasKD ? 14 + chtTextWidth(kTxt, 'b18') + 14 + chtTextWidth(dTxt, 'b18') : 0);
        chtRect(cv, px0 + 3, sTop + 5, px0 + 10 + labW + 9, sTop + 34, C.bg, 0.88);
        lx += chtText(cv, stLab, lx, sTop + 24, 'r18', C.dim, 'l') + 14;
        if (hasKD) {
            lx += chtText(cv, kTxt, lx, sTop + 24, 'b18', C.k, 'l') + 14;
            chtText(cv, dTxt, lx, sTop + 24, 'b18', C.d, 'l');
            for (const t of sTags) {
                chtRRect(cv, px1 + 3, t.y - 14, CHT_W - 4, t.y + 14, 5, t.col, 1);
                chtText(cv, t.text, px1 + 3 + (CHT_W - 4 - px1 - 3) / 2, t.y + 6, 'b18', C.dark, 'c');
            }
        } else if (!has) {
            chtText(cv, 'Stoch için yeterli mum yok', (px0 + px1) / 2, (sTop + sBot) / 2 + 6, 'r18', C.dim, 'c');
        }
    }

    // --- başlık (3 satır): ad + borsa | A Y D K değişim | gösterge açıklamaları. Hiçbiri grafiğin içine binmez. ---
    {
        let x = px0 + 4;
        x += chtText(cv, o.name, x, 34, 'b26', C.txt, 'l') + 14;
        chtText(cv, '· ' + o.tf + ' · ' + o.venue, x, 34, 'r18', C.dim, 'l');
        if (live) {                                              // sağ üst: son mumun açık olduğu ve ne zaman kapanacağı
            let t2 = 'Son mum henüz kapanmadı (içi boş)';
            const rem = Number.isFinite(o.now) && o.step > 0 ? (live.t + o.step) - o.now : NaN;
            if (rem > 0) t2 += ' · kapanışa ' + chtFmtDur(rem);
            chtText(cv, t2, px1, 34, 'r18', C.dim, 'r');
        }
        const b = lastB, chg = (b.c / b.o - 1) * 100;
        const col = b.c >= b.o ? C.up : C.dn;
        let hx = px0 + 4;
        const pair = (lab, val, c2) => { hx += chtText(cv, lab, hx, 62, 'r18', C.dim, 'l') + 6; hx += chtText(cv, val, hx, 62, 'r18', c2, 'l') + 16; };
        pair('A', fmt(b.o), col); pair('Y', fmt(b.h), col); pair('D', fmt(b.l), col); pair('K', fmt(b.c), col);
        chtText(cv, (chg >= 0 ? '+' : '−') + Math.abs(chg).toFixed(2) + '%', hx, 62, 'b18', col, 'l');
        if (useLog) {                                                                  // eksen logaritmik: aynı yükseklik aynı yüzde hareket demek
            chtText(cv, 'log ölçek', px1, 62, 'r18', C.dim, 'r');
            if (dbg) dbg.logLabel = { x0: px1 - chtTextWidth('log ölçek', 'r18'), x1: px1, y0: 44, y1: 68, hx };
        }
        // gösterge açıklamaları
        let lx = px0 + 4;
        const ly = 90, legend = [];
        if (st && st.dir[iLast]) legend.push({ col: runColOf(st.dir[iLast]), text: 'SuperTrend (10, 3)' });
        if (ema && o.ema.name) legend.push({ col: C.ema, text: o.ema.name });
        if (det && det.env) legend.push({ col: C.env, text: 'EMA 9 (tepe/dip)' });
        if (det && det.channel) legend.push({ col: C.ctr, col2: C.chan, text: 'Kanal (' + (n - det.channel.i0) + ' mum)' });
        if (det && det.pivots) legend.push({ col: C.piv, text: 'Pivot (' + det.pivots.label + ')' });
        if (det) legend.push({ col: C.up, col2: C.dn, text: 'Destek/direnç' });
        for (const it of legend) {
            if (it.col2) { chtRect(cv, lx, ly - 8, lx + 11, ly - 4, it.col, 1); chtRect(cv, lx + 11, ly - 8, lx + 22, ly - 4, it.col2, 1); }
            else chtRect(cv, lx, ly - 8, lx + 22, ly - 4, it.col, 1);
            lx += 30 + chtText(cv, it.text, lx + 30, ly, 'r18', C.dim, 'l') + 18;
        }
    }

    // --- alt bilgi ---
    chtText(cv, 'ScalpPro Quant · kâğıt üstü, emir değildir', px0 + 4, footY, 'r15', C.dim, 'l');
    if (o.stamp) chtText(cv, o.stamp, CHT_W - 14, footY, 'r15', C.dim, 'r');
    return chtEncodePng(cv);
}

// ---------- /trend coin: grafik komutu (resim + kısa özet) ----------
// Yalnız herkese açık mum verisini okur. Trend denemesinin kaydına, sanal kasaya ve canlı sinyal sistemine DOKUNMAZ.
const CHT_SHOW = 60;                          // grafikte gösterilen mum sayısı (az mum = büyük, okunur mumlar; eski sivri tepeler ölçeği bozmaz)
const CHT_TF_RE = /^(4|4s|4h|4sa|4saat|saatlik|h)$/;             // 4 saatlik grafik isteği (varsayılan zaten 4 saatlik)
const CHT_DAY_RE = /^(gunluk|günlük|gun|gün|1g|1d|daily)$/i;     // günlük grafik isteği (tek harfli kısaltma yok: coin adlarıyla karışmasın)
const CHT_PLAIN_RE = /^(sade|cizgisiz|çizgisiz)$/i;              // çizgisiz, sade görünüm isteği
const CHT_DETAIL_RE = /^(detay|detayli|detaylı|ayrinti|ayrıntı|ayrintili|ayrıntılı)$/i;   // eski istek sözcüğü: çizgili görünüm artık varsayılan, aynı grafik gelir
const CHT_LOG_RE = /^(log|logaritmik)$/i;                        // logaritmik eksen isteği (coin adından SONRA yazılır: /trend btw log)
const CHT_LIN_RE = /^(duz|düz|lineer|dogrusal|doğrusal|normal)$/i;   // düz (doğrusal) eksen isteği
const CHT_LOG_RATIO = 3;                      // görünen en yüksek fiyat en düşüğün bu katına ulaştıysa eksen kendiliğinden logaritmik olur
const CHT_CH_WIN = 100;                       // eğim kanalı: son kaç kapanmış mumdan hesaplanır
const CHT_LIMIT = 1000;                       // hesap için çekilen mum (taramayla aynı: durum taramayla uyuşsun)
let chtBusy = false;

// 'truth', 'TRUTHUSDT', 'truth/usdt', 'truthusdt.p' -> 'TRUTH'; geçersizse null
function chtCoinToken(raw) {
    if (raw === undefined || raw === null) return null;
    let s = String(raw).toUpperCase().replace(/[\s\/\-_]/g, '');
    s = s.replace(/USDT(\.P)?$/, '').replace(/[^A-Z0-9]/g, '');
    if (s.length < 1 || s.length > 14) return null;
    return s;
}

// Ham mumlar: Bybit, olmazsa Binance. Dönüş: { rows, venue } | { rows: null, net }  (net: ağ/limit sorunu görüldü mü)
async function chtFetchRaw(sym, kind) {
    const ivB = kind === 'D' ? 'D' : '240', ivX = kind === 'D' ? '1d' : '4h';
    let net = false;
    const r = await lspGetRetry(`https://api.bybit.com/v5/market/kline?category=linear&symbol=${sym}&interval=${ivB}&limit=${CHT_LIMIT}`);
    if (!r) net = true;
    else if (r.json && r.json.retCode === 0 && r.json.result && Array.isArray(r.json.result.list) && r.json.result.list.length) {
        return { rows: r.json.result.list.map(x => [x[0], x[1], x[2], x[3], x[4]]), venue: 'Bybit' };
    }
    const b = await lspGetRetry(`https://fapi.binance.com/fapi/v1/klines?symbol=${sym}&interval=${ivX}&limit=${CHT_LIMIT}`);
    if (!b) net = true;
    else if (Array.isArray(b.json) && b.json.length) {
        return { rows: b.json.map(x => [x[0], x[1], x[2], x[3], x[4]]), venue: 'Binance' };
    }
    return { rows: null, net };
}

// Coin adını sembole çevirir: X+USDT, yoksa 1000X, 10000X, 1000000X (ör. PEPE -> 1000PEPEUSDT)
async function chtFindCoin(base, kind) {
    const cands = /^\d/.test(base) ? [base + 'USDT'] : [base + 'USDT', '1000' + base + 'USDT', '10000' + base + 'USDT', '1000000' + base + 'USDT'];
    let netFails = 0;
    for (const sym of cands) {
        const got = await chtFetchRaw(sym, kind);
        if (got.rows) return { sym, rows: got.rows, venue: got.venue };
        if (got.net) { netFails++; if (netFails >= 2) return { sym: null, net: true }; }
    }
    return { sym: null, net: netFails > 0 };
}

// Mumları temizler (taramayla aynı kural), canlı (kapanmamış) mumu ayırır, SuperTrend hesaplar. Canlı mum SuperTrend'e girmez.
function chtAnalyze(rows, kind, now) {
    const step = kind === 'D' ? TRD_DAY : TRD_H4;
    const bars = trdCleanRows(rows, step, now - TRD_DELAY_MS);
    const n = bars.t.length;
    let live = null;
    if (n) {
        const want = bars.t[n - 1] + step;
        for (const r of rows) {
            if (Number(r[0]) !== want || want > now) continue;
            const o = Number(r[1]), h = Number(r[2]), l = Number(r[3]), c = Number(r[4]);
            if (o > 0 && h > 0 && l > 0 && c > 0 && h >= l) live = { t: want, o, h, l, c };
        }
    }
    const st = trdSuperTrend(bars.h, bars.l, bars.c);
    return { kind, step, bars, live, st, n };
}

// Son kapanmış çubuktaki trend: yön, çizgi, ne zamandan beri, az önce mi döndü
function chtTrend(an) {
    const i = an.n - 1, st = an.st;
    if (i < 1 || !st.dir[i]) return null;
    const d = st.dir[i];
    let k = i;
    while (k > 0 && st.dir[k - 1] === d) k--;
    const hasFlip = k > 0 && st.dir[k - 1] !== 0;                    // dönüş veride görüldü mü (yoksa trend veri başlamadan öncesinden)
    return { d, line: st.line[i], hasFlip, since: hasFlip ? an.bars.t[k] + an.step : an.bars.t[k], fresh: hasFlip && k === i };
}

function chtWhen(t, kind) {
    const d = lspTR(t);
    const dm = `${lsp2(d.getUTCDate())}.${lsp2(d.getUTCMonth() + 1)}`;
    return kind === 'D' ? dm : `${dm} ${lsp2(d.getUTCHours())}:${lsp2(d.getUTCMinutes())}`;
}

function chtLineText(label, kind, tr, price, now) {
    if (!tr) return `<b>${label}</b>: yeterli geçmiş yok (trend hesaplanamadı)`;
    const up = tr.d > 0;
    const pct = (tr.line / price - 1) * 100;
    const since = tr.hasFlip ? `${chtWhen(tr.since, kind)} (${lspDur(now - tr.since)} önce)` : `en az ${lspDur(now - tr.since)}`;
    let t = `<b>${label}</b>: ${up ? '🟢 yükseliş trendi (AL tarafı)' : '🔴 düşüş trendi (SAT tarafı)'}\n   Başlangıç: ${since}. Çizgi ${formatPrice(tr.line, price)}, fiyatın %${Math.abs(pct).toFixed(Math.abs(pct) >= 100 ? 0 : 1)} ${pct >= 0 ? 'üstünde' : 'altında'}.`;
    if ((up && price < tr.line) || (!up && price > tr.line)) t += `\n   ⚠️ Fiyat şu an çizginin öbür tarafında; mum kapanışında da öyle kalırsa trend döner.`;
    return t;
}

function chtCaption(sym, venue, price, anD, anH, now) {
    const trD = anD ? chtTrend(anD) : null, trH = anH ? chtTrend(anH) : null;
    let t = `📈 <b>${lspName(sym)}/USDT</b> · şu an <b>${formatPrice(price, price)}</b> (${venue})\n\n`;
    t += (anD ? chtLineText('GÜNLÜK', 'D', trD, price, now) : `<b>GÜNLÜK</b>: veri alınamadı`) + '\n';
    t += (anH ? chtLineText('4 SAATLİK', 'H', trH, price, now) : `<b>4 SAATLİK</b>: veri alınamadı`);
    if (trD && trH) t += `\n   ${trH.d === trD.d ? '✅ Günlükle aynı yönde.' : '⚠️ Günlüğe ters yönde: 4S+GÜNLÜK hattı bu yönde yeni işlem açmaz.'}`;
    t += '\n\n';
    if (trD && trD.fresh) t += `🔔 Günlük çizgi son kapanışta döndü: <b>${trD.d > 0 ? 'AL' : 'SAT'}</b> (kâğıt üstü).`;
    else if (trH && trH.fresh) t += (trD && trD.d === trH.d) ? `🔔 4 saatlik çizgi son kapanışta döndü: <b>${trH.d > 0 ? 'AL' : 'SAT'}</b>, günlükle aynı yönde (4S+GÜNLÜK hattında giriş sinyali).` : `ℹ️ 4 saatlik çizgi döndü ama günlük trende ters; 4S+GÜNLÜK hattı girmez.`;
    else t += `⚪ Şu an yeni giriş sinyali yok: sinyal yalnızca çizgi döndüğü anda gelir.`;
    t += TARGET_COINS.includes(sym)
        ? `\n📋 Bu coin botun takip listesinde (açık sanal işlem için: /trend acik).`
        : `\nℹ️ Bu coin takip listesinde değil: bot bunun için sinyal göndermez, grafik yalnızca bu istek için çizildi.`;
    t += `\n<i>Kâğıt üstü bilgi, emir değildir.</i>`;
    return t;
}

// Telegram sendPhoto (resim dosyası, HTML altyazı). Başarıda mesaj nesnesi, hatada null.
function sendTelegramPhoto(filename, buf, caption, replyToId = null, silent = false) {
    return new Promise((resolve) => {
        const boundary = '----scalppro' + Date.now() + Math.floor(Math.random() * 1e9);
        const field = (n, v) => `--${boundary}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}\r\n`;
        let head = field('chat_id', CHAT_ID) + field('parse_mode', 'HTML');
        if (caption) head += field('caption', caption);
        if (replyToId) head += field('reply_to_message_id', replyToId);
        if (silent) head += field('disable_notification', 'true');
        head += `--${boundary}\r\nContent-Disposition: form-data; name="photo"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`;
        const body = Buffer.concat([Buffer.from(head, 'utf8'), buf, Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')]);
        let done = false;
        const fin = (v) => { if (!done) { done = true; resolve(v); } };
        const req = https.request({
            hostname: 'api.telegram.org', port: 443, path: `/bot${TELEGRAM_TOKEN}/sendPhoto`, method: 'POST',
            headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': body.length },
            timeout: 25000
        }, (res) => {
            let data = '';
            res.on('data', c => data += c);
            res.on('end', () => { try { const j = JSON.parse(data); fin(j && j.ok ? j.result : null); } catch (e) { fin(null); } });
        });
        req.on('timeout', () => { req.destroy(); fin(null); });
        req.on('error', () => fin(null));
        req.write(body);
        req.end();
    });
}

// Fiyat ekseni: 'log' (eşit yüzde = eşit yükseklik) ya da 'lin' (doğrusal). want: 'log' | 'lin' | null (otomatik).
// Otomatik: grafikte görünen (canlı mum dahil) en yüksek fiyat, en düşüğün CHT_LOG_RATIO katı veya daha fazlasıysa logaritmik; böylece sert yükseliş/düşüşte eski tepe ölçeği kaplayıp son mumları ezmez.
// Yalnız görünen mumlara bakılır (ekranın dışındaki eski tepeler sayılmaz). Görünen fiyatlardan biri pozitif değilse her durumda doğrusal.
function chtPickScale(an, want) {
    const n = an.n, s0 = n - Math.min(CHT_SHOW, n);
    let lo = Infinity, hi = -Infinity;
    for (let i = s0; i < n; i++) { if (an.bars.l[i] < lo) lo = an.bars.l[i]; if (an.bars.h[i] > hi) hi = an.bars.h[i]; }
    if (an.live) { if (an.live.l < lo) lo = an.live.l; if (an.live.h > hi) hi = an.live.h; }
    if (!(lo > 0 && hi > 0)) return 'lin';
    if (want === 'log') return 'log';
    if (want === 'lin') return 'lin';
    return hi / lo >= CHT_LOG_RATIO ? 'log' : 'lin';
}

// Grafiğin çizgili katmanları (yalnız çizim için; hiçbiri sinyali veya işlemi etkilemez): 9'luk EMA zarfı (tepe ve dip), eğim kanalı (son CHT_CH_WIN mum),
// aylık (günlük grafik) / haftalık (4 saatlik grafik) pivot seviyeleri, yakın tepe-dip destek/direnç çizgileri. scale 'log' ise kanal logaritmik hesaplanır (çizgi hiç sıfırın altına inmez).
function chtDetailLayers(an, price, scale) {
    const s0 = an.n - Math.min(CHT_SHOW, an.n);
    return {
        env: { hi: chtEmaSeries(an.bars.h, 9), lo: chtEmaSeries(an.bars.l, 9) },
        channel: chtRegChannel(an.bars, CHT_CH_WIN, 2, scale === 'log'),
        pivots: { label: an.kind === 'D' ? 'Aylık' : 'Haftalık', segs: chtPivotSegs(an.bars, an.live, an.kind === 'D' ? 'M' : 'W', s0) },
        levels: chtSwingLevels(an.bars, s0, price, 2)
    };
}

// Bir coinin grafik resmini ve özet yazısını hazırlar (Telegram'a göndermez). Karşı zaman dilimini de çeker (özet yazısı için).
// Dönüş: { n, png, caption, fname }; n < 2 ise çizilemez, png null ise çizim hatası (yazı yine hazır).
async function chtPrepare(sym, venue, rows, kind, now, plain = false, want = null) {
    const an = chtAnalyze(rows, kind, now);
    if (an.n < 2) return { n: an.n, png: null, caption: null, fname: null };
    const other = kind === 'D' ? 'H' : 'D';
    let anO = null;
    try { const g = await chtFetchRaw(sym, other); if (g.rows) anO = chtAnalyze(g.rows, other, now); } catch (e) {}
    const anD = kind === 'D' ? an : anO, anH = kind === 'H' ? an : anO;
    const price = an.live ? an.live.c : an.bars.c[an.n - 1];
    let caption = chtCaption(sym, venue, price, anD, anH, now);
    const plainLen = (x) => x.replace(/<[^>]+>/g, '').length;
    if (!plain) {                                                                      // renk açıklaması sığıyorsa eklenir (sığmazsa resmin üstündeki açıklama yeter)
        const withD = caption + `\n🔎 <i>${kind === 'D' ? 'Günlük' : '4 saatlik'} grafik. Mavi = ${kind === 'D' ? 'aylık' : 'haftalık'} pivot seviyeleri, turuncu = 9'luk ortalama (tepe ve dip), sarı ve koyu kırmızı = eğim kanalı, mor = 200'lük ortalama, noktalı = destek/direnç.</i>`;
        if (plainLen(withD) <= 1000) caption = withD;
    }
    const scale = chtPickScale(an, want);
    if (scale === 'log') {                                                              // eksen logaritmikse kısa bir not (sığarsa)
        const withL = caption + `\n📐 <i>Eksen logaritmik: aynı yükseklik aynı yüzde hareket demek (küçük mumlar da görünsün diye). Düz eksen için: /trend ${lspName(sym).toLowerCase()}${kind === 'D' ? ' gunluk' : ''}${plain ? ' sade' : ''} duz</i>`;
        if (plainLen(withL) <= 1000) caption = withL;
    }
    if (plainLen(caption) > 1000) caption = `📈 <b>${lspName(sym)}/USDT</b> · şu an <b>${formatPrice(price, price)}</b> (${venue})\n<i>Kâğıt üstü bilgi, emir değildir.</i>`;
    let png = null;
    try {
        const ema = an.n >= 200 ? { name: 'EMA 200', arr: chtEmaSeries(an.bars.c, 200) } : null;
        png = chtRenderChart({
            name: sym.replace(/USDT$/, '') + ' / USDT', tf: kind === 'D' ? 'Günlük' : '4 Saatlik', venue,
            bars: an.bars, live: an.live, st: an.st, ema, stoch: chtStochSeries(an.bars.c), step: an.step, show: CHT_SHOW, now,
            stamp: lspDate(now) + ' (TR)', fmt: (v) => formatPrice(v, price), scale,
            detail: plain ? null : chtDetailLayers(an, price, scale)
        });
    } catch (e) { console.error('Grafik çizim hatası:', e && e.message); }
    return { n: an.n, png, caption, fname: `${sym}_${kind === 'D' ? 'gunluk' : '4s'}${plain ? '_sade' : ''}.png` };
}

// /trend truth (4 saatlik), /trend truth gunluk, /trend truth sade, /trend truth log, /trend truth duz, /trend grafik truth ...   kind: 'H' (4 saatlik, varsayılan) | 'D' (günlük); want: 'log' | 'lin' | null (otomatik eksen)
async function chtCommand(base, kind, msgId, plain = false, want = null) {
    if (chtBusy) return sendTelegramMessage(`⏳ Bir grafik hazırlanıyor, birkaç saniye sonra tekrar yazın.`, msgId);
    chtBusy = true;
    try {
        kind = kind === 'D' ? 'D' : 'H';
        const now = Date.now();
        const f = await chtFindCoin(base, kind);
        if (!f.sym) {
            if (f.net) return sendTelegramMessage(`⚠️ Borsalara şu an ulaşılamadı, birazdan tekrar deneyin.`, msgId);
            return sendTelegramMessage(`❓ <b>${btEsc(base)}</b> adında bir USDT vadeli coin bulamadım (Bybit ve Binance'e baktım). Yazımı kontrol edin.\nÖrnek: <b>/trend truth</b> (4 saatlik grafik), <b>/trend btc gunluk</b> (günlük grafik)\nTüm komutların listesi: <b>/trend yardim</b>`, msgId);
        }
        const pr = await chtPrepare(f.sym, f.venue, f.rows, kind, now, !!plain, want === 'log' || want === 'lin' ? want : null);
        if (pr.n < 2) return sendTelegramMessage(`⚠️ <b>${lspName(f.sym)}</b> için yeterli mum yok (${pr.n}); grafik çizilemedi.`, msgId);
        const caption = pr.caption, png = pr.png, fname = pr.fname;
        if (!png) return sendTelegramMessage(`⚠️ Grafik resmi çizilemedi; özet:\n\n${caption}`, msgId);
        let sent = await sendTelegramPhoto(fname, png, caption, msgId);
        if (!sent) { await sleep(1500); sent = await sendTelegramPhoto(fname, png, caption, msgId); }
        if (!sent) return sendTelegramMessage(`⚠️ Grafik resmi gönderilemedi; özet:\n\n${caption}`, msgId);
    } catch (e) {
        console.error('Grafik komutu hatası:', e && e.message);
        return sendTelegramMessage(`⚠️ Grafik hazırlanırken hata oluştu, tekrar deneyin.`, msgId).catch(() => {});
    } finally {
        chtBusy = false;
    }
}

// ---------- Otomatik grafik: trend özetindeki yeni AL/SAT girişleri ----------
// trdScan, özet Telegram'a gittikten sonra çağırır (seçim kuralı trdChartPicks'te). Arka planda ve sırayla çalışır: önceki iş bitmeden yenisi başlamaz.
// Hata olursa sessizce atlanır (özet zaten gitti); trend kaydına, sanal kasaya ve canlı sinyal sistemine DOKUNMAZ. Resimler sessiz gider (bildirim sesi çıkarmaz).
const CHT_AUTO_BUDGET_MS = 4 * 60000;         // iş bu süreyi aşarsa kalan resimler gönderilmez (bayat kalmasın)
const CHT_AUTO_GAP_MS = 1200;                 // resimler arası bekleme
let chtAutoChain = Promise.resolve();

function chtAutoSchedule(picks) {
    const list = (picks || []).map(p => ({ sym: p.sym, kind: 'H' }));            // otomatik resim her zaman 4 saatlik (hangi hattın döndüğü yazıda zaten var)
    chtAutoChain = chtAutoChain.then(() => chtAutoRun(list)).catch((e) => { console.error('Otomatik grafik hatası:', e && e.message); });
    return chtAutoChain;
}

function chtAutoIdle() { return chtAutoChain; }

async function chtAutoRun(picks) {
    const t0 = Date.now();
    for (let i = 0; i < picks.length; i++) {
        if (Date.now() - t0 > CHT_AUTO_BUDGET_MS) break;
        if (i > 0) await sleep(CHT_AUTO_GAP_MS);
        for (let w = 0; chtBusy && w < 120; w++) await sleep(500);          // kullanıcının /trend coin komutu sürüyorsa bekle (en çok 1 dk)
        if (chtBusy) break;
        chtBusy = true;
        try {
            await chtAutoOne(picks[i]);
        } catch (e) {
            console.error('Otomatik grafik hatası (' + picks[i].sym + '):', e && e.message);
        } finally {
            chtBusy = false;
        }
    }
}

async function chtAutoOne(p) {
    const now = Date.now();
    const g = await chtFetchRaw(p.sym, p.kind);
    if (!g.rows) return false;
    const pr = await chtPrepare(p.sym, g.venue, g.rows, p.kind, now);
    if (pr.n < 2 || !pr.png) return false;
    let sent = await sendTelegramPhoto(pr.fname, pr.png, pr.caption, null, true);
    if (!sent) { await sleep(1500); sent = await sendTelegramPhoto(pr.fname, pr.png, pr.caption, null, true); }
    return !!sent;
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
        lspSaveLocal();
        trdSaveLocal();
        flushSignalLog();
        // Önce bütün yedek belgeleri (sinyal kaydı, /ls, /trend), SONRA bulut hafızanın son yazımı: hafıza en yeni dosya kimliklerini taşısın
        await Promise.race([(async () => {
            await Promise.all([lspFlushBackup(), trdFlushBackup(), backupSignalLogToTelegram('💾 Deploy öncesi otomatik sinyal kaydı yedeği')]);
            await syncStateToTelegramCloud({ final: true });
        })(), sleep(9000)]);
    } catch (e) {}
    process.exit(0);
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Açılış dizisi: hafızayı oku, geri yükle, başlangıç mesajını gönder. (Döngüler runLoop içinde başlar.)
async function bootSequence() {
    console.log("🚀 ScalpPro Quant V6 Pro Başlatılıyor...");
    await initTelegramOffset();
    const restored = await restoreFromTelegramCloudOnStartup();
    const logRestored = await restoreSignalLogFromFileId(logBackupFileId);
    if (logRestored > 0) console.log(`📝 Sinyal kaydı yedekten geri yüklendi: ${logRestored} kayıt`);
    if (cloudWritesBlocked) { lspInitDeferred = true; trdInitDeferred = true; }          // hafıza çözülünce başlatılır
    else {
        try { await lspInit(); } catch (e) { console.error('Kâğıt üstü test başlatma hatası:', e && e.message); }
        try { await trdInit(); } catch (e) { console.error('Trend denemesi başlatma hatası:', e && e.message); }
    }
    const domInit = await checkDominanceCondition();

    if (restored) {
        const curBal = calculateCurrentBalance();
        const emptyHint = (tradeHistory.length === 0 && activeTrades.size === 0 && (walletArchive.w + walletArchive.t2 + walletArchive.s) === 0) ? `\n\nℹ️ <b>Kasa geçmişi boş.</b> Eski bir kasanız varsa: ☁️ [SCALPPRO BULUT HAFIZA SİSTEMİ] başlıklı eski mesaja uzun basın → <b>Yanıtla</b> → sadece <b>/yukle</b> yazıp gönderin.` : '';
        await sendTelegramMessage(`☁️🔄 <b>QUANT V6 PRO GÜNCELLENDİ!</b>\n\n📂 <b>Korunan Açık İşlem:</b> ${activeTrades.size} / ${maxTotalActiveTrades} adet (Tek Yön: ${maxSameSideTrades})\n💼 <b>Korunan Bileşik Kasa:</b> <b>$${curBal.toFixed(2)}</b>\n👑 <b>Canlı Dominans Filtresi:</b> ${domInit.badge}\n🛡️ <b>Yenilikler:</b> MEME grubu artık gerçek açılmıyor (sanal takipte). Her işlem için 5 dk'lık fiyat yolu kaydediliyor. Erken başabaş korumasında 'koruma olmasaydı' senaryosu sanal olarak izleniyor. Diğer ayarlar aynı.\n🧪 <b>Kâğıt üstü test:</b> Kalabalık Tersleme (<b>/ls</b>) gerçek işlem açmaz, sanal kasayla izler.\n☁️ <b>Hafıza güvencesi:</b> Açılışta hafıza okunamazsa kasa artık sıfırlanmaz, okuma yeniden denenir. Geri yükleme: ☁️ hafıza mesajına yanıt olarak <b>/yukle</b>.${emptyHint}`);
    } else if (cloudWritesBlocked) {
        await sendTelegramMessage(`⚠️ <b>BULUT HAFIZA OKUNAMADI!</b>\nTelegram'daki hafıza mesajına 3 dakika boyunca ulaşamadım. Eski kasanızı ezmemek için <b>buluta hiçbir şey yazmıyorum</b>; bot şimdilik boş kasayla çalışıyor.\n🔁 Hafıza okunabilir olunca kasayı <b>otomatik</b> geri yükleyip size haber vereceğim.\n🗂 Lütfen bu sırada kanaldan hiçbir mesajı silmeyin.`);
    } else {
        await syncStateToTelegramCloud();
        const why = cloudBootStatus === 'nocloud' ? 'Sabitli mesaj bir hafıza mesajı değil.' : (cloudBootStatus === 'corrupt' ? 'Sabitli hafıza mesajı bozuk okundu.' : 'Sabitli hafıza mesajı yok.');
        await sendTelegramMessage(`💎⚡ <b>QUANT V6 PRO: YÜKSEK WIN-RATE &amp; MAKRO DOMİNANS AKTİF!</b>\n\n1️⃣ <b>Erken Başabaş &amp; Hızlı TP1:</b> İşlemler TP1'e %70 yaklaştığında otomatik girişe çekilir.\n2️⃣ <b>Sıkı Trend Kalkanı:</b> 1H EMA50 + RSI ve 4H mum yönü onaylamadan ters işlem açılmaz.\n3️⃣ <b>Esnek Kalkan Limitleri:</b> Toplam <b>${maxTotalActiveTrades}</b> (Tek Yön: <b>${maxSameSideTrades}</b>) açık işlem sınırı aktif.\n\n⚠️ <b>Hafıza bulunamadı, kasa $1000 ile sıfırdan başladı.</b> ${why} (İlk kurulumsa bunu görmezden gelin.)\n🔁 Eski kasanız varsa: kanalda ☁️ [SCALPPRO BULUT HAFIZA SİSTEMİ] başlıklı eski bir mesaja uzun basın → <b>Yanıtla</b> → sadece <b>/yukle</b> yazıp gönderin. Sinyal kaydı için eski <b>sinyal_log_yedek.json</b> dosyasına <b>/logyukle</b> ile yanıt verin.`);
    }
    return { restored };
}

async function runLoop() {
    if (TOKEN_MISSING) return;
    await bootSequence();
    setInterval(() => { lspTick().catch(() => {}); }, 60 * 1000);
    setInterval(() => { trdTick().catch(() => {}); }, 60 * 1000);
    setInterval(() => { cloudDegradedTick().catch(() => {}); }, 60 * 1000);
    setTimeout(() => { ensureCloudPin().catch(() => {}); }, 2 * 60 * 1000);
    setInterval(() => { ensureCloudPin().catch(() => {}); }, 10 * 60 * 1000);
    setInterval(() => { autoBackupSignalLog().catch(() => {}); }, 30 * 60 * 1000);
    (async () => { while (true) { try { await pollTelegramUpdates(); } catch (e) {} await sleep(1200); } })();
    monitorLoop();
    while (true) {
        await scanMarket();
        await sleep(10000);
    }
}

runLoop();
