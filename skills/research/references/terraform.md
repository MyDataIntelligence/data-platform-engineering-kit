# Terraform: find and explain, never run it, never apply

The user asks where a resource, module, group or service principal is defined, what a pull request's plan does, or which
pipeline applies it. Data Platform Engineering Kit reads; the pipeline applies, after a person approves.

1. Where: `dpek tf where` in the repository (folders, Terraform version, providers from the lock file, the state per
   environment, the environments, the pipeline that applies it). A name: `dpek tf where <name>` searches this repository
   and the local clones. Files only: no login, no terraform. Not cloned: `dpek repos clone --name <repository>` (skill `repos`).
2. What a pull request does: `dpek tf plan --pr <id>` reads the plan the PR build already made. It says VEROUDERD when the
   build is of an older commit: then wait for the new build. One line explained: `dpek tf explain <address>`.
3. Answer in the fixed order: what disappears or is replaced, then access and identity, then the rest as numbers. Use only
   what dpek printed: never a value it did not show, never a line of the log.
4. Who am I: `dpek tf whoami` (who is signed in, the subscription, whether a write role was found, what is not checked).
   Never call an account read-only: dpek cannot know that.

Never:
- run `terraform`, `tofu` or `terragrunt`, also not `fmt`, `init` or `validate`, also not inside a script;
- read `*.tfstate*`, `*.tfplan`, `.terraform/` or a `*.tfvars` that git does not track (state and plans hold secrets);
- complete or auto-complete a pull request of a Terraform repository: merging is applying, only a person does that;
- start a pipeline with an apply or destroy step without the user's yes for that one start (`--allow-apply`), and never pass
  it parameters;
- make or show a secret (`az ad sp create-for-rbac`, `az keyvault secret show`, `az account get-access-token`, ...).

No plan step in the PR build: say so and suggest the team adds one; a plan the pipeline does not print cannot be read.
Never invent file names, resource names or plan output.
