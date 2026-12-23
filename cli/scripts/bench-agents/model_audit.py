"""Read-only, aggregate audit of assistant model identity in the disposable OpenCode profile."""
from __future__ import annotations

from collections import Counter
from pathlib import Path
import sqlite3

# Only public labels approved as benchmark inputs are allowed in output. Never
# repeat arbitrary strings out of the model-writable database.
PUBLIC_MODELS = {
    "openai/gpt-6-luna", "openai/gpt-6.1-terra", "openai/gpt-6.2-sol", "openai/gpt-6.3-astra",
}
TOKEN_FIELDS = ("uncached", "cache", "cache_write", "output", "reasoning")


def unknown(reason):
    return {"status": "unknown", "model_status": "unknown", "variant_status": "unknown",
            "reason": reason, "token_status": "unknown"}


def known_text(value):
    return isinstance(value, str) and bool(value) and value.strip() == value


def field(primary, legacy):
    """The current schema and its migrated legacy equivalent must agree when both are present."""
    if primary is not None and legacy is not None and primary != legacy:
        return None
    value = primary if primary is not None else legacy
    return value if known_text(value) else None


def token_status(db, session, metrics):
    if not all(type(metrics.get(k)) is int and metrics[k] >= 0 for k in TOKEN_FIELDS):
        return "unknown"
    try:
        row = db.execute("""SELECT tokens_input, tokens_cache_read, tokens_cache_write,
                               tokens_output, tokens_reasoning FROM session_v2 WHERE id=?""", (session,)).fetchone()
    except sqlite3.Error:
        return "unknown"
    if not row or not all(type(v) is int and v >= 0 for v in row):
        return "unknown"
    inp, read, write, out, reason = row
    expected = (inp + write, read, write, out, reason)
    return "match" if expected == tuple(metrics[k] for k in TOKEN_FIELDS) else "mismatch"


def compare(rows, requested, public_models=()):
    """Compare only assistant-record metadata, never user requests or the selected model's title."""
    name, _, variant = requested.partition("#")
    provider, _, model = name.partition("/")
    allowed = PUBLIC_MODELS | {name} | {value.partition("#")[0] for value in public_models}
    public_variants = {"default", "minimal", "low", "medium", "high", "xhigh"} | ({variant} if variant else set())
    count = Counter()
    seen = Counter()
    for nested_provider, nested_id, nested_variant, legacy_provider, legacy_id, legacy_variant in rows:
        actual_provider = field(nested_provider, legacy_provider)
        actual_model = field(nested_id, legacy_id)
        actual_variant = field(nested_variant, legacy_variant)
        mismatch = ((actual_provider is not None and actual_provider != provider) or
                    (actual_model is not None and actual_model != model))
        if actual_provider and actual_model:
            actual = actual_provider + "/" + actual_model
            shown = actual if actual in allowed else "other"
        else:
            shown = "unknown"
        if mismatch:
            count["model_mismatch"] += 1
        elif actual_provider and actual_model:
            count["model_match"] += 1
        else:
            count["model_missing"] += 1
        shown_variant = actual_variant if actual_variant in public_variants else "other" if actual_variant else "unknown"
        seen[(shown, shown_variant)] += 1
        if variant:
            key = "variant_missing" if actual_variant is None else "variant_match" if actual_variant == variant else "variant_mismatch"
            count[key] += 1

    def status(prefix):
        if count[prefix + "_mismatch"]:
            return "mismatch"
        if count[prefix + "_match"] and not count[prefix + "_missing"]:
            return "verified"
        return "unknown"

    model_result = status("model")
    variant_result = status("variant") if variant else "not_requested"
    overall = "mismatch" if "mismatch" in (model_result, variant_result) else (
        "verified" if model_result == "verified" and variant_result in ("verified", "not_requested") else "unknown")
    observed = [{"model": label, "variant": effort, "assistant_records": amount}
                for (label, effort), amount in sorted(seen.items())]
    return {"status": overall, "model_status": model_result, "variant_status": variant_result,
            "assistant_records": len(rows), "observed": observed,
            **{k: count[k] for k in ("model_match", "model_mismatch", "model_missing",
                                     "variant_match", "variant_mismatch", "variant_missing")}}


def inspect(root, session, tag, requested, metrics, public_models=()):
    """Open only the exact disposable profile, bind session identity to this attempt,
    and return aggregates. Unknown schemas or incomplete evidence never verify a model.
    """
    if not session:
        return unknown("no_session_in_stream")
    profile = Path(root) / "home/.local/share/opencode"
    db = profile / "opencode.db"
    try:
        # Guard the profile and SQLite companion files against redirection by a
        # model-produced symlink. The client subprocess has already returned.
        if profile.resolve() != profile or db.resolve() != db or not db.is_file():
            return unknown("private_database_unavailable")
        for suffix in ("-wal", "-shm"):
            companion = db.with_name(db.name + suffix)
            if companion.is_symlink() or companion.exists() and not companion.is_file():
                return unknown("private_database_unavailable")
        connection = sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=1)
        try:
            connection.execute("PRAGMA query_only=ON")
            connection.execute("PRAGMA trusted_schema=OFF")
            identity = connection.execute(
                "SELECT parent_id IS NULL, fork_session_id IS NULL FROM session_v2 WHERE id=? AND title=?",
                (session, "Bench " + tag),
            ).fetchone()
            if identity != (1, 1):
                return unknown("root_session_not_verified")
            sessions = connection.execute("SELECT COUNT(*) FROM session_v2").fetchone()[0]
            # Do not SELECT the full JSON message. SQLite extracts just the
            # model fields from current Session.Message.Assistant and V1.
            paths = ("model.providerID", "model.id", "model.variant", "providerID", "modelID", "variant")
            columns = ", ".join("json_extract(CASE WHEN json_valid(data) THEN data ELSE '{}' END, '$." + item + "')" for item in paths)
            rows = connection.execute("SELECT " + columns + " FROM session_message WHERE session_id=? AND type='assistant'",
                                      (session,)).fetchall()
            result = compare(rows, requested, public_models)
            result["profile_sessions"] = sessions
            result["token_status"] = token_status(connection, session, metrics)
            if not rows:
                result["reason"] = "no_assistant_model_records"
            elif result["status"] == "unknown":
                result["reason"] = "incomplete_model_metadata"
            return result
        finally:
            connection.close()
    except (OSError, sqlite3.Error, ValueError):
        return unknown("private_database_schema_or_read_unavailable")
