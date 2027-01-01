# Speech Dispatcher Reader

A Firefox extension that reads web pages aloud through Speech Dispatcher.
It has no voices of its own: every sentence goes to speechd with its
language, and speechd speaks it with the module and voice configured for
that language (`LanguageDefaultModule`, the module's voice settings).

What it reads:

- the selection, or else the main text, found with Readability (as in
  Firefox's Reader View) on a copy of the page, so the page itself is not
  changed and the text is highlighted where it is;
- "read from here" (context menu): from that block to the end of the article;
- "Choose what to read…": an element picker (mouse or keyboard) for pages
  where Readability picks the wrong part.

Readability is made for one article, and on a list of news or posts takes only
one of them. Such a list is recognized by its items: three or more blocks made
alike, each under its own title (a heading or a link that leads to its page),
with no long running text around them. They are read from the first, each title
with the text under it; where a page shows titles only, the titles. The posts of
a forum topic or the comments of a comments page have no such titles; they are
recognized as dated blocks of one kind, and when what Readability took lies
among them, all of them are read from the first, without the authors' columns,
signatures and buttons. Threads of replies to replies are not treated specially
yet: they are read in the order of the page.

On sites where Readability is known to take the wrong part, a rule in
`reader.js` (`PROFILES`) says what to read: on opennet.ru the title, the news
and the texts of the comments, without their headers; on linux.org.ru all the
news of a list, with the titles of the short ones.

In the main text:

- hatnotes ("Main article: …") and the trailing notes, references and links
  are left out, on wikis also maintenance notices, series sidebars and
  navigation boxes;
- a data table is only named ("table skipped", with its caption), unless the
  setting says to read tables; ▶ beside it reads it. A Wikipedia card is
  named before it is read;
- before a heading there is a short silence, and a setting adds the word
  "Section";
- MathML formulas (also those hidden behind a picture or MathJax/KaTeX
  output) are read as words; one that is too big to follow by ear, or has
  signs without a word (sets, logic), is only named ("formula skipped").

"Read the whole page" and reading a selection leave none of the text out; the
limit on formulas holds there too, and so do the next two omissions: phonetic
transcriptions (IPA, as Wikipedia marks them) and the arrows ↗↘ beside a
number are never read.

The language of each block: its own `lang` attribute, else the browser's
language detection (the page's `<html lang>` is often just the site's
template), else the page language. It can be fixed by hand in the popup.

Layout:

- `extension/` — the WebExtension (Readability.js from Mozilla, Apache-2.0,
  in `extension/lib/`);
- `host/speechd-reader-host` — the native messaging host (Python, uses the
  `speechd` module of speech-dispatcher); `host/install.sh` registers it,
  and on Ubuntu the package `speechd-reader-host` from
  `ppa:gtubolcev/linux-tts` does that for all users (GitHub releases carry
  the same `.deb`);
- `tests/` — host protocol tests (`python3 -I tests/test_host.py`).

Controls: a floating reading panel on the page (on by default; it keeps
its place across tabs, and its stop and pause act on whichever tab speaks),
▶ buttons next to paragraphs, the toolbar popup and the context menu.
The ⚙ button on the panel and in the popup opens the settings window
(footnotes, tables, headings, addresses in the text, speed, ▶ buttons, panel, all sites,
text in frames). The synthesizer and voice in
use: hovering over ⚙ on the panel, and a line in the popup. Speech Dispatcher cannot tell the voice, so it is taken from the
module's `…Voice "lang" "name"` settings, or for audiocpp without such a
setting from the rule it picks by.
Without extra rights the extension enters a page only after a user action
(opening the popup, a menu item, a shortcut). "On all sites by itself" in
the settings asks Firefox for the optional right to read all sites; then the
panel and the buttons appear on every page by themselves. The text still
goes only to Speech Dispatcher on this computer.

When one frame is nearly the whole page (a Hugging Face Space), the text is
read from the frame, and the panel stays where it is (on by default, "Read
text in frames" in the settings). A frame from another site needs "On all sites
by itself"; without it the page offers to open the frame by itself. The picker
and the ▶ buttons do not reach into frames.

⏮ and ⏭ on the panel and in the popup go to the previous and the next
paragraph (heading, list item), in a table to the previous and the next row;
⏮ from the middle of a paragraph or row goes to its start first. Paused, they
move without speaking.

Shortcuts: Alt+Shift+R read, Alt+Shift+C choose, Alt+Shift+P pause,
Alt+Shift+← and Alt+Shift+→ previous and next paragraph, Alt+Shift+X stop.
Pause and the paragraph keys act on the tab that speaks, from any tab.
