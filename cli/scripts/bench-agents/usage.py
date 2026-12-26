"""Optional first and later input breakdown, from explicit client step counters."""

FIELDS = ("first_input_uncached", "first_input_cache_read",
          "later_input_uncached", "later_input_cache_read")


def unknown():
    return dict.fromkeys(FIELDS)


def is_count(value):
    return type(value) is int and value >= 0


def valid_breakdown(values):
    counters = ("uncached", "cache", "output", "reasoning")
    if not all(is_count(values.get(key)) for key in (*FIELDS, *counters, "first_input", "total")):
        return False
    first_new, first_read, later_new, later_read = (values[key] for key in FIELDS)
    return (sum(values[key] for key in counters) == values["total"]
            and first_new + later_new == values.get("uncached")
            and first_read + later_read == values.get("cache")
            and first_new + first_read == values.get("first_input"))


def input_breakdown(events, metrics):
    """Keep only four counts, with missing/ambiguous streams explicitly unknown.

    This is usage reported for a complete client transcript, not independently
    attributed provider spans or proof of the actual model. The run's existing
    model audit remains separate and can invalidate these diagnostics.
    """
    if not metrics.get("complete"):
        return unknown()
    if metrics.get("session_count") != 1 or metrics.get("subagents"):
        return unknown()
    steps = [e for e in events if e.get("type") == "step_finish"]
    if not steps or len(steps) != metrics.get("steps"):
        return unknown()
    counts = []
    seen = set()
    for event in steps:
        if not event.get("sessionID") or event["sessionID"] != metrics.get("session"):
            return unknown()
        part = event.get("part") or {}
        identity = part.get("id")
        if isinstance(identity, str) and identity:
            if identity in seen:
                return unknown()
            seen.add(identity)
        tokens = part.get("tokens")
        cache = tokens.get("cache") if isinstance(tokens, dict) else None
        if not isinstance(cache, dict):
            return unknown()
        fresh, read, write = tokens.get("input"), cache.get("read"), cache.get("write")
        if not all(is_count(n) for n in (fresh, read, write)):
            return unknown()
        counts.append((fresh + write, read))
    first_new, first_read = counts[0]
    result = dict(zip(FIELDS, (first_new, first_read, sum(n for n, _ in counts[1:]),
                              sum(n for _, n in counts[1:]))))
    if not valid_breakdown({**metrics, **result}):
        return unknown()
    return result
