// lib/mixology/assembler.ts
// Racikan Eksklusif · Perakit: merakit satu racikan (kartu karakter + bahan tiap slot) menjadi prompt.
//
// Satu slot dapat menumpuk beberapa bahan: slot tipe akumulatif (dasar/cita rasa/jenis gelas/bitters) menggabungkan tumpukan ini secara berurutan,
// tiket/tail masing-masing menjadi blok sendiri (dalam satu giliran bisa membawa beberapa status bar/teater mini sekaligus, jika lebih dari satu blok tag pembukanya menyertakan nama),
// slot tipe pilih-satu (kartu karakter/topeng) hanya memakai item pertama. Bahan bersyarat disaring terlebih dahulu oleh pemanggil sebelum diserahkan ke sini.
//
// Urutan perakitan tetap (tidak bisa diubah kreator, menjamin "kombinasi apa pun tidak berantakan"):
//   Kata Pengantar → Dasar → Profil Karakter → Dunia & Alur → Cita Rasa → Jenis Gelas → Kontrak Status Bar → Contoh Dialog
//   → [Riwayat Percakapan] → Bitters (paling dekat dengan generasi, bobot tertinggi)
// Pembukaan dikembalikan terpisah sebagai pesan assistant pertama, tidak masuk ke system prompt.
// Semua teks bahan mendukung makro {{char}} / {{user}}; kolom kosong hilang seutuhnya, tidak menyisakan judul kosong.

import type {
    MixCharacterCard,
    MixEncoreMaterial,
    MixMaterial,
    MixMaterialKind,
    MixPersonaMaterial,
    MixSectionTitleKey,
    MixState,
    MixTextMaterial,
    MixTicketMaterial,
} from "./types";
import { MIX_SECTION_TITLE_DEFAULTS, mixEncoreRenderHtml } from "./types";
import type { MixHookSection } from "./mechanism-protocol";
import { MIX_CARD_NAME_LABEL, isMixCardFreeform, mixCardProfileText, mixCardTextHasNameHeading, mixCardWorldText } from "./card-freeform";

export const MIX_DEFAULT_USER_NAME = "Kamu";

// Tag pembungkus memakai "状态栏" alih-alih istilah kiasan "小票" (tiket) di dalam aplikasi — prompt ditulis untuk dibaca model,
// model tidak tahu apa itu "小票", tetapi langsung paham "状态栏" (status bar).
export const MIX_TICKET_OPEN = "[状态栏]";
export const MIX_TICKET_CLOSE = "[/状态栏]";

/** Tag pembungkus teater mini: saat tail menulis kontrak, konten tambahan AI dimasukkan ke dalam pasangan tag ini */
export const MIX_ENCORE_OPEN = "[小剧场]";
export const MIX_ENCORE_CLOSE = "[/小剧场]";

export type MixAssembleInput = {
    character: MixCharacterCard;
    /**
     * Bahan slot lainnya: tiap slot adalah satu tumpukan (sudah disaring berdasarkan syarat aktif dan diurutkan oleh pemanggil).
     * Slot tipe akumulatif (dasar/cita rasa/jenis gelas/bitters) digabungkan berurutan satu tumpukan penuh, tiket/tail masing-masing menjadi blok sendiri,
     * slot tipe pilih-satu (kartu karakter/topeng) hanya melihat item pertama.
     */
    materials: Partial<Record<MixMaterialKind, MixMaterial[]>>;
    /** Nama pengguna, gunakan default jika kosong */
    userName?: string;
    /** Indeks pembukaan yang dipilih, kembali ke 0 jika di luar batas */
    openingIndex?: number;
    /** Nilai yang sedang diingat, untuk diambil oleh makro {{状态.X}} */
    state?: MixState;
    /** Bagian yang disisipkan oleh hook sebelum mekanisme dituang: disambungkan sesuai `at` setelah bagian terkait, judul bawaan mekanisme */
    sections?: MixHookSection[];
};

export type MixAssembledPrompt = {
    /** System prompt (seluruh konten sebelum riwayat percakapan) */
    system: string;
    /** Bitters: disuntikkan setelah riwayat percakapan dan sebelum generasi giliran ini; string kosong jika tidak ada bahan bitters */
    postHistory: string;
    /** Kalimat pembuka (makro sudah diganti), sebagai pesan assistant pertama; string kosong jika kartu karakter tidak menulis pembukaan */
    opening: string;
    /** Apakah sesi ini membawa tiket (saat runtime menentukan perlu atau tidaknya mencabut blok tiket) */
    hasTicket: boolean;
    /** Apakah tail sesi ini berupa teater mini AI (memiliki kontrak dan kode render) */
    hasEncore: boolean;
};

function escapeForHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * Mengganti {{char}} / {{user}} / {{状态.X}}.
 * escapeHtml: aktifkan saat hasil penggantian akan disisipkan ke HTML (seperti pada kanvas pembuka) —
 * hanya meng-escape nilai-nilai yang digantikan tersebut, tidak menyentuh tag yang ditulis sendiri oleh kreator. Nama ini diisi sendiri oleh pengguna,
 * tetapi nama seperti "<b>" tetap bisa merusak struktur kanvas, sehingga sebelum disisipkan ke HTML wajib di-escape.
 */
export function applyMixMacros(
    text: string,
    charName: string,
    userName: string,
    state?: MixState,
    options?: { escapeHtml?: boolean },
): string {
    const esc = options?.escapeHtml ? escapeForHtml : (v: string) => v;
    const replaced = text
        .replace(/\{\{\s*char\s*\}\}/gi, esc(charName))
        .replace(/\{\{\s*user\s*\}\}/gi, esc(userName));
    // {{状态.好感度}}: mengambil nilai yang dicentang "Ingat" di tiket; jika nilai ini tidak ada, seluruh makro dikosongkan tanpa menyisakan placeholder
    return replaced.replace(/\{\{\s*状态\s*[.．。]\s*([^}]+?)\s*\}\}/g, (_all, name: string) => {
        const value = state?.[String(name).trim()];
        return value === undefined ? "" : esc(String(value));
    });
}

/** Menggabungkan isi satu tumpukan bahan secara berurutan (dipakai oleh slot tipe akumulatif) */
/**
 * Menyusun bahan dalam satu slot menjadi isi satu bagian.
 * Saat hanya menumpuk satu item, isi langsung mengikuti di bawah judul bagian `#` — judul bagian tersebut adalah nama slot itu di antarmuka;
 * saat menumpuk banyak item, tiap item menambah satu tingkat `##`, judul memakai nama bahan itu sendiri (lapisan di bar memang diurutkan berdasarkan nama).
 */
function stackBody(materials: MixMaterial[] | undefined, apply: (text: string) => string): string {
    const items = (materials ?? [])
        .map((m) => ({
            name: m.name?.trim() ?? "",
            text: typeof (m as MixTextMaterial).content === "string" ? (m as MixTextMaterial).content.trim() : "",
        }))
        .filter((item) => item.text);
    if (!items.length) return "";
    if (items.length === 1) return apply(items[0].text);
    return items.map((item, i) => `## ${apply(item.name || `Item ke-${i + 1}`)}\n${apply(item.text)}`).join("\n\n");
}

function sectionBlock(title: string, lines: (string | null)[]): string | null {
    const kept = lines.filter((l): l is string => Boolean(l));
    if (!kept.length) return null;
    return `# ${title}\n${kept.join("\n\n")}`;
}

// Kata pengantar adalah sejenis bahan (kind: "preface", pilih-satu): jika diatur maka pakai isi bahannya, jika tidak diatur maka bagian ini
// tidak ada — aturan yang sama dengan dasar/jenis gelas, sama sekali tidak diselipi default diam-diam (kata pengantar bawaan pabrik ada di urutan pertama kandidat slot,
// cukup pilih saja jika ingin teks default).

// Protokol penanda narasi utama adalah protokol render aplikasi, bawaan dan permanen — diletakkan di awal bagian, disambung setelah konten jenis gelas pengguna,
// tidak hilang meski bahan tidak ada (CSS dekoratif dan render narasi utama sama-sama bergantung pada empat penanda ini).
const PROSE_PROTOCOL = [
    "## Aturan Penanda Narasi Utama (Bawaan Sistem)",
    "Antarmuka merender sesuai aturan ini, wajib dipatuhi:",
    "- Kalimat yang diucapkan dibungkus dengan 「」; isi hati yang tidak diucapkan dibungkus dengan * *.",
    "- Saat berganti latar atau waktu, tandai pada baris tersendiri menggunakan 【】.",
    "- Kata yang perlu ditekankan ulang dapat dibungkus dengan ~ ~.",
    "- Selain empat jenis di atas, jangan gunakan penanda rich text lainnya (jangan pakai heading Markdown, huruf tebal, atau daftar).",
    "- Hanya ketika alur cerita benar-benar perlu menampilkan tata letak seperti tabel, kartu, diagram, atau antarmuka, boleh menulis potongan HTML (termasuk CSS inline) dalam paragraf terpisah yang diawali `<`, antarmuka akan merendernya di tempat; kode atau data dibungkus dengan ```. Jangan gunakan untuk narasi harian.",
].join("\n");

