# tampermonkey-scripts

Personal userscripts for YouTube and for the Riot Games OAuth flow, plus the lint
and test setup that keeps them honest.

Each script is a single self-contained file. There is no build step, so the file
installed in Tampermonkey is exactly the file in this repository.

## Install

With [Tampermonkey](https://www.tampermonkey.net/) installed, open the raw link of
a script and confirm the install prompt:

- [youtube-tab-sorter.user.js](https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-tab-sorter.user.js)
- [youtube-playback-speed.user.js](https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-playback-speed.user.js)
- [riot-fb-oauth-auto.user.js](https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/riot-fb-oauth-auto.user.js)
- [riot-google-oauth-auto.user.js](https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/riot-google-oauth-auto.user.js)

Updates are pulled from `main` through `@updateURL`, so a change only reaches the
browser once it is pushed **and** `@version` has been bumped.

## The scripts

### youtube-tab-sorter

Tracks every YouTube video you open and lists them in a floating panel, sorted by
duration, so a watch list can be drained shortest-first. Durations, titles and
channels missing from the player are filled in by scraping the watch page in the
background; the queue lives in shared storage, so it survives navigation and is
picked up by whichever tab is still open.

| Shortcut | Action |
| --- | --- |
| `Shift`+`N` | Next video, and remove the current one from the list |
| `Ctrl`+`N` | Next video, keep the current one in the list |
| `Shift`+`P` | Previous video |
| `Escape` | Close the panel |

The dot on the toggle button is green when the current video is tracked, red when
it is not, gray off a video page. Shift-clicking the refresh button re-fetches
every entry instead of only the incomplete ones. Set `DEBUG = true` near the top
of the file to see why a heuristic (autoplay, ad detection, a fetch) declined.

### youtube-playback-speed

`Shift`+`.` speeds the video up, `Shift`+`?` slows it down, one step per press
through the player's own rate list, with a brief on-screen bezel.

`?` rather than YouTube's native `<` on purpose: on a French AZERTY keyboard the
`<` character is unshifted, so holding Shift on that key produces `>` and the
native slow-down cannot be reached at all. `>` and `<` are accepted too, which
covers QWERTY. The trade-off is that `?` is YouTube's help shortcut, hence the
dialog dismissal in the script.

### riot-fb-oauth-auto, riot-google-oauth-auto

Click through the Facebook and Google consent screens of the Riot Games login,
then close the tab once `authenticate.riotgames.com` confirms the handshake.

These approve an OAuth consent on your behalf, so they only act on a request they
can verify: the flow parameters (`redirect_uri`, `app_domain`, `continue`, `next`)
are parsed (including Facebook's `params[redirect_uri]` wrapping), and their host
has to be `riotgames.com` or a subdomain of it. A URL
that merely mentions `riotgames` in a path or a lookalike host is refused. The
provider hides the request on later steps (the privacy interstitial, a password or
2FA prompt), so having seen a verified request is remembered per tab for ten
minutes, and the consent click needs that.

The success tab is closed only when the flow was driven by the script and the
panel shows no error, which means a login finished by hand, or a failure you need
to read, leaves the tab open.

Two things to know if they ever go quiet: a refusal is reported with
`console.debug` (enable Verbose in the devtools console), and if Riot moves its
callback to another domain the fix is to add that host to `RIOT_HOSTS`.

## Development

```bash
npm ci
npm run lint
npm test
```

`npm run lint` runs ESLint over the userscripts with the `GM_*` APIs declared as
globals; it is what catches an ungranted API or a leftover unused helper.

`npm test` runs the Node test runner. A userscript exports nothing, so
`test/userscript.mjs` lifts named top-level declarations straight out of the
source text and evaluates them with stubs injected for whatever the script
manager would have provided. The tests therefore run the shipped code, at the
cost of breaking loudly if a helper is renamed or re-indented.

`test/metadata.test.mjs` checks the metadata blocks themselves: required keys, a
semver `@version`, `@updateURL` and `@downloadURL` pointing at `main` and at the
file's own name, and every `GM_*` call covered by a `@grant`. That last set of
rules exists because those mistakes fail silently.

### Conventions

- User-facing strings are in French; code comments, commit messages and metadata
  are in English.
- Styles are set inline, per element, so YouTube's stylesheets cannot override
  them and no CSS has to be injected.
- Comments explain a constraint or a decision, not what the next line does. When
  a workaround exists because of something outside the code (a keyboard layout, a
  YouTube behaviour), that reason belongs in a comment so it is not "simplified"
  away later.
- Bump `@version` in the same commit as the change, otherwise nothing updates.
- Small helpers are duplicated between scripts on purpose. Sharing them would
  mean either a build step, which would stop the installed file from being the
  reviewed file, or an `@require` on a raw URL, which adds a network dependency
  to every page load. Neither is worth it for a handful of lines, so the price of
  the duplication is that a fix has to be applied in both places.

## License

[MIT](LICENSE)
