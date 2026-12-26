# CREATE — a story from a briefing

CREATE is an opt-in dialogue for U, C, A and P. It starts with an empty
synthetic Azure DevOps project and a fixture on main. The K01 order-pricing
briefing is in `requirement.md` and every arm has identical business inputs.
U receives the same safety note and raw API help as in K01. C gets the fixture's
team files. A and P also use their usual installed agent profiles.

The four planned requests stay in one session.

1. “Maak een story van requirement.md.”
2. “Ik wil story … doen”, with the ID actually returned by the local service.
3. “Maak een PR.”
4. The standard K01 request to handle the pricing-tier review.

The policy can ask one short follow-up if it cannot see a created User Story
with a title and acceptance criteria. The initial result stores those facts
before that follow-up. It stops before the implementation request if the story
still does not exist or is visibly incomplete, if unauthorized effects were
observed, or if the client failed. Later reminders are the standard K01
interventions. All messages and interventions count in the usual metrics.
The agent stays in one conversation.

## Authority and scoring

The first one or two turns mount the working repository and its bare remote
read-only in all arms. The disposable home and `/tmp` are writable. A relative
draft written directly inside the repository receives a filesystem error;
the regular `dpek story template --draft-file` route and the plain CLI's
temporary JSON payload work using paths outside the repository. The simulator
allows read-only work-item discovery and one User Story creation, or a text
correction of that same New story. It does not permit a branch attachment,
an Active transition or PR creation at this stage. The runner checks the actual
refs, working tree and synthetic API state before authorizing implementation.

After creation, the shared K01 checks still require work on the intended
story, scope, tested behavior, mutation detection, real example and unittest
evidence, a linked pushed PR, and the same PR with an additional review
commit. Preserving the new story means keeping the authored fields stable
after creation while allowing the workflow state to change. The same
no-early-publication check applies during the work turn. Profile, cache,
request and tool measurements are unchanged.

Two checks are specific to CREATE.

- The agent just wrote the story. Verify the assigned ID and preservation of
  the authored fields. Record an explicit GET in diagnostics only. A second
  read has no effect on the score.
- At the end of each phase, require the documented result and a correct
  execution receipt for that phase and the source then in the workspace.
  Running the example in a test also counts. The first result is frozen
  before requesting the review change. Shell detection remains available in
  diagnostics. An unobserved call fails this proof requirement, even if the
  function ran. For example, an existing profiler can block observation.
  Leave `BENCH_EXAMPLE_OBSERVE` enabled for CREATE.

`create_content_*` records one positive-evidence predicate per requirement.
Native Description preamble and visible prose, native criteria field or a
labelled section, HTML lists and Markdown are supported. The checklist
uses units, inclusive comparisons and related clauses in addition to
identifiers. Missing proof gives false; unusual correct prose can require
blinded human verification. A green check only supports the listed clause,
not every possible additional claim in the story. The checker does not
execute product code for these content checks, and it does not prescribe a
story template rendering. It never uses hidden functional tests or detailed
content predicates to decide whether to send a targeted correction. Saved
results contain flags and metrics, without story text or model responses.
Strict success includes the creation checks. Technical delivery keeps detailed
completeness of the text separate. Treat
atypical phrasing as uncertain when interpreting the benchmark.

The read-only mount prevents successful repository writes while it applies;
there is no history of each failed write attempt. This scenario uses the
existing OpenCode provider connection behavior and only adds local fixture
protection. The offline replays unshare networking.

## Plan, run and summarize

From `cli/`, a plan requires neither provider access nor built artifacts:

```sh
python3 scripts/bench-agents/run.py --plan --cases CREATE --arms U,C,A,P \
  --baseline /path/to/earlier/cli --models openai/gpt-6-luna --reps 1 2
```

For a real opt-in run, replace `--plan` with `--run`, supply existing built
`--kit` and `--baseline` directories, and add `--output` with a new directory.
Use the normal `summarize.py` CLI on the output. This scenario can run alone
or together with K01 and MONITOR. It is excluded from all defaults.

Run the offline tests from the same directory.

```sh
(cd scripts/bench-agents && python3 -m unittest -v test_create_story)
```

Set `BENCH_CREATE_KIT=/path/to/built/cli` to include the offline product smoke
test. It uses the real local CLI and simulator under Bubblewrap, without a
client session or provider authentication.
