"use client";

import { Suspense, useState, useEffect, useRef, useCallback, memo } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/lib/auth-context";
import { getSocket } from "@/lib/socket";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  TrendingUp, TrendingDown, Timer, ArrowDownToLine, ArrowUpFromLine,
  DollarSign, ArrowLeft, Building2, Zap, AlertTriangle, TrendingDown as TrendingDownIcon,
  CheckCircle2, Edit3, SkipForward, Sparkles, X, ChevronRight, ChevronLeft, Info, ShieldCheck,
  PauseCircle, Minus, Plus, Activity,
} from "lucide-react";
import { toast } from "sonner";
import { InterventionType, SubSessionPhase, getPhaseLabel } from "@/lib/experimental-matrix";
import { PriceInput, TickSizeBadge } from "@/components/ui/price-input";
import { getAutoRejectionLimits, isValidTickSize, getTickSize, snapToTickSize, calculateQuickPrice } from "@/lib/market-rules";
import RunningText from "@/components/trading/RunningText";

type Stock = {
  id: number;
  kodeSaham: string;
  namaSaham: string;
  basePrice: number | string;
  priceT1?: number;
  priceT2?: number;
  priceT3?: number;
  isTrial?: boolean;
};
type Order = { id: number; userId: number; harga: number; jumlah: number };
type PricePoint = { time: string; price: number };

type RoundStockOutcome = {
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

type RoundBatchResultState = {
  roundId: number;
  periodNumber: number;
  periodLabel: string;
  sessionNumber: number;
  sessionLabel: string;
  roundNumber: number;
  outcomes: RoundStockOutcome[];
};

const stockMeta: Record<string, { sektor: string; deskripsi: string }> = {
  BBCA: { sektor: "Perbankan", deskripsi: "Bank swasta terbesar di Indonesia dengan fundamental kuat dan jaringan luas." },
  BBRI: { sektor: "Perbankan", deskripsi: "Bank pelat merah terbesar, fokus utama pada segmen UMKM." },
  BMRI: { sektor: "Perbankan", deskripsi: "Bank BUMN dengan jangkauan korporasi dan ritel nasional." },
  BBNI: { sektor: "Perbankan", deskripsi: "Bank BUMN tertua dengan layanan wholesale dan ritel." },
  BRIS: { sektor: "Perbankan", deskripsi: "Bank syariah terbesar di Indonesia dengan pertumbuhan pesat." },
  UNVR: { sektor: "Consumer Goods", deskripsi: "Produsen produk kebutuhan sehari-hari yang melekat di masyarakat." },
  ICBP: { sektor: "Consumer Goods", deskripsi: "Induk usaha makanan dan minuman olahan bermerek terkemuka." },
  INDF: { sektor: "Consumer Goods", deskripsi: "Konglomerasi pangan terintegrasi dari hulu ke hilir." },
  KLBF: { sektor: "Farmasi", deskripsi: "Produsen obat-obatan, suplemen, dan produk kesehatan terbesar." },
  MYOR: { sektor: "Consumer Goods", deskripsi: "Produsen biskuit, permen, kopi, dan makanan ringan." },
  TLKM: { sektor: "Telekomunikasi", deskripsi: "Operator telekomunikasi dan infrastruktur digital terbesar." },
  EXCL: { sektor: "Telekomunikasi", deskripsi: "Operator seluler dengan fokus layanan data broadband." },
  ISAT: { sektor: "Telekomunikasi", deskripsi: "Operator telekomunikasi digital terintegrasi." },
  JSMR: { sektor: "Infrastruktur", deskripsi: "Pengelola dan operator jalan tol terpanjang di Indonesia." },
  ADRO: { sektor: "Energi", deskripsi: "Perusahaan tambang batu bara dan energi terkemuka." },
  PTBA: { sektor: "Energi", deskripsi: "BUMN tambang batu bara dengan produksi skala besar." },
  ITMG: { sektor: "Energi", deskripsi: "Produsen dan eksportir batu bara termal global." },
  ANTM: { sektor: "Pertambangan", deskripsi: "BUMN pertambangan multikomoditas (nikel, emas, bauksit)." },
  MDKA: { sektor: "Pertambangan", deskripsi: "Perusahaan tambang emas dan mineral tembaga." },
  PGAS: { sektor: "Energi", deskripsi: "BUMN distribusi dan transmisi gas bumi nasional." },
  MEDC: { sektor: "Energi", deskripsi: "Perusahaan minyak dan gas bumi terintegrasi." },
  ASII: { sektor: "Otomotif", deskripsi: "Konglomerasi otomotif, alat berat, dan jasa keuangan." },
  UNTR: { sektor: "Otomotif", deskripsi: "Distributor alat berat dan kontraktor pertambangan." },
  CTRA: { sektor: "Properti", deskripsi: "Pengembang properti residensial dan komersial." },
  PWON: { sektor: "Properti", deskripsi: "Pengembang kawasan terpadu dan pusat perbelanjaan." },
  BSDE: { sektor: "Properti", deskripsi: "Pengembang kawasan kota mandiri berskala besar." },
  SMGR: { sektor: "Infrastruktur", deskripsi: "BUMN produsen semen terbesar di Indonesia." },
  INTP: { sektor: "Infrastruktur", deskripsi: "Produsen semen dengan kapasitas produksi nasional." },
  ACES: { sektor: "Ritel", deskripsi: "Peritel perlengkapan rumah, furnitur, dan gaya hidup." },
  MAPI: { sektor: "Ritel", deskripsi: "Peritel fashion dan gaya hidup dengan banyak merek global." },
  GOTO: { sektor: "Teknologi", deskripsi: "Platform digital dan ekosistem on-demand terbesar." },
  BIRD: { sektor: "Transportasi", deskripsi: "Perusahaan taksi dan mobilitas darat terkemuka." },
  ASSA: { sektor: "Transportasi", deskripsi: "Penyedia jasa logistik, rental, dan transportasi." },
  SIDO: { sektor: "Farmasi", deskripsi: "Produsen jamu dan obat tradisional modern." },
  KAEF: { sektor: "Farmasi", deskripsi: "BUMN farmasi dengan produk obat dan alat kesehatan." },
  SMBR: { sektor: "Infrastruktur", deskripsi: "Produsen semen untuk pasar regional Sumatra." },
};

const sektorWarna: Record<string, string> = {
  Perbankan: "bg-blue-100 dark:bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-200 dark:border-blue-500/20",
  "Consumer Goods": "bg-amber-100 dark:bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-500/20",
  Farmasi: "bg-violet-100 dark:bg-violet-500/10 text-violet-700 dark:text-violet-400 border-violet-200 dark:border-violet-500/20",
  Telekomunikasi: "bg-cyan-100 dark:bg-cyan-500/10 text-cyan-700 dark:text-cyan-400 border-cyan-200 dark:border-cyan-500/20",
  Infrastruktur: "bg-orange-100 dark:bg-orange-500/10 text-orange-700 dark:text-orange-400 border-orange-200 dark:border-orange-500/20",
  Energi: "bg-yellow-100 dark:bg-yellow-600/10 text-yellow-700 dark:text-yellow-500 border-yellow-200 dark:border-yellow-600/20",
  Pertambangan: "bg-stone-100 dark:bg-stone-500/10 text-stone-700 dark:text-stone-400 border-stone-200 dark:border-stone-500/20",
  Otomotif: "bg-red-100 dark:bg-red-500/10 text-red-700 dark:text-red-400 border-red-200 dark:border-red-500/20",
  Properti: "bg-teal-100 dark:bg-teal-500/10 text-teal-700 dark:text-teal-400 border-teal-200 dark:border-teal-500/20",
  Ritel: "bg-pink-100 dark:bg-pink-500/10 text-pink-700 dark:text-pink-400 border-pink-200 dark:border-pink-500/20",
  Teknologi: "bg-indigo-100 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 border-indigo-200 dark:border-indigo-500/20",
  Transportasi: "bg-sky-100 dark:bg-sky-500/10 text-sky-700 dark:text-sky-400 border-sky-200 dark:border-sky-500/20",
};

function getMeta(kode: string) {
  return stockMeta[kode] ?? { sektor: "Lainnya", deskripsi: "Saham perusahaan terkemuka di bidangnya." };
}

// Optimasi 7: React.memo mencegah render ulang setiap timer tick & dukungan mode kompak untuk single-screen
const PriceChart = memo(function PriceChart({ data, isUp, compact = false }: { data: PricePoint[]; isUp: boolean; compact?: boolean }) {
  const w = 600, h = compact ? 120 : 220;
  const pad = compact 
    ? { top: 8, right: 12, bottom: 16, left: 58 } 
    : { top: 16, right: 16, bottom: 28, left: 72 };

  let chartData = data;
  if (data.length === 1 && !isNaN(data[0].price)) {
    chartData = [
      { time: "Pra-Buka", price: data[0].price },
      { time: "Mulai Sesi", price: data[0].price }
    ];
  }

  if (chartData.length < 2 || chartData.some(d => isNaN(d.price))) {
    return <div className={cn("flex items-center justify-center text-muted-foreground text-xs", compact ? "h-20" : "h-56")}>Memuat data...</div>;
  }

  const prices = chartData.map(d => d.price);
  const dataMin = Math.min(...prices);
  const dataMax = Math.max(...prices);
  const min = Math.min(dataMin - 10, dataMin * 0.995);
  const max = Math.max(dataMax + 10, dataMax * 1.005);
  const range = max - min || 1;
  const xS = (i: number) => pad.left + (i / (chartData.length - 1)) * (w - pad.left - pad.right);
  const yS = (v: number) => pad.top + ((max - v) / range) * (h - pad.top - pad.bottom);
  const pathD = chartData.map((d, i) => `${i === 0 ? "M" : "L"} ${xS(i)} ${yS(d.price)}`).join(" ");
  const areaD = `${pathD} L ${xS(chartData.length - 1)} ${yS(min)} L ${xS(0)} ${yS(min)} Z`;
  const color = isUp ? "#10b981" : "#ef4444";
  
  const tickCount = compact ? 2 : 4;
  const yTicks: number[] = [];
  for (let i = 0; i <= tickCount; i++) yTicks.push(min + (range * i) / tickCount);
  
  const xInt = Math.max(1, Math.floor(chartData.length / (compact ? 4 : 6)));
  const xLab = chartData.filter((_, i) => i % xInt === 0 || i === chartData.length - 1);

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-full" preserveAspectRatio="xMidYMid meet">
      <defs><linearGradient id="cg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor={color} stopOpacity={0.25} />
        <stop offset="100%" stopColor={color} stopOpacity={0} />
      </linearGradient></defs>
      {yTicks.map((v, i) => (
        <g key={i}>
          <line x1={pad.left} y1={yS(v)} x2={w - pad.right} y2={yS(v)} stroke="#27272a" strokeWidth={1} />
          <text x={pad.left - 6} y={yS(v) + 3} textAnchor="end" fill="#71717a" fontSize={compact ? 8.5 : 10}>
            {v.toLocaleString("id-ID")}
          </text>
        </g>
      ))}
      <path d={areaD} fill="url(#cg)" style={{ transition: "all 0.5s ease-in-out" }} />
      <path d={pathD} fill="none" stroke={color} strokeWidth={compact ? 1.8 : 2} strokeLinecap="round" strokeLinejoin="round" style={{ transition: "all 0.5s ease-in-out" }} />
      {/* Live Pulsing Price Indicator Dot */}
      <g>
        <circle cx={xS(chartData.length - 1)} cy={yS(chartData[chartData.length - 1].price)} r={compact ? 3.5 : 4} fill={color} style={{ transition: "all 0.5s ease-in-out" }} />
        <circle cx={xS(chartData.length - 1)} cy={yS(chartData[chartData.length - 1].price)} r={compact ? 8 : 10} fill={color} opacity={0.4} className="animate-ping" style={{ transition: "all 0.5s ease-in-out" }} />
      </g>
      {xLab.map((d, i) => (
        <text key={i} x={xS(chartData.indexOf(d))} y={h - (compact ? 3 : 6)} textAnchor="middle" fill="#71717a" fontSize={compact ? 8.5 : 10}>
          {d.time}
        </text>
      ))}
    </svg>
  );
// Optimasi 7: penutup memo
});

function TradingPageFallback() {
  return (
    <div className="p-6 space-y-4">
      <Skeleton className="h-8 w-48 bg-muted" />
      <div className="flex gap-4"><Skeleton className="h-96 w-full bg-muted" /></div>
    </div>
  );
}

export default function TradingPageWrapper() {
  return (
    <Suspense fallback={<TradingPageFallback />}>
      <TradingPageContent />
    </Suspense>
  );
}

