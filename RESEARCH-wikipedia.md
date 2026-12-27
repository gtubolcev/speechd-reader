# Research: reading Wikipedia aloud with TTS

Collected 2026-12-27. Question: how do others handle the parts of an article
that are not plain prose (tables, infoboxes, headings, references, formulas)?
Pages and source code were read, nothing was run or listened to.

Starting point: the Reddit thread
[Any good TTS services for Wikipedia articles?](https://www.reddit.com/r/wikipedia/comments/1pjky54/any_good_tts_services_for_wikipedia_articles/)
— one reply with four links, no discussion.

## By element

| Element | What others do |
|---|---|
| Data tables | WikiNarrator, Wcast: skipped silently. Commons guide: remove, optionally say "The table X is not included in this audio". Wikispeech: cell by cell. |
| Infobox | Scripts skip it. Human readers: optional; after the introduction and contents, or at the end; announced ("The following is an infobox…"). |
| Headings | Human readers: "Section 1.3: History", pause 2–3 s before a section, 1–2 s before a subsection, or a changed tone. Suggested for AI voices: "Section:" or a distinct sound. Scripts: plain sentence. |
| Hatnotes ("Main article: …") | Not read. |
| Table of contents | Human readers read it before the introduction (major sections only if long). |
| See also, Notes, References, Further reading, External links | Reading stops before them. Categories are not read. |
| Footnote numbers, [citation needed] | Removed. A sound or a word for [citation needed] was seen as useful. |
| Image captions | Human readers: "Image: caption"; pictures are not described. |
| Pronunciation guides (IPA), foreign originals | Removed, together with the empty brackets that are left. |
| Formulas | Removed; optionally "For mathematical equations, see the article". Open problem. |
| Lists | Numbering of nested lists (1, 1.1) is an open problem. |
| Quotes | Short: voice or pause; "quote … end quote"; long: "begin quotation … end quotation". A second voice was proposed. |
| Links | Read as plain text; URLs are never read (they make pages unusable for blind listeners). A chime per link was rejected. |

## Sources

### Rules written for voices

- [Commons: Spoken Wikipedia using AI](https://commons.wikimedia.org/wiki/Help:Spoken_Wikipedia_using_AI)
  — the most detailed recipe. SoniTranslate with Edge TTS, and a Stylus style
  sheet that hides:

      .noprint, .reference, .reflist, .refbegin, .infobox, .IPA, .hatnote,
      .wikitable, .gallery, .sidebar, .tsingle, .trow, .timeline-wrapper,
      .mw-file-element, .side-box-flex, .box-Expand_section, .metadata,
      .ambox, .thumb, .mod-gallery, .mwe-math-element, .mw-highlight, .toc,
      .hauptartikel, .sieheauch, .rellink, .mw-default-size, .excerpt-hat,
      figure, table

  Then by hand: stop before See also / References; remove the "()" left after
  IPA, headings of emptied sections, table headers, long equations; spell out
  "i.e.", "e.g.", "c.", "Prof.", "Jr.", "WHO", "km²"; "H. G. Wells" →
  "HG Wells"; "7 274 112" → "over 7.2 million". Open: announcing headings,
  table notes, abbreviations (ideally taken from the wikilink), formulas,
  foreign words, quotes, nested lists, audio chapters per section.
- [WikiProject Wikipedia spoken by AI voice](https://en.wikipedia.org/wiki/Wikipedia:WikiProject_Wikipedia_spoken_by_AI_voice)
  and its talk page — the discussion behind the guide.

### Rules written for human readers

- [Reading guidelines](https://en.wikipedia.org/wiki/Wikipedia:WikiProject_Spoken_Wikipedia/Reading_guidelines)
  — opening "Name, from Wikipedia…"; hatnotes not read; context may be added
  in infoboxes ("Population: ranked 1st in…"); the table above.
- [Recording guidelines](https://en.wikipedia.org/wiki/Wikipedia:WikiProject_Spoken_Wikipedia/Recording_guidelines)
  — about 150–160 words a minute; read all headings ("Section one: History").
- [German how-to](https://de.wikipedia.org/wiki/Portal:Gesprochene_Wikipedia/HowTo)
  — fixed opening and closing sentences, links as plain text, rephrase long
  parentheses, record paragraph by paragraph. Nothing on tables or headings.
- A search of the Russian Wikipedia found nothing relevant.

### Software

- [Wikispeech](https://www.mediawiki.org/wiki/Extension:Wikispeech)
  ([about](https://meta.wikimedia.org/wiki/Wikispeech)), a MediaWiki
  extension. Removes `span.mw-editsection, sup.reference, div.toc,
  div.shortdescription`; breaks segments at `h1`–`h6, p, br, li, th, td`.
  `Cleaner.php` has code to announce "table:", "column: *header*:" and
  "image: alt text: … caption:", but tables and cells are switched off until
  the column of a cell can be worked out (Phabricator T424044). Has a
  pronunciation lexicon.
- [WikiNarrator](https://en.wikipedia.org/wiki/User:Phlsph7/WikiNarrator),
  a user script for the browser's own voices. See below.
- [Wcast](https://github.com/xenotropic/wcast) (MIT), an Android app for the
  system TTS, English only. See below.
- [Pediaphon](https://en.wikipedia.org/wiki/Wikipedia:WikiProject_Spoken_Wikipedia/Pediaphon),
  a web service making MP3 files (University of Hagen, since 2006). See below.

### Readers' opinions

- [WMF "Listening to Wikipedia", phase 1](https://www.mediawiki.org/wiki/Readers/Listening_to_Wikipedia/Phase_1):
  Android A/B test, 6 October – 9 November 2026, article introductions
  pre-generated with Kokoro-82M. Goals missed (7.5 % returned, goal 10 %;
  12.6 % engaged, goal 15 %); 43 % of those asked wanted whole articles.
  Reported: "Echidna", "Robotnik" mispronounced, "Jr." read as "jay-arr",
  foreign scripts in the lead left as bare language names. Text normalisation
  plus a per-word whitelist; a community lexicon is wanted; normalisation
  rules risk changing the meaning. Next: full articles on the web with speed,
  skipping and word highlighting.
- [Village pump (technical), archive 233](https://en.wikipedia.org/wiki/Wikipedia:Village_pump_(technical)/Archive_233):
  mispronunciations ("56.7 M" — million or metres?), captions, wishes for
  jumping by section, speed and highlighting; hostility to generated voices.

## Code

### WikiNarrator

One script of about 400 lines, `speechSynthesis`.

- Takes only direct children of each section: `p, blockquote, ul, ol, dl,
  .mw-heading`. Tables, infobox and figures drop out by structure.
- Hides `.reference, .Inline-Template, .mw-editsection` while taking the text.
- Reads the selection if there is one; also works on the editor's preview
  (proofreading by ear).
- Cuts into 2000-character chunks and pause/resumes every 5 s to work around
  a Chrome bug. No normalisation at all.

### Wcast

- Removes `.noprint, .reference, .reflist, .refbegin, .infobox, .IPA,
  .hatnote, .wikitable, .gallery, .sidebar, .metadata, .ambox, .thumb,
  .mwe-math-element, .toc, .mw-editsection, figure, table, .navbox,
  .vertical-navbox, .catlinks, .printfooter`; drops everything from the first
  appendix heading (See_also, References, External_links, Notes,
  Further_reading, Works_cited).
- Pronunciation glosses that carry no class are cut by the regular expression
  `\(\s*ⓘ.*?\)`; then empty brackets.
- Headings are separate utterances, list items get "• ". No note where a
  table was.
- Normaliser: title and unit replacements, number ranges, money, years
  ("1846" → "18 46", but not "1900"), regnal numbers ("Henry VIII" → "the
  eighth"), units only after a number, a list of acronyms with their spoken
  form. `NormalizerTest.kt` is a good list of traps ("5 in total", "200 t
  total", "3/4/2025", "8 M☉", "1920s").
- Player: contents outline at the top, a section plays alone unless "continue
  to end" is set, double tap on a paragraph reads from there, resumes where it
  was left, shows the normalised text on request.
- Its task notes (`.todo/`): paragraph skip where "back" within the first 5 s
  goes to the previous paragraph and later restarts the current one (planned);
  looking up the pronunciation of foreign words as IPA, e.g. in Wikidata, and
  passing it to the engine (an idea only).

### Pediaphon

No public source code was found. The
[2007 paper](http://www.dr-bischoff.de/research/pdf/pediaphon_iadis_mobile_learning_2007_camera_ready_short_pa.pdf)
says the page is first stripped of navigation links and the table of contents,
rules handle numbers, abbreviations and formatting, and a pronunciation
dictionary would be needed; txt2pho/freephone and MBROLA speak. Tables are not
mentioned. Most complaints were about particular articles that came out wrong
because their structure differs; long listening to the voice was tiring.

## What we took from it (agreed 2026-12-27)

1. Fix formulas being dropped and a fraction losing its numerator.
2. In reading mode stop before the appendices and skip hatnotes.
3. Pause before a heading; a setting to say "Section".
4. Data tables: by default say "table skipped", a setting to read them; keep
   the infobox where it is, but announce it.

From the list of the Commons guide, reading mode also leaves out maintenance
notices, series sidebars, navigation boxes and contents. Unlike the guide it
reads formulas, up to a size: more than 25 symbols, more than two floors of
fractions and roots, a matrix of more than two rows, or a sign without a word,
and it only says "formula skipped" (user's decision 2026-12-27; the limits are
a first guess, to be tuned by ear).

## Left for later

- Reading a table row as one phrase with the column names (see `BUGS.md`).
- Image captions announced as such.
- Empty brackets and pronunciation guides (`.IPA`).
- Code listings (`.mw-highlight`): the Commons guide removes them.
- Paragraph skip, jumping by section, resuming where one stopped.
- A view of the text as it is sent to the synthesizer (`tools/collect.mjs`
  does this for developers).
- A shared pronunciation lexicon; foreign words.
