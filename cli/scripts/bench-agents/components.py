"""Two small diagnostic comparisons, separate from the registered release decision."""
from __future__ import annotations

from collections import Counter
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import shutil
import tempfile

import run
import sandbox
import summarize
import targets

SETTINGS = {"cli": (150342, 241), "agent": (150343, 242)}
TEXT = ("agents", "skills")
RUN_STATE = ("plugins/opencode/dpek-run-state.js", "plugins/opencode2/dpek-run-state.js")
STORY_PR = ("prompts/story-pr.md", "prompts/en/story-pr.md")
NEW_OPENCODE_PLUGINS = (
    "plugins/opencode2-sidebar/budget.ts",
    "plugins/opencode2-sidebar/chat-preferences.ts",
    "plugins/opencode2-sidebar/overview.tsx",
    "plugins/opencode2-sidebar/summary.ts",
)
OPENCODE_PLUGINS = (
    "plugins/opencode2/dpek-session-size.js",
    "plugins/opencode2/dpek-watch.js",
    "plugins/opencode2/lib/preferences.d.mts",
    "plugins/opencode2/lib/preferences.mjs",
    "plugins/opencode2-sidebar/pages.tsx",
    "plugins/opencode2-sidebar/tui.tsx",
    "plugins/opencode2-sidebar/view.ts",
    *NEW_OPENCODE_PLUGINS,
)
PROJECT_RULES = (
    "plugins/opencode2/lib/agent-rules.d.mts",
    "plugins/opencode2/lib/agent-rules.mjs",
)
NEW_PROJECT_PLUGINS = (
    "plugins/opencode2/lib/project-context.mjs",
    "plugins/opencode2-sidebar/preference-browser.ts",
    "plugins/opencode2-sidebar/project-context.ts",
)
AGENT_STATUS = "plugins/opencode2/dpek-agent-status.js"
TRANSFER = "plugins/opencode2-sidebar/transfer.ts"
ARMS = ("A", "P")
METRICS = ("seconds", "total", "uncached", "tool_calls", "api_requests", "user_messages")


class ComponentError(ValueError):
    """Public diagnostics. Never echo paths or arbitrary text read from the kits."""


def flags(component, block=None):
    seed, rep = SETTINGS[component]
    cases, models = targets.CASES, targets.MODELS
    if block:
        cases, models = [block[0]], [block[1]]
    return ["--dialogue", "--cases", ",".join(cases), "--arms", "A,P", "--models", ",".join(models),
            "--reps", str(rep), "--seed", str(seed), "--workers", "4", "--timeout", "375", "--cli-output"]


def pack_files(kit):
    """Relative paths and digests only. Never include the contents or paths outside pack."""
    pack = kit / "pack"
    if pack.is_symlink() or not all((pack / name).is_dir() for name in TEXT):
        raise ComponentError("Both inputs need a built pack with agents and skills.")
    files = {}
    for entry in pack.rglob("*"):
        if entry.is_symlink() or not (entry.is_file() or entry.is_dir()):
            raise ComponentError("The installed pack must contain regular files and directories.")
        if entry.is_file():
            files[entry.relative_to(pack).as_posix()] = hashlib.sha256(entry.read_bytes()).hexdigest()
    return files


def pack_digest(files):
    """Reproduce run.digest_tree offline, including its relative path ordering."""
    if not isinstance(files, dict) or not all(any(k.startswith(tree + "/") for k in files) for tree in TEXT):
        raise ComponentError("The manifest needs both agent and skill files.")
    digest = hashlib.sha256()
    for path in sorted(files, key=Path):
        if (not path or path.startswith("/") or Path(path).as_posix() != path or ".." in Path(path).parts
                or "\x00" in path or "\\" in path or not targets.sha256(files[path])):
            raise ComponentError("Invalid pack manifest.")
        digest.update(path.encode() + b"\0")
        digest.update(bytes.fromhex(files[path]))
    return digest.hexdigest()


def file_pairs(manifest, names, missing):
    """Record both digests for each exact file, without allowing a whole directory."""
    try:
        return {name: {side: manifest[side][name] for side in ("previous", "current")} for name in names}
    except KeyError:
        raise ComponentError(missing) from None


def run_state_files(manifest):
    return file_pairs(manifest, RUN_STATE, "The run-state comparison needs both plugins in both builds.")


def story_pr_files(manifest):
    return file_pairs(manifest, STORY_PR, "The story-pr comparison needs both templates in both builds.")


