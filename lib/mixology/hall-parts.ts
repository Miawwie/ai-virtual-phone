// lib/mixology/hall-parts.ts
// Racikan Eksklusif · Validasi sisi server untuk referensi slot resep.
//
// Yang dibagikan oleh resep adalah «referensi + urutan + syarat aktif», sedangkan inti bahan masing-masing menjadi entri sendiri di halaman bahan minuman.
// Input di sini ditulis oleh orang lain dan akan dikirim apa adanya ke setiap pengunduh, sehingga semuanya dibangun ulang field demi field berdasarkan whitelist,
// tanpa pass-through: bentuk yang salah, terlalu panjang, atau di luar batas langsung dibuang.
// Diekstrak menjadi modul terpisah agar bisa diuji unit terpisah dari rute — jika bagian ini salah tidak akan memunculkan error, melainkan membuat resep semua orang diam-diam berubah bentuk.

/** Slot yang hanya boleh diisi satu item: ditumpuk pun tidak ada gunanya, langsung dianggap tidak sah agar orang lain saat mengunduh tidak kebingungan */
export const SINGLE_PART_KINDS: readonly string[] = ["character", "persona", "preface"];
/** Batas atas jumlah item pada seluruh array referensi: murni pagar pengaman anti-penyalahgunaan (resep normal jauh di bawah batas ini), bukan batasan gameplay */
export const MAX_RECIPE_PARTS = 200;

const COMPARE_OPS: readonly string[] = [">", ">=", "<", "<=", "=", "!="];

export type PartCondition =
    | { type: "turn"; after: number }
    | { type: "var"; name: string; op: string; value: string }
    | { type: "keyword"; words: string[]; within?: number }
    | { type: "chance"; percent: number };

export type RecipePartRef = {
    id: string;
    kind: string;
    name: string;
    builtin?: boolean;
    when?: PartCondition;
};

function cleanText(value: unknown, maxLength: number): string {
    return String(value ?? "").replace(/\u0000/g, "").trim().slice(0, maxLength);
}

/**
 * Syarat aktif: dibangun ulang berdasarkan whitelist. Jika salah satu tidak sah langsung kembalikan undefined —
 * lebih baik item ini menjadi «selalu muncul» daripada membiarkan struktur yang asal-usulnya tidak jelas masuk ke resep orang lain.
 */
export function normalizePartCondition(value: unknown): PartCondition | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    const type = cleanText(record.type, 12);
    if (type === "turn") {
        const after = Math.floor(Number(record.after));
        if (!Number.isFinite(after) || after < 0 || after > 9999) return undefined;
        return { type: "turn", after };
    }
    if (type === "var") {
        const name = cleanText(record.name, 40);
        const op = cleanText(record.op, 2);
        const varValue = cleanText(record.value, 80);
        if (!name || !varValue || !COMPARE_OPS.includes(op)) return undefined;
        return { type: "var", name, op, value: varValue };
    }
    if (type === "keyword") {
        if (!Array.isArray(record.words)) return undefined;
        const words = record.words.map((word) => cleanText(word, 40)).filter(Boolean).slice(0, 12);
        if (!words.length) return undefined;
        const within = Math.floor(Number(record.within));
        const scope = Number.isFinite(within) && within > 1 ? Math.min(within, 50) : undefined;
        return scope ? { type: "keyword", words, within: scope } : { type: "keyword", words };
    }
    if (type === "chance") {
        const percent = Math.floor(Number(record.percent));
        if (!Number.isFinite(percent) || percent < 0 || percent > 100) return undefined;
        return { type: "chance", percent };
    }
    return undefined;
}

/**
 * Mekanisme adalah satu-satunya jenis bahan yang «diunduh ke perangkat orang lain, dijalankan tiap giliran, dan bisa mengubah percakapan»,
 * sehingga selain batas ukuran payload umum, ditambahkan satu saringan terpisah: kode tidak boleh ditulis sepanjang itu,
 * dan penempatan antarmuka harus berupa data yang bisa dikenali. Memperketat sedikit juga membuat penyisipan potongan besar lewat obfuscation menjadi lebih sulit.
 */
const MAX_MECHANISM_SCRIPT = 40_000;
const MAX_MECHANISM_PANEL = 200_000;
const MECHANISM_DOCKS: readonly string[] = ["left", "right", "bottom", "float"];

