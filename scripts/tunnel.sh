#!/usr/bin/env bash
# يفتح رابطاً عاماً مباشراً للوحة تحكم البوت (المنفذ 3001) عبر نفق مجاني بدون حساب:
#   1) Cloudflare Quick Tunnel  2) localhost.run (ssh)  3) localtunnel
# الاستخدام:  bash scripts/tunnel.sh [PORT] [TOKEN]
# - ينتظر حتى تعمل الواجهة محلياً، ثم يتحقق أن الرابط العام يستجيب فعلاً قبل نشره.
# - يكتب الرابط في /tmp/public_url ويعرضه في سجل Actions وفي ملخص التشغيل (Job Summary).
# - يبقى حارس خلفي يعيد فتح النفق ويعيد نشر الرابط الجديد إذا سقط.
set -u
PORT="${1:-3001}"
TOKEN="${2:-}"
SHOW_TOKEN="${SHOW_TOKEN_IN_URL:-false}"
OUT=/tmp/public_url
rm -f "$OUT"

log() { echo "[tunnel] $*"; }

publish() {
  local url="$1" full="$1"
  echo "$url" > "$OUT"
  if [ -n "$TOKEN" ] && [ "$SHOW_TOKEN" = "true" ]; then full="$url/?token=$TOKEN"; fi
  echo ""
  echo "=============================================================="
  echo "🌐 رابط لوحة التحكم المباشر:  $full"
  [ -n "$TOKEN" ] && [ "$SHOW_TOKEN" != "true" ] && echo "🔐 أدخل رمز الدخول (سر BOT_PANEL_TOKEN) عند فتح الصفحة"
  echo "=============================================================="
  echo "::notice title=رابط لوحة التحكم::$full"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    {
      echo "## 🌐 رابط لوحة التحكم المباشر"
      echo ""
      echo "$full"
      echo ""
      echo "> الرابط يعمل طوال مدة تشغيل البوت فقط، ويتغيّر في كل تشغيل. إن سقط النفق أُعيد فتحه ونُشر رابط جديد هنا وفي السجل."
    } >> "$GITHUB_STEP_SUMMARY"
  fi
}

# ينتظر حتى تستجيب الواجهة المحلية
for _ in $(seq 1 90); do
  curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1 && break
  sleep 1
done

# يتحقق أن الرابط العام يعمل فعلاً (النفق أحياناً يعطي رابطاً قبل أن يجهز)
verify() {
  local url="$1"
  for _ in $(seq 1 25); do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "$url/api/health" || true)
    [ "$code" = "200" ] && return 0
    sleep 2
  done
  return 1
}

try_cloudflared() {
  if [ ! -x /tmp/cloudflared ]; then
    curl -fsSL -o /tmp/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 && chmod +x /tmp/cloudflared || return 1
  fi
  pkill -f "/tmp/cloudflared tunnel" 2>/dev/null || true
  : > /tmp/cloudflared.log
  nohup /tmp/cloudflared tunnel --no-autoupdate --protocol http2 --url "http://127.0.0.1:${PORT}" > /tmp/cloudflared.log 2>&1 &
  for _ in $(seq 1 45); do
    url=$(grep -aoE 'https://[a-z0-9-]+\.trycloudflare\.com' /tmp/cloudflared.log | head -1 || true)
    if [ -n "$url" ] && verify "$url"; then echo "$url"; return 0; fi
    sleep 1
  done
  return 1
}

try_localhost_run() {
  command -v ssh >/dev/null 2>&1 || return 1
  pkill -f "localhost.run" 2>/dev/null || true
  : > /tmp/lhr.log
  nohup ssh -o StrictHostKeyChecking=no -o ServerAliveInterval=30 -o ExitOnForwardFailure=yes -R "80:127.0.0.1:${PORT}" nokey@localhost.run > /tmp/lhr.log 2>&1 &
  for _ in $(seq 1 40); do
    url=$(grep -aoE 'https://[a-z0-9]+\.lhr\.life' /tmp/lhr.log | head -1 || true)
    if [ -n "$url" ] && verify "$url"; then echo "$url"; return 0; fi
    sleep 1
  done
  return 1
}

try_localtunnel() {
  pkill -f "localtunnel" 2>/dev/null || true
  : > /tmp/localtunnel.log
  nohup npx --yes localtunnel --port "$PORT" > /tmp/localtunnel.log 2>&1 &
  for _ in $(seq 1 60); do
    url=$(grep -aoE 'https://[a-z0-9-]+\.loca\.lt' /tmp/localtunnel.log | head -1 || true)
    if [ -n "$url" ]; then
      pip=$(curl -fsS https://ipv4.icanhazip.com 2>/dev/null || true)
      [ -n "$pip" ] && log "ℹ️ إن طلبت loca.lt كلمة مرور فهي IP الجهاز: $pip"
      echo "$url"; return 0
    fi
    sleep 1
  done
  return 1
}

open_tunnel() {
  local url=""
  for fn in try_cloudflared try_localhost_run try_localtunnel; do
    log "↪️ محاولة: $fn"
    url=$($fn 2>/dev/null | tail -1) || true
    if [ -n "$url" ]; then CURRENT_FN="$fn"; echo "$url"; return 0; fi
  done
  return 1
}

CURRENT_FN=""
URL=$(open_tunnel) || URL=""
if [ -z "$URL" ]; then
  echo "❌ تعذر إنشاء رابط عام. آخر السجلات:"; tail -n 15 /tmp/cloudflared.log /tmp/lhr.log /tmp/localtunnel.log 2>/dev/null || true
  exit 0
fi
publish "$URL"

# حارس: إن لم يعد الرابط يستجيب (سقط النفق) أعد فتحه وانشر الرابط الجديد
(
  fails=0
  while sleep 30; do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$URL/api/health" || true)
    if [ "$code" = "200" ]; then fails=0; continue; fi
    fails=$((fails+1))
    [ "$fails" -lt 2 ] && continue
    log "⚠️ النفق لا يستجيب — إعادة فتحه..."
    NEW=$(open_tunnel) || NEW=""
    if [ -n "$NEW" ]; then URL="$NEW"; publish "$URL"; fails=0; fi
  done
) &
disown || true
exit 0
