// lib/mixology/connectors.ts
// Racikan Eksklusif · Konektor: memungkinkan antarmuka mekanisme di dalam sandbox "meminjam tangan host" untuk memanggil API eksternal.
//
// Sandbox terputus dari jaringan (lihat mechanism-runtime / mechanism-panel), dan memang harus selalu terputus —
// bahan bisa dibagikan di lobi, memberinya kemampuan akses internet sama saja membiarkan mekanisme apa pun membawa pergi kunci API dan riwayat obrolan.
// Pendekatan di sini adalah menyerahkan alamat dan kunci API kepada pemain, bukan kepada bahan: pemain mengatur sebuah konektor di lemari minuman
// (nama + alamat + header permintaan + template body permintaan), bahan hanya menyatakan "aku ingin memakai konektor bernama tts",
// saat antarmuka memanggil mix.call("tts", { text }), host akan memasangkan konfigurasi pemain dan benar-benar mengirim permintaan, lalu mengembalikan responsnya.
// Bahan sejak awal hingga akhir tidak menyentuh kunci API, dan data hanya akan dikirim ke alamat yang diisi sendiri oleh pemain.
//
// Penggantian template / penyusunan permintaan adalah fungsi murni, dapat diuji unit secara terpisah dari browser.

import type { MixConnector, MixConnectorResponse } from "./types";

/** Parameter satu kali pemanggilan: hanya menerima string/angka/boolean datar, bentuk lain ditolak mentah-mentah */
export type MixConnectorParams = Record<string, string | number | boolean>;

/** Batas atas satu kali permintaan, mencegah antarmuka menulis loop yang menghabiskan kuota pemain */
export const MIX_CONNECTOR_TIMEOUT_MS = 60_000;
export const MIX_CONNECTOR_MAX_PARAMS_CHARS = 20_000;
export const MIX_CONNECTOR_MAX_RESPONSE_BYTES = 24 * 1024 * 1024;
/** Berapa kali maksimal tiap mekanisme boleh memanggil dalam satu menit */
export const MIX_CONNECTOR_RATE_PER_MINUTE = 30;
/** Teks placeholder posisi kunci API di preset: jika masih ada berarti pengguna belum mengisi kunci API */
export const MIX_CONNECTOR_KEY_PLACEHOLDER = "Kunci API Kamu";

// ── Preset ──────────────────────────────────────────────

export type MixConnectorPreset = {
    id: string;
    label: string;
    /** Menjelaskan dalam satu kalimat apa yang dihubungkan oleh preset ini dan bagaimana parameter dikirim */
    note: string;
    build: () => Pick<MixConnector, "name" | "url" | "method" | "headers" | "body" | "response" | "note">;
};

const MINIMAX_TTS_BODY = [
    "{",
    '  "model": "{{model|speech-02-turbo}}",',
    '  "text": "{{text}}",',
    '  "stream": false,',
    '  "voice_setting": { "voice_id": "{{voice_id|male-qn-qingse}}", "speed": {{speed|1}}, "vol": 1, "pitch": 0 },',
    '  "audio_setting": { "sample_rate": 44100, "bitrate": 256000, "format": "mp3", "channel": 1 }',
    "}",
].join("\n");

const MINIMAX_NOTE = "Sintesis suara MiniMax (t2a_v2). Parameter: text wajib diisi, voice_id / speed / model opsional. data.audio pada JSON respons adalah mp3 yang dikodekan dalam heksadesimal, didekodekan menjadi byte di dalam antarmuka lalu diputar (mekanisme resmi «Bacakan» bekerja seperti ini).";

