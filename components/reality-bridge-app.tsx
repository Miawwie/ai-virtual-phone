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
      content: { type: "string", description: "Konten yang akan diserahkan ke Pintasan untuk diproses" },
    },
    required: ["content"],
  }, null, 2),
  wait: JSON.stringify({
    type: "object",
    properties: {
      waitSeconds: { type: "number", description: "Berapa detik menunggu setelah membuka APP target, default 2", minimum: 0, maximum: 10 },
    },
  }, null, 2),
} as const;

/* Konversi bolak-balik daftar parameter ↔ JSON Schema: pengguna hanya mengisi baris parameter, Schema dibuat otomatis */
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
  if (status === "claimed") return "Sedang berjalan";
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
  { value: 15, label: "15 dtk" },
  { value: 20, label: "20 dtk" },
  { value: 30, label: "30 dtk" },
  { value: 60, label: "1 mnt" },
  { value: 300, label: "5 mnt" },
] as const;

/* Ikon garis tipis (grafis stroke yang konsisten dengan gaya referensi) */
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

const WIZ_STEP_NAMES = ["Hubungkan Jalur", "Buat Pintasan", "Pilih Sinyal", "Olah Konten", "Tentukan Aksi", "Uji & Simpan"] as const;
const SWIZ_STEP_NAMES = ["Hubungkan Saluran", "Apa Aksinya", "Cara Pemicu", "Parameter & Hasil", "Buat Pintasan", "Uji & Simpan"] as const;
const DWIZ_STEP_NAMES = ["Hubungkan Saluran", "Apa Item Datanya", "Buat Pintasan Unggah", "Uji & Simpan"] as const;
const SCREEN_WIZ_STEP_NAMES = ["Hubungkan Cloud Pribadi", "Pilih Karakter", "Buat Pintasan", "Konfirmasi & Aktifkan"] as const;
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

  // Bersihkan hasil uji coba sebelumnya saat berpindah aksi atau membuka ulang panduan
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
    // Katalog offline perlu mengetahui secara sinkron apakah saluran email dapat digunakan (perakitan prompt bersifat sinkron dan tidak bisa memanggil API)
    saveShortcutEmailReady(data.providerConfigured === true && data.verified === true);
  }, []);

  /* Saat panduan aksi cepat memilih mode email, ambil status verifikasi email */
  const editingShortcutDelivery = editingShortcut?.deliveryMode;
  useEffect(() => {
    if (editingShortcutDelivery === "email") void refreshShortcutEmailStatus().catch(() => undefined);
  }, [editingShortcutDelivery, refreshShortcutEmailStatus]);

  /* Jika sudah ada aksi pengiriman email yang terdaftar: segarkan status saat masuk ke halaman untuk mengkalibrasi cache kesiapan katalog offline.
     Hanya panggil endpoint ini jika ada "aksi email", agar pengguna yang tidak memakai email tidak melakukan permintaan yang tidak perlu. */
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
      onNotice?.("Masukkan 6 digit kode verifikasi");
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
      if (!response.ok || data.ok === false) throw new Error(data.error || "Verifikasi email gagal.");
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
      onNotice?.("Tautan email penerima telah dilepas");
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
      onNotice?.("Harap isi nama sinyal yang akan diterima");
      return;
    }
    const name = editing.name.trim() || `Saat menerima "${editing.matchType.trim()}"`;
    const cleaned: BridgeRule = { ...editing, name: name.slice(0, 30), matchType: editing.matchType.trim().slice(0, 60) };
    const exists = rules.some(rule => rule.id === cleaned.id);
    persistRules(exists ? rules.map(rule => rule.id === cleaned.id ? cleaned : rule) : [cleaned, ...rules]);
    setEditing(null);
    onNotice?.("Otomasi telah disimpan");
  }, [editing, rules, persistRules, onNotice]);

  const summarize = useCallback((rule: BridgeRule): string => {
    const parts: string[] = [];
    const a = rule.actions;
    if (a.chat) {
      const who = charName(a.chat.characterId);
      const effectiveRole = a.chat.historyRole || a.chat.role;
      const base = a.chat.role === "assistant" ? `Catat dengan gaya bicara ${who}`
        : a.chat.role === "system" ? `Catat sebagai narasi untuk ${who}`
        : `Beri tahu ${who}`;
      parts.push(base + (a.chat.requestReply && effectiveRole !== "assistant" ? " dan tunggu balasannya" : ""));
    }
    if (a.memory) parts.push(`Buat ${charName(a.memory.characterId)} mengingatnya`);
    if (a.timeline) parts.push("Catat ke memori jangka pendek");
    if (a.card) parts.push("Kirim sebagai kartu");
    if (a.notify) parts.push("Tampilkan notifikasi pengingat");
    if (a.calendar) parts.push("Catat ke kalender");
    if (a.shortcut) {
      const shortcutName = shortcutActions.find(item => item.id === a.shortcut?.actionId)?.name;
      parts.push(shortcutName ? `Jalankan "${shortcutName}"` : "Jalankan aksi cepat");
    }
    if (a.outbox) parts.push("Kirim balik ke iPhone");
    if (a.broadcast) parts.push("Teruskan ke APP lain");
    const summary = parts.length ? parts.join(", ") : "Hanya diterima untuk dilihat";
    const cooldown = Number(rule.cooldownMinutes) || 0;
    if (cooldown <= 0) return summary;
    const label = cooldown % 60 === 0 ? `${cooldown / 60} jam` : `${cooldown} menit`;
    return `${summary} (hanya dipicu sekali dalam ${label})`;
  }, [charName, shortcutActions]);

  const uploadUrl = `${config.url || "https://proyek-anda.supabase.co"}/storage/v1/object/${CLOUD_BACKUP_BUCKET}/bridge-inbox/[nama-file].json`;
  const siteOrigin = typeof window !== "undefined" ? window.location.origin : "https://domain-ponsel-mini-anda";
  // Saat cloud pribadi aktif, pintu masuk bangunkan berada di gateway milik pengguna sendiri (pemindaian offline digerakkan oleh cron database pengguna); jika tidak, gunakan situs utama
  const personalPushActive = isPersonalPushCloudActive();
  const personalScreenChatReady = isPersonalScreenChatCloudReady();
  const wakeUrl = bridgeToken
    ? personalPushActive
      ? `${normalizeBackupUrl(config.url)}/functions/v1/ai-phone-push?action=bridge-wake&token=${bridgeToken}`
      : `${siteOrigin}/api/push/bridge-wake?token=${bridgeToken}`
    : "";

  // Pintu masuk sinkronisasi Obrolan Layar Cepat (di-deploy di fungsi screen-chat pada cloud pribadi pengguna)
  const screenChatUrl = `${normalizeBackupUrl(config.url) || "https://proyek-anda.supabase.co"}/functions/v1/screen-chat`;

  // Token Obrolan Layar Cepat hanya dibaca dari cloud pribadi, tidak pernah kembali ke proyek utama situs.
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
    `${config.url || "https://proyek-anda.supabase.co"}/storage/v1/object/${CLOUD_BACKUP_BUCKET}/bridge-state/${key || "[pengenal]"}.json`, [config.url]);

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
      onNotice?.("Nama dan pengenal wajib diisi");
      return;
    }
    if (dataItems.some(item => item.id !== editingItem.id && (item.name === name || item.key === key))) {
      onNotice?.("Nama atau pengenal duplikat dengan item data yang sudah ada");
      return;
    }
    const cleaned: BridgeDataItem = { ...editingItem, name, key, description: editingItem.description.trim().slice(0, 200) };
    const exists = dataItems.some(item => item.id === cleaned.id);
    persistDataItems(exists ? dataItems.map(item => item.id === cleaned.id ? cleaned : item) : [...dataItems, cleaned]);
    setEditingItem(null);
    onNotice?.("Item data telah disimpan");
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
      onNotice?.("Nama alat bentrok dengan aksi yang sudah ada di Jembatan Realitas");
      return;
    }
    if (shortcutActions.some(item => item.id !== editingShortcut.id && item.name === name)) {
      onNotice?.("Nama alat duplikat dengan aksi cepat yang sudah ada");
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
    onNotice?.("Aksi cepat telah ditambahkan ke kotak alat Jembatan Realitas");
  }, [editingShortcut, shortcutActions, dataItems, persistShortcutActions, onNotice]);

  const testEditingShortcut = useCallback(async () => {
    if (!editingShortcut || testingShortcut) return;
    setTestingShortcut(true);
    try {
      // "Terkirim" hanya berarti layanan push menerimanya, langganan mati dari perangkat lama juga ikut terhitung — segarkan paksa
      // langganan perangkat ini terlebih dahulu agar notifikasi uji coba pasti mencakup ponsel saat ini.
      if (editingShortcut.deliveryMode !== "email" && !isShellEnvironment()) {
        const enabled = await enableOfflinePush();
        if (!enabled.ok) {
          setTestResult({ ok: false, text: `Langganan push perangkat ini belum siap: ${enabled.error || "Alasan tidak diketahui"}` });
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
                ? "Terkirim (jalur lama situs). Silakan buka \"Deploy Layanan Cloud\" untuk deploy ulang push offline lalu uji kembali"
                : "Terkirim. Notifikasi tidak muncul di latar depan, kunci layar atau pindah ke latar belakang untuk menunggu notifikasi",
        });
      } else {
        const detail = created.push?.error || created.email?.error || "";
        setTestResult({ ok: false, text: `Perintah uji coba gagal terkirim${detail ? `: ${detail}` : ", pastikan push offline sudah aktif di perangkat ini"}` });
      }
    } catch (err) {
      setTestResult({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setTestingShortcut(false);
    }
  }, [editingShortcut, testingShortcut]);

  /* Putaran halus tombol segarkan: selama sinkronisasi, sudut bertambah satu putaran setiap 850ms, transisi CSS menangani pelambatan */
  useEffect(() => {
    if (!syncing) return;
    setSpinTurns(t => t + 1);
    const id = window.setInterval(() => setSpinTurns(t => t + 1), 850);
    return () => window.clearInterval(id);
  }, [syncing]);

  /* Kembali: tombol memudar terlebih dahulu baru benar-benar menutup */
  const handleClose = useCallback(() => {
    setClosing(true);
    window.setTimeout(onClose, 200);
  }, [onClose]);

  /* Panduan otomasi: atur ulang langkah saat dibuka; mengedit otomasi yang ada dapat melompat langkah dengan bebas */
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

  /* Panduan aksi cepat: atur ulang langkah saat dibuka; mengedit aksi yang ada dapat melompat langkah dengan bebas */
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
      onNotice?.("Harap beri nama untuk aksi ini terlebih dahulu");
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

  /* Panduan item data: atur ulang langkah dan pratinjau snapshot saat dibuka */
  const openDataItemEditor = useCallback((item: BridgeDataItem, existing: boolean) => {
    setEditingItem(item);
    setDwizStep(1);
    setDwizMax(existing ? 4 : 1);
    setDataSnapshot(null);
  }, []);

  const dwizNext = useCallback(() => {
    if (!editingItem) return;
    if (dwizStep === 2 && (!editingItem.name.trim() || !sanitizeBridgeDataKey(editingItem.key))) {
      onNotice?.("Harap isi nama dan pengenal terlebih dahulu");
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

  /* Panduan Obrolan Layar Cepat: konfigurasi tunggal juga mengikuti interaksi "Kartu → Edit Bertahap" seperti fitur lainnya. */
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
      onNotice?.(personalPushActive ? "Harap deploy ulang cloud pribadi versi terbaru terlebih dahulu" : "Harap deploy cloud pribadi terlebih dahulu");
      return;
    }
    if (screenWizStep === 2 && !editingScreenChat.characterId) {
      onNotice?.("Harap pilih satu karakter terlebih dahulu");
      return;
    }
    if (screenWizStep >= 4) {
      setScreenChat(editingScreenChat);
      saveScreenChatSettings(editingScreenChat);
      setEditingScreenChat(null);
      onNotice?.("Obrolan Layar Cepat telah disimpan");
      return;
    }
    const next = screenWizStep + 1;
    setScreenWizStep(next);
    setScreenWizMax(max => Math.max(max, next));
  }, [editingScreenChat, screenWizStep, personalScreenChatReady, personalPushActive, onNotice]);

  /* Baca snapshot terbaru di cloud untuk memverifikasi apakah jalur unggahan sudah terhubung */
  const checkDataSnapshot = useCallback(async () => {
    if (!editingItem || dataSnapshotBusy) return;
    const key = sanitizeBridgeDataKey(editingItem.key);
    if (!key) {
      onNotice?.("Harap isi pengenal di langkah ② terlebih dahulu");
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

  /* Hapus duplikat nama sinyal yang pernah diterima, untuk dipilih di langkah ② panduan */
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
      onNotice?.(label + " telah disalin");
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => done());
    } else done();
  }, [onNotice]);

  const isExistingRule = editing !== null && rules.some(rule => rule.id === editing.id);

  /* Tutorial Pintasan sebaris pada langkah ② panduan otomasi */
  const shortcutSteps = (
    <>
      <div className="rb-substep">
        <i>1</i>
        <div className="rb-substep-body">
          <p><b>Buat Otomasi Baru</b>: Buka aplikasi sistem "Pintasan" → "Otomasi" → Baru, pilih pemicu sesuai kebutuhan.</p>
          <div className="rb-kv"><span className="rb-eg">Contoh</span><span>Saat menerima pesan yang berisi "transaksi"</span></div>
        </div>
      </div>
      <div className="rb-substep">
        <i>2</i>
        <div className="rb-substep-body">
          <p><b>Tambah Tindakan</b>: Pilih "Ambil Konten URL", isi URL dengan alamat berikut:</p>
          <div className="rb-code" onClick={() => copy(uploadUrl, "Alamat")}><code>{uploadUrl}</code><span className="rb-copy">Salin</span></div>
          <p>Setelah menempel, hapus tulisan <b>[nama-file]</b> pada alamat, sisipkan variabel "Tanggal Sekarang" di posisi tersebut, lalu ketuk variabel itu dan pilih format tanggal "Kustom" dengan isi <button type="button" className="rb-copychip" onClick={() => copy("yyyyMMddHHmmss", "Format tanggal")}>yyyyMMddHHmmss</button>, biarkan .json di belakang variabel — dengan begitu nama berkas setiap data tidak akan sama.</p>
        </div>
      </div>
      <div className="rb-substep">
        <i>3</i>
        <div className="rb-substep-body">
          <p><b>Atur Permintaan</b>: Buka opsi di bawah alamat, pilih metode <b>POST</b>, dan isi permintaan <b>JSON</b>.</p>
          <p>Pada "Header" tambahkan satu item: nama isi <button type="button" className="rb-copychip" onClick={() => copy("Authorization", "Nama header")}>Authorization</button>, nilai isi dengan kunci di bawah ini:</p>
          <div className="rb-code" onClick={() => copy(`Bearer ${config.key || ""}`, "Kunci")}>
            <code>{config.key ? `Bearer ${config.key.slice(0, 12)}……${config.key.slice(-6)}` : "<Harap selesaikan langkah pertama dulu>"}</code>
            <span className="rb-copy">Salin</span>
          </div>
          <p>Lalu di "Isi Permintaan" tambahkan dua kolom bertipe "<b>Teks</b>": <b>type</b> diisi nama sinyal (misal: sms); <b>payload</b> diisi isi pesan yang akan dikirim ke ponsel mini (bisa menyisipkan variabel seperti "Isi Pesan").</p>
          <p className="rb-hint">{"Di dalam payload bisa ditulis makro {{user}}/{{char}}, saat terkirim akan otomatis diganti menjadi nama yang sesuai."}</p>
        </div>
      </div>
      <div className="rb-substep">
        <i>4</i>
        <div className="rb-substep-body">
          <p><b>Selesai</b>: Matikan "Tanya Sebelum Menjalankan" lalu simpan, kemudian <b>jalankan manual satu kali</b> untuk mengirim data uji coba.</p>
        </div>
      </div>
    </>
  );

  const isExistingShortcut = editingShortcut !== null && shortcutActions.some(item => item.id === editingShortcut.id);

  /* Langkah ⑤ panduan aksi cepat: ekstrak nama kunci dari Schema parameter untuk membuat daftar langkah yang dipersonalisasi */
  const shortcutParamKeys = (() => {
    if (!editingShortcut) return [] as string[];
    const schema = parseBridgeActionParameterSchema(editingShortcut.parameterSchema);
    const properties = schema?.properties;
    return properties && typeof properties === "object" && !Array.isArray(properties)
      ? Object.keys(properties as Record<string, unknown>)
      : [];
  })();

  /* Blok interaksi verifikasi email: digunakan pada tab email di langkah ③ panduan aksi cepat */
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
        {shortcutEmailBusy === "remove" ? "Melepas tautan…" : "Lepas Tautan Email"}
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
          {shortcutEmailBusy === "send" ? "Mengirim…" : shortcutEmailStatus?.verificationExpiresAt ? "Kirim Ulang" : "Kirim Kode"}
        </button>
      </div>
      {shortcutEmailStatus?.verificationExpiresAt ? (
        <div className="rb-email-form">
          <input inputMode="numeric" maxLength={6} value={shortcutEmailCode} placeholder="6 digit kode verifikasi"
            aria-label="6 digit kode verifikasi" autoComplete="one-time-code"
            onChange={event => setShortcutEmailCode(event.target.value.replace(/\D/g, "").slice(0, 6))} />
          <button type="button"
            className={`rb-btn rb-email-submit${shortcutEmailBusy === "verify" ? " is-busy" : ""}`}
            disabled={shortcutEmailBusy !== null}
            onClick={() => void verifyShortcutEmailCode()}>
            {shortcutEmailBusy === "verify" ? "Memverifikasi…" : "Konfirmasi"}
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
                <button type="button" className="rb-iconbtn rb-trash" onClick={() => setConfirmClear(true)} aria-label="Kosongkan riwayat penerimaan">{RB_ICON_TRASH}</button>
              ) : null}
              <button
                type="button"
                className="rb-iconbtn"
                onClick={() => void syncNow()}
                disabled={syncing || !ready}
                aria-label="Segarkan"
              ><span className="rb-refresh" style={{ transform: `rotate(${spinTurns * 360}deg)` }}>{RB_ICON_REFRESH}</span></button>
            </div>
          ) : (
            <button type="button" className="rb-iconbtn" onClick={() => setMenuOpen(true)} aria-label="Pengaturan jembatan">{RB_ICON_DOTS}</button>
          )}
        </header>

        {tab === "history" ? (
          <div className="rb-chipbar rb-fixedbar">
            <div className="rb-chips">
              <button type="button" className={`rb-chip${histSec === "feed" ? " active" : ""}`} onClick={() => setHistSec("feed")}>Baru Diterima</button>
              <button type="button" className={`rb-chip${histSec === "commands" ? " active" : ""}`} onClick={() => setHistSec("commands")}>Pintasan Terbaru</button>
            </div>
          </div>
        ) : null}

        <div className="rb-body">
          {tab === "main" ? (
            <section>
              <div className="rb-hello">
                <h3>Jembatan Realitas iOS</h3>
                <button
                  type="button"
                  className="rb-add"
                  disabled={mainSec === "screen" && Boolean(screenChat.characterId)}
                  aria-label={mainSec === "rules" ? "Otomasi baru" : mainSec === "shortcuts" ? "Aksi cepat baru" : mainSec === "queries" ? "Item data baru" : screenChat.characterId ? "Obrolan layar cepat sudah dikonfigurasi" : "Konfigurasi obrolan layar cepat"}
                  onClick={() => {
                    if (mainSec === "rules") openRuleEditor(newRule(), false);
                    else if (mainSec === "shortcuts") openShortcutEditor(newShortcutAction(), false);
                    else if (mainSec === "queries") openDataItemEditor(newDataItem(), false);
                    else openScreenChatEditor(false);
                  }}
                >＋</button>
              </div>

              <div className="rb-tiles">
                <div className="rb-tile"><i>Penyimpanan Cloud</i><b className={ready ? "ok" : "warn"}>{ready ? "Terhubung" : "Belum Diatur"}</b></div>
                <div className="rb-tile"><i>Diterima Hari Ini</i><b>{feed.filter(entry => isToday(entry.receivedAt)).length} item</b></div>
                <div className="rb-tile"><i>Otomasi Aktif</i><b>{rules.filter(rule => rule.enabled).length} / {rules.length}</b></div>
              </div>
              {!ready ? (
                <p className="rb-hint" style={{ padding: "8px 4px 0" }}>Silakan buka "Pengaturan → Manajemen Data → Cadangan Cloud" untuk mengisi konfigurasi Supabase; Jembatan Realitas berbagi ruang penyimpanan yang sama dengan Cadangan Cloud.</p>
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
                      <p>Buat otomasi baru di halaman "Pengaturan", panduan akan memandu Anda menyelesaikan konfigurasi Pintasan; setelah dijalankan sekali, ketuk segarkan di pojok kanan atas.</p>
                      <button type="button" className="rb-btn" onClick={() => { setMainSec("rules"); setTab("main"); }}>Buat Otomasi</button>
                    </div>
                  ) : feed.slice(0, 20).map(entry => (
                    <div key={entry.id + entry.receivedAt} className="rb-card rb-feed-item">
                      <div className="rb-feed-head">
                        <span className="rb-type">{entry.type}</span>
                        <span className="rb-time">{fmtTime(entry.receivedAt)}</span>
                      </div>
                      <p className="rb-payload">{(entry.processed || entry.payload).slice(0, 120)}</p>
                      <p className="rb-meta">{entry.actions.join(", ")}{entry.error ? ` · Terjadi kendala: ${entry.error}` : ""}</p>
                    </div>
                  ))}
                </>
              ) : (
                recentCommands.length === 0 ? (
                  <div className="rb-empty">
                    <b>Belum ada riwayat pemanggilan</b>
                    <p>Setelah karakter memanggil aksi cepat, status eksekusi setiap perintah akan ditampilkan di sini.</p>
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
                      <button type="button" className={`rb-chip${mainSec === "rules" ? " active" : ""}`} onClick={() => setMainSec("rules")}>Otomasi</button>
                      <button type="button" className={`rb-chip${mainSec === "shortcuts" ? " active" : ""}`} onClick={() => setMainSec("shortcuts")}>Aksi Cepat</button>
                      <button type="button" className={`rb-chip${mainSec === "queries" ? " active" : ""}`} onClick={() => setMainSec("queries")}>Kueri Aktif</button>
                      <button type="button" className={`rb-chip${mainSec === "screen" ? " active" : ""}`} onClick={() => setMainSec("screen")}>Obrolan Layar</button>
                    </div>
                  </div>
                  {mainSec === "rules" ? (rules.length === 0 ? (
                    <div className="rb-empty">
                      <b>Belum ada otomasi</b>
                      <p>Otomasi akan menjalankan tindakan secara otomatis saat menerima sinyal tertentu, misalnya memberi tahu karakter dan menunggu balasan saat menerima SMS bank.</p>
                      <button type="button" className="rb-btn" onClick={() => openRuleEditor(newRule(), false)}>Otomasi Baru</button>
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
                              {fired ? <span className="rb-fired-tag">{fmtHM(lastRun)} Dipicu</span> : null}
                            </div>
                            <b>{rule.name || `Saat menerima "${rule.matchType}"`}</b>
                            <p className="rb-rsum">{summarize(rule)}</p>
                            <div className="rb-rfoot">
                              <span className="rb-rstate">{rule.enabled ? "Aktif" : "Nonaktif"}</span>
                              <button
                                type="button"
                                className={`rb-switch small ${rule.enabled ? "on" : ""}`}
                                onClick={event => {
                                  event.stopPropagation();
                                  persistRules(rules.map(r => r.id === rule.id ? { ...r, enabled: !r.enabled } : r));
                                }}
                                aria-label="Aktifkan otomasi"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )) : null}

                  {mainSec === "shortcuts" ? (shortcutActions.length === 0 ? (
                    <div className="rb-empty">
                      <b>Belum ada aksi cepat</b>
                      <p>Tautkan alat karakter ke Pintasan iOS yang sudah Anda miliki. Saat karakter memanggilnya, notifikasi sistem akan muncul dan berjalan saat diketuk.</p>
                      <button type="button" className="rb-btn" onClick={() => openShortcutEditor(newShortcutAction(), false)}>Aksi Cepat Baru</button>
                    </div>
                  ) : (
                    <div className="rb-grid">
                      {shortcutActions.map(action => (
                        <div key={action.id} className={`rb-rcard${action.enabled ? "" : " off"}`}
                          onClick={() => openShortcutEditor({ ...action }, true)}>
                          <div className="rb-rtop">
                            <span className="rb-icchip">{RB_ICON_PHONE}</span>
                            <span className="rb-type">{action.deliveryMode === "email" ? "Otomatis Email" : "Ketuk Notifikasi"}</span>
                          </div>
                          <b>{action.name}</b>
                          <p className="rb-rsum">{action.shortcutName} · {action.description}</p>
                          <div className="rb-rfoot">
                            <span className="rb-rstate">{action.resultMode === "none" ? "Tanpa tunggu hasil" : action.resultMode === "image" ? "Kirim balik gambar" : "Kirim balik teks"}</span>
                            <button
                              type="button"
                              className={`rb-switch small ${action.enabled ? "on" : ""}`}
                              onClick={event => {
                                event.stopPropagation();
                                persistShortcutActions(shortcutActions.map(item => item.id === action.id ? { ...item, enabled: !item.enabled } : item));
                              }}
                              aria-label="Aktifkan aksi cepat"
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )) : null}

                  {mainSec === "queries" ? (dataItems.length === 0 ? (
                    <div className="rb-empty">
                      <b>Belum ada item data</b>
                      <p>Setelah mendefinisikan item data, karakter dapat memeriksa status ponsel secara real-time. Perlu dipadukan dengan Pintasan untuk unggah berkala, lihat tutorial untuk cara pengaturan.</p>
                      <button type="button" className="rb-btn" onClick={() => openDataItemEditor(newDataItem(), false)}>Item Data Baru</button>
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
                            <p className="rb-rsum">{item.description || "(Keterangan belum diisi)"}</p>
                            <div className="rb-rfoot">
                              <button type="button" className="rb-link" onClick={event => { event.stopPropagation(); copy(stateUrl(item.key), "Alamat unggah"); }}>Salin Alamat Unggah</button>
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
                            <span className="rb-type">{personalScreenChatReady ? "Cloud Pribadi Terhubung" : "Perlu Perbarui Cloud Pribadi"}</span>
                          </div>
                          <b>Obrolan Layar Cepat</b>
                          <p className="rb-rsum">Ketuk dua kali bola mengambang untuk menyerahkan layar saat ini ke {charName(screenChat.characterId)}, dan lanjut mengobrol di jendela pop-up sistem.</p>
                          <div className="rb-rfoot">
                            <span className="rb-rstate">{screenChat.enabled ? "Aktif" : "Nonaktif"}</span>
                            <button
                              type="button"
                              className={`rb-switch small ${screenChat.enabled ? "on" : ""}`}
                              onClick={event => {
                                event.stopPropagation();
                                if (!screenChat.enabled && !personalScreenChatReady) {
                                  onNotice?.(personalPushActive ? "Harap deploy ulang cloud pribadi versi terbaru terlebih dahulu" : "Harap deploy cloud pribadi terlebih dahulu");
                                  return;
                                }
                                updateScreenChat({ enabled: !screenChat.enabled });
                              }}
                              aria-label={screenChat.enabled ? "Nonaktifkan obrolan layar cepat" : "Aktifkan obrolan layar cepat"}
                            />
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="rb-empty">
                        <b>Obrolan Layar Cepat belum dikonfigurasi</b>
                        <p>Ketuk dua kali bola mengambang iPhone untuk mengirim layar saat ini ke karakter, dan mengobrol langsung di jendela pop-up sistem.</p>
                        <button type="button" className="rb-btn" onClick={() => openScreenChatEditor(false)}>Mulai Konfigurasi</button>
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
              <b className="rb-modal-title">Kosongkan riwayat penerimaan?</b>
              <p className="rb-help">Hanya menghapus daftar catatan lokal; tindakan yang sudah dijalankan (pesan tertulis, memori, kalender) tidak terpengaruh.</p>
              <div className="rb-editor-btns">
                <button type="button" className="rb-btn ghost" onClick={() => setConfirmClear(false)}>Batal</button>
                <button type="button" className="rb-btn ghost danger" onClick={() => {
                  clearBridgeFeed();
                  setFeed([]);
                  setConfirmClear(false);
                  onNotice?.("Riwayat penerimaan telah dikosongkan");
                }}>Kosongkan</button>
              </div>
            </div>
          </div>
        ) : null}

        {menuOpen ? (
          <div className="rb-modal-mask rb-menu-mask" onClick={() => setMenuOpen(false)}>
            <div className="rb-modal rb-glass-modal" onClick={event => event.stopPropagation()}>
              <b className="rb-modal-title">Pengaturan Jembatan</b>
              <div className="rb-main-row">
                <span className="rb-icchip">{RB_ICON_PHONE}</span>
                <div className="rb-main-text">
                  <b>Terima Pesan Pintasan</b>
                  <p>{ready ? "Menerima otomatis saat aplikasi terbuka atau aktif di latar belakang" : "Harap atur penyimpanan cloud dulu (Pengaturan → Manajemen Data → Cadangan Cloud)"}</p>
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
                  <b>Izinkan Langganan APP Kustom</b>
                  <p>Setiap data yang diterima akan diteruskan ke APP kustom yang berlangganan bridge.data</p>
                </div>
                <button
                  type="button"
                  className={`rb-switch ${settings.broadcastToApps ? "on" : ""}`}
                  onClick={() => updateSettings({ broadcastToApps: !settings.broadcastToApps })}
                  aria-label="Izinkan langganan APP kustom"
                />
              </div>
            </div>
          </div>
        ) : null}

        {editing ? (
          <div className="rb-modal-mask" onClick={() => setEditing(null)}>
          <div className="rb-modal rb-editor" onClick={event => event.stopPropagation()}>
            <b className="rb-modal-title">{isExistingRule ? "Edit Otomasi" : "Otomasi Baru"}</b>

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
                <p className="rb-wiz-intro">Fungsi otomasi: saat iPhone mengirimkan sinyal tertentu, tindakan yang telah Anda susun akan dijalankan otomatis. Sebelum mulai, pastikan jalur data sudah terhubung.</p>
                {ready ? (
                  <div className="rb-wiz-ok">✓ Penyimpanan cloud terhubung, langkah ini selesai otomatis</div>
                ) : (
                  <>
                    <div className="rb-wiz-warn">Penyimpanan cloud belum dikonfigurasi</div>
                    <p className="rb-help">Buka "Pengaturan → Manajemen Data → Cadangan Cloud" untuk mengisi alamat dan kunci proyek Supabase. Jembatan Realitas berbagi ruang penyimpanan yang sama dengan Cadangan Cloud, tidak perlu konfigurasi ulang.</p>
                  </>
                )}
                <p className="rb-hint">Di sisi iPhone juga diperlukan Pintasan yang bertugas mengunggah data; jika belum dibuat, langkah berikutnya akan memberikan panduannya.</p>
              </div>
            ) : null}

            {wizStep === 2 ? (
              <div className="rb-wiz-page">
                {feedSignals.length > 0 ? (
                  <>
                    <div className="rb-wiz-ok">✓ Sinyal pernah diterima, menandakan Pintasan berjalan normal, dapat langsung ke langkah berikutnya</div>
                    <details className="rb-more">
                      <summary>Perlu membuat satu Pintasan lagi? Buka tutorial</summary>
                      <div className="rb-more-body">{shortcutSteps}</div>
                    </details>
                  </>
                ) : (
                  <>
                    <p className="rb-wiz-tip">Buat otomasi pengunggah data di "Pintasan" iPhone:</p>
                    {shortcutSteps}
                    <p className="rb-hint">Setelah dibuat, jalankan manual sekali untuk mengirim data uji coba, di langkah berikutnya nama sinyalnya dapat langsung dipilih.</p>
                  </>
                )}
                <details className="rb-more">
                  <summary>Opsional: Peningkatan Offline (tetap terpicu meski ponsel mini tertutup)</summary>
                  <div className="rb-more-body">
                    <p className="rb-hint">Setelah tindakan "Ambil Konten URL" (unggah data) pada otomasi ini, <b>tambahkan satu lagi "Ambil Konten URL"</b> dengan metode GET ke alamat berikut (tanpa header dan isi permintaan apa pun). Setelah ditambahkan, saat ponsel mini tertutup sepenuhnya, otomasi dengan "tunggu balasannya" akan dijalankan oleh server dan balasannya dikirim via notifikasi sistem; saat ponsel mini online, server otomatis mengalah tanpa efek samping.</p>
                    {wakeUrl ? (
                      <div className="rb-code" onClick={() => copy(wakeUrl, "Alamat bangunkan")}><code>{wakeUrl}</code><span className="rb-copy">Salin</span></div>
                    ) : (
                      <p className="rb-hint">(Alamat bangunkan eksklusif Anda akan dibuat di sini setelah masuk ke akun)</p>
                    )}
                    <p className="rb-hint">Syarat: "Push Offline" sudah diaktifkan di pengaturan obrolan. Alamat bangunkan berisi token eksklusif Anda, jangan dibagikan.</p>
                  </div>
                </details>
              </div>
            ) : null}

            {wizStep === 3 ? (
            <div className="rb-wiz-page">
            {feedSignals.length > 0 ? (
              <>
                <p className="rb-wiz-tip">Pilih dari sinyal yang baru diterima agar sama persis dengan yang ada di Pintasan:</p>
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
              <p className="rb-help">Belum ada sinyal yang diterima. Kembali ke langkah sebelumnya untuk membuat Pintasan sesuai tutorial, lalu jalankan manual sekali di iPhone.</p>
            )}
            <button type="button" className="rb-btn ghost" disabled={syncing || !ready} onClick={() => void syncNow()}>
              {syncing ? "Sedang menyegarkan…" : "Baru mengirim data uji coba? Ketuk untuk segarkan"}
            </button>
            <label>Nama Sinyal
              <input value={editing.matchType} maxLength={60} placeholder="Misalnya: sms (harus sama dengan yang diisi di Pintasan)"
                onChange={event => setEditing({ ...editing, matchType: event.target.value })} />
            </label>
            <p className="rb-hint">Nama sinyal adalah nama yang Anda berikan untuk jenis pesan ini. Isi * berarti semua pesan diterima.</p>
            <label>Jeda Pemicu
              <select
                value={editing.cooldownMinutes ?? 0}
                onChange={event => setEditing({ ...editing, cooldownMinutes: Number(event.target.value) || 0 })}
              >
                <option value={0}>Tanpa batas, picu setiap kali</option>
                <option value={5}>Hanya picu sekali dalam 5 menit</option>
                <option value={15}>Hanya picu sekali dalam 15 menit</option>
                <option value={30}>Hanya picu sekali dalam 30 menit</option>
                <option value={60}>Hanya picu sekali dalam 1 jam</option>
                <option value={180}>Hanya picu sekali dalam 3 jam</option>
                <option value={720}>Hanya picu sekali dalam 12 jam</option>
                <option value={1440}>Hanya picu sekali dalam 24 jam</option>
              </select>
            </label>
            <p className="rb-hint">Saat menerima sinyal yang sama berulang kali dalam waktu singkat (misalnya membuka APP tertentu beberapa kali dalam satu jam), pesan duplikat dalam rentang jeda hanya akan diarsipkan tanpa mengganggu karakter.</p>
            </div>
            ) : null}

            {wizStep === 4 ? (
            <div className="rb-wiz-page">
            <p className="rb-wiz-tip">Konten asli yang diterima (misalnya seluruh SMS) dapat diolah terlebih dahulu sebelum diserahkan ke karakter:</p>
            <div className="rb-seg">
              {([["raw", "Gunakan Apa Adanya"], ["template", "Gunakan Pola Kalimat"], ["ai", "Olah dengan AI Dulu"]] as const).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  className={editing.process.mode === mode ? "sel" : ""}
                  onClick={() => setEditing({ ...editing, process: { ...editing.process, mode } })}
                >{label}</button>
              ))}
            </div>
            {editing.process.mode === "template" ? (
              <label>Pola Kalimat ({"{payload}"} mewakili konten yang diterima)
                <input value={editing.process.template ?? ""} placeholder="Contoh: Hari ini saya berjalan {payload} langkah"
                  onChange={event => setEditing({ ...editing, process: { ...editing.process, template: event.target.value } })} />
              </label>
            ) : null}
            {editing.process.mode === "ai" ? (
              <label>Beri tahu AI cara mengolahnya
                <textarea value={editing.process.prompt ?? ""} rows={2} placeholder="Contoh: Ringkas SMS bank ini menjadi satu kalimat berisi 'berapa uang yang dibelanjakan dan di mana'"
                  onChange={event => setEditing({ ...editing, process: { ...editing.process, prompt: event.target.value } })} />
              </label>
            ) : null}
            </div>
            ) : null}

            {wizStep === 5 ? (
            <div className="rb-wiz-page">
            <p className="rb-wiz-tip">Tindakan yang dilakukan setelah menerima sinyal, bisa pilih lebih dari satu:</p>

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
                Beri tahu satu karakter
              </label>
              {editing.actions.chat ? (
                <div className="rb-action-body grid2">
                  <select value={editing.actions.chat.characterId}
                    onChange={event => setEditing({ ...editing, actions: { ...editing.actions, chat: { ...editing.actions.chat!, characterId: event.target.value } } })}>
                    {characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  {(editing.actions.chat.historyRole || editing.actions.chat.role) !== "assistant" ? (
                    <label className="rb-check
