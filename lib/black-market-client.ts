import type { BlackMarketRenderRule, BlackMarketTheaterTemplate } from "./black-market-types";

const BUILTIN_AUTHOR_ID = "black_market_operator";
const BUILTIN_AUTHOR_NAME = "OPERATOR_03";
const BUILTIN_CREATED_AT = "2026-05-15T00:00:00.000Z";

// Setiap teater memiliki "bentuk" per giliran tersendiri: rangkaian aturan render +
// kulit CSS + kontrak output yang berbeda, agar tidak terasa seperti pewarnaan ulang dari satu templat saja.
// Di seluruh teater, konvensinya adalah: aturan inline terlebih dahulu, lalu blok satu baris
// (tertutup pembatas), dan blok bergaya prosa yang serakah di bagian akhir, sedangkan
// kontrak mengunci urutan output tetap agar blok serakah tidak saling menelan.

const RULE_ACT: BlackMarketRenderRule = {
  id: "act", name: "Aksi", pattern: "\\*([^*\\n]+)\\*", flags: "g",
  className: "bm-act", template: "<span class=\"bm-act\">$1</span>",
};
const RULE_LINE: BlackMarketRenderRule = {
  id: "line", name: "Dialog", pattern: "「([^」\\n]+)」", flags: "g",
  className: "bm-line", template: "<span class=\"bm-line\">「$1」</span>",
};

/** Panduan kanvas layar penuh opsional. Dibuat bebas per teater agar AI berimprovisasi
 *  membuat kanvas yang berbeda setiap kali alih-alih menyalin satu kerangka saja. */
function optionalCanvasNote(idea: string): string {
  return [
    "",
    "【Opsional · Kanvas Layar Penuh】Hanya ketika {{char}} menunjukkan emosi kuat / di ambang hilang kendali / jelas berucap tidak sesuai hati, tambahkan satu blok kode ```html setelah seluruh blok teks sebagai kanvas layar penuh; untuk alur biasa jangan keluarkan, dan jangan juga keluarkan blok kode kosong.",
    "Kanvas adalah iframe independen, boleh membawa <style>/<script> sendiri, tinggi dibatasi maksimal 320px, tanpa bergantung pada sumber daya eksternal; jika ingin membuat pemain memilih, beri elemen atribut data-action=\"satu kalimat tindakan pemain\" (saat diklik akan diisikan kembali sebagai tindakan pemain). Di dalam kode jangan gunakan tanda kutip ganda bahasa Inggris dan garis miring terbalik.",
    "Arah kanvas yang cocok untuk arsip ini (bebas berkreasi, bisa berbeda tiap kali, jangan menjiplak mentah-mentah templat): " + idea,
  ].join("\n");
}

// ── Serum Kebenaran: Pembacaan Lie Detector + Kata Hati yang Keceplosan ──
const RULES_VERITAS: BlackMarketRenderRule[] = [
  RULE_ACT,
  RULE_LINE,
  {
    id: "blurt-inline", name: "Tak Tertahan", pattern: "〔([^〕]+)〕", flags: "g",
    className: "bm-blurt", template: "<span class=\"bm-blurt\">$1</span>",
  },
  {
    id: "poly", name: "Pembacaan Lie Detector", pattern: "【测谎\\|([^|【】]*)\\|([^|【】]*)】", flags: "g",
    className: "bm-poly",
    template: "<div class=\"bm-poly\"><div class=\"bm-poly-top\"><span class=\"bm-poly-q\">$1</span><span class=\"bm-poly-v\">$2</span></div><div class=\"bm-poly-wave\"><i></i></div></div>",
  },
  {
    id: "prose", name: "Narasi Utama", pattern: "【正文】\\s*([\\s\\S]*?)(?=\\n【|$)", flags: "g",
    className: "bm-prose", template: "<div class=\"bm-prose\">$1</div>",
  },
  {
    id: "blurt-box", name: "Kebenaran", pattern: "【真话】\\s*([\\s\\S]*?)(?=\\n【|$)", flags: "g",
    className: "bm-blurt-box",
    template: "<div class=\"bm-blurt-box\"><span class=\"bm-blurt-tag\">Keceplosan</span>$1</div>",
  },
];
const CSS_VERITAS = [
  ".bm-prose{margin:10px 0;padding:4px 2px 4px 14px;border-left:2px solid rgba(101,240,164,.22);color:#d7e4df;font-size:calc(14px*var(--app-text-scale,1));line-height:1.95;white-space:pre-line;}",
  ".bm-act{color:#7e9a8c;font-style:italic;}",
  ".bm-line{color:#9ef0c4;font-weight:600;}",
  ".bm-blurt{color:#eafff3;font-weight:700;background:rgba(101,240,164,.16);padding:0 4px;border-radius:3px;}",
  ".bm-poly{margin:12px 0;padding:12px 14px;border:1px solid rgba(101,240,164,.2);border-radius:12px;background:linear-gradient(180deg,#0c1714,#08110d);}",
  ".bm-poly-top{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;}",
  ".bm-poly-q{font-size:calc(12.5px*var(--app-text-scale,1));color:#cfe0d6;}",
  ".bm-poly-v{flex:0 0 auto;font-size:calc(12px*var(--app-text-scale,1));font-weight:700;color:#65f0a4;white-space:nowrap;}",
  ".bm-poly-wave{position:relative;height:26px;border-radius:6px;overflow:hidden;background:repeating-linear-gradient(90deg,rgba(101,240,164,.08) 0 1px,transparent 1px 14px),#06100c;}",
  ".bm-poly-wave i{position:absolute;top:50%;left:0;right:0;height:2px;background:linear-gradient(90deg,transparent,#65f0a4,transparent);box-shadow:0 0 10px #65f0a4;animation:bm-poly-scan 2.4s linear infinite;}",
  "@keyframes bm-poly-scan{0%{transform:translateY(-7px) scaleY(1)}25%{transform:translateY(6px) scaleY(2.6)}50%{transform:translateY(-5px) scaleY(1.4)}75%{transform:translateY(8px) scaleY(3)}100%{transform:translateY(-7px) scaleY(1)}}",
  ".bm-blurt-box{position:relative;margin:12px 0;padding:14px;border:1px solid rgba(101,240,164,.32);border-radius:12px;background:rgba(101,240,164,.07);color:#eafff3;font-size:calc(13.5px*var(--app-text-scale,1));line-height:1.8;font-weight:600;box-shadow:inset 0 0 24px rgba(101,240,164,.12);}",
  ".bm-blurt-tag{display:inline-block;margin-right:8px;padding:1px 8px;border-radius:999px;background:#65f0a4;color:#06100c;font-size:calc(10px*var(--app-text-scale,1));font-weight:800;letter-spacing:.05em;vertical-align:middle;}",
].join("\n");
const CONTRACT_VERITAS = [
  "Setiap giliran wajib keluar sesuai 【Urutan Tetap】, bagian awal berupa teks biasa (dirender oleh regex + CSS), dan bagian terakhir opsional:",
  "",
  "① Pembacaan Lie Detector (wajib ada, satu baris): 【测谎|pertanyaan inti yang didesak atau dipicu di giliran ini|pembacaan】",
  "  · Pembacaan = persentase kejujuran + satu kata gejala fisik, contoh: 94% · tenggorokan tercekat. Akan dirender menjadi mesin lie detector yang bergetar.",
  "  · Contoh: 【测谎|siapa yang sebenarnya ingin kamu temui malam ini|94% · tenggorokan tercekat】",
  "",
  "② Narasi Utama (wajib ada): 【正文】 di baris baru, melanjutkan kalimat terakhir pemain, mendorong alur «interogasi efek serum» selangkah ke depan.",
  "  · Orang kedua «kamu», minimal 600 karakter, 2-4 paragraf. Aksi memakai *tanda bintang*, dialog memakai «tanda kutip siku».",
  "  · Sepenggal kata yang paling ingin disembunyikan namun gagal ditahan ditandai dengan 〔tanda kurung siku tumpul〕 (akan disorot). Biarkan tafsir reaksi menggantung, jangan menyimpulkan sifatnya untuknya.",
  "",
  "③ Kebenaran (wajib ada): 【真话】 di baris baru, tulis satu kalimat kejujuran utuh yang di luar kendali dan keceplosan di giliran ini (akan dirender menjadi kartu yang mencolok). Harus kejujuran tulus, bukan sekadar basa-basi.",
  optionalCanvasNote("Sebuah mesin lie detector — garis gelombang yang bergetar dipadukan dengan pembacaan kejujuran, saat momen kuat gelombang melonjak liar bahkan melampaui batas."),
].join("\n");

