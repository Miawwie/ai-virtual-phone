// lib/mixology/audio-player.ts
// Racikan Eksklusif · Pemutaran audio di sisi host.
//
// Antarmuka mekanisme berjalan di dalam iframe sandbox, tetapi tombol dialog digambar oleh host: klik pemain jatuh pada dokumen host,
// iframe tidak mendapat gestur ini, sehingga iOS Safari akan memblokir audio.play() setelahnya. Oleh karena itu pemutaran dilakukan oleh host —
// saat diklik, buka kunci (prime) elemen <audio> milik host terlebih dahulu di dalam gestur, setelah mekanisme selesai menyintesis audio dan mengirimkannya ke atas (mix.play),
// host memutarnya menggunakan elemen yang sudah terbuka kuncinya ini. Pada waktu yang sama hanya memutar satu audio, jika diputar lagi akan menghentikan audio sebelumnya terlebih dahulu.

type PlayHooks = { onStart?: () => void; onEnd?: () => void; onError?: (message: string) => void };

let shared: HTMLAudioElement | null = null;
let unlocked = false;
let currentUrl = "";
let currentHooks: PlayHooks | null = null;

function element(): HTMLAudioElement {
    if (!shared) {
        shared = new Audio();
        shared.preload = "auto";
        shared.setAttribute("playsinline", "true");
    }
    return shared;
}

/** Satu wav senyap yang sangat singkat: untuk membuka kunci */
function silentWavUrl(): string {
    const header = new Uint8Array([
        0x52, 0x49, 0x46, 0x46, 0x2c, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20,
        0x10, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x44, 0xac, 0x00, 0x00, 0x88, 0x58, 0x01, 0x00,
        0x02, 0x00, 0x10, 0x00, 0x64, 0x61, 0x74, 0x61, 0x08, 0x00, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    return URL.createObjectURL(new Blob([header], { type: "audio/wav" }));
}

/** Dipanggil di dalam gestur pengguna: membuka kunci elemen pemutar milik host. Aman jika dipanggil berulang */
export function primeMixAudio(): void {
    if (typeof window === "undefined" || unlocked) return;
    const audio = element();
    // Jangan ganggu jika sedang memutar sesuatu: jika sedang diputar, berarti sudah terbuka kuncinya sejak lama
    if (!audio.paused && currentUrl) { unlocked = true; return; }
    const url = silentWavUrl();
    audio.muted = true;
    audio.src = url;
    const done = () => {
        try { audio.pause(); audio.currentTime = 0; } catch { /* ignore */ }
        audio.muted = false;
        URL.revokeObjectURL(url);
        unlocked = true;
    };
    audio.play().then(done, () => { audio.muted = false; URL.revokeObjectURL(url); });
}

function finish(kind: "end" | "error", message?: string): void {
    const hooks = currentHooks;
    currentHooks = null;
    if (currentUrl) { URL.revokeObjectURL(currentUrl); currentUrl = ""; }
    if (kind === "end") hooks?.onEnd?.();
    else hooks?.onError?.(message ?? "Pemutaran gagal");
}

/** Menghentikan audio yang sedang diputar (tidak melakukan apa-apa jika tidak sedang memutar) */
export function stopMixAudio(): void {
    const audio = shared;
    if (!audio || !currentUrl) return;
    try { audio.pause(); } catch { /* ignore */ }
    audio.onended = null;
    audio.onerror = null;
    finish("end");
}

/** Memutar satu audio (Blob). Akan menghentikan audio sebelumnya terlebih dahulu; onStart dipanggil saat suara benar-benar mulai keluar */
export function playMixAudio(blob: Blob, hooks: PlayHooks): void {
    stopMixAudio();
    const audio = element();
    const url = URL.createObjectURL(blob);
    currentUrl = url;
    currentHooks = hooks;
    audio.muted = false;
    audio.src = url;
    audio.onended = () => { if (currentUrl === url) finish("end"); };
    audio.onerror = () => { if (currentUrl === url) finish("error", "Audio tidak dapat didekode atau diputar"); };
    audio.play().then(
        () => { if (currentUrl === url) hooks.onStart?.(); },
        (err: unknown) => {
            if (currentUrl !== url) return;
            const name = err instanceof Error ? err.name : "";
            finish("error", name === "NotAllowedError" ? "Pemutaran diblokir browser, coba klik sekali lagi" : "Pemutaran gagal");
        },
    );
}
