import "dotenv/config";
import { createServer } from "http";
import { Server } from "socket.io";
import next from "next";
import { db } from "./src/db/connect";
import {
  users, stocks, rounds, roundStocks, predictions,
  orderBook, transactionsHistory, portfolios, experimentalConfig,
  simulationEvaluations, respondentProfiles, questionnaireResponses, respondentBiodata,
} from "./src/db/schema";
import { eq, and, sql, inArray, desc } from "drizzle-orm";
import bcrypt from "bcryptjs";
import {
  PERIOD_MATRIX, getPeriodConfig, DURATIONS,
  InterventionType, PhaseType, PeriodDef, getInterventionLabel,
} from "./src/lib/experimental-matrix";
import { isValidTickSize, getTickSize, getAutoRejectionLimits } from "./src/lib/market-rules";
import { createFullBackup } from "./src/lib/backup-service";
import type { BackupResult } from "./src/lib/backup-service";
import { ensureStocksSchemaAndSync } from "./src/db/stocks-data";
import { upsertExperimentalConfig } from "./src/lib/evaluation-guard";

// ============================================================
// SERVER SETUP
// ============================================================
let io: import("socket.io").Server;
const dev = process.env.NODE_ENV !== "production";
const hostname = "localhost";
const port = 3000;
const app = next({ dev, hostname, port });
const handler = app.getRequestHandler();

// ============================================================
// TYPES
// ============================================================
type OrderType = {
  id: number; userId: number; stockId: number;
  tipe: string; harga: number; jumlah: number;
};
type StockRow = {
  id: number; kodeSaham: string; namaSaham: string; basePrice: string;
  priceT2: string | null; priceT3: string | null; isTrial: boolean;
};

// ============================================================
// IN-MEMORY EXPERIMENT STATE
// ============================================================

// ─── Period / Session / Round position ───────────────────────
let activePeriod: 0 | 1 | 2 | 3 | null = null;
let activeSessionIdx: number | null = null;  // index into period.sessions[]
let activeRoundIdx: number | null = null;    // index into session.rounds[]

// ─── Phase & Intervention ────────────────────────────────────
let currentPhase: PhaseType = "IDLE";
let currentIntervention: InterventionType = "NONE";
let currentInterventionTitle = "";
let currentInterventionContent = "";

// ─── Control flags ───────────────────────────────────────────
let isPaused = false;
let periodAborted = false;

// ─── Active round ────────────────────────────────────────────
let activeRoundDbId: number | null = null;
let activeStocks: StockRow[] = [];
let activeOrderBooks: Record<number, { bids: OrderType[]; asks: OrderType[] }> = {};
let activePredictions: Record<number, { userId: number; predictedPrice: number }[]> = {};
let activeOpeningPrices: Record<number, number> = {};

// ─── Carry-over prices ───────────────────────────────────────
let lastTradedPrices: Record<number, number> = {};
let lastTradedPeriodForStock: Record<number, number> = {};

// ─── Timer ───────────────────────────────────────────────────
let currentTimeLeft = 0;
let currentTimerInterval: NodeJS.Timeout | null = null;
let resolveCountdown: (() => void) | null = null;

// ─── Matching engine ─────────────────────────────────────────
let matchingInterval: NodeJS.Timeout | null = null;

// ─── Intervention content cache ──────────────────────────────
let interventionCache: Record<string, { title: string; content: string }> = {};

// ─── Persistent Period States ────────────────────────────────
export type PeriodStateType = "idle" | "running" | "paused" | "completed";
let periodStates: Record<number, PeriodStateType> = { 0: "idle", 1: "idle", 2: "idle", 3: "idle" };
let completedSessions: Record<number, number[]> = { 0: [], 1: [], 2: [], 3: [] };
let evaluationUnlocked = false;
let evaluationCycleStartedAt: string | null = null;
let currentCycleParticipantIds = new Set<number>();

async function setEvaluationUnlocked(unlocked: boolean, unlockedAtIso?: string) {
  try {
    evaluationUnlocked = unlocked;
    await upsertExperimentalConfig(
      "evaluation_unlocked",
      "Status Pembukaan Kuesioner Evaluasi",
      unlocked ? "true" : "false"
    );
    await upsertExperimentalConfig(
      "evaluation_unlocked_at",
      "Waktu Pembukaan Kuesioner Evaluasi",
      unlocked ? (unlockedAtIso || new Date().toISOString()) : ""
    );
    if (!unlocked && io) {
      io.emit("evaluation-locked", { unlocked: false });
    }
  } catch (err) {
    console.error("[Scheduler] Error setting evaluation_unlocked:", err);
  }
}

function recordCycleParticipant(userId: number) {
  if (activePeriod !== null && activePeriod >= 1 && typeof userId === "number" && !isNaN(userId)) {
    currentCycleParticipantIds.add(userId);
  }
}

async function captureConnectedCycleParticipants() {
  if (!io || activePeriod === null || activePeriod < 1) return;
  try {
    const sockets = await io.fetchSockets();
    for (const s of sockets) {
      if (s.data?.userRole === "responden" && typeof s.data?.userId === "number") {
        currentCycleParticipantIds.add(s.data.userId);
      }
    }
  } catch (err) {
    console.error("[Scheduler] Error capturing connected participants:", err);
  }
}

async function flushCycleParticipantsToDb() {
  try {
    await upsertExperimentalConfig(
      "evaluation_eligible_user_ids",
      "Daftar ID Responden Partisipan Siklus Trading",
      JSON.stringify(Array.from(currentCycleParticipantIds))
    );
  } catch (err) {
    console.error("[Scheduler] Error flushing cycle participants:", err);
  }
}

async function resetCycleTracking(startIso: string | null) {
  currentCycleParticipantIds = new Set<number>();
  evaluationCycleStartedAt = startIso;
  try {
    await upsertExperimentalConfig(
      "evaluation_cycle_started_at",
      "Waktu Mulai Siklus Trading Saat Ini",
      startIso || ""
    );
    await flushCycleParticipantsToDb();
  } catch (err) {
    console.error("[Scheduler] Error resetting cycle tracking:", err);
  }
}

async function loadPeriodStates() {
  try {
    for (let i = 0; i <= 3; i++) {
      const key = `period_${i}_status`;
      const [row] = await db.select().from(experimentalConfig).where(eq(experimentalConfig.key, key)).limit(1);
      if (row) {
        periodStates[i] = row.content as PeriodStateType;
      } else {
        await db.insert(experimentalConfig).values({ key, title: `Status Period ${i}`, content: "idle" });
        periodStates[i] = "idle";
      }

      const compKey = `period_${i}_completed_sessions`;
      const [compRow] = await db.select().from(experimentalConfig).where(eq(experimentalConfig.key, compKey)).limit(1);
      if (compRow) {
        completedSessions[i] = JSON.parse(compRow.content);
      } else {
        await db.insert(experimentalConfig).values({ key: compKey, title: `Completed Sessions Period ${i}`, content: "[]" });
        completedSessions[i] = [];
      }
    }

    // Load evaluation lock state (defaults strictly to "false" unless explicitly unlocked)
    const [evalUnlockRow] = await db
      .select()
      .from(experimentalConfig)
      .where(eq(experimentalConfig.key, "evaluation_unlocked"))
      .limit(1);
    if (evalUnlockRow) {
      evaluationUnlocked = evalUnlockRow.content === "true";
    } else {
      await upsertExperimentalConfig("evaluation_unlocked", "Status Pembukaan Kuesioner Evaluasi", "false");
      evaluationUnlocked = false;
    }

    const [cycleStartRow] = await db
      .select()
      .from(experimentalConfig)
      .where(eq(experimentalConfig.key, "evaluation_cycle_started_at"))
      .limit(1);
    evaluationCycleStartedAt = cycleStartRow?.content ? cycleStartRow.content : null;

    const [eligibleRow] = await db
      .select()
      .from(experimentalConfig)
      .where(eq(experimentalConfig.key, "evaluation_eligible_user_ids"))
      .limit(1);
    if (eligibleRow?.content) {
      try {
        const parsed = JSON.parse(eligibleRow.content);
        if (Array.isArray(parsed)) {
          currentCycleParticipantIds = new Set(parsed.filter((n): n is number => typeof n === "number"));
        }
      } catch {
        currentCycleParticipantIds = new Set<number>();
      }
    }
  } catch (err) {
    console.error("[Scheduler] Error loading period states:", err);
  }
}

async function setPeriodState(periodNumber: number, state: PeriodStateType) {
  try {
    periodStates[periodNumber] = state;
    await db.update(experimentalConfig)
      .set({ content: state, updatedAt: new Date() })
      .where(eq(experimentalConfig.key, `period_${periodNumber}_status`));
    io.emit("period-state-changed", periodStates);
  } catch (err) {
    console.error(`[Scheduler] Error saving state for Period ${periodNumber}:`, err);
  }
}

async function addCompletedSession(periodNumber: number, sessionIndex: number) {
  try {
    if (!completedSessions[periodNumber].includes(sessionIndex)) {
      completedSessions[periodNumber].push(sessionIndex);
      await db.update(experimentalConfig)
        .set({ content: JSON.stringify(completedSessions[periodNumber]), updatedAt: new Date() })
        .where(eq(experimentalConfig.key, `period_${periodNumber}_completed_sessions`));
      io.emit("completed-sessions-changed", completedSessions);
    }
  } catch (err) {
    console.error(`[Scheduler] Error saving completed session for Period ${periodNumber}:`, err);
  }
}

async function loadLastTradedPrices() {
  try {
    const rows = await db.select().from(experimentalConfig).where(sql`key LIKE 'last_price_%'`);
    for (const row of rows) {
      const stockId = parseInt(row.key.replace('last_price_', ''));
      const [price, period] = row.content.split(':');
      lastTradedPrices[stockId] = parseFloat(price);
      lastTradedPeriodForStock[stockId] = parseInt(period);
    }
  } catch (err) {
    console.error("[Scheduler] Error loading last traded prices:", err);
  }
}

async function saveLastTradedPrice(stockId: number, price: number, period: number) {
  try {
    lastTradedPrices[stockId] = price;
    lastTradedPeriodForStock[stockId] = period;
    
    const key = `last_price_${stockId}`;
    const content = `${price}:${period}`;
    const [row] = await db.select().from(experimentalConfig).where(eq(experimentalConfig.key, key)).limit(1);
    if (row) {
      await db.update(experimentalConfig).set({ content, updatedAt: new Date() }).where(eq(experimentalConfig.key, key));
    } else {
      await db.insert(experimentalConfig).values({ key, title: `Last Price Stock ${stockId}`, content });
    }
  } catch (err) {
    console.error(`[Scheduler] Error saving last traded price for stock ${stockId}:`, err);
  }
}

// ============================================================
// TIMER — pauseable, abortable countdown
// ============================================================

function emitTimerTick() {
  const sessionGroup =
    activePeriod !== null && activeSessionIdx !== null
      ? getPeriodConfig(activePeriod).sessions[activeSessionIdx].sessionNumber
      : null;
  io.emit("timer-tick", {
    phase: currentPhase,
    timeLeft: currentTimeLeft,
    periodNumber: activePeriod,
    sessionGroup,
    roundIndex: activeRoundIdx,
  });
}

function emitTimerTickToSocket(socket: import("socket.io").Socket) {
  const sessionGroup =
    activePeriod !== null && activeSessionIdx !== null
      ? getPeriodConfig(activePeriod).sessions[activeSessionIdx].sessionNumber
      : null;
  socket.emit("timer-tick", {
    phase: currentPhase,
    timeLeft: currentTimeLeft,
    periodNumber: activePeriod,
    sessionGroup,
    roundIndex: activeRoundIdx,
  });
}