// ── Kaset Rekaman Mimpi: Bingkai Seluloid Film + Simbolisme Mimpi + Narasi Layar Lebar ──
const RULES_OPHIRA: BlackMarketRenderRule[] = [
  RULE_ACT,
  RULE_LINE,
  {
    id: "film", name: "Bingkai Film", pattern: "【胶片\\|([^|【】]*)\\|([^|【】]*)\\|([^|【】]*)】", flags: "g",
    className: "bm-film",
    template: "<div class=\"bm-film\"><div class=\"bm-film-cell\">$1</div><div class=\"bm-film-cell\">$2</div><div class=\"bm-film-cell\">$3</div></div>",
  },
  {
    id: "sym", name: "Simbolisme Mimpi", pattern: "【象征\\|([^|【】]*)\\|([^|【】]*)】", flags: "g",
    className: "bm-sym",
    template: "<span class=\"bm-sym\"><span class=\"bm-sym-i\">$1</span><span class=\"bm-sym-arrow\">→</span><span class=\"bm-sym-m\">$2</span></span>",
  },
  {
    id: "prose", name: "Narasi Mimpi", pattern: "【正文】\\s*([\\s\\S]*?)(?=\\n【|$)", flags: "g",
    className: "bm-dream-prose", template: "<div class=\"bm-dream-prose\">$1</div>",
  },
];
const CSS_OPHIRA = [
  ".bm-dream-prose{margin:10px 0;padding:10px 14px;border-left:2px solid rgba(244,168,212,.22);color:#ece4f2;font-size:calc(14px*var(--app-text-scale,1));line-height:1.95;white-space:pre-line;font-style:italic;}",
  ".bm-act{color:#b48ac4;font-style:normal;}",
  ".bm-line{color:#f0a8d4;font-weight:600;font-style:normal;}",
  ".bm-film{display:flex;gap:6px;margin:12px 0;padding:8px 6px;border-radius:8px;background:#0a0710;border-top:3px dotted rgba(244,168,212,.4);border-bottom:3px dotted rgba(244,168,212,.4);}",
  ".bm-film-cell{flex:1;min-width:0;padding:16px 8px;border-radius:4px;background:radial-gradient(ellipse at 50% 30%,rgba(244,168,212,.14),transparent 70%),#14101c;border:1px solid rgba(244,168,212,.16);text-align:center;font-size:calc(11.5px*var(--app-text-scale,1));color:#e4d8ec;line-height:1.45;}",
  ".bm-sym{display:inline-flex;align-items:center;gap:6px;margin:6px 6px 2px 0;padding:5px 11px;border-radius:999px;background:rgba(240,168,212,.1);border:1px solid rgba(240,168,212,.24);font-size:calc(11.5px*var(--app-text-scale,1));}",
  ".bm-sym-i{color:#f0a8d4;font-weight:700;}",
  ".bm-sym-arrow{color:#8a5f92;}",
  ".bm-sym-m{color:#c8a8d4;}",
].join("\n");
const CONTRACT_OPHIRA = [
  "Setiap giliran wajib keluar sesuai 【Urutan Tetap】:",
  "",
  "① Bingkai Film (wajib ada, satu baris): 【胶片|bingkai satu|bingkai dua|bingkai tiga】 Tiga adegan kunci mimpi, masing-masing 4-10 karakter, akan dirender menjadi satu strip film sinema.",
  "  · Contoh: 【胶片|lorong yang kosong|telepon tak terangkat|sosok membelakangimu】",
  "",
  "② Simbolisme (wajib ada, 1-2 buah, masing-masing satu baris): 【象征|citra di dalam mimpi|makna tersiratnya】 Menunjukkan simbol mimpi giliran ini, tetapi jangan membeberkan pengakuannya secara gamblang atas nama {{char}}.",
  "  · Contoh: 【象征|pintu yang tak bisa ditutup itu|ia takut kamu pergi sewaktu-waktu】",
  "",
  "③ Narasi Utama (wajib ada): 【正文】 di baris baru, separuh berupa narasi mimpi (samar, simbolis, bernuansa layar lebar), dan separuh lagi reaksi nyata {{char}} saat menatap proyeksi tersebut.",
  "  · Orang kedua «kamu», minimal 600 karakter, 2-4 paragraf. Aksi memakai *tanda bintang*, dialog memakai «tanda kutip siku». Mimpi tidak harus logis, tetapi harus punya visual.",
  optionalCanvasNote("Satu gulungan pita film mimpi yang sedang diputar / berkas cahaya proyeksi yang mengalir — dapat diklik pada bingkai tertentu untuk «memperjelasnya»."),
].join("\n");

