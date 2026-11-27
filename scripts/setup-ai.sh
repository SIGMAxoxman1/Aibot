#!/usr/bin/env bash
# تثبيت وتشغيل النموذج اللغوي المحلي (Ollama) وتنزيل النموذج تلقائياً.
# آمن للتشغيل أكثر من مرة (idempotent). لا يستخدم أي API خارجي بعد التنزيل.
set -u
MODEL="${OLLAMA_MODEL:-qwen2.5:3b}"

if ! command -v ollama >/dev/null 2>&1; then
  echo "⬇️  تثبيت Ollama..."
  curl -fsSL https://ollama.com/install.sh | sh || { echo "⚠️  تعذر تثبيت Ollama — سيعمل البوت بمحرك القواعد فقط."; exit 0; }
fi

if ! curl -fsS http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  echo "🚀 تشغيل خادم Ollama..."
  nohup ollama serve >/tmp/ollama.log 2>&1 &
  for _ in $(seq 1 30); do
    curl -fsS http://127.0.0.1:11434/api/tags >/dev/null 2>&1 && break
    sleep 1
  done
fi

if ollama list 2>/dev/null | awk '{print $1}' | grep -qx "$MODEL"; then
  echo "✅ النموذج $MODEL موجود."
else
  echo "⬇️  تنزيل النموذج $MODEL (مرة واحدة)..."
  ollama pull "$MODEL" || echo "⚠️  فشل التنزيل — سيحاول البوت التنزيل تلقائياً لاحقاً."
fi
echo "🎉 جاهز. شغّل:  npm run build && npm start   (أو npm run dev)"