/**
 * Penempatan antarmuka: hanya memeriksa bentuknya, tidak menjepit batas. Nilai di luar batas diserahkan kepada normalizeMixPanelLayout di sisi pengunduh
 * untuk dijepit — bagian ini sengaja tidak meng-import modul sisi aplikasi agar mudah diuji unit terpisah dari runtime.
 */
function isPanelLayout(value: unknown): boolean {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    for (const key of ["x", "y", "w", "h"]) {
        if (!Number.isFinite(Number(record[key]))) return false;
    }
    if (record.chrome !== undefined && record.chrome !== "bar" && record.chrome !== "none") return false;
    if (record.z !== undefined && !Number.isFinite(Number(record.z))) return false;
    return true;
}

export function validateMechanismPayload(payload: unknown): string | null {
    if (!payload || typeof payload !== "object") return "missing_payload";
    const record = payload as Record<string, unknown>;
    const script = typeof record.script === "string" ? record.script : "";
    const panel = typeof record.panelHtml === "string" ? record.panelHtml : "";
    if (script.length > MAX_MECHANISM_SCRIPT) return "Kode logika mekanisme terlalu panjang.";
    if (panel.length > MAX_MECHANISM_PANEL) return "Kode antarmuka mekanisme terlalu panjang.";
    if (!script.trim() && !panel.trim()) return "Mekanisme ini kosong: logika dan antarmuka minimal harus ditulis salah satunya.";
    if (record.dock !== undefined && record.dock !== null && !MECHANISM_DOCKS.includes(String(record.dock))) {
        return "invalid_dock";
    }
    // Penempatan adalah data murni (koordinat persentase dan beberapa sakelar), pengunduh setelah menerimanya juga akan menjepit batasnya sendiri;
    // di sini hanya menghalangi sesuatu yang «sama sekali bukan data penempatan».
    if (record.layout !== undefined && record.layout !== null && !isPanelLayout(record.layout)) {
        return "invalid_layout";
    }
    // Tidak lagi mewajibkan «jika memasang antarmuka harus mendeklarasikan digambar di mana». Penempatan sudah ditarik masuk ke dalam kode antarmuka (mix.move / mix.size /
    // mix.chrome …), bahan baru sejak awal memang tidak memiliki field layout dan dock; pengunduh setelah menerima memberi nilai awal netral,
    // setelah frame pertama dipindahkan sendiri oleh kode antarmuka. Jika dihalangi lagi di sini, sama saja menghadang cara penulisan baru di depan pintu.
    return null;
}

/** Memvalidasi dan membersihkan referensi slot resep; mengembalikan kode error jika tidak sah */
export function normalizeRecipeParts(
    value: unknown,
    options: { materialKinds: readonly string[]; maxPayload: number },
): { parts: RecipePartRef[] } | { error: string } {
    if (!Array.isArray(value) || value.length === 0) return { error: "missing_parts" };
    if (value.length > MAX_RECIPE_PARTS) return { error: "too_many_parts" };
    const parts: RecipePartRef[] = [];
    // Satu slot bisa menumpuk beberapa item, jadi yang dicatat adalah berapa item yang sudah diterima tiap slot, bukan lagi «apakah slot ini sudah pernah muncul»
    const kindCount = new Map<string, number>();
    for (const item of value) {
        if (!item || typeof item !== "object") return { error: "invalid_part" };
        const record = item as Record<string, unknown>;
        const id = cleanText(record.id, 160);
        const kind = cleanText(record.kind, 20);
        const name = cleanText(record.name, 80);
        const builtin = record.builtin === true;
        if (!id || !name || !options.materialKinds.includes(kind)) return { error: "invalid_part" };
        if (builtin && !id.startsWith("mix_builtin_")) return { error: "invalid_builtin_part" };
        const used = kindCount.get(kind) ?? 0;
        if (SINGLE_PART_KINDS.includes(kind) && used >= 1) return { error: "too_many_parts_in_kind" };
        kindCount.set(kind, used + 1);
        // Kartu karakter dan topeng tidak memasang syarat; sisanya dibangun ulang berdasarkan whitelist, jika tidak sah dianggap tanpa syarat
        const when = SINGLE_PART_KINDS.includes(kind) ? undefined : normalizePartCondition(record.when);
        const base: RecipePartRef = builtin ? { id, kind, name, builtin: true } : { id, kind, name };
        parts.push(when ? { ...base, when } : base);
    }
    if (!kindCount.has("character")) return { error: "Resep tidak memiliki kartu karakter, tidak bisa dibagikan." };
    if (JSON.stringify(parts).length > options.maxPayload) return { error: "Data referensi resep terlalu besar." };
    return { parts };
}
