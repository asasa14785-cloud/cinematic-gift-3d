import { useEffect, useRef, useState } from "react";
import { Experience, type Phase } from "./engine/Experience";

type Card = { title: string; artist?: string; text?: string } | null;

export default function App() {
  const mount = useRef<HTMLDivElement>(null);
  const exp = useRef<Experience | null>(null);
  const [progress, setProgress] = useState(0);
  const [label, setLabel] = useState("جاري التحضير");
  const [phase, setPhase] = useState<Phase>("loading");
  const [prompt, setPrompt] = useState<string | null>(null);
  const [card, setCard] = useState<Card>(null);
  const [sub, setSub] = useState<string | null>(null);
  const [place, setPlace] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const touch = typeof window !== "undefined" && "ontouchstart" in window;

  useEffect(() => {
    if (!mount.current) return;
    const e = new Experience(mount.current, {
      onProgress: (p, l) => {
        setProgress(p);
        setLabel(l);
      },
      onPhase: setPhase,
      onPrompt: setPrompt,
      onCard: setCard,
      onSubtitle: setSub,
      onPlace: (t) => {
        setPlace(t);
        setTimeout(() => setPlace(null), 5000);
      },
    });
    exp.current = e;
    e.init()
      .then(() => {
        const n = (window as any).__exp ? "" : "";
        void n;
        fetch(new URL("config.json", document.baseURI).href)
          .then((r) => r.json())
          .then((c) => setName(new URLSearchParams(location.search).get("name") || c.guestName));
      })
      .catch((err) => {
        console.error(err);
        setError(String(err?.message || err));
      });
    return () => e.dispose();
  }, []);

  const loading = phase === "loading";

  return (
    <div className="relative h-full w-full select-none overflow-hidden text-white" dir="rtl">
      <div ref={mount} className="absolute inset-0" />
      {/* soft vignette: calm edges, comfortable focus */}
      <div className="pointer-events-none absolute inset-0 z-[5] bg-[radial-gradient(ellipse_at_center,transparent_62%,rgba(8,4,12,0.38)_100%)]" />

      {/* loading */}
      {loading && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[radial-gradient(ellipse_at_center,#1d2140,#07080f)]">
          <div className="floaty mb-6 text-6xl">🖼️</div>
          <div className="mb-2 text-2xl font-bold tracking-wide">جاري تجهيز المتحف</div>
          <div className="mb-6 text-sm text-white/60">{error ? "تعذّر التحميل: " + error : label}</div>
          <div className="h-2 w-72 overflow-hidden rounded-full bg-white/10">
            <div className="h-full rounded-full bg-gradient-to-l from-amber-300 to-rose-400 transition-all" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        </div>
      )}

      {/* ready: start screen */}
      {phase === "ready" && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#1a0f1f]/40 px-6 text-center backdrop-blur-[2px]">
          <div className="fade-up max-w-xl">
            <div className="mb-3 text-sm tracking-[0.4em] text-amber-200/80">GIFT MUSEUM</div>
            <h1 className="mb-4 text-4xl font-extrabold leading-tight drop-shadow md:text-6xl">
              أهلاً بك يا <span className="text-amber-300">{name}</span>
            </h1>
            <p className="mb-8 text-lg text-white/80">تجربة متحفية صُنعت خصيصاً من أجلك — لوحات، ذكريات، وصوت يحمل رسالة.</p>
            <button
              onClick={() => exp.current?.startIntro()}
              className="rounded-full bg-gradient-to-l from-amber-300 to-rose-400 px-10 py-4 text-xl font-bold text-slate-900 shadow-2xl transition hover:scale-105 active:scale-95"
            >
              ابدأ التجربة
            </button>
            <div className="mt-6 text-xs text-white/50">يفضّل تشغيل الصوت • W A S D للحركة • اسحب بالفأرة أو انقر للنظر • E للتفاعل</div>
          </div>
        </div>
      )}

      {/* intro */}
      {phase === "intro" && (
        <>
          <div className="pointer-events-none absolute inset-x-0 bottom-24 z-10 text-center">
            <div className="fade-up inline-block rounded-2xl bg-black/35 px-8 py-4 backdrop-blur">
              <div className="text-2xl font-bold text-amber-200 md:text-4xl">{name}</div>
              <div className="mt-1 text-sm text-white/80 md:text-lg">أهلاً بك في التجربة المصنوعة من أجلك</div>
            </div>
          </div>
          <button onClick={() => exp.current?.skipIntro()} className="absolute bottom-6 left-6 z-20 rounded-full bg-white/15 px-6 py-2 text-sm backdrop-blur hover:bg-white/25">
            ابدأ التجول ←
          </button>
        </>
      )}

      {/* explore HUD */}
      {(phase === "explore" || phase === "sitting") && (
        <>
          {phase === "explore" && <div className="pointer-events-none absolute left-1/2 top-1/2 z-10 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/80 shadow" />}
          {place && (
            <div className="fade-up pointer-events-none absolute inset-x-0 top-10 z-10 text-center">
              <div className="inline-block rounded-full bg-black/40 px-8 py-3 text-xl font-bold backdrop-blur">{place}</div>
            </div>
          )}
          {prompt && (
            <div className="absolute inset-x-0 bottom-28 z-10 flex justify-center">
              <button onClick={() => exp.current?.interact()} className="fade-up rounded-full border border-white/30 bg-black/55 px-6 py-3 text-base font-semibold backdrop-blur hover:bg-black/70">
                {prompt}
              </button>
            </div>
          )}
          {card && (
            <div className="fade-up pointer-events-none absolute bottom-8 right-6 z-10 max-w-sm rounded-2xl border border-white/15 bg-black/55 p-5 backdrop-blur">
              <div className="text-lg font-bold text-amber-200">{card.title}</div>
              {card.artist && <div className="text-xs text-white/60">{card.artist}</div>}
              {card.text && <div className="mt-2 text-sm leading-relaxed text-white/90">{card.text}</div>}
            </div>
          )}
          {sub && (
            <div className="pointer-events-none absolute inset-x-0 bottom-10 z-10 flex justify-center px-6">
              <div className="max-w-2xl rounded-xl bg-black/65 px-6 py-3 text-center text-lg leading-relaxed">{sub}</div>
            </div>
          )}
          {phase === "explore" && (
            <div className="absolute right-4 top-4 z-10 flex flex-col gap-2 text-sm">
              {[
                ["start", "🚪 المدخل"],
                ["paintings", "🖼️ اللوحات"],
                ["cassette", "📼 الكاسيت"],
                ["boards", "✍️ السبورات"],
                ["upstairs", "⬆️ الطابق الثاني"],
                ["cinema", "🎬 السينما"],
              ].map(([k, t]) => (
                <button key={k} onClick={() => exp.current?.goTo(k)} className="rounded-full bg-black/40 px-4 py-2 text-right backdrop-blur transition hover:bg-black/65">
                  {t}
                </button>
              ))}
            </div>
          )}
          <div className="pointer-events-none absolute left-4 top-4 z-10 rounded-xl bg-black/35 px-4 py-2 text-xs text-white/70 backdrop-blur">
            {touch ? "اسحب يميناً للنظر • يساراً للحركة" : "WASD حركة • Shift جري • E تفاعل • اسحب بالفأرة للنظر"}
          </div>
        </>
      )}
    </div>
  );
}