function getSchedulerStatePayload() {
  const sessionGroup =
    activePeriod !== null && activeSessionIdx !== null
      ? getPeriodConfig(activePeriod).sessions[activeSessionIdx].sessionNumber
      : null;

  return {
    activePeriod,
    activeSessionIdx,
    activeRoundIdx,
    currentPhase,
    currentIntervention,
    isPaused,
    timeLeft: currentTimeLeft,
    sessionGroup,
    stocks: activeStocks.map(s => ({
      id: s.id,
      kodeSaham: s.kodeSaham,
      namaSaham: s.namaSaham,
      basePrice: Number(s.basePrice),
      priceT1: Number(s.basePrice),
      priceT2: s.priceT2 ? Number(s.priceT2) : Number(s.basePrice),
      priceT3: s.priceT3 ? Number(s.priceT3) : Number(s.basePrice),
      isTrial: Boolean(s.isTrial),
    })),
    openingPrices: activeOpeningPrices,
    interventionCache,
    periodStates,
    completedSessions,
    // Legacy fields
    activeRoundDbId,
    activeRound: activeRoundIdx !== null ? activeRoundIdx + 1 : null,
    activeSubSession: currentPhase === "PRE_MARKET" ? 1 : 2,
    phase: currentPhase,
    status: activePeriod !== null ? "RUNNING" : "IDLE",
    interventionTitle: currentInterventionTitle,
    interventionContent: currentInterventionContent,
  };
}

function broadcastSchedulerState() {
  if (io) {
    io.emit("scheduler-state", getSchedulerStatePayload());
  }
}

async function runCountdown(seconds: number): Promise<void> {
  currentTimeLeft = seconds;
  return new Promise<void>((resolve) => {
    resolveCountdown = resolve;
    if (currentTimerInterval) { clearInterval(currentTimerInterval); currentTimerInterval = null; }
    emitTimerTick();
    currentTimerInterval = setInterval(() => {
      if (periodAborted) {
        clearInterval(currentTimerInterval!); currentTimerInterval = null;
        if (resolveCountdown) { resolveCountdown(); resolveCountdown = null; }
        return;
      }
      if (isPaused) return;
      currentTimeLeft = Math.max(0, currentTimeLeft - 1);
      emitTimerTick();
      if (currentTimeLeft <= 0) {
        clearInterval(currentTimerInterval!); currentTimerInterval = null;
        if (resolveCountdown) { resolveCountdown(); resolveCountdown = null; }
      }
    }, 1000);
  });
}

// ============================================================
// HELPERS
// ============================================================

async function loadInterventionCache() {
  try {
    const rows = await db.select().from(experimentalConfig);
    rows.forEach(row => { interventionCache[row.key] = { title: row.title, content: row.content }; });
    console.log("[Scheduler] Intervention cache loaded:", Object.keys(interventionCache));
  } catch (err) {
    console.warn("[Scheduler] Could not load intervention cache:", err);
  }
}

async function seedInitialPortfolios(initialLot = 10) {
  const allUsers = await db.select().from(users).where(eq(users.role, "responden"));
  const allStocks = await db.select().from(stocks);
  const toInsert = allUsers.flatMap(user =>
    allStocks.map(stock => ({
      userId: user.id,
      stockId: stock.id,
      jumlahLot: initialLot,
      averagePrice: String(stock.basePrice),
    }))
  );
  if (toInsert.length > 0) {
    await db.insert(portfolios).values(toInsert).onConflictDoNothing();
  }
  console.log(`[Scheduler] Portfolios seeded: ${allUsers.length} users × ${allStocks.length} stocks × ${initialLot} lot`);
}

async function resetAllBalances() {
  await db.update(users).set({ saldo: "100000000.00" }).where(eq(users.role, "responden"));
  const allUsers = await db.select().from(users).where(eq(users.role, "responden"));
  for (const user of allUsers) {
    io.to(`user:${user.id}`).emit("balance-update", { userId: user.id, balance: 100_000_000 });
  }
  console.log("[Scheduler] All respondent balances reset to 100,000,000");
}

async function resetAllBalancesAndPortfolios() {
  await db.update(users).set({ saldo: "100000000.00" }).where(eq(users.role, "responden"));
  await db.execute(sql`
    UPDATE portfolios 
    SET jumlah_lot = 10, average_price = stocks.base_price 
    FROM stocks, users
    WHERE portfolios.stock_id = stocks.id 
      AND portfolios.user_id = users.id 
      AND users.role = 'responden'
  `);
  const allUsers = await db.select().from(users).where(eq(users.role, "responden"));
  const allStocks = await db.select().from(stocks);
  for (const user of allUsers) {
    io.to(`user:${user.id}`).emit("balance-update", { userId: user.id, balance: 100_000_000 });
    for (const stock of allStocks) {
      io.to(`user:${user.id}`).emit("portfolio-update", { userId: user.id, stockId: stock.id, jumlahLot: 10 });
    }
  }
  console.log("[Scheduler] All respondent balances (Rp 100,000,000) and portfolios (10 lots) reset to initial state");
}

async function resetSessionState() {
  await db.update(orderBook).set({ status: "cancelled" }).where(eq(orderBook.status, "open"));
  console.log("[Scheduler] Session state reset: open orders cancelled");
}

async function cleanupActiveRound() {
  stopMatchingEngine();
  if (activeRoundDbId) {
    await db.update(rounds)
      .set({
        status: periodAborted ? "aborted" : "closed",
        subSessionStatus: periodAborted ? "ABORTED" : "CLOSED",
        endTime: new Date(),
      })
      .where(eq(rounds.id, activeRoundDbId));
    await db.update(orderBook)
      .set({ status: "cancelled" })
      .where(and(eq(orderBook.roundId, activeRoundDbId), eq(orderBook.status, "open")));
  }
  activeRoundDbId = null;
  activeStocks = [];
  activeOrderBooks = {};
  activePredictions = {};
  activeOpeningPrices = {};
}

// ============================================================
// MATCHING ENGINE (BATCH AUCTION AT END OF SESSION — FIFO)
// ============================================================

export type BatchStockMatchSummary = {
  stockId: number;
  stockCode: string;
  stockName: string;
  basePrice: number;
  userOrder: {
    tipe: "BID" | "ASK";
    label: "BELI" | "JUAL";
    harga: number;
    initialLot: number;
  } | null;
  status: "MATCH" | "PARTIAL_MATCH" | "NO_MATCH" | "NO_ORDER";
  matchedLot: number;
  unmatchedLot: number;
  matchPrice: number | null;
  totalValue: number;
};

function stopMatchingEngine() {
  if (matchingInterval) { clearInterval(matchingInterval); matchingInterval = null; }
}

async function matchOrders(stockId: number): Promise<boolean> {
  if (!activeRoundDbId) return false;
  const book = activeOrderBooks[stockId];
  if (!book || book.bids.length === 0 || book.asks.length === 0) return false;

  // Price-Time Priority (FIFO): Harga terbaik duluan, jika harga sama maka ID terkecil (masuk lebih awal) duluan
  book.bids.sort((a, b) => (b.harga !== a.harga ? b.harga - a.harga : a.id - b.id));
  book.asks.sort((a, b) => (a.harga !== b.harga ? a.harga - b.harga : a.id - b.id));

  let changed = false;
  let i = 0;
  while (i < book.bids.length) {
    const bid = book.bids[i];
    // Strict price matching: transaksi hanya terjadi jika harga ASK dan BID persis sama
    const askIdx = book.asks.findIndex(a => Math.round(a.harga) === Math.round(bid.harga) && a.userId !== bid.userId);
    if (askIdx !== -1) {
      const ask = book.asks[askIdx];
      const execPrice = ask.harga;
      await executeTrade(stockId, bid, ask, execPrice, activeRoundDbId!);
      changed = true;
    } else {
      i++;
    }
  }

  if (changed) emitOrderBookUpdate(stockId);
  return changed;
}

async function executeBatchMatchingForRound(
  roundId: number,
  orderedStocks: StockRow[],
  periodNumber: number,
  sessionNumber: number,
  roundNumber: number,
  periodLabel: string,
  sessionLabel: string
) {
  try {
    // 1. Ambil seluruh order open di ronde ini secara berurutan sesuai waktu masuk (orderBook.id ASC = FIFO)
    const allRoundOrders = await db
      .select()
      .from(orderBook)
      .where(and(eq(orderBook.roundId, roundId), eq(orderBook.status, "open")))
      .orderBy(orderBook.id);

    const userOrderByStock: Record<string, {
      orderId: number;
      userId: number;
      stockId: number;
      tipe: "BID" | "ASK";
      harga: number;
      initialLot: number;
    }> = {};

    for (const o of allRoundOrders) {
      const normalizedTipe: "BID" | "ASK" = (o.tipe === "BID" || o.tipe === "buy") ? "BID" : "ASK";
      userOrderByStock[`${o.userId}:${o.stockId}`] = {
        orderId: o.id,
        userId: o.userId,
        stockId: o.stockId,
        tipe: normalizedTipe,
        harga: Number(o.harga),
        initialLot: Number(o.jumlah),
      };
    }

    // 2. Bangun ulang antrian per saham dari DB (FIFO) dan jalankan batch matching
    for (const stock of orderedStocks) {
      const stockOrders = allRoundOrders.filter(o => o.stockId === stock.id);
      const bids: OrderType[] = [];
      const asks: OrderType[] = [];

      for (const o of stockOrders) {
        const item: OrderType = {
          id: o.id,
          userId: o.userId,
          stockId: o.stockId,
          tipe: (o.tipe === "BID" || o.tipe === "buy") ? "BID" : "ASK",
          harga: Number(o.harga),
          jumlah: Number(o.jumlah),
        };
        if (item.tipe === "BID") bids.push(item);
        else asks.push(item);
      }

      activeOrderBooks[stock.id] = { bids, asks };
      await matchOrders(stock.id);
    }

    // 3. Ambil seluruh transaksi yang tereksekusi di ronde ini
    const executedTxs = await db
      .select()
      .from(transactionsHistory)
      .where(eq(transactionsHistory.roundId, roundId));

    const matchedByOrderId: Record<number, { matchedLot: number; totalValue: number; lastMatchPrice: number }> = {};
    for (const tx of executedTxs) {
      const lot = Number(tx.jumlah);
      const val = Number(tx.total);
      const prc = Number(tx.harga);

      if (tx.orderBuyId) {
        if (!matchedByOrderId[tx.orderBuyId]) {
          matchedByOrderId[tx.orderBuyId] = { matchedLot: 0, totalValue: 0, lastMatchPrice: prc };
        }
        matchedByOrderId[tx.orderBuyId].matchedLot += lot;
        matchedByOrderId[tx.orderBuyId].totalValue += val;
        matchedByOrderId[tx.orderBuyId].lastMatchPrice = prc;
      }

      if (tx.orderSellId) {
        if (!matchedByOrderId[tx.orderSellId]) {
          matchedByOrderId[tx.orderSellId] = { matchedLot: 0, totalValue: 0, lastMatchPrice: prc };
        }
        matchedByOrderId[tx.orderSellId].matchedLot += lot;
        matchedByOrderId[tx.orderSellId].totalValue += val;
        matchedByOrderId[tx.orderSellId].lastMatchPrice = prc;
      }
    }

    // 4. Susun laporan hasil 3 saham untuk setiap responden yang memasang order
    const userIdsWithOrders = Array.from(new Set(allRoundOrders.map(o => o.userId)));
    const byUser: Record<number, BatchStockMatchSummary[]> = {};

    for (const uid of userIdsWithOrders) {
      byUser[uid] = orderedStocks.map(stock => {
        const uOrder = userOrderByStock[`${uid}:${stock.id}`];
        const basePrice = activeOpeningPrices[stock.id] || Number(stock.basePrice);
        if (!uOrder) {
          return {
            stockId: stock.id,
            stockCode: stock.kodeSaham,
            stockName: stock.namaSaham,
            basePrice,
            userOrder: null,
            status: "NO_ORDER",
            matchedLot: 0,
            unmatchedLot: 0,
            matchPrice: null,
            totalValue: 0,
          };
        }

        const matchInfo = matchedByOrderId[uOrder.orderId];
        const matchedLot = matchInfo ? matchInfo.matchedLot : 0;
        const unmatchedLot = Math.max(0, uOrder.initialLot - matchedLot);
        const totalValue = matchInfo ? matchInfo.totalValue : 0;
        const matchPrice = matchInfo ? matchInfo.lastMatchPrice : null;

        let status: "MATCH" | "PARTIAL_MATCH" | "NO_MATCH" = "NO_MATCH";
        if (matchedLot >= uOrder.initialLot && uOrder.initialLot > 0) {
          status = "MATCH";
        } else if (matchedLot > 0) {
          status = "PARTIAL_MATCH";
        }

        return {
          stockId: stock.id,
          stockCode: stock.kodeSaham,
          stockName: stock.namaSaham,
          basePrice,
          userOrder: {
            tipe: uOrder.tipe,
            label: uOrder.tipe === "BID" ? "BELI" : "JUAL",
            harga: uOrder.harga,
            initialLot: uOrder.initialLot,
          },
          status,
          matchedLot,
          unmatchedLot,
          matchPrice,
          totalValue,
        };
      });
    }

    // 5. Kirim event hasil batch matching ke semua klien untuk ditampilkan dalam modal
    io.emit("round-batch-results", {
      roundId,
      periodNumber,
      periodLabel,
      sessionNumber,
      sessionLabel,
      roundNumber,
      stocks: orderedStocks.map(s => ({
        stockId: s.id,
        stockCode: s.kodeSaham,
        stockName: s.namaSaham,
        basePrice: activeOpeningPrices[s.id] || Number(s.basePrice),
      })),
      byUser,
    });

    console.log(`[BatchMatcher] Round ${roundId} (${periodLabel} - ${sessionLabel} - R${roundNumber}) batch matching done: ${executedTxs.length} trades.`);
  } catch (err) {
    console.error(`[BatchMatcher] Error executing batch matching for round ${roundId}:`, err);
  }
}