// ── Telepati: Bar Sinyal + Dialog Permukaan + Pikiran Terpendam dengan Noise Glitch ──
const RULES_NEURO: BlackMarketRenderRule[] = [
  RULE_ACT,
  RULE_LINE,
  {
    id: "signal", name: "Sinyal", pattern: "【信号\\|([^|【】]*)\\|([^|【】]*)】", flags: "g",
    className: "bm-signal",
    template: "<div class=\"bm-signal\"><span class=\"bm-signal-k\">$1</span><span class=\"bm-signal-bars\"><i></i><i></i><i></i><i></i><i></i></span><span class=\"bm-signal-v\">$2</span></div>",
  },
  {
    id: "prose", name: "Narasi Utama", pattern: "【正文】\\s*([\\s\\S]*?)(?=\\n【|$)", flags: "g",
    className: "bm-prose", template: "<div class=\"bm-prose\">$1</div>",
  },
  {
    id: "inner", name: "Terpendam", pattern: "【内层】\\s*([\\s\\S]*?)(?=\\n【|$)", flags: "g",
    className: "bm-inner", template: "<div class=\"bm-inner\">$1</div>",
  },
];
const CSS_NEURO = [
  ".bm-prose{margin:10px 0;padding:4px 2px 4px 14px;border-left:2px solid rgba(110,231,249,.22);color:#dbe7ef;font-size:calc(14px*var(--app-text-scale,1));line-height:1.95;white-space:pre-line;}",
  ".bm-act{color:#7a9aa8;font-style:italic;}",
  ".bm-line{color:#a8d8ff;font-weight:600;}",
  ".bm-signal{display:flex;align-items:center;gap:10px;margin:12px 0;padding:9px 13px;border:1px solid rgba(110,231,249,.2);border-radius:12px;background:#0a141a;}",
  ".bm-signal-k{font-size:calc(10px*var(--app-text-scale,1));letter-spacing:.12em;text-transform:uppercase;color:#8aa0b0;}",
  ".bm-signal-bars{display:inline-flex;align-items:flex-end;gap:3px;height:16px;}",
  ".bm-signal-bars i{width:4px;background:#6ee7f9;border-radius:1px;box-shadow:0 0 8px rgba(110,231,249,.5);animation:bm-eq 1.1s ease-in-out infinite;}",
  ".bm-signal-bars i:nth-child(1){height:40%;animation-delay:0s}",
  ".bm-signal-bars i:nth-child(2){height:70%;animation-delay:.15s}",
  ".bm-signal-bars i:nth-child(3){height:100%;animation-delay:.3s}",
  ".bm-signal-bars i:nth-child(4){height:60%;animation-delay:.45s}",
  ".bm-signal-bars i:nth-child(5){height:85%;animation-delay:.6s}",
  "@keyframes bm-eq{0%,100%{transform:scaleY(.5)}50%{transform:scaleY(1)}}",
  ".bm-signal-v{margin-left:auto;font-size:calc(12px*var(--app-text-scale,1));font-weight:700;color:#6ee7f9;}",
  ".bm-inner{position:relative;margin:14px 0 12px;padding:13px 14px;border:1px dashed rgba(110,231,249,.34);border-radius:12px;background:#06101a;color:#cdebf5;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:calc(12.5px*var(--app-text-scale,1));line-height:1.85;white-space:pre-line;text-shadow:1.2px 0 rgba(255,0,80,.45),-1.2px 0 rgba(0,200,255,.45);}",
  ".bm-inner::before{content:\"Terpendam\";position:absolute;top:-9px;left:12px;padding:1px 8px;background:#06101a;color:#6ee7f9;font-size:calc(9px*var(--app-text-scale,1));letter-spacing:.18em;}",
  ".bm-inner::after{content:\"\";position:absolute;inset:0;pointer-events:none;border-radius:12px;background:repeating-linear-gradient(0deg,rgba(110,231,249,.05) 0 1px,transparent 1px 3px);}",
].join("\n");
const CONTRACT_NEURO = [
  "Setiap giliran wajib keluar sesuai 【Urutan Tetap】:",
  "",
  "① Sinyal (wajib ada, satu baris): 【信号|kata tingkat kekuatan sinyal telepati|status pertahanan mental {{char}}】 Akan dirender menjadi bar sinyal.",
  "  · Contoh: 【信号|Jelas|Pertahanan Jebol】 atau 【信号|Putus-Nyambung|Mulai Memasang Pertahanan】",
  "",
  "② Narasi Utama (wajib ada): 【正文】 di baris baru, tulis kata-kata yang diucapkan {{char}} beserta reaksi lahiriahnya, mendorong tarik-ulur «telepati vs pertahanan diri» selangkah ke depan.",
  "  · Orang kedua «kamu», minimal 600 karakter, 2-4 paragraf. Dialog memakai «tanda kutip siku», aksi memakai *tanda bintang*.",
  "",
  "③ Terpendam (wajib ada): 【内层】 di baris baru, tulis 2-4 kalimat yang benar-benar melintas di benak {{char}} pada giliran ini dan pantang diucapkan (akan dirender menjadi blok noise glitch). Harus berupa subteks/kekhawatiran/hasrat baru, bukan menyalin ulang dialog.",
  optionalCanvasNote("Dinding noise pikiran di tepi bidang pandang — bayangan ganda merah-biru yang bergeser, garis pemindaian, saat momen kuat noise melonjak memenuhi layar."),
].join("\n");

function makeTemplate(input: Omit<BlackMarketTheaterTemplate, "authorId" | "authorName" | "source" | "version" | "allowExternalControl" | "purchaseCount" | "rating" | "createdAt" | "updatedAt">): BlackMarketTheaterTemplate {
  return {
    ...input,
    authorId: BUILTIN_AUTHOR_ID,
    authorName: BUILTIN_AUTHOR_NAME,
    source: "builtin",
    version: 2,
    allowExternalControl: false,
    purchaseCount: 0,
    rating: 4.9,
    createdAt: BUILTIN_CREATED_AT,
    updatedAt: BUILTIN_CREATED_AT,
  };
}

// ───────────────────────── Opening canvases ─────────────────────────
// Masing-masing adalah dokumen HTML mandiri. Aplikasi menyuntikkan jembatan Theater dan
// resize observer sebelum </body>, sehingga kita hanya memanggil Theater.* dan mengandalkannya.

