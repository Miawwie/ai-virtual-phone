"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";

import { loadCharacters } from "@/lib/character-storage";
import { CLOUD_BACKUP_BUCKET, normalizeBackupUrl } from "@/lib/cloud-backup/config";
import { pollRealityBridgeNow, REALITY_BRIDGE_FEED_UPDATED_EVENT } from "@/components/reality-bridge-scheduler";
import {
  bridgeConnection,
  clearBridgeFeed,
  getBridgeRuleLastRunAt,
  loadBridgeDataItems,
  loadBridgeFeed,
  loadBridgeRules,
  loadBridgeSettings,
  loadBridgeShortcutActions,
  saveShortcutEmailReady,
  loadScreenChatSettings,
  parseBridgeActionParameterSchema,
  readBridgeStateSnapshot,
  sanitizeBridgeDataKey,
  saveBridgeDataItems,
  saveBridgeRules,
  saveBridgeSettings,
  saveBridgeShortcutActions,
  saveScreenChatSettings,
  type BridgeDataItem,
  type BridgeShortcutAction,
  type ScreenChatSettings,
} from "@/lib/reality-bridge/storage";
import type { BridgeRule } from "@/lib/reality-bridge/types";
import { createShortcutCommand, loadRecentShortcutCommands, type ShortcutCommand } from "@/lib/shortcut-command-client";
import { enableOfflinePush, isShellEnvironment } from "@/lib/push-client";
import {
  isPersonalPushCloudActive,
  isPersonalScreenChatCloudReady,
  personalPushFetch,
} from "@/lib/personal-push-cloud";
import { isValidShortcutEmailAddress, shortcutEmailSubjectTag } from "@/lib/shortcut-email";

type TabId = "main" | "history";

type ShortcutEmailStatus = {
  providerConfigured: boolean;
  senderAddress: string;
  recipient: string;
  verified: boolean;
  verificationExpiresAt?: string;
};

function newRule(): BridgeRule {
  return {
    id: `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: "",
    matchType: "",
    enabled: true,
    process: { mode: "raw", template: "", prompt: "" },
    actions: {},
    createdAt: new Date().toISOString(),
  };
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

const SHORTCUT_PARAMETER_SCHEMAS = {
  none: "{}",
  text: JSON.stringify({
    type: "object",
    properties: {
      content: { type: "string", description: "Konten yang akan diproses oleh Pintasan" },
    },
    required: ["content"],
  }, null, 2),
  wait: JSON.stringify({
    type: "object",
    properties: {
      waitSeconds: { type: "number", description: "Berapa detik menunggu setelah membuka aplikasi tujuan, default 2", minimum: 0, maximum: 10 },
    },
  }, null, 2),
} as const;

/* Konversi daftar parameter ↔ JSON Schema: pengguna hanya perlu mengisi baris parameter, Schema dibuat otomatis */
type ShortcutParamRow = { key: string; type: "string" | "number"; description: string };

function parseShortcutParamRows(schemaText: string): ShortcutParamRow[] | null {
  try {
    const parsed = JSON.parse(schemaText || "{}") as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const props = (parsed as { properties?: unknown }).properties;
    if (props === undefined) return [];
    if (!props || typeof props !== "object" || Array.isArray(props)) return null;
    const rows: ShortcutParamRow[] = [];
    for (const [key, def] of Object.entries(props as Record<string, unknown>)) {
      if (!def || typeof def !== "object" || Array.isArray(def)) return null;
      const type = String((def as { type?: unknown }).type ?? "string");
      if (type !== "string" && type !== "number" && type !== "integer") return null;
      rows.push({
        key,
        type: type === "integer" ? "number" : type as ShortcutParamRow["type"],
        description: String((def as { description?: unknown }).description ?? ""),
      });
    }
    return rows;
  } catch {
    return null;
  }
}

function buildShortcutParamSchema(rows: ShortcutParamRow[]): string {
  const clean = rows.filter(row => row.key.trim());
  if (clean.length === 0) return "{}";
  const properties: Record<string, unknown> = {};
  for (const row of clean) {
    properties[row.key.trim()] = {
      type: row.type,
      ...(row.description.trim() ? { description: row.description.trim() } : {}),
    };
  }
  return JSON.stringify({ type: "object", properties, required: clean.map(row => row.key.trim()) }, null, 2);
}

function newDataItem(): BridgeDataItem {
  return {
    id: `data_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: "",
    key: "",
    description: "",
    createdAt: new Date().toISOString(),
  };
}

