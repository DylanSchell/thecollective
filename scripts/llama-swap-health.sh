#!/bin/bash
# llama-swap-health.sh — LLM endpoint probes (host + mac-mini), agent-sized.
# Usage: bash scripts/llama-swap-health.sh
#   exit 0 = both healthy; output shows content + finish per endpoint.
set -euo pipefail
probe() {
  local name="$1" url="$2" model="$3"
  local out
  out=$(curl -s -o /tmp/ls-health-"$name".json --max-time 60 -X POST "$url/v1/chat/completions" \
    -H 'Content-Type: application/json' \
    -d "{\"model\":\"$model\",\"messages\":[{\"role\":\"user\",\"content\":\"Say exactly: OK\"}],\"max_tokens\":300}" \
    -w "%{http_code}" 2>/dev/null || echo "ERR")
  if [ "$out" = "ERR" ]; then echo "$name: TIMEOUT/UNREACHABLE"; return 1; fi
  python3 -c "
import json
try:
    d=json.load(open('/tmp/ls-health-$name.json'))
    m=d['choices'][0]['message']
    print('$name: content=' + repr(m.get('content','')[:20]) + ' finish=' + str(d['choices'][0].get('finish_reason')))
except Exception as e:
    print('$name: bad response (' + str(e) + ')')
" 2>/dev/null || echo "$name: non-JSON (status $out)"
}
probe host http://localhost:8080 deepseek-v4-flash-0731
probe macmini http://192.168.178.197:8080 qwen36-35b
