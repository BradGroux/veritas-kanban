#!/usr/bin/env bash
#
# get-session-tokens.sh - Pull token/cost data from Clawdbot sessions
#
# Usage:
#   get-session-tokens.sh <sessionKey> <taskId> [agent]
#   get-session-tokens.sh --emit <sessionKey> <taskId> [agent]
#
# Arguments:
#   sessionKey  - Clawdbot session key (e.g., "agent:main:subagent:uuid")
#   taskId      - Task ID for the telemetry event
#   agent       - Agent name (defaults to extracted from sessionKey)
#
# Options:
#   --emit      - Also emit the telemetry event via emit-telemetry.sh
#   --json      - Output JSON (default)
#   --quiet     - Suppress stderr warnings
#
# See docs/guides/SESSION-TOKEN-COSTS.md for the costSource contract.
# Only numeric reported or estimated costs are emitted. All prices are in USD.

set -o pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EMIT_TELEMETRY=false
QUIET=false

# Parse flags
while [[ "${1:-}" =~ ^-- ]]; do
    case "$1" in
        --emit) EMIT_TELEMETRY=true; shift ;;
        --json) shift ;;  # Default, no-op
        --quiet) QUIET=true; shift ;;
        *) echo "Unknown option: $1" >&2; exit 1 ;;
    esac
done

# Args
sessionKey="${1:-}"
taskId="${2:-}"
agent="${3:-}"

if [[ -z "$sessionKey" ]] || [[ -z "$taskId" ]]; then
    echo "Usage: get-session-tokens.sh [--emit] <sessionKey> <taskId> [agent]" >&2
    echo "" >&2
    echo "Example:" >&2
    echo "  get-session-tokens.sh agent:main:subagent:abc123 task_123 veritas-worker" >&2
    echo "  get-session-tokens.sh --emit agent:main:subagent:abc123 task_123" >&2
    exit 1
fi

# Extract agent name from sessionKey if not provided
if [[ -z "$agent" ]]; then
    # sessionKey format: agent:main:subagent:uuid or agent:main:main
    if [[ "$sessionKey" =~ ^agent:main:subagent: ]]; then
        agent="subagent"
    elif [[ "$sessionKey" == "agent:main:main" ]]; then
        agent="main"
    else
        agent="unknown"
    fi
fi

# Static estimates in USD per million input, output and cache-read tokens.
# Accept a dated snapshot of a listed model, never an arbitrary family prefix.
get_model_pricing() {
    local model="$1"
    if [[ "$model" =~ ^(.+)-[0-9]{8}$ ]]; then
        model="${BASH_REMATCH[1]}"
    fi
    case "$model" in
        claude-opus-4-5) echo '[15,75,1.50]' ;;
        claude-sonnet-4|claude-3-5-sonnet) echo '[3,15,0.30]' ;;
        claude-3-5-haiku) echo '[0.80,4,0.08]' ;;
        claude-3-haiku) echo '[0.25,1.25,0.03]' ;;
        *) echo 'null' ;;
    esac
}

missing_session() {
    [[ "$QUIET" == "false" ]] && echo "[get-session-tokens] WARN: $1" >&2
    jq -n --arg taskId "$taskId" --arg agent "$agent" --arg error "$1" \
        '{taskId: $taskId, agent: $agent, inputTokens: 0, outputTokens: 0, cacheTokens: 0,
          model: "unknown", costSource: "unknown", error: $error}'
    exit 0
}

# Ignore diagnostic lines before the sessions object.
session_data=$(clawdbot sessions --json 2>/dev/null | sed -n '/^{/,$p') || missing_session session_fetch_failed
[[ -n "$session_data" ]] || missing_session session_fetch_failed
session=$(jq -c --arg key "$sessionKey" 'first(.sessions[] | select(.key == $key))' \
    <<< "$session_data" 2>/dev/null) || missing_session session_fetch_failed
[[ -n "$session" ]] || missing_session session_not_found

model=$(jq -r '.model // "unknown"' <<< "$session")
pricing=$(get_model_pricing "$model")
output=$(jq --arg taskId "$taskId" --arg agent "$agent" --arg model "$model" \
    --argjson rates "$pricing" '
    def validCount: type == "number" and . >= 0 and floor == .;
    def count: if validCount then . else 0 end;
    ((.inputTokens | validCount) and (.outputTokens | validCount)) as $hasUsage |
    (.inputTokens | count) as $input |
    (.outputTokens | count) as $output |
    (if .cacheTokens != null then (.cacheTokens | count)
     elif $hasUsage then ([0, ((.totalTokens | count) - $input - $output)] | max)
     else 0 end) as $cache |
    {taskId: $taskId, agent: $agent, model: $model, inputTokens: $input,
     outputTokens: $output, cacheTokens: $cache} + (
        if (.cost | type) == "number" and .cost >= 0 then
            {cost: .cost, costSource: "reported"}
        elif $rates != null and $hasUsage and
            ((.cacheTokens | validCount) or
             (.cacheTokens == null and (.totalTokens == null or (.totalTokens | validCount)))) then
            {cost: (($input * $rates[0] + $output * $rates[1] + $cache * $rates[2]) / 1000000),
             costSource: "estimated"}
        else
            {costSource: "unknown"}
        end
    )' <<< "$session") || exit 1
printf '%s\n' "$output"

if [[ "$EMIT_TELEMETRY" == "true" ]]; then
    if [[ -x "$SCRIPT_DIR/emit-telemetry.sh" ]]; then
        "$SCRIPT_DIR/emit-telemetry.sh" tokens "$taskId" "$agent" \
            "$(jq -r .inputTokens <<< "$output")" "$(jq -r .outputTokens <<< "$output")" \
            "$(jq -r .cacheTokens <<< "$output")" "$(jq -r '.cost // empty' <<< "$output")" \
            "$model" "$(jq -r .costSource <<< "$output")"
    else
        [[ "$QUIET" == "false" ]] && echo "[get-session-tokens] WARN: emit-telemetry.sh not found or not executable" >&2
    fi
fi

exit 0
