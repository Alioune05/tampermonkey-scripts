# tampermonkey-scripts

Personal userscripts for YouTube, WhatsApp Web, the Riot Games login and the
gdrive-secrets-sync consent screen, plus the lint and test setup that keeps them honest.

Each script is a single self-contained file. There is no build step, so the file
installed in Tampermonkey is exactly the file in this repository.

## Install

With [Tampermonkey](https://www.tampermonkey.net/) installed, open the raw link of
a script and confirm the install prompt:

- [youtube-tab-sorter.user.js](https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-tab-sorter.user.js)
- [youtube-playlist-sorter.user.js](https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-playlist-sorter.user.js)
- [youtube-playlist-auto-remove.user.js](https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-playlist-auto-remove.user.js)
- [youtube-playback-speed.user.js](https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-playback-speed.user.js)
- [youtube-ad-skip.user.js](https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-ad-skip.user.js)
- [youtube-no-hotkey-help.user.js](https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-no-hotkey-help.user.js)
- [whatsapp-mute-chats.user.js](https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/whatsapp-mute-chats.user.js)
- [riot-fb-oauth-auto.user.js](https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/riot-fb-oauth-auto.user.js)
- [riot-google-oauth-auto.user.js](https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/riot-google-oauth-auto.user.js)
- [gdrive-secrets-sync-oauth-auto.user.js](https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/gdrive-secrets-sync-oauth-auto.user.js)

Updates are pulled from `main` through `@updateURL`, so a change only reaches the
browser once it is pushed **and** `@version` has been bumped.

## The scripts

### youtube-tab-sorter

Tracks every YouTube video you open and lists them in a panel shaped like
YouTube's own playlist panel, sorted by duration, so a watch list can be drained
shortest-first.

On a watch page the panel sits in the column on the right, where a playlist
would, and folds the same way: folded, it shows the next video and where the
current one stands in the list. Next to a YouTube playlist it starts folded, so
two long lists are not stacked. In fullscreen a tab on the right edge, which
comes and goes with the player's controls, opens it as a full-height panel.
Anywhere else, a button in YouTube's top bar drops it down. Clicking a video in
it goes through YouTube's router, so fullscreen survives. Durations, titles and
channels missing from the player are filled in by scraping the watch page in the
background; the queue lives in shared storage, so it survives navigation and is
picked up by whichever tab is still open. Each video is stored under its own key:
with the whole list in one value, a tab writing back its stale copy erased the
videos other tabs had just added, so a batch of tabs opened at once lost some of
them, even after showing a green dot.

Every row has a handle on its left: dragging a video by it moves it anywhere in
the list and switches the panel to a manual order, which next, previous, autoplay
and the playlist export all follow. A video added afterwards is slotted before
the first one that lasts longer. The sort button cycles through shortest first,
longest first, and back to the saved manual order.

With the auto-close button on (next to autoplay), a tab opened in the background
closes itself once its video is in the list, so opening a batch of videos from the
feed leaves only the feed. A tab you have looked at, even briefly, stays open.

| Shortcut | Action |
| --- | --- |
| `Shift`+`N` | Next video, and remove the current one from the list |
| `Ctrl`+`N` | Next video, keep the current one in the list |
| `Shift`+`P` | Previous video |
| `Escape` | Close the panel in fullscreen or under the top bar |

A video is dropped from the list once the last 15% of it is left to play (at
least five seconds), and is not tracked again if you reopen it within 10 minutes: that is the outro, and
waiting for the end event misses every video left during the credits. The ids of
the videos watched that way are kept aside for those 10 minutes. Clicking the blue dot
on such a video puts it back in the list, and "Vider la liste" forgets them all. With autoplay on,
the next video starts half a second before the end, so the post-roll ad YouTube
plays once a video is over never gets a chance to show.

Moving to another video goes through YouTube's own router, the way its autoplay
does, so the page is not reloaded and fullscreen survives (a browser never lets a
page go back to fullscreen without a click). The router reads the details of a
`yt-navigate` event that a userscript's isolated world can't hand over, so a tiny
script injected into the page fires it. A real link click, then a plain reload,
remain as fallbacks.

Moving on to the next video does not rely on the media element's `ended` event
alone: seeking to the last frame with the arrow keys often does not fire it, and a
post-roll ad swallows it (the event belongs to the ad, and nothing fires again
once it is over). The player's own ENDED state is polled instead, and trusted only
when the clock, or that five-second retirement, confirms the video did reach its
end, so a state left over from the previous video cannot skip the next one.

The dot in the panel's header (on its buttons, and in the corner of the tab's icon) is green when the current video is tracked, blue when
it was already watched and is deliberately left out, red when it is neither, gray
off a video page. Set `DEBUG = true` near the top
of the file to see why a heuristic (autoplay, ad detection, a fetch) declined.