const OPENING_VERITAS = String.raw`<!doctype html><html lang="id"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link href="[https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@300;400;600&family=Cinzel:wght@500&display=swap](https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@300;400;600&family=Cinzel:wght@500&display=swap)" rel="stylesheet">
<style>
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}
body{background:#050807;color:#d7e4df;font-family:"Noto Serif SC",serif;min-height:100vh;overflow-x:hidden;background-image:radial-gradient(ellipse at 50% 0%,#0c1a12 0%,transparent 55%),radial-gradient(ellipse at 80% 100%,#0a140e 0%,transparent 55%);padding-bottom:26px}
.wrap{max-width:600px;margin:0 auto;position:relative}
.scan{position:absolute;inset:0;pointer-events:none;z-index:1;background:repeating-linear-gradient(180deg,rgba(101,240,164,.05),rgba(101,240,164,.05) 1px,transparent 1px,transparent 4px);opacity:.5}
.head{text-align:center;padding:40px 22px 14px;position:relative;z-index:3}
.kick{font-family:"Cinzel",serif;font-size:.6rem;letter-spacing:.46em;color:#3f6b51;text-transform:uppercase;opacity:0;animation:rise 1s .2s both}
.name{font-weight:300;font-size:2.4rem;letter-spacing:.2em;color:#65f0a4;text-indent:.2em;text-shadow:0 0 30px rgba(101,240,164,.45);margin-top:12px;opacity:0;animation:rise 1.1s .45s both,flick 7s 2s infinite}
.latin{font-size:.82rem;font-style:italic;letter-spacing:.05em;color:#7a9a8a;margin-top:9px;opacity:0;animation:rise 1s .8s both}
.rule{width:0;height:1px;margin:18px auto 0;background:linear-gradient(90deg,transparent,#3f9a6a,transparent);animation:wide 1.3s 1s both}
@keyframes rise{from{opacity:0;transform:translateY(16px);filter:blur(5px)}to{opacity:1;transform:none;filter:none}}
@keyframes wide{to{width:210px}}
@keyframes flick{0%,96%,100%{opacity:1}97%{opacity:.5}98%{opacity:.9}}
.tray{display:flex;justify-content:center;padding:14px 0 26px;position:relative;z-index:3}
.vial{width:120px;height:300px;border-radius:18px;background:linear-gradient(150deg,#0e1714,#070b09);border:1px solid #1d3328;padding:14px;position:relative;cursor:pointer;box-shadow:0 28px 56px -22px rgba(0,0,0,.9),inset 0 0 30px rgba(101,240,164,.05);transition:transform .4s}
.vial:active{transform:scale(.99)}
.tube{width:46px;height:100%;margin:0 auto;border-radius:24px;border:1px solid #214d38;position:relative;overflow:hidden;background:rgba(0,0,0,.4)}
.liq{position:absolute;left:0;right:0;bottom:0;height:62%;background:linear-gradient(180deg,rgba(101,240,164,.55),rgba(38,160,104,.85));box-shadow:0 0 24px rgba(101,240,164,.5);animation:slosh 4s ease-in-out infinite}
@keyframes slosh{0%,100%{height:60%}50%{height:66%}}
.gas{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.gas i{position:absolute;bottom:60%;width:10px;height:10px;border-radius:50%;background:radial-gradient(circle,rgba(101,240,164,.5),transparent 70%);animation:up linear infinite}
@keyframes up{to{transform:translateY(-220px) scale(2.4);opacity:0}}
.read{position:absolute;top:14px;right:-4px;transform:translateX(100%);width:118px;text-align:left;font-family:"Cinzel",serif}
.read div{font-size:.52rem;letter-spacing:.1em;color:#5a8a70;margin-bottom:8px;opacity:0;animation:rise .7s both}
.read div:nth-child(1){animation-delay:1.4s}.read div:nth-child(2){animation-delay:1.7s}.read div:nth-child(3){animation-delay:2s}
.read b{display:block;font-family:"Noto Serif SC";font-size:.86rem;color:#65f0a4;font-weight:600;margin-top:2px}
.hint{text-align:center;font-size:.6rem;letter-spacing:.2em;color:#4a7a60;animation:pulse 2s infinite;position:relative;z-index:3;margin-top:-6px}
@keyframes pulse{0%,100%{opacity:.4}50%{opacity:.95}}
.scroll{max-height:0;overflow:hidden;opacity:0;transition:max-height 1.1s cubic-bezier(.19,1,.22,1),opacity .9s .2s;padding:0 22px;position:relative;z-index:3}
.scroll.show{max-height:1200px;opacity:1}
.card{border:1px solid #1d3328;border-radius:10px;padding:22px 20px;background:linear-gradient(135deg,rgba(20,40,28,.4),rgba(8,14,10,.5)),#0a120e;box-shadow:0 24px 60px -28px rgba(0,0,0,.9)}
.ch{font-family:"Cinzel",serif;font-size:.56rem;letter-spacing:.34em;color:#3f6b51;text-transform:uppercase;text-align:center}
.ct{font-size:1.16rem;letter-spacing:.1em;color:#65f0a4;text-align:center;margin:7px 0 16px}
.lead{font-style:italic;font-size:.95rem;line-height:1.6;color:#9fc4b0;text-align:center;padding-bottom:16px;border-bottom:1px solid #15291f;margin-bottom:16px}
.p{font-size:.9rem;line-height:1.9;color:#cfe0d6;margin-bottom:13px;text-align:justify}
.p .em{color:#65f0a4;font-weight:600}
.note{font-size:.76rem;line-height:1.7;color:#7a9a8a;border:1px dashed #214d38;border-radius:8px;padding:11px 13px;margin-top:16px;background:rgba(0,0,0,.2)}
.enter{display:block;width:100%;margin-top:16px;padding:14px;cursor:pointer;background:linear-gradient(180deg,rgba(101,240,164,.18),rgba(101,240,164,.06));border:1px solid #3f9a6a;border-radius:8px;color:#65f0a4;font-family:"Cinzel",serif;font-size:.78rem;letter-spacing:.26em;text-transform:uppercase;transition:.3s}
.enter:hover{background:linear-gradient(180deg,rgba(101,240,164,.3),rgba(101,240,164,.12));box-shadow:0 0 28px rgba(101,240,164,.25)}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style></head><body><div class="wrap">
<div class="scan"></div>
<div class="head">
  <div class="kick">Black Market · Sealed File X7-002</div>
  <div class="name">SERUM KEBENARAN</div>
  <div class="latin">it loosens the tongue before the mind can object</div>
  <div class="rule"></div>
</div>
<div class="tray">
  <div class="vial" id="vial" onclick="arm()">
    <div class="tube"><div class="liq"></div></div>
    <div class="gas" id="gas"></div>
    <div class="read">
      <div>AGENT<b>VERITAS_SERUM</b></div>
      <div>STATE<b id="st">TERSEGEL</b></div>
      <div>RISK<b>FILTER BAHASA LUMPuh</b></div>
    </div>
  </div>
</div>
<div class="hint" id="hint">Sentuh ampul, buka segel lilinnya</div>
<div class="scroll" id="scroll"><div class="card">
  <div class="ch">Chapter Zero</div>
  <div class="ct">Detik Tak Sengaja Terpicu</div>
  <p class="lead">Nosel bermutu rendah melekuk pelan di telapak tanganmu.<br>Kepulan hijau pucat menyebar di antara kamu dan {{char}}.</p>
  <p class="p">Ampul ini baru saja meluncur keluar dari slot ejeksi saat kamu berpapasan dengan {{char}} di mulut gang gelap. Ia mengernyitkan dahi mendekat untuk menginterogasi, tanganmu sedikit gemetar, nosel tertekan tanpa sengaja—gas menyebar tanpa suara. Saat kamu tersadar, {{char}} sudah terlanjur menghirup seteguk.</p>
  <p class="p">Petunjuk pemakaian hanya menyisakan satu baris: <span class="em">pengguna tidak bisa berbohong, maupun sempat menyaring pikiran</span>. Saat ini kesadaran {{char}} masih jernih, namun ia menyadari tenggorokannya mulai lepas dari kendali—kalimat berikutnya mungkin takkan sempat ia tahan.</p>
  <p class="note">Bagaimana efek serum bekerja pada {{char}}, apakah ia panik menutupi atau justru nekat melepaskan diri, sepenuhnya bergantung pada karakternya. Kamu tinggal mulai bertanya.</p>
  <button class="enter" onclick="go(this)">BUKA SEGEL ARSIP</button>
</div></div>
</div>
<script>
(function(){var g=document.getElementById('gas');for(var i=0;i<10;i++){var d=document.createElement('i');d.style.left=(8+Math.random()*30)+'px';d.style.animationDuration=(2.4+Math.random()*2.2)+'s';d.style.animationDelay=(Math.random()*3)+'s';g.appendChild(d);}})();
function arm(){var v=document.getElementById('vial');v.style.boxShadow='0 28px 56px -22px rgba(0,0,0,.9),inset 0 0 50px rgba(101,240,164,.22)';document.getElementById('st').textContent='BOCOR';document.getElementById('hint').textContent='Segel lilin terbuka';setTimeout(function(){var s=document.getElementById('scroll');s.classList.add('show');setTimeout(function(){s.scrollIntoView({behavior:'smooth',block:'start'});},340);},260);}
function go(btn){if(window.__bmGo)return;window.__bmGo=true;if(btn){btn.disabled=true;btn.style.opacity=.6;btn.textContent='KISAH DIMULAI';}if(window.Theater&&window.Theater.sendUserAction){window.Theater.sendUserAction('*Aku menghalangi jalannya, menatapnya yang baru saja menghirup gas obat dan raut wajahnya belum pulih* «Jangan pergi dulu—jawab satu pertanyaanku dengan jujur.»');}}
</script></body></html>`;

