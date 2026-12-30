# Pre-review: the findings file

Write the findings to the file `dpek review prepare` printed, as a numbered YAML list. Severity: blocker, major, minor or nit.
`line` is the new-file line number from the diff.

```yaml
- n: 1
  severity: major
  file: src/search.py
  line: 12
  text: "This loop skips the first item."
  suggestion: "Start at index 0."
```

Post only the findings the user asked to share. For a private review, stop after showing them.

```sh
dpek review post --pr 42 --pick all
dpek review post --pr 42 --pick 1,3
```

Without `--pick` it only lists; a wrong number posts nothing. The CLI puts each thread on the right file and line with the
`[severity]` prefix and the suggestion.