def opencode_plugin_files(manifest):
    """Keep the original comparison usable while requiring a complete project-context bundle."""
    old, new = manifest["previous"], manifest["current"]
    names, added = OPENCODE_PLUGINS, NEW_OPENCODE_PLUGINS
    handover = TRANSFER in old or TRANSFER in new or old.get(AGENT_STATUS) != new.get(AGENT_STATUS)
    if (handover or any(name in old or name in new for name in NEW_PROJECT_PLUGINS)
            or any(old.get(name) != new.get(name) for name in PROJECT_RULES)):
        names += PROJECT_RULES + NEW_PROJECT_PLUGINS
        added += NEW_PROJECT_PLUGINS
    if handover:
        names += (AGENT_STATUS, TRANSFER)
        added += (TRANSFER,)
    if {name for name in names if name not in old} != set(added) or any(name not in new for name in names):
        raise ComponentError("The OpenCode plugin files do not match a supported layout.")
    return {name: {"previous": old.get(name), "current": new[name]} for name in names}


def included_files(manifest):
    return {key: manifest[key] for key in ("run_state", "story_pr", "opencode_plugins") if key in manifest}


def identities(manifest):
    old, new = manifest.get("previous"), manifest.get("current")
    old_hash, new_hash = pack_digest(old), pack_digest(new)
    runtime = {"CHANGELOG.md"}
    if "run_state" in manifest:
        if manifest["run_state"] != run_state_files(manifest):
            raise ComponentError("The run-state digests do not match the two installed plugins.")
        runtime.update(RUN_STATE)
    if "story_pr" in manifest:
        if manifest["story_pr"] != story_pr_files(manifest):
            raise ComponentError("The story-pr digests do not match the two installed templates.")
        runtime.update(STORY_PR)
    if "opencode_plugins" in manifest:
        if manifest["opencode_plugins"] != opencode_plugin_files(manifest):
            raise ComponentError("The OpenCode digests do not match the installed plugin files.")
        runtime.update(manifest["opencode_plugins"])

    def fixed(files):
        return {k: v for k, v in files.items() if k not in runtime and k.split("/")[0] not in TEXT}
    if fixed(old) != fixed(new):
        raise ComponentError("The two builds differ outside the components being compared.")
    middle = {k: v for k, v in old.items() if k not in runtime}
    middle.update({k: new[k] for k in runtime if k in new})
    return old_hash, pack_digest(middle), new_hash


def verify_manifest(component, manifest, kits, pinned):
    if component not in SETTINGS:
        raise ComponentError("Expected a CLI or agent comparison.")
    old, mixed, new = identities(manifest)
    expected = (old, mixed) if component == "cli" else (mixed, new)
    if (old != pinned["pack_sha256"] or any(not isinstance(kits.get(k), dict) for k in ARMS)
            or tuple(kits[k].get("pack_sha256") for k in ARMS) != expected):
        raise ComponentError("The pack identities do not match the recorded input files.")


def save_manifest(directory, manifest):
    with (directory / "components.json").open("x", encoding="utf-8") as file:
        json.dump(manifest, file, sort_keys=True, indent=2)
        file.write("\n")


@contextmanager
def pair(component, previous, current, *, include_run_state=False, include_story_pr=False,
         include_opencode_plugins=False):
    """The middle kit uses the candidate CLI with both 1.4.0 text trees intact."""
    manifest = {"previous": pack_files(previous), "current": pack_files(current)}
    if include_run_state:
        manifest["run_state"] = run_state_files(manifest)
    if include_story_pr:
        manifest["story_pr"] = story_pr_files(manifest)
    if include_opencode_plugins:
        manifest["opencode_plugins"] = opencode_plugin_files(manifest)
    _, mixed, new = identities(manifest)
    if component == "cli":
        changed = run.digest_tree(current / "dist") != run.digest_tree(previous / "dist")
    else:
        changed = mixed != new
    if not changed:
        raise ComponentError("The selected component has no difference to measure.")
    with tempfile.TemporaryDirectory(prefix="dpek-bench-control-") as temp:
        middle = Path(temp)
        for name in ("package.json", "dist", "node_modules"):
            (middle / name).symlink_to((current / name).resolve(strict=True))
        shutil.copytree(current / "pack", middle / "pack",
                        ignore=lambda root, _: TEXT if Path(root) == current / "pack" else ())
        for name in TEXT:
            shutil.copytree(previous / "pack" / name, middle / "pack" / name)
        sandbox.check_kit(middle)
        if run.digest_tree(middle / "pack") != mixed:
            raise ComponentError("The control does not match the previous agent and skills.")
        left, right = (previous, middle) if component == "cli" else (middle, current)
        yield left, right, manifest