/** Tag pembuka bernama: saat ada banyak blok dalam satu giliran, blok dicocokkan berdasarkan nama ([状态栏:心情卡]) */
export function mixNamedOpen(open: string, name: string): string {
    return `${open.slice(0, -1)}:${name.trim()}]`;
}

/**
 * Bagian kontrak status bar: membungkus `contract` bahan tiket ke dalam instruksi pembungkus tetap.
 * Satu lembar = format lama (pembungkus tanpa nama, prompt sesi lama persis karakter demi karakter);
 * Banyak lembar = satu blok tiap lembar, tag pembuka menyertakan nama tiket, keluarkan berurutan di awal balasan.
 */
function ticketSection(tickets: MixTicketMaterial[], charName: string, userName: string, state: MixState | undefined, title: string): string | null {
    const withContract = tickets.filter((t) => t.contract.trim());
    if (!withContract.length) return null;
    if (withContract.length === 1) {
        return [
            `# ${title}`,
            `Format output: Pada paling awal setiap balasan, baris pertama keluarkan ${MIX_TICKET_OPEN}, lalu isi data aktual giliran ini baris demi baris sesuai ketentuan "Kontrak Output", tutup dengan ${MIX_TICKET_CLOSE} pada satu baris tersendiri, lalu beri satu baris kosong sebelum menulis narasi utama. Jangan lewatkan bagian ini di giliran mana pun.`,
            "## Kontrak Output",
            applyMixMacros(withContract[0].contract.trim(), charName, userName, state),
        ].join("\n");
    }
    const lines = [
        `# ${title}`,
        `Format output: Sesi ini memiliki ${withContract.length} status bar, keluarkan satu per satu secara berurutan di paling awal setiap balasan sesuai urutan di bawah ini, masing-masing menjadi blok terpisah: baris pertama tiap blok keluarkan tag pembuka dengan nama (seperti ${mixNamedOpen(MIX_TICKET_OPEN, withContract[0].name)}), lalu isi data aktual giliran ini baris demi baris sesuai "Kontrak Output" blok tersebut, tutup dengan ${MIX_TICKET_CLOSE} pada satu baris tersendiri. Setelah seluruh blok selesai dikeluarkan, beri satu baris kosong lalu tulis narasi utama. Jangan lewatkan blok mana pun di giliran mana pun.`,
    ];
    for (const ticket of withContract) {
        lines.push(
            `## Kontrak Output dari ${mixNamedOpen(MIX_TICKET_OPEN, ticket.name)}`,
            applyMixMacros(ticket.contract.trim(), charName, userName, state),
        );
    }
    return lines.join("\n");
}

/**
 * Bagian kontrak teater mini: penjelasan format di depan, ketentuan isi di belakang; yang tidak menulis kontrak tidak masuk ke prompt.
 * Satu pertunjukan = format lama; banyak pertunjukan = satu blok tiap pertunjukan, tag pembuka memakai nama.
 * Wajib tampil di tiap giliran — instruksi pembungkus tidak memberi celah "giliran ini sepertinya tidak perlu tampil": redaksi bersyarat membuat model dalam cerita panjang
 * makin sering menelan habis blok paling akhir (preseden lama juga memperkuat efek ini). Jika kreator memang ingin tampil bersyarat,
 * tulis sendiri syaratnya di dalam kontrak, ketentuan kontrak mengungguli kalimat default ini.
 */