function emitOrderBookUpdate(rawStockId: number) {
  const stockId = Number(rawStockId);
  const book = activeOrderBooks[stockId];
  if (!book) return;
  const bids = [...book.bids].sort((a, b) => b.harga - a.harga);
  const asks = [...book.asks].sort((a, b) => a.harga - b.harga);
  const payload = {
    stockId,
    bids: bids.map(o => ({ id: o.id, harga: Number(o.harga), jumlah: Number(o.jumlah), userId: o.userId })),
    asks: asks.map(o => ({ id: o.id, harga: Number(o.harga), jumlah: Number(o.jumlah), userId: o.userId })),
  };
  io.emit("order-book-update", payload);
  io.emit("orderbook-snapshot", payload);
}

function emitBalanceUpdateDirect(userId: number, newBalance: number) {
  io.to(`user:${userId}`).emit("balance-update", { userId, balance: newBalance });
}

async function emitPortfolioUpdate(userId: number, stockId: number) {
  const query = await db.select().from(portfolios)
      .where(and(eq(portfolios.userId, userId), eq(portfolios.stockId, stockId)))
      .limit(1);
  const p = query[0];
  io.to(`user:${userId}`).emit("portfolio-update", { userId, stockId, jumlahLot: p ? p.jumlahLot : 0 });
}

const userNameCache: Record<number, string> = {};

async function getUserDisplayName(userId: number): Promise<string> {
  if (userNameCache[userId]) return userNameCache[userId];
  try {
    const [u] = await db.select({ id: users.id, nama: users.nama }).from(users).where(eq(users.id, userId)).limit(1);
    if (u && u.nama) {
      userNameCache[userId] = u.nama;
      return u.nama;
    }
  } catch (err) {
    console.error("[UserCache] Error loading user name:", err);
  }
  return `User #${userId}`;
}

async function executeTrade(
  stockId: number, bidOrder: OrderType, askOrder: OrderType,
  price: number, roundId: number,
) {
  const quantity = Math.min(bidOrder.jumlah, askOrder.jumlah);
  if (quantity <= 0) return;

  const book = activeOrderBooks[stockId];
  if (book) {
    bidOrder.jumlah -= quantity;
    askOrder.jumlah -= quantity;
    if (bidOrder.jumlah <= 0) { const i = book.bids.findIndex(o => o.id === bidOrder.id); if (i !== -1) book.bids.splice(i, 1); }
    if (askOrder.jumlah <= 0) { const i = book.asks.findIndex(o => o.id === askOrder.id); if (i !== -1) book.asks.splice(i, 1); }
  }

  const total = price * quantity * 100;
  const subSession = currentPhase === "TRADING" ? 2 : 1;

  try {
    let newBidBalance = 0;
    let newAskBalance = 0;
    let insertedTxId: number | null = null;
    let insertedCreatedAt: Date | null = null;

    await db.transaction(async (tx) => {
      const [updatedBid] = await tx.update(users).set({ saldo: sql`saldo - ${total}` }).where(eq(users.id, bidOrder.userId)).returning({ saldo: users.saldo });
      const [updatedAsk] = await tx.update(users).set({ saldo: sql`saldo + ${total}` }).where(eq(users.id, askOrder.userId)).returning({ saldo: users.saldo });
      
      newBidBalance = Number(updatedBid?.saldo || 0);
      newAskBalance = Number(updatedAsk?.saldo || 0);

      const [bp] = await tx.select().from(portfolios)
        .where(and(eq(portfolios.userId, bidOrder.userId), eq(portfolios.stockId, stockId)))
        .limit(1);
      if (bp) {
        const newLots = bp.jumlahLot + quantity;
        const newAvg = Math.round(((Number(bp.averagePrice) * bp.jumlahLot) + (price * quantity)) / newLots);
        await tx.update(portfolios).set({ jumlahLot: newLots, averagePrice: String(newAvg) }).where(eq(portfolios.id, bp.id));
      } else {
        await tx.insert(portfolios).values({ userId: bidOrder.userId, stockId, jumlahLot: quantity, averagePrice: String(price) });
      }

      const [sp] = await tx.select().from(portfolios)
        .where(and(eq(portfolios.userId, askOrder.userId), eq(portfolios.stockId, stockId)))
        .limit(1);
      if (sp) {
        const newLots = sp.jumlahLot - quantity;
        await tx.update(portfolios).set({ jumlahLot: newLots }).where(eq(portfolios.id, sp.id));
      }

      await tx.update(orderBook)
        .set({ jumlah: bidOrder.jumlah, status: bidOrder.jumlah <= 0 ? "completed" : "open" })
        .where(eq(orderBook.id, bidOrder.id));
      await tx.update(orderBook)
        .set({ jumlah: askOrder.jumlah, status: askOrder.jumlah <= 0 ? "completed" : "open" })
        .where(eq(orderBook.id, askOrder.id));

      const [inserted] = await tx.insert(transactionsHistory).values({
        orderBuyId: bidOrder.id, orderSellId: askOrder.id,
        stockId, roundId, subSession,
        harga: String(price), jumlah: quantity, total: String(total),
        activeIntervention: currentIntervention,
      }).returning({ id: transactionsHistory.id, createdAt: transactionsHistory.createdAt });

      if (inserted) {
        insertedTxId = inserted.id;
        insertedCreatedAt = inserted.createdAt;
      }
    });

    const [buyerName, sellerName] = await Promise.all([
      getUserDisplayName(bidOrder.userId),
      getUserDisplayName(askOrder.userId),
    ]);

    const stockInfo = activeStocks.find(s => s.id === stockId);
    const createdAtIso = insertedCreatedAt ? new Date(insertedCreatedAt).toISOString() : new Date().toISOString();
    const timeFormatted = new Date(createdAtIso).toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
      timeZone: "Asia/Jakarta",
    }).replace(/:/g, ".") + " WIB";

    io.emit("trade-executed", {
      id: insertedTxId ?? Date.now(),
      stockId,
      price,
      harga: price,
      quantity,
      jumlah: quantity,
      total,
      stockCode: stockInfo?.kodeSaham ?? `#${stockId}`,
      stock: stockInfo?.kodeSaham ?? `#${stockId}`,
      namaSaham: stockInfo?.namaSaham,
      buyerId: bidOrder.userId,
      sellerId: askOrder.userId,
      buyer: buyerName,
      seller: sellerName,
      activeIntervention: currentIntervention,
      intervention: currentIntervention,
      roundId,
      subSession,
      timestamp: createdAtIso,
      createdAt: createdAtIso,
      time: timeFormatted,
    });

    emitBalanceUpdateDirect(bidOrder.userId, newBidBalance);
    emitBalanceUpdateDirect(askOrder.userId, newAskBalance);
    
    await emitPortfolioUpdate(bidOrder.userId, stockId);
    await emitPortfolioUpdate(askOrder.userId, stockId);
    
    if (activePeriod) await saveLastTradedPrice(stockId, price, activePeriod);

  } catch (err) {
    console.error("[MatchingEngine] Trade execution error:", err);
  }
}

// ============================================================
// OPENING PRICES
// ============================================================

async function calculatePredictionAccuracies(roundId: number, stockRows: StockRow[]) {
  for (const stock of stockRows) {
    const finalPrice = lastTradedPrices[stock.id] || activeOpeningPrices[stock.id] || Number(stock.basePrice);
    if (!finalPrice || finalPrice <= 0) continue;
    const preds = await db.select().from(predictions)
      .where(and(eq(predictions.roundId, roundId), eq(predictions.stockId, stock.id)));
    for (const pred of preds) {
      const accuracy = Math.max(0, 1 - Math.abs(Number(pred.tebakanHarga) - finalPrice) / finalPrice);
      await db.update(predictions).set({ accuracyScore: String(accuracy.toFixed(4)) }).where(eq(predictions.id, pred.id));
    }
  }
}

// ============================================================
// STATE MACHINE — CORE
// ============================================================