function newShortcutAction(): BridgeShortcutAction {
  return {
    id: `shortcut_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: "",
    shortcutName: "",
    description: "",
    parameterSchema: SHORTCUT_PARAMETER_SCHEMAS.none,
    resultMode: "none",
    deliveryMode: "push",
    expiresInSeconds: 120,
    enabled: true,
    createdAt: new Date().toISOString(),
  };
}

function shortcutStatusLabel(status: ShortcutCommand["status"]): string {
  if (status === "pending") return "Menunggu eksekusi";
  if (status === "claimed") return "Sedang dieksekusi";
  if (status === "succeeded") return "Selesai";
  if (status === "failed") return "Gagal";
  if (status === "expired") return "Kedaluwarsa";
  return "Dibatalkan";
}

function fmtHM(ms: number): string {
  const d = new Date(ms);
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

function isToday(iso: string): boolean {
  const d = new Date(iso);
  const now = new Date();
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

const FREQ_OPTIONS = [
  { value: 15, label: "15 detik" },
  { value: 20, label: "20 detik" },
  { value: 30, label: "30 detik" },
  { value: 60, label: "1 menit" },
  { value: 300, label: "5 menit" },
] as const;

/* Ikon garis tipis (grafik stroke yang konsisten dengan gaya referensi) */
const RB_SVG = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
const RB_ICON_PHONE = <svg {...RB_SVG}><rect x="7" y="2" width="10" height="20" rx="2.5" /><path d="M11 18h2" /></svg>;
const RB_ICON_CHAT = <svg {...RB_SVG}><path d="M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z" /></svg>;
const RB_ICON_BOOK = <svg {...RB_SVG}><path d="M4 19V5a2 2 0 0 1 2-2h13v18H6a2 2 0 0 1-2-2z" /><path d="M9 7h6" /></svg>;
const RB_ICON_CALENDAR = <svg {...RB_SVG}><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>;
const RB_ICON_BELL = <svg {...RB_SVG}><path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6" /><path d="M10 20a2 2 0 0 0 4 0" /></svg>;
const RB_ICON_CARD = <svg {...RB_SVG}><rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="M3 10h18" /></svg>;
const RB_ICON_BROADCAST = <svg {...RB_SVG}><circle cx="12" cy="12" r="2" /><path d="M7.5 7.5a6.5 6.5 0 0 0 0 9M16.5 7.5a6.5 6.5 0 0 1 0 9" /></svg>;
const RB_ICON_INBOX = <svg {...RB_SVG}><path d="M3 13h5l2 3h4l2-3h5" /><path d="M5 5h14l2 8v6H3v-6z" /></svg>;
const RB_ICON_GEAR = <svg {...RB_SVG}><circle cx="12" cy="12" r="3" /><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /></svg>;
const RB_ICON_HISTORY = <svg {...RB_SVG}><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l4 2" /></svg>;
const RB_ICON_REFRESH = <svg {...RB_SVG}><path d="M21 12a9 9 0 1 1-3-6.7L21 8" /><path d="M21 3v5h-5" /></svg>;
const RB_ICON_CHEVRON = <svg {...RB_SVG}><path d="M14.5 5.5 8 12l6.5 6.5" /></svg>;
const RB_ICON_DOTS = <svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.9" /><circle cx="12" cy="12" r="1.9" /><circle cx="19" cy="12" r="1.9" /></svg>;
const RB_ICON_ARROW = <svg {...RB_SVG}><path d="M9.5 5.5 16 12l-6.5 6.5" /></svg>;
const RB_ICON_TRASH = <svg {...RB_SVG}><path d="M3 6h18" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /><path d="M10 11v6M14 11v6" /></svg>;
const RB_ICON_CROSS = <svg {...RB_SVG}><path d="M6 6l12 12M18 6 6 18" /></svg>;
const RB_ICON_CLOCK = <svg {...RB_SVG}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>;
const RB_ICON_CHECK = <svg {...RB_SVG}><path d="M4.5 12.5 10 18 19.5 6.5" /></svg>;

const WIZ_STEP_NAMES = ["Hubungkan saluran", "Buat Pintasan", "Pilih sinyal", "Olah konten", "Tentukan tindakan", "Uji dan simpan"] as const;
const SWIZ_STEP_NAMES = ["Hubungkan saluran", "Apa tindakannya", "Metode pemicu", "Parameter dan hasil", "Buat Pintasan", "Uji dan simpan"] as const;
const DWIZ_STEP_NAMES = ["Hubungkan saluran", "Apa item datanya", "Buat Pintasan untuk mengunggah", "Uji dan simpan"] as const;
const SCREEN_WIZ_STEP_NAMES = ["Hubungkan cloud pribadi", "Pilih karakter", "Buat Pintasan", "Konfirmasi dan aktifkan"] as const;
const SCREEN_CHAT_SHORTCUT_URL = "https://www.icloud.com/shortcuts/d0ce177469a34aceb4c44b6eb14baae0";

function ruleIcon(rule: BridgeRule) {
  const a = rule.actions ?? {};
  if (a.chat) return RB_ICON_CHAT;
  if (a.card) return RB_ICON_CARD;
  if (a.memory || a.timeline) return RB_ICON_BOOK;
  if (a.calendar) return RB_ICON_CALENDAR;
  if (a.notify) return RB_ICON_BELL;
  if (a.outbox) return RB_ICON_PHONE;
  if (a.broadcast) return RB_ICON_BROADCAST;
  return RB_ICON_INBOX;
}

export function RealityBridgeApp({ onClose, onNotice }: {
  onClose: () => void;
  onNotice?: (text: string) => void;
}) {
  const [tab, setTab] = useState<TabId>("main");
  const [settings, setSettings] = useState(() => loadBridgeSettings());
  const [rules, setRules] = useState<BridgeRule[]>(() => loadBridgeRules());
  const [feed, setFeed] = useState(() => loadBridgeFeed());
  const [editing, setEditing] = useState<BridgeRule | null>(null);
  const [dataItems, setDataItems] = useState<BridgeDataItem[]>(() => loadBridgeDataItems());
  const [editingItem, setEditingItem] = useState<BridgeDataItem | null>(null);
  const [shortcutActions, setShortcutActions] = useState<BridgeShortcutAction[]>(() => loadBridgeShortcutActions());
  const [editingShortcut, setEditingShortcut] = useState<BridgeShortcutAction | null>(null);
  const [recentCommands, setRecentCommands] = useState<ShortcutCommand[]>([]);
  const [testingShortcut, setTestingShortcut] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  // Saat mengganti tindakan atau membuka kembali panduan, hapus hasil pengujian sebelumnya
  useEffect(() => { setTestResult(null); }, [editingShortcut?.id]);
  const [shortcutEmailStatus, setShortcutEmailStatus] = useState<ShortcutEmailStatus | null>(null);
  const [shortcutEmailInput, setShortcutEmailInput] = useState("");
  const [shortcutEmailCode, setShortcutEmailCode] = useState("");
  const [shortcutEmailBusy, setShortcutEmailBusy] = useState<"send" | "verify" | "remove" | null>(null);
  const [copiedText, setCopiedText] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [bridgeToken, setBridgeToken] = useState("");
  const [closing, setClosing] = useState(false);
  const [spinTurns, setSpinTurns] = useState(0);
  const [mainSec, setMainSec] = useState<"rules" | "shortcuts" | "queries" | "screen">("rules");
  const [screenChat, setScreenChat] = useState<ScreenChatSettings>(() => loadScreenChatSettings());
  const [editingScreenChat, setEditingScreenChat] = useState<ScreenChatSettings | null>(null);
  const [histSec, setHistSec] = useState<"feed" | "commands">("feed");
  const [confirmClear, setConfirmClear] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [wizStep, setWizStep] = useState(1);
  const [wizMax, setWizMax] = useState(1);
  const [swizStep, setSwizStep] = useState(1);
  const [swizMax, setSwizMax] = useState(1);
  const [paramRows, setParamRows] = useState<ShortcutParamRow[]>([]);
  const [paramAdvanced, setParamAdvanced] = useState(false);
  const [dwizStep, setDwizStep] = useState(1);
  const [dwizMax, setDwizMax] = useState(1);
  const [screenWizStep, setScreenWizStep] = useState(1);
  const [screenWizMax, setScreenWizMax] = useState(1);
  const [dataSnapshot, setDataSnapshot] = useState<{ text: string; updatedAt?: string } | "none" | null>(null);
  const [dataSnapshotBusy, setDataSnapshotBusy] = useState(false);
  const characters = useMemo(() => loadCharacters().map(c => ({ id: c.id, name: c.name })), []);
  const charName = useCallback((id?: string) => characters.find(c => c.id === id)?.name ?? "Karakter", [characters]);
  const { config, ready } = bridgeConnection();

  useEffect(() => {
    const refresh = () => setFeed(loadBridgeFeed());
    window.addEventListener(REALITY_BRIDGE_FEED_UPDATED_EVENT, refresh);
    return () => window.removeEventListener(REALITY_BRIDGE_FEED_UPDATED_EVENT, refresh);
  }, []);


  useEffect(() => {
    if (tab !== "history") return;
    let cancelled = false;
    void loadRecentShortcutCommands(8)
      .then(commands => { if (!cancelled) setRecentCommands(commands); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [tab]);

  const refreshShortcutEmailStatus = useCallback(async () => {
    const response = await fetch("/api/push/shortcut-email", { credentials: "include", cache: "no-store" });
    const data = await response.json().catch(() => ({})) as ShortcutEmailStatus & { ok?: boolean; error?: string };
    if (!response.ok || data.ok === false) throw new Error(data.error || "Gagal membaca status email.");
    setShortcutEmailStatus(data);
    setShortcutEmailInput(data.recipient || "");
    // Katalog luring perlu tahu secara sinkron apakah saluran email dapat dipakai (penyusunan prompt bersifat sinkron dan tidak bisa memanggil API)
    saveShortcutEmailReady(data.providerConfigured === true && data.verified === true);
  }, []);

  /* Saat mode email dipilih pada wizard tindakan pintasan, ambil status verifikasi email */
  const editingShortcutDelivery = editingShortcut?.deliveryMode;
  useEffect(() => {
    if (editingShortcutDelivery === "email") void refreshShortcutEmailStatus().catch(() => undefined);
  }, [editingShortcutDelivery, refreshShortcutEmailStatus]);

  /* Tindakan yang sudah mendaftarkan pengiriman email: perbarui status sekali saat masuk halaman untuk menyelaraskan cache kesiapan luring.
     Hanya memanggil endpoint ini saat ada tindakan email agar pengguna tanpa email tidak memicu permintaan ekstra. */
  const hasEnabledEmailAction = shortcutActions.some(item => item.enabled && item.deliveryMode === "email");
  useEffect(() => {
    if (!hasEnabledEmailAction) {
      saveShortcutEmailReady(false);
      return;
    }
    void refreshShortcutEmailStatus().catch(() => undefined);
  }, [hasEnabledEmailAction, refreshShortcutEmailStatus]);

  const sendShortcutEmailCode = useCallback(async () => {
    const recipient = shortcutEmailInput.trim().toLowerCase();
    if (!isValidShortcutEmailAddress(recipient)) {
      onNotice?.("Masukkan alamat email yang valid");
      return;
    }
    setShortcutEmailBusy("send");
    try {
      const response = await fetch("/api/push/shortcut-email", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipient }),
      });
      const data = await response.json().catch(() => ({})) as { ok?: boolean; error?: string; verificationExpiresAt?: string };
      if (!response.ok || data.ok === false) throw new Error(data.error || "Gagal mengirim kode verifikasi.");
      setShortcutEmailStatus(previous => ({
        providerConfigured: previous?.providerConfigured ?? true,
        senderAddress: previous?.senderAddress || "",
        recipient,
        verified: false,
        verificationExpiresAt: data.verificationExpiresAt,
      }));
      onNotice?.("Kode verifikasi telah dikirim");
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : String(err));
    } finally {
      setShortcutEmailBusy(null);
    }
  }, [shortcutEmailInput, onNotice]);

  const verifyShortcutEmailCode = useCallback(async () => {
    if (!/^\d{6}$/.test(shortcutEmailCode.trim())) {
      onNotice?.("Masukkan enam digit kode verifikasi");
      return;
    }
    setShortcutEmailBusy("verify");
    try {
      const response = await fetch("/api/push/shortcut-email", {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: shortcutEmailCode.trim() }),
      });
      const data = await response.json().catch(() => ({})) as { ok?: boolean; error?: string };
      if (!response.ok || data.ok === false) throw new Error(data.error || "Gagal memverifikasi email.");
      setShortcutEmailCode("");
      await refreshShortcutEmailStatus();
      onNotice?.("Email penerima telah diverifikasi");
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : String(err));
    } finally {
      setShortcutEmailBusy(null);
    }
  }, [shortcutEmailCode, refreshShortcutEmailStatus, onNotice]);

  const removeShortcutEmail = useCallback(async () => {
    setShortcutEmailBusy("remove");
    try {
      const response = await fetch("/api/push/shortcut-email", { method: "DELETE", credentials: "include" });
      const data = await response.json().catch(() => ({})) as { ok?: boolean; error?: string };
      if (!response.ok || data.ok === false) throw new Error(data.error || "Gagal melepas tautan email.");
      setShortcutEmailStatus(previous => previous ? { ...previous, recipient: "", verified: false } : null);
      setShortcutEmailInput("");
      setShortcutEmailCode("");
      onNotice?.("Email penerima telah dilepas");
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : String(err));
    } finally {
      setShortcutEmailBusy(null);
    }
  }, [onNotice]);

  const updateSettings = useCallback((patch: Partial<ReturnType<typeof loadBridgeSettings>>) => {
    setSettings(prev => {
      const next = { ...prev, ...patch };
      saveBridgeSettings(next);
      return next;
    });
  }, []);

  const updateScreenChat = useCallback((patch: Partial<ScreenChatSettings>) => {
    setScreenChat(prev => {
      const next = { ...prev, ...patch };
      saveScreenChatSettings(next);
      return next;
    });
  }, []);

  const persistRules = useCallback((next: BridgeRule[]) => {
    setRules(next);
    saveBridgeRules(next);
  }, []);

  const syncNow = useCallback(async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const count = await pollRealityBridgeNow();
      setFeed(loadBridgeFeed());
      onNotice?.(count > 0 ? `Menerima ${count} pesan baru` : "Belum ada pesan baru");
    } finally {
      setSyncing(false);
    }
  }, [syncing, onNotice]);

  const saveEditing = useCallback(() => {
    if (!editing) return;
    if (!editing.matchType.trim()) {
      onNotice?.("Harap isi nama sinyal yang ingin diterima");
      return;
    }
    const name = editing.name.trim() || `Saat menerima "${editing.matchType.trim()}"`;
    const cleaned: BridgeRule = { ...editing, name: name.slice(0, 30), matchType: editing.matchType.trim().slice(0, 60) };
    const exists = rules.some(rule => rule.id === cleaned.id);
    persistRules(exists ? rules.map(rule => rule.id === cleaned.id ? cleaned : rule) : [cleaned, ...rules]);
    setEditing(null);
    onNotice?.("Tautan disimpan");
  }, [editing, rules, persistRules, onNotice]);

  const summarize = useCallback((rule: BridgeRule): string => {
    const parts: string[] = [];
    const a = rule.actions;
    if (a.chat) {
      const who = charName(a.chat.characterId);
      const effectiveRole = a.chat.historyRole || a.chat.role;
      const base = a.chat.role === "assistant" ? `Catat dengan gaya bicara ${who}`
        : a.chat.role === "system" ? `Narasi untuk ${who}`
        : `Beri tahu ${who}`;
      parts.push(base + (a.chat.requestReply && effectiveRole !== "assistant" ? " dan tunggu balasan" : ""));
    }
    if (a.memory) parts.push(`Minta ${charName(a.memory.characterId)} mengingat`);
    if (a.timeline) parts.push("Catat ke memori jangka pendek");
    if (a.card) parts.push("Jadikan kartu dan kirim");
    if (a.notify) parts.push("Tampilkan notifikasi pengingat");
    if (a.calendar) parts.push("Catat ke kalender");
    if (a.shortcut) {
      const shortcutName = shortcutActions.find(item => item.id === a.shortcut?.actionId)?.name;
      parts.push(shortcutName ? `Jalankan "${shortcutName}"` : "Jalankan tindakan pintasan");
    }
    if (a.outbox) parts.push("Kirim balik ke iPhone");
    if (a.broadcast) parts.push("Teruskan ke aplikasi lain");
    const summary = parts.length ? parts.join("、") : "Hanya menerima untuk dilihat";
    const cooldown = Number(rule.cooldownMinutes) || 0;
    if (cooldown <= 0) return summary;
    const label = cooldown % 60 === 0 ? `${cooldown / 60} jam` : `${cooldown} menit`;
    return `${summary}（hanya terpicu sekali dalam ${label}）`;
  }, [charName, shortcutActions]);

  const uploadUrl = `${config.url || "https://proyek-anda.supabase.co"}/storage/v1/object/${CLOUD_BACKUP_BUCKET}/bridge-inbox/[nama_file].json`;
  const siteOrigin = typeof window !== "undefined" ? window.location.origin : "https://domain-ponsel-mini-anda";
  // Saat cloud pribadi aktif, titik pemicu berada di gateway pengguna sendiri (pemindaian luring dijalankan oleh cron database pengguna); jika tidak, gunakan situs utama
  const personalPushActive = isPersonalPushCloudActive();
  const personalScreenChatReady = isPersonalScreenChatCloudReady();
  const wakeUrl = bridgeToken
    ? personalPushActive
      ? `${normalizeBackupUrl(config.url)}/functions/v1/ai-phone-push?action=bridge-wake&token=${bridgeToken}`
      : `${siteOrigin}/api/push/bridge-wake?token=${bridgeToken}`
    : "";

  // Titik sinkronisasi Obrolan Cepat Layar (fungsi screen-chat yang dideploy di cloud pribadi pengguna)
  const screenChatUrl = `${normalizeBackupUrl(config.url) || "https://proyek-anda.supabase.co"}/functions/v1/screen-chat`;

  // Token Obrolan Cepat Layar hanya dibaca dari cloud pribadi dan tidak pernah kembali ke proyek utama situs.
  const wantWakeToken = editing !== null || mainSec === "screen";
  useEffect(() => {
    if (!wantWakeToken || bridgeToken) return;
    if (mainSec === "screen" && !personalScreenChatReady) return;
    let cancelled = false;
    const request = personalPushActive
      ? personalPushFetch("bridge-config")
      : fetch("/api/push/bridge-config", { credentials: "include" });
    void request
      .then(response => response.ok ? response.json() : null)
      .then((data: { ok?: boolean; bridgeToken?: string } | null) => {
        if (!cancelled && data?.ok && data.bridgeToken) setBridgeToken(data.bridgeToken);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [wantWakeToken, bridgeToken, personalPushActive, personalScreenChatReady, mainSec]);
  const stateUrl = useCallback((key: string) =>
    `${config.url || "https://proyek-anda.supabase.co"}/storage/v1/object/${CLOUD_BACKUP_BUCKET}/bridge-state/${key || "[penanda]"}.json`, [config.url]);

  const persistDataItems = useCallback((next: BridgeDataItem[]) => {
    setDataItems(next);
    saveBridgeDataItems(next);
  }, []);

  const persistShortcutActions = useCallback((next: BridgeShortcutAction[]) => {
    setShortcutActions(next);
    saveBridgeShortcutActions(next);
  }, []);

  const saveEditingItem = useCallback(() => {
    if (!editingItem) return;
    const name = editingItem.name.trim().slice(0, 20);
    const key = sanitizeBridgeDataKey(editingItem.key);
    if (!name || !key) {
      onNotice?.("Nama dan penanda wajib diisi");
      return;
    }
    if (dataItems.some(item => item.id !== editingItem.id && (item.name === name || item.key === key))) {
      onNotice?.("Nama atau penanda sama dengan item data yang sudah ada");
      return;
    }
    const cleaned: BridgeDataItem = { ...editingItem, name, key, description: editingItem.description.trim().slice(0, 200) };
    const exists = dataItems.some(item => item.id === cleaned.id);
    persistDataItems(exists ? dataItems.map(item => item.id === cleaned.id ? cleaned : item) : [...dataItems, cleaned]);
    setEditingItem(null);
    onNotice?.("Item data disimpan");
  }, [editingItem, dataItems, persistDataItems, onNotice]);

  const saveEditingShortcut = useCallback(() => {
    if (!editingShortcut) return;
    const name = editingShortcut.name.trim().slice(0, 30);
    const shortcutName = editingShortcut.shortcutName.trim().slice(0, 80);
    const description = editingShortcut.description.trim().slice(0, 300);
    const parameterSchema = editingShortcut.parameterSchema.trim() || "{}";
    if (!name || !shortcutName || !description) {
      onNotice?.("Nama alat, nama Pintasan, dan deskripsi kegunaan wajib diisi");
      return;
    }
    if (!parseBridgeActionParameterSchema(parameterSchema)) {
      onNotice?.("Definisi parameter bukan objek JSON yang valid");
      return;
    }
    if (parameterSchema.length > 8000) {
      onNotice?.("Definisi parameter terlalu panjang");
      return;
    }
    const reservedNames = new Set(["Lihat semua data ponsel", ...dataItems.map(item => item.name)]);
    if (reservedNames.has(name)) {
      onNotice?.("Nama alat sama dengan tindakan yang sudah ada di Reality Bridge");
      return;
    }
    if (shortcutActions.some(item => item.id !== editingShortcut.id && item.name === name)) {
      onNotice?.("Nama alat sama dengan tindakan pintasan yang sudah ada");
      return;
    }
    const cleaned: BridgeShortcutAction = {
      ...editingShortcut,
      name,
      shortcutName,
      description,
      parameterSchema,
      expiresInSeconds: Math.max(30, Math.min(900, Number(editingShortcut.expiresInSeconds) || 120)),
    };
    const exists = shortcutActions.some(item => item.id === cleaned.id);
    persistShortcutActions(exists
      ? shortcutActions.map(item => item.id === cleaned.id ? cleaned : item)
      : [...shortcutActions, cleaned]);
    setEditingShortcut(null);
    onNotice?.("Tindakan pintasan ditambahkan ke kotak alat Reality Bridge");
  }, [editingShortcut, shortcutActions, dataItems, persistShortcutActions, onNotice]);

  const testEditingShortcut = useCallback(async () => {
    if (!editingShortcut || testingShortcut) return;
    setTestingShortcut(true);
    try {
      // "Terkirim" hanya menandakan layanan push menerima, termasuk langganan usang dari perangkat lama—segarkan paksa langganan perangkat ini terlebih dahulu agar notifikasi uji pasti menyertakan ponsel saat ini.
      if (editingShortcut.deliveryMode !== "email" && !isShellEnvironment()) {
        const enabled = await enableOfflinePush();
        if (!enabled.ok) {
          setTestResult({ ok: false, text: `Langganan push perangkat ini belum siap: ${enabled.error || "alasan tidak diketahui"}` });
          return;
        }
      }
      const schema = parseBridgeActionParameterSchema(editingShortcut.parameterSchema) || {};
      const properties = schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
        ? schema.properties as Record<string, { type?: unknown }>
        : {};
      const args: Record<string, unknown> = {};
      for (const [key, definition] of Object.entries(properties)) {
        args[key] = definition?.type === "number" || definition?.type === "integer"
          ? (key === "waitSeconds" ? 2 : 1)
          : definition?.type === "boolean" ? true : "Uji coba dari ponsel mini";
      }
      const created = await createShortcutCommand(editingShortcut, args);
      if (created.delivered) {
        setTestResult({
          ok: true,
          text: editingShortcut.deliveryMode === "email"
            ? "Email uji coba telah dikirim"
            : created.line === "personal"
              ? "Terkirim, ketuk notifikasi yang muncul untuk menjalankan"
              : isPersonalPushCloudActive()
                ? "Terkirim (jalur lama situs). Silakan buka 'Deploy Layanan Cloud' untuk men-deploy ulang push luring lalu uji kembali"
                : "Terkirim. Notifikasi tidak muncul saat di layar depan; kunci layar atau pindah ke latar belakang untuk menunggu notifikasi",
        });
      } else {
        const detail = created.push?.error || created.email?.error || "";
        setTestResult({ ok: false, text: `Perintah uji coba gagal dikirim${detail ? `: ${detail}` : ", pastikan push luring sudah aktif di perangkat ini"}` });
      }
    } catch (err) {
      setTestResult({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setTestingShortcut(false);
    }
  }, [editingShortcut, testingShortcut]);

  /* Rotasi mulus tombol refresh: tambah sudut tiap 850ms selama sinkronisasi, transisi CSS menangani easing */
  useEffect(() => {
    if (!syncing) return;
    setSpinTurns(t => t + 1);
    const id = window.setInterval(() => setSpinTurns(t => t + 1), 850);
    return () => window.clearInterval(id);
  }, [syncing]);

  /* Kembali: tombol memudar terlebih dahulu sebelum benar-benar ditutup */
  const handleClose = useCallback(() => {
    setClosing(true);
    window.setTimeout(onClose, 200);
  }, [onClose]);

  /* Wizard tautan: atur ulang langkah saat dibuka; tautan yang sudah ada bisa melompat antar langkah */
  const openRuleEditor = useCallback((rule: BridgeRule, existing: boolean) => {
    setEditing(rule);
    setWizStep(1);
    setWizMax(existing ? 6 : 1);
  }, []);

  const wizNext = useCallback(() => {
    if (!editing) return;
    if (wizStep === 3 && !editing.matchType.trim()) {
      onNotice?.("Harap isi atau pilih satu nama sinyal terlebih dahulu");
      return;
    }
    if (wizStep >= 6) {
      saveEditing();
      return;
    }
    const next = wizStep + 1;
    setWizStep(next);
    setWizMax(m => Math.max(m, next));
  }, [editing, wizStep, saveEditing, onNotice]);

  /* Wizard tindakan pintasan: atur ulang langkah saat dibuka; tindakan yang sudah ada bisa melompat antar langkah */
  const openShortcutEditor = useCallback((action: BridgeShortcutAction, existing: boolean) => {
    setEditingShortcut(action);
    setSwizStep(1);
    setSwizMax(existing ? 6 : 1);
    const rows = parseShortcutParamRows(action.parameterSchema);
    setParamRows(rows ?? []);
    setParamAdvanced(rows === null);
  }, []);

  const swizNext = useCallback(() => {
    if (!editingShortcut) return;
    if (swizStep === 2 && !editingShortcut.name.trim()) {
      onNotice?.("Harap beri nama untuk tindakan ini terlebih dahulu");
      return;
    }
    if (swizStep === 5 && !editingShortcut.shortcutName.trim()) {
      onNotice?.("Harap isi nama Pintasan");
      return;
    }
    if (swizStep >= 6) {
      saveEditingShortcut();
      return;
    }
    const next = swizStep + 1;
    setSwizStep(next);
    setSwizMax(m => Math.max(m, next));
  }, [editingShortcut, swizStep, saveEditingShortcut, onNotice]);

  /* Wizard item data: atur ulang langkah dan pratinjau snapshot saat dibuka */
  const openDataItemEditor = useCallback((item: BridgeDataItem, existing: boolean) => {
    setEditingItem(item);
    setDwizStep(1);
    setDwizMax(existing ? 4 : 1);
    setDataSnapshot(null);
  }, []);

  const dwizNext = useCallback(() => {
    if (!editingItem) return;
    if (dwizStep === 2 && (!editingItem.name.trim() || !sanitizeBridgeDataKey(editingItem.key))) {
      onNotice?.("Harap isi nama dan penanda terlebih dahulu");
      return;
    }
    if (dwizStep >= 4) {
      saveEditingItem();
      return;
    }
    const next = dwizStep + 1;
    setDwizStep(next);
    setDwizMax(m => Math.max(m, next));
  }, [editingItem, dwizStep, saveEditingItem, onNotice]);

  /* Wizard Obrolan Cepat Layar: konfigurasi tunggal juga mengikuti pola "kartu → edit bertahap" seperti fitur lainnya. */
  const openScreenChatEditor = useCallback((existing: boolean) => {
    setEditingScreenChat({
      enabled: existing ? screenChat.enabled : true,
      characterId: screenChat.characterId || characters[0]?.id || "",
    });
    setScreenWizStep(1);
    setScreenWizMax(existing ? 4 : 1);
  }, [screenChat, characters]);

  const screenWizNext = useCallback(() => {
    if (!editingScreenChat) return;
    if (screenWizStep === 1 && !personalScreenChatReady) {
      onNotice?.(personalPushActive ? "Silakan deploy ulang versi terbaru cloud pribadi" : "Silakan deploy cloud pribadi terlebih dahulu");
      return;
    }
    if (screenWizStep === 2 && !editingScreenChat.characterId) {
      onNotice?.("Silakan pilih karakter terlebih dahulu");
      return;
    }
    if (screenWizStep >= 4) {
      setScreenChat(editingScreenChat);
      saveScreenChatSettings(editingScreenChat);
      setEditingScreenChat(null);
      onNotice?.("Obrolan Cepat Layar disimpan");
      return;
    }
    const next = screenWizStep + 1;
    setScreenWizStep(next);
    setScreenWizMax(max => Math.max(max, next));
  }, [editingScreenChat, screenWizStep, personalScreenChatReady, personalPushActive, onNotice]);

  /* Baca snapshot terbaru di cloud untuk memverifikasi jalur unggahan sudah terhubung */
  const checkDataSnapshot = useCallback(async () => {
    if (!editingItem || dataSnapshotBusy) return;
    const key = sanitizeBridgeDataKey(editingItem.key);
    if (!key) {
      onNotice?.("Harap isi penanda pada langkah ke-2 terlebih dahulu");
      return;
    }
    setDataSnapshotBusy(true);
    try {
      const snapshot = await readBridgeStateSnapshot(config, key);
      setDataSnapshot(snapshot ?? "none");
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : String(err));
    } finally {
      setDataSnapshotBusy(false);
    }
  }, [editingItem, dataSnapshotBusy, config, onNotice]);

  /* Hapus duplikat nama sinyal yang pernah diterima agar bisa dipilih pada langkah wizard */
  const feedSignals = useMemo(() => {
    const seen: string[] = [];
    for (const entry of feed) {
      const t = (entry.type || "").trim();
      if (t && !seen.includes(t)) seen.push(t);
      if (seen.length >= 8) break;
    }
    return seen;
  }, [feed]);

  const copy = useCallback((text: string, label: string) => {
    const done = () => {
      setCopiedText(text);
      window.setTimeout(() => setCopiedText(current => current === text ? "" : current), 1600);
      onNotice?.(label + " disalin");
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => done());
    } else done();
  }, [onNotice]);

  const isExistingRule = editing !== null && rules.some(rule => rule.id === editing.id);

  /* Panduan Pintasan bawaan pada langkah ke-2 wizard tautan */
  const shortcutSteps = (
    <>
      <div className="rb-substep">
        <i>1</i>
        <div className="rb-substep-body">
          <p><b>Buat Otomatisasi Baru</b>: buka "Pintasan" sistem → "Otomatisasi" → Baru, lalu pilih pemicu sesuai kebutuhan.</p>
          <div className="rb-kv"><span className="rb-eg">Contoh</span><span>Saat menerima SMS yang mengandung "transaksi"</span></div>
        </div>
      </div>
      <div className="rb-substep">
        <i>2</i>
        <div className="rb-substep-body">
          <p><b>Tambahkan Tindakan</b>: pilih "Ambil Isi URL", lalu isi URL dengan alamat berikut:</p>
          <div className="rb-code" onClick={() => copy(uploadUrl, "Alamat")}><code>{uploadUrl}</code><span className="rb-copy">Salin</span></div>
          <p>Setelah menempelkan alamat, hapus kata <b>[nama_file]</b>, sisipkan variabel "Tanggal Saat Ini" di posisi yang sama, lalu ketuk variabel tersebut dan ubah format tanggal menjadi "Kustom" dengan nilai <button type="button" className="rb-copychip" onClick={() => copy("yyyyMMddHHmmss", "Format tanggal")}>yyyyMMddHHmmss</button>, pertahankan .json setelah variabel—agar nama file tiap data tidak bentrok.</p>
        </div>
      </div>
      <div className="rb-substep">
        <i>3</i>
        <div className="rb-substep-body">
          <p><b>Atur Permintaan</b>: buka opsi di bawah alamat, pilih metode <b>POST</b> dan badan permintaan <b>JSON</b>.</p>
          <p>Tambahkan satu item di "Header": isi nama dengan <button type="button" className="rb-copychip" onClick={() => copy("Authorization", "Nama header")}>Authorization</button>, dan isi nilai dengan kunci di bawah:</p>
          <div className="rb-code" onClick={() => copy(`Bearer ${config.key || ""}`, "Kunci")}>
            <code>{config.key ? `Bearer ${config.key.slice(0, 12)}……${config.key.slice(-6)}` : "<Selesaikan langkah pertama terlebih dahulu>"}</code>
            <span className="rb-copy">Salin</span>
          </div>
          <p>Lalu tambahkan dua kolom bertipe "<b>Teks</b>" di dalam "Badan Permintaan": isi <b>type</b> dengan nama sinyal (contoh: duanxin); isi <b>payload</b> dengan isi teks yang akan dikirim balik ke ponsel mini (bisa menyisipkan variabel seperti "Isi SMS").</p>
          <p className="rb-hint">{"Di dalam payload Anda dapat menulis makro {{user}}/{{char}} yang akan otomatis diganti nama yang sesuai saat dikirim."}</p>
        </div>
      </div>
      <div className="rb-substep">
        <i>4</i>
        <div className="rb-substep-body">
          <p><b>Selesai</b>: matikan "Tanya Sebelum Menjalankan" lalu simpan, kemudian <b>jalankan manual sekali</b> untuk mengirim data uji coba.</p>
        </div>
      </div>
    </>
  );

  const isExistingShortcut = editingShortcut !== null && shortcutActions.some(item => item.id === editingShortcut.id);

  /* Langkah ke-5 wizard tindakan pintasan: ekstrak nama kunci dari Schema parameter untuk membuat daftar langkah yang dipersonalisasi */
  const shortcutParamKeys = (() => {
    if (!editingShortcut) return [] as string[];
    const schema = parseBridgeActionParameterSchema(editingShortcut.parameterSchema);
    const properties = schema?.properties;
    return properties && typeof properties === "object" && !Array.isArray(properties)
      ? Object.keys(properties as Record<string, unknown>)
      : [];
  })();

  /* Blok interaksi verifikasi email: digunakan pada tab email di langkah ke-3 wizard tindakan pintasan */
  const shortcutEmailVerifyBlock = shortcutEmailStatus && !shortcutEmailStatus.providerConfigured ? (
    <p className="rb-hint">Server belum mengonfigurasi RESEND_API_KEY dan REALITY_BRIDGE_EMAIL_FROM.</p>
  ) : shortcutEmailStatus?.verified ? (
    <div className="rb-email-verified">
      <span className="rb-email-verified-value">
        <small>Terverifikasi</small>
        <b>{shortcutEmailStatus.recipient}</b>
      </span>
      <button type="button" className="rb-btn ghost rb-email-unlink" disabled={shortcutEmailBusy !== null}
        onClick={() => void removeShortcutEmail()}>
        {shortcutEmailBusy === "remove" ? "Melepas…" : "Lepas email"}
      </button>
    </div>
  ) : (
    <>
      <div className="rb-email-form">
        <input type="email" value={shortcutEmailInput} placeholder="Email penerima Anda"
          aria-label="Email penerima" autoComplete="email" inputMode="email"
          onChange={event => setShortcutEmailInput(event.target.value)} />
        <button type="button"
          className={`rb-btn ghost rb-email-submit${shortcutEmailBusy === "send" ? " is-busy" : shortcutEmailStatus?.verificationExpiresAt ? " is-sent" : ""}`}
          disabled={shortcutEmailBusy !== null || shortcutEmailStatus?.providerConfigured === false}
          onClick={() => void sendShortcutEmailCode()}>
          {shortcutEmailBusy === "send" ? "Mengirim…" : shortcutEmailStatus?.verificationExpiresAt ? "Kirim ulang" : "Kirim kode"}
        </button>
      </div>
      {shortcutEmailStatus?.verificationExpiresAt ? (
        <div className="rb-email-form">
          <input inputMode="numeric" maxLength={6} value={shortcutEmailCode} placeholder="Kode 6 digit"
            aria-label="Kode 6 digit" autoComplete="one-time-code"
            onChange={event => setShortcutEmailCode(event.target.value.replace(/\D/g, "").slice(0, 6))} />
          <button type="button"
            className={`rb-btn rb-email-submit${shortcutEmailBusy === "verify" ? " is-busy" : ""}`}
            disabled={shortcutEmailBusy !== null}
            onClick={() => void verifyShortcutEmailCode()}>
            {shortcutEmailBusy === "verify" ? "Memverifikasi…" : "Konfirmasi verifikasi"}
          </button>
        </div>
      ) : null}
    </>
  );

  return (
    <div className="reality-bridge-app-shell">
      <div className="reality-bridge-app">
        <header className={`rb-header${closing ? " closing" : ""}`}>
          <button type="button" className="rb-back" onClick={handleClose} aria-label="Kembali ke layar utama">{RB_ICON_CHEVRON}</button>
          {tab === "history" ? (
            <div className="rb-header-actions">
              {histSec === "feed" && feed.length > 0 ? (
                <button type="button" className="rb-iconbtn rb-trash" onClick={() => setConfirmClear(true)} aria-label="Hapus riwayat penerimaan">{RB_ICON_TRASH}</button>
              ) : null}
              <button
                type="button"
                className="rb-iconbtn"
                onClick={() => void syncNow()}
                disabled={syncing || !ready}
                aria-label="Muat ulang"
              ><span className="rb-refresh" style={{ transform: `rotate(${spinTurns * 360}deg)` }}>{RB_ICON_REFRESH}</span></button>
            </div>
          ) : (
            <button type="button" className="rb-iconbtn" onClick={() => setMenuOpen(true)} aria-label="Pengaturan bridge">{RB_ICON_DOTS}</button>
          )}
        </header>

        {tab === "history" ? (
          <div className="rb-chipbar rb-fixedbar">
            <div className="rb-chips">
              <button type="button" className={`rb-chip${histSec === "feed" ? " active" : ""}`} onClick={() => setHistSec("feed")}>Baru diterima</button>
              <button type="button" className={`rb-chip${histSec === "commands" ? " active" : ""}`} onClick={() => setHistSec("commands")}>Pintasan terbaru</button>
            </div>
          </div>
        ) : null}

        <div className="rb-body">
          {tab === "main" ? (
            <section>
              <div className="rb-hello">
                <h3>Reality Bridge iOS</h3>
                <button
                  type="button"
                  className="rb-add"
                  disabled={mainSec === "screen" && Boolean(screenChat.characterId)}
                  aria-label={mainSec === "rules" ? "Buat tautan baru" : mainSec === "shortcuts" ? "Buat tindakan pintasan baru" : mainSec === "queries" ? "Buat item data baru" : screenChat.characterId ? "Obrolan Cepat Layar sudah dikonfigurasi" : "Konfigurasi Obrolan Cepat Layar"}
                  onClick={() => {
                    if (mainSec === "rules") openRuleEditor(newRule(), false);
                    else if (mainSec === "shortcuts") openShortcutEditor(newShortcutAction(), false);
                    else if (mainSec === "queries") openDataItemEditor(newDataItem(), false);
                    else openScreenChatEditor(false);
                  }}
                >＋</button>
              </div>

              <div className="rb-tiles">
                <div className="rb-tile"><i>Penyimpanan cloud</i><b className={ready ? "ok" : "warn"}>{ready ? "Terhubung" : "Belum diatur"}</b></div>
                <div className="rb-tile"><i>Diterima hari ini</i><b>{feed.filter(entry => isToday(entry.receivedAt)).length} pesan</b></div>
                <div className="rb-tile"><i>Tautan aktif</i><b>{rules.filter(rule => rule.enabled).length} / {rules.length}</b></div>
              </div>
              {!ready ? (
                <p className="rb-hint" style={{ padding: "8px 4px 0" }}>Silakan buka "Pengaturan → Manajemen Data → Pencadangan Cloud" untuk mengisi konfigurasi Supabase; Reality Bridge dan pencadangan cloud menggunakan ruang penyimpanan yang sama.</p>
              ) : null}

            </section>
          ) : null}

          {tab === "history" ? (
            <section>
              {histSec === "feed" ? (
                <>
                  {feed.length === 0 ? (
                    <div className="rb-empty">
                      <b>Belum ada data yang diterima</b>
                      <p>Buat tautan baru di halaman "Pengaturan", wizard akan memandu Anda mengatur Pintasan; jalankan sekali lalu ketuk muat ulang di pojok kanan atas.</p>
                      <button type="button" className="rb-btn" onClick={() => { setMainSec("rules"); setTab("main"); }}>Buat tautan</button>
                    </div>
                  ) : feed.slice(0, 20).map(entry => (
                    <div key={entry.id + entry.receivedAt} className="rb-card rb-feed-item">
                      <div className="rb-feed-head">
                        <span className="rb-type">{entry.type}</span>
                        <span className="rb-time">{fmtTime(entry.receivedAt)}</span>
                      </div>
                      <p className="rb-payload">{(entry.processed || entry.payload).slice(0, 120)}</p>
                      <p className="rb-meta">{entry.actions.join("、")}{entry.error ? ` · Ada kendala: ${entry.error}` : ""}</p>
                    </div>
                  ))}
                </>
              ) : (
                recentCommands.length === 0 ? (
                  <div className="rb-empty">
                    <b>Belum ada riwayat pemanggilan</b>
                    <p>Setelah karakter memanggil tindakan pintasan, status eksekusi tiap perintah akan tampil di sini.</p>
                  </div>
                ) : (
                  recentCommands.map(command => (
                    <div className="rb-card rb-feed-item" key={command.id}>
                      <div className="rb-feed-head">
                        <span className="rb-type">{command.deliveryMode === "email" ? "Email" : "Push"}</span>
                        <span className="rb-time">{fmtTime(command.createdAt)}</span>
                      </div>
                      <p className="rb-payload rb-cmd-name">
                        {command.actionName}
                        <span className={`rb-cmd-mark ${command.status}`} title={shortcutStatusLabel(command.status)} aria-label={shortcutStatusLabel(command.status)}>
                          {command.status === "succeeded" ? RB_ICON_CHECK
                            : command.status === "failed" || command.status === "expired" || command.status === "cancelled" ? RB_ICON_CROSS
                            : RB_ICON_CLOCK}
                        </span>
                      </p>
                    </div>
                  ))
                )
              )}
            </section>
          ) : null}

          {tab === "main" ? (
            <section>
              <>
                  <div className="rb-chipbar">
                    <div className="rb-chips">
                      <button type="button" className={`rb-chip${mainSec === "rules" ? " active" : ""}`} onClick={() => setMainSec("rules")}>Tautan otomatis</button>
                      <button type="button" className={`rb-chip${mainSec === "shortcuts" ? " active" : ""}`} onClick={() => setMainSec("shortcuts")}>Tindakan pintasan</button>
                      <button type="button" className={`rb-chip${mainSec === "queries" ? " active" : ""}`} onClick={() => setMainSec("queries")}>Kueri aktif</button>
                      <button type="button" className={`rb-chip${mainSec === "screen" ? " active" : ""}`} onClick={() => setMainSec("screen")}>Obrolan layar</button>
                    </div>
                  </div>
                  {mainSec === "rules" ? (rules.length === 0 ? (
                    <div className="rb-empty">
                      <b>Belum ada tautan</b>
                      <p>Tautan menjalankan tindakan secara otomatis saat sinyal tertentu diterima, misalnya memberi tahu karakter saat SMS bank masuk dan menunggu balasan.</p>
                      <button type="button" className="rb-btn" onClick={() => openRuleEditor(newRule(), false)}>Buat tautan baru</button>
                    </div>
                  ) : (
                    <div className="rb-grid">
                      {rules.map(rule => {
                        const lastRun = getBridgeRuleLastRunAt(rule.id);
                        const fired = rule.enabled && lastRun > 0 && Date.now() - lastRun < 10 * 60_000;
                        return (
                          <div
                            key={rule.id}
                            className={`rb-rcard${rule.enabled ? "" : " off"}`}
                            onClick={() => openRuleEditor({ ...rule, process: { ...rule.process }, actions: { ...rule.actions } }, true)}
                          >
                            <div className="rb-rtop">
                              <span className="rb-icchip">{ruleIcon(rule)}</span>
                              {fired ? <span className="rb-fired-tag">Terpicu {fmtHM(lastRun)}</span> : null}
                            </div>
                            <b>{rule.name || `Saat menerima "${rule.matchType}"`}</b>
                            <p className="rb-rsum">{summarize(rule)}</p>
                            <div className="rb-rfoot">
                              <span className="rb-rstate">{rule.enabled ? "Aktif" : "Dinonaktifkan"}</span>
                              <button
                                type="button"
                                className={`rb-switch small ${rule.enabled ? "on" : ""}`}
                                onClick={event => {
                                  event.stopPropagation();
                                  persistRules(rules.map(r => r.id === rule.id ? { ...r, enabled: !r.enabled } : r));
                                }}
                                aria-label="Aktifkan tautan"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )) : null}

                  {mainSec === "shortcuts" ? (shortcutActions.length === 0 ? (
                    <div className="rb-empty">
                      <b>Belum ada tindakan pintasan</b>
                      <p>Hubungkan alat karakter ke Pintasan iOS yang sudah Anda miliki. Saat dipanggil karakter, notifikasi sistem akan muncul dan berjalan saat diketuk.</p>
                      <button type="button" className="rb-btn" onClick={() => openShortcutEditor(newShortcutAction(), false)}>Buat tindakan pintasan</button>
                    </div>
                  ) : (
                    <div className="rb-grid">
                      {shortcutActions.map(action => (
                        <div key={action.id} className={`rb-rcard${action.enabled ? "" : " off"}`}
                          onClick={() => openShortcutEditor({ ...action }, true)}>
                          <div className="rb-rtop">
                            <span className="rb-icchip">{RB_ICON_PHONE}</span>
                            <span className="rb-type">{action.deliveryMode === "email" ? "Email otomatis" : "Ketuk notifikasi"}</span>
                          </div>
                          <b>{action.name}</b>
                          <p className="rb-rsum">{action.shortcutName} · {action.description}</p>
                          <div className="rb-rfoot">
                            <span className="rb-rstate">{action.resultMode === "none" ? "Tanpa menunggu hasil" : action.resultMode === "image" ? "Kirim balik gambar" : "Kirim balik teks"}</span>
                            <button
                              type="button"
                              className={`rb-switch small ${action.enabled ? "on" : ""}`}
                              onClick={event => {
                                event.stopPropagation();
                                persistShortcutActions(shortcutActions.map(item => item.id === action.id ? { ...item, enabled: !item.enabled } : item));
                              }}
                              aria-label="Aktifkan tindakan pintasan"
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )) : null}

                  {mainSec === "queries" ? (dataItems.length === 0 ? (
                    <div className="rb-empty">
                      <b>Belum ada item data</b>
                      <p>Setelah mendefinisikan item data, karakter dapat mengecek status ponsel secara real-time. Perlu diunggah berkala lewat Pintasan; lihat panduan untuk cara pengaturan.</p>
                      <button type="button" className="rb-btn" onClick={() => openDataItemEditor(newDataItem(), false)}>Buat item data</button>
                    </div>
                  ) : (
                    <>
                      <div className="rb-grid">
                        {dataItems.map(item => (
                          <div key={item.id} className="rb-rcard" onClick={() => openDataItemEditor({ ...item }, true)}>
                            <div className="rb-rtop">
                              <span className="rb-type">{item.key}</span>
                            </div>
                            <b>{item.name}</b>
                            <p className="rb-rsum">{item.description || "(Deskripsi belum diisi)"}</p>
                            <div className="rb-rfoot">
                              <button type="button" className="rb-link" onClick={event => { event.stopPropagation(); copy(stateUrl(item.key), "Alamat unggah"); }}>Salin alamat unggah</button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </>
                  )) : null}

                  {mainSec === "screen" ? (
                    screenChat.characterId ? (
                      <div className="rb-grid">
                        <div className={`rb-rcard${screenChat.enabled ? "" : " off"}`} onClick={() => openScreenChatEditor(true)}>
                          <div className="rb-rtop">
                            <span className="rb-icchip">{RB_ICON_CHAT}</span>
                            <span className="rb-type">{personalScreenChatReady ? "Cloud pribadi terhubung" : "Perlu pembaruan cloud pribadi"}</span>
                          </div>
                          <b>Obrolan Cepat Layar</b>
                          <p className="rb-rsum">Ketuk dua kali tombol mengambang untuk mengirim layar saat ini ke {charName(screenChat.characterId)} dan mengobrol berkelanjutan langsung di dialog sistem.</p>
                          <div className="rb-rfoot">
                            <span className="rb-rstate">{screenChat.enabled ? "Aktif" : "Dinonaktifkan"}</span>
                            <button
                              type="button"
                              className={`rb-switch small ${screenChat.enabled ? "on" : ""}`}
                              onClick={event => {
                                event.stopPropagation();
                                if (!screenChat.enabled && !personalScreenChatReady) {
                                  onNotice?.(personalPushActive ? "Silakan deploy ulang versi terbaru cloud pribadi" : "Silakan deploy cloud pribadi terlebih dahulu");
                                  return;
                                }
                                updateScreenChat({ enabled: !screenChat.enabled });
                              }}
                              aria-label={screenChat.enabled ? "Nonaktifkan Obrolan Cepat Layar" : "Aktifkan Obrolan Cepat Layar"}
                            />
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="rb-empty">
                        <b>Obrolan Cepat Layar belum dikonfigurasi</b>
                        <p>Ketuk dua kali tombol mengambang iPhone untuk mengirim layar saat ini ke karakter dan mengobrol berkelanjutan langsung di dialog sistem.</p>
                        <button type="button" className="rb-btn" onClick={() => openScreenChatEditor(false)}>Mulai konfigurasi</button>
                      </div>
                    )
                  ) : null}
              </>
            </section>
          ) : null}

        </div>

        {confirmClear ? (
          <div className="rb-modal-mask rb-menu-mask" onClick={() => setConfirmClear(false)}>
            <div className="rb-modal rb-glass-modal" onClick={event => event.stopPropagation()}>
              <b className="rb-modal-title">Hapus riwayat penerimaan?</b>
              <p className="rb-help">Hanya menghapus daftar riwayat lokal; tindakan yang sudah dijalankan (pesan tersimpan, memori, kalender) tidak terpengaruh.</p>
              <div className="rb-editor-btns">
                <button type="button" className="rb-btn ghost" onClick={() => setConfirmClear(false)}>Batal</button>
                <button type="button" className="rb-btn ghost danger" onClick={() => {
                  clearBridgeFeed();
                  setFeed([]);
                  setConfirmClear(false);
                  onNotice?.("Riwayat penerimaan dihapus");
                }}>Hapus</button>
              </div>
            </div>
          </div>
        ) : null}

        {menuOpen ? (
          <div className="rb-modal-mask rb-menu-mask" onClick={() => setMenuOpen(false)}>
            <div className="rb-modal rb-glass-modal" onClick={event => event.stopPropagation()}>
              <b className="rb-modal-title">Pengaturan bridge</b>
              <div className="rb-main-row">
                <span className="rb-icchip">{RB_ICON_PHONE}</span>
                <div className="rb-main-text">
                  <b>Terima pesan Pintasan</b>
                  <p>{ready ? "Menerima otomatis saat aplikasi terbuka atau tetap aktif di latar belakang" : "Silakan atur penyimpanan cloud terlebih dahulu (Pengaturan → Manajemen Data → Pencadangan Cloud)"}</p>
                </div>
                <button
                  type="button"
                  className={`rb-switch ${settings.enabled ? "on" : ""}`}
                  onClick={() => updateSettings({ enabled: !settings.enabled })}
                  aria-label="Terima pesan Pintasan"
                />
              </div>
              {settings.enabled ? (
                <div className="rb-freq">
                  {FREQ_OPTIONS.map(opt => (
                    <button
                      key={opt.value}
                      type="button"
                      className={settings.pollSeconds === opt.value ? "sel" : ""}
                      onClick={() => updateSettings({ pollSeconds: opt.value })}
                    >{opt.label}</button>
                  ))}
                </div>
              ) : null}
              <div className="rb-main-row">
                <span className="rb-icchip">{RB_ICON_BROADCAST}</span>
                <div className="rb-main-text">
                  <b>Izinkan langganan aplikasi kustom</b>
                  <p>Setiap data yang diterima diteruskan ke aplikasi kustom yang melanggan bridge.data</p>
                </div>
                <button
                  type="button"
                  className={`rb-switch ${settings.broadcastToApps ? "on" : ""}`}
                  onClick={() => updateSettings({ broadcastToApps: !settings.broadcastToApps })}
                  aria-label="Izinkan langganan aplikasi kustom"
                />
              </div>
            </div>
          </div>
        ) : null}

        {editing ? (
          <div className="rb-modal-mask" onClick={() => setEditing(null)}>
          <div className="rb-modal rb-editor" onClick={event => event.stopPropagation()}>
            <b className="rb-modal-title">{isExistingRule ? "Edit tautan" : "Buat tautan baru"}</b>

            <div className="rb-wiz-steps">
              {[1, 2, 3, 4, 5, 6].map(n => (
                <Fragment key={n}>
                  {n > 1 ? <i className={`rb-wiz-line${n <= wizMax ? " done" : ""}`} /> : null}
                  <button
                    type="button"
                    className={`rb-wiz-dot${n === wizStep ? " cur" : n < wizStep ? " done" : ""}`}
                    disabled={!isExistingRule && n > wizMax}
                    onClick={() => setWizStep(n)}
                    aria-label={`Langkah ${n} ${WIZ_STEP_NAMES[n - 1]}`}
                  >{n < wizStep ? "✓" : n}</button>
                </Fragment>
              ))}
            </div>
            <p className="rb-wiz-label">{WIZ_STEP_NAMES[wizStep - 1]}</p>

            {wizStep === 1 ? (
              <div className="rb-wiz-page">
                <p className="rb-wiz-intro">Fungsi tautan: saat iPhone mengirim sinyal tertentu, tindakan yang Anda atur akan dijalankan otomatis. Sebelum mulai, pastikan jalur data sudah terhubung.</p>
                {ready ? (
                  <div className="rb-wiz-ok">✓ Penyimpanan cloud terhubung, langkah ini selesai otomatis</div>
                ) : (
                  <>
                    <div className="rb-wiz-warn">Penyimpanan cloud belum dikonfigurasi</div>
                    <p className="rb-help">Buka "Pengaturan → Manajemen Data → Pencadangan Cloud" untuk mengisi alamat proyek dan kunci Supabase. Reality Bridge dan pencadangan cloud memakai ruang penyimpanan yang sama sehingga tidak perlu diatur ulang.</p>
                  </>
                )}
                <p className="rb-hint">Di sisi iPhone juga diperlukan Pintasan yang bertugas mengunggah data; jika belum dibuat, langkah berikutnya akan memandu Anda.</p>
              </div>
            ) : null}

            {wizStep === 2 ? (
              <div className="rb-wiz-page">
                {feedSignals.length > 0 ? (
                  <>
                    <div className="rb-wiz-ok">✓ Sinyal sudah pernah diterima, berarti Pintasan berjalan normal; bisa langsung ke langkah berikutnya</div>
                    <details className="rb-more">
                      <summary>Perlu membuat Pintasan lagi? Buka panduan</summary>
                      <div className="rb-more-body">{shortcutSteps}</div>
                    </details>
                  </>
                ) : (
                  <>
                    <p className="rb-wiz-tip">Buat otomatisasi untuk mengunggah data di aplikasi "Pintasan" iPhone:</p>
                    {shortcutSteps}
                    <p className="rb-hint">Setelah dibuat, jalankan manual sekali untuk mengirim data uji coba agar nama sinyalnya bisa langsung dipilih di langkah berikutnya.</p>
                  </>
                )}
                <details className="rb-more">
                  <summary>Opsional: peningkatan luring (tetap terpicu meski ponsel mini tertutup)</summary>
                  <div className="rb-more-body">
                    <p className="rb-hint">Setelah tindakan "Ambil Isi URL" (mengunggah data) pada otomatisasi tersebut, <b>tambahkan satu "Ambil Isi URL" lagi</b> dengan metode GET ke alamat berikut (tanpa header maupun badan permintaan). Dengan ini, saat ponsel mini tertutup penuh, tautan yang memiliki "Minta membalas" akan dijalankan oleh server dan balasannya dikirim lewat notifikasi sistem; saat ponsel mini aktif, server otomatis mengalah tanpa efek samping.</p>
                    {wakeUrl ? (
                      <div className="rb-code" onClick={() => copy(wakeUrl, "Alamat pemicu")}><code>{wakeUrl}</code><span className="rb-copy">Salin</span></div>
                    ) : (
                      <p className="rb-hint">(Alamat pemicu khusus Anda akan muncul setelah masuk ke akun)</p>
                    )}
                    <p className="rb-hint">Syarat: "Push luring" sudah diaktifkan di pengaturan obrolan. Alamat pemicu berisi token khusus Anda, mohon jangan dibagikan.</p>
                  </div>
                </details>
              </div>
            ) : null}

            {wizStep === 3 ? (
            <div className="rb-wiz-page">
            {feedSignals.length > 0 ? (
              <>
                <p className="rb-wiz-tip">Pilih dari sinyal yang baru diterima agar sama persis dengan sisi Pintasan:</p>
                <div className="rb-signal-chips">
                  {feedSignals.map(signal => (
                    <button
                      key={signal}
                      type="button"
                      className={`rb-signal-chip${editing.matchType === signal ? " sel" : ""}`}
                      onClick={() => setEditing({ ...editing, matchType: signal })}
                    >{signal}</button>
                  ))}
                </div>
              </>
            ) : (
              <p className="rb-help">Belum ada sinyal yang diterima. Kembali ke langkah sebelumnya untuk membuat Pintasan sesuai panduan, lalu jalankan manual di iPhone.</p>
            )}
            <button type="button" className="rb-btn ghost" disabled={syncing || !ready} onClick={() => void syncNow()}>
              {syncing ? "Memuat ulang…" : "Baru mengirim data uji coba? Ketuk untuk muat ulang"}
            </button>
            <label>Nama sinyal
              <input value={editing.matchType} maxLength={60} placeholder="Contoh: duanxin (harus sama dengan yang diisi di Pintasan)"
                onChange={event => setEditing({ ...editing, matchType: event.target.value })} />
            </label>
            <p className="rb-hint">Nama sinyal adalah label yang Anda berikan untuk jenis pesan ini. Isi * agar cocok dengan pesan apa pun.</p>
            <label>Jeda pemicu
              <select
                value={editing.cooldownMinutes ?? 0}
                onChange={event => setEditing({ ...editing, cooldownMinutes: Number(event.target.value) || 0 })}
              >
                <option value={0}>Tanpa batas, terpicu setiap kali</option>
                <option value={5}>Hanya terpicu sekali dalam 5 menit</option>
                <option value={15}>Hanya terpicu sekali dalam 15 menit</option>
                <option value={30}>Hanya terpicu sekali dalam 30 menit</option>
                <option value={60}>Hanya terpicu sekali dalam 1 jam</option>
                <option value={180}>Hanya terpicu sekali dalam 3 jam</option>
                <option value={720}>Hanya terpicu sekali dalam 12 jam</option>
                <option value={1440}>Hanya terpicu sekali dalam 24 jam</option>
              </select>
            </label>
            <p className="rb-hint">Saat sinyal yang sama diterima berulang dalam waktu singkat (misalnya membuka aplikasi tertentu beberapa kali dalam satu jam), pesan duplikat dalam masa jeda hanya diarsipkan dan tidak mengganggu karakter.</p>
            </div>
            ) : null}

            {wizStep === 4 ? (
            <div className="rb-wiz-page">
            <p className="rb-wiz-tip">Konten mentah yang diterima (misalnya seluruh isi SMS) dapat diolah terlebih dahulu sebelum diberikan ke karakter:</p>
            <div className="rb-seg">
              {([["raw", "Pakai apa adanya"], ["template", "Gunakan pola kalimat"], ["ai", "Proses dengan AI dulu"]] as const).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  className={editing.process.mode === mode ? "sel" : ""}
                  onClick={() => setEditing({ ...editing, process: { ...editing.process, mode } })}
                >{label}</button>
              ))}
            </div>
            {editing.process.mode === "template" ? (
              <label>Pola kalimat ({"{payload}"} mewakili konten yang diterima)
                <input value={editing.process.template ?? ""} placeholder="Contoh: Hari ini saya berjalan {payload} langkah"
                  onChange={event => setEditing({ ...editing, process: { ...editing.process, template: event.target.value } })} />
              </label>
            ) : null}
            {editing.process.mode === "ai" ? (
              <label>Beri tahu AI cara memprosesnya
                <textarea value={editing.process.prompt ?? ""} rows={2} placeholder="Contoh: Ringkas SMS bank ini menjadi satu kalimat 'berapa yang dibelanjakan dan di mana'"
                  onChange={event => setEditing({ ...editing, process: { ...editing.process, prompt: event.target.value } })} />
              </label>
            ) : null}
            </div>
            ) : null}

            {wizStep === 5 ? (
            <div className="rb-wiz-page">
            <p className="rb-wiz-tip">Tindakan yang dilakukan saat sinyal diterima (bisa pilih lebih dari satu):</p>

            <div className="rb-action">
              <label className="rb-check">
                <input type="checkbox" checked={!!editing.actions.chat}
                  onChange={event => setEditing({
                    ...editing,
                    actions: {
                      ...editing.actions,
                      chat: event.target.checked
                        ? { characterId: characters[0]?.id ?? "", role: "user", requestReply: true }
                        : undefined,
                    },
                  })} />
                Beri tahu karakter
              </label>
              {editing.actions.chat ? (
                <div className="rb-action-body grid2">
                  <select value={editing.actions.chat.characterId}
                    onChange={event => setEditing({ ...editing, actions: { ...editing.actions, chat: { ...editing.actions.chat!, characterId: event.target.value } } })}>
                    {characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  {(editing.actions.chat.historyRole || editing.actions.chat.role) !== "assistant" ? (
                    <label className="rb-check small">
                      <input type="checkbox" checked={editing.actions.chat.requestReply}
                        onChange={event => setEditing({ ...editing, actions: { ...editing.actions, chat: { ...editing.actions.chat!, requestReply: event.target.checked } } })} />
                      Minta membalas
                    </label>
                  ) : <span aria-hidden="true" />}
                  <select value={editing.actions.chat.role}
                    onChange={event => setEditing({ ...editing, actions: { ...editing.actions, chat: { ...editing.actions.chat!, role: event.target.value as "user" | "assistant" | "system" } } })}>
                    <option value="user">Tampil sebagai ucapan saya</option>
                    <option value="assistant">Tampil sebagai ucapan karakter</option>
                    <option value="system">Tampil sebagai teks narasi kecil</option>
                  </select>
                  <select value={editing.actions.chat.historyRole ?? ""}
                    onChange={event => setEditing({
                      ...editing,
                      actions: {
                        ...editing.actions,
                        chat: {
                          ...editing.actions.chat!,
                          historyRole: (event.target.value || undefined) as "user" | "assistant" | "system" | undefined,
                        },
                      },
                    })}>
                    <option value="">Karakter mencatat: sama seperti tampilan</option>
                    <option value="user">Karakter mencatat: ucapan saya</option>
                    <option value="assistant">Karakter mencatat: ucapannya sendiri</option>
                    <option value="system">Karakter mencatat: kejadian yang berlangsung</option>
                  </select>
                </div>
              ) : null}
            </div>

            <div className="rb-action">
              <label className="rb-check">
                <input type="checkbox" checked={!!editing.actions.memory}
                  onChange={event => setEditing({
                    ...editing,
                    actions: { ...editing.actions, memory: event.target.checked ? { characterId: characters[0]?.id ?? "", type: "long_term" } : undefined },
                  })} />
                Minta karakter mengingat hal ini
              </label>
              {editing.actions.memory ? (
                <div className="rb-action-body grid2">
                  <select value={editing.actions.memory.characterId}
                    onChange={event => setEditing({ ...editing, actions: { ...editing.actions, memory: { ...editing.actions.memory!, characterId: event.target.value } } })}>
                    {characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  <select value={editing.actions.memory.type}
                    onChange={event => setEditing({ ...editing, actions: { ...editing.actions, memory: { ...editing.actions.memory!, type: event.target.value as "long_term" | "core" } } })}>
                    <option value="long_term">Memori biasa</option>
                    <option value="core">Memori penting</option>
                  </select>
                </div>
              ) : null}
            </div>

            <div className="rb-action">
              <label className="rb-check">
                <input type="checkbox" checked={!!editing.actions.timeline}
                  onChange={event => setEditing({
                    ...editing,
                    actions: { ...editing.actions, timeline: event.target.checked ? { characterId: characters[0]?.id ?? "" } : undefined },
                  })} />
                Catat ke memori jangka pendek bersama karakter
              </label>
              {editing.actions.timeline ? (
                <div className="rb-action-body grid2">
                  <select value={editing.actions.timeline.characterId}
                    onChange={event => setEditing({ ...editing, actions: { ...editing.actions, timeline: { characterId: event.target.value } } })}>
                    {characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
              ) : null}
            </div>

            <div className="rb-action">
              <label className="rb-check">
                <input type="checkbox" checked={!!editing.actions.card}
                  onChange={event => setEditing({
                    ...editing,
                    actions: { ...editing.actions, card: event.target.checked ? { characterId: characters[0]?.id ?? "" } : undefined },
                  })} />
                Jadikan kartu lalu kirim ke obrolan
              </label>
              {editing.actions.card ? (
                <div className="rb-action-body">
                  <select value={editing.actions.card.characterId}
                    onChange={event => setEditing({ ...editing, actions: { ...editing.actions, card: { characterId: event.target.value } } })}>
                    {characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
              ) : null}
            </div>

            <div className="rb-action">
              <label className="rb-check">
                <input type="checkbox" checked={!!editing.actions.calendar}
                  onChange={event => setEditing({
                    ...editing,
                    actions: { ...editing.actions, calendar: event.target.checked ? { direction: "future" as const, durationMinutes: 60 } : undefined },
                  })} />
                Catat ke kalender hari ini
              </label>
              {editing.actions.calendar ? (
                <div className="rb-action-body grid2">
                  <select
                    value={editing.actions.calendar.direction ?? "future"}
                    onChange={event => setEditing({
                      ...editing,
                      actions: { ...editing.actions, calendar: { ...editing.actions.calendar!, direction: event.target.value === "past" ? "past" : "future", durationMinutes: editing.actions.calendar!.durationMinutes ?? 60 } },
                    })}
                  >
                    <option value="past">Catat yang baru berlalu</option>
                    <option value="future">Catat yang akan datang</option>
                  </select>
                  <select
                    value={editing.actions.calendar.durationMinutes ?? 60}
                    onChange={event => setEditing({
                      ...editing,
                      actions: { ...editing.actions, calendar: { ...editing.actions.calendar!, direction: editing.actions.calendar!.direction ?? "future", durationMinutes: Number(event.target.value) || 60 } },
                    })}
                  >
                    <option value={15}>15 menit</option>
                    <option value={30}>30 menit</option>
                    <option value={60}>1 jam</option>
                    <option value={90}>1,5 jam</option>
                    <option value={120}>2 jam</option>
                    <option value={180}>3 jam</option>
                  </select>
                </div>
              ) : null}
            </div>

            <div className="rb-action">
              <label className="rb-check">
                <input type="checkbox" checked={!!editing.actions.shortcut}
                  onChange={event => setEditing({
                    ...editing,
                    actions: {
                      ...editing.actions,
                      shortcut: event.target.checked
                        ? { actionId: shortcutActions.find(item => item.enabled && item.deliveryMode !== "email")?.id ?? "" }
                        : undefined,
                    },
                  })} />
                Jalankan tindakan pintasan
              </label>
              {editing.actions.shortcut ? (
                <div className="rb-action-body">
                  {shortcutActions.some(item => item.enabled && item.deliveryMode !== "email") ? (
                    <>
                      <select value={editing.actions.shortcut.actionId}
                        onChange={event => setEditing({ ...editing, actions: { ...editing.actions, shortcut: { actionId: event.target.value } } })}>
                        {shortcutActions.filter(item => item.enabled && item.deliveryMode !== "email").map(item => (
                          <option key={item.id} value={item.id}>{item.name}</option>
                        ))}
                      </select>
                      <p className="rb-help">Saat cocok, notifikasi untuk menjalankan tindakan pintasan ini akan dikirim dan dijalankan saat diketuk; jika aplikasi ditutup paksa, cloud pribadi akan mengirimkannya.</p>
                    </>
                  ) : (
                    <p className="rb-help">Belum ada tindakan pintasan bertipe push yang tersedia—buat terlebih dahulu di tab "Tindakan pintasan".</p>
                  )}
                </div>
              ) : null}
            </div>

            </div>
            ) : null}

            {wizStep === 6 ? (
              <div className="rb-wiz-page">
                <div className="rb-wiz-summary">
                  <b>{editing.name.trim() || `Saat menerima "${editing.matchType.trim() || "……"}"`}</b>
                  <p>{summarize(editing)}</p>
                </div>
                <p className="rb-help">Setelah disimpan, jalankan Pintasan terkait di iPhone sekali, lalu buka tab "Riwayat" dan ketuk muat ulang di pojok kanan atas; jika data ini muncul, berarti tautan sudah aktif.</p>
                {isExistingRule ? (
                  <button
                    type="button"
                    className="rb-del-link"
                    onClick={() => {
                      persistRules(rules.filter(rule => rule.id !== editing.id));
                      setEditing(null);
                      onNotice?.("Tautan dihapus");
                    }}
                  >Hapus tautan ini</button>
                ) : null}
              </div>
            ) : null}

            <div className="rb-wiz-nav">
              {wizStep > 1 ? (
                <button type="button" className="rb-wiz-back" onClick={() => setWizStep(wizStep - 1)} aria-label="Langkah sebelumnya">{RB_ICON_CHEVRON}</button>
              ) : null}
              <button
                type="button"
                className={`rb-wiz-next${wizStep === 3 && !editing.matchType.trim() ? " dim" : ""}`}
                onClick={wizNext}
                aria-label={wizStep === 6 ? "Simpan tautan" : "Langkah berikutnya"}
              >{wizStep === 6 ? RB_ICON_CHECK : RB_ICON_ARROW}</button>
            </div>
          </div>
          </div>
        ) : null}

        {editingShortcut ? (
          <div className="rb-modal-mask" onClick={() => setEditingShortcut(null)}>
            <div className="rb-modal rb-editor" onClick={event => event.stopPropagation()}>
              <b className="rb-modal-title">{isExistingShortcut ? "Edit tindakan pintasan" : "Buat tindakan pintasan baru"}</b>

              <div className="rb-wiz-steps">
                {[1, 2, 3, 4, 5, 6].map(n => (
                  <Fragment key={n}>
                    {n > 1 ? <i className={`rb-wiz-line${n <= swizMax ? " done" : ""}`} /> : null}
                    <button
                      type="button"
                      className={`rb-wiz-dot${n === swizStep ? " cur" : n < swizStep ? " done" : ""}`}
                      disabled={!isExistingShortcut && n > swizMax}
                      onClick={() => setSwizStep(n)}
                      aria-label={`Langkah ${n} ${SWIZ_STEP_NAMES[n - 1]}`}
                    >{n < swizStep ? "✓" : n}</button>
                  </Fragment>
                ))}
              </div>
              <p className="rb-wiz-label">{SWIZ_STEP_NAMES[swizStep - 1]}</p>

              {swizStep === 1 ? (
                <div className="rb-wiz-page">
                  <p className="rb-wiz-intro">Tindakan pintasan adalah "tangan" karakter: setelah karakter memanggil alat, iPhone Anda menampilkan notifikasi sistem yang menjalankan Pintasan saat diketuk, dan hasilnya juga bisa dikirim balik ke karakter.</p>
                  {ready ? (
                    <div className="rb-wiz-ok">✓ Penyimpanan cloud terhubung, langkah ini selesai otomatis</div>
                  ) : (
                    <>
                      <div className="rb-wiz-warn">Penyimpanan cloud belum dikonfigurasi</div>
                      <p className="rb-help">Buka "Pengaturan → Manajemen Data → Pencadangan Cloud" untuk mengisi alamat proyek dan kunci Supabase.</p>
                    </>
                  )}
                </div>
              ) : null}

              {swizStep === 2 ? (
                <div className="rb-wiz-page">
                  <label>Nama alat (nama tindakan yang dilihat karakter)
                    <input value={editingShortcut.name} maxLength={30} placeholder="Contoh: Buka WeChat dan ambil tangkapan layar"
                      onChange={event => {
                        const value = event.target.value;
                        const follows = !editingShortcut.shortcutName.trim() || editingShortcut.shortcutName === editingShortcut.name;
                        setEditingShortcut({ ...editingShortcut, name: value, shortcutName: follows ? value : editingShortcut.shortcutName });
                      }} />
                  </label>
                  <label>Deskripsi kegunaan (beri tahu karakter kapan harus memanggilnya)
                    <textarea value={editingShortcut.description} rows={3} maxLength={300}
                      placeholder="Contoh: Saat diizinkan pengguna, buka WeChat, tunggu beberapa detik sesuai pengaturan, ambil tangkapan layar, lalu kirim balik gambarnya"
                      onChange={event => setEditingShortcut({ ...editingShortcut, description: event.target.value })} />
                  </label>
                  <p className="rb-hint">Deskripsi kegunaan akan masuk ke daftar alat karakter dan menjadi satu-satunya acuan karakter untuk menilai "kapan alat ini perlu dipakai"; tulis sejelas dan sedetail mungkin.</p>
                </div>
              ) : null}

              {swizStep === 3 ? (
                <div className="rb-wiz-page">
                  <div className="rb-seg">
                    <button type="button" className={editingShortcut.deliveryMode === "push" ? "sel" : ""}
                      onClick={() => setEditingShortcut({ ...editingShortcut, deliveryMode: "push" })}>Notifikasi sistem</button>
                    <button type="button" className={editingShortcut.deliveryMode === "email" ? "sel" : ""}
                      onClick={() => setEditingShortcut({ ...editingShortcut, deliveryMode: "email" })}>Email otomatis (eksperimen)</button>
                  </div>
                  {editingShortcut.deliveryMode === "push" ? (
                    <>
                      <p className="rb-help">Saat dipanggil karakter, iPhone Anda menampilkan notifikasi sistem dan Pintasan terkait akan berjalan saat notifikasi diketuk.</p>
                      <p className="rb-hint">Syarat: ponsel mini sudah ditambahkan ke Layar Utama iPhone, dan "Push luring" sudah diaktifkan di pengaturan obrolan.</p>
                    </>
                  ) : (
                    <>
                      <p className="rb-help">Saat email pemicu diterima, otomatisasi iOS akan "Jalankan Segera" tanpa perlu diketuk. Fitur eksperimen: eksekusi pertama mungkin tetap meminta izin, dan sebagian tindakan saat layar terkunci dapat dibatasi iOS.</p>
                      <p className="rb-hint">Email hanya menjadi jalur pemicu tindakan: ucapan karakter tetap dikirim lewat push luring, jadi push luring harus tetap aktif agar tindakan ini tetap bisa terpicu saat aplikasi tertutup.</p>
                      <p className="rb-wiz-tip">Verifikasi alamat email di aplikasi "Mail" iPhone yang dapat menerima pesan instan (hanya iCloud / Exchange yang mendukung push real-time):</p>
                      {shortcutEmailVerifyBlock}
                      <p className="rb-hint">Masukkan juga pengirim <button type="button" className="rb-copychip" onClick={() => copy(shortcutEmailStatus?.senderAddress || "bridge@notify.floatbubble.top", "Alamat pengirim")}>{shortcutEmailStatus?.senderAddress || "bridge@notify.floatbubble.top"}</button> ke daftar aman (whitelist) email agar email pemicu tidak masuk spam dan gagal diterima otomatisasi.</p>
                      <details className="rb-more">
                        <summary>Cara mengaktifkan email / mengatur whitelist</summary>
                        <div className="rb-more-body">
                          <p className="rb-hint"><b>Email iCloud (disarankan)</b>: Pengaturan → nama Anda di bagian atas → iCloud → aktifkan "Mail iCloud", lalu ikuti petunjuk untuk membuat alamat @icloud.com (dibuat sekali untuk selamanya). ID Apple regional Tiongkok juga mendukung, hanya saja belum aktif secara bawaan.</p>
                          <p className="rb-hint"><b>Email QQ (metode Exchange)</b>: aktifkan layanan di aplikasi/web Mail QQ pada "Pengaturan → Akun" dan buat <b>Kode Otorisasi</b>; lalu di iPhone buka "Pengaturan → Mail → Akun → Tambah Akun → Microsoft Exchange", isi email dengan alamat Mail QQ, kata sandi dengan <b>Kode Otorisasi</b> (bukan kata sandi QQ), dan server dengan ex.qq.com. Akun yang ditambahkan lewat "Lainnya (IMAP)" paling lama mengambil email tiap 15 menit sehingga akan terlambat hingga kedaluwarsa.</p>
                          <p className="rb-hint"><b>Whitelist</b>: pada Mail QQ tambahkan pengirim di "Pengaturan → Anti-Spam → Pengaturan Whitelist Alamat Email"; pada iCloud simpan pengirim ke "Kontak", atau tandai pesan yang salah terdeteksi sebagai "Bukan Spam" di folder Sampah.</p>
                        </div>
                      </details>
                    </>
                  )}
                </div>
              ) : null}

              {swizStep === 4 ? (
                <div className="rb-wiz-page">
                  <fieldset className="rb-fieldset">
                    <legend>Parameter eksekusi Pintasan yang perlu dihasilkan karakter (teks/angka)</legend>
                    <p className="rb-hint">Contoh: meminta karakter menghasilkan teks yang akan dikirim ke Catatan asli ponsel Anda—nama parameter: memo, tipe: teks, deskripsi parameter: isi yang akan ditulis ke Catatan. Biarkan kosong jika tidak perlu parameter.</p>
                    {paramAdvanced ? (
                      <>
                        <textarea className="rb-schema-input" value={editingShortcut.parameterSchema} rows={7} maxLength={8000}
                          aria-label="JSON Schema Parameter"
                          onChange={event => setEditingShortcut({ ...editingShortcut, parameterSchema: event.target.value })} />
                        <p className="rb-hint">Mode lanjutan: edit JSON Schema secara langsung.
                          <button type="button" className="rb-link" onClick={() => {
                            const rows = parseShortcutParamRows(editingShortcut.parameterSchema);
                            if (rows === null) { onNotice?.("Struktur JSON saat ini cukup kompleks sehingga tidak dapat diubah ke daftar sederhana"); return; }
                            setParamRows(rows);
                            setParamAdvanced(false);
                          }}>Kembali ke mode sederhana</button>
                        </p>
                      </>
                    ) : (
                      <>
                        {paramRows.map((row, index) => (
                          <div className="rb-param-row" key={index}>
                            <input className="rb-param-key" value={row.key} maxLength={40} placeholder="Nama parameter (bahasa Inggris)"
                              onChange={event => {
                                const value = event.target.value.replace(/[^a-zA-Z0-9_]/g, "");
                                const rows = paramRows.map((r, i) => i === index ? { ...r, key: value } : r);
                                setParamRows(rows);
                                setEditingShortcut({ ...editingShortcut, parameterSchema: buildShortcutParamSchema(rows) });
                              }} />
                            <select value={row.type}
                              onChange={event => {
                                const value = (event.target.value === "number" ? "number" : "string") as ShortcutParamRow["type"];
                                const rows = paramRows.map((r, i) => i === index ? { ...r, type: value } : r);
                                setParamRows(rows);
                                setEditingShortcut({ ...editingShortcut, parameterSchema: buildShortcutParamSchema(rows) });
                              }}>
                              <option value="string">Teks</option>
                              <option value="number">Angka</option>
                            </select>
                            <input className="rb-param-desc" value={row.description} maxLength={120} placeholder="Deskripsi parameter"
                              onChange={event => {
                                const rows = paramRows.map((r, i) => i === index ? { ...r, description: event.target.value } : r);
                                setParamRows(rows);
                                setEditingShortcut({ ...editingShortcut, parameterSchema: buildShortcutParamSchema(rows) });
                              }} />
                            <button type="button" className="rb-param-remove" aria-label="Hapus parameter"
                              onClick={() => {
                                const rows = paramRows.filter((_, i) => i !== index);
                                setParamRows(rows);
                                setEditingShortcut({ ...editingShortcut, parameterSchema: buildShortcutParamSchema(rows) });
                              }}>−</button>
                          </div>
                        ))}
                        <button type="button" className="rb-btn rb-param-add" onClick={() => {
                          const rows = [...paramRows, { key: "", type: "string" as const, description: "" }];
                          setParamRows(rows);
                        }}>＋ Tambah parameter</button>
                        <p className="rb-hint">Parameter akan otomatis menghasilkan definisi JSON dan diteruskan sebagai "Input Pintasan" saat dijalankan.
                          <button type="button" className="rb-link" onClick={() => setParamAdvanced(true)}>Lanjutan: edit JSON</button>
                        </p>
                      </>
                    )}
                  </fieldset>
                  <label>Hasil eksekusi
                    <select value={editingShortcut.resultMode}
                      onChange={event => setEditingShortcut({ ...editingShortcut, resultMode: event.target.value as BridgeShortcutAction["resultMode"] })}>
                      <option value="none">Langsung kembali setelah dikirim, tanpa menunggu hasil</option>
                      <option value="text">Tunggu Pintasan mengirim balik teks</option>
                      <option value="image">Tunggu Pintasan mengunggah gambar (dapat disertai teks)</option>
                    </select>
                  </label>
                  {editingShortcut.resultMode !== "none" ? (
                    <label>Durasi menunggu balasan
                      <select value={editingShortcut.expiresInSeconds}
                        onChange={event => setEditingShortcut({ ...editingShortcut, expiresInSeconds: Number(event.target.value) })}>
                        <option value={30}>30 detik</option>
                        <option value={60}>1 menit</option>
                        <option value={120}>2 menit</option>
                        <option value={300}>5 menit</option>
                        <option value={600}>10 menit (disarankan untuk mode email)</option>
                        <option value={900}>15 menit</option>
                      </select>
                    </label>
                  ) : null}
                </div>
              ) : null}

              {swizStep === 5 ? (() => {
                const hasParams = shortcutParamKeys.length > 0;
                const wantsResult = editingShortcut.resultMode !== "none";
                const isEmailMode = editingShortcut.deliveryMode === "email";
                const resultNo = 2 + (hasParams ? 1 : 0);
                const emailNo = resultNo + (wantsResult ? 1 : 0);
                const lastNo = emailNo + (isEmailMode ? 1 : 0);
                return (
                  <div className="rb-wiz-page">
                    <p className="rb-wiz-tip">Buat di aplikasi "Pintasan" iPhone mengikuti daftar ini (isi dibuat berdasarkan pilihan Anda di langkah sebelumnya):</p>
                    <label>Nama Pintasan (bawaannya sama dengan nama alat, bisa diubah)
                      <input value={editingShortcut.shortcutName} maxLength={80} placeholder="Harus sama persis dengan nama di aplikasi 'Pintasan'"
                        onChange={event => setEditingShortcut({ ...editingShortcut, shortcutName: event.target.value })} />
                    </label>
                    <div className="rb-substep">
                      <i>1</i>
                      <div className="rb-substep-body">
                        <p><b>Buat dan Beri Nama</b>: buat Pintasan baru di tab "Pintasan" (ingat, bukan otomatisasi), beri nama {editingShortcut.shortcutName.trim() ? (
                          <button type="button" className="rb-copychip" onClick={() => copy(editingShortcut.shortcutName.trim(), "Nama Pintasan")}>{editingShortcut.shortcutName.trim()}</button>
                        ) : <b>(isi nama di atas terlebih dahulu)</b>} (harus sama persis huruf demi huruf), lalu susun tindakan yang akan dijalankan.</p>
                      </div>
                    </div>
                    {hasParams ? (
                      <div className="rb-substep">
                        <i>2</i>
                        <div className="rb-substep-body">
                          <p><b>Terima Parameter</b>: tambahkan "Ambil Teks" terlebih dahulu (pilih "Input Pintasan" sebagai input), lalu tambahkan "Ambil Nilai Kamus": pilih "Teks" sebagai kamus dan isi nama kunci dengan {shortcutParamKeys.map((key, index) => (
                            <Fragment key={key}>{index > 0 ? "、" : null}<button type="button" className="rb-copychip" onClick={() => copy(key, "Nama parameter")}>{key}</button></Fragment>
                          ))}, lalu gunakan nilai yang didapat untuk langkah berikutnya.</p>
                        </div>
                      </div>
                    ) : null}
                    {wantsResult ? (
                      <div className="rb-substep">
                        <i>{resultNo}</i>
                        <div className="rb-substep-body">
                          {editingShortcut.resultMode === "image" ? (
                            <p><b>Kirim Balik Gambar</b>: {hasParams ? null : <>tambahkan "Ambil Teks" terlebih dahulu (pilih "Input Pintasan" sebagai input), </>}ambil alamat unggah dengan "Ambil Nilai Kamus": pilih "Teks" sebagai kamus dan isi nama kunci dengan <button type="button" className="rb-copychip" onClick={() => copy("resultUrl", "Nama kunci")}>resultUrl</button>; lalu kirim POST ke variabel tersebut lewat "Ambil Isi URL". Untuk gambar saja: pilih badan permintaan "File" dan pilih gambar (≤8MB). Untuk gambar + teks tambahan (seperti tangkapan layar dengan teks OCR layar): encode gambar menggunakan "Encode Base64" terlebih dahulu, pilih badan permintaan JSON, lalu tambahkan kolom teks <button type="button" className="rb-copychip" onClick={() => copy("image", "Nama kunci")}>image</button> (isi hasil encode) dan <button type="button" className="rb-copychip" onClick={() => copy("ocr", "Nama kunci")}>ocr</button> (isi teks tambahan), maka teks akan diberikan ke karakter bersama gambar.</p>
                          ) : (
                            <p><b>Kirim Balik Teks</b>: {hasParams ? null : <>tambahkan "Ambil Teks" terlebih dahulu (pilih "Input Pintasan" sebagai input), </>}ambil alamat unggah dengan "Ambil Nilai Kamus": pilih "Teks" sebagai kamus dan isi nama kunci dengan <button type="button" className="rb-copychip" onClick={() => copy("resultUrl", "Nama kunci")}>resultUrl</button>; lalu kirim POST ke variabel tersebut lewat "Ambil Isi URL", pilih badan permintaan JSON, dan tambahkan kolom teks text berisi hasilnya.</p>
                          )}
                        </div>
                      </div>
                    ) : null}
                    {isEmailMode ? (
                      <div className="rb-substep">
                        <i>{emailNo}</i>
                        <div className="rb-substep-body">
                          <p><b>Buat Otomatisasi Email</b>: di "Otomatisasi" buat otomatisasi "Email"—isi pengirim dengan alamat di bawah, pastikan subjek mengandung penanda di bawah, pilih "Jalankan Segera", dan atur tindakannya untuk menjalankan Pintasan di atas dengan isi email sebagai input.</p>
                          {shortcutEmailStatus?.senderAddress ? (
                            <div className="rb-kv"><span className="rb-k">Pengirim</span><span style={{ wordBreak: "break-all" }}><button type="button" className="rb-copychip" onClick={() => copy(shortcutEmailStatus.senderAddress, "Alamat pengirim")}>{shortcutEmailStatus.senderAddress}</button></span></div>
                          ) : null}
                          <div className="rb-kv"><span className="rb-k">Penanda subjek</span><span style={{ wordBreak: "break-all" }}><button type="button" className="rb-copychip" onClick={() => copy(shortcutEmailSubjectTag(editingShortcut.id), "Penanda subjek")}>{shortcutEmailSubjectTag(editingShortcut.id)}</button></span></div>
                        </div>
                      </div>
                    ) : null}
                    <div className="rb-substep">
                      <i>{lastNo}</i>
                      <div className="rb-substep-body">
                        <p><b>Jalankan Manual Dulu</b>: jalankan sendiri sekali dan pastikan Pintasan berjalan tanpa masalah sebelum menguji keseluruhan jalur di langkah berikutnya.</p>
                      </div>
                    </div>
                  </div>
                );
              })() : null}

              {swizStep === 6 ? (
                <div className="rb-wiz-page">
                  <div className="rb-wiz-summary">
                    <b>{editingShortcut.name.trim() || "Tindakan tanpa nama"}</b>
                    <p>{`Jalankan "${editingShortcut.shortcutName.trim() || "……"}" · ${editingShortcut.deliveryMode === "email" ? "Terpicu otomatis lewat email" : "Dijalankan saat notifikasi diketuk"} · ${editingShortcut.resultMode === "none" ? "Tanpa menunggu hasil" : editingShortcut.resultMode === "image" ? "Kirim balik gambar" : "Kirim balik teks"}`}</p>
                  </div>
                  <button type="button" className="rb-btn ghost" disabled={testingShortcut}
                    onClick={() => void testEditingShortcut()}>
                    {testingShortcut ? "Mengirim…" : editingShortcut.deliveryMode === "email" ? "Kirim email uji coba" : "Kirim notifikasi uji coba"}
                  </button>
                  {testResult && (
                    <p className="rb-hint" style={{ color: testResult.ok ? "var(--c-success, #16a34a)" : "var(--c-danger, #dc2626)", wordBreak: "break-word" }} role="status">
                      {testResult.text}
                    </p>
                  )}
                  <p className="rb-hint">Disarankan mengirim satu uji coba untuk memastikan jalur terhubung sebelum menyimpan; setelah disimpan, karakter dapat langsung memanggil alat ini.</p>
                  {isExistingShortcut ? (
                    <button type="button" className="rb-del-link" onClick={() => {
                      persistShortcutActions(shortcutActions.filter(item => item.id !== editingShortcut.id));
                      setEditingShortcut(null);
                      onNotice?.("Tindakan pintasan dihapus");
                    }}>Hapus tindakan pintasan ini</button>
                  ) : null}
                </div>
              ) : null}

              <div className="rb-wiz-nav">
                {swizStep > 1 ? (
                  <button type="button" className="rb-wiz-back" onClick={() => setSwizStep(swizStep - 1)} aria-label="Langkah sebelumnya">{RB_ICON_CHEVRON}</button>
                ) : null}
                <button
                  type="button"
                  className={`rb-wiz-next${(swizStep === 2 && !editingShortcut.name.trim()) || (swizStep === 5 && !editingShortcut.shortcutName.trim()) ? " dim" : ""}`}
                  onClick={swizNext}
                  aria-label={swizStep === 6 ? "Simpan tindakan pintasan" : "Langkah berikutnya"}
                >{swizStep === 6 ? RB_ICON_CHECK : RB_ICON_ARROW}</button>
              </div>
            </div>
          </div>
        ) : null}

        {editingItem ? (
          <div className="rb-modal-mask" onClick={() => setEditingItem(null)}>
            <div className="rb-modal rb-editor" onClick={event => event.stopPropagation()}>
              <b className="rb-modal-title">{dataItems.some(item => item.id === editingItem.id) ? "Edit item data" : "Buat item data baru"}</b>

              <div className="rb-wiz-steps">
                {[1, 2, 3, 4].map(n => (
                  <Fragment key={n}>
                    {n > 1 ? <i className={`rb-wiz-line${n <= dwizMax ? " done" : ""}`} /> : null}
                    <button
                      type="button"
                      className={`rb-wiz-dot${n === dwizStep ? " cur" : n < dwizStep ? " done" : ""}`}
                      disabled={!dataItems.some(item => item.id === editingItem.id) && n > dwizMax}
                      onClick={() => setDwizStep(n)}
                      aria-label={`Langkah ${n} ${DWIZ_STEP_NAMES[n - 1]}`}
                    >{n < dwizStep ? "✓" : n}</button>
                  </Fragment>
                ))}
              </div>
              <p className="rb-wiz-label">{DWIZ_STEP_NAMES[dwizStep - 1]}</p>

              {dwizStep === 1 ? (
                <div className="rb-wiz-page">
                  <p className="rb-wiz-intro">Kueri aktif adalah "dasbor" karakter: iPhone Anda mengunggah snapshot status secara berkala (baterai, jumlah langkah, dll.), dan saat mengobrol karakter bisa memanggil alat kapan saja untuk melihat data terbaru lengkap dengan waktu pembaruannya.</p>
                  {ready ? (
                    <div className="rb-wiz-ok">✓ Penyimpanan cloud terhubung, langkah ini selesai otomatis</div>
                  ) : (
                    <>
                      <div className="rb-wiz-warn">Penyimpanan cloud belum dikonfigurasi</div>
                      <p className="rb-help">Buka "Pengaturan → Manajemen Data → Pencadangan Cloud" untuk mengisi alamat proyek dan kunci Supabase.</p>
                    </>
                  )}
                </div>
              ) : null}

              {dwizStep === 2 ? (
                <div className="rb-wiz-page">
                  <label>Nama (nama alat yang dilihat karakter)
                    <input value={editingItem.name} maxLength={20} placeholder="Contoh: Lihat data kesehatan"
                      onChange={event => setEditingItem({ ...editingItem, name: event.target.value })} />
                  </label>
                  <label>Penanda (menentukan alamat unggah; hanya huruf kecil, angka, -, _)
                    <input value={editingItem.key} maxLength={40} placeholder="Contoh: health"
                      onChange={event => setEditingItem({ ...editingItem, key: event.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "") })} />
                  </label>
                  <label>Deskripsi (beri tahu karakter data apa ini)
                    <textarea value={editingItem.description} rows={2} maxLength={200}
                      placeholder="Contoh: Langkah hari ini, detak jantung istirahat, dan durasi tidur semalam"
                      onChange={event => setEditingItem({ ...editingItem, description: event.target.value })} />
                  </label>
                </div>
              ) : null}

              {dwizStep === 3 ? (
                <div className="rb-wiz-page">
                  <p className="rb-wiz-tip">Buat otomatisasi untuk mengunggah data secara berkala di iPhone:</p>
                  <div className="rb-substep">
                    <i>1</i>
                    <div className="rb-substep-body">
                      <p><b>Buat Otomatisasi Baru</b>: buat otomatisasi baru di "Pintasan → Otomatisasi" dan pilih pemicu sesuai karakteristik data.</p>
                      <div className="rb-kv"><span className="rb-eg">Contoh</span><span>Baterai → "Saat Mengisi Daya" + "Tiap Jam"; data kesehatan → sekali pagi dan sekali malam tiap hari</span></div>
                    </div>
                  </div>
                  <div className="rb-substep">
                    <i>2</i>
                    <div className="rb-substep-body">
                      <p><b>Ambil dan Unggah Data</b>: ambil data menggunakan tindakan sistem terlebih dahulu (seperti "Ambil Tingkat Baterai" atau "Cari Sampel Kesehatan"), lalu kirim POST ke alamat di bawah menggunakan "Ambil Isi URL", pilih badan permintaan JSON dengan format bebas (contoh: {"{\"Baterai\":\"85%\",\"Mengisi Daya\":\"Ya\"}"}).</p>
                      <div className="rb-code" onClick={() => copy(stateUrl(sanitizeBridgeDataKey(editingItem.key) || "penanda"), "Alamat unggah")}><code>{stateUrl(sanitizeBridgeDataKey(editingItem.key) || "penanda")}</code><span className="rb-copy">Salin</span></div>
                    </div>
                  </div>
                  <div className="rb-substep">
                    <i>3</i>
                    <div className="rb-substep-body">
                      <p><b>Atur Header</b> (keduanya wajib diisi): isi <button type="button" className="rb-copychip" onClick={() => copy("Authorization", "Nama header")}>Authorization</button> dengan kunci di bawah; isi <button type="button" className="rb-copychip" onClick={() => copy("x-upsert", "Nama header")}>x-upsert</button> dengan <button type="button" className="rb-copychip" onClick={() => copy("true", "Nilai header")}>true</button> (snapshot menimpa alamat yang sama berulang kali; tanpa header ini unggahan kedua akan mengembalikan 409).</p>
                      <div className="rb-code" onClick={() => copy(`Bearer ${config.key || ""}`, "Kunci")}>
                        <code>{config.key ? `Bearer ${config.key.slice(0, 12)}……${config.key.slice(-6)}` : "<Selesaikan langkah pertama terlebih dahulu>"}</code>
                        <span className="rb-copy">Salin</span>
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}

              {dwizStep === 4 ? (
                <div className="rb-wiz-page">
                  <div className="rb-wiz-summary">
                    <b>{editingItem.name.trim() || "Item data tanpa nama"}</b>
                    <p>{editingItem.description.trim() || "(Deskripsi belum diisi)"}</p>
                  </div>
                  <button type="button" className="rb-btn ghost" disabled={dataSnapshotBusy || !ready}
                    onClick={() => void checkDataSnapshot()}>
                    {dataSnapshotBusy ? "Membaca…" : "Sudah mengunggah data? Coba baca"}
                  </button>
                  {dataSnapshot === "none" ? (
                    <p className="rb-hint">Data belum terbaca. Jalankan otomatisasi pada langkah sebelumnya sekali lalu coba lagi; jika baru diunggah, tunggu beberapa detik.</p>
                  ) : dataSnapshot ? (
                    <div className="rb-wiz-snapshot">
                      <small>{dataSnapshot.updatedAt ? `Diperbarui pada ${fmtTime(dataSnapshot.updatedAt)}` : "Data terbaca"}</small>
                      <code>{dataSnapshot.text.slice(0, 400)}</code>
                    </div>
                  ) : null}
                  <p className="rb-hint">Setelah disimpan, karakter dapat menanyakan data ini lewat alat (pastikan "Reality Bridge" diaktifkan di "Kotak Alat → Kemampuan Bawaan").</p>
                  {dataItems.some(item => item.id === editingItem.id) ? (
                    <button type="button" className="rb-del-link" onClick={() => {
                      persistDataItems(dataItems.filter(item => item.id !== editingItem.id));
                      setEditingItem(null);
                      onNotice?.("Item data dihapus");
                    }}>Hapus item data ini</button>
                  ) : null}
                </div>
              ) : null}

              <div className="rb-wiz-nav">
                {dwizStep > 1 ? (
                  <button type="button" className="rb-wiz-back" onClick={() => setDwizStep(dwizStep - 1)} aria-label="Langkah sebelumnya">{RB_ICON_CHEVRON}</button>
                ) : null}
                <button
                  type="button"
                  className={`rb-wiz-next${dwizStep === 2 && (!editingItem.name.trim() || !sanitizeBridgeDataKey(editingItem.key)) ? " dim" : ""}`}
                  onClick={dwizNext}
                  aria-label={dwizStep === 4 ? "Simpan item data" : "Langkah berikutnya"}
                >{dwizStep === 4 ? RB_ICON_CHECK : RB_ICON_ARROW}</button>
              </div>
            </div>
          </div>
        ) : null}

        {editingScreenChat ? (
          <div className="rb-modal-mask" onClick={() => setEditingScreenChat(null)}>
            <div className="rb-modal rb-editor" onClick={event => event.stopPropagation()}>
              <b className="rb-modal-title">Konfigurasi Obrolan Cepat Layar</b>

              <div className="rb-wiz-steps">
                {[1, 2, 3, 4].map(n => (
                  <Fragment key={n}>
                    {n > 1 ? <i className={`rb-wiz-line${n <= screenWizMax ? " done" : ""}`} /> : null}
                    <button
                      type="button"
                      className={`rb-wiz-dot${n === screenWizStep ? " cur" : n < screenWizStep ? " done" : ""}`}
                      disabled={n > screenWizMax}
                      onClick={() => setScreenWizStep(n)}
                      aria-label={`Langkah ${n} ${SCREEN_WIZ_STEP_NAMES[n - 1]}`}
                    >{n < screenWizStep ? "✓" : n}</button>
                  </Fragment>
                ))}
              </div>
              <p className="rb-wiz-label">{SCREEN_WIZ_STEP_NAMES[screenWizStep - 1]}</p>

              {screenWizStep === 1 ? (
                <div className="rb-wiz-page">
                  <p className="rb-wiz-intro">Obrolan Cepat Layar mengirimkan layar saat ini ke karakter, menampilkan balasan langsung lewat dialog sistem, dan memungkinkan obrolan berlanjut di dialog tersebut tanpa membuka ponsel mini.</p>
                  {personalScreenChatReady ? (
                    <div className="rb-wiz-ok">✓ Cloud pribadi versi terbaru terhubung, langkah ini selesai otomatis</div>
                  ) : (
                    <>
                      <div className="rb-wiz-warn">{personalPushActive ? "Versi cloud pribadi perlu diperbarui" : "Cloud pribadi belum di-deploy"}</div>
                      <p className="rb-help">Buka "Pengaturan → Deploy Layanan Cloud" untuk {personalPushActive ? "men-deploy ulang cloud pribadi versi terbaru" : "menyelesaikan deployment cloud pribadi"}; endpoint Obrolan Cepat Layar akan dibuat otomatis bersama deployment.</p>
                    </>
                  )}
                  <p className="rb-hint">Tangkapan layar hanya dipakai untuk pembuatan respons AI saat itu dan tidak disimpan ke Supabase; cloud hanya menyimpan sementara pesan teks yang belum disinkronkan ke ponsel mini.</p>
                </div>
              ) : null}

              {screenWizStep === 2 ? (
                <div className="rb-wiz-page">
                  {characters.length > 0 ? (
                    <label>Siapa yang menangani dialog
                      <select
                        value={editingScreenChat.characterId}
                        onChange={event => setEditingScreenChat({ ...editingScreenChat, characterId: event.target.value })}
                      >
                        <option value="" disabled>Pilih karakter</option>
                        {characters.map(character => <option key={character.id} value={character.id}>{character.name}</option>)}
                      </select>
                    </label>
                  ) : (
                    <div className="rb-wiz-warn">Buat karakter di ponsel mini terlebih dahulu</div>
                  )}
                  <p className="rb-hint">Obrolan Cepat Layar selalu terhubung ke jendela obrolan yang sama milik karakter ini. Berganti aplikasi atau mengetuk dua kali setelah jeda lama tidak membuka percakapan baru; setelah ponsel mini dibuka, tanya-jawab yang tersimpan sementara di cloud akan masuk berurutan ke riwayat obrolan asli.</p>
                </div>
              ) : null}

              {screenWizStep === 3 ? (
                <div className="rb-wiz-page">
                  <p className="rb-wiz-intro">Disarankan mengimpor Pintasan "Obrolan Cepat Layar" yang sudah siap pakai, lalu isi alamat endpoint dan token sesuai petunjuk saat impor.</p>
                  <a
                    className="rb-btn rb-shortcut-import"
                    href={SCREEN_CHAT_SHORTCUT_URL}
                    target="_blank"
                    rel="noreferrer noopener"
                    aria-label="Buka iCloud untuk mengimpor Pintasan Obrolan Cepat Layar"
                  >Impor Obrolan Cepat Layar sekali klik</a>
                  <div>
                    <p className="rb-wiz-tip">Pertanyaan 1 · Alamat endpoint</p>
                    <div className="rb-code" onClick={() => copy(screenChatUrl, "Alamat endpoint")}><code>{screenChatUrl}</code><span className="rb-copy">Salin</span></div>
                  </div>
                  <div>
                    <p className="rb-wiz-tip">Pertanyaan 2 · Token</p>
                    {bridgeToken ? (
                      <div className="rb-code" onClick={() => copy(bridgeToken, "Token")}><code>{bridgeToken}</code><span className="rb-copy">Salin</span></div>
                    ) : (
                      <p className="rb-hint">Token khusus Anda akan tampil di sini setelah cloud pribadi terhubung.</p>
                    )}
                  </div>
                  <p className="rb-hint rb-screen-chat-bind-hint">Setelah selesai diimpor, buka "Pengaturan → Aksesibilitas → Sentuh → AssistiveTouch" pada sistem lalu atur "Ketuk Dua Kali" ke Pintasan ini.</p>

                  <details className="rb-more rb-screen-chat-manual">
                    <summary>Ingin menyusun manual? Buka langkah lengkap</summary>
                    <div className="rb-more-body">
                      <div className="rb-substep">
                        <i>1</i>
                        <div className="rb-substep-body">
                          <p><b>Buat Pintasan Baru</b>: buat Pintasan baru (bukan otomatisasi) dan beri nama misalnya "Obrolan Cepat Layar".</p>
                        </div>
                      </div>
                      <div className="rb-substep">
                        <i>2</i>
                        <div className="rb-substep-body">
                          <p><b>Ambil Tangkapan Layar dan Kompres</b>: tambahkan berurutan "Ambil Tangkapan Layar" → "Ubah Ukuran Gambar" (lebar 960, tinggi otomatis) → "Konversi Gambar" (JPEG) → "Encode Base64".</p>
                          <p className="rb-hint">Tambahkan juga "Ekstrak Teks dari Gambar" dengan input gambar yang sudah diubah ukurannya sebagai cadangan jika pengenalan gambar tidak tersedia.</p>
                        </div>
                      </div>
                      <div className="rb-substep">
                        <i>3</i>
                        <div className="rb-substep-body">
                          <p><b>Kirim ke Karakter</b>: tambahkan "Ambil Isi URL" dan isi URL dengan:</p>
                          <div className="rb-code" onClick={() => copy(screenChatUrl, "Alamat endpoint")}><code>{screenChatUrl}</code><span className="rb-copy">Salin</span></div>
                          <p>Pilih metode <b>POST</b>, badan permintaan <b>JSON</b>, lalu tambahkan 4 kolom teks:
                            <button type="button" className="rb-copychip" onClick={() => copy("token", "Nama kolom")}>token</button> diisi token di bawah,
                            <button type="button" className="rb-copychip" onClick={() => copy("image", "Nama kolom")}>image</button> disisipkan variabel Base64,
                            <button type="button" className="rb-copychip" onClick={() => copy("imageType", "Nama kolom")}>imageType</button> diisi <button type="button" className="rb-copychip" onClick={() => copy("image/jpeg", "Nilai kolom")}>image/jpeg</button>, dan
                            <button type="button" className="rb-copychip" onClick={() => copy("ocr", "Nama kolom")}>ocr</button> disisipkan variabel teks gambar.</p>
                          {bridgeToken ? (
                            <div className="rb-code" onClick={() => copy(bridgeToken, "Token")}><code>{bridgeToken}</code><span className="rb-copy">Salin</span></div>
                          ) : (
                            <p className="rb-hint">Token khusus Anda akan tampil di sini setelah cloud pribadi terhubung.</p>
                          )}
                        </div>
                      </div>
                      <div className="rb-substep">
                        <i>4</i>
                        <div className="rb-substep-body">
                          <p><b>Tampilkan Balasan</b>: ambil nilai kamus <button type="button" className="rb-copychip" onClick={() => copy("reply", "Nama kunci")}>reply</button> dari "Isi URL", lalu tampilkan dengan "Tampilkan Peringatan".</p>
                          <p className="rb-hint">Anda juga dapat membaca <button type="button" className="rb-copychip" onClick={() => copy("error", "Nama kunci")}>error</button> untuk menampilkan penyebab saat permintaan gagal.</p>
                        </div>
                      </div>
                      <div className="rb-substep">
                        <i>5</i>
                        <div className="rb-substep-body">
                          <p><b>Loop Obrolan Lanjutan</b>: tambahkan "Ulangi" (15 kali), lalu di dalamnya letakkan "Minta Input" → kirim POST lagi ke alamat yang sama (<button type="button" className="rb-copychip" onClick={() => copy("token", "Nama kolom")}>token</button> dan <button type="button" className="rb-copychip" onClick={() => copy("text", "Nama kolom")}>text</button>) → ambil reply → "Tampilkan Peringatan".</p>
                          <p className="rb-hint">Ketuk "Batal" pada dialog untuk mengakhiri percakapan sesi ini.</p>
                        </div>
                      </div>
                      <div className="rb-substep">
                        <i>6</i>
                        <div className="rb-substep-body">
                          <p><b>Tautkan ke Tombol Mengambang</b>: pada sistem buka "Pengaturan → Aksesibilitas → Sentuh → AssistiveTouch" dan atur "Ketuk Dua Kali" ke Pintasan ini.</p>
                          <p className="rb-hint">Izinkan akses jaringan dan tangkapan layar saat pertama kali dijalankan; tiap giliran balasan biasanya memakan waktu 3–8 detik.</p>
                        </div>
                      </div>
                    </div>
                  </details>
                </div>
              ) : null}

              {screenWizStep === 4 ? (
                <div className="rb-wiz-page">
                  <div className="rb-wiz-summary">
                    <b>Obrolan Cepat Layar</b>
                    <p>{editingScreenChat.characterId ? `${charName(editingScreenChat.characterId)} akan menerima layar dan membalas berkelanjutan di jendela obrolan asli.` : "Karakter belum dipilih"}</p>
                  </div>
                  <div className="rb-main-row">
                    <span className="rb-icchip">{RB_ICON_CHAT}</span>
                    <div className="rb-main-text">
                      <b>Aktifkan Obrolan Cepat Layar</b>
                      <p>Setelah disimpan, dapat dijeda atau dilanjutkan kapan saja dari kartu konfigurasi</p>
                    </div>
                    <button
                      type="button"
                      className={`rb-switch ${editingScreenChat.enabled ? "on" : ""}`}
                      onClick={() => setEditingScreenChat({ ...editingScreenChat, enabled: !editingScreenChat.enabled })}
                      aria-label={editingScreenChat.enabled ? "Nonaktifkan Obrolan Cepat Layar setelah disimpan" : "Aktifkan Obrolan Cepat Layar setelah disimpan"}
                    />
                  </div>
                  <p className="rb-hint">Menyimpan hanya memperbarui konfigurasi di ponsel mini, tidak membangun ulang cloud pribadi, dan tidak menghapus riwayat obrolan maupun catatan sinkronisasi yang ada.</p>
                </div>
              ) : null}

              <div className="rb-wiz-nav">
                {screenWizStep > 1 ? (
                  <button type="button" className="rb-wiz-back" onClick={() => setScreenWizStep(screenWizStep - 1)} aria-label="Langkah sebelumnya">{RB_ICON_CHEVRON}</button>
                ) : null}
                <button
                  type="button"
                  className={`rb-wiz-next${(screenWizStep === 1 && !personalScreenChatReady) || (screenWizStep === 2 && !editingScreenChat.characterId) ? " dim" : ""}`}
                  onClick={screenWizNext}
                  aria-label={screenWizStep === 4 ? "Simpan Obrolan Cepat Layar" : "Langkah berikutnya"}
                >{screenWizStep === 4 ? RB_ICON_CHECK : RB_ICON_ARROW}</button>
              </div>
            </div>
          </div>
        ) : null}

        <nav className="rb-dock" aria-label="Pengalihan halaman">
          <button type="button" className={tab === "main" ? "active" : ""} onClick={() => setTab("main")} aria-label="Pengaturan dan tautan">{RB_ICON_GEAR}</button>
          <button type="button" className={tab === "history" ? "active" : ""} onClick={() => setTab("history")} aria-label="Riwayat penerimaan">{RB_ICON_HISTORY}</button>
        </nav>
      </div>
    </div>
  );
}