def collection(directory, registration, pinned):
    """Only a completed, identified two-arm collection can supply a retry."""
    if directory.is_symlink() or any((directory / f).is_symlink() for f in ("design.json", "components.json")):
        raise ComponentError("Unexpected link in the component collection.")
    design = targets.read_object(directory / "design.json")
    keys = targets.plan_keys(registration)
    _, actual, records, issues = summarize.load_run(directory)
    if (issues or actual != keys or set(records) != keys
            or any(design.get(k) != v for k, v in registration.items())
            or design.get("explicit_ci_scope", False) is not False
            or design.get("client") != "OpenCode" or design.get("client_version") != targets.CLIENT_VERSION
            or not isinstance(design.get("kits"), dict) or set(design["kits"]) != {"A", "P"}):
        raise ComponentError("The component collection is unverified or incomplete.")
    kind = "cli" if registration["seed"] == SETTINGS["cli"][0] else "agent"
    manifest = targets.read_object(directory / "components.json")
    verify_manifest(kind, manifest, design["kits"], pinned)
    design["component_manifest"] = manifest
    return targets.Batch(design, keys, records, Counter())


def replacements(root, primary, plan, pinned):
    if not root.exists():
        return {}
    found = {}
    expected = {targets.result_name(key).removesuffix("-P"): key[:3] for key in primary.keys if key[3] == "P"}
    for folder in sorted(root.iterdir()):
        block = expected.get(folder.name)
        if (not block or folder.is_symlink() or not folder.is_dir()
                or not any(infrastructure(primary.unique((*block, a))) for a in ARMS)):
            raise ComponentError("Invalid component retry.")
        batch = collection(folder / "results", plan(block), pinned)
        if (batch.design["kits"] != primary.design["kits"]
                or batch.design["component_manifest"] != primary.design["component_manifest"]):
            raise ComponentError("The retry used different builds.")
        found[block] = batch
    return found


def infrastructure(row):
    return (row.get("status") == "INFRA" and isinstance(row.get("infra"), str)
            and bool(row["infra"].strip()))


def report(component, primary, retries, pinned):
    """Two descriptive comparisons. A control never contributes to a release verdict."""
    if retries and any(run.quota_observed(row)
                       for rows in primary.records.values() for row in rows):
        raise ComponentError("A quota error precludes retries.")
    kits = primary.design["kits"]
    a, p = (kits[k] for k in ARMS)
    if (not all(isinstance(k, dict) and isinstance(k.get("version"), str) and k["version"]
                and all(targets.sha256(k.get(f)) for f in ("cli_sha256", "run_sha256", "dist_sha256", "pack_sha256"))
                for k in (a, p)) or
            component == "cli" and (a != pinned or a["dist_sha256"] == p["dist_sha256"]) or
            component == "agent" and (a["pack_sha256"] == p["pack_sha256"] or any(
                a[k] != p[k] for k in ("version", "cli_sha256", "run_sha256", "dist_sha256")))):
        raise ComponentError("Unexpected component identities.")
    blocks, missing, details, issues = targets.verify_arms(primary, retries, targets.CLIENT_VERSION, ARMS)
    observations = {}
    for arm in ARMS:
        rows = [b[arm] for b in blocks.values()]
        attempts = [(batch.unique(k), batch.design) for batch in (primary, *retries.values())
                    for k in sorted(batch.keys) if k[3] == arm]
        observations[arm] = {
            "attempts": len(attempts), "infra": sum(infrastructure(r) for r, _ in attempts),
            "failures_in_all_attempts": sum(r["status"] == "FAIL" for r, _ in attempts),
            "quota_errors": sum(r.get("infra") == "quota" or r.get("quota_error") is True
                                for r, _ in attempts),
            "early_in_all_attempts": sum(targets.early(r) is True for r, _ in attempts),
            "unknown_timing_in_all_attempts": sum(targets.early(r) is None for r, _ in attempts),
            "permissions": targets.permission_report(attempts),
            "full": sum(r["status"] == "PASS" for r in rows),
            "technical": sum(summarize.delivery(r)["technical_delivery"] is True for r in rows),
        }
    return {"component": component, "verified_pairs": len(blocks), "arms": observations, "issues": dict(issues),
            "excluded": missing, "replacements": details,
            "comparisons": {level: targets.comparisons(targets.comparison(blocks, "A", level=level), METRICS)
                            for level in ("technical", "full")}}