function encoreSection(encores: MixEncoreMaterial[], charName: string, userName: string, state: MixState | undefined, title: string): string | null {
    const withContract = encores.filter((e) => e.contract?.trim());
    if (!withContract.length) return null;
    if (withContract.length === 1) {
        return [
            `# ${title}`,
            `Format output: Keluarkan blok ini di paling akhir setiap balasan (setelah narasi utama), bungkus seluruh blok dengan ${MIX_ENCORE_OPEN}...${MIX_ENCORE_CLOSE}, tulis isinya sesuai ketentuan "Kontrak Output". Jangan lewatkan blok ini di giliran mana pun.`,
            "## Kontrak Output",
            applyMixMacros(withContract[0].contract!.trim(), charName, userName, state),
        ].join("\n");
    }
    const lines = [
        `# ${title}`,
        `Format output: Sesi ini memiliki ${withContract.length} teater mini, keluarkan seluruhnya sesuai urutan di bawah ini di paling akhir setiap balasan (setelah narasi utama), masing-masing menjadi blok terpisah: awali tiap blok dengan tag pembuka bernama (seperti ${mixNamedOpen(MIX_ENCORE_OPEN, withContract[0].name)}) dan tutup dengan ${MIX_ENCORE_CLOSE}. Jangan lewatkan blok mana pun di giliran mana pun.`,
    ];
    for (const encore of withContract) {
        lines.push(
            `## Kontrak Output dari ${mixNamedOpen(MIX_ENCORE_OPEN, encore.name)}`,
            applyMixMacros(encore.contract!.trim(), charName, userName, state),
        );
    }
    return lines.join("\n");
}

function exampleSection(card: MixCharacterCard, charName: string, userName: string, title: string): string | null {
    const examples = card.examples?.filter((e) => e.text.trim());
    if (!examples?.length) return null;
    const lines = examples.map((e) =>
        `${e.role === "user" ? userName : charName}: ${applyMixMacros(e.text.trim(), charName, userName)}`,
    );
    return `# ${title}\nBerikut hanya contoh gaya bahasa, bukan alur cerita yang sudah terjadi:\n${lines.join("\n")}`;
}