The playlist button sends the whole list, in panel order, to a playlist of the
signed-in account, sorts the whole playlist by duration the way the panel is
sorted, empties the list, then opens the playlist in a new tab. It lists the
account's playlists (the last one used comes first) and offers to merge into one
(add the videos it lacks, keep the rest), overwrite one (replace its content), or
create a new private one, named "YouTube Tab Sorter" unless renamed in the field.
A playlist deleted in the meantime is recreated. Only the videos sent are removed
from the list, and other tabs still on one of them don't put it back. It goes through YouTube's private API (the one the site calls itself),
since the public Data API needs an OAuth app, so a change on YouTube's side can
break it. Videos YouTube refuses (deleted, private) are skipped and counted.

The import button does the reverse: it adds to the list the videos of a playlist
it lacks, picked among the account's playlists, the playlist of the current page,
or a pasted link (any public or unlisted playlist works). Deleted and private
videos are skipped, and missing lengths are fetched by the usual sync. The same
import takes one click from YouTube itself: a button next to the playlist
panel's loop and shuffle buttons, and "Exporter vers Tab Sorter" under the
playlist page's own buttons, both reporting what was added in a toast. Mixes
are endless and generated on the fly, so they get neither.

Watching a playlist the list was sent to (`/watch?v=…&list=…`) leaves the script
passive: its videos are not added to the list, autoplay, Ctrl+N and Shift+P follow
the playlist instead of the list, and the dot turns purple. Shift+N removes the
current video from the playlist, then moves on to the playlist's next video.

While YouTube's queue plays, the script stops steering: a finished video is
still retired from the list, but YouTube moves on to the queue's next video, and
Shift+N, Ctrl+N and Shift+P are left to YouTube, so Shift+N follows the queue.

### youtube-playlist-sorter

On a playlist page, a button right under the header's Play all, save and share
buttons sorts the playlist by video duration, shortest first, or longest first
when it already is, so clicking it again flips the order. Should the header not
be found, it floats in the bottom-right corner instead. The playlist itself is
reordered on the account, through the same private API as the tab sorter's
export, so it only works on a playlist you own (Watch Later included). Deleted
and private videos have no length and go to the end; equal lengths keep their
order. Each entry is moved right after the one that should precede it, skipping
the moves that change nothing, so re-sorting a nearly sorted playlist is cheap.

### youtube-playlist-auto-remove

While a video is played from a playlist (`/watch?v=…&list=…`), a checkbox in the
playlist panel, next to its loop and shuffle buttons, "Retirer les vidéos
terminées", is ticked per playlist. Once
ticked, a finished video is removed from the playlist on the account when you
move on to another one, or as soon as the player reaches its very end, which
covers the last video. Finished means its last 15% was reached (at least five
seconds), the same outro rule as the tab sorter, and only after the same video,
known by its id and its length, was seen playing before that: the `<video>`
element outlives an SPA navigation and ads borrow it, so a clock near its end can
describe the previous video or an ad while the URL already names the next one.

The removal clicks the video's ⋮ menu in the playlist panel, then its
"Retirer de …" option, hidden while it happens, so the panel stays in step and
YouTube's undo toast shows up. A video that reached its very end is given a few
seconds for YouTube to move on by itself first. It only works on a playlist you
own (Watch Later included): elsewhere the menu has no remove option, which shows
in a toast in the bottom-left corner. Mixes, uploads, album playlists and Liked
videos (where removing would unlike) get no checkbox.

### youtube-playback-speed

`Shift`+`.` speeds the video up, `Shift`+`?` slows it down, one step per press
through the player's own rate list, with a brief on-screen bezel.

`?` rather than YouTube's native `<` on purpose: on a French AZERTY keyboard the
`<` character is unshifted, so holding Shift on that key produces `>` and the
native slow-down cannot be reached at all. `>` and `<` are accepted too, which
covers QWERTY. The trade-off is that `?` is YouTube's help shortcut, hence the
dialog dismissal in the script.

