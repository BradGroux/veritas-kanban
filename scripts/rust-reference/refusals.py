"""Check the Rust server's refusal fields, then compare the sentence with Node."""
from pathlib import Path
import re
from uuid import UUID

GUIDE = Path(__file__).resolve().parents[2] / "docs/v7/rust/ERRORS.md"
CODES = {code: retry == "Yes" for code, retry in
         re.findall(r"^\| `(\w+)` \| (Yes|No) \|", GUIDE.read_text(encoding="utf-8"), re.M)}


def sentence(status, payload):
    """Return the reply as Node sends it. Reject an undocumented or incomplete refusal."""
    if status < 400 or not isinstance(payload, dict) or "code" not in payload \
            or not isinstance(payload.get("error"), str):
        return payload
    plain = {key: value for key, value in payload.items() if key not in {"code", "retryable", "request"}}
    if payload["code"] not in CODES or payload.get("retryable") is not CODES[payload["code"]]:
        raise ValueError("The server returned an undocumented refusal code.")
    if (status >= 500) != ("request" in payload):
        raise ValueError("Only server failures include a log reference.")
    if "request" in payload:
        UUID(payload["request"])
    return plain
