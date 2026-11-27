"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Snap = Record<string, any>;

function useApi() {
  const [password, setPassword] = useState("");
  useEffect(() => {
    setPassword(localStorage.getItem("dash_pw") || "");
  }, []);
  const call = useCallback(
    async (path: string, body?: unknown) => {
      const res = await fetch(`/api/bot/${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json", "x-dashboard-password": password },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
      });
      const json = await res.json().catch(() => ({}));
      return { status: res.status, json };
    },
    [password],
  );
  return { call, password, setPassword };
}

const bar = (v: number, max: number, color: string) => (
  <div className="h-2 w-full overflow-hidden rounded bg-slate-700">
    <div className={`h-full ${color}`} style={{ width: `${Math.max(0, Math.min(100, (v / max) * 100))}%` }} />
  </div>
);

function Card({ title, children, className = "" }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-slate-700/60 bg-slate-800/70 p-4 shadow-lg ${className}`}>
      <h2 className="mb-3 text-sm font-semibold tracking-wide text-emerald-300">{title}</h2>
      {children}
    </section>
  );
}

const input = "w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-400";
const btn = "rounded-lg px-3 py-2 text-sm font-medium transition disabled:opacity-40";

export default function Dashboard() {
  const { call, password, setPassword } = useApi();
  const [snap, setSnap] = useState<Snap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const lastLog = useRef(0);
  const [cmd, setCmd] = useState("");
  const [chat, setChat] = useState<{ from: "me" | "bot"; text: string }[]>([]);
  const [form, setForm] = useState({ host: "", port: "25565", username: "", version: "", auth: "offline" });
  const formInit = useRef(false);
  const [q, setQ] = useState("");
  const [answer, setAnswer] = useState("");
  const [learn, setLearn] = useState("");
  const [busy, setBusy] = useState(false);

  const poll = useCallback(async () => {
    try {
      const { status, json } = await call("state");
      if (status === 401) {
        setError("كلمة مرور اللوحة مطلوبة");
        return;
      }
      if (status !== 200) {
        setError(json.hint || "البوت غير متاح بعد...");
        return;
      }
      setError(null);
      setSnap(json);
      if (!formInit.current) {
        formInit.current = true;
        setForm({ host: json.server.host, port: String(json.server.port), username: json.server.username, version: json.server.version === "auto" ? "" : json.server.version, auth: json.server.auth });
      }
      const l = await call(`logs?after=${lastLog.current}&n=200`);
      if (l.status === 200 && l.json.logs?.length) {
        lastLog.current = l.json.logs[l.json.logs.length - 1].id;
        setLogs((prev) => [...prev, ...l.json.logs].slice(-250));
      }
    } catch {
      setError("تعذر الاتصال بالخادم");
    }
  }, [call]);

  useEffect(() => {
    poll();
    const t = setInterval(poll, 1500);
    return () => clearInterval(t);
  }, [poll]);

  const send = async (text: string) => {
    if (!text.trim()) return;
    setChat((c) => [...c, { from: "me", text }]);
    setCmd("");
    const { json } = await call("command", { text, user: "web" });
    for (const r of json.replies || []) setChat((c) => [...c, { from: "bot", text: r }]);
    poll();
  };

  const connect = async () => {
    setBusy(true);
    await call("connect", { ...form, port: Number(form.port) });
    setBusy(false);
    poll();
  };

  const ask = async () => {
    if (!q.trim()) return;
    const { json } = await call(`knowledge?q=${encodeURIComponent(q)}`);
    setAnswer(json.text || "");
  };

  const v = snap?.vitals;
  const quick = ["اتبعني", "احرسني", "تعال", "اجمع 10 خشب", "اصنع معول حديد", "اجمع 5 حديد", "نام", "ابني ملجأ", "ازرع", "ايش معك", "قف"];

  return (
    <main dir="rtl" className="min-h-screen bg-slate-950 px-4 py-6 text-slate-100">
      <div className="mx-auto max-w-7xl space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-emerald-300">⛏️ لاعب ماين كرافت الذكي</h1>
            <p className="text-xs text-slate-400">بوت Node.js (mineflayer) • تفكير محلي بدون API خارجي</p>
          </div>
          <div className="flex items-center gap-2 text-sm">
            <span className={`h-3 w-3 rounded-full ${snap?.connected ? "bg-emerald-400" : snap?.status === "connecting" ? "bg-amber-400" : "bg-rose-500"}`} />
            <span>{snap?.connected ? "متصل" : snap?.status === "connecting" ? "جاري الاتصال..." : "غير متصل"}</span>
            {snap && (
              <button className={`${btn} ${snap.autonomous ? "bg-emerald-500 text-slate-950" : "bg-slate-700"}`} onClick={() => call("autopilot", { on: !snap.autonomous }).then(poll)}>
                🤖 لعب ذاتي: {snap.autonomous ? "يعمل" : "متوقف"}
              </button>
            )}
            <button className={`${btn} bg-rose-600`} onClick={() => call("stop", {}).then(poll)}>🛑 إيقاف المهام</button>
          </div>
        </header>

        {error && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
            {error}
            <input
              type="password"
              placeholder="كلمة مرور اللوحة"
              className={`${input} mt-2 max-w-xs`}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                localStorage.setItem("dash_pw", e.target.value);
              }}
            />
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-3">
          <Card title="🔌 السيرفر (يمكنك تغييره هنا أو بالشات)">
            <div className="grid grid-cols-3 gap-2">
              <input className={`${input} col-span-2`} placeholder="IP أو الدومين" value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} />
              <input className={input} placeholder="Port" value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value })} />
              <input className={input} placeholder="اسم البوت" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
              <input className={input} placeholder="الإصدار (اختياري)" value={form.version} onChange={(e) => setForm({ ...form, version: e.target.value })} />
              <select className={input} value={form.auth} onChange={(e) => setForm({ ...form, auth: e.target.value })}>
                <option value="offline">offline</option>
                <option value="microsoft">microsoft</option>
              </select>
            </div>
            <div className="mt-3 flex gap-2">
              <button disabled={busy} className={`${btn} flex-1 bg-emerald-500 text-slate-950`} onClick={connect}>دخول السيرفر</button>
              <button className={`${btn} bg-slate-700`} onClick={() => call("disconnect", {}).then(poll)}>خروج</button>
            </div>
            <p className="mt-2 text-xs text-slate-400">أو اكتب في الشات: «ادخل سيرفر play.example.com:25565» • «غير اسمك إلى Bot2»</p>
          </Card>

          <Card title="❤️ الحالة">
            {v ? (
              <div className="space-y-2 text-sm">
                <div>الصحة {Math.round(v.health)}/20{bar(v.health, 20, "bg-rose-500")}</div>
                <div>الجوع {v.food}/20{bar(v.food, 20, "bg-amber-500")}</div>
                <div className="grid grid-cols-2 gap-1 text-xs text-slate-300">
                  <span>📍 {snap?.position ? `${snap.position.x}, ${snap.position.y}, ${snap.position.z}` : "-"}</span>
                  <span>🌍 {snap?.dimension}</span>
                  <span>🕒 {snap?.time ? (snap.time.isDay ? "نهار" : "ليل") : "-"}</span>
                  <span>🎮 {snap?.gameMode}</span>
                </div>
                <div className="rounded-lg bg-slate-900 p-2 text-xs">
                  🛡️ البقاء: <b className={snap?.survival.mode === "idle" ? "text-emerald-300" : "text-rose-300"}>{snap?.survival.mode}</b> {snap?.survival.reason}
                  {snap && snap.survival.threats?.length > 0 && <div className="mt-1 text-rose-300">⚠️ {snap.survival.threats.map((t: any) => `${t.name}(${t.dist})`).join("، ")}</div>}
                </div>
              </div>
            ) : (
              <p className="text-sm text-slate-400">لا توجد بيانات — البوت غير متصل بسيرفر.</p>
            )}
          </Card>

          <Card title="🧠 الذكاء الاصطناعي المحلي">
            {snap && (
              <div className="space-y-1 text-sm">
                <div>النموذج: <b>{snap.llm.model}</b></div>
                <div>Ollama: {snap.llm.available ? "✅ يعمل" : "❌ غير متاح (يعمل البوت بمحرك القواعد)"}</div>
                <div>النموذج منزّل: {snap.llm.installed ? "✅" : "⏳/❌"}</div>
                {snap.llm.pulling && (
                  <div className="text-xs text-amber-300">
                    ⬇️ تنزيل {snap.llm.pulling.percent}% — {snap.llm.pulling.status}
                    {bar(snap.llm.pulling.percent, 100, "bg-amber-400")}
                  </div>
                )}
                <div className="text-xs text-slate-400">استدعاءات: {snap.llm.calls} • متوسط {snap.llm.avgMs}ms</div>
                {!snap.llm.installed && snap.llm.available && (
                  <button className={`${btn} bg-slate-700`} onClick={() => call("llm/pull", {})}>تنزيل النموذج</button>
                )}
              </div>
            )}
          </Card>
        </div>

        <div className="grid gap-4 lg:grid-cols-3">
          <Card title="💬 تحدث مع البوت" className="lg:col-span-2">
            <div className="mb-2 flex flex-wrap gap-1">
              {quick.map((c) => (
                <button key={c} className={`${btn} bg-slate-700 px-2 py-1 text-xs`} onClick={() => send(c)}>{c}</button>
              ))}
            </div>
            <div className="mb-2 h-56 overflow-y-auto rounded-lg bg-slate-900 p-3 text-sm">
              {chat.length === 0 && <p className="text-slate-500">اكتب أمراً بالعربية أو الإنجليزية: «اجمع 10 حديد» • «كيف أجد الألماس؟» • «ماذا أحتاج لصنع سيف ألماس؟»</p>}
              {chat.map((m, i) => (
                <div key={i} className={`mb-1 ${m.from === "me" ? "text-sky-300" : "text-emerald-200"}`}>
                  {m.from === "me" ? "👤" : "🤖"} {m.text}
                </div>
              ))}
              {snap && snap.chat?.length > 0 && <div className="mt-2 border-t border-slate-700 pt-1 text-xs text-slate-500">آخر رسائل البوت في اللعبة: {snap.chat.slice(-3).map((c: any) => c.msg).join(" | ")}</div>}
            </div>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); send(cmd); }}>
              <input className={input} value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="اكتب أمرك..." />
              <button className={`${btn} bg-emerald-500 text-slate-950`}>إرسال</button>
            </form>
          </Card>

          <Card title="📋 المهام">
            {snap?.task ? (
              <div className="rounded-lg bg-slate-900 p-2 text-sm">
                <b>{snap.task.label}</b>
                <div className="text-xs text-slate-400">{snap.task.note} • محاولة {snap.task.attempts} • {snap.task.source}</div>
              </div>
            ) : (
              <p className="text-sm text-slate-400">لا مهمة حالية</p>
            )}
            {snap && snap.queue?.length > 0 && <div className="mt-2 text-xs text-slate-300">بالانتظار: {snap.queue.map((t: any) => t.label).join(" ← ")}</div>}
            <ul className="mt-3 max-h-44 space-y-1 overflow-y-auto text-xs">
              {snap?.history?.map((h: any) => (
                <li key={h.id} className={h.status === "done" ? "text-emerald-300" : h.status === "failed" ? "text-rose-300" : "text-slate-400"}>
                  {h.status === "done" ? "✅" : h.status === "failed" ? "❌" : "⏹️"} {h.label} {h.error ? `— ${h.error}` : ""}
                </li>
              ))}
            </ul>
          </Card>
        </div>

        <div className="grid gap-4 lg:grid-cols-3">
          <Card title="🎒 الحقيبة والعتاد">
            <div className="mb-2 text-xs text-slate-400">
              {snap?.equipment && Object.entries(snap.equipment).filter(([, x]) => x).map(([k, x]) => `${k}: ${x}`).join(" • ")}
            </div>
            <div className="flex max-h-48 flex-wrap gap-1 overflow-y-auto">
              {snap?.inventory?.map((i: any) => (
                <span key={i.name} className="rounded bg-slate-900 px-2 py-1 text-xs">{i.name} ×{i.count}</span>
              ))}
              {!snap?.inventory?.length && <span className="text-sm text-slate-500">فارغة</span>}
            </div>
          </Card>

          <Card title="📚 معرفة ماين كرافت (بدون API)">
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); ask(); }}>
              <input className={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="كيف أصنع...؟ ما هو الكريبر؟" />
              <button className={`${btn} bg-slate-700`}>بحث</button>
            </form>
            <pre className="mt-2 max-h-44 overflow-y-auto whitespace-pre-wrap rounded-lg bg-slate-900 p-2 text-xs text-slate-300">{answer || "—"}</pre>
          </Card>

          <Card title="🧬 التعلم والتطور الذاتي">
            <div className="space-y-1 text-xs text-slate-300">
              <div>مهام ناجحة {snap?.metrics?.tasksDone ?? 0} • فاشلة {snap?.metrics?.tasksFailed ?? 0} • وفيات {snap?.metrics?.deaths ?? 0}</div>
              <div>بلوكات {snap?.metrics?.blocksMined ?? 0} • وحوش {snap?.metrics?.mobsKilled ?? 0} • تعثر {snap?.metrics?.stuckEvents ?? 0}</div>
              <div className="mt-2 text-emerald-300">آخر الدروس:</div>
              {snap?.lessons?.map((l: any, i: number) => <div key={i}>• {l.text}</div>)}
              {snap?.learnedSkills?.map((s: any) => <div key={s.name} className="text-sky-300">🧩 {s.name} ({s.ok}✓/{s.fail}✗)</div>)}
            </div>
            <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (learn.trim()) { call("learn", { description: learn, run: false }).then((r) => setAnswer(JSON.stringify(r.json))); setLearn(""); } }}>
              <input className={input} value={learn} onChange={(e) => setLearn(e.target.value)} placeholder="علّمه مهارة: ابنِ برجاً صغيراً" />
              <button className={`${btn} bg-slate-700`}>تعلّم</button>
            </form>
          </Card>
        </div>

        <Card title="📜 سجل البوت">
          <div className="h-56 overflow-y-auto rounded-lg bg-slate-900 p-3 font-mono text-xs leading-relaxed" dir="ltr">
            {logs.map((l) => (
              <div key={l.id} className={l.level === "error" ? "text-rose-400" : l.level === "warn" ? "text-amber-300" : l.level === "chat" ? "text-emerald-300" : l.level === "event" ? "text-sky-300" : "text-slate-300"}>
                {new Date(l.t).toLocaleTimeString()} {l.msg}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </main>
  );
}
