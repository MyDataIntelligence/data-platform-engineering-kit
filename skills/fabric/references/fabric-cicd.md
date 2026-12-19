# fabric-cicd first

Deploy code for Fabric items (a release pipeline, a `deploy.py`, a `parameter.yml`) uses Microsoft's package [fabric-cicd](https://microsoft.github.io/fabric-cicd/latest/). Before writing code that rewrites item files, looks up ids, filters items or deletes items, check what fabric-cicd already does:

```sh
dpek fabric cicd --need "<what has to happen, in the user's words>"
```

It answers with the fabric-cicd parameter, function or feature flag for the need (with the docs link and the version that has it), and what this repository uses now: the pinned version, `parameter.yml` and its sections, `config.yml`, feature flags, and lines of the deploy code that do by hand what fabric-cicd does.

## Rule
1. fabric-cicd first: a `parameter.yml` entry or a flag, not a Python `re.sub`/`str.replace`/JSON edit in the deploy script.
2. Custom code only for what fabric-cicd cannot do (the item-types page says "find_replace not applied", or the docs have no feature for it). Say so in the PR with the doc link and the version.
3. A feature of a newer version than the repository pins: propose raising the pin (one line, with the changelog), do not rebuild it.
4. Hand-made code that fabric-cicd covers, in a change or a review: point it out with the replacement.

## Example: a notebook's default lakehouse per environment

The lakehouse id and its workspace id in `notebook-content.py` point to the source workspace. In `parameter.yml` (next to the item folders):

```yaml
find_replace:
  - find_value: "aaaaaaaa-1111-2222-3333-444444444444"   # default_lakehouse in the file
    replace_value:
      _ALL_: "$items.Lakehouse.lh_sales.$id"            # the lakehouse of the TARGET workspace
    item_type: "Notebook"
    file_path: "**/notebook-content.py"
  - find_value: "bbbbbbbb-1111-2222-3333-444444444444"   # default_lakehouse_workspace_id in the file
    replace_value:
      _ALL_: "$workspace.$id"
    item_type: "Notebook"
    file_path: "**/notebook-content.py"
```

`$items.<ItemType>.<ItemName>.$id` is an item of the target workspace; `$workspace.<WorkspaceName>.$items...` only for another workspace. Per environment instead of `_ALL_`: one key per environment name (`TST:`, `ACC:`), as the deploy passes it.

## What fabric-cicd does (docs of v1.5.0, 2026-12-02)

| Need | fabric-cicd |
|---|---|
| Replace a text (id, name, url, connection string) per environment | `parameter.yml` `find_replace`: `find_value` (literal, or regex with `is_regex` and capture group 1), `replace_value` per environment or `_ALL_`, `ignore_case`; filters `item_type`, `item_name`, `file_path` (globs) |
| One value in a JSON/YAML item file (pipeline activity, schedule) | `key_value_replace` with `find_key` as JSONPath |
| The id of an item or workspace in the target environment | `$items.<ItemType>.<ItemName>.$id` (also `$sqlendpoint`, `$sqlendpointid`, `$sqlendpointfqdn` 1.5.0, `$queryserviceuri`), `$workspace.$id`, `$workspace.$name`, `$workspace.$name_encoded` (1.1.0), `$workspace.<Name>.$id`, `$workspace.<Name>.$items...` |
| A value from a pipeline variable | `$ENV:<NAME>` with flag `enable_environment_variable_replacement` |
| Split parameter.yml | `extend: ["./templates/x.yml"]` |
| Spark pool of an Environment | `spark_pool` |
| Semantic model connection per environment | `semantic_model_binding` (`enable_strict_semantic_model_binding` 1.5.0 fails the deploy on a failed binding) |
| Only some items or types | `item_type_in_scope`, `item_name_exclude_regex`; experimental: `items_to_include`, `folder_path_exclude_regex`, `folder_path_to_include` |
| Only what changed in git | `get_changed_items()` into `items_to_include` |
| Delete items no longer in the repo | `unpublish_all_orphan_items`; data items only with `enable_<type>_unpublish`; `enable_hard_delete` |
| Settings per environment in one file | `deploy_with_config("config.yml", ...)`: `core`, `publish`, `unpublish`, `features`, `constants`; `config_override`; or `fab deploy` |
| Shortcuts, lakehouse/warehouse definition | `enable_shortcut_publish`, `enable_lakehouse_definition_publish`, `enable_warehouse_definition_publish` (1.5.0) |
| Logs, results, retries, order | `change_log_level("DEBUG")`, `enable_response_collection`, built-in retries (`FABRIC_CICD_RETRY_API_MAX_DURATION_SECONDS`), built-in dependency order |
| Sign-in | `token_credential` is required since 1.0.0 (AzureCliCredential, ClientSecretCredential, ManagedIdentityCredential) |

Same-workspace references by logical id are re-pointed by fabric-cicd itself. Not parameterized (`find_replace` not applied): Environment, Eventhouse, KQLDatabase, SQLDatabase, Warehouse, CosmosDBDatabase, MLExperiment, MountedDataFactory, Activator. Details per type: [item types](https://microsoft.github.io/fabric-cicd/latest/reference/item_types/).
