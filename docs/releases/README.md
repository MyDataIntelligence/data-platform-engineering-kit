# DPEK release notes

**[CLI 1.8.3](1.8.3.md)** · [Install or update](../../README.md#install) · [VS Code 1.2.0](../../vscode/README.md) · [English changelog](../../CHANGELOG.md)

## Wat verandert er voor mij?

| Als je dit wilt doen | Lees dan |
| --- | --- |
| Je featurebranch vanaf je pc uitrollen | [1.8.3](1.8.3.md) ondersteunt meer stappen en legt uit wat je na het bijwerken eerst controleert. |
| Een testresultaat vastleggen en een reviewer antwoorden in één opdracht | [1.8.2](1.8.2.md) laat zien hoe je beide acties vooraf controleert en na een onderbreking alleen het ontbrekende deel doet. |
| Een mislukte build onderzoeken of na een push de discussie volgen | [1.8.2](1.8.2.md) gebruikt de foutinformatie die je al hebt en kan een korte discussie direct tonen. |
| Een pipeline bekijken of met een collega dezelfde PR aanpassen | [1.8.1](1.8.1.md) voorkomt een onbedoelde start en beschermt gelijktijdige lokale wijzigingen met dezelfde configuratie. |
| Lokaal controleren wat je gaat uitrollen | [1.8.0](1.8.0.md) beschrijft de keuze tussen lokaal en online uitvoeren en het terugvinden van een run. |

Bekijk je CLI-versie met `dpek --version`. Met `dpek update --check` zie je of er een update is. Met `dpek update` installeer je die. De VS Code-extensie heeft een eigen versienummer.

De [metingen van CLI 1.8.2](../benchmarks/1.8.2/README.md) vergelijken opdrachten met gesimuleerde diensten. De [agentproef met 1.7.7](../benchmarks/round-16/README.md) meet ook hoeveel tijd, berichten en tokens een hele taak kost.

## All releases

Choose the CLI version you use. Each release has its own notes. Most are in Dutch. For a short English summary, see the [changelog](../../CHANGELOG.md) used by `dpek update`.

| Topic | Versions, newest first |
| --- | --- |
| Stories, reviews and delivery | [1.8.3](1.8.3.md) · [1.8.2](1.8.2.md) · [1.8.1](1.8.1.md) · [1.8.0](1.8.0.md) |
| Test suggestions and review feedback | [1.7.7](1.7.7.md) · [1.7.6](1.7.6.md) · [1.7.5](1.7.5.md) · [1.7.4](1.7.4.md) · [1.7.3](1.7.3.md) · [1.7.2](1.7.2.md) · [1.7.1](1.7.1.md) · [1.7.0](1.7.0.md) |
| Sonar checks before publishing | [1.6.1](1.6.1.md) · [1.6.0](1.6.0.md) |
| Guided workshops | [1.5.0](1.5.0.md) |
| PRs across repositories | [1.4.0](1.4.0.md) |
| Story and PR workflows | [1.3.1](1.3.1.md) · [1.3.0](1.3.0.md) |
| Team workshops | [1.2.1](1.2.1.md) · [1.2.0](1.2.0.md) |
| Personal preferences | [1.1.2](1.1.2.md) · [1.1.1](1.1.1.md) · [1.1.0](1.1.0.md) |
| First DPEK releases | [1.0.9](1.0.9.md) · [1.0.8](1.0.8.md) · [1.0.7](1.0.7.md) · [1.0.6](1.0.6.md) · [1.0.5](1.0.5.md) · [1.0.4](1.0.4.md) · [1.0.3](1.0.3.md) · [1.0.2](1.0.2.md) · [1.0.1](1.0.1.md) · [1.0.0](1.0.0.md) |

Releases before DPEK 1.0.0 are in the former aihub repository under `docs/releases/`. See the [migration guide](../../README.md#coming-from-aihub). Maintainers can review the [first release setup](../first-release.md) and [local release checks](../release-local.md).