`;` steps to the next frame, next to YouTube's native `,` for the previous one.
The native `.` needs Shift on AZERTY, which is the speed-up, so `;` (the same key,
unshifted) replays a `.` to YouTube. If YouTube ignores it, the video moves one
frame forward assuming 30 fps.

### youtube-ad-skip

Skips an in-player ad by reloading the current video where it left off, instead
of clicking Skip. That reload, given no quality, reopens the player at 480p
(`large`). The quality is therefore noted while the video is playing and sent
back with the reload. It is not read during the ad: the ad stream is often
already 480p, and storing that would lock the drop in. The level that was
actually playing becomes the selected one, so Auto does not stay on Auto.
Banners (masthead, side panel, product shelf) are hidden. Shorts are left
alone. An ad before the video has had a quality yet has nothing to restore.

### youtube-no-hotkey-help

Keeps YouTube's keyboard shortcuts dialog from opening. On French AZERTY it
fires on `Shift`+`:` and `Shift`+`!`, the same keys that type `/` (search) and
`8` (seek to 80%), so the keystrokes are left alone and the dialog is closed the
moment it opens.

### whatsapp-mute-chats

On WhatsApp Web, a mute icon sits in the chat list's header, left of its ⋮
button, and opens a menu that mutes a chosen set of chats in one click
("Couper"), for the duration ticked below it (8 hours, a week or always), or
unmutes them ("Réactiver"). The same menu lists the set, × takes one out, and
"+ Ajouter des discussions" opens a picker of every chat, searchable regardless
of case and accents, where a click ticks or unticks one. A name typed by hand can
be added too.

The picker reads WhatsApp's own IndexedDB (`model-storage`: its chats, group
subjects and contact names), since the chat list only renders the rows on screen.
It is opened read-only, never created when missing, and closed as soon as
WhatsApp asks. A person's chat may be keyed by their phone number or by the newer
private id (`@lid`), each with a contact record, so a name saved under one is
shared with the other. A chat is saved with its WhatsApp id, and its name is read
again from that id before every run, so a renamed group is still found. The chats
on screen are always added to what the database gave, by name alone, and the
picker shows how many came from each source.

Two chats may share a name, and a row shows nothing else. The database is sorted
the way the list is (pinned chats first, then the latest activity), so the n-th
row of a name from the top is the n-th chat of that name there, and only the rows
of the listed ids are muted. A chat listed without an id stands for every row of
its name. Rows are still found by name, as the page shows no id: a contact WhatsApp
lists by phone number, not by a saved name, is not found. The header is
recognized by its ⋮ and new-chat buttons; should WhatsApp change them, the icon
falls back to the bottom-left corner instead of disappearing.

WhatsApp offers no API to a userscript, so its own interface is driven. Both
actions go through its multiple selection: "Select chats" in the header's ⋮, a
tick on every listed chat, then the selection bar's ⋮ and "Mute notifications"
(with the duration and a single confirmation for all of them) or "Unmute
notifications". A selection mixing muted and unmuted chats may only be offered
"Mute". Should any of it be missing, each chat goes through its own
right-click menu (or the chevron its row shows on hover). The duration is picked
in the submenu that "Mute notifications" opens on hover, or in the dialog older
versions show, then confirmed. The events of a real mouse are replayed, with the keyboard as a
fallback, and a chat that fails is listed with the step it failed at. Whatever
WhatsApp mounts outside the chat list and the open chat while this runs (the
menus, the dialog) is kept transparent until it is over. The menu is
also what tells a chat that is
already muted, which is then left alone. The chat list only renders the rows on
screen, so it is scrolled from the top to find each chat, then put back where it
was. Archived chats are not in that list and are reported as not found.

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

### gdrive-secrets-sync-oauth-auto

Clicks through the Google screen that blocks `gdrive-secrets-sync` on an
unverified app: "Paramètres avancés", then "Accéder à … (non sécurisé)", or
"Continuer" on the testing-mode screen. "Revenir en lieu sûr" is never clicked.
The localhost tab closes once the CLI prints that authorization completed.

It only acts when the OAuth `state` is exactly `gdrive-secrets-sync` (the value
the CLI sends), in the URL, nested in `continue`, or in the page source (the
account chooser URL drops it). The
account chooser is passed only when it lists a single account. With several
accounts, you pick one yourself, so the Drive grant never lands on the wrong one.
A later page that no longer carries the state is still handled for ten minutes
in that tab.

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