const OPENING_DREAM = String.raw`<!doctype html><html lang="id"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link href="[https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@300;400;600&family=Cinzel:wght@500&display=swap](https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@300;400;600&family=Cinzel:wght@500&display=swap)" rel="stylesheet">
<style>
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}
body{background:#070510;color:#ece4f2;font-family:"Noto Serif SC",serif;min-height:100vh;overflow-x:hidden;background-image:radial-gradient(ellipse at 50% 0%,#1a0f24 0%,transparent 55%),radial-gradient(ellipse at 20% 100%,#160a1e 0%,transparent 55%);padding-bottom:26px}
.wrap{max-width:600px;margin:0 auto;position:relative}
.grain{position:absolute;inset:0;pointer-events:none;z-index:1;opacity:.5;background:repeating-linear-gradient(0deg,rgba(244,168,212,.04),rgba(244,168,212,.04) 1px,transparent 1px,transparent 3px)}
.head{text-align:center;padding:40px 22px 14px;position:relative;z-index:3}
.kick{font-family:"Cinzel",serif;font-size:.6rem;letter-spacing:.44em;color:#7a4f7a;text-transform:uppercase;opacity:0;animation:rise 1s .2s both}
.name{font-weight:300;font-size:2.4rem;letter-spacing:.2em;color:#f0a8d4;text-indent:.2em;text-shadow:0 0 32px rgba(240,168,212,.5);margin-top:12px;opacity:0;animation:rise 1.1s .45s both}
.latin{font-size:.82rem;font-style:italic;color:#b48ac4;margin-top:9px;opacity:0;animation:rise 1s .8s both}
.rule{width:0;height:1px;margin:18px auto 0;background:linear-gradient(90deg,transparent,#a05fb0,transparent);animation:wide 1.3s 1s both}
@keyframes rise{from{opacity:0;transform:translateY(16px);filter:blur(5px)}to{opacity:1;transform:none;filter:none}}
@keyframes wide{to{width:210px}}
.stage{display:flex;justify-content:center;padding:16px 0 24px;position:relative;z-index:3}
.tape{width:230px;height:148px;border-radius:12px;background:linear-gradient(150deg,#1a1320,#100b16);border:1px solid #34243c;padding:16px;position:relative;cursor:pointer;box-shadow:0 28px 56px -22px rgba(0,0,0,.9);transition:transform .4s}
.tape:active{transform:scale(.99)}
.reels{display:flex;justify-content:space-between;padding:0 14px}
.reel{width:60px;height:60px;border-radius:50%;border:2px solid #4a3352;position:relative;background:radial-gradient(circle,#251a2e 30%,#160f1c);animation:spin 2.4s linear infinite}
.reel:before{content:"";position:absolute;inset:24px;border-radius:50%;border:1px dashed #6a4a72}
@keyframes spin{to{transform:rotate(360deg)}}
.win{position:absolute;left:50%;bottom:14px;transform:translateX(-50%);width:120px;height:30px;border-radius:5px;background:#06040a;border:1px solid #34243c;overflow:hidden}
.win i{position:absolute;top:0;bottom:0;width:36%;background:linear-gradient(90deg,transparent,rgba(240,168,212,.55),transparent);animation:sweep 1.8s linear infinite}
@keyframes sweep{from{left:-40%}to{left:110%}}
.lbl{position:absolute;top:14px;left:16px;font-family:"Cinzel";font-size:.5rem;letter-spacing:.16em;color:#8a5f92}
.hint{text-align:center;font-size:.6rem;letter-spacing:.2em;color:#7a4f7a;animation:pulse 2s infinite;position:relative;z-index:3;margin-top:-4px}
@keyframes pulse{0%,100%{opacity:.4}50%{opacity:.95}}
.proj{max-height:0;overflow:hidden;opacity:0;transition:max-height 1.2s cubic-bezier(.19,1,.22,1),opacity .9s .2s;padding:0 22px;position:relative;z-index:3}
.proj.show{max-height:1200px;opacity:1}
.dream{border:1px solid #34243c;border-radius:10px;padding:22px 20px;background:linear-gradient(135deg,rgba(40,24,48,.45),rgba(12,8,18,.5)),#100b16;box-shadow:0 24px 60px -28px rgba(0,0,0,.9);position:relative;overflow:hidden}
.dream:before{content:"";position:absolute;inset:0;background:radial-gradient(ellipse at 60% 0%,rgba(240,168,212,.12),transparent 60%);pointer-events:none}
.ch{font-family:"Cinzel";font-size:.56rem;letter-spacing:.34em;color:#7a4f7a;text-transform:uppercase;text-align:center}
.ct{font-size:1.16rem;letter-spacing:.1em;color:#f0a8d4;text-align:center;margin:7px 0 16px}
.lead{font-style:italic;font-size:.95rem;line-height:1.6;color:#c8a8d4;text-align:center;padding-bottom:16px;border-bottom:1px solid #281a30;margin-bottom:16px}
.p{font-size:.9rem;line-height:1.9;color:#e4d8ec;margin-bottom:13px;text-align:justify}
.p .em{color:#f0a8d4;font-weight:600}
.sym{display:flex;gap:10px;margin:16px 0 4px}
.sym div{flex:1;border:1px solid #281a30;border-radius:7px;padding:11px 6px;text-align:center;background:rgba(0,0,0,.25)}
.sym .ic{font-size:1.2rem;color:#f0a8d4}
.sym .nm{font-size:.54rem;letter-spacing:.1em;color:#b48ac4;margin-top:5px;text-transform:uppercase}
.note{font-size:.76rem;line-height:1.7;color:#b48ac4;border:1px dashed #4a3352;border-radius:8px;padding:11px 13px;margin-top:16px;background:rgba(0,0,0,.2)}
.enter{display:block;width:100%;margin-top:16px;padding:14px;cursor:pointer;background:linear-gradient(180deg,rgba(240,168,212,.18),rgba(240,168,212,.06));border:1px solid #a05fb0;border-radius:8px;color:#f0a8d4;font-family:"Cinzel";font-size:.78rem;letter-spacing:.26em;text-transform:uppercase;transition:.3s}
.enter:hover{background:linear-gradient(180deg,rgba(240,168,212,.3),rgba(240,168,212,.12));box-shadow:0 0 28px rgba(240,168,212,.25)}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style></head><body><div class="wrap">
<div class="grain"></div>
<div class="head">
  <div class="kick">Black Market · Sealed File M5-021</div>
  <div class="name">KASET REKAMAN MIMPI</div>
  <div class="latin">last night, played back without consent</div>
  <div class="rule"></div>
</div>
<div class="stage">
  <div class="tape" id="tape" onclick="arm()">
    <div class="lbl">OPHIRA · ▶ REW</div>
    <div class="reels"><div class="reel"></div><div class="reel"></div></div>
    <div class="win"><i></i></div>
  </div>
</div>
<div class="hint" id="hint">Sentuh kaset, tekan mundur pita</div>
<div class="proj" id="proj"><div class="dream">
  <div class="ch">Reel One</div>
  <div class="ct">Mimpi yang Terproyeksi di Udara</div>
  <p class="lead">Kaset menggulung mundur dengan sendirinya.<br>Saat layar menyala tanpa suara, hanya gambar yang melayang di antara kalian.</p>
  <p class="p">Cangkangnya sudah memucat, bertempelkan label bertuliskan OPHIRA. Kamu memasukkannya ke terminal, namun ia tidak memutar gambar di layar, melainkan <span class="em">memproyeksikan mimpi {{char}} tadi malam ke udara di antara kamu dan dirinya</span>.</p>
  <p class="p">Mimpi bukanlah fakta, tetapi paling jujur. Pintu, hujan, panggilan telepon yang tak terangkat, bayangan punggung yang terus berulang—{{char}} mencoba mengulurkan tangan untuk menutupi proyeksi, namun menyadari ia sama sekali tidak bisa mematikannya.</p>
  <div class="sym"><div><div class="ic">⌖</div><div class="nm">PINTU</div></div><div><div class="ic">☂</div><div class="nm">HUJAN</div></div><div><div class="ic">☎</div><div class="nm">TAK TERANGKAT</div></div></div>
  <p class="note">Simbolisme dalam mimpi mengarah pada hasrat atau ketakutan {{char}} yang tak terucap. Ia bisa membela diri bahwa mimpi tidak berarti apa-apa, tetapi reaksinya akan mengkhianati seberapa peduli ia.</p>
  <button class="enter" onclick="go(this)">PUTAR KASET INI</button>
</div></div>
</div>
<script>
function arm(){var t=document.getElementById('tape');t.style.boxShadow='0 28px 56px -22px rgba(0,0,0,.9),0 0 40px rgba(240,168,212,.2)';document.getElementById('hint').textContent='Proyeksi siap';setTimeout(function(){var p=document.getElementById('proj');p.classList.add('show');setTimeout(function(){p.scrollIntoView({behavior:'smooth',block:'start'});},340);},260);}
function go(btn){if(window.__bmGo)return;window.__bmGo=true;if(btn){btn.disabled=true;btn.style.opacity=.6;btn.textContent='SEDANG DIPUTAR';}if(window.Theater&&window.Theater.sendUserAction){window.Theater.sendUserAction('*Aku tidak mematikan proyeksi, justru maju sedikit mendekat, memperhatikan mimpi di udara itu perlahan menampakkan wujudnya* «Ini mimpi yang kamu alami semalam? Jangan terburu-buru menyangkal.»');}}
</script></body></html>`;