export function assembleMixPrompt(input: MixAssembleInput): MixAssembledPrompt {
    const card = input.character;
    const charName = card.charName.trim() || card.name.trim() || "Karakter";
    const m = input.materials;
    // Slot tipe pilih-satu: ambil item pertama dalam tumpukan ini
    const firstOf = <T MixMaterial extends>(kind: MixMaterialKind): T | undefined => {
        const found = m[kind]?.find((item) => item.kind === kind);
        return found as T | undefined;
    };
    const persona = firstOf<MixPersonaMaterial>("persona");
    const preface = firstOf<MixTextMaterial>("preface");
    // Nama pengguna: diteruskan secara eksplisit > diisi di bahan topeng > default "Kamu"
    const userName = input.userName?.trim() || persona?.userName?.trim() || MIX_DEFAULT_USER_NAME;
    // Tiket/tail adalah slot paralel multi-blok: semua yang memenuhi syarat aktif, tiap item menjadi blok sendiri
    const tickets = (m.ticket ?? []).filter((item): item is MixTicketMaterial => item.kind === "ticket");
    const encores = (m.encore ?? []).filter((item): item is MixEncoreMaterial => item.kind === "encore");

    const apply = (text: string) => applyMixMacros(text, charName, userName, input.state);
    // Isi dua bagian profil: mode formulir digabung dari tiap kotak menjadi subbagian ##, mode satu-kotak mengambil teks asli penulis (lihat card-freeform)
    const profileText = mixCardProfileText(card);
    const worldText = mixCardWorldText(card);

    // Judul bagian: bahan kata pengantar dapat menimpa seluruh set (agar redaksi judul selaras dengan nada yang ditetapkan kata pengantar),
    // kunci yang dikosongkan/tidak ada memakai judul default; judul juga memproses makro {{char}}/{{user}}.
    const customTitles = preface?.sectionTitles ?? {};
    const sectionTitle = (key: MixSectionTitleKey): string => {
        const raw = customTitles[key];
        const custom = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
        return custom ? apply(custom) : MIX_SECTION_TITLE_DEFAULTS[key];
    };

    // Slot tipe akumulatif: semua item dalam tumpukan ini yang memenuhi syarat digabungkan berurutan
    const baseText = stackBody(m.base, apply);
    const flavorText = stackBody(m.flavor, apply);
    const glassText = stackBody(m.glass, apply);
    const strengthText = stackBody(m.strength, apply);
    // Pemeriksaan: cek format output, menumpuk banyak item digabung berurutan; aturan sama dengan kata pengantar — jika tidak terpasang di slot maka bagian ini tidak ada (item bawaan pabrik opsional)
    const checklistText = stackBody(m.checklist, apply);

    // Penyisipan bagian oleh mekanisme: saat suatu bagian sendiri kosong (topeng tidak terpasang, tidak ada gaya bahasa), konten yang ditempelkan ke bagian itu tetap muncul,
    // posisinya berada di tempat bagian tersebut seharusnya berada. Makro tetap diganti, beberapa mekanisme disambungkan berurutan sesuai urutan eksekusi hook.
    const hung = (key: MixSectionTitleKey): string[] =>
        (input.sections ?? []).filter((item) => item.at === key).map((item) => apply(item.text));
    const withHung = (key: MixSectionTitleKey, own: string | null): string | null => {
        const extra = hung(key);
        if (!extra.length) return own;
        return [own, ...extra].filter((part): part is string => Boolean(part)).join("\n\n");
    };

    const sections: (string | null)[] = [
        // Kata pengantar: ada jika diatur, makro tetap diganti; jika tidak diatur seluruh bagian hilang (sama seperti bagian lain)
        preface?.content.trim() ? apply(preface.content.trim()) : null,
        withHung("base", baseText ? `# ${sectionTitle("base")}\n${baseText}` : null),
        // Profil karakter: pada formulir terpisah tiap kotak menjadi satu ##; pada satu-kotak isi yang ditulis kreator (termasuk subbagian ## miliknya) masuk apa adanya.
        // Nama karakter pada kedua mode disediakan oleh nama kartu — hanya tidak ditambah ulang jika di dalam isi satu-kotak kreator sudah menulis sendiri ## 角色名.
        withHung("character", sectionBlock(sectionTitle("character"), [
            isMixCardFreeform(card) && mixCardTextHasNameHeading(profileText) ? null : `## ${MIX_CARD_NAME_LABEL}\n${charName}`,
            profileText || null,
        ].map((l) => (l ? apply(l) : l)))),
        // Profil pengguna: siapa {{user}}. Disediakan oleh bahan topeng, membantu model menyapa dan memahami lawan bicara
        withHung("persona", persona && persona.content.trim()
            ? [
                // Judul ditulis "Nama", bukan "Nama kamu": "kamu" di dalam prompt merujuk pada model itu sendiri,
                // memakai kata di antarmuka akan membingungkan rujukannya. Judul lainnya seragam dengan antarmuka.
                persona.userName?.trim()
                    ? `# ${sectionTitle("persona")}\n## Nama\n${apply(persona.userName.trim())}`
                    : `# ${sectionTitle("persona")}`,
                `## Persona Pengguna\n${apply(persona.content.trim())}`,
            ].join("\n\n")
            : null),
        // Dunia & alur: sama seperti di atas. Pada formulir terpisah judul persis sama dengan label kotak di editor (termasuk "对{{user}}的初始认知"),
        // {{user}} di dalamnya akan diseragamkan menjadi nama pengguna
        withHung("world", sectionBlock(sectionTitle("world"), [worldText || null].map((l) => (l ? apply(l) : l)))),
        withHung("flavor", flavorText ? `# ${sectionTitle("flavor")}\n${flavorText}` : null),
        // Protokol bawaan di depan, ketentuan output narasi utama yang ditulis kreator menyambung di belakang, masing-masing menjadi satu item ##
        withHung("glass", `# ${sectionTitle("glass")}\n${PROSE_PROTOCOL}${glassText ? `\n\n## ${sectionTitle("glass")}\n${glassText}` : ""}`),
        withHung("ticket", ticketSection(tickets, charName, userName, input.state, sectionTitle("ticket"))),
        withHung("encore", encoreSection(encores, charName, userName, input.state, sectionTitle("encore"))),
        withHung("examples", exampleSection(card, charName, userName, sectionTitle("examples"))),
        // Cek format output: hanya berasal dari bahan "Pemeriksaan", tidak ada cadangan tersembunyi
        withHung("checklist", checklistText ? `# ${sectionTitle("checklist")}\n${checklistText}` : null),
    ];

    const openings = card.openings.filter((o) => o.trim());
    const idx = input.openingIndex ?? 0;
    const opening = openings.length
        ? apply(openings[idx >= 0 && idx < openings.length ? idx : 0].trim())
        : "";

    return {
        system: sections.filter((s): s is string => Boolean(s)).join("\n\n"),
        postHistory: strengthText
            ? `【Persyaratan Prioritas Tertinggi】\n${strengthText}`
            : "",
        opening,
        hasTicket: tickets.some((t) => t.contract.trim() && t.renderHtml.trim()),
        hasEncore: encores.some((e) => e.contract?.trim() && mixEncoreRenderHtml(e).trim()),
    };
}