async function runRound(
  periodConfig: PeriodDef, sessionIdx: number, roundIdx: number,
  initialPhase: PhaseType | null = null, initialTimeLeft: number | null = null
) {
  const session = periodConfig.sessions[sessionIdx];
  const roundDef = session.rounds[roundIdx];
  const periodNumber = periodConfig.periodNumber;

  const rows = await db.select({
    id: stocks.id, kodeSaham: stocks.kodeSaham, namaSaham: stocks.namaSaham,
    basePrice: stocks.basePrice, priceT2: stocks.priceT2, priceT3: stocks.priceT3, isTrial: stocks.isTrial,
  })
    .from(stocks).where(inArray(stocks.kodeSaham, roundDef.stockCodes));
    
  let orderedStocks = roundDef.stockCodes
    .map(code => rows.find(s => s.kodeSaham === code))
    .filter(Boolean) as StockRow[];

  // Override basePrice with last traded price if in the SAME period
  orderedStocks = orderedStocks.map(s => {
    const lastPrice = lastTradedPrices[s.id];
    const lastPeriod = lastTradedPeriodForStock[s.id];
    if (lastPrice && lastPeriod === periodNumber) {
      return { ...s, basePrice: String(lastPrice) };
    }
    return s;
  });

  if (orderedStocks.length === 0) {
    console.error(`[Scheduler] Stocks not found: ${roundDef.stockCodes.join(", ")} — skipping`);
    return;
  }

  const initialOpeningPrices: Record<number, number> = {};
  orderedStocks.forEach(s => {
    initialOpeningPrices[s.id] = Number(s.basePrice);
  });
  activeOpeningPrices = initialOpeningPrices;

  if (initialPhase === null) {
    const [roundRow] = await db.insert(rounds).values({
      period: periodNumber,
      sessionGroup: session.sessionNumber,
      roundIndex: roundIdx,
      status: "active",
      subSessionStatus: "TRADING",
      activeSubSession: 1,
      activeIntervention: session.intervention,
      openingPrices: JSON.parse(JSON.stringify(initialOpeningPrices)),
      startTime: new Date(),
    }).returning();
    
    activeRoundDbId = roundRow.id;
    activeStocks = orderedStocks;
    activeOrderBooks = Object.fromEntries(orderedStocks.map(s => [s.id, { bids: [], asks: [] }]));
    activePredictions = Object.fromEntries(orderedStocks.map(s => [s.id, []]));
    currentIntervention = session.intervention;

    for (let i = 0; i < orderedStocks.length; i++) {
      await db.insert(roundStocks).values({ roundId: roundRow.id, stockId: orderedStocks[i].id, slot: i + 1 });
    }
    await seedInitialPortfolios();
  } else {
    activeStocks = orderedStocks;
    currentIntervention = session.intervention;
  }

  const roundLabel = `P${periodNumber}-S${session.sessionNumber}-R${roundIdx + 1}`;
  console.log(`[Scheduler] ${roundLabel}: ${orderedStocks.map(s => s.kodeSaham).join(", ")}`);

  if (periodNumber >= 1) {
    await captureConnectedCycleParticipants();
    await flushCycleParticipantsToDb();
  }

  io.emit("round-started", {
    roundNumber: roundIdx + 1,
    roundDbId: activeRoundDbId ?? undefined,
    period: periodNumber,
    periodLabel: periodConfig.label,
    sessionNumber: session.sessionNumber,
    sessionLabel: session.label,
    stocks: orderedStocks.map(s => ({
      id: s.id,
      kodeSaham: s.kodeSaham,
      namaSaham: s.namaSaham,
      basePrice: Number(s.basePrice),
      priceT1: Number(s.basePrice),
      priceT2: s.priceT2 ? Number(s.priceT2) : Number(s.basePrice),
      priceT3: s.priceT3 ? Number(s.priceT3) : Number(s.basePrice),
      isTrial: Boolean(s.isTrial),
    })),
  });

  io.emit("opening-prices-calculated", {
    prices: orderedStocks.map(s => ({ stockId: s.id, kode: s.kodeSaham, price: activeOpeningPrices[s.id] })),
  });

  // LANGSUNG MASUK KE FASE TRADING (PRA-PEMBUKAAN DIHAPUSKAN)
  currentPhase = "TRADING";

  io.emit("sub-session-started", {
    roundNumber: roundIdx + 1,
    sessionNumber: 1,
    phase: "TRADING",
    duration: initialTimeLeft !== null ? initialTimeLeft : DURATIONS.TRADING,
    intervention: session.intervention,
    label: "Perdagangan",
  });

  if (session.intervention !== "NONE") {
    const DUMMY_GOOD_NEWS = [
      "Laporan kuartal terakhir menunjukkan peningkatan laba perusahaan secara signifikan melebihi ekspektasi pasar.",
      "Pemerintah baru saja mengumumkan insentif pajak baru untuk sektor industri ini, mendorong sentimen positif.",
      "Perusahaan berhasil menandatangani kontrak eksklusif bernilai tinggi dengan mitra internasional.",
      "Analyst terkemuka menaikkan target harga saham karena kinerja penjualan yang sangat memuaskan bulan ini.",
      "Inovasi produk terbaru yang diluncurkan mendapatkan respons sangat antusias dari konsumen global."
    ];
    
    const DUMMY_BAD_NEWS = [
      "Terjadi masalah operasional internal, memicu kepanikan pasar dan aksi jual massal.",
      "Kenaikan suku bunga acuan secara mendadak membuat biaya operasional perusahaan diprediksi membengkak.",
      "Laporan terbaru menunjukkan penurunan penjualan secara beruntun akibat turunnya daya beli masyarakat.",
      "Regulasi ketat dari pemerintah terkait pembatasan industri berdampak langsung pada proyeksi pendapatan.",
      "Terjadi kelangkaan bahan baku utama di pasar global yang mengancam kelancaran rantai pasok perusahaan."
    ];

    let dummyText = `Intervensi ${session.intervention} aktif.`;
    if (session.intervention === "BERITA_BAIK") {
      dummyText = orderedStocks.map(stock => {
        const news = DUMMY_GOOD_NEWS[Math.floor(Math.random() * DUMMY_GOOD_NEWS.length)];
        return `[ ${stock.kodeSaham} ] ${news}`;
      }).join("   ✦   ");
    }
    if (session.intervention === "BERITA_BURUK") {
      dummyText = orderedStocks.map(stock => {
        const news = DUMMY_BAD_NEWS[Math.floor(Math.random() * DUMMY_BAD_NEWS.length)];
        return `[ ${stock.kodeSaham} ] ${news}`;
      }).join("   ✦   ");
    }

    const cached = interventionCache[session.intervention];
    const cachedContent = cached?.content?.trim() ?? "";
    const isRealNews = cachedContent.length > 20 && cachedContent !== session.intervention;
    const finalContent = isRealNews ? cachedContent : dummyText;
      
    const cachedTitle = cached?.title?.trim() ?? "";
    const isRealTitle = cachedTitle.length > 0 && cachedTitle !== session.intervention;
    const finalTitle = isRealTitle ? cachedTitle : getInterventionLabel(session.intervention);

    currentInterventionTitle = finalTitle;
    currentInterventionContent = finalContent;

    io.emit("intervention-triggered", {
      type: session.intervention,
      title: finalTitle,
      content: finalContent,
      roundNumber: roundIdx + 1,
    });
  }

  // Selama sesi berjalan (120 detik), order hanya dikumpulkan (tidak langsung di-match).
  await runCountdown(initialTimeLeft !== null ? initialTimeLeft : DURATIONS.TRADING);
  stopMatchingEngine();

  if (periodAborted) { await cleanupActiveRound(); return; }

  // Eksekusi Batch Matching di akhir sesi (ketika waktu 2 menit habis) dengan antrean FIFO
  await executeBatchMatchingForRound(
    activeRoundDbId!,
    orderedStocks,
    periodNumber,
    session.sessionNumber,
    roundIdx + 1,
    periodConfig.label,
    session.label
  );

  // Hitung akurasi harga tebak/prediksi terhadap harga transaksi terakhir (atau harga acuan)
  await calculatePredictionAccuracies(activeRoundDbId!, orderedStocks);

  await db.update(rounds)
    .set({ status: "closed", subSessionStatus: "CLOSED", endTime: new Date() })
    .where(eq(rounds.id, activeRoundDbId!));
  await db.update(orderBook)
    .set({ status: "cancelled" })
    .where(and(eq(orderBook.roundId, activeRoundDbId!), eq(orderBook.status, "open")));

  io.emit("sub-session-ended", { roundNumber: roundIdx + 1, sessionNumber: 1, phase: "TRADING" });
  io.emit("intervention-ended", { roundNumber: roundIdx + 1 });
  io.emit("round-ended", {
    roundNumber: roundIdx + 1, periodNumber,
    sessionNumber: session.sessionNumber,
    openingPrices: activeOpeningPrices,
  });

  if (periodNumber >= 1) {
    await captureConnectedCycleParticipants();
    await flushCycleParticipantsToDb();
  }

  activeRoundDbId = null; activeStocks = []; activeOrderBooks = {}; currentIntervention = "NONE";
  console.log(`[Scheduler] ${roundLabel} DONE`);
}

async function startSingleSession(
  periodNumber: 0 | 1 | 2 | 3,
  sessionIdx: number,
  startFromRoundIdx = 0,
  initialPhase: PhaseType | null = null,
  initialTimeLeft: number | null = null
) {
  if (activePeriod !== null && (activePeriod !== periodNumber || activeSessionIdx !== sessionIdx)) {
    io.emit("admin-error", { message: `Sesi lain masih berjalan. Hentikan dahulu sebelum memulai sesi baru.` });
    return;
  }

  // Jika memulai Periode 1 Sesi 1 untuk pertama kali setelah Sesi Uji Coba, reset saldo & portofolio responden ke kondisi awal
  if (
    periodNumber === 1 &&
    sessionIdx === 0 &&
    startFromRoundIdx === 0 &&
    initialPhase === null &&
    (completedSessions[1]?.length ?? 0) === 0
  ) {
    await resetAllBalancesAndPortfolios();
  }

  // Pastikan evaluasi selalu TERKUNCI setiap kali sesi trading berjalan atau dimulai ulang
  const isFreshCycleStart =
    (periodNumber === 1 && sessionIdx === 0 && startFromRoundIdx === 0 && initialPhase === null) ||
    (periodNumber >= 1 && evaluationUnlocked);

  if (isFreshCycleStart) {
    await resetCycleTracking(new Date().toISOString());
  } else if (periodNumber >= 1 && !evaluationCycleStartedAt) {
    evaluationCycleStartedAt = new Date().toISOString();
    await upsertExperimentalConfig(
      "evaluation_cycle_started_at",
      "Waktu Mulai Siklus Trading Saat Ini",
      evaluationCycleStartedAt
    );
  }
  await setEvaluationUnlocked(false);

  const periodConfig = getPeriodConfig(periodNumber);
  activePeriod = periodNumber;
  activeSessionIdx = sessionIdx;
  periodAborted = false;
  currentPhase = initialPhase !== null ? initialPhase : "IDLE";

  if (periodNumber >= 1) {
    await captureConnectedCycleParticipants();
    await flushCycleParticipantsToDb();
  }

  try {
    console.log(`[Scheduler] ===== PERIOD ${periodNumber} SESSION ${sessionIdx} STARTED =====`);
    await setPeriodState(periodNumber, "running");
    io.emit("period-started", {
      periodNumber, label: periodConfig.label,
      totalSessions: periodConfig.sessions.length,
    });

    const session = periodConfig.sessions[sessionIdx];

    currentPhase = "IDLE";
    io.emit("session-group-started", {
      periodNumber, sessionNumber: session.sessionNumber, sessionIdx: sessionIdx,
      label: session.label, intervention: session.intervention,
      hasTrading: session.hasTrading, totalRounds: session.rounds.length,
    });

    for (let ri = startFromRoundIdx; ri < session.rounds.length; ri++) {
      if (periodAborted) break;
      activeRoundIdx = ri;

      const isFirstRecoveredRound = (ri === startFromRoundIdx && initialPhase !== null);
      const passPhase = isFirstRecoveredRound ? initialPhase : null;
      const passTime = isFirstRecoveredRound ? initialTimeLeft : null;
      
      await runRound(periodConfig, sessionIdx, ri, passPhase, passTime);
    }
  } catch (err) {
    console.error(`[Scheduler] Kritis: Error pada Period ${periodNumber} Sesi ${sessionIdx}:`, err);
    io.emit("admin-error", { message: `Terjadi error kritis pada Periode ${periodNumber} Sesi ${sessionIdx}. Server menghentikan sesi secara otomatis.` });
  } finally {
    const wasAborted = periodAborted;
    activePeriod = null;
    activeSessionIdx = null;
    activeRoundIdx = null;
    currentPhase = "IDLE";
    currentIntervention = "NONE";
    currentTimeLeft = 0;
    isPaused = false;
    activeRoundDbId = null;
    activeStocks = [];
    activeOrderBooks = {};
    activePredictions = {};
    activeOpeningPrices = {};

    if (!wasAborted) {
      console.log(`[Scheduler] ===== PERIOD ${periodNumber} SESSION ${sessionIdx} COMPLETE =====`);
      if (periodNumber >= 1) {
        await captureConnectedCycleParticipants();
        await flushCycleParticipantsToDb();
      }
      await addCompletedSession(periodNumber, sessionIdx);
      await setPeriodState(periodNumber, "idle");

      // Commit evaluation_unlocked BEFORE emitting any completion socket event to avoid race condition
      let unlockedAt: string | undefined;
      if (periodNumber === 3 && sessionIdx === 3) {
        unlockedAt = new Date().toISOString();
        await setEvaluationUnlocked(true, unlockedAt);
        console.log(`[Scheduler] SIMULATION FULLY FINISHED! Evaluation unlocked at ${unlockedAt} — emitting simulation-finished...`);
      }

      io.emit("session-completed", { periodNumber, sessionIdx });
      io.emit("period-ended", { periodNumber });
      if (periodNumber === 3 && sessionIdx === 3) {
        io.emit("simulation-finished", { periodNumber: 3, sessionNumber: 4, unlockedAt });
      }
    } else {
      console.log(`[Scheduler] ===== PERIOD ${periodNumber} SESSION ${sessionIdx} ABORTED =====`);
      await cleanupActiveRound();
      await setPeriodState(periodNumber, "idle");
      io.emit("period-aborted", { periodNumber });
    }

    emitTimerTick();
    broadcastSchedulerState();
  }
}