const OPENING_NEURO = String.raw`<!doctype html><html lang="id"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link href="[https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@300;400;600&family=Cinzel:wght@500&display=swap](https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@300;400;600&family=Cinzel:wght@500&display=swap)" rel="stylesheet">
<style>
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}
body{background:#04070a;color:#dbe7ef;font-family:"Noto Serif SC",serif;min-height:100vh;overflow-x:hidden;background-image:radial-gradient(ellipse at 50% 0%,#0a1620 0%,transparent 55%),radial-gradient(ellipse at 80% 100%,#081119 0%,transparent 55%);padding-bottom:26px}
.wrap{max-width:600px;margin:0 auto;position:relative}
.scan{position:absolute;inset:0;pointer-events:none;z-index:1;opacity:.5;background:repeating-linear-gradient(180deg,rgba(110,231,249,.05),rgba(110,231,249,.05) 1px,transparent 1px,transparent 4px)}
.head{text-align:center;padding:40px 22px 14px;position:relative;z-index:3}
.kick{font-family:"Cinzel",serif;font-size:.6rem;letter-spacing:.44em;color:#3a6a78;text-transform:uppercase;opacity:0;animation:rise 1s .2s both}
.name{font-weight:300;font-size:2.4rem;letter-spacing:.2em;color:#6ee7f9;text-indent:.2em;text-shadow:0 0 30px rgba(110,231,249,.45);margin-top:12px;opacity:0;animation:rise 1.1s .45s both,glitch 5s 2s infinite}
.latin{font-size:.82rem;font-style:italic;color:#7a9aa8;margin-top:9px;opacity:0;animation:rise 1s .8s both}
.rule{width:0;height:1px;margin:18px auto 0;background:linear-gradient(90deg,transparent,#3f8a9a,transparent);animation:wide 1.3s 1s both}
@keyframes rise{from{opacity:0;transform:translateY(16px);filter:blur(5px)}to{opacity:1;transform:none;filter:none}}
@keyframes wide{to{width:210px}}
@keyframes glitch{0%,94%,100%{transform:none;opacity:1}95%{transform:translateX(-2px);opacity:.7}96%{transform:translateX(2px)}97%{transform:none}}
.stage{display:flex;justify-content:center;padding:16px 0 24px;position:relative;z-index:3}
.dev{width:200px;height:210px;border-radius:16px;background:linear-gradient(150deg,#0c151c,#070c11);border:1px solid #1c333d;position:relative;cursor:pointer;overflow:hidden;box-shadow:0 28px 56px -22px rgba(0,0,0,.9);transition:transform .4s}
.dev:active{transform:scale(.99)}
.sil{position:absolute;left:50%;bottom:0;transform:translateX(-50%);width:96px;height:150px;background:radial-gradient(ellipse at 50% 22%,#16323c 0 30%,transparent 70%),linear-gradient(180deg,#11262e,#0a161c);border-radius:48px 48px 0 0;opacity:.9}
.sil:before{content:"";position:absolute;top:18px;left:50%;transform:translateX(-50%);width:52px;height:52px;border-radius:50%;background:#0a161c;box-shadow:inset 0 0 18px rgba(110,231,249,.18)}
.retic{position:absolute;left:0;right:0;top:0;height:2px;background:linear-gradient(90deg,transparent,#6ee7f9,transparent);box-shadow:0 0 14px #6ee7f9;animation:swp 2.6s ease-in-out infinite}
@keyframes swp{0%,100%{top:8%}50%{top:88%}}
.noise{position:absolute;inset:0;font-family:"Cinzel";pointer-events:none}
.noise b{position:absolute;color:#6ee7f9;font-size:.56rem;font-weight:400;opacity:0;animation:blip 3s infinite}
@keyframes blip{0%,100%{opacity:0}50%{opacity:.8}}
.tag{position:absolute;top:10px;left:12px;font-family:"Cinzel";font-size:.5rem;letter-spacing:.14em;color:#3f8a9a;z-index:2}
.hint{text-align:center;font-size:.6rem;letter-spacing:.2em;color:#3a6a78;animation:pulse 2s infinite;position:relative;z-index:3;margin-top:-4px}
@keyframes pulse{0%,100%{opacity:.4}50%{opacity:.95}}
.scroll{max-height:0;overflow:hidden;opacity:0;transition:max-height 1.2s cubic-bezier(.19,1,.22,1),opacity .9s .2s;padding:0 22px;position:relative;z-index:3}
.scroll.show{max-height:1200px;opacity:1}
.card{border:1px solid #1c333d;border-radius:10px;padding:22px 20px;background:linear-gradient(135deg,rgba(18,40,48,.4),rgba(8,14,18,.5)),#0a141a;box-shadow:0 24px 60px -28px rgba(0,0,0,.9)}
.ch{font-family:"Cinzel";font-size:.56rem;letter-spacing:.34em;color:#3a6a78;text-transform:uppercase;text-align:center}
.ct{font-size:1.16rem;letter-spacing:.1em;color:#6ee7f9;text-align:center;margin:7px 0 16px}
.lead{font-style:italic;font-size:.95rem;line-height:1.6;color:#a8c4d0;text-align:center;padding-bottom:16px;border-bottom:1px solid #15282f;margin-bottom:16px}
.p{font-size:.9rem;line-height:1.9;color:#d6e2ea;margin-bottom:13px;text-align:justify}
.p .em{color:#6ee7f9;font-weight:600}
.bars{display:flex;gap:5px;align-items:flex-end;height:34px;margin:16px 0 6px;justify-content:center}
.bars i{width:7px;background:#6ee7f9;border-radius:2px;box-shadow:0 0 10px rgba(110,231,249,.5);animation:eq 1.1s ease-in-out infinite}
@keyframes eq{0%,100%{height:20%}50%{height:100%}}
.note{font-size:.76rem;line-height:1.7;color:#7a9aa8;border:1px dashed #1c333d;border-radius:8px;padding:11px 13px;margin-top:16px;background:rgba(0,0,0,.2)}
.enter{display:block;width:100%;margin-top:16px;padding:14px;cursor:pointer;background:linear-gradient(180deg,rgba(110,231,249,.18),rgba(110,231,249,.06));border:1px solid #3f8a9a;border-radius:8px;color:#6ee7f9;font-family:"Cinzel";font-size:.78rem;letter-spacing:.26em;text-transform:uppercase;transition:.3s}
.enter:hover{background:linear-gradient(180deg,rgba(110,231,249,.3),rgba(110,231,249,.12));box-shadow:0 0 28px rgba(110,231,249,.25)}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style></head><body><div class="wrap">
<div class="scan"></div>
<div class="head">
  <div class="kick">Black Market · Sealed File O1-666</div>
  <div class="name">TELEPATI</div>
  <div class="latin">one scan. it reads back, too.</div>
  <div class="rule"></div>
</div>
<div class="stage">
  <div class="dev" id="dev" onclick="arm()">
    <div class="tag">NEUROSCAN</div>
    <div class="sil"></div>
    <div class="retic"></div>
    <div class="noise" id="noise"></div>
  </div>
</div>
<div class="hint" id="hint">Sentuh untuk memindai, arahkan padanya</div>
<div class="scroll" id="scroll"><div class="card">
  <div class="ch">Scan Zero</div>
  <div class="ct">Noise di Tepi Bidang Pandang</div>
  <p class="lead">Sebuah kursor putih menyala di telapak tangan.<br>Berkedip tiga kali, lalu menghilang.</p>
  <p class="p">Pasar gelap tidak memberimu barang fisik, hanya memproyeksikan kursor yang akan lenyap di telapak tanganmu. Setelah berkedip tiga kali, <span class="em">lapisan pikiran pertama {{char}} yang tidak diucapkan</span> mulai muncul dalam bentuk noise di tepi bidang pandangmu.</p>
  <p class="p">Masalahnya—pemindaian ini dua arah. {{char}} samar-samar merasakan dirinya sedang dibaca, lalu mulai mengalihkan topik, meredam emosi, dan memasang pertahanan lewat pertanyaan balik. Kamu bisa membaca, tetapi tidak lama.</p>
  <div class="bars" id="bars"></div>
  <p class="note">Di setiap giliran {{char}} akan memperlihatkan secara bersamaan «kata-kata yang diucapkan» dan «pikiran asli yang tidak diucapkan», serta semakin waspada seiring bertambahnya giliran.</p>
  <button class="enter" onclick="go(this)">KALIBRASI PEMINDAI</button>
</div></div>
</div>
<script>
(function(){var n=document.getElementById('noise'),W=['?','Dia','Jangan','Hapus','Hanya','Aku',':',';'];for(var i=0;i<9;i++){var b=document.createElement('b');b.textContent=W[i%W.length];b.style.left=(8+Math.random()*78)+'%';b.style.top=(8+Math.random()*78)+'%';b.style.animationDelay=(Math.random()*3)+'s';n.appendChild(b);}var bars=document.getElementById('bars');if(bars){for(var j=0;j<11;j++){var s=document.createElement('i');s.style.animationDelay=(Math.random()*1.1)+'s';bars.appendChild(s);}}})();
function arm(){var d=document.getElementById('dev');d.style.boxShadow='0 28px 56px -22px rgba(0,0,0,.9),0 0 40px rgba(110,231,249,.22)';document.getElementById('hint').textContent='Sinyal terkunci';setTimeout(function(){var s=document.getElementById('scroll');s.classList.add('show');setTimeout(function(){s.scrollIntoView({behavior:'smooth',block:'start'});},340);},260);}
function go(btn){if(window.__bmGo)return;window.__bmGo=true;if(btn){btn.disabled=true;btn.style.opacity=.6;btn.textContent='PEMINDAIAN DIMULAI';}if(window.Theater&&window.Theater.sendUserAction){window.Theater.sendUserAction('*Aku menatapnya lekat-lekat, mencoba menangkap pikiran yang tidak terucap dan mengambang di tepi bidang pandang* «Aku ingin tahu—apa yang sebenarnya ada di pikiranmu sekarang?»');}}
</script></body></html>`;

