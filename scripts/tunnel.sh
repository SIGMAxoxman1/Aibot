#!/usr/bin/env bash
# يفتح رابطاً عاماً مباشراً للوحة التحكم (المنفذ 3000) عبر Cloudflare Quick Tunnel (مجاني، بدون حساب).
# إن فشل يجرّب localtunnel. يكتب الرابط في /tmp/public_url ويعرضه في سجل Actions وفي ملخص التشغيل.
set -u
PORT="${1:-3000}"
OUT=/tmp/public_url
rm -f "$OUT"

publish() {
  local url="$1"
  echo "$url" > "$OUT"
  echo ""
  echo "=============================================================="
  echo "🌐 رابط لوحة التحكم المباشر:  $url"
  echo "=============================================================="
  echo "::notice title=رابط لوحة التحكم::$url"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    {
      echo "## 🌐 رابط لوحة التحكم المباشر"
      echo ""
      echo "$url"
      echo ""
      echo "> الرابط يعمل طوال مدة تشغيل البوت فقط، ويتغيّر في كل تشغيل."
    } >> "$GITHUB_STEP_SUMMARY"
  fi
}

# --- المحاولة 1: cloudflared ---
if [ ! -x /tmp/cloudflared ]; then
  curl -fsSL -o /tmp/cloudflared \
    https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 \
    && chmod +x /tmp/cloudflared
fi
if [ -x /tmp/cloudflared ]; then
  nohup /tmp/cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:${PORT}" > /tmp/cloudflared.log 2>&1 &
  for _ in $(seq 1 45); do
    url=$(grep -aoE 'https://[a-z0-9-]+\.trycloudflare\.com' /tmp/cloudflared.log | head -1 || true)
    if [ -n "$url" ]; then publish "$url"; exit 0; fi
    sleep 1
  done
  echo "⚠️ cloudflared لم يعطِ رابطاً:"; tail -n 20 /tmp/cloudflared.log || true
fi

# --- المحاولة 2: localtunnel ---
echo "↪️ تجربة localtunnel..."
nohup npx --yes localtunnel --port "$PORT" > /tmp/localtunnel.log 2>&1 &
for _ in $(seq 1 60); do
  url=$(grep -aoE 'https://[a-z0-9-]+\.loca\.lt' /tmp/localtunnel.log | head -1 || true)
  if [ -n "$url" ]; then
    publish "$url"
    pip=$(curl -fsS https://ipv4.icanhazip.com 2>/dev/null || true)
    [ -n "$pip" ] && echo "ℹ️ إن طلبت loca.lt كلمة مرور فهي IP الجهاز: $pip"
    exit 0
  fi
  sleep 1
done
echo "❌ تعذر إنشاء رابط عام. السجل:"; tail -n 20 /tmp/localtunnel.log || true
exit 0