function TradingPageContent() {
  const { user, hydrated, balance: authBalance, updateBalance } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const stockParam = searchParams.get("stock");

  const [stocks, setStocks] = useState<Stock[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [stock, setStock] = useState<Stock | null>(null);
  const [loading, setLoading] = useState(false);
  const [sessionActive, setSessionActive] = useState(false);
  const [sessionStatus, setSessionStatus] = useState<string | null>(null);
  const [priceHistory, setPriceHistory] = useState<PricePoint[]>([]);
  const [currentPrice, setCurrentPrice] = useState(0);
  const [priceChange, setPriceChange] = useState(0);
  const [bids, setBids] = useState<Order[]>([]);
  const [asks, setAsks] = useState<Order[]>([]);
  const [orderType, setOrderType] = useState<"BID" | "ASK">("BID");
  const [orderPrice, setOrderPrice] = useState("0");
  const [orderLot, setOrderLot] = useState("");
  const [balance, setBalance] = useState<number>(() => {
    if (authBalance !== null) return authBalance;
    if (typeof window !== "undefined") {
      try {
        const stored = localStorage.getItem("user");
        const uid = stored ? JSON.parse(stored)?.id : null;
        if (uid) {
          const cached = sessionStorage.getItem(`simulasi_balance_${uid}`);
          if (cached) return Number(cached);
        }
      } catch {
        // ignore
      }
    }
    return 100_000_000;
  });

  useEffect(() => {
    if (authBalance !== null) {
      setBalance(authBalance);
    }
  }, [authBalance]);
  const [portfolio, setPortfolio] = useState<{ lot: number } | null>(null);
  const [sessionTimer, setSessionTimer] = useState(120);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Optimasi 4: Ref untuk client-side countdown agar tidak perlu server tick setiap detik
  const localTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isRunningRef = useRef(false);

  // Real-time portfolios map (stockId -> lot) and last prices (stockId -> lastPrice)
  const [portfoliosMap, setPortfoliosMap] = useState<Record<number, number>>({});
  const [basePricesMap, setBasePricesMap] = useState<Record<number, number>>({});
  const [trialStockIds, setTrialStockIds] = useState<Set<number>>(new Set());
  const [lastPrices, setLastPrices] = useState<Record<number, number>>({});

  // Initialize lastPrices when stocks list updates
  useEffect(() => {
    if (stocks.length > 0) {
      setLastPrices(prev => {
        const newPrices = { ...prev };
        stocks.forEach(s => {
          if (newPrices[s.id] === undefined) {
            newPrices[s.id] = Number(s.basePrice) || 1000;
          }
        });
        return newPrices;
      });
    }
  }, [stocks]);

  // New experimental state
  const [roundNumber, setRoundNumber] = useState<number | null>(null);
  const [period, setPeriod] = useState<number | null>(null);
  const [subSession, setSubSession] = useState<number | null>(null);
  const [phase, setPhase] = useState<SubSessionPhase>("IDLE");
  const [openingPrices, setOpeningPrices] = useState<Record<number, number>>({});
  const [activeIntervention, setActiveIntervention] = useState<InterventionType>("NONE");
  const [predictionInput, setPredictionInput] = useState<Record<number, string>>({});
  const [showPredictionUI, setShowPredictionUI] = useState(false);
  const [interventionContent, setInterventionContent] = useState<{ title: string; content: string } | null>(null);
  
  // Step-by-step prediction modal state
  const [userStockOrders, setUserStockOrders] = useState<Record<number, { tipe: "BID" | "ASK"; harga: number; jumlah: number; status?: string }>>({});
  const [predictionsSubmitted, setPredictionsSubmitted] = useState<Record<number, number>>({});
  const [ordersPlacedMap, setOrdersPlacedMap] = useState<Record<number, boolean>>({});
  const [orderBooksMap, setOrderBooksMap] = useState<Record<number, { bids: Order[]; asks: Order[] }>>({});
  const [isPredictionModalOpen, setIsPredictionModalOpen] = useState(false);
  const [isOrderModalOpen, setIsOrderModalOpen] = useState(false);
  const [mobileTradingModalTab, setMobileTradingModalTab] = useState<"order" | "market">("order");
  const [activeModalStockId, setActiveModalStockId] = useState<number | null>(null);
  const [skippedStockIds, setSkippedStockIds] = useState<number[]>([]);
  const [isPaused, setIsPaused] = useState(false);

  // End-of-Round Batch Matching Notification Modal state
  const [roundBatchResult, setRoundBatchResult] = useState<RoundBatchResultState | null>(null);
  const [isRoundResultModalOpen, setIsRoundResultModalOpen] = useState(false);

  const [runningText, setRunningText] = useState<{ active: boolean; type: InterventionType; title: string; content: string }>({
    active: false, type: "NONE", title: "", content: "",
  });
  const [cooldownActive, setCooldownActive] = useState(false);
  const [cooldownReason, setCooldownReason] = useState<string>("");

  const selectedIdRef = useRef<number | null>(null);
  const activeStockIdRef = useRef<number | null>(null);
  const openingPricesRef = useRef<Record<number, number>>({});
  const lastPricesRef = useRef<Record<number, number>>({});

  useEffect(() => {
    selectedIdRef.current = selectedId;
    activeStockIdRef.current = selectedId;
  }, [selectedId]);
  useEffect(() => { openingPricesRef.current = openingPrices; }, [openingPrices]);
  useEffect(() => { lastPricesRef.current = lastPrices; }, [lastPrices]);

  useEffect(() => {
    if (!hydrated) return;
    if (!user) { router.replace("/login"); return; }
    setLoading(false);
  }, [hydrated, user, router]); 

  useEffect(() => {
    if (!user || !hydrated) return;
    const socket = getSocket();

    const onConnect = () => {
      socket.emit("authenticate", { userId: user.id });
      socket.emit("get-portfolio", { userId: user.id });
      socket.emit("get-user-predictions", { userId: user.id });
      const currentActiveId = activeStockIdRef.current ?? selectedIdRef.current;
      if (currentActiveId !== null) {
        socket.emit("get-orderbook", { stockId: currentActiveId });
      }
    };
    socket.on("connect", onConnect);
    if (socket.connected) onConnect();

    const onAuthSuccess = (data: { user: { saldo: number } }) => {
      const s = Number(data.user.saldo);
      setBalance(s);
      updateBalance?.(s);
    };
    const onUserPredictionsLoaded = (data: { predictions: Record<number, number>; orders?: Record<number, { tipe: "BID" | "ASK"; harga: number; jumlah: number; status?: string }> }) => {
      if (data?.predictions) {
        setPredictionsSubmitted(prev => ({ ...prev, ...data.predictions }));
      }
      if (data?.orders) {
        setUserStockOrders(prev => ({ ...prev, ...data.orders }));
        const newOrdersPlaced: Record<number, boolean> = {};
        Object.keys(data.orders).forEach(k => {
          newOrdersPlaced[Number(k)] = true;
        });
        setOrdersPlacedMap(prev => ({ ...prev, ...newOrdersPlaced }));
      }
    };
    const onPredictionSaved = (data: { stockId: number; predictedPrice: number }) => {
      if (data?.stockId && data?.predictedPrice) {
        setPredictionsSubmitted(prev => ({ ...prev, [data.stockId]: data.predictedPrice }));
      }
    };
    const onRoundStarted = (data: { roundNumber: number; period: number; stocks: Stock[] }) => {
      setRoundNumber(data.roundNumber);
      setPeriod(data.period);
      setSessionActive(true);
      setStocks(data.stocks);
      setStock(null);
      setSelectedId(null);
      activeStockIdRef.current = null;
      selectedIdRef.current = null;
      setOrderBooksMap({});
      setBids([]);
      setAsks([]);
      setPredictionsSubmitted({});
      setUserStockOrders({});
      setOrdersPlacedMap({});
      setSkippedStockIds([]);
      setIsPaused(false);
      setIsPredictionModalOpen(false);
      setIsOrderModalOpen(false);
      if (data.stocks.length > 0) setActiveModalStockId(data.stocks[0].id);
    };
    const onSubSessionStarted = (data: {
      roundNumber: number;
      sessionNumber: number;
      phase: SubSessionPhase;
      duration: number;
      intervention: InterventionType;
    }) => {
      setSubSession(data.sessionNumber);
      setPhase(data.phase);
      setSessionTimer(data.duration);
      setActiveIntervention(data.intervention);
      setCooldownActive(false);
      setIsPaused(false);
      setStock(null);
      setSelectedId(null);
      activeStockIdRef.current = null;
      selectedIdRef.current = null;
      setBids([]);
      setAsks([]);
      if (localTimerRef.current) { clearInterval(localTimerRef.current); localTimerRef.current = null; }
      setShowPredictionUI(false);
      setIsPredictionModalOpen(false);
      setIsOrderModalOpen(false);
      socket.emit("get-user-predictions", { userId: user.id });
    };
    const onTimerTick = (data: { timeLeft: number }) => { setSessionTimer(data.timeLeft); };
    const onExperimentPaused = (data?: { timeLeft?: number }) => {
      setIsPaused(true);
      if (data?.timeLeft !== undefined) setSessionTimer(data.timeLeft);
      if (localTimerRef.current) { clearInterval(localTimerRef.current); localTimerRef.current = null; }
      toast.info("Sesi perdagangan ditangguhkan sementara oleh Admin.");
    };
    const onExperimentResumed = (data?: { timeLeft?: number }) => {
      setIsPaused(false);
      if (data?.timeLeft !== undefined) setSessionTimer(data.timeLeft);
      toast.success("Sesi perdagangan dilanjutkan kembali.");
    };
    const onRoundEnded = () => {
      setSessionActive(false);
      setRoundNumber(null);
      setPhase("IDLE");
      setSubSession(null);
      setStocks([]);
      setStock(null);
      setSelectedId(null);
      setOpeningPrices({});
      setPriceHistory([]);
      setCurrentPrice(0);
      setRunningText(prev => ({ ...prev, active: false }));
      setCooldownActive(false);
      setIsPredictionModalOpen(false);
      setIsPaused(false);
      setPredictionsSubmitted({});
      setSkippedStockIds([]);
      if (localTimerRef.current) { clearInterval(localTimerRef.current); localTimerRef.current = null; }
      if (intervalRef.current) { clearInterval(intervalRef.current); intervalRef.current = null; }
    };
    const onCooldownStarted = (data: { duration: number; reason: string }) => {
      setCooldownActive(true);
      setCooldownReason(data.reason === "between-sessions" ? "antar sesi" : "antar ronde");
      setPhase("COOLDOWN");
      setSessionTimer(data.duration);
      setIsPredictionModalOpen(false);
      setIsPaused(false);
      if (localTimerRef.current) { clearInterval(localTimerRef.current); localTimerRef.current = null; }
      setRunningText(prev => ({ ...prev, active: false }));
    };
    const onInterventionEnded = () => { setRunningText(prev => ({ ...prev, active: false })); };
    const onPeriodEnded = () => {
      setSessionActive(false);
      setRoundNumber(null);
      setPhase("IDLE");
      setSubSession(null);
      setStocks([]);
      setStock(null);
      setSelectedId(null);
      setRunningText(prev => ({ ...prev, active: false }));
      setCooldownActive(false);
      setIsPredictionModalOpen(false);
      setIsPaused(false);
      toast.success("Periode selesai!");
    };
    const onExperimentReset = (data?: { mode?: string }) => {
      onRoundEnded();
      if (data?.mode === "full") {
        if (typeof window !== "undefined" && user?.id) {
          try {
            sessionStorage.removeItem(`simulasi_qs_done_${user.id}`);
            sessionStorage.removeItem(`simulasi_eval_done_${user.id}`);
          } catch {}
        }
        if (user?.role === "responden") {
          toast.warning("Eksperimen direset penuh. Mengalihkan ke pengisian kuesioner awal...", { id: "trading-exp-reset" });
          router.push("/questionnaire");
          return;
        }
      }
      toast.info("Eksperimen telah direset oleh admin.", { id: "trading-exp-reset" });
    };
    const onPeriodAborted = () => {
      onRoundEnded();
      toast.warning("Sesi perdagangan telah dihentikan oleh admin.", { id: "trading-period-aborted" });
    };
    const onExperimentEnded = () => { toast.success("Eksperimen selesai! Terima kasih."); };
    let isRedirectingEval = false;
    const onSimulationFinished = async () => {
      if (isRedirectingEval) return;
      const alreadyDone =
        typeof window !== "undefined" &&
        sessionStorage.getItem(`simulasi_eval_done_${user?.id}`) === "true";
      if (alreadyDone) return;

      try {
        const res = await fetch(`/api/evaluation/status?userId=${encodeURIComponent(user?.id || "")}&_t=${Date.now()}`, {
          cache: "no-store",
          headers: { Accept: "application/json" },
        });
        if (!res.ok) return;
        const evalData = await res.json();
        if (
          !evalData?.success ||
          !evalData.isInitialQuestionnaireCompleted ||
          !evalData.isSimulationEnded ||
          !evalData.canAccessEvaluation ||
          evalData.isCompleted
        ) {
          return;
        }
      } catch {
        return;
      }

      isRedirectingEval = true;
      toast.info("Seluruh sesi perdagangan telah selesai! Mengalihkan ke evaluasi akhir...", {
        id: "eval-redirect-toast",
        duration: 4000,
      });
      setTimeout(() => {
        router.push("/questionnaire/evaluation");
      }, 800);
    };
    const onSessionCompleted = (data: { periodNumber: number; sessionIdx?: number; sessionNumber?: number }) => {
      if (data.periodNumber === 3 && (data.sessionIdx === 3 || data.sessionNumber === 4)) {
        onSimulationFinished();
      }
    };
    const onInterventionTriggered = (data: {
      roundNumber?: number;
      sessionNumber?: number;
      type: InterventionType;
      title?: string;
      content: { title?: string; content?: string } | string;
      duration?: number;
    }) => {
      setActiveIntervention(data.type);
      const title = typeof data.content === "object" ? (data.content?.title || data.title || "") : (data.title || "");
      const content = typeof data.content === "object" ? (data.content?.content || "") : (typeof data.content === "string" ? data.content : "");
      setInterventionContent({ title, content });
      if (data.type && data.type !== "NONE") {
        setRunningText({
          active: true,
          type: data.type,
          title: title || "",
          content: content,
        });
      }
    };
    const onSchedulerState = (data: {
      status: string;
      currentRound: number;
      currentPeriod: number;
      currentSubSession: number;
      phase: SubSessionPhase;
      timeLeft: number;
      activeIntervention: InterventionType;
      stocks: Stock[];
      portfolios: Record<number, number>;
      cooldownActive: boolean;
      cooldownReason: string;
      isPaused?: boolean;
      interventionTitle?: string;
      interventionContent?: string;
    }) => {
      setRoundNumber(data.currentRound);
      setPeriod(data.currentPeriod);
      setSubSession(data.currentSubSession);
      setPhase(data.phase);
      setSessionTimer(data.timeLeft);
      setActiveIntervention(data.activeIntervention);
      setSessionActive(data.status === "RUNNING");
      setCooldownActive(data.cooldownActive);
      setCooldownReason(data.cooldownReason === "between-sessions" ? "antar sesi" : "antar ronde");
      setIsPaused(data.isPaused ?? false);
      if (data.stocks && data.stocks.length > 0) setStocks(data.stocks);
      if (data.phase === "PRE_MARKET") {
        setShowPredictionUI(true);
      } else {
        setShowPredictionUI(false);
        setIsPredictionModalOpen(false);
      }
      if (data.activeIntervention && data.activeIntervention !== "NONE") {
        const title = data.interventionTitle || "";
        const content = data.interventionContent || "";
        if (content || title) {
          setRunningText({
            active: true,
            type: data.activeIntervention,
            title,
            content,
          });
        }
      } else {
        setRunningText(prev => ({ ...prev, active: false }));
      }
    };

    const onPortfolioInitial = (data: { portfolio: { stockId: number; jumlahLot: number; basePrice?: number | string; isTrial?: boolean }[] }) => {
      const initialMap: Record<number, number> = {};
      const baseMap: Record<number, number> = {};
      const trials = new Set<number>();
      data.portfolio.forEach(p => {
        initialMap[p.stockId] = p.jumlahLot;
        if (p.isTrial) {
          trials.add(p.stockId);
        } else if (p.basePrice) {
          baseMap[p.stockId] = Number(p.basePrice);
        }
      });
      setPortfoliosMap(initialMap);
      setBasePricesMap(baseMap);
      setTrialStockIds(trials);
    };
    const onBalanceUpdate = (data: { userId: number; balance: number }) => {
      if (user && data.userId === user.id) {
        const b = Number(data.balance);
        setBalance(b);
        updateBalance?.(b);
      }
    };
    const onPortfolioUpdate = (data: { userId: number; stockId: number; jumlahLot: number }) => {
      setPortfoliosMap(prev => ({ ...prev, [data.stockId]: data.jumlahLot }));
    };
    const onTradeExecuted = (data: { stockId: number; price: number; quantity: number; timestamp?: string }) => {
      setLastPrices(prev => ({ ...prev, [data.stockId]: data.price }));
      if (selectedIdRef.current && data.stockId === selectedIdRef.current) {
        const t = data.timestamp ? new Date(data.timestamp).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : new Date().toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
        setCurrentPrice(data.price);
        setPriceHistory(prev => {
          const base = openingPricesRef.current[data.stockId] || lastPricesRef.current[data.stockId] || 1000;
          const hasPraBuka = prev.length > 0 && prev[0].time === "Pra-Buka";
          const basePoint = hasPraBuka ? prev[0] : { time: "Pra-Buka", price: base };
          const otherPoints = hasPraBuka ? prev.slice(1) : prev;
          const upd = [basePoint, ...otherPoints, { time: t, price: data.price }];
          setPriceChange(((data.price - base) / base) * 100);
          return upd;
        });
      }
    };

    const onOrderBookUpdateGlobal = (data: { stockId: number; bids?: Order[]; asks?: Order[] }) => {
      if (!data || data.stockId === undefined) return;
      const targetStockId = Number(data.stockId);
      const newBids = (data.bids || []).map(b => ({ ...b, harga: Number(b.harga), jumlah: Number(b.jumlah) }));
      const newAsks = (data.asks || []).map(a => ({ ...a, harga: Number(a.harga), jumlah: Number(a.jumlah) }));

      // Store in per-stock map
      setOrderBooksMap(prev => ({
        ...prev,
        [targetStockId]: { bids: newBids, asks: newAsks }
      }));

      // If matches currently viewed stock, update active bids and asks immediately
      const activeId = activeStockIdRef.current ?? selectedIdRef.current;
      if (activeId !== null && Number(activeId) === targetStockId) {
        setBids(newBids);
        setAsks(newAsks);
      }
    };

    const onRoundBatchResults = (data: {
      roundId: number;
      periodNumber: number;
      periodLabel: string;
      sessionNumber: number;
      sessionLabel: string;
      roundNumber: number;
      stocks: { stockId: number; stockCode: string; stockName: string; basePrice: number }[];
      byUser: Record<number, RoundStockOutcome[]>;
    }) => {
      if (!data) return;
      const userOutcomes: RoundStockOutcome[] =
        (user && data.byUser && data.byUser[user.id]) ||
        (data.stocks || []).map((s) => ({
          stockId: s.stockId,
          stockCode: s.stockCode,
          stockName: s.stockName,
          basePrice: s.basePrice,
          userOrder: null,
          status: "NO_ORDER",
          matchedLot: 0,
          unmatchedLot: 0,
          matchPrice: null,
          totalValue: 0,
        }));

      setRoundBatchResult({
        roundId: data.roundId,
        periodNumber: data.periodNumber,
        periodLabel: data.periodLabel,
        sessionNumber: data.sessionNumber,
        sessionLabel: data.sessionLabel,
        roundNumber: data.roundNumber,
        outcomes: userOutcomes,
      });
      setIsRoundResultModalOpen(true);
      if (user) {
        socket.emit("get-portfolio", { userId: user.id });
      }
    };

    socket.on("auth-success", onAuthSuccess);
    socket.on("balance-update", onBalanceUpdate);
    socket.on("round-started", onRoundStarted);
    socket.on("sub-session-started", onSubSessionStarted);
    socket.on("timer-tick", onTimerTick);
    socket.on("experiment-paused", onExperimentPaused);
    socket.on("experiment-resumed", onExperimentResumed);
    socket.on("round-ended", onRoundEnded);
    socket.on("round-batch-results", onRoundBatchResults);
    socket.on("cooldown-started", onCooldownStarted);
    socket.on("intervention-ended", onInterventionEnded);
    socket.on("period-ended", onPeriodEnded);
    socket.on("experiment-ended", onExperimentEnded);
    socket.on("simulation-finished", onSimulationFinished);
    socket.on("session-completed", onSessionCompleted);
    socket.on("intervention-triggered", onInterventionTriggered);
    socket.on("experiment-reset", onExperimentReset);
    socket.on("period-aborted", onPeriodAborted);
    socket.on("scheduler-state", onSchedulerState);
    socket.on("portfolio-data", onPortfolioInitial);
    socket.on("portfolio-initial", onPortfolioInitial);
    socket.on("portfolio-update", onPortfolioUpdate);
    socket.on("trade-executed", onTradeExecuted);
    socket.on("order-book-update", onOrderBookUpdateGlobal);
    socket.on("orderbook-snapshot", onOrderBookUpdateGlobal);
    socket.on("user-predictions-loaded", onUserPredictionsLoaded);
    socket.on("prediction-saved", onPredictionSaved);

    return () => {
      socket.off("connect", onConnect);
      socket.off("auth-success", onAuthSuccess);
      socket.off("balance-update", onBalanceUpdate);
      socket.off("round-started", onRoundStarted);
      socket.off("sub-session-started", onSubSessionStarted);
      socket.off("timer-tick", onTimerTick);
      socket.off("experiment-paused", onExperimentPaused);
      socket.off("experiment-resumed", onExperimentResumed);
      socket.off("round-ended", onRoundEnded);
      socket.off("round-batch-results", onRoundBatchResults);
      socket.off("cooldown-started", onCooldownStarted);
      socket.off("intervention-ended", onInterventionEnded);
      socket.off("period-ended", onPeriodEnded);
      socket.off("experiment-ended", onExperimentEnded);
      socket.off("simulation-finished", onSimulationFinished);
      socket.off("session-completed", onSessionCompleted);
      socket.off("intervention-triggered", onInterventionTriggered);
      socket.off("scheduler-state", onSchedulerState);
      socket.off("portfolio-data", onPortfolioInitial);
      socket.off("portfolio-initial", onPortfolioInitial);
      socket.off("portfolio-update", onPortfolioUpdate);
      socket.off("trade-executed", onTradeExecuted);
      socket.off("order-book-update", onOrderBookUpdateGlobal);
      socket.off("orderbook-snapshot", onOrderBookUpdateGlobal);
      socket.off("experiment-reset", onExperimentReset);
      socket.off("period-aborted", onPeriodAborted);
      socket.off("user-predictions-loaded", onUserPredictionsLoaded);
      socket.off("prediction-saved", onPredictionSaved);
    };
  }, [user, hydrated]);

  useEffect(() => {
    if (phase === "PRE_MARKET" && stocks.length > 0) {
      if (activeModalStockId === null || !stocks.some(s => s.id === activeModalStockId)) {
        const firstUnsubmitted = stocks.find(s => predictionsSubmitted[s.id] === undefined) || stocks[0];
        setActiveModalStockId(firstUnsubmitted.id);
      }
    }
  }, [phase, stocks, predictionsSubmitted, activeModalStockId]);

  useEffect(() => {
    if (phase === "IDLE" || !sessionActive || isPaused) {
      if (localTimerRef.current) { clearInterval(localTimerRef.current); localTimerRef.current = null; }
      return;
    }
    localTimerRef.current = setInterval(() => {
      setSessionTimer(prev => {
        if (prev <= 1) { if (localTimerRef.current) clearInterval(localTimerRef.current); return 0; }
        return prev - 1;
      });
    }, 1000);
    return () => { if (localTimerRef.current) { clearInterval(localTimerRef.current); localTimerRef.current = null; } };
  }, [phase, sessionActive, isPaused]);

  const stockId = stock?.id;
  useEffect(() => {
    if (!user || !stockId) return;
    const socket = getSocket();

    // Instant zero-lag baseline price initialization with historical t-3 -> t-2 -> t-1 trajectory
    const rawBase = openingPrices[stockId] || lastPrices[stockId] || (stock ? Number(stock.basePrice) : 1000);
    const initialBase = snapToTickSize(rawBase);
    const t3 = stock?.priceT3 ? Number(stock.priceT3) : 0;
    const t2 = stock?.priceT2 ? Number(stock.priceT2) : 0;
    const historicalBasePoints: PricePoint[] = [
      ...(t3 > 0 ? [{ time: "t-3", price: t3 }] : []),
      ...(t2 > 0 ? [{ time: "t-2", price: t2 }] : []),
      { time: "t-1", price: initialBase },
    ];
    setCurrentPrice(initialBase);
    setPriceHistory(historicalBasePoints);

    const onPriceHistorySnapshot = (data: { history: { timestamp: string; price: number }[] }) => {
      const formatted = data.history.map(h => ({
        time: new Date(h.timestamp).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
        price: h.price,
      }));
      const base = initialBase;
      const withHistorical = [...historicalBasePoints, ...formatted];
      setPriceHistory(withHistorical);
      if (formatted.length > 0) {
        const last = formatted[formatted.length - 1].price;
        setCurrentPrice(last);
        setPriceChange(((last - base) / base) * 100);
      } else {
        setCurrentPrice(base);
        setPriceChange(0);
      }
    };
    const onPortfolio = (data: { portfolio: { stockId: number; lot: number }[] }) => {
      const found = data.portfolio.find(p => p.stockId === stockId);
      setPortfolio(found ? { lot: found.lot } : { lot: 0 });
    };

    socket.emit("get-orderbook", { stockId });
    socket.emit("get-price-history", { stockId });
    socket.emit("get-portfolio", { userId: user.id });

    socket.on("price-history-snapshot", onPriceHistorySnapshot);
    socket.on("portfolio", onPortfolio);

    return () => {
      socket.off("price-history-snapshot", onPriceHistorySnapshot);
      socket.off("portfolio", onPortfolio);
    };
  }, [user, stockId]);

  const handleCloseOrderModal = useCallback(() => {
    setIsOrderModalOpen(false);
    setStock(null);
    setSelectedId(null);
    activeStockIdRef.current = null;
    selectedIdRef.current = null;
    setOrderPrice("0");
    setOrderLot("");
    router.replace("/dashboard/trading");
  }, [router]);

  const selectStock = useCallback((s: Stock) => {
    setSelectedId(s.id);
    setStock(s);
    activeStockIdRef.current = s.id;
    selectedIdRef.current = s.id;

    // Load from cache immediately if present, otherwise reset
    if (orderBooksMap[s.id]) {
      setBids(orderBooksMap[s.id].bids);
      setAsks(orderBooksMap[s.id].asks);
    } else {
      setBids([]);
      setAsks([]);
    }

    setPortfolio(null);
    const rawBase = openingPrices[s.id] || lastPrices[s.id] || Number(s.basePrice) || 1000;
    const base = snapToTickSize(rawBase);
    const t3 = s.priceT3 ? Number(s.priceT3) : 0;
    const t2 = s.priceT2 ? Number(s.priceT2) : 0;
    setCurrentPrice(base);
    setPriceChange(0);
    setPriceHistory([
      ...(t3 > 0 ? [{ time: "t-3", price: t3 }] : []),
      ...(t2 > 0 ? [{ time: "t-2", price: t2 }] : []),
      { time: "t-1", price: base },
    ]);
    if (userStockOrders[s.id]) {
      setOrderType(userStockOrders[s.id].tipe as "BID" | "ASK");
      setOrderPrice(String(userStockOrders[s.id].harga));
      setOrderLot(String(userStockOrders[s.id].jumlah));
    } else {
      setOrderPrice("0");
      setOrderLot("1");
    }
    setIsOrderModalOpen(true);

    const socket = getSocket();
    socket.emit("get-orderbook", { stockId: s.id });
    socket.emit("get-price-history", { stockId: s.id });
    if (user) socket.emit("get-portfolio", { userId: user.id });
  }, [openingPrices, lastPrices, predictionsSubmitted, userStockOrders, user, orderBooksMap]);

  const handlePlaceOrder = useCallback(() => {
    if (!user || !stock) return;
    if (userStockOrders[stock.id]) {
      toast.error("Anda sudah melakukan transaksi untuk saham ini (maksimal 1 transaksi per saham)");
      return;
    }
    const price = parseInt(orderPrice);
    const lot = parseInt(orderLot);
    if (!price || !lot) { toast.error("Isi harga dan jumlah"); return; }
    if (price <= 0 || lot <= 0) { toast.error("Harga dan jumlah lot tidak boleh minus atau nol"); return; }
    const baseP = Number(stock.basePrice);
    if (!isValidTickSize(price, baseP)) {
      const tick = getTickSize(price);
      toast.error(`Harga harus kelipatan Rp ${tick}`);
      return;
    }

    const { upper, lower } = getAutoRejectionLimits(baseP);
    if (price > upper || price < lower) {
      toast.error(`Harga order di luar rentang Auto-Rejection (Rp ${lower.toLocaleString("id-ID")} – Rp ${upper.toLocaleString("id-ID")})`);
      return;
    }

    const userOwnedLot = portfoliosMap[stock.id] ?? 0;
    if (orderType === "ASK" && lot > userOwnedLot) {
      toast.error(`Jumlah lot melebihi kepemilikan (${userOwnedLot} lot)`);
      return;
    }

    const totalEst = price * (lot * 100);
    if (orderType === "BID" && totalEst > balance) {
      toast.error("Saldo kas tidak mencukupi untuk order ini");
      return;
    }

    const socket = getSocket();
    socket.emit("place-order", { stockId: stock.id, tipe: orderType, harga: price, jumlah: lot, userId: user.id });
    
    socket.once("order-placed", (data?: { isPreMarket?: boolean; message?: string }) => {
      const curStockKode = (stock as any).kodeSaham || (stock as any).kode || "Saham";
      toast.success(data?.message || `Order ${orderType === "BID" ? "Beli" : "Jual"} ${curStockKode}: ${lot} lot @ Rp ${price.toLocaleString("id-ID")} berhasil dikirim!`);
      
      // Request updated orderbook immediately
      socket.emit("get-orderbook", { stockId: stock.id });
      if (user) socket.emit("get-portfolio", { userId: user.id });

      const newOrders = { ...ordersPlacedMap, [stock.id]: true };
      setOrdersPlacedMap(newOrders);
      setUserStockOrders(prev => ({
        ...prev,
        [stock.id]: {
          tipe: orderType,
          harga: price,
          jumlah: lot,
        }
      }));
      setPredictionsSubmitted(prev => ({
        ...prev,
        [stock.id]: price,
      }));
    });

    socket.once("order-error", (data: { message: string }) => toast.error(data.message));
  }, [user, stock, orderType, orderPrice, orderLot, userStockOrders, ordersPlacedMap, portfoliosMap, balance]);

  const findNextUnsubmittedStock = useCallback((currentStockId: number, currentSubmitted: Record<number, number>, skipped: number[]) => {
    const unsubmitted = stocks.filter(s => currentSubmitted[s.id] === undefined);
    if (unsubmitted.length === 0) return null;
    const currentIndex = unsubmitted.findIndex(s => s.id === currentStockId);
    const after = currentIndex >= 0 ? unsubmitted.slice(currentIndex + 1) : unsubmitted;
    const before = currentIndex >= 0 ? unsubmitted.slice(0, currentIndex) : [];
    const notSkippedAfter = after.find(s => !skipped.includes(s.id));
    if (notSkippedAfter) return notSkippedAfter.id;
    const notSkippedBefore = before.find(s => !skipped.includes(s.id));
    if (notSkippedBefore) return notSkippedBefore.id;
    if (after.length > 0) return after[0].id;
    if (before.length > 0) return before[0].id;
    return unsubmitted[0].id;
  }, [stocks]);

  const handleSubmitPredictionAndNext = useCallback((targetStockId: number) => {
    if (!user) return;
    const price = parseInt(predictionInput[targetStockId]);
    if (!price || price <= 0) { toast.error("Masukkan harga prediksi yang valid"); return; }
    const curStock = stocks.find(s => s.id === targetStockId);
    if (curStock) {
      const baseP = Number(curStock.basePrice);
      const { upper, lower } = getAutoRejectionLimits(baseP);
      if (!isValidTickSize(price)) { toast.error(`Harga harus kelipatan Rp ${getTickSize(price)}`); return; }
      if (price > upper || price < lower) { toast.error(`Prediksi di luar rentang Rp ${lower.toLocaleString("id-ID")} – Rp ${upper.toLocaleString("id-ID")}`); return; }
    }
    const socket = getSocket();
    socket.emit("submit-prediction", { stockId: targetStockId, predictedPrice: price, userId: user.id });
    const newSubmitted = { ...predictionsSubmitted, [targetStockId]: price };
    setPredictionsSubmitted(newSubmitted);
    const newSkipped = skippedStockIds.filter(id => id !== targetStockId);
    setSkippedStockIds(newSkipped);
    toast.success(`Prediksi ${(curStock as any)?.kodeSaham || ""} tersimpan: Rp ${price.toLocaleString("id-ID")}`);
    const nextId = findNextUnsubmittedStock(targetStockId, newSubmitted, newSkipped);
    if (nextId) { setActiveModalStockId(nextId); } else { setIsPredictionModalOpen(false); toast.success("Semua prediksi saham telah lengkap!"); }
  }, [user, predictionInput, stocks, predictionsSubmitted, skippedStockIds, findNextUnsubmittedStock]);

  const handleSubmitPrediction = useCallback((targetStockId: number) => {
    if (!user) return;
    const curStock = stocks.find(s => s.id === targetStockId);
    const baseP = curStock ? Number(curStock.basePrice) : 1000;
    const inputVal = predictionInput[targetStockId] ?? (predictionsSubmitted[targetStockId] ? String(predictionsSubmitted[targetStockId]) : "");
    const price = parseInt(inputVal);
    if (!price || price <= 0) { toast.error("Masukkan harga perkiraan yang valid"); return; }
    if (curStock) {
      const { upper, lower } = getAutoRejectionLimits(baseP);
      if (!isValidTickSize(price, baseP)) { toast.error(`Harga harus kelipatan Rp ${getTickSize(price)}`); return; }
      if (price > upper || price < lower) { toast.error(`Perkiraan harga di luar rentang Rp ${lower.toLocaleString("id-ID")} – Rp ${upper.toLocaleString("id-ID")}`); return; }
    }
    const socket = getSocket();
    socket.emit("submit-prediction", { stockId: targetStockId, predictedPrice: price, userId: user.id });
    const newSubmitted = { ...predictionsSubmitted, [targetStockId]: price };
    setPredictionsSubmitted(newSubmitted);
    setOrdersPlacedMap(prev => ({ ...prev, [targetStockId]: true }));
    toast.success(`Perkiraan harga ${(curStock as any)?.kodeSaham || ""} tersimpan: Rp ${price.toLocaleString("id-ID")}`);
  }, [user, predictionInput, stocks, predictionsSubmitted]);

  const handleSkipStock = useCallback((targetStockId: number) => {
    const newSkipped = skippedStockIds.includes(targetStockId) ? skippedStockIds : [...skippedStockIds, targetStockId];
    setSkippedStockIds(newSkipped);
    const nextId = findNextUnsubmittedStock(targetStockId, predictionsSubmitted, newSkipped);
    if (nextId && nextId !== targetStockId) { setActiveModalStockId(nextId); toast.info("Saham dilewati sementara."); } else { toast.info("Ini adalah saham terakhir yang belum terisi."); }
  }, [skippedStockIds, findNextUnsubmittedStock, predictionsSubmitted]);

  const handleOpenModalForStock = useCallback((sId?: number) => {
    if (sId) setActiveModalStockId(sId);
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setIsPredictionModalOpen(true);
    }
  }, []);

  if (!hydrated || !user) return null;
  const isUp = priceChange >= 0;
  const maxBid = Math.max(...bids.map(o => o.jumlah), 1);
  const maxAsk = Math.max(...asks.map(o => o.jumlah), 1);

  const totalStockValue = Object.entries(portfoliosMap).reduce((sum, [sIdStr, lot]) => {
    const sId = Number(sIdStr);
    if (trialStockIds.has(sId)) return sum;
    const price = lastPrices[sId] || openingPricesRef.current[sId] || basePricesMap[sId] || 1000;
    return sum + (lot * 100 * price);
  }, 0);
  const netAssetValue = balance + totalStockValue;
  const initialPortfolioValue = Object.values(basePricesMap).reduce((sum, price) => sum + (10 * 100 * price), 0);
  const modalAwal = 100_000_000 + initialPortfolioValue;
  const floatingPnL = modalAwal > 0 ? ((netAssetValue - modalAwal) / modalAwal) * 100 : 0;
  const activeModalStock = stocks.find(s => s.id === activeModalStockId) || stocks[0];
  const activeStockIndex = stocks.findIndex(s => s.id === activeModalStock?.id);
  const submittedCount = Object.keys(predictionsSubmitted).length;
  const currentStockIdx = stock ? stocks.findIndex(s => s.id === stock.id) : 0;

  return (
    <div className="w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3.5 sm:py-6 space-y-4 relative pb-28 md:pb-8">
      {/* ── Cooldown Overlay ───────────────────────────────── */}
      {cooldownActive && (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3.5 flex items-center gap-3">
          <AlertTriangle className="size-4.5 text-amber-500 shrink-0" />
          <div>
            <div className="font-bold text-xs text-foreground">Sesi Cooldown Aktif</div>
            <div className="text-[10.5px] text-muted-foreground">{cooldownReason || "Pasar sedang disiapkan..."}</div>
          </div>
        </div>
      )}

      {/* ── Paused Banner (Clean & Harmonized) ──────────────── */}
      {isPaused && (
        <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-2.5 flex items-center justify-between gap-2 shadow-xs animate-in fade-in duration-200">
          <div className="flex items-center gap-2 min-w-0">
            <PauseCircle className="size-4 text-amber-500 shrink-0 animate-pulse" />
            <div className="min-w-0">
              <span className="font-bold text-xs text-amber-600 dark:text-amber-300 block truncate">Sesi Dijeda Admin</span>
              <span className="text-[10px] text-muted-foreground block truncate">Aktivitas ditangguhkan sementara</span>
            </div>
          </div>
          <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-600 dark:text-amber-300 font-mono font-bold text-[10px] border border-amber-500/30 shrink-0">
            PAUSED
          </span>
        </div>
      )}

      {/* ── Single-Line Mobile Sticky Portfolio Bar ─────────── */}
      <div className="sticky top-0 z-30 -mx-4 sm:-mx-6 lg:-mx-8 px-4 sm:px-6 lg:px-8 py-1.5 backdrop-blur-xl bg-background/85 dark:bg-zinc-950/85 border-b border-border/50 shadow-2xs transition-all">
        <div className="flex items-center justify-between gap-1.5 text-xs font-mono">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="size-1.5 rounded-full bg-emerald-500 shrink-0" />
            <span className="text-[11px] font-extrabold text-foreground truncate">
              NAV: Rp {netAssetValue.toLocaleString("id-ID")}
            </span>
            <span className={cn("text-[10px] font-bold shrink-0", floatingPnL >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>
              {floatingPnL >= 0 ? "+" : ""}{floatingPnL.toFixed(1)}%
            </span>
          </div>

          <div className="flex items-center gap-2 text-[10px] text-muted-foreground shrink-0">
            <span>Kas: {(balance / 1_000_000).toFixed(0)}Jt</span>
            <span>·</span>
            <span>Saham: {(totalStockValue / 1_000_000).toFixed(0)}Jt</span>
          </div>
        </div>
      </div>

      {/* ── Responsive Header Layout (Stacking on Narrow Screens) ─ */}
      <div className={cn(
        "space-y-1 sm:space-y-1.5",
        (isOrderModalOpen && stock) ? "hidden md:block" : "block"
      )}>
        {/* Top meta row: Session Pills & Timer */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            {period === 0 && (
              <span className="px-2 py-0.5 rounded-lg bg-amber-500/15 text-[10.5px] font-bold text-amber-600 dark:text-amber-400 border border-amber-500/30">
                Periode Uji Coba
              </span>
            )}
            {period !== null && period >= 1 && (
              <span className="px-2 py-0.5 rounded-lg bg-primary/10 text-[10.5px] font-bold text-primary border border-primary/20">
                Periode {period}
              </span>
            )}
            {roundNumber && (
              <span className="px-2 py-0.5 rounded-lg bg-muted text-[10.5px] font-mono font-semibold text-muted-foreground border border-border/60">
                R{roundNumber}-S{subSession}
              </span>
            )}
            <span className="px-2 py-0.5 rounded-lg text-[10.5px] font-bold border bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20">
              Perdagangan
            </span>
          </div>

          {/* Deduplicated Countdown Timer Pill (Enlarged & High-Legibility) */}
          {sessionActive && (
            <div className={cn(
              "flex items-center gap-1.5 font-mono text-sm sm:text-base px-3.5 py-1 sm:py-1.5 rounded-2xl font-black border transition-all shadow-xs shrink-0 tracking-wider",
              isPaused 
                ? "text-amber-600 dark:text-amber-300 bg-amber-500/15 border-amber-500/30"
                : sessionTimer <= 10 
                  ? "text-rose-600 dark:text-rose-400 bg-rose-500/15 border-rose-500/30 ring-2 ring-rose-500/30 animate-pulse" 
                  : sessionTimer <= 30 
                    ? "text-amber-600 dark:text-amber-400 bg-amber-500/15 border-amber-500/30" 
                    : "text-emerald-600 dark:text-emerald-400 bg-emerald-500/15 border-emerald-500/30 shadow-emerald-500/10"
            )}>
              <Timer className="size-4 sm:size-4.5 shrink-0" />
              <span>{Math.floor(sessionTimer / 60)}:{String(sessionTimer % 60).padStart(2, "0")}</span>
            </div>
          )}
        </div>

        {/* Bottom title row: Fluid Typography Clamp & Anti-Orphan Balanced Copy */}
        <div className="space-y-0.5">
          <h1 className="font-extrabold tracking-tight text-foreground text-[clamp(1.1rem,4.5vw,1.4rem)] leading-tight">
            Perdagangan Saham
          </h1>
          <p className="text-[11px] sm:text-xs text-muted-foreground text-balance leading-relaxed">
            Pilih Jual atau Beli (maksimal 1 transaksi per saham). Harga dan lot yang Anda masukkan menjadi order aktif dan harga prediksi yang terekam di sistem & laporan.
          </p>
        </div>
      </div>

      {/* ── Running Text Intervensi (Inline directly below description on desktop OR when mobile modal is closed) ── */}
      {runningText.active && runningText.type !== "NONE" && (
        <div className={cn(
          "w-full animate-in fade-in slide-in-from-top-2 duration-300",
          (isPredictionModalOpen || isOrderModalOpen) ? "hidden md:block" : "block"
        )}>
          <RunningText
            active={runningText.active}
            type={runningText.type}
            title={runningText.title}
            content={runningText.content}
          />
        </div>
      )}

      {/* ── UNIFIED TRADING INTERFACE: Dual Adaptive Interface (Mobile Modal vs Desktop Full Workstation) ── */}
      <div>
          {/* ══════════════════════════════════════════════════════════
              1. MOBILE VIEW (md:hidden): Dynamic Mobile Page View
                 - Saat saham dipilih: Halaman Transaksi Saham Penuh
                 - Saat tidak ada saham: Halaman Katalog & Saldo
             ══════════════════════════════════════════════════════════ */}
          <div className="md:hidden space-y-2.5 sm:space-y-3">
            {!(isOrderModalOpen && stock) ? (
              <div className="space-y-2.5 sm:space-y-3">
                {/* ── Sleek Modern Fintech Hero Card ─────────────── */}
            <div className="rounded-3xl border border-border/80 bg-gradient-to-br from-card via-card/90 to-emerald-500/5 p-3 sm:p-4 shadow-xs space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="relative flex size-2.5 shrink-0">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex rounded-full size-2.5 bg-emerald-500" />
                  </span>
                  <div className="min-w-0">
                    <span className="font-extrabold text-xs text-foreground block truncate">
                      Pasar Perdagangan Aktif
                    </span>
                    <span className="text-[10px] text-muted-foreground block truncate">
                      Pilih Jual atau Beli (1x per saham)
                    </span>
                  </div>
                </div>

                <span className="px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 font-mono font-bold text-[10px] shrink-0">
                  {Object.keys(userStockOrders).length}/{stocks.length} Terorder
                </span>
              </div>

              {/* 2-Column Balance Metrics */}
              <div className="grid grid-cols-2 gap-2 pt-1 border-t border-border/40 text-xs font-mono">
                <div className="p-2 rounded-2xl bg-muted/40 dark:bg-zinc-900/60 border border-border/60">
                  <span className="text-[8.5px] text-muted-foreground uppercase font-sans font-semibold block">
                    Kas Tersedia
                  </span>
                  <span className="font-extrabold text-foreground text-xs sm:text-sm truncate block">
                    Rp {balance.toLocaleString("id-ID")}
                  </span>
                </div>
                <div className="p-2 rounded-2xl bg-muted/40 dark:bg-zinc-900/60 border border-border/60 text-right">
                  <span className="text-[8.5px] text-muted-foreground uppercase font-sans font-semibold block">
                    Nilai Portofolio
                  </span>
                  <span className="font-extrabold text-emerald-600 dark:text-emerald-400 text-xs sm:text-sm truncate block">
                    Rp {totalStockValue.toLocaleString("id-ID")}
                  </span>
                </div>
              </div>
            </div>

            {/* ── Compact Fintech Stock Menu List ─────────────── */}
            <div className="space-y-2 pb-24">
              <div className="flex items-center justify-between px-1">
                <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">
                  Daftar Saham ({stocks.length})
                </span>
                <span className="text-[9px] text-muted-foreground font-mono">
                  {Object.keys(userStockOrders).length === stocks.length ? "Semua Saham Terorder ✓" : "1 Transaksi / Saham"}
                </span>
              </div>

              <div className="space-y-2">
                {stocks.map(s => {
                  const safeKode = (s as any).kodeSaham || (s as any).kode || "N/A";
                  const safeNama = (s as any).namaSaham || (s as any).nama || "Tidak ada data";
                  const meta = getMeta(safeKode);
                  const lastP = lastPrices[s.id] || openingPrices[s.id] || Number(s.basePrice) || 1000;
                  const openP = openingPrices[s.id] || Number(s.basePrice) || lastP;
                  const chg = openP > 0 ? ((lastP - openP) / openP) * 100 : 0;
                  const userLot = portfoliosMap[s.id] || 0;
                  const isPositive = chg >= 0;
                  const existingOrder = userStockOrders[s.id];
                  const isOrdered = !!existingOrder || ordersPlacedMap[s.id] === true;

                  return (
                    <button
                      key={s.id}
                      onClick={() => selectStock(s)}
                      className={cn(
                        "group text-left w-full rounded-2xl border p-2.5 sm:p-3 transition-all duration-200 shadow-2xs active:scale-[0.985] min-h-[60px] flex items-center justify-between gap-2.5 bg-card/90 hover:bg-muted/30",
                        isOrdered
                          ? "border-emerald-500/30 bg-emerald-500/[0.02]"
                          : "border-border/80 hover:border-emerald-500/50"
                      )}
                    >
                      {/* Left Ticker Avatar & Metadata */}
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="flex size-9.5 items-center justify-center rounded-xl bg-gradient-to-br from-primary/15 to-primary/5 text-primary font-mono font-black text-xs shrink-0 border border-primary/20 group-hover:scale-105 transition-transform shadow-2xs">
                          {safeKode}
                        </div>
                        
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <h4 className="font-bold text-xs text-foreground group-hover:text-primary transition-colors truncate">
                              {safeKode}
                            </h4>
                            <span className={cn(
                              "text-[8px] px-1.5 py-0.2 rounded-full border font-semibold shrink-0",
                              sektorWarna[meta.sektor] || "bg-muted text-muted-foreground border-border/60"
                            )}>
                              {meta.sektor}
                            </span>
                          </div>
                          
                          <div className="text-[10px] text-muted-foreground truncate flex items-center gap-1">
                            <span className="truncate">{safeNama}</span>
                            {userLot > 0 && (
                              <span className="text-emerald-600 dark:text-emerald-400 font-mono font-bold shrink-0">
                                · {userLot} Lot
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Right Price & Status / Action CTA */}
                      <div className="text-right shrink-0 flex items-center gap-2">
                        <div className="flex items-center gap-2">
                          <div className="font-mono text-right">
                            <div className="text-xs sm:text-sm font-extrabold text-foreground">
                              Rp {lastP.toLocaleString("id-ID")}
                            </div>
                            <div className="text-[8.5px] text-muted-foreground font-mono">
                              t-3: {Number(s.priceT3 ?? s.basePrice).toLocaleString("id-ID")} · t-2: {Number(s.priceT2 ?? s.basePrice).toLocaleString("id-ID")}
                            </div>
                            <div className={cn(
                              "text-[9.5px] font-bold flex items-center justify-end gap-0.5",
                              isPositive ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                            )}>
                              {isPositive ? <TrendingUp className="size-2.5" /> : <TrendingDown className="size-2.5" />}
                              <span>{isPositive ? "+" : ""}{chg.toFixed(1)}%</span>
                            </div>
                          </div>

                          {existingOrder ? (
                            <div className="flex flex-col items-end gap-0.5">
                              <span className={cn(
                                "px-2 py-0.5 rounded-xl border text-[9.5px] font-bold flex items-center gap-1 font-mono",
                                existingOrder.tipe === "BID"
                                  ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-600 dark:text-emerald-400"
                                  : "bg-rose-500/15 border-rose-500/30 text-rose-600 dark:text-rose-400"
                              )}>
                                <CheckCircle2 className="size-2.5" />
                                <span>{existingOrder.tipe === "BID" ? "Beli" : "Jual"} {existingOrder.jumlah}L @ Rp {existingOrder.harga.toLocaleString("id-ID")}</span>
                              </span>
                              <span className="text-[8px] text-muted-foreground font-sans">1x Terorder</span>
                            </div>
                          ) : (
                            <span className="px-2.5 py-1.5 rounded-xl bg-primary/10 border border-primary/30 text-primary font-bold text-[11px] flex items-center gap-1 group-hover:bg-primary/20 transition-all shrink-0 min-h-[34px]">
                              <Zap className="size-3 text-primary fill-primary/30" />
                              <span>Pilih Beli/Jual</span>
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          /* ── Mobile Full-Page Trading Screen (Charts + Orderbook + Order Form) ── */
          <div className="space-y-2.5 pb-24 animate-in fade-in duration-200">
            {/* Top Navigation Bar: Tombol Kembali + Sesi & Live Timer */}
            <div className="flex items-center justify-between gap-2 p-2.5 rounded-2xl bg-card border border-border/70 shadow-xs">
              <button
                type="button"
                onClick={handleCloseOrderModal}
                className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground active:scale-95 transition-all py-1.5 px-3 rounded-xl bg-muted/60 border border-border/60 hover:bg-muted shadow-2xs"
                title="Kembali ke Daftar Saham"
              >
                <ArrowLeft className="size-3.5" />
                <span>Daftar Saham</span>
              </button>

              <div className="flex items-center gap-1.5 shrink-0">
                {roundNumber && (
                  <span className="px-2 py-1 rounded-lg bg-muted text-[10px] font-mono font-semibold text-muted-foreground border border-border/60">
                    R{roundNumber}-S{subSession}
                  </span>
                )}
                {sessionActive && (
                  <span className={cn(
                    "px-2.5 py-1 rounded-xl border font-mono font-black text-xs flex items-center gap-1.5 shadow-xs",
                    isPaused
                      ? "bg-amber-500/15 border-amber-500/30 text-amber-600 dark:text-amber-300"
                      : sessionTimer <= 10
                        ? "bg-rose-500/15 border-rose-500/30 text-rose-600 dark:text-rose-400 animate-pulse ring-2 ring-rose-500/30"
                        : sessionTimer <= 30
                          ? "bg-amber-500/15 border-amber-500/30 text-amber-600 dark:text-amber-400"
                          : "bg-emerald-500/15 border-emerald-500/30 text-emerald-600 dark:text-emerald-400"
                  )}>
                    <Timer className="size-3.5 shrink-0" />
                    <span>{Math.floor(sessionTimer / 60)}:{String(sessionTimer % 60).padStart(2, "0")}</span>
                  </span>
                )}
              </div>
            </div>

            {/* Running text directly above order card with a small gap */}
            {runningText.active && runningText.type !== "NONE" && (
              <div className="w-full shrink-0 animate-in slide-in-from-top-2 duration-200 shadow-xs">
                <RunningText
                  active={runningText.active}
                  type={runningText.type}
                  title={runningText.title}
                  content={runningText.content}
                />
              </div>
            )}

            {/* Trading Card Content (Unified Single-View Page) */}
            <div className={cn(
              "w-full bg-card/95 border rounded-3xl p-3 sm:p-4 shadow-sm flex flex-col space-y-2.5",
              orderType === "BID" 
                ? "border-emerald-500/30 dark:border-emerald-500/40 shadow-emerald-500/5" 
                : "border-rose-500/30 dark:border-rose-500/40 shadow-rose-500/5"
            )}>
                    {/* Segmented Top Multi-Stock Step Bar */}
                    <div className="flex items-center gap-1 w-full shrink-0 pb-1">
                      {stocks.map((s, idx) => {
                        const isCur = s.id === stock.id;
                        const isOrdered = ordersPlacedMap[s.id] === true;
                        const userLot = portfoliosMap[s.id] || 0;
                        return (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => selectStock(s)}
                            className={cn(
                              "h-1 flex-1 rounded-full transition-all duration-300",
                              isCur 
                                ? "bg-primary ring-2 ring-primary/30" 
                                : isOrdered 
                                  ? "bg-emerald-500" 
                                  : userLot > 0 
                                    ? "bg-emerald-500/60" 
                                    : "bg-muted/80 dark:bg-zinc-800"
                            )}
                            title={`Saham ${(s as any).kodeSaham || (s as any).kode} ${isOrdered ? "(Sudah diorder)" : ""}`}
                          />
                        );
                      })}
                    </div>

                    {/* Modal Header: Stock Switcher & Live Timer */}
                    <div className="flex items-center justify-between border-b border-border/50 pb-1.5 shrink-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="px-1.5 py-0.2 rounded-full bg-primary/10 border border-primary/30 text-primary font-bold text-[9.5px] shrink-0">
                          {currentStockIdx + 1}/{stocks.length}
                        </span>
                        {ordersPlacedMap[stock.id] && (
                          <span className="text-[9px] text-emerald-600 dark:text-emerald-400 font-bold flex items-center gap-0.5 shrink-0">
                            <CheckCircle2 className="size-2.5" /> Terorder
                          </span>
                        )}
                        
                        {/* Quick Chevron Stock Switcher */}
                        <div className="flex items-center gap-0.5 min-w-0">
                          <button
                            type="button"
                            onClick={() => {
                              const prevStock = stocks[(currentStockIdx - 1 + stocks.length) % stocks.length];
                              if (prevStock) selectStock(prevStock);
                            }}
                            className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
                            title="Saham Sebelumnya"
                          >
                            <ChevronLeft className="size-3.5" />
                          </button>
                          
                          <span className="font-extrabold text-xs text-foreground truncate px-0.5">
                            {stock.kodeSaham}
                          </span>

                          <button
                            type="button"
                            onClick={() => {
                              const nextStock = stocks[(currentStockIdx + 1) % stocks.length];
                              if (nextStock) selectStock(nextStock);
                            }}
                            className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
                            title="Saham Berikutnya"
                          >
                            <ChevronRight className="size-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {sessionActive && (
                          <span className={cn(
                            "px-2.5 py-1 rounded-xl border font-mono font-black text-xs flex items-center gap-1.5 shadow-xs",
                            isPaused
                              ? "bg-amber-500/15 border-amber-500/30 text-amber-600 dark:text-amber-300"
                              : sessionTimer <= 10
                                ? "bg-rose-500/15 border-rose-500/30 text-rose-600 dark:text-rose-400 animate-pulse ring-2 ring-rose-500/30"
                                : sessionTimer <= 30
                                  ? "bg-amber-500/15 border-amber-500/30 text-amber-600 dark:text-amber-400"
                                  : "bg-emerald-500/15 border-emerald-500/30 text-emerald-600 dark:text-emerald-400"
                          )}>
                            <Timer className="size-3.5 shrink-0" />
                            <span>{Math.floor(sessionTimer / 60)}:{String(sessionTimer % 60).padStart(2, "0")}</span>
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={handleCloseOrderModal}
                          className="p-1 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                          title="Tutup Modal"
                        >
                          <X className="size-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Scrollable Body Content (Unified Layout) */}
                    {(() => {
                      const safeKode = (stock as any).kodeSaham || (stock as any).kode || "N/A";
                      const safeNama = (stock as any).namaSaham || (stock as any).nama || "";
                      const meta = getMeta(safeKode);
                      const modalStockPrice = (currentPrice > 0 ? currentPrice : null) || lastPrices[stock.id] || openingPrices[stock.id] || Number(stock.basePrice) || 1000;
                      const openP = openingPrices[stock.id] || Number(stock.basePrice) || modalStockPrice;
                      const chg = openP > 0 ? ((modalStockPrice - openP) / openP) * 100 : 0;
                      const isPositive = chg >= 0;
                      const baseP = openingPrices[stock.id] || Number(stock?.basePrice || 0) || modalStockPrice;
                      const { upper, lower } = getAutoRejectionLimits(baseP);
                      const userOwnedLot = portfoliosMap[stock.id] || 0;

                      const pNum = parseInt(orderPrice) || 0;
                      const lotNum = parseInt(orderLot) || 0;
                      const totalEst = pNum * (lotNum * 100);
                      const isPriceInvalid = pNum > 0 && (!isValidTickSize(pNum) || pNum > upper || pNum < lower);
                      const isLotInvalid = lotNum > 0 && ((orderType === "ASK" && lotNum > userOwnedLot) || (orderType === "BID" && totalEst > balance));

                      return (
                        <div className="space-y-2.5 py-1">
                          {/* 1. Stock Identity & Metrics Banner */}
                          <div className="p-2.5 rounded-2xl bg-card/80 border border-border/70 space-y-1.5 shadow-2xs">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <div className="flex min-w-[42px] h-8 px-2 items-center justify-center rounded-xl bg-primary/15 text-primary font-mono font-black text-xs whitespace-nowrap shrink-0 border border-primary/30 shadow-2xs">
                                  {safeKode}
                                </div>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-bold text-xs text-foreground truncate">{safeNama}</span>
                                    <span className={cn(
                                      "text-[7.5px] px-1.5 py-0.2 rounded-full border font-semibold shrink-0",
                                      sektorWarna[meta.sektor] || "bg-muted text-muted-foreground"
                                    )}>
                                      {meta.sektor}
                                    </span>
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 font-mono text-right shrink-0">
                                <span className="font-black text-xs sm:text-sm text-foreground whitespace-nowrap">
                                  Rp {modalStockPrice.toLocaleString("id-ID")}
                                </span>
                                <span className={cn(
                                  "text-[9px] font-bold px-1.5 py-0.5 rounded-lg border whitespace-nowrap",
                                  isPositive ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400" : "bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-400"
                                )}>
                                  {isPositive ? "+" : ""}{chg.toFixed(1)}%
                                </span>
                              </div>
                            </div>

                            {/* Historical t-3, t-2, t-1 Prices (Ordered Left to Right, t-1 rightmost as primary) */}
                            <div className="grid grid-cols-3 gap-1.5 pt-1.5 border-t border-border/40 text-center font-mono">
                              <div className="rounded-lg bg-muted/40 px-1.5 py-1">
                                <span className="text-[8px] font-sans text-muted-foreground uppercase block">Harga t-3</span>
                                <span className="text-[10.5px] font-bold text-muted-foreground">
                                  Rp {Number(stock.priceT3 ?? stock.basePrice).toLocaleString("id-ID")}
                                </span>
                              </div>
                              <div className="rounded-lg bg-muted/40 px-1.5 py-1">
                                <span className="text-[8px] font-sans text-muted-foreground uppercase block">Harga t-2</span>
                                <span className="text-[10.5px] font-bold text-muted-foreground">
                                  Rp {Number(stock.priceT2 ?? stock.basePrice).toLocaleString("id-ID")}
                                </span>
                              </div>
                              <div className="rounded-lg bg-primary/10 border border-primary/25 px-1.5 py-1">
                                <span className="text-[8px] font-sans text-primary font-bold uppercase block">Harga t-1</span>
                                <span className="text-[10.5px] font-black text-foreground">
                                  Rp {modalStockPrice.toLocaleString("id-ID")}
                                </span>
                              </div>
                            </div>

                            {/* Sub-Detail: Ownership & ARA/ARB limits */}
                            <div className="flex items-center justify-between gap-1 text-[clamp(8px,2.4vw,9.5px)] font-mono text-muted-foreground pt-1 border-t border-border/40">
                              <span className="truncate">Milik: <b className="text-emerald-600 dark:text-emerald-400 font-sans">{userOwnedLot} Lot</b> ({userOwnedLot * 100} Lbr)</span>
                              <span className="shrink-0">ARA: <b className="text-foreground">{upper.toLocaleString("id-ID")}</b> · ARB: <b className="text-foreground">{lower.toLocaleString("id-ID")}</b></span>
                            </div>
                          </div>

                          {/* 1.5. Order & Prediction Status Card (If already ordered) */}
                          {userStockOrders[stock.id] && (() => {
                            const existingOrder = userStockOrders[stock.id];
                            return (
                              <div className="p-3 rounded-2xl bg-emerald-500/[0.08] border border-emerald-500/30 space-y-2 shadow-2xs">
                                <div className="flex items-center justify-between">
                                  <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-300">
                                    <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />
                                    <span>Transaksi Selesai & Terekam (1x)</span>
                                  </div>
                                  <span className={cn(
                                    "px-2 py-0.5 rounded-full text-[10px] font-bold font-mono border",
                                    existingOrder.tipe === "BID"
                                      ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/40"
                                      : "bg-rose-500/20 text-rose-700 dark:text-rose-300 border-rose-500/40"
                                  )}>
                                    {existingOrder.tipe === "BID" ? "BELI (BID)" : "JUAL (ASK)"}
                                  </span>
                                </div>

                                <div className="grid grid-cols-2 gap-2 p-2 rounded-xl bg-card/90 border border-border/70 text-center font-mono">
                                  <div>
                                    <span className="text-[8.5px] text-muted-foreground uppercase font-sans block">Harga Tebak/Order</span>
                                    <span className="font-black text-xs text-foreground">
                                      Rp {existingOrder.harga.toLocaleString("id-ID")}
                                    </span>
                                  </div>
                                  <div>
                                    <span className="text-[8.5px] text-muted-foreground uppercase font-sans block">Jumlah</span>
                                    <span className="font-black text-xs text-foreground">
                                      {existingOrder.jumlah} Lot
                                    </span>
                                  </div>
                                </div>

                                <p className="text-[9.5px] text-muted-foreground text-center">
                                  Total: <b className="font-mono text-foreground">Rp {(existingOrder.harga * existingOrder.jumlah * 100).toLocaleString("id-ID")}</b> · Tercatat di order lelang & laporan
                                </p>
                              </div>
                            );
                          })()}

                          {/* 2. Live Price Chart (Compact & Smooth) */}
                          <div className="p-2 rounded-2xl bg-card/80 border border-border/70">
                            <div className="flex items-center justify-between px-1 mb-1 text-[9.5px]">
                              <span className="font-bold text-foreground flex items-center gap-1">
                                <span className="size-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                Grafik Harga Live ({stock.kodeSaham})
                              </span>
                              <span className="text-muted-foreground font-mono text-[8.5px]">
                                ARA: {upper.toLocaleString("id-ID")} · ARB: {lower.toLocaleString("id-ID")}
                              </span>
                            </div>
                            <div className="h-24 sm:h-28 w-full">
                              <PriceChart data={priceHistory} isUp={isPositive} compact={true} />
                            </div>
                          </div>

                          {/* 3. Order Execution Form Section */}
                          {userStockOrders[stock.id] ? (
                            <div className="p-3 rounded-2xl bg-muted/40 border border-border/70 text-center space-y-1">
                              <span className="text-xs font-bold text-foreground block">
                                Transaksi Saham Ini Sudah Dipilih
                              </span>
                              <p className="text-[10px] text-muted-foreground">
                                Aturan ronde ini memperbolehkan 1 transaksi (Jual atau Beli) per saham.
                              </p>
                            </div>
                          ) : (
                            <div className="p-2.5 rounded-2xl bg-card/80 border border-border/70 space-y-2">
                              {/* BID / ASK Switcher Buttons */}
                              <div className="grid grid-cols-2 p-0.5 rounded-xl bg-muted/60 dark:bg-zinc-900 border border-border/80 text-[11px] font-bold">
                                <button
                                  type="button"
                                  onClick={() => setOrderType("BID")}
                                  className={cn(
                                    "py-1.5 rounded-lg flex items-center justify-center gap-1.5 transition-all",
                                    orderType === "BID" 
                                      ? "bg-emerald-500 text-white shadow-xs" 
                                      : "text-muted-foreground hover:text-foreground"
                                  )}
                                >
                                  <ArrowDownToLine className="size-3.5" />
                                  <span>Beli (BID)</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setOrderType("ASK")}
                                  className={cn(
                                    "py-1.5 rounded-lg flex items-center justify-center gap-1.5 transition-all",
                                    orderType === "ASK" 
                                      ? "bg-rose-500 text-white shadow-xs" 
                                      : "text-muted-foreground hover:text-foreground"
                                  )}
                                >
                                  <ArrowUpFromLine className="size-3.5" />
                                  <span>Jual (ASK)</span>
                                </button>
                              </div>

                              {/* Kas & Ownership Bar */}
                              <div className="flex items-center justify-between text-[9.5px] text-muted-foreground px-0.5 font-mono">
                                <span>
                                  {orderType === "BID" 
                                    ? `Sisa Kas: Rp ${balance.toLocaleString("id-ID")} `
                                    : `Milik: ${userOwnedLot} Lot (${stock.kodeSaham})`
                                  }
                                </span>
                                <span>ARA/ARB: {lower.toLocaleString("id-ID")} – {upper.toLocaleString("id-ID")}</span>
                              </div>

                              {/* Form Input Nominal Harga & Jumlah Lot (Stacked Atas - Bawah) */}
                              <div className="space-y-2">
                                {/* 1. Input Harga Section */}
                                <div className="space-y-1">
                                  <div className="flex items-center justify-between text-[10px]">
                                    <span className="font-bold text-foreground">Harga Order / Prediksi (Rp)</span>
                                    <TickSizeBadge price={pNum} basePrice={baseP} />
                                  </div>
                                  
                                  <PriceInput
                                    value={orderPrice}
                                    onChange={setOrderPrice}
                                    basePrice={baseP}
                                    min={1}
                                    placeholder="0"
                                  />

                                  {/* Quick Price Chips */}
                                  <div className="flex items-center gap-1 pt-0.5 text-[9.5px] font-mono">
                                    <button
                                      type="button"
                                      onClick={() => setOrderPrice(String(modalStockPrice))}
                                      className="flex-1 py-1 px-1 rounded-lg bg-muted/60 hover:bg-muted border border-border/60 text-center font-medium active:scale-95 text-foreground"
                                    >
                                      Pasar
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setOrderPrice(String(upper))}
                                      className="flex-1 py-1 px-1 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 text-center font-bold active:scale-95"
                                    >
                                      ARA
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setOrderPrice(String(lower))}
                                      className="flex-1 py-1 px-1 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-600 dark:text-rose-400 text-center font-bold active:scale-95"
                                    >
                                      ARB
                                    </button>
                                  </div>
                                </div>

                                {/* 2. Input Lot Section */}
                                <div className="space-y-1">
                                  <div className="flex items-center justify-between text-[10px]">
                                    <span className="font-bold text-foreground">Jumlah Lot</span>
                                    <span className="text-[9px] text-muted-foreground font-mono">
                                      {orderType === "BID" 
                                        ? (pNum > 0 ? `Maks: ${Math.floor(balance / (pNum * 100))} Lot` : "") 
                                        : `Maks: ${userOwnedLot} Lot`
                                      }
                                    </span>
                                  </div>

                                  <div className="flex items-center rounded-xl border border-border/80 bg-background overflow-hidden h-9 px-1">
                                    <button
                                      type="button"
                                      onClick={() => setOrderLot(String(Math.max(1, (parseInt(orderLot) || 2) - 1)))}
                                      className="size-7 rounded-lg flex items-center justify-center hover:bg-muted text-muted-foreground active:scale-95 font-bold text-base"
                                    >
                                      -
                                    </button>
                                    <Input
                                      type="number"
                                      min="1"
                                      placeholder="0"
                                      value={orderLot}
                                      onChange={e => setOrderLot(e.target.value)}
                                      className="h-full border-0 text-center font-mono font-bold text-sm p-0 focus-visible:ring-0 shadow-none bg-transparent placeholder:text-muted-foreground/35"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => setOrderLot(String((parseInt(orderLot) || 0) + 1))}
                                      className="size-7 rounded-lg flex items-center justify-center hover:bg-muted text-muted-foreground active:scale-95 font-bold text-base"
                                    >
                                      +
                                    </button>
                                  </div>

                                  {/* Quick Lot Chips */}
                                  <div className="flex items-center gap-1 pt-0.5 text-[9.5px] font-mono">
                                    <button
                                      type="button"
                                      onClick={() => setOrderLot(String((lotNum || 0) + 1))}
                                      className="flex-1 py-1 px-1 rounded-lg bg-muted/60 hover:bg-muted border border-border/60 text-center font-medium active:scale-95 text-foreground"
                                    >
                                      +1
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setOrderLot(String((lotNum || 0) + 5))}
                                      className="flex-1 py-1 px-1 rounded-lg bg-muted/60 hover:bg-muted border border-border/60 text-center font-medium active:scale-95 text-foreground"
                                    >
                                      +5
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setOrderLot(String((lotNum || 0) + 10))}
                                      className="flex-1 py-1 px-1 rounded-lg bg-muted/60 hover:bg-muted border border-border/60 text-center font-medium active:scale-95 text-foreground"
                                    >
                                      +10
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (orderType === "BID") {
                                          if (pNum > 0) {
                                            const maxB = Math.floor(balance / (pNum * 100));
                                            if (maxB > 0) setOrderLot(String(maxB));
                                          }
                                        } else {
                                          if (userOwnedLot > 0) setOrderLot(String(userOwnedLot));
                                        }
                                      }}
                                      className="flex-1 py-1 px-1 rounded-lg bg-primary/10 hover:bg-primary/20 border border-primary/30 text-primary text-center font-bold active:scale-95"
                                    >
                                      Maks
                                    </button>
                                  </div>
                                </div>
                              </div>

                              {/* Transaction Summary Single Row */}
                              <div className="px-2.5 py-1 rounded-xl bg-muted/20 border border-border/50 flex items-center justify-between text-[9.5px] font-mono">
                                <div className="flex items-center gap-1">
                                  <span className="text-muted-foreground">Total:</span>
                                  <span className="font-bold text-foreground">
                                    Rp {totalEst.toLocaleString("id-ID")}
                                  </span>
                                </div>
                                {orderType === "BID" && (
                                  <div className="flex items-center gap-1">
                                    <span className="text-muted-foreground">Sisa:</span>
                                    <span className={cn("font-semibold", balance - totalEst >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400 font-bold")}>
                                      Rp {(balance - totalEst).toLocaleString("id-ID")}
                                    </span>
                                  </div>
                                )}
                              </div>

                              {/* Error validations */}
                              {(isPriceInvalid || isLotInvalid) && (
                                <p className="text-[9px] text-rose-600 dark:text-rose-400 font-medium px-0.5">
                                  {isPriceInvalid 
                                    ? (!isValidTickSize(pNum) ? `Harga harus kelipatan Rp ${getTickSize(pNum)}` : `Di luar batas (${lower.toLocaleString("id-ID")} – ${upper.toLocaleString("id-ID")})`)
                                    : (orderType === "ASK" ? `Lot melebihi milik (${userOwnedLot} lot)` : "Saldo kas tidak cukup")
                                  }
                                </p>
                              )}
                            </div>
                          )}

                          {/* 4. Real-Time Auction Order Book (Placed at bottom for variable depth queue) */}
                          <div className="p-2.5 rounded-2xl bg-card/80 border border-border/70 space-y-1.5 font-mono text-[9.5px]">
                            <div className="flex items-center justify-between px-1 text-[8.5px] text-muted-foreground">
                              <span className="font-bold text-foreground flex items-center gap-1">
                                <Activity className="size-3 text-primary" />
                                Order Book Lelang Real-Time
                              </span>
                              <span>Klik harga untuk salin</span>
                            </div>

                            <div className="grid grid-cols-2 divide-x divide-border/60">
                              {/* BID List */}
                              <div className="pr-1.5 space-y-0.5">
                                <div className="text-[8.5px] font-bold text-emerald-600 dark:text-emerald-400 flex items-center justify-between pb-0.5 border-b border-border/30">
                                  <span>BID (Beli)</span>
                                  <span>Lot</span>
                                </div>
                                {bids.length === 0 ? (
                                  <p className="text-[8.5px] text-muted-foreground text-center py-2">Belum ada bid</p>
                                ) : (
                                  [...bids].sort((a, b) => b.harga - a.harga).map(b => (
                                    <button
                                      key={b.id}
                                      type="button"
                                      onClick={() => setOrderPrice(String(b.harga))}
                                      className="relative w-full flex items-center justify-between py-0.5 px-1 rounded hover:bg-emerald-500/15 transition-colors overflow-hidden font-mono"
                                      title="Salin harga bid"
                                    >
                                      <div className="absolute inset-y-0 left-0 bg-emerald-500/10" style={{ width: `${(b.jumlah / (maxBid || 1)) * 100}%` }} />
                                      <span className="relative font-bold text-emerald-600 dark:text-emerald-400">Rp {b.harga.toLocaleString("id-ID")}</span>
                                      <span className="relative text-foreground font-semibold">{b.jumlah}L</span>
                                    </button>
                                  ))
                                )}
                              </div>

                              {/* ASK List */}
                              <div className="pl-1.5 space-y-0.5">
                                <div className="text-[8.5px] font-bold text-rose-600 dark:text-rose-400 flex items-center justify-between pb-0.5 border-b border-border/30">
                                  <span>ASK (Jual)</span>
                                  <span>Lot</span>
                                </div>
                                {asks.length === 0 ? (
                                  <p className="text-[8.5px] text-muted-foreground text-center py-2">Belum ada ask</p>
                                ) : (
                                  [...asks].sort((a, b) => a.harga - b.harga).map(a => (
                                    <button
                                      key={a.id}
                                      type="button"
                                      onClick={() => setOrderPrice(String(a.harga))}
                                      className="relative w-full flex items-center justify-between py-0.5 px-1 rounded hover:bg-rose-500/15 transition-colors overflow-hidden font-mono"
                                      title="Salin harga ask"
                                    >
                                      <div className="absolute inset-y-0 left-0 bg-rose-500/10" style={{ width: `${(a.jumlah / (maxAsk || 1)) * 100}%` }} />
                                      <span className="relative font-bold text-rose-600 dark:text-rose-400">Rp {a.harga.toLocaleString("id-ID")}</span>
                                      <span className="relative text-foreground font-semibold">{a.jumlah}L</span>
                                    </button>
                                  ))
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Bottom CTA Action Bar (Shrink-0) */}
                    {(() => {
                      const baseP = openingPrices[stock.id] || Number(stock?.basePrice || 0) || currentPrice;
                      const { upper, lower } = getAutoRejectionLimits(baseP);
                      const pNum = parseInt(orderPrice) || 0;
                      const lotNum = parseInt(orderLot) || 0;
                      const totalEst = pNum * (lotNum * 100);
                      const isPriceInvalid = pNum > 0 && (!isValidTickSize(pNum) || pNum > upper || pNum < lower);
                      const userOwnedLot = portfoliosMap[stock.id] || 0;
                      const isLotInvalid = lotNum > 0 && ((orderType === "ASK" && lotNum > userOwnedLot) || (orderType === "BID" && totalEst > balance));
                      const isAlreadyOrdered = !!userStockOrders[stock.id];

                      return (
                        <div className="flex items-center gap-2 pt-1.5 border-t border-border/40 shrink-0">
                          {isAlreadyOrdered ? (
                            <Button
                              onClick={() => {
                                const nextStock = stocks.find(s => !userStockOrders[s.id] && s.id !== stock.id) || stocks[(currentStockIdx + 1) % stocks.length];
                                if (nextStock && nextStock.id !== stock.id) {
                                  selectStock(nextStock);
                                } else {
                                  handleCloseOrderModal();
                                }
                              }}
                              className="flex-1 h-10 sm:h-11 rounded-2xl bg-primary text-primary-foreground font-bold text-xs sm:text-sm shadow-md transition-all active:scale-[0.98] min-h-[42px] flex items-center justify-center gap-1.5"
                            >
                              <SkipForward className="size-3.5" />
                              <span>{stocks.some(s => !userStockOrders[s.id] && s.id !== stock.id) ? "Lanjut ke Saham Berikutnya ›" : "Selesai (Semua Saham Terorder)"}</span>
                            </Button>
                          ) : (
                            <Button
                              onClick={handlePlaceOrder}
                              disabled={isPriceInvalid || isLotInvalid || lotNum <= 0 || pNum <= 0}
                              className={cn(
                                "flex-1 h-10 sm:h-11 rounded-2xl text-white font-bold text-xs sm:text-sm shadow-md transition-all active:scale-[0.98] min-h-[42px] flex items-center justify-center gap-1.5",
                                orderType === "BID"
                                  ? "bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-600 shadow-emerald-500/20"
                                  : "bg-gradient-to-r from-rose-600 to-rose-500 hover:from-rose-500 hover:to-rose-600 shadow-rose-500/20"
                              )}
                            >
                              <Sparkles className="size-3.5" />
                              <span>
                                {orderType === "BID" 
                                  ? `Kirim Order Beli (${lotNum > 0 ? `${lotNum} Lot` : "BID"})` 
                                  : `Kirim Order Jual (${lotNum > 0 ? `${lotNum} Lot` : "ASK"})`
                                }
                              </span>
                            </Button>
                          )}

                          {(() => {
                            const nextStock = stocks[(currentStockIdx + 1) % stocks.length];
                            return (
                              <Button
                                variant="outline"
                                type="button"
                                onClick={() => {
                                  if (nextStock) selectStock(nextStock);
                                }}
                                className="h-10 sm:h-11 px-3 rounded-2xl text-xs font-semibold text-muted-foreground hover:text-foreground min-h-[42px] shrink-0 active:scale-95"
                                title="Lewati ke Saham Berikutnya"
                              >
                                <SkipForward className="size-3.5 mr-1" />
                                <span>Lewati ›</span>
                              </Button>
                            );
                          })()}
                        </div>
                      );
                    })()}
                  </div>
                </div>
              )}
            </div>

          {/* ══════════════════════════════════════════════════════════
              2. DESKTOP VIEW (hidden md:block): Modern Minimalist Workstation or Catalog
             ══════════════════════════════════════════════════════════ */}
          <div className="hidden md:block space-y-4">
            {!stock ? (
              /* A. DESKTOP STOCK CATALOG */
              <div className="space-y-4">
                {/* Desktop Summary Hero Banner */}
                <div className="rounded-3xl border border-border/80 bg-gradient-to-br from-card via-card/95 to-emerald-500/5 p-5 shadow-xs flex items-center justify-between gap-6">
                  <div className="space-y-1.5 max-w-xl">
                    <div className="flex items-center gap-2.5">
                      <span className="relative flex size-3 shrink-0">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                        <span className="relative inline-flex rounded-full size-3 bg-emerald-500" />
                      </span>
                      <span className="font-extrabold text-base text-foreground">
                        Pasar Perdagangan Aktif
                      </span>
                      <span className="px-2.5 py-0.5 rounded-full border font-mono font-bold text-xs bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400">
                        {Object.keys(userStockOrders).length}/{stocks.length} Saham Terorder
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      Setiap peserta dapat memilih untuk Jual atau Beli tepat 1 kali pada setiap saham yang tersedia. Harga yang Anda tentukan menjadi order aktif sekaligus harga prediksi Anda yang tersimpan di sistem & terekam di laporan.
                    </p>
                  </div>

                  {/* Right: Order Progress & Financial Balance Cards */}
                  <div className="flex items-center gap-4 shrink-0">
                    {stocks.length > 0 && (
                      <div className="p-3 rounded-2xl bg-card border border-border/80 min-w-[200px] space-y-1.5 shadow-2xs">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-[10px] uppercase font-semibold text-muted-foreground">Progres Order (1x/Saham)</span>
                          <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                            {Math.round((Object.keys(userStockOrders).length / stocks.length) * 100)}%
                          </span>
                        </div>
                        <div className="flex items-center gap-1 w-full">
                          {stocks.map(s => {
                            const isDone = !!userStockOrders[s.id];
                            return (
                              <div
                                key={s.id}
                                className={cn(
                                  "h-1.5 flex-1 rounded-full transition-all duration-300",
                                  isDone ? "bg-emerald-500 shadow-xs" : "bg-muted dark:bg-zinc-800"
                                )}
                              />
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="flex items-center gap-3 font-mono">
                      <div className="p-3 rounded-2xl bg-muted/40 border border-border/70 min-w-[150px]">
                        <span className="text-[10px] uppercase font-sans font-semibold text-muted-foreground block">
                          Kas Tersedia
                        </span>
                        <span className="font-extrabold text-sm sm:text-base text-foreground truncate block">
                          Rp {balance.toLocaleString("id-ID")}
                        </span>
                      </div>
                      <div className="p-3 rounded-2xl bg-muted/40 border border-border/70 min-w-[150px] text-right">
                        <span className="text-[10px] uppercase font-sans font-semibold text-muted-foreground block">
                          Nilai Portofolio
                        </span>
                        <span className="font-extrabold text-sm sm:text-base text-emerald-600 dark:text-emerald-400 truncate block">
                          Rp {totalStockValue.toLocaleString("id-ID")}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Section Title */}
                <div className="flex items-center justify-between px-1">
                  <div className="flex items-center gap-2">
                    <h3 className="font-bold text-sm text-foreground">
                      Daftar Saham Perdagangan ({stocks.length})
                    </h3>
                    <span className="text-xs text-muted-foreground">
                      · Klik kartu saham untuk membuka terminal, memantau grafik live, dan mengirimkan 1 transaksi (Jual atau Beli)
                    </span>
                  </div>
                </div>

                {/* 3-Column Desktop Stock Cards Grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {stocks.map(s => {
                    const safeKode = (s as any).kodeSaham || (s as any).kode || "N/A";
                    const safeNama = (s as any).namaSaham || (s as any).nama || "Tidak ada data";
                    const meta = getMeta(safeKode);
                    const lastP = lastPrices[s.id] || openingPrices[s.id] || Number(s.basePrice) || 1000;
                    const openP = openingPrices[s.id] || Number(s.basePrice) || lastP;
                    const chg = openP > 0 ? ((lastP - openP) / openP) * 100 : 0;
                    const userLot = portfoliosMap[s.id] || 0;
                    const isPositive = chg >= 0;
                    const existingOrder = userStockOrders[s.id];
                    const isOrdered = !!existingOrder || ordersPlacedMap[s.id] === true;
                    const baseP = openingPrices[s.id] || Number(s.basePrice) || lastP;
                    const { upper, lower } = getAutoRejectionLimits(baseP);

                    return (
                      <div
                        key={s.id}
                        className={cn(
                          "group relative rounded-3xl border bg-card p-5 shadow-xs hover:shadow-md transition-all duration-200 flex flex-col justify-between gap-4",
                          isOrdered
                            ? "border-emerald-500/30 bg-emerald-500/[0.02]"
                            : "border-border/80 hover:border-emerald-500/50"
                        )}
                      >
                        {/* Top: Identity, Sector, Description */}
                        <div className="space-y-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="flex size-11 items-center justify-center rounded-2xl bg-gradient-to-br from-primary/15 to-primary/5 text-primary font-mono font-black text-sm shrink-0 border border-primary/20 group-hover:scale-105 transition-transform shadow-2xs">
                                {safeKode}
                              </div>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <h4 className="font-extrabold text-sm text-foreground group-hover:text-primary transition-colors truncate">
                                    {safeKode}
                                  </h4>
                                  <span className={cn(
                                    "text-[8.5px] px-2 py-0.5 rounded-full border font-semibold shrink-0",
                                    sektorWarna[meta.sektor] || "bg-muted text-muted-foreground border-border/60"
                                  )}>
                                    {meta.sektor}
                                  </span>
                                </div>
                                <p className="text-xs text-muted-foreground truncate">{safeNama}</p>
                              </div>
                            </div>

                            {existingOrder ? (
                              <span className={cn(
                                "px-2.5 py-1 rounded-full border font-mono font-bold text-[10.5px] shrink-0 flex items-center gap-1",
                                existingOrder.tipe === "BID"
                                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400"
                                  : "bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-400"
                              )}>
                                <CheckCircle2 className="size-3.5" />
                                <span>{existingOrder.tipe === "BID" ? "Beli" : "Jual"} {existingOrder.jumlah}L @ Rp {existingOrder.harga.toLocaleString("id-ID")}</span>
                              </span>
                            ) : (
                              <span className="px-2.5 py-0.5 rounded-full bg-muted/60 border border-border/60 text-muted-foreground font-bold text-[10px] shrink-0">
                                Belum Terorder
                              </span>
                            )}
                          </div>

                          <p className="text-[11.5px] text-muted-foreground line-clamp-2 leading-relaxed">
                            {meta.deskripsi}
                          </p>
                        </div>

                        {/* Middle: Historical Price Strip (t-3 | t-2 | t-1 Acuan Utama) */}
                        <div className="p-3 rounded-2xl bg-muted/30 border border-border/60 space-y-2">
                          <div className="flex items-center justify-between gap-2 font-mono">
                            <div className="grid grid-cols-3 gap-2 flex-1">
                              <div>
                                <span className="text-[8.5px] font-sans font-semibold text-muted-foreground uppercase block">
                                  Harga t-3
                                </span>
                                <span className="font-bold text-xs text-muted-foreground">
                                  Rp {Number(s.priceT3 ?? s.basePrice).toLocaleString("id-ID")}
                                </span>
                              </div>
                              <div>
                                <span className="text-[8.5px] font-sans font-semibold text-muted-foreground uppercase block">
                                  Harga t-2
                                </span>
                                <span className="font-bold text-xs text-muted-foreground">
                                  Rp {Number(s.priceT2 ?? s.basePrice).toLocaleString("id-ID")}
                                </span>
                              </div>
                              <div className="text-right pr-1">
                                <span className="text-[8.5px] font-sans font-bold text-primary uppercase block">
                                  Harga t-1 (H-1)
                                </span>
                                <span className="font-black text-sm text-foreground">
                                  Rp {lastP.toLocaleString("id-ID")}
                                </span>
                              </div>
                            </div>

                            <div className={cn(
                              "px-2 py-1 rounded-xl text-[11px] font-bold border flex items-center gap-0.5 shrink-0",
                              isPositive ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400" : "bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-400"
                            )}>
                              {isPositive ? <TrendingUp className="size-3" /> : <TrendingDown className="size-3" />}
                              <span>{isPositive ? "+" : ""}{chg.toFixed(1)}%</span>
                            </div>
                          </div>
                          <div className="flex items-center justify-between pt-1 border-t border-border/40 text-[10.5px] text-muted-foreground font-mono">
                            <span>ARA: <b className="text-foreground">Rp {upper.toLocaleString("id-ID")}</b></span>
                            <span>·</span>
                            <span>ARB: <b className="text-foreground">Rp {lower.toLocaleString("id-ID")}</b></span>
                          </div>
                        </div>

                        {/* Bottom: Portfolio Info & CTA Button */}
                        <div className="space-y-2 pt-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-muted-foreground font-medium text-[11px]">Kepemilikan:</span>
                            <span className={cn("font-mono font-bold", userLot > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground")}>
                              {userLot > 0 ? `${userLot} Lot (${(userLot * 100).toLocaleString("id-ID")} Lbr)` : "0 Lot"}
                            </span>
                          </div>

                          <Button
                            onClick={() => selectStock(s)}
                            className={cn(
                              "w-full h-11 rounded-2xl font-bold text-xs shadow-md active:scale-[0.98] min-h-[44px] flex items-center justify-center gap-2 group-hover:shadow-lg transition-all",
                              existingOrder
                                ? "bg-muted hover:bg-muted/80 text-foreground border border-border/80"
                                : "bg-gradient-to-r from-primary to-primary/90 hover:from-primary/90 hover:to-primary text-primary-foreground shadow-primary/20"
                            )}
                          >
                            <Zap className="size-4 fill-current" />
                            <span>
                              {existingOrder 
                                ? `Lihat Detail Order ${safeKode} ›`
                                : `Pilih Beli / Jual ${safeKode} ›`
                              }
                            </span>
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              /* B. DESKTOP WORKSTATION (KEMBALI KE DAFTAR SAHAM & 12-COL GRID) */
              (() => {
                const activeStock = stock;
                const safeKode = (activeStock as any).kodeSaham || (activeStock as any).kode || "N/A";
                const safeNama = (activeStock as any).namaSaham || (activeStock as any).nama || "";
                const meta = getMeta(safeKode);
                const activeStockPrice = (currentPrice > 0 ? currentPrice : null) || lastPrices[activeStock.id] || openingPrices[activeStock.id] || Number(activeStock.basePrice) || 1000;
                const openP = openingPrices[activeStock.id] || Number(activeStock.basePrice) || activeStockPrice;
                const chg = openP > 0 ? ((activeStockPrice - openP) / openP) * 100 : 0;
                const isPositive = chg >= 0;
                const userLot = portfoliosMap[activeStock.id] || 0;
                const baseP = openingPrices[activeStock.id] || Number(activeStock.basePrice) || activeStockPrice;
                const { upper, lower } = getAutoRejectionLimits(baseP);

                const pNum = parseInt(orderPrice) || 0;
                const lotNum = parseInt(orderLot) || 0;
                const totalEst = pNum * (lotNum * 100);
                const isPriceInvalid = pNum > 0 && (!isValidTickSize(pNum) || pNum > upper || pNum < lower);
                const isLotInvalid = lotNum > 0 && phase === "TRADING" && ((orderType === "ASK" && lotNum > userLot) || (orderType === "BID" && totalEst > balance));

                return (
                  <div className="space-y-4">
                    {/* Top Navigation & Stock Switcher Bar */}
                    <div className="flex items-center justify-between gap-3 p-1.5 rounded-2xl bg-card/80 border border-border/70 backdrop-blur-md shadow-2xs">
                      <div className="flex items-center gap-2 overflow-x-auto pb-0.5 max-w-[70%]">
                        {/* Back to Catalog Button */}
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setStock(null);
                            setSelectedId(null);
                          }}
                          className="h-8 px-2.5 rounded-xl text-xs font-bold text-muted-foreground hover:text-foreground hover:bg-muted/80 flex items-center gap-1.5 shrink-0 border border-border/60"
                        >
                          <ChevronLeft className="size-4" />
                          <span>Daftar Saham</span>
                        </Button>

                        <div className="h-4 w-px bg-border/80 shrink-0" />

                        {stocks.map(s => {
                          const isCur = activeStock.id === s.id;
                          const sKode = (s as any).kodeSaham || (s as any).kode || "N/A";
                          const sMeta = getMeta(sKode);
                          const sLastP = lastPrices[s.id] || openingPrices[s.id] || Number(s.basePrice) || 1000;
                          const sOpenP = openingPrices[s.id] || Number(s.basePrice) || sLastP;
                          const sChg = sOpenP > 0 ? ((sLastP - sOpenP) / sOpenP) * 100 : 0;
                          const sOrdered = ordersPlacedMap[s.id] === true;
                          const sUserLot = portfoliosMap[s.id] || 0;

                          return (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => selectStock(s)}
                              className={cn(
                                "px-3 py-1.5 rounded-xl text-xs transition-all flex items-center gap-2 shrink-0 font-mono",
                                isCur
                                  ? "bg-primary/10 text-primary font-bold border border-primary/30 shadow-xs ring-1 ring-primary/20"
                                  : "text-muted-foreground hover:text-foreground hover:bg-muted/50 border border-transparent"
                              )}
                            >
                              <span className="font-bold">{sKode}</span>
                              <span className="text-[11px] font-sans text-foreground">Rp {sLastP.toLocaleString("id-ID")}</span>
                              <span className={cn("text-[9.5px] font-sans font-semibold", sChg >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>
                                {sChg >= 0 ? "+" : ""}{sChg.toFixed(1)}%
                              </span>
                              {sOrdered ? (
                                <span className="size-1.5 rounded-full bg-emerald-500" title="Sudah diorder" />
                              ) : sUserLot > 0 ? (
                                <span className="text-[9.5px] text-emerald-600 dark:text-emerald-400 font-sans font-bold">({sUserLot}L)</span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>

                      {/* Right Metrics Quick Pill */}
                      <div className="flex items-center gap-3 pr-2 text-xs font-mono shrink-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-muted-foreground font-sans text-[11px]">Kas:</span>
                          <span className="font-bold text-foreground">Rp {balance.toLocaleString("id-ID")}</span>
                        </div>
                        <span className="text-border">|</span>
                        <div className="flex items-center gap-1.5">
                          <span className="text-muted-foreground font-sans text-[11px]">Portofolio:</span>
                          <span className="font-bold text-emerald-600 dark:text-emerald-400">Rp {totalStockValue.toLocaleString("id-ID")}</span>
                        </div>
                      </div>
                    </div>

                    {/* Active Stock Identity & Live Price Ribbon */}
                    <div className="flex items-center justify-between px-5 py-3.5 rounded-3xl bg-gradient-to-r from-card via-card/95 to-muted/20 border border-border/80 shadow-xs">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="flex size-11 items-center justify-center rounded-2xl bg-gradient-to-br from-primary/15 to-primary/5 text-primary font-mono font-black text-sm border border-primary/25 shadow-2xs">
                          {safeKode}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <h2 className="font-extrabold text-base text-foreground truncate">{safeNama}</h2>
                            <span className={cn(
                              "text-[8.5px] px-2 py-0.5 rounded-full border font-semibold",
                              sektorWarna[meta.sektor] || "bg-muted text-muted-foreground"
                            )}>
                              {meta.sektor}
                            </span>
                          </div>
                          <p className="text-xs text-muted-foreground truncate max-w-md">{meta.deskripsi}</p>
                        </div>
                      </div>

                      {/* Side-by-Side Historical & Closing Reference Prices (t-3 | t-2 | t-1 Acuan Utama paling kanan) */}
                      <div className="flex flex-wrap items-center gap-3 sm:gap-4 shrink-0 font-mono text-right">
                        <div className="flex items-center gap-3 sm:gap-4 px-3.5 py-2 rounded-2xl bg-muted/40 border border-border/60">
                          <div className="text-right pr-3 sm:pr-4 border-r border-border/60">
                            <div className="text-[9.5px] uppercase tracking-wider text-muted-foreground font-sans font-semibold">
                              Harga t-3
                            </div>
                            <div className="text-sm sm:text-base font-bold text-muted-foreground">
                              Rp {Number(activeStock.priceT3 ?? activeStock.basePrice).toLocaleString("id-ID")}
                            </div>
                          </div>
                          <div className="text-right pr-3 sm:pr-4 border-r border-border/60">
                            <div className="text-[9.5px] uppercase tracking-wider text-muted-foreground font-sans font-semibold">
                              Harga t-2
                            </div>
                            <div className="text-sm sm:text-base font-bold text-muted-foreground">
                              Rp {Number(activeStock.priceT2 ?? activeStock.basePrice).toLocaleString("id-ID")}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="text-[10px] uppercase tracking-wider text-primary font-sans font-bold">
                              Harga Penutupan (t-1)
                            </div>
                            <div className="text-xl sm:text-2xl font-black text-foreground">
                              Rp {activeStockPrice.toLocaleString("id-ID")}
                            </div>
                          </div>
                        </div>

                        <div className={cn(
                          "px-3 py-1 rounded-xl text-xs font-bold border flex items-center gap-1 shrink-0",
                          isPositive ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400" : "bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-400"
                        )}>
                          {isPositive ? <TrendingUp className="size-3.5" /> : <TrendingDown className="size-3.5" />}
                          <span>{isPositive ? "+" : ""}{chg.toFixed(2)}%</span>
                        </div>
                      </div>
                    </div>

                    {/* 12-Column Main Workstation Grid: Left Chart & Orderbook (7 Col) | Right Order Hub (5 Col) */}
                    <div className="grid grid-cols-12 gap-5 items-start">
                      {/* Left Column (7/12): Live Chart & Live Orderbook */}
                      <div className="col-span-12 lg:col-span-7 space-y-4">
                        {/* Big Live Price Chart */}
                        <Card className="border-border/80 bg-card/90 shadow-xs rounded-3xl overflow-hidden">
                          <CardHeader className="py-3 px-5 border-b border-border/50 bg-muted/20 flex flex-row items-center justify-between">
                            <div className="flex items-center gap-2">
                              <span className="size-2 rounded-full bg-emerald-500 animate-pulse" />
                              <CardTitle className="text-xs font-bold text-foreground">
                                Grafik Harga Live ({safeKode})
                              </CardTitle>
                            </div>
                            <div className="text-[11px] font-mono text-muted-foreground flex items-center gap-2">
                              <span>ARA: <b className="text-foreground">Rp {upper.toLocaleString("id-ID")}</b></span>
                              <span>·</span>
                              <span>ARB: <b className="text-foreground">Rp {lower.toLocaleString("id-ID")}</b></span>
                            </div>
                          </CardHeader>
                          <CardContent className="p-4">
                            <div className="h-60 w-full">
                              <PriceChart data={priceHistory} isUp={isPositive} compact={false} />
                            </div>
                          </CardContent>
                        </Card>

                        {/* Live Auction Order Book */}
                        <Card className="border-border/80 bg-card/90 shadow-xs rounded-3xl overflow-hidden">
                          <CardHeader className="py-3 px-5 border-b border-border/50 bg-muted/20 flex flex-row items-center justify-between">
                            <CardTitle className="text-xs font-bold text-foreground flex items-center gap-2">
                              <Activity className="size-3.5 text-primary" />
                              <span>Order Book Lelang Real-Time</span>
                            </CardTitle>
                            <span className="text-[10px] text-muted-foreground">Klik harga untuk memasukkan ke formulir</span>
                          </CardHeader>
                          <CardContent className="p-0">
                            <div className="grid grid-cols-2 divide-x divide-border/60">
                              {/* BID Column */}
                              <div className="p-3.5 space-y-1.5">
                                <div className="flex items-center justify-between text-xs font-bold text-emerald-600 dark:text-emerald-400 pb-1 border-b border-border/40">
                                  <span className="flex items-center gap-1"><ArrowDownToLine className="size-3" /> Antrean Beli (BID)</span>
                                  <span>Lot</span>
                                </div>
                                <div className="space-y-1">
                                  {bids.length === 0 ? (
                                    <p className="text-xs text-muted-foreground py-6 text-center">Belum ada antrean bid</p>
                                  ) : (
                                    [...bids].sort((a, b) => b.harga - a.harga).slice(0, 7).map(b => (
                                      <button
                                        key={b.id}
                                        type="button"
                                        onClick={() => setOrderPrice(String(b.harga))}
                                        className="relative w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs overflow-hidden hover:bg-emerald-500/15 transition-colors font-mono group"
                                        title="Klik untuk salin harga"
                                      >
                                        <div className="absolute inset-y-0 left-0 bg-emerald-500/10 group-hover:bg-emerald-500/20 transition-colors" style={{ width: `${(b.jumlah / maxBid) * 100}%` }} />
                                        <span className="relative font-bold text-emerald-600 dark:text-emerald-400">Rp {b.harga.toLocaleString("id-ID")}</span>
                                        <span className="relative text-foreground font-semibold">{b.jumlah} L</span>
                                      </button>
                                    ))
                                  )}
                                </div>
                              </div>

                              {/* ASK Column */}
                              <div className="p-3.5 space-y-1.5">
                                <div className="flex items-center justify-between text-xs font-bold text-rose-600 dark:text-rose-400 pb-1 border-b border-border/40">
                                  <span className="flex items-center gap-1"><ArrowUpFromLine className="size-3" /> Antrean Jual (ASK)</span>
                                  <span>Lot</span>
                                </div>
                                <div className="space-y-1">
                                  {asks.length === 0 ? (
                                    <p className="text-xs text-muted-foreground py-6 text-center">Belum ada antrean ask</p>
                                  ) : (
                                    [...asks].sort((a, b) => a.harga - b.harga).slice(0, 7).map(a => (
                                      <button
                                        key={a.id}
                                        type="button"
                                        onClick={() => setOrderPrice(String(a.harga))}
                                        className="relative w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs overflow-hidden hover:bg-rose-500/15 transition-colors font-mono group"
                                        title="Klik untuk salin harga"
                                      >
                                        <div className="absolute inset-y-0 left-0 bg-rose-500/10 group-hover:bg-rose-500/20 transition-colors" style={{ width: `${(a.jumlah / maxAsk) * 100}%` }} />
                                        <span className="relative font-bold text-rose-600 dark:text-rose-400">Rp {a.harga.toLocaleString("id-ID")}</span>
                                        <span className="relative text-foreground font-semibold">{a.jumlah} L</span>
                                      </button>
                                    ))
                                  )}
                                </div>
                              </div>
                            </div>
                          </CardContent>
                        </Card>
                      </div>

                      {/* Right Column (5/12): Order Execution Panel or Completed Order Card */}
                      <div className="col-span-12 lg:col-span-5 space-y-4">
                        {userStockOrders[activeStock.id] ? (() => {
                          const existingOrder = userStockOrders[activeStock.id];
                          const remainingUnordered = stocks.filter(s => !userStockOrders[s.id] && s.id !== activeStock.id);
                          return (
                            <Card className="border border-emerald-500/40 bg-card/95 shadow-sm rounded-3xl overflow-hidden">
                              <CardHeader className="py-3 px-5 border-b border-emerald-500/20 bg-emerald-500/10 flex flex-row items-center justify-between">
                                <CardTitle className="text-xs font-bold flex items-center gap-2 text-emerald-700 dark:text-emerald-300">
                                  <CheckCircle2 className="size-4 text-emerald-500" />
                                  <span>Transaksi Selesai & Terekam ({safeKode})</span>
                                </CardTitle>
                                <span className={cn(
                                  "px-2.5 py-0.5 rounded-full font-mono font-bold text-[10.5px] border",
                                  existingOrder.tipe === "BID"
                                    ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                                    : "bg-rose-500/20 text-rose-700 dark:text-rose-300 border-rose-500/30"
                                )}>
                                  {existingOrder.tipe === "BID" ? "BELI (BID)" : "JUAL (ASK)"}
                                </span>
                              </CardHeader>
                              <CardContent className="p-5 space-y-4">
                                <div className="grid grid-cols-3 gap-3 p-3.5 rounded-2xl bg-muted/40 border border-border/70 text-center font-mono">
                                  <div>
                                    <span className="text-[10px] text-muted-foreground uppercase font-sans block">Aksi Terpilih</span>
                                    <span className={cn(
                                      "font-black text-sm",
                                      existingOrder.tipe === "BID" ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                                    )}>
                                      {existingOrder.tipe === "BID" ? "BELI" : "JUAL"}
                                    </span>
                                  </div>
                                  <div>
                                    <span className="text-[10px] text-muted-foreground uppercase font-sans block">Harga Tebak/Order</span>
                                    <span className="font-black text-sm text-foreground">
                                      Rp {existingOrder.harga.toLocaleString("id-ID")}
                                    </span>
                                  </div>
                                  <div>
                                    <span className="text-[10px] text-muted-foreground uppercase font-sans block">Jumlah</span>
                                    <span className="font-black text-sm text-foreground">
                                      {existingOrder.jumlah} Lot
                                    </span>
                                  </div>
                                </div>

                                <div className="p-3.5 rounded-2xl bg-background/80 border border-border/50 text-xs font-mono space-y-1.5">
                                  <div className="flex justify-between items-center">
                                    <span className="text-muted-foreground font-sans">Total Nilai Transaksi:</span>
                                    <b className="text-foreground text-sm">
                                      Rp {(existingOrder.harga * existingOrder.jumlah * 100).toLocaleString("id-ID")}
                                    </b>
                                  </div>
                                  <div className="flex justify-between items-center pt-1 border-t border-border/40 font-sans">
                                    <span className="text-muted-foreground text-[11px]">Status Antrean:</span>
                                    <b className="text-emerald-600 dark:text-emerald-400 text-xs">Masuk Antrean (Eksekusi Akhir Sesi)</b>
                                  </div>
                                </div>

                                <p className="text-[11px] text-muted-foreground text-center">
                                  Order Anda telah masuk antrean sesuai urutan waktu (FIFO). Hasil pencocokan transaksi (match/tidak match) akan diumumkan saat waktu 2 menit berakhir.
                                </p>

                                {remainingUnordered.length > 0 ? (
                                  <Button
                                    onClick={() => {
                                      const nextStock = remainingUnordered[0];
                                      if (nextStock) selectStock(nextStock);
                                    }}
                                    className="w-full h-11 rounded-2xl font-bold text-xs bg-primary text-primary-foreground shadow-md hover:bg-primary/90 flex items-center justify-center gap-2 active:scale-[0.98]"
                                  >
                                    <SkipForward className="size-4" />
                                    <span>Lanjut ke Saham Berikutnya ({remainingUnordered.length} tersisa) ›</span>
                                  </Button>
                                ) : (
                                  <div className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-center font-bold text-xs text-emerald-700 dark:text-emerald-300">
                                    ✓ Semua {stocks.length} saham telah selesai Anda transaksikan untuk ronde ini.
                                  </div>
                                )}
                              </CardContent>
                            </Card>
                          );
                        })() : (
                          /* Order Execution Card */
                          <Card className={cn(
                            "border rounded-3xl bg-card/95 shadow-sm transition-all duration-300",
                            orderType === "BID" ? "border-emerald-500/30 dark:border-emerald-500/25" : "border-rose-500/30 dark:border-rose-500/25"
                          )}>
                            <CardHeader className="py-3 px-5 border-b border-border/50 bg-muted/20">
                              <CardTitle className="text-xs font-bold flex items-center justify-between">
                                <div className="flex items-center gap-2">
                                  {orderType === "BID" ? <ArrowDownToLine className="size-4 text-emerald-500" /> : <ArrowUpFromLine className="size-4 text-rose-500" />}
                                  <span>Eksekusi Order & Tebakan Harga ({safeKode})</span>
                                </div>
                                <span className="text-[10px] font-mono text-muted-foreground bg-background/80 px-2 py-0.5 rounded-lg border border-border/50">
                                  Milik: <b className="text-foreground">{userLot} Lot</b>
                                </span>
                              </CardTitle>
                            </CardHeader>

                            <CardContent className="p-5 space-y-4">
                              {/* Segmented BID / ASK Tabs */}
                              <div className="grid grid-cols-2 p-1 rounded-2xl border border-border/80 bg-muted/50 text-xs font-bold">
                                <button
                                  type="button"
                                  onClick={() => setOrderType("BID")}
                                  className={cn(
                                    "py-2 rounded-xl flex items-center justify-center gap-1.5 transition-all",
                                    orderType === "BID" 
                                      ? "bg-emerald-500 text-white shadow-md shadow-emerald-500/20" 
                                      : "text-muted-foreground hover:text-foreground"
                                  )}
                                >
                                  <ArrowDownToLine className="size-3.5" />
                                  <span>Beli (BID)</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setOrderType("ASK")}
                                  className={cn(
                                    "py-2 rounded-xl flex items-center justify-center gap-1.5 transition-all",
                                    orderType === "ASK" 
                                      ? "bg-rose-500 text-white shadow-md shadow-rose-500/20" 
                                      : "text-muted-foreground hover:text-foreground"
                                  )}
                                >
                                  <ArrowUpFromLine className="size-3.5" />
                                  <span>Jual (ASK)</span>
                                </button>
                              </div>

                              {/* Order Price Section */}
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between text-xs">
                                  <span className="font-bold text-foreground">Harga Order / Prediksi (Rp)</span>
                                  <TickSizeBadge price={pNum} basePrice={baseP} />
                                </div>

                                <PriceInput
                                  value={orderPrice}
                                  onChange={setOrderPrice}
                                  basePrice={baseP}
                                  min={1}
                                  placeholder="0"
                                />

                                {/* Quick Price Chips */}
                                <div className="flex items-center gap-1.5 pt-0.5 text-xs font-mono">
                                  <button
                                    type="button"
                                    onClick={() => setOrderPrice(String(activeStockPrice))}
                                    className="px-2.5 py-1 rounded-lg bg-muted/60 hover:bg-muted border border-border/60 text-foreground font-medium"
                                  >
                                    Pasar ({activeStockPrice.toLocaleString("id-ID")})
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setOrderPrice(String(upper))}
                                    className="px-2.5 py-1 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 font-bold"
                                  >
                                    ARA
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setOrderPrice(String(lower))}
                                    className="px-2.5 py-1 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-600 dark:text-rose-400 font-bold"
                                  >
                                    ARB
                                  </button>
                                </div>
                              </div>

                              {/* Order Lot Section */}
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between text-xs">
                                  <span className="font-bold text-foreground">Jumlah Lot</span>
                                  <span className="text-muted-foreground font-mono text-[11px]">
                                    {orderType === "BID" 
                                      ? (pNum > 0 ? `Maks Beli: ${Math.floor(balance / (pNum * 100))} Lot` : "") 
                                      : `Maks Jual: ${userLot} Lot`
                                    }
                                  </span>
                                </div>

                                <div className="flex items-center rounded-2xl border border-border/80 bg-background overflow-hidden h-10 px-1">
                                  <button
                                    type="button"
                                    onClick={() => setOrderLot(String(Math.max(1, (parseInt(orderLot) || 2) - 1)))}
                                    className="size-8 rounded-xl flex items-center justify-center hover:bg-muted text-muted-foreground active:scale-95 text-base font-bold"
                                  >
                                    -
                                  </button>
                                  <Input
                                    type="number"
                                    min="1"
                                    placeholder="0"
                                    value={orderLot}
                                    onChange={e => setOrderLot(e.target.value)}
                                    className="h-full border-0 text-center font-mono font-bold text-sm p-0 focus-visible:ring-0 shadow-none bg-transparent placeholder:text-muted-foreground/35"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => setOrderLot(String((parseInt(orderLot) || 0) + 1))}
                                    className="size-8 rounded-xl flex items-center justify-center hover:bg-muted text-muted-foreground active:scale-95 text-base font-bold"
                                  >
                                    +
                                  </button>
                                </div>

                                {/* Quick Lot Chips */}
                                <div className="flex items-center gap-1.5 pt-0.5 text-xs font-mono">
                                  <button type="button" onClick={() => setOrderLot(String((lotNum || 0) + 1))} className="px-2.5 py-1 rounded-lg bg-muted/60 hover:bg-muted border border-border/60">+1</button>
                                  <button type="button" onClick={() => setOrderLot(String((lotNum || 0) + 5))} className="px-2.5 py-1 rounded-lg bg-muted/60 hover:bg-muted border border-border/60">+5</button>
                                  <button type="button" onClick={() => setOrderLot(String((lotNum || 0) + 10))} className="px-2.5 py-1 rounded-lg bg-muted/60 hover:bg-muted border border-border/60">+10</button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (orderType === "BID") {
                                        if (pNum > 0) setOrderLot(String(Math.floor(balance / (pNum * 100))));
                                      } else {
                                        if (userLot > 0) setOrderLot(String(userLot));
                                      }
                                    }}
                                    className="px-3 py-1 rounded-lg bg-primary/10 hover:bg-primary/20 border border-primary/30 text-primary font-bold ml-auto"
                                  >
                                    Maks
                                  </button>
                                </div>
                              </div>

                              {/* Transaction Calculation Box */}
                              <div className="p-3.5 rounded-2xl bg-muted/40 border border-border/70 space-y-1.5 text-xs font-mono">
                                <div className="flex items-center justify-between">
                                  <span className="text-muted-foreground font-sans">Total Nilai Order:</span>
                                  <span className="font-extrabold text-foreground text-sm">Rp {totalEst.toLocaleString("id-ID")}</span>
                                </div>
                                {orderType === "BID" && (
                                  <div className="flex items-center justify-between pt-1 border-t border-border/50">
                                    <span className="text-muted-foreground font-sans">Sisa Saldo Kas:</span>
                                    <span className={balance - totalEst >= 0 ? "text-emerald-600 dark:text-emerald-400 font-bold" : "text-rose-600 dark:text-rose-400 font-bold"}>
                                      Rp {(balance - totalEst).toLocaleString("id-ID")}
                                    </span>
                                  </div>
                                )}
                              </div>

                              {/* Error Validation Messages */}
                              {(isPriceInvalid || isLotInvalid) && (
                                <p className="text-xs text-rose-600 dark:text-rose-400 font-medium px-1">
                                  {isPriceInvalid 
                                    ? (!isValidTickSize(pNum) ? `Harga harus kelipatan Rp ${getTickSize(pNum)}` : `Harga di luar rentang ARA/ARB (${lower.toLocaleString("id-ID")} – ${upper.toLocaleString("id-ID")})`)
                                    : (orderType === "ASK" ? `Jumlah lot melebihi kepemilikan (${userLot} lot)` : "Saldo kas tidak mencukupi untuk order ini")
                                  }
                                </p>
                              )}

                              {/* Primary CTA Place Order Button */}
                              <Button
                                size="lg"
                                onClick={handlePlaceOrder}
                                disabled={isPriceInvalid || isLotInvalid || lotNum <= 0 || pNum <= 0}
                                className={cn(
                                  "w-full h-12 rounded-2xl text-white font-bold text-sm shadow-lg transition-all active:scale-[0.98] flex items-center justify-center gap-2 min-h-[48px]",
                                  orderType === "BID"
                                    ? "bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-600 shadow-emerald-500/25"
                                    : "bg-gradient-to-r from-rose-600 to-rose-500 hover:from-rose-500 hover:to-rose-600 shadow-rose-500/25"
                                )}
                              >
                                <Sparkles className="size-4" />
                                <span>
                                  {orderType === "BID" 
                                    ? `Kirim Order Beli (${lotNum > 0 ? `${lotNum} Lot` : "BID"})` 
                                    : `Kirim Order Jual (${lotNum > 0 ? `${lotNum} Lot` : "ASK"})`
                                  }
                                </span>
                              </Button>
                            </CardContent>
                          </Card>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()
            )}
          </div>
        </div>

      {/* ══════════════════════════════════════════════════════════════════════
          END-OF-ROUND BATCH MATCHING NOTIFICATION MODAL (3 Saham)
         ══════════════════════════════════════════════════════════════════════ */}
      {isRoundResultModalOpen && roundBatchResult && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-2.5 sm:p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="relative w-full max-w-2xl bg-card border border-border/80 rounded-2xl sm:rounded-3xl shadow-2xl overflow-hidden max-h-[calc(100dvh-1.5rem)] sm:max-h-[90vh] flex flex-col my-auto">
            {/* Modal Header */}
            <div className="px-4 py-3 sm:px-6 sm:py-4 border-b border-border/60 bg-muted/30 flex items-start justify-between gap-3 shrink-0">
              <div className="space-y-0.5 sm:space-y-1">
                <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                  <span className={cn(
                    "px-2 py-0.5 rounded-full text-[9.5px] sm:text-[10.5px] font-bold border",
                    roundBatchResult.periodNumber === 0
                      ? "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30"
                      : "bg-primary/15 text-primary border-primary/30"
                  )}>
                    {roundBatchResult.periodLabel}
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[9.5px] sm:text-[10.5px] font-mono font-semibold bg-muted text-muted-foreground border border-border/60">
                    {roundBatchResult.sessionLabel} · Ronde {roundBatchResult.roundNumber}
                  </span>
                </div>
                <h3 className="text-sm sm:text-base font-extrabold text-foreground tracking-tight">
                  Hasil Pencocokan Transaksi Akhir Sesi
                </h3>
                <p className="text-[11px] sm:text-xs text-muted-foreground leading-snug">
                  Waktu 2 menit telah berakhir. Berikut status eksekusi transaksi untuk ketiga saham pada sesi ini:
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsRoundResultModalOpen(false)}
                className="p-1 sm:p-1.5 rounded-xl text-muted-foreground hover:text-foreground hover:bg-muted transition-colors shrink-0"
                title="Tutup"
              >
                <X className="size-4 sm:size-4.5" />
              </button>
            </div>

            {/* Modal Body: 3 Stocks List (Scrollable with min-h-0 & flex-1) */}
            <div className="p-3 sm:p-5 space-y-2.5 sm:space-y-3 overflow-y-auto flex-1 min-h-0 overscroll-contain">
              {roundBatchResult.outcomes.map((item, idx) => {
                const isFullMatch = item.status === "MATCH";
                const isPartialMatch = item.status === "PARTIAL_MATCH";
                const isAnyMatch = isFullMatch || isPartialMatch;
                const isNoMatch = item.status === "NO_MATCH";

                const displayPrice = isAnyMatch
                  ? (item.matchPrice ?? item.userOrder?.harga ?? 0)
                  : (item.userOrder?.harga ?? item.basePrice ?? 0);

                const displayLot = isAnyMatch
                  ? item.matchedLot
                  : (item.userOrder?.initialLot ?? 0);

                return (
                  <div
                    key={item.stockId || idx}
                    className={cn(
                      "rounded-xl sm:rounded-2xl border p-2.5 sm:p-4 transition-all space-y-2 sm:space-y-2.5",
                      isFullMatch
                        ? "border-emerald-500/40 bg-emerald-500/[0.04]"
                        : isPartialMatch
                          ? "border-amber-500/40 bg-amber-500/[0.04]"
                          : isNoMatch
                            ? "border-rose-500/35 bg-rose-500/[0.03]"
                            : "border-border/70 bg-muted/20"
                    )}
                  >
                    {/* Top Row: Stock Info + Transaction Status Badge */}
                    <div className="flex items-center justify-between gap-1.5 sm:gap-2">
                      <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
                        <div className="flex size-8 sm:size-9 items-center justify-center rounded-lg sm:rounded-xl bg-primary/15 text-primary font-mono font-black text-[11px] sm:text-xs shrink-0 border border-primary/25">
                          {item.stockCode}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-extrabold text-xs sm:text-sm text-foreground">
                              {item.stockCode}
                            </span>
                            {item.userOrder && (
                              <span className={cn(
                                "px-1.5 sm:px-2 py-0.2 sm:py-0.5 rounded-full text-[9px] sm:text-[10px] font-mono font-bold border",
                                item.userOrder.tipe === "BID"
                                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30"
                                  : "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30"
                              )}>
                                Order {item.userOrder.label} ({item.userOrder.tipe})
                              </span>
                            )}
                          </div>
                          <p className="text-[10px] sm:text-xs text-muted-foreground truncate">
                            {item.stockName}
                          </p>
                        </div>
                      </div>

                      {/* Transaction Status Badge */}
                      <div className="shrink-0">
                        {isFullMatch && (
                          <span className="inline-flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 py-0.5 sm:py-1 rounded-full text-[10px] sm:text-xs font-extrabold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30">
                            <CheckCircle2 className="size-3 sm:size-3.5" />
                            <span className="hidden sm:inline">Terjadi Transaksi (Match)</span>
                            <span className="sm:hidden">Match</span>
                          </span>
                        )}
                        {isPartialMatch && (
                          <span className="inline-flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 py-0.5 sm:py-1 rounded-full text-[10px] sm:text-xs font-extrabold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30">
                            <CheckCircle2 className="size-3 sm:size-3.5" />
                            <span className="hidden sm:inline">Terjadi Sebagian ({item.matchedLot}/{item.userOrder?.initialLot} Lot)</span>
                            <span className="sm:hidden">Sebagian ({item.matchedLot}/{item.userOrder?.initialLot}L)</span>
                          </span>
                        )}
                        {isNoMatch && (
                          <span className="inline-flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 py-0.5 sm:py-1 rounded-full text-[10px] sm:text-xs font-extrabold bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/30">
                            <AlertTriangle className="size-3 sm:size-3.5" />
                            <span className="hidden sm:inline">Tidak Terjadi Transaksi (Tidak Match)</span>
                            <span className="sm:hidden">Tidak Match</span>
                          </span>
                        )}
                        {item.status === "NO_ORDER" && (
                          <span className="inline-flex items-center gap-1 sm:gap-1.5 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-full text-[10px] sm:text-xs font-bold bg-muted text-muted-foreground border border-border/60">
                            <span className="hidden sm:inline">Tidak Ada Transaksi (Tidak Order)</span>
                            <span className="sm:hidden">Tidak Order</span>
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Bottom Row: Keterangan Transaksi, Harga, dan Jumlah Lot */}
                    <div className="grid grid-cols-3 gap-1.5 sm:gap-2.5 p-2 sm:p-2.5 rounded-xl bg-background/80 border border-border/60 text-xs font-mono">
                      <div>
                        <span className="text-[8.5px] sm:text-[10px] text-muted-foreground font-sans block truncate">
                          Keterangan
                        </span>
                        <span className={cn(
                          "font-extrabold text-[10.5px] sm:text-xs truncate block",
                          isAnyMatch
                            ? "text-emerald-600 dark:text-emerald-400"
                            : isNoMatch
                              ? "text-rose-600 dark:text-rose-400"
                              : "text-muted-foreground"
                        )}>
                          {isFullMatch
                            ? `Match (${item.userOrder?.label})`
                            : isPartialMatch
                              ? `Sebagian (${item.userOrder?.label})`
                              : isNoMatch
                                ? `Tidak Match (${item.userOrder?.label})`
                                : "Tidak Order"}
                        </span>
                      </div>

                      <div>
                        <span className="text-[8.5px] sm:text-[10px] text-muted-foreground font-sans block truncate">
                          {isAnyMatch ? "Harga Match" : item.userOrder ? "Harga Order" : "Harga Open"}
                        </span>
                        <span className="font-extrabold text-[10.5px] sm:text-xs text-foreground truncate block">
                          Rp {displayPrice.toLocaleString("id-ID")}
                        </span>
                      </div>

                      <div>
                        <span className="text-[8.5px] sm:text-[10px] text-muted-foreground font-sans block truncate">
                          {isAnyMatch ? "Lot Match" : "Jumlah Lot"}
                        </span>
                        <span className="font-extrabold text-[10.5px] sm:text-xs text-foreground truncate block">
                          {isFullMatch
                            ? `${item.matchedLot} Lot`
                            : isPartialMatch
                              ? `${item.matchedLot}/${item.userOrder?.initialLot} Lot`
                              : isNoMatch
                                ? `0 L (${displayLot} L)`
                                : "0 Lot"}
                        </span>
                      </div>
                    </div>

                    {isAnyMatch && item.totalValue > 0 && (
                      <div className="flex items-center justify-between px-1 text-[10px] sm:text-[11px] font-mono text-muted-foreground">
                        <span className="font-sans">Total Nilai Realisasi:</span>
                        <b className="text-foreground">Rp {item.totalValue.toLocaleString("id-ID")}</b>
                      </div>
                    )}
                    {isNoMatch && (
                      <p className="text-[10px] sm:text-[11px] text-muted-foreground px-1 leading-snug">
                        Order {item.userOrder?.label} Rp {item.userOrder?.harga.toLocaleString("id-ID")} ({item.userOrder?.initialLot} lot) belum menemukan lawan transaksi di antrean sesi ini.
                      </p>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Modal Footer */}
            <div className="px-4 py-2.5 sm:px-6 sm:py-3.5 border-t border-border/60 bg-muted/30 sm:bg-muted/20 flex flex-col sm:flex-row items-center justify-between gap-2.5 sm:gap-4 shrink-0">
              <p className="text-[10px] sm:text-[11px] text-muted-foreground text-center sm:text-left leading-tight">
                Antrean dieksekusi dengan sistem <b>Price-Time Priority (FIFO)</b>: order yang masuk lebih awal diprioritaskan.
              </p>
              <Button
                onClick={() => setIsRoundResultModalOpen(false)}
                className="w-full sm:w-auto px-6 h-9 sm:h-9 rounded-xl font-bold text-xs bg-primary text-primary-foreground hover:bg-primary/90 shrink-0 shadow-md active:scale-95 transition-all"
              >
                Mengerti & Lanjutkan
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