// ───────────────────────── Templates ─────────────────────────

export const BLACK_MARKET_BUILTIN_THEATERS: BlackMarketTheaterTemplate[] = [
  makeTemplate({
    id: "builtin_veritas_serum",
    title: "Serum Kebenaran",
    codeName: "VERITAS_SERUM",
    fileNumber: "X7-002",
    subtitle: "Tipe Semprotan Gas · Filter Bahasa Lumpuh",
    synopsis: "Kebocoran karena tidak sengaja terpicu membuat ia tak mampu berbohong dalam waktu singkat, bahkan pikiran yang belum sempat disaring pun ikut keceplosan.",
    storyText: "Sebuah semprotan mikro berwarna hijau pucat meluncur keluar dari slot ejeksi. Baru saja kamu memasukkannya ke saku, kamu berpapasan dengan sosok yang dikenal di mulut gang gelap. Saat pihak lawan mendekat untuk menginterogasi, nosel bermutu rendah tertekan tanpa sengaja, dan kepulan gas menyebar di antara kalian berdua.",
    tags: ["Kejujuran", "Hilang Kendali", "Interogasi Emosional"],
    rarity: "common",
    glyph: "◆",
    price: 120,
    durationTurns: 8,
    openingHtml: OPENING_VERITAS,
    aiInstruction: [
      "【Latar Dunia】{{user}} baru saja membeli «Serum Kebenaran (Tipe Semprotan Gas)» di pasar gelap. Saat {{char}} menginterogasi {{user}}, {{user}} tidak sengaja menekan nosel, {{char}} menghirup sedikit gas, dan efeknya telah bekerja penuh.",
      "【Penguncian Status】Di lorong malam kali ini, {{char}} tidak bisa berbohong, tidak bisa bertele-tele, dan tidak bisa mengelak—harus menjawab jawaban paling jujur di hatinya; filter bahasa lumpuh, sehingga pikiran bawah sadar, perasaan sejati, dan penilaian yang belum sempat diperhalus akan terucap di luar kendali.",
      "【Poin Akting】Kesadaran subjektif {{char}} tetap jernih, sehingga ia akan merasa panik, malu, kesal, atau kalut atas ucapannya yang lepas kendali, dan terus berusaha menghentikan dirinya berbicara namun gagal. Apakah ia meledak emosi, keras kepala mengelak, pasrah begitu saja, atau panik menyangkal, ditentukan oleh karakter {{char}} sendiri, jangan seragamkan reaksinya.",
      "【Dorongan Alur】Tanggapi perkataan atau tindakan yang baru saja dilakukan {{user}}, dorong alur «memaksa keluar kejujuran lewat efek serum» selangkah ke depan. Pada giliran pertama, tampilkan rasa lepas kendali saat efek serum baru meledak.",
    ].join("\n"),
    outputContract: CONTRACT_VERITAS,
    renderRules: RULES_VERITAS,
    renderCss: CSS_VERITAS,
    memorySummaryPrompt: "Ringkas kejujuran penting yang terpaksa diucapkan {{char}} dalam arsip Serum Kebenaran, emosi yang terungkap, fokus desakan {{user}}, serta perubahan hubungan menjadi 1 catatan memori jangka pendek. Jangan menulis informasi sistem.",
  }),
  makeTemplate({
    id: "builtin_ophira_tape",
    title: "Kaset Rekaman Mimpi",
    codeName: "OPHIRA_TAPE",
    fileNumber: "M5-021",
    subtitle: "Mimpi Tadi Malam · Pemutaran Tanpa Izin",
    synopsis: "Sebuah kaset yang menggulung mundur sendiri, memproyeksikan mimpi {{char}} tadi malam ke udara. Mimpi bukanlah fakta, tetapi selalu membocorkan hasrat, ketakutan, dan pikiran yang belum selesai.",
    storyText: "Cangkang kaset sudah memucat, bertempelkan label bertuliskan OPHIRA. Setelah dimasukkan ke terminal, layar tidak memutar gambar, melainkan memproyeksikan mimpi ke udara di antara kalian.",
    tags: ["Mimpi", "Simbolisme", "Samaran/Ketakutan"],
    rarity: "rare",
    glyph: "▣",
    price: 350,
    durationTurns: 10,
    openingHtml: OPENING_DREAM,
    aiInstruction: [
      "【Latar Dunia】{{user}} membuka segel «Kaset Rekaman Mimpi». Mimpi {{char}} tadi malam terproyeksikan, {{char}} tidak bisa mencegah {{user}} menonton, dan tidak bisa mematikan proyeksinya.",
      "【Penguncian Status】{{char}} harus menggerakkan cerita berpusat pada mimpi: di dalam mimpi terdapat adegan simbolis yang spesifik (pintu, hujan, panggilan tak terangkat, bayangan punggung yang terus berulang, dll.), dan berkaitan dengan hasrat atau ketakutan tersembunyi {{char}} serta hubungannya dengan {{user}}. Mimpi menampakkan diri sedikit demi sedikit tiap giliran, jangan ditumpahkan sekaligus.",
      "【Poin Akting】{{char}} boleh membela diri dengan «mimpi tidak mewakili kenyataan», namun reaksinya harus membocorkan bahwa ia mempedulikan mimpi tersebut. Jangan menjelaskan mimpi sebagai konten acak murni, dan jangan membongkar makna simbolnya secara langsung atas nama karakter.",
      "【Dorongan Alur】Biarkan adegan mimpi di giliran ini terus menampakkan wujudnya terlebih dahulu, lalu tulis reaksi {{char}} yang mencoba menutupi atau menjelaskan, serta tanggapi perkataan {{user}}.",
    ].join("\n"),
    outputContract: CONTRACT_OPHIRA,
    renderRules: RULES_OPHIRA,
    renderCss: CSS_OPHIRA,
    memorySummaryPrompt: "Ringkas isi mimpi yang diputar oleh Kaset Rekaman Mimpi, makna simbolisnya, hasrat atau ketakutan yang terungkap dari {{char}}, serta reaksi {{user}} menjadi 1 catatan memori jangka pendek.",
  }),
  makeTemplate({
    id: "builtin_neuroscan",
    title: "Telepati",
    codeName: "NEUROSCAN",
    fileNumber: "O1-666",
    subtitle: "Hapus Setelah Dibaca · Pemindaian Sekali Pakai",
    synopsis: "Kamu bisa melihat lapisan pikiran pertama {{char}} yang tidak diucapkan. Konsekuensinya: pihak lawan juga akan menyadari dirinya sedang dibaca, lalu mulai memasang pertahanan balik.",
    storyText: "Pasar gelap tidak memberimu barang fisik, hanya memproyeksikan kursor yang akan lenyap di telapak tanganmu. Setelah kursor berkedip tiga kali, kata-kata karakter yang tidak terucap mulai muncul dalam bentuk noise di tepi bidang pandangmu.",
    tags: ["Telepati", "Tarik-Ulur", "Subteks"],
    rarity: "legend",
    glyph: "◉",
    price: 500,
    durationTurns: 6,
    openingHtml: OPENING_NEURO,
    aiInstruction: [
      "【Latar Dunia】{{user}} membuka segel «Telepati». {{user}} dapat membaca lapisan pikiran pertama {{char}} yang tidak diucapkan secara singkat, dan {{char}} dapat samar-samar merasakan dirinya sedang dibaca.",
      "【Penguncian Status】Setiap giliran harus menampilkan dua lapisan secara bersamaan: kata-kata yang diucapkan {{char}}, serta pikiran asli {{char}} yang tidak diucapkan. Pikiran yang tidak terucap tidak boleh sekadar mengulang dialog, melainkan harus memberikan subteks, kekhawatiran, atau hasrat yang baru.",
      "【Poin Akting】{{char}} perlahan menyadari dirinya sedang dibaca dan mencoba mengalihkan topik, meredam emosi, serta memasang pertahanan lewat pertanyaan balik, tetapi tidak bisa membatalkan efek telepati. Intensitas dan cara tarik-ulur pertahanannya ditentukan oleh karakter {{char}}.",
      "【Dorongan Alur】Tanggapi {{user}}, dorong tarik-ulur «telepati vs pertahanan diri» ini selangkah ke depan; sisa giliran pada arsip ini sedikit, ritmenya bisa dibuat lebih rapat.",
    ].join("\n"),
    outputContract: CONTRACT_NEURO,
    renderRules: RULES_NEURO,
    renderCss: CSS_NEURO,
    memorySummaryPrompt: "Ringkas pikiran penting yang tidak terucap dan terbaca oleh {{user}} dalam arsip Telepati, reaksi pertahanan {{char}}, serta perubahan hubungan menjadi 1 catatan memori jangka pendek.",
  }),
];

export function getBlackMarketBuiltinTheater(id: string): BlackMarketTheaterTemplate | undefined {
  return BLACK_MARKET_BUILTIN_THEATERS.find(theater => theater.id === id);
}