// ============================================================
// SOCKET.IO CONNECTION HANDLER
// ============================================================
app.prepare().then(async () => {
  const httpServer = createServer(handler);
  io = new Server(httpServer, {
    cors: {
      origin: dev ? "http://localhost:3000" : "*",
      methods: ["GET", "POST"],
    },
  });

  async function recoverActiveSession() {
    try {
      const [activeRound] = await db.select().from(rounds).where(eq(rounds.status, "active")).orderBy(desc(rounds.startTime)).limit(1);
      if (!activeRound) return;

      const periodNumber = activeRound.period as 0 | 1 | 2 | 3;
      const periodState = periodStates[periodNumber];
      if (periodState !== "running") {
        await db.update(rounds)
          .set({ status: "closed", subSessionStatus: "CLOSED", endTime: new Date() })
          .where(eq(rounds.id, activeRound.id));
        await db.update(orderBook)
          .set({ status: "cancelled" })
          .where(and(eq(orderBook.roundId, activeRound.id), eq(orderBook.status, "open")));
        return;
      }

      const pc = getPeriodConfig(periodNumber);
      const sessionIdx = pc.sessions.findIndex(s => s.sessionNumber === activeRound.sessionGroup);
      const roundIdx = activeRound.roundIndex;
      const phase: PhaseType = "TRADING";

      activeRoundDbId = activeRound.id;

      const rs = await db.select().from(roundStocks).where(eq(roundStocks.roundId, activeRoundDbId));
      const sRows = await db.select().from(stocks).where(inArray(stocks.id, rs.map(r => r.stockId)));
      activeStocks = rs.map(r => sRows.find(s => s.id === r.stockId)).filter(Boolean) as StockRow[];

      activeOrderBooks = Object.fromEntries(activeStocks.map(s => [s.id, { bids: [], asks: [] }]));
      const openOrders = await db.select().from(orderBook).where(and(eq(orderBook.roundId, activeRoundDbId), eq(orderBook.status, "open")));
      for (const order of openOrders) {
        if (activeOrderBooks[order.stockId]) {
          const formatted: OrderType = { id: order.id, userId: order.userId, stockId: order.stockId, tipe: order.tipe as "BID" | "ASK", harga: Number(order.harga), jumlah: order.jumlah };
          if (order.tipe === "BID" || order.tipe === "buy") activeOrderBooks[order.stockId].bids.push(formatted);
          else activeOrderBooks[order.stockId].asks.push(formatted);
        }
      }

      activePredictions = Object.fromEntries(activeStocks.map(s => [s.id, []]));
      const preds = await db.select().from(predictions).where(eq(predictions.roundId, activeRoundDbId));
      for (const pred of preds) {
        if (activePredictions[pred.stockId]) {
          activePredictions[pred.stockId].push({ userId: pred.userId, predictedPrice: Number(pred.tebakanHarga) });
        }
      }
      
      activeOpeningPrices = Object.fromEntries(activeStocks.map(s => [s.id, Number(s.basePrice)]));

      isPaused = true;
      const timeLeft = DURATIONS.TRADING;

      startSingleSession(periodNumber, sessionIdx, roundIdx, phase, timeLeft).catch(err => {
        console.error("[Scheduler] Error resuming session:", err);
      });
    } catch (err) {
      console.error("[Scheduler] Error recovering session:", err);
    }
  }

  await ensureStocksSchemaAndSync();
  await loadInterventionCache();
  await loadPeriodStates();
  await loadLastTradedPrices();
  await seedInitialPortfolios();
  console.log(`[Server] periodStates:`, periodStates);
  console.log("[Scheduler] State machine ready — PERIOD_MATRIX loaded");
  await recoverActiveSession();

  io.on("connection", (socket) => {
    console.log("[Socket] Connected:", socket.id);

    // ── Inline auth helper ────────────────────────────────────
    function isAdmin() { return socket.data.userRole === "admin"; }

    // ── Authentication ────────────────────────────────────────
    socket.on("authenticate", async (data: { nama?: string; password?: string; userId?: number }) => {
      const { nama, password, userId } = data;
      try {
        let user: { id: number; nama: string; role: string; saldo: string } | undefined;
        if (userId) {
          const [r] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
          user = r;
        } else if (nama && password) {
          const [r] = await db.select().from(users).where(eq(users.nama, nama)).limit(1);
          if (r?.password && await bcrypt.compare(password, r.password)) user = r;
        }
        if (!user) { socket.emit("auth-error", { message: "Invalid credentials" }); return; }

        socket.data.userId = user.id;
        socket.data.userRole = user.role;
        socket.join(`user:${user.id}`);
        if (activePeriod !== null && activePeriod >= 1 && user.role === "responden") {
          recordCycleParticipant(user.id);
          await flushCycleParticipantsToDb();
        }
        socket.emit("auth-success", { user: { id: user.id, nama: user.nama, role: user.role, saldo: Number(user.saldo) } });
        socket.emit("period-state-changed", periodStates);
        socket.emit("completed-sessions-changed", completedSessions);

        // Sync current experiment state to newly connected client
        if (activePeriod !== null) {
          const pc = getPeriodConfig(activePeriod);
          socket.emit("period-started", { periodNumber: activePeriod, label: pc.label, totalSessions: pc.sessions.length });

          if (activeSessionIdx !== null) {
            const session = pc.sessions[activeSessionIdx];
            socket.emit("session-group-started", {
              periodNumber: activePeriod,
              sessionNumber: session.sessionNumber,
              sessionIdx: activeSessionIdx,
              label: session.label,
              intervention: session.intervention,
              hasTrading: session.hasTrading,
              totalRounds: session.rounds.length,
            });

            if (activeRoundDbId !== null && activeStocks.length > 0) {
              socket.join(`session:${activeRoundDbId}`);
              socket.emit("round-started", {
                roundNumber: (activeRoundIdx ?? 0) + 1,
                period: activePeriod,
                periodLabel: pc.label,
                sessionNumber: session.sessionNumber,
                sessionLabel: session.label,
                stocks: activeStocks.map(s => ({
                  id: s.id,
                  kodeSaham: s.kodeSaham,
                  namaSaham: s.namaSaham,
                  basePrice: Number(s.basePrice),
                  priceT1: Number(s.basePrice),
                  priceT2: s.priceT2 ? Number(s.priceT2) : Number(s.basePrice),
                  priceT3: s.priceT3 ? Number(s.priceT3) : Number(s.basePrice),
                  isTrial: Boolean(s.isTrial),
                })),
              });
              socket.emit("sub-session-started", {
                roundNumber: (activeRoundIdx ?? 0) + 1,
                sessionNumber: currentPhase === "PRE_MARKET" ? 1 : 2,
                phase: currentPhase,
                duration: currentTimeLeft,
                intervention: currentPhase === "PRE_MARKET" ? currentIntervention : "NONE",
                label: currentPhase === "PRE_MARKET" ? "Pra-Perdagangan" : "Perdagangan",
              });
              if (Object.keys(activeOpeningPrices).length > 0) {
                socket.emit("opening-prices-calculated", {
                  prices: activeStocks.map(s => ({ stockId: s.id, kode: s.kodeSaham, price: activeOpeningPrices[s.id] })),
                });
              }
              if (currentPhase === "TRADING") {
                // Send current order books
                for (const s of activeStocks) {
                  const book = activeOrderBooks[s.id];
                  if (book) {
                    const bids = [...book.bids].sort((a, b) => b.harga - a.harga).slice(0, 10);
                    const asks = [...book.asks].sort((a, b) => a.harga - b.harga).slice(0, 10);
                    socket.emit("order-book-update", {
                      stockId: s.id,
                      bids: bids.map(o => ({ id: o.id, harga: o.harga, jumlah: o.jumlah, userId: o.userId })),
                      asks: asks.map(o => ({ id: o.id, harga: o.harga, jumlah: o.jumlah, userId: o.userId })),
                    });
                  }
                }
              }
              if (currentIntervention !== "NONE") {
                const title = currentInterventionTitle || (interventionCache[currentIntervention]?.title) || getInterventionLabel(currentIntervention);
                const content = currentInterventionContent || (interventionCache[currentIntervention]?.content) || "";
                socket.emit("intervention-triggered", { type: currentIntervention, title, content });
              }
            } else if (currentPhase === "COOLDOWN") {
              socket.emit("cooldown-started", { duration: currentTimeLeft, reason: "unknown", periodNumber: activePeriod });
            }
          }
          socket.emit("timer-tick", {
            phase: currentPhase, timeLeft: currentTimeLeft, periodNumber: activePeriod,
            sessionGroup: activeSessionIdx !== null ? pc.sessions[activeSessionIdx].sessionNumber : null,
            roundIndex: activeRoundIdx,
          });
        }
        socket.emit("intervention-cache-loaded", interventionCache);
      } catch (err) {
        console.error("[Socket] Auth error:", err);
        socket.emit("auth-error", { message: "Authentication failed" });
      }
    });

    // ── Admin: Start Single Session ───────────────────────────
    socket.on("admin-start-session", async (data: { periodNumber: number; sessionIndex: number; userId?: number }) => {
      // Inline auth fallback
      if (!isAdmin() && data.userId) {
        const [u] = await db.select().from(users).where(eq(users.id, data.userId)).limit(1);
        if (u?.role === "admin") { socket.data.userId = u.id; socket.data.userRole = u.role; }
      }
      if (!isAdmin()) { socket.emit("admin-error", { message: "Unauthorized" }); return; }

      const { periodNumber, sessionIndex } = data;
      if (periodNumber < 0 || periodNumber > 3) {
        socket.emit("admin-error", { message: "Periode harus 0 (Uji Coba), 1, 2, atau 3" }); return;
      }
      console.log(`[Admin] Period ${periodNumber} Session ${sessionIndex} started by admin ${socket.data.userId}`);
      // Run async — do not await (allows socket to respond immediately)
      startSingleSession(periodNumber as 0 | 1 | 2 | 3, sessionIndex).catch(err => {
        console.error("[Admin] startSingleSession error:", err);
        io.emit("admin-error", { message: `Error: ${err.message}` });
      });
    });

    // ── Admin: Pause ──────────────────────────────────────────
    // ── Admin: Pause ──────────────────────────────────────────
    socket.on("admin-pause", async (data?: { userId?: number }) => {
      if (!isAdmin() && data?.userId) {
        const [u] = await db.select().from(users).where(eq(users.id, data.userId)).limit(1);
        if (u?.role === "admin") { socket.data.userId = u.id; socket.data.userRole = u.role; }
      }
      if (!isAdmin()) { socket.emit("admin-error", { message: "Unauthorized" }); return; }
      
      // Update state & emit instantly so UI doesn't delay
      isPaused = true;
      emitTimerTick();
      io.emit("experiment-paused", { timeLeft: currentTimeLeft, phase: currentPhase });
      console.log("[Scheduler] PAUSED");
      
      // Save state to DB asynchronously
      if (activePeriod !== null) await setPeriodState(activePeriod, "paused");
    });

    // ── Admin: Resume ─────────────────────────────────────────
    socket.on("admin-resume", async (data?: { userId?: number }) => {
      if (!isAdmin() && data?.userId) {
        const [u] = await db.select().from(users).where(eq(users.id, data.userId)).limit(1);
        if (u?.role === "admin") { socket.data.userId = u.id; socket.data.userRole = u.role; }
      }
      if (!isAdmin()) { socket.emit("admin-error", { message: "Unauthorized" }); return; }
      
      // Update state & emit instantly so UI doesn't delay
      isPaused = false;
      emitTimerTick();
      io.emit("experiment-resumed", { phase: currentPhase, timeLeft: currentTimeLeft });
      console.log("[Scheduler] RESUMED");
      
      // Save state to DB asynchronously
      if (activePeriod !== null) await setPeriodState(activePeriod, "running");
    });

    // ── Admin: Skip Phase Timer ───────────────────────────────
    socket.on("admin-skip-phase", async (data?: { userId?: number }) => {
      if (!isAdmin() && data?.userId) {
        const [u] = await db.select().from(users).where(eq(users.id, data.userId)).limit(1);
        if (u?.role === "admin") { socket.data.userId = u.id; socket.data.userRole = u.role; }
      }
      if (!isAdmin()) { socket.emit("admin-error", { message: "Unauthorized" }); return; }
      currentTimeLeft = 0;
      if (currentTimerInterval) { clearInterval(currentTimerInterval); currentTimerInterval = null; }
      if (resolveCountdown) {
        const res = resolveCountdown;
        resolveCountdown = null;
        res();
      }
      console.log(`[Scheduler] Phase timer skipped by admin ${socket.data.userId || ""}`);
    });

    // ── Admin: Stop Period ────────────────────────────────────
    socket.on("admin-stop-period", async (data?: { userId?: number }) => {
      if (!isAdmin() && data?.userId) {
        const [u] = await db.select().from(users).where(eq(users.id, data.userId)).limit(1);
        if (u?.role === "admin") { socket.data.userId = u.id; socket.data.userRole = u.role; }
      }
      if (!isAdmin()) { socket.emit("admin-error", { message: "Unauthorized" }); return; }
      periodAborted = true;
      isPaused = false;
      if (currentTimerInterval) { clearInterval(currentTimerInterval); currentTimerInterval = null; }
      if (resolveCountdown) { resolveCountdown(); resolveCountdown = null; }
      stopMatchingEngine();
      console.log("[Scheduler] Period ABORTED by admin");
    });

    // ── Admin: Reset Experiment (3 Levels) ─────────────────────
    socket.on("admin-reset-experiment", async (data?: {
      mode?: "state" | "session" | "full";
      confirmToken?: string;
      periodNumber?: 0 | 1 | 2 | 3;
    }) => {
      if (!isAdmin()) return;
      const mode = data?.mode || "state";
      let backupResult: BackupResult | null = null;

      if (mode === "full" && data?.confirmToken !== "RESET") {
        socket.emit("admin-error", { message: "Token konfirmasi reset penuh tidak valid. Ketik RESET." });
        return;
      }

      // Stop ongoing timer & matching engine in memory
      periodAborted = true;
      isPaused = false;
      if (currentTimerInterval) { clearInterval(currentTimerInterval); currentTimerInterval = null; }
      if (resolveCountdown) { resolveCountdown(); resolveCountdown = null; }
      stopMatchingEngine();

      // Jika Reset Penuh (Level 3): Lakukan Auto-Backup TERLEBIH DAHULU sebelum mengubah status ronde atau menghapus data apapun
      if (mode === "full") {
        console.log("[Scheduler] Full Data Wipe RESET initiated by admin — capturing exact state backup...");
        try {
          backupResult = await createFullBackup("hard-reset-prevention");
          console.log(`[Backup] Automated full ZIP backup created: ${backupResult.zipFilename}`);
        } catch (backupErr) {
          console.error("[Backup] Warning: Gagal membuat auto-backup:", backupErr);
        }
      }

      // Safely abort any active or pending round in database before resetting state
      const roundToAbort = activeRoundDbId;
      if (roundToAbort) {
        await db.update(rounds)
          .set({ status: "aborted", subSessionStatus: "ABORTED", endTime: new Date() })
          .where(eq(rounds.id, roundToAbort));
      }
      await db.update(rounds)
        .set({ status: "aborted", subSessionStatus: "ABORTED", endTime: new Date() })
        .where(inArray(rounds.status, ["pending", "active"]));

      activePeriod = null; activeSessionIdx = null; activeRoundIdx = null;
      currentPhase = "IDLE"; currentIntervention = "NONE";
      currentTimeLeft = 0;
      activeRoundDbId = null; activeStocks = []; activeOrderBooks = {};
      activePredictions = {}; activeOpeningPrices = {};
      // Clear carry-over prices
      lastTradedPrices = {};
      lastTradedPeriodForStock = {};
      await db.delete(experimentalConfig).where(sql`key LIKE 'last_price_%'`);

      if (mode === "full") {
        // Delete all experiment transactional & round data
        await db.delete(transactionsHistory);
        await db.delete(orderBook);
        await db.delete(predictions);
        await db.delete(roundStocks);
        await db.delete(rounds);

        // Delete all questionnaire, biodata, profile, and evaluation data (mulai murni dari nol)
        await db.delete(simulationEvaluations);
        await db.delete(respondentProfiles);
        await db.delete(questionnaireResponses);
        await db.delete(respondentBiodata);
        // Reset respondent balances & portfolios (10 lots per stock)
        await db.update(users).set({ saldo: "100000000.00" }).where(eq(users.role, "responden"));
        await db.execute(sql`
          UPDATE portfolios 
          SET jumlah_lot = 10, average_price = stocks.base_price 
          FROM stocks, users
          WHERE portfolios.stock_id = stocks.id 
            AND portfolios.user_id = users.id 
            AND users.role = 'responden'
        `);

        // Reset state & completed sessions + lock evaluation BEFORE emitting force-questionnaire
        completedSessions = { 0: [], 1: [], 2: [], 3: [] };
        for (let i = 0; i <= 3; i++) {
          await db.update(experimentalConfig)
            .set({ content: "[]", updatedAt: new Date() })
            .where(eq(experimentalConfig.key, `period_${i}_completed_sessions`));
          await setPeriodState(i, "idle");
        }
        await setEvaluationUnlocked(false);
        await resetCycleTracking(null);

        // Notify respondents of balance & portfolio reset
        const allRespondents = await db.select().from(users).where(eq(users.role, "responden"));
        const allStocks = await db.select().from(stocks);
        for (const resp of allRespondents) {
          io.to(`user:${resp.id}`).emit("balance-update", { userId: resp.id, balance: 100_000_000 });
          for (const stock of allStocks) {
            io.to(`user:${resp.id}`).emit("portfolio-update", { userId: resp.id, stockId: stock.id, jumlahLot: 10 });
          }
          io.to(`user:${resp.id}`).emit("force-questionnaire", { reason: "hard-reset-full-wipe" });
        }
      } else if (mode === "session") {
        const pn = data?.periodNumber;
        if (pn !== undefined) {
          // Reset only specified period
          completedSessions[pn] = [];
          await db.update(experimentalConfig)
            .set({ content: "[]", updatedAt: new Date() })
            .where(eq(experimentalConfig.key, `period_${pn}_completed_sessions`));
          await setPeriodState(pn, "idle");

          const pRounds = await db.select({ id: rounds.id }).from(rounds).where(eq(rounds.period, pn));
          const roundIds = pRounds.map(r => r.id);
          if (roundIds.length > 0) {
            await db.update(orderBook).set({ status: "cancelled" }).where(and(inArray(orderBook.roundId, roundIds), eq(orderBook.status, "open")));
            await db.update(rounds).set({ status: "aborted" }).where(and(inArray(rounds.id, roundIds), inArray(rounds.status, ["pending", "active"])));
          }
          if (pn === 0 && (completedSessions[1]?.length ?? 0) === 0) {
            await resetAllBalancesAndPortfolios();
          }
          if (pn >= 1) {
            await setEvaluationUnlocked(false);
          }
          if (pn === 1 && (completedSessions[2]?.length ?? 0) === 0 && (completedSessions[3]?.length ?? 0) === 0) {
            await resetCycleTracking(null);
          }
        } else {
          // Reset all periods & cancel all open orders
          completedSessions = { 0: [], 1: [], 2: [], 3: [] };
          for (let i = 0; i <= 3; i++) {
            await db.update(experimentalConfig)
              .set({ content: "[]", updatedAt: new Date() })
              .where(eq(experimentalConfig.key, `period_${i}_completed_sessions`));
            await setPeriodState(i, "idle");
          }
          await db.update(orderBook).set({ status: "cancelled" }).where(eq(orderBook.status, "open"));
          await db.update(rounds).set({ status: "aborted" }).where(inArray(rounds.status, ["pending", "active"]));
          await setEvaluationUnlocked(false);
          await resetCycleTracking(null);
        }
      } else {
        // Mode "state" (Level 1: State Only)
        completedSessions = { 0: [], 1: [], 2: [], 3: [] };
        for (let i = 0; i <= 3; i++) {
          await db.update(experimentalConfig)
            .set({ content: "[]", updatedAt: new Date() })
            .where(eq(experimentalConfig.key, `period_${i}_completed_sessions`));
          await setPeriodState(i, "idle");
        }
        await setEvaluationUnlocked(false);
        await resetCycleTracking(null);
      }

      io.emit("completed-sessions-changed", completedSessions);
      io.emit("period-state-changed", periodStates);
      io.emit("experiment-reset", {
        mode,
        periodNumber: data?.periodNumber,
        backupFilename: backupResult?.zipFilename,
      });
      emitTimerTick();
      broadcastSchedulerState();
      console.log(`[Scheduler] Experiment RESET (mode: ${mode}) completed by admin`);
    });

    // ── Admin: Reset Single Period ───────────────────────────
    socket.on("admin-reset-period", async (data: { periodNumber: 0 | 1 | 2 | 3 }) => {
      if (!isAdmin()) return;
      const pn = data.periodNumber;
      if (activePeriod === pn) {
        socket.emit("admin-error", { message: `Periode ${pn} sedang berjalan. Hentikan periode terlebih dahulu.` });
        return;
      }
      completedSessions[pn] = [];
      await db.update(experimentalConfig)
        .set({ content: "[]", updatedAt: new Date() })
        .where(eq(experimentalConfig.key, `period_${pn}_completed_sessions`));
      await setPeriodState(pn, "idle");

      const pRounds = await db.select({ id: rounds.id }).from(rounds).where(eq(rounds.period, pn));
      const roundIds = pRounds.map(r => r.id);
      if (roundIds.length > 0) {
        await db.update(orderBook).set({ status: "cancelled" }).where(and(inArray(orderBook.roundId, roundIds), eq(orderBook.status, "open")));
        await db.update(rounds).set({ status: "aborted" }).where(and(inArray(rounds.id, roundIds), inArray(rounds.status, ["pending", "active"])));
      }

      if (pn === 0 && (completedSessions[1]?.length ?? 0) === 0) {
        await resetAllBalancesAndPortfolios();
      }
      if (pn >= 1) {
        await setEvaluationUnlocked(false);
      }
      if (pn === 1 && (completedSessions[2]?.length ?? 0) === 0 && (completedSessions[3]?.length ?? 0) === 0) {
        await resetCycleTracking(null);
      }

      io.emit("completed-sessions-changed", completedSessions);
      io.emit("period-state-changed", periodStates);
      io.emit("experiment-reset", { mode: "session", periodNumber: pn });
      emitTimerTick();
      broadcastSchedulerState();
      console.log(`[Scheduler] Period ${pn} reset by admin`);
    });

    // Legacy aliases
    socket.on("admin-stop-experiment", async () => {
      socket.emit("admin-stop-period", {});
      if (!isAdmin()) return;
      periodAborted = true;
      isPaused = false;
      if (currentTimerInterval) { clearInterval(currentTimerInterval); currentTimerInterval = null; }
      if (resolveCountdown) { resolveCountdown(); resolveCountdown = null; }
    });

    // ── Admin: Reload Intervention Cache ─────────────────────
    socket.on("reload-intervention-cache", async () => {
      if (!isAdmin()) return;
      await loadInterventionCache();
      io.emit("intervention-cache-loaded", interventionCache);
      console.log("[Scheduler] Intervention cache reloaded");
    });

    // ── Admin: Force Intervention ────────────────────────────
    socket.on("admin-force-intervention", async (data: { type: InterventionType }) => {
      if (!isAdmin()) return;
      const content = interventionCache[data.type] || { title: getInterventionLabel(data.type), content: "" };
      currentIntervention = data.type;
      io.emit("intervention-triggered", { type: data.type, title: content.title, content: content.content });
    });

    // ── Get Scheduler State ──────────────────────────────────
    socket.on("get-scheduler-state", async () => {
      socket.emit("scheduler-state", getSchedulerStatePayload());
    });

    // ── Get User Predictions ─────────────────────────────────
    socket.on("get-user-predictions", async (data: { userId: number }) => {
      if (!activeRoundDbId) return;
      try {
        const userPreds = await db.select().from(predictions).where(
          and(eq(predictions.userId, data.userId), eq(predictions.roundId, activeRoundDbId))
        );
        const predMap: Record<number, number> = {};
        const ordersMap: Record<number, { tipe: "BID" | "ASK"; harga: number; jumlah: number; status: string }> = {};

        userPreds.forEach(p => {
          predMap[p.stockId] = Number(p.tebakanHarga);
          ordersMap[p.stockId] = {
            tipe: (p.tipe === "JUAL" ? "ASK" : "BID"),
            harga: Number(p.tebakanHarga),
            jumlah: p.jumlahLot || 1,
            status: "submitted",
          };
        });

        const userOrders = await db.select().from(orderBook).where(
          and(eq(orderBook.userId, data.userId), eq(orderBook.roundId, activeRoundDbId))
        );
        userOrders.forEach(o => {
          ordersMap[o.stockId] = {
            tipe: o.tipe as "BID" | "ASK",
            harga: Number(o.harga),
            jumlah: o.jumlah,
            status: o.status,
          };
          predMap[o.stockId] = Number(o.harga);
        });

        socket.emit("user-predictions-loaded", { predictions: predMap, orders: ordersMap });
      } catch (err) {
        console.error("[Scheduler] Error loading user predictions:", err);
      }
    });

    // ── Submit Prediction (Fallback Alias) ───────────────────
    socket.on("submit-prediction", async (data: { stockId: number; predictedPrice: number; userId: number; tipe?: "BID" | "ASK"; jumlah?: number }) => {
      const { stockId, predictedPrice, userId, tipe = "BID", jumlah = 1 } = data;
      if (!activeRoundDbId || currentPhase !== "TRADING") {
        socket.emit("prediction-error", { message: "Sesi perdagangan tidak aktif atau telah berakhir" });
        return;
      }
      const stock = activeStocks.find(s => s.id === stockId);
      if (!stock) { socket.emit("prediction-error", { message: "Saham tidak valid" }); return; }

      const refPrice = activeOpeningPrices[stockId] || Number(stock.basePrice);

      // ── Validasi Fraksi Harga ─────────────────────────────
      if (!isValidTickSize(predictedPrice, refPrice)) {
        const tick = getTickSize(predictedPrice);
        socket.emit("prediction-error", { message: `Harga order harus kelipatan Rp ${tick}. Contoh: Rp ${Math.round(predictedPrice / tick) * tick}` });
        return;
      }

      // ── Validasi Auto Rejection vs refPrice ──────────────
      const { upper, lower } = getAutoRejectionLimits(refPrice);
      if (predictedPrice > upper || predictedPrice < lower) {
        socket.emit("prediction-error", { message: `Harga order di luar batas Auto-Rejection. Rentang valid: Rp ${lower.toLocaleString("id-ID")} – Rp ${upper.toLocaleString("id-ID")}` });
        return;
      }

      if (!activePredictions[stockId]) activePredictions[stockId] = [];
      const existingIdx = activePredictions[stockId].findIndex(p => p.userId === userId);
      if (existingIdx !== -1) {
        activePredictions[stockId][existingIdx].predictedPrice = predictedPrice;
      } else {
        activePredictions[stockId].push({ userId, predictedPrice });
      }

      const tipeLabel = tipe === "ASK" || (tipe as any) === "JUAL" ? "JUAL" : "BELI";

      // Upsert: update jika sudah ada, insert jika belum
      const existingDb = await db.select().from(predictions).where(
        and(
          eq(predictions.userId, userId),
          eq(predictions.stockId, stockId),
          eq(predictions.roundId, activeRoundDbId)
        )
      ).limit(1);

      if (existingDb.length > 0) {
        await db.update(predictions).set({
          tebakanHarga: String(predictedPrice),
          tipe: tipeLabel,
          jumlahLot: jumlah,
          createdAt: new Date(),
        }).where(eq(predictions.id, existingDb[0].id));
      } else {
        await db.insert(predictions).values({
          userId,
          stockId,
          roundId: activeRoundDbId,
          tebakanHarga: String(predictedPrice),
          tipe: tipeLabel,
          jumlahLot: jumlah,
        });
      }

      recordCycleParticipant(userId);
      socket.emit("prediction-saved", { stockId, predictedPrice, count: activePredictions[stockId].length });
    });

    // ── Place Order (1 Transaksi per Saham per User: Jual atau Beli) ─────────
    socket.on("place-order", async (data: { stockId: number; tipe: "BID" | "ASK"; harga: number; jumlah: number; userId: number }) => {
      const { stockId, tipe, harga, jumlah, userId } = data;

      if (harga <= 0 || jumlah <= 0) {
        socket.emit("order-error", { message: "Harga dan jumlah lot harus lebih dari nol" });
        return;
      }
      if (!Number.isInteger(jumlah) || jumlah > 10000) {
        socket.emit("order-error", { message: "Jumlah lot tidak valid (harus bilangan bulat, maks 10.000 lot)" });
        return;
      }

      if (!activeRoundDbId || currentPhase !== "TRADING") {
        socket.emit("order-error", { message: "Sesi perdagangan tidak aktif atau telah berakhir" });
        return;
      }
      
      const stock = activeStocks.find(s => s.id === stockId);
      if (!stock) { socket.emit("order-error", { message: "Saham tidak valid untuk ronde ini" }); return; }

      // ── ATURAN 2: Setiap user hanya bisa melakukan Jual atau Beli 1 kali tiap saham yang tersedia ──
      const existingUserOrder = await db.select().from(orderBook).where(
        and(
          eq(orderBook.userId, userId),
          eq(orderBook.roundId, activeRoundDbId),
          eq(orderBook.stockId, stockId)
        )
      ).limit(1);

      if (existingUserOrder.length > 0) {
        const prevTipe = existingUserOrder[0].tipe === "BID" ? "Beli" : "Jual";
        socket.emit("order-error", {
          message: `Anda sudah melakukan transaksi (${prevTipe}) untuk saham ${stock.kodeSaham}. Sesuai aturan, Anda hanya bisa memilih Jual atau Beli satu kali per saham.`
        });
        return;
      }

      const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      if (!user) { socket.emit("order-error", { message: "User tidak ditemukan" }); return; }

      recordCycleParticipant(userId);

      const totalCost = harga * jumlah * 100;
      const saldo = Number(user.saldo) || 0;

      if (tipe === "BID") {
        const openBids = await db.select().from(orderBook)
          .where(and(eq(orderBook.userId, userId), eq(orderBook.roundId, activeRoundDbId), eq(orderBook.status, "open"), eq(orderBook.tipe, "BID")));
        const locked = openBids.reduce((s, o) => s + Number(o.harga) * o.jumlah * 100, 0);
        if (saldo - locked < totalCost) {
          socket.emit("order-error", { message: `Saldo kas tidak mencukupi. Tersedia: Rp ${(saldo - locked).toLocaleString("id-ID")}, dibutuhkan: Rp ${totalCost.toLocaleString("id-ID")}` });
          return;
        }
      }

      if (tipe === "ASK") {
        const [portfolio] = await db.select().from(portfolios)
          .where(and(eq(portfolios.userId, userId), eq(portfolios.stockId, stockId))).limit(1);
        const owned = portfolio ? portfolio.jumlahLot : 0;
        const openAsks = await db.select().from(orderBook)
          .where(and(eq(orderBook.userId, userId), eq(orderBook.roundId, activeRoundDbId), eq(orderBook.stockId, stockId), eq(orderBook.status, "open"), eq(orderBook.tipe, "ASK")));
        const lockedLots = openAsks.reduce((s, o) => s + o.jumlah, 0);
        if (owned - lockedLots < jumlah) {
          socket.emit("order-error", { message: `Jumlah lot tidak mencukupi. Tersedia: ${owned - lockedLots} lot, dibutuhkan: ${jumlah} lot` });
          return;
        }
      }

      const refPrice = activeOpeningPrices[stockId] || Number(stock.basePrice);

      // ── Validasi Fraksi Harga ─────────────────────────────
      if (!isValidTickSize(harga, refPrice)) {
        const tick = getTickSize(harga);
        const nearest = Math.round(harga / tick) * tick;
        socket.emit("order-error", { message: `Harga tidak valid. Harga harus kelipatan Rp ${tick}. Contoh harga valid: Rp ${nearest.toLocaleString("id-ID")}` });
        return;
      }

      // ── Validasi Auto Rejection vs Base / Reference Price ──
      const { upper, lower } = getAutoRejectionLimits(refPrice);
      if (harga > upper || harga < lower) {
        socket.emit("order-error", { message: `Harga di luar batas Auto Rejection. Rentang valid: Rp ${lower.toLocaleString("id-ID")} – Rp ${upper.toLocaleString("id-ID")}` });
        return;
      }

      // ── ATURAN 3, 4, 5: Rekam ke predictions (harga tebak & lot tercatat) & orderBook ──
      const tipeLabel = tipe === "BID" ? "BELI" : "JUAL";
      
      const existingPred = await db.select().from(predictions).where(
        and(
          eq(predictions.userId, userId),
          eq(predictions.stockId, stockId),
          eq(predictions.roundId, activeRoundDbId)
        )
      ).limit(1);

      if (existingPred.length > 0) {
        await db.update(predictions).set({
          tebakanHarga: String(harga),
          tipe: tipeLabel,
          jumlahLot: jumlah,
          createdAt: new Date(),
        }).where(eq(predictions.id, existingPred[0].id));
      } else {
        await db.insert(predictions).values({
          userId,
          stockId,
          roundId: activeRoundDbId,
          tebakanHarga: String(harga),
          tipe: tipeLabel,
          jumlahLot: jumlah,
        });
      }

      if (!activePredictions[stockId]) activePredictions[stockId] = [];
      const predIndex = activePredictions[stockId].findIndex(p => p.userId === userId);
      if (predIndex !== -1) {
        activePredictions[stockId][predIndex].predictedPrice = harga;
      } else {
        activePredictions[stockId].push({ userId, predictedPrice: harga });
      }

      // Simpan ke orderBook
      const [order] = await db.insert(orderBook).values({
        userId,
        stockId,
        roundId: activeRoundDbId,
        subSession: 1,
        tipe,
        harga: String(harga),
        jumlah,
        status: "open",
        activeIntervention: currentIntervention,
      }).returning();

      const orderObj: OrderType = { id: order.id, userId, stockId, tipe, harga, jumlah };
      if (!activeOrderBooks[stockId]) activeOrderBooks[stockId] = { bids: [], asks: [] };
      if (tipe === "BID") activeOrderBooks[stockId].bids.push(orderObj);
      else activeOrderBooks[stockId].asks.push(orderObj);

      socket.emit("order-placed", {
        orderId: order.id,
        stockId,
        tipe,
        harga,
        jumlah,
        message: `Order ${tipe === "BID" ? "Beli" : "Jual"} ${stock.kodeSaham} (${jumlah} lot @ Rp ${harga.toLocaleString("id-ID")}) berhasil tercatat dalam antrean dan akan dieksekusi di akhir sesi!`,
      });

      emitOrderBookUpdate(stockId);
    });

    // ── Cancel Order ──────────────────────────────────────────
    socket.on("cancel-order", async (data: { orderId: number; userId: number }) => {
      const { orderId, userId } = data;
      const [order] = await db.select().from(orderBook)
        .where(and(eq(orderBook.id, orderId), eq(orderBook.userId, userId))).limit(1);
      if (!order || order.status !== "open") {
        socket.emit("order-error", { message: "Order tidak ditemukan atau sudah ditutup" }); return;
      }
      await db.update(orderBook).set({ status: "cancelled" }).where(eq(orderBook.id, orderId));
      const book = activeOrderBooks[order.stockId];
      if (book) {
        if (order.tipe === "BID") { const i = book.bids.findIndex(o => o.id === orderId); if (i !== -1) book.bids.splice(i, 1); }
        else { const i = book.asks.findIndex(o => o.id === orderId); if (i !== -1) book.asks.splice(i, 1); }
        emitOrderBookUpdate(order.stockId);
      }
      socket.emit("order-cancelled", { orderId });
    });

    // ── Get Orderbook ─────────────────────────────────────────
    socket.on("get-orderbook", async (data: { stockId: number }) => {
      const stockId = Number(data.stockId);
      let book = activeOrderBooks[stockId];
      if ((!book || (book.bids.length === 0 && book.asks.length === 0)) && activeRoundDbId && currentPhase === "TRADING") {
        try {
          const openOrders = await db.select().from(orderBook).where(
            and(eq(orderBook.stockId, stockId), eq(orderBook.roundId, activeRoundDbId), eq(orderBook.status, "open"))
          );
          if (openOrders.length > 0) {
            if (!activeOrderBooks[stockId]) activeOrderBooks[stockId] = { bids: [], asks: [] };
            activeOrderBooks[stockId].bids = openOrders
              .filter(o => o.tipe === "BID" || o.tipe === "buy")
              .map(o => ({ id: o.id, userId: o.userId, stockId: o.stockId, tipe: "BID", harga: Number(o.harga), jumlah: o.jumlah }));
            activeOrderBooks[stockId].asks = openOrders
              .filter(o => o.tipe === "ASK" || o.tipe === "sell")
              .map(o => ({ id: o.id, userId: o.userId, stockId: o.stockId, tipe: "ASK", harga: Number(o.harga), jumlah: o.jumlah }));
            book = activeOrderBooks[stockId];
          }
        } catch (err) {
          console.error("[OrderBook] Error fetching open orders from DB:", err);
        }
      }
      const safeBook = book || { bids: [], asks: [] };
      const bids = [...safeBook.bids].sort((a, b) => b.harga - a.harga);
      const asks = [...safeBook.asks].sort((a, b) => a.harga - b.harga);
      const payload = {
        stockId,
        bids: bids.map(o => ({ id: o.id, harga: Number(o.harga), jumlah: Number(o.jumlah), userId: o.userId })),
        asks: asks.map(o => ({ id: o.id, harga: Number(o.harga), jumlah: Number(o.jumlah), userId: o.userId })),
      };
      socket.emit("order-book-update", payload);
      socket.emit("orderbook-snapshot", payload);
    });

    // ── Get Portfolio ─────────────────────────────────────────
    socket.on("get-portfolio", async (data: { userId: number }) => {
      let portfolio = await db.select({
        stockId: portfolios.stockId, kode: stocks.kodeSaham,
        nama: stocks.namaSaham, jumlahLot: portfolios.jumlahLot,
        avgPrice: portfolios.averagePrice,
        basePrice: stocks.basePrice,
        isTrial: stocks.isTrial,
      }).from(portfolios).innerJoin(stocks, eq(portfolios.stockId, stocks.id))
        .where(eq(portfolios.userId, data.userId))
        .orderBy(stocks.id);
      // Auto-heal: jika responden belum memiliki portofolio, seed otomatis
      if (portfolio.length === 0) {
        const [u] = await db.select().from(users).where(eq(users.id, data.userId)).limit(1);
        if (u && u.role === "responden") {
          const allStocks = await db.select().from(stocks);
          if (allStocks.length > 0) {
            const initialPortfolios = allStocks.map(stock => ({
              userId: u.id,
              stockId: stock.id,
              jumlahLot: 10,
              averagePrice: String(stock.basePrice),
            }));
            await db.insert(portfolios).values(initialPortfolios).onConflictDoNothing();

            portfolio = await db.select({
              stockId: portfolios.stockId, kode: stocks.kodeSaham,
              nama: stocks.namaSaham, jumlahLot: portfolios.jumlahLot,
              avgPrice: portfolios.averagePrice,
              basePrice: stocks.basePrice,
              isTrial: stocks.isTrial,
            }).from(portfolios).innerJoin(stocks, eq(portfolios.stockId, stocks.id))
              .where(eq(portfolios.userId, data.userId))
              .orderBy(stocks.id);
          }
        }
      }

      const payload = {
        portfolio: portfolio.map(p => {
          const currentP = lastTradedPrices[p.stockId] || Number(p.basePrice) || 0;
          return {
            stockId: p.stockId,
            stockCode: p.kode,
            namaSaham: p.nama,
            jumlahLot: p.jumlahLot,
            avgPrice: Number(p.avgPrice),
            basePrice: Number(p.basePrice),
            isTrial: Boolean(p.isTrial),
            currentPrice: currentP,
            currentValue: currentP * p.jumlahLot * 100,
          };
        }),
      };
      socket.emit("portfolio-data", payload);
      socket.emit("portfolio-initial", payload);
    });

    // ── Get Stock Portfolio ───────────────────────────────────
    socket.on("get-stock-portfolio", async (data: { userId: number; stockId: number }) => {
      await emitPortfolioUpdate(data.userId, data.stockId);
    });

    // ── Get User Session History ──────────────────────────────
    socket.on("get-session-history", async (data: { userId: number }) => {
      const { userId } = data;
      if (!activeRoundDbId) { socket.emit("session-history-data", []); return; }
      
      try {
        const history = await db.execute(sql`
          SELECT 
            t.created_at as time,
            s.kode_saham as stock,
            t.harga as price,
            t.jumlah as quantity,
            ob.user_id as buyer_id,
            os.user_id as seller_id
          FROM transactions_history t
          JOIN stocks s ON t.stock_id = s.id
          JOIN order_book ob ON t.order_buy_id = ob.id
          JOIN order_book os ON t.order_sell_id = os.id
          WHERE t.round_id = ${activeRoundDbId}
            AND (ob.user_id = ${userId} OR os.user_id = ${userId})
          ORDER BY t.created_at DESC
        `);

        const rows = (history as any).rows || [];
        const formatted = rows.map((row: any) => {
          let tipe = "BID";
          if (row.buyer_id === userId && row.seller_id === userId) tipe = "SELF";
          else if (row.buyer_id === userId) tipe = "BID";
          else tipe = "ASK";
          
          return {
            time: new Date(row.time).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
            stock: row.stock,
            tipe,
            harga: Number(row.price),
            jumlah: row.quantity
          };
        });
        socket.emit("session-history-data", formatted);
      } catch (err) {
        console.error("Error fetching session history:", err);
        socket.emit("session-history-data", []);
      }
    });

    // ── Get Trade History ─────────────────────────────────────
    socket.on("get-trade-history", async (data: { stockId: number }) => {
      const { stockId } = data;
      if (!activeRoundDbId) { socket.emit("trade-history", { stockId, trades: [] }); return; }
      try {
        const trades = await db.select({ id: transactionsHistory.id, harga: transactionsHistory.harga, jumlah: transactionsHistory.jumlah, createdAt: transactionsHistory.createdAt })
          .from(transactionsHistory)
          .where(and(eq(transactionsHistory.stockId, stockId), eq(transactionsHistory.roundId, activeRoundDbId)))
          .orderBy(transactionsHistory.createdAt);
        socket.emit("trade-history", {
          stockId,
          trades: trades.map(t => ({
            time: new Date(t.createdAt).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
            price: Number(t.harga), quantity: t.jumlah,
          })),
          openingPrice: activeOpeningPrices[stockId] ?? null,
        });
      } catch (err) {
        socket.emit("trade-history", { stockId, trades: [] });
      }
    });

    // ── Join Round Room ───────────────────────────────────────
    socket.on("join-round", (roundNumber: number) => {
      if (activeRoundDbId) socket.join(`session:${activeRoundDbId}`);
    });

    // ── Disconnect ────────────────────────────────────────────
    socket.on("disconnect", () => {
      console.log("[Socket] Disconnected:", socket.id);
    });
  });

  httpServer.listen(port, () => {
    console.log(`> Ready on http://${hostname}:${port}`);
    console.log("[Scheduler] Experimental State Machine v2 — 3 Periods loaded");
    PERIOD_MATRIX.forEach(p => {
      console.log(`  Period ${p.periodNumber}: ${p.sessions.length} session(s), ${p.sessions.reduce((acc, s) => acc + s.rounds.length, 0)} total rounds`);
    });
  });
});
