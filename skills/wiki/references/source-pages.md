# Wiki pages from source files

When the user names pages (or a whole wiki) and repositories, folders or files to take the context from:

```sh
dpek wiki update start --project test-project --wiki test-project.wiki --path "/Runbooks/Order export" --sources-file sources.json
```

New pages (a page tree that is not there yet): first show the tree (titles and paths) as one question with the choices, publish only after the answer; never publish a structure the user did not see.

`sources.json` is `[{"project":"test-project","repo":"orders-ingest","path":"/docs"}]` (add `"local": "<folder of the clone>"` for a clone). Then follow the
TASK.md in the answer's `dir`: edit the files under `pages/`, check with `dpek wiki update diff --id <id>`. Publish (at once when the
user asked for the wiki, else after a yes): `dpek wiki update apply --id <id> --path "/Runbooks/Order export"`. A conflict means the page changed meanwhile:
nothing was written.

The CLI fills wiki selection, page lookup, the page version (no overwrite of a newer edit), the diff and creation of a new page
when it does not exist.

Rules: only change pages the user named. Put prose in a file, never inline.