function minimaxPreset(id: string, label: string, base: string): MixConnectorPreset {
    return {
        id,
        label,
        note: MINIMAX_NOTE,
        build: () => ({
            name: "tts",
            note: `${label}: ganti «Kunci API Kamu» di Authorization menjadi MiniMax API Key`,
            url: `${base}/t2a_v2`,
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${MIX_CONNECTOR_KEY_PLACEHOLDER}`,
            },
            body: MINIMAX_TTS_BODY,
            response: "json",
        }),
    };
}

export const MIX_CONNECTOR_PRESETS: MixConnectorPreset[] = [
    minimaxPreset("minimax-cn", "Suara MiniMax (Versi Domestik)", "https://api.minimaxi.com/v1"),
    minimaxPreset("minimax-global", "Suara MiniMax (Versi Global)", "https://api.minimax.io/v1"),
];

// ── Penggantian Template ────────────────────────────────────────────

const PLACEHOLDER_RE = /\{\{\s*([A-Za-z0-9_一-龥.-]+)\s*(?:\|((?:[^{}]|\{(?!\{)|\}(?!\}))*?))?\s*\}\}/g;

/** Saat keseluruhan template menyerupai JSON, nilai yang disisipkan ke posisi string harus di-escape sesuai aturan JSON agar satu tanda kutip tidak merusak body permintaan */
function looksLikeJson(template: string): boolean {
    const t = template.trim();
    return (t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"));
}

/**
 * Mengganti {{nama_parameter}} / {{nama_parameter|nilai_default}} menjadi parameter pemanggilan. Diganti menjadi string kosong jika tidak dikirim dan tidak punya nilai default.
 * Pada mode json, nilai string di-escape sesuai isi string JSON (tanpa tanda kutip luar, tanda kutip di template ditulis oleh kreator);
 * angka dan boolean diletakkan apa adanya agar mudah ditulis di luar tanda kutip.
 */
export function renderMixConnectorTemplate(template: string, params: MixConnectorParams, jsonMode: boolean): string {
    return template.replace(PLACEHOLDER_RE, (_all, key: string, fallback: string | undefined) => {
        const raw = params[key];
        if (raw === undefined || raw === null) return fallback ?? "";
        if (typeof raw === "string") return jsonMode ? JSON.stringify(raw).slice(1, -1) : raw;
        return String(raw);
    });
}

export type MixConnectorRequest = { url: string; init: { method: "POST" | "GET"; headers: Record<string, string>; body?: string } };

/** Menyusun satu permintaan (fungsi murni): alamat, header permintaan, dan body permintaan semuanya melewati template */
export function buildMixConnectorRequest(connector: MixConnector, params: MixConnectorParams): MixConnectorRequest {
    const url = renderMixConnectorTemplate(connector.url, params, false);
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(connector.headers ?? {})) {
        const name = key.trim();
        if (!name) continue;
        headers[name] = renderMixConnectorTemplate(value, params, false);
    }
    const init: MixConnectorRequest["init"] = { method: connector.method === "GET" ? "GET" : "POST", headers };
    if (init.method === "POST") {
        init.body = renderMixConnectorTemplate(connector.body ?? "", params, looksLikeJson(connector.body ?? ""));
    }
    return { url, init };
}

/** Kotak teks header permintaan ↔ objek: satu baris satu «Nama: Nilai» */
export function parseMixConnectorHeaders(text: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const line of text.split(/\r?\n/)) {
        const idx = line.indexOf(":");
        if (idx <= 0) continue;
        const key = line.slice(0, idx).trim();
        const value = line.slice(idx + 1).trim();
        if (key) out[key] = value;
    }
    return out;
}

export function formatMixConnectorHeaders(headers: Record<string, string> | undefined): string {
    return Object.entries(headers ?? {}).map(([key, value]) => `${key}: ${value}`).join("\n");
}

// ── Penyaringan Parameter ────────────────────────────────────────────

/** Parameter yang dikirim dari sandbox: hanya menerima objek datar, nilai hanya menerima string/angka/boolean, total panjang ada batasnya */
export function normalizeMixConnectorParams(value: unknown): { params: MixConnectorParams } | { err: string } {
    if (value === undefined || value === null) return { params: {} };
    if (!value || typeof value !== "object" || Array.isArray(value)) return { err: "Parameter harus berupa objek, seperti { text: \"…\" }." };
    const out: MixConnectorParams = {};
    let chars = 0;
    for (const [rawKey, raw] of Object.entries(value as Record<string, unknown>)) {
        const key = rawKey.trim();
        if (!key) continue;
        if (typeof raw === "string") { out[key] = raw; chars += raw.length; }
        else if (typeof raw === "number" && Number.isFinite(raw)) out[key] = raw;
        else if (typeof raw === "boolean") out[key] = raw;
        else return { err: `Parameter ${key} hanya boleh berupa string, angka, atau boolean.` };
        if (chars > MIX_CONNECTOR_MAX_PARAMS_CHARS) return { err: `Panjang total parameter melebihi ${MIX_CONNECTOR_MAX_PARAMS_CHARS} karakter.` };
    }
    return { params: out };
}

// ── Pembatasan Laju ────────────────────────────────────────────────

const callLog = new Map<string, number[]>();

/** Jumlah panggilan tiap mekanisme dalam satu menit: ditolak jika melebihi batas, meski antarmuka menulis loop tidak akan menghabiskan kuota pemain */
export function takeMixConnectorQuota(materialId: string, now = Date.now()): boolean {
    const window = now - 60_000;
    const list = (callLog.get(materialId) ?? []).filter((t) => t > window);
    if (list.length >= MIX_CONNECTOR_RATE_PER_MINUTE) { callLog.set(materialId, list); return false; }
    list.push(now);
    callLog.set(materialId, list);
    return true;
}

// ── Mengirim Permintaan Aktual ───────────────────────────────────────────

export type MixConnectorResult =
    | { ok: true; status: number; data: unknown }
    | { ok: false; error: string; status?: number };

function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("Gagal membaca respons"));
        reader.readAsDataURL(blob);
    });
}

async function readResponse(response: Response, mode: MixConnectorResponse): Promise<unknown> {
    const length = Number(response.headers.get("content-length") || 0);
    if (length > MIX_CONNECTOR_MAX_RESPONSE_BYTES) throw new Error("Respons terlalu besar, melebihi 24MB.");
    if (mode === "blob") {
        const blob = await response.blob();
        if (blob.size > MIX_CONNECTOR_MAX_RESPONSE_BYTES) throw new Error("Respons terlalu besar, melebihi 24MB.");
        return blobToDataUrl(blob);
    }
    const text = await response.text();
    if (text.length > MIX_CONNECTOR_MAX_RESPONSE_BYTES) throw new Error("Respons terlalu besar, melebihi 24MB.");
    if (mode === "text") return text;
    try {
        return JSON.parse(text);
    } catch {
        // API sering kali mengembalikan teks biasa saat terjadi error: jangan menelan kode status hanya karena gagal mengurai JSON
        return text;
    }
}

/**
 * Melakukan panggilan perantara satu kali. Kegagalan di tingkat jaringan (tidak terhubung, timeout, ditolak CORS) mengembalikan ok:false;
 * jika API mengembalikan status non-2xx, kode status dan isi respons tetap diteruskan agar antarmuka menafsirkan errornya sendiri.
 */
export async function runMixConnector(connector: MixConnector, params: MixConnectorParams): Promise<MixConnectorResult> {
    let request: MixConnectorRequest;
    try {
        request = buildMixConnectorRequest(connector, params);
        new URL(request.url);
    } catch {
        return { ok: false, error: "Alamat konektor tidak valid." };
    }
    if (!/^https?:$/.test(new URL(request.url).protocol)) return { ok: false, error: "Alamat konektor harus menggunakan http(s)." };
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), MIX_CONNECTOR_TIMEOUT_MS);
    try {
        const response = await fetch(request.url, { ...request.init, signal: controller.signal });
        const data = await readResponse(response, connector.response);
        return { ok: true, status: response.status, data };
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (controller.signal.aborted) return { ok: false, error: "Permintaan habis waktu (60 detik)." };
        if (/failed to fetch|networkerror|load failed/i.test(message)) {
            return { ok: false, error: "Permintaan tidak terkirim: jaringan terputus, atau API tidak mengizinkan akses lintas asal dari browser (CORS)." };
        }
        return { ok: false, error: message };
    } finally {
        window.clearTimeout(timer);
    }
}
