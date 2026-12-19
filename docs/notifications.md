# Notifications

Nederlands: [hieronder](#nederlands).

## Contents

- [What you get](#what-you-get)
- [On from the install](#on-from-the-install)
- [Buttons and what a click may do](#buttons-and-what-a-click-may-do)
- [Do Not Disturb](#do-not-disturb)
- [Teams](#teams)
- [Settings](#settings)
- [Nederlands](#nederlands)

## What you get

`dpek watch --mine --notify` (on by default on Windows, see below) shows a Windows toast for what needs you, in three
levels:

| Level | When | How |
|---|---|---|
| 1 now | an agent waits for your answer or approval; your own build is red; a run you asked to follow failed | urgent toast (stays until you handle it, a sound; on Windows 11 it can pass Do Not Disturb), also to Teams when that is on |
| 2 today | review requested, @mention, reply to your comment, policy failed on your PR, a followed run green, your PR green and approved, the watcher could not read for 30 minutes | normal banner, soft sound, at most one toast per 2 minutes (bundled) |
| 3 info | everything else (`dpek watch config --notify all`) | no banner: only in the action centre and the editor's chip |

A new state of the same run, pull request or chat replaces its old toast instead of stacking; when a chat stops waiting
(you answered in the chat, or it ended) its "Agent wacht" toast is taken away at the watcher's next look. Level 1 is
urgent on Windows 11 (build 22546 and later) and a reminder toast on older Windows. Every event is also in
`dpek watch events` and in `.git/dpek/events.log`.

An agent that waits is read from the opencode plugin's status files (`<config home>/sessions/*.agent.json`), at every
look of the watcher (every 2 minutes), also while Azure DevOps cannot be read.

## On from the install

On Windows `dpek skills install` (and the first dpek command in a clone of an Azure DevOps repository after it)
switches `watch --mine --notify` on once: it starts at logon for your user (`HKCU\...\Run`, no admin rights) and runs
now, and it registers the `dpek://` handler and the dpek identity of the toasts (`HKCU\Software\Classes\AppUserModelId\dpek`).
It says so in one line. Off: `dpek watch --remove-at-logon` (remembered: nothing switches it on again by itself; on
again: `dpek watch --mine --notify --at-logon`). Not on CI, not on macOS or Linux. Teams stays off until you give it
a webhook. A `watch --mine` that already runs without notifications is restarted with them. If switching on fails, dpek
tries again an hour later.

`dpek watch status` says whether the watcher runs, whether it starts at logon, whether Windows lets dpek's toasts
through (Settings > System > Notifications > dpek), the PowerShell language mode (Constrained Language blocks the toasts:
use Teams there), and Teams.

## Buttons and what a click may do

| Toast | Buttons | Right-click |
|---|---|---|
| Agent waits, with choices | `1 · <choice>` ... up to 3, Open chat | Stil 1 uur, Later |
| Agent waits for approval or free text | Open chat, Later | Stil 1 uur |
| Your build is red | Fix (the `/fix` chat), Herstart (`dpek pipeline run-again --run <id>`), Logs (a terminal with `dpek pipeline logs --run <id> --failed`) | Stil 1 uur, Later |
| Policy failed on your PR | Opnieuw in de rij (`dpek pr requeue`), Open PR | Stil 1 uur, Later |
| Review requested | Open PR, Leg uit (`/explain` in a chat) | Stil 1 uur, Later |

A choice is only sent while the chat still waits for the same question; else the toast says "Vraag is al veranderd".
An approval of an agent's permission is never given from a toast, and no toast completes, votes, approves a gate or
cancels a run. Later shows the same toast again after 30 minutes.

Each button is `dpek://act?event=<id>&do=<action>&n=<code>`: the code is 128 random bits stored with the event, valid
24 hours, each action once. A link that is not exactly that, an unknown event, a wrong, expired or used code, or an
action the event does not have is refused, and every click (also a refused one) is a line in the events log. What an
action works on (run, pull request, folder, question) comes from the event file dpek wrote, never from the link: a web
page or a mail that opens a `dpek://` link can do nothing.

## Do Not Disturb

Screen sharing and full-screen apps switch Do Not Disturb on, which hides banners. Let dpek through once:
Settings > System > Notifications > Do not disturb > Set priority notifications > Add apps > dpek. (Windows 11; the app
is listed after the first dpek toast.) Level-1 toasts are urgent: with "Allow urgent notifications" for dpek they also
pass Do Not Disturb.

## Teams

One way: level-1 events (and the level-2 kinds you list in `watch.json` `teams`) also go to a Teams chat as a card with
a title, what, where and web buttons (PR, run). Never a `dpek://` link, never a code.

1. In Teams open the **Workflows** app.
2. Choose the template **Send webhook alerts to a chat**.
3. Pick the chat (your chat with the Flow bot is fine), create it, and copy the URL it shows.
4. `dpek watch teams --webhook "<url>"`, then `dpek watch teams --test`: it says whether the test card arrived.

The URL is a secret (whoever has it posts in that chat): dpek keeps it only in your config home (`teams.json`, only
your user may read it), shows it masked, never in a log or an event. At most 25 cards per 5 minutes. After 3 failures in
a row Teams pauses: one toast "Teams-kanaal werkt niet: <reason>", a line in `dpek status` and `dpek watch status`;
`dpek watch teams --test` resumes it when it works. Off: `dpek watch teams --off`.

## Settings

`<config home>/watch.json`:

```json
{ "notify": "needed", "levels": { "vote": 2, "review": 1 }, "teams": ["review", "mention"] }
```

`notify`: `all` (also level 3), `needed` (the default), `off`. `levels`: per kind its level (kinds: agent, build,
run-failed, review, mention, workitem-mention, reply, policy, run-ok, ready, unread, followed, thread, vote, pr).
`teams`: level-2 kinds that also go to Teams. `dpek watch quiet --for 1h`: no banners (a level-1 toast still goes to
the action centre).

## Nederlands

**Wat je krijgt.** `dpek watch --mine --notify` laat een Windows-melding zien voor wat jou nodig heeft, in drie niveaus:
1 *nu* (een agent wacht op je antwoord of goedkeuring, je eigen build is rood, een run die je volgt faalde: dringend,
blijft staan, met geluid, ook naar Teams), 2 *vandaag* (review gevraagd, vermelding, antwoord op je comment, policy faalt,
gevolgde run groen, PR groen en goedgekeurd: gewone banner, hooguit één per 2 minuten) en 3 *info* (alleen in het
meldingencentrum). Een nieuwe stand van dezelfde run, PR of chat vervangt de oude melding.

**Aan vanaf de installatie.** Op Windows zet `dpek skills install` (of het eerste dpek-commando daarna in een clone)
`watch --mine --notify` één keer aan: start bij aanmelden en draait meteen. Uit: `dpek watch --remove-at-logon` (dat
wordt onthouden). `dpek watch status` laat zien of de watcher draait, of Windows de meldingen van dpek doorlaat en of
PowerShell ze mag maken.

**Knoppen.** Een keuze van een wachtende agent (`1 · <keuze>`), Open chat, Fix, Herstart, Logs, Opnieuw in de rij, Open
PR, Leg uit; rechtsklik: Stil 1 uur, Later (over 30 minuten opnieuw). Elke knop heeft een eigen code (24 uur geldig,
één keer per actie); een link zonder geldige code wordt geweigerd en gelogd. Nooit iets onomkeerbaars: geen PR afronden,
stemmen, goedkeuren of annuleren.

**Niet storen.** Bij scherm delen of volledig scherm staat Niet storen aan. Zet dpek één keer op de prioriteitslijst:
Instellingen > Systeem > Meldingen > Niet storen > Prioriteitsmeldingen instellen > Apps toevoegen > dpek.

**Teams instellen.**

1. Open in Teams de app **Workflows**.
2. Kies de sjabloon **Send webhook alerts to a chat** (Webhook-waarschuwingen naar een chat sturen).
3. Kies de chat (je chat met de Flow-bot kan), maak hem aan en kopieer de URL die je krijgt.
4. `dpek watch teams --webhook "<url>"` en daarna `dpek watch teams --test`: je ziet of het testbericht aankwam.

De URL is geheim: dpek bewaart hem alleen in je eigen configmap, toont hem gemaskeerd en zet hem nooit in een log. Na 3
mislukte berichten op rij pauzeert Teams (één melding "Teams-kanaal werkt niet: <reden>"); `dpek watch teams --test`
zet het weer aan. Uit: `dpek watch teams --off`.
