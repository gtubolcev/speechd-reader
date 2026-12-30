# Research: reading tables aloud

Collected 2026-12-30, for the planned "Reading tables" settings block. What
other projects do with tables on Wikipedia is in `RESEARCH-wikipedia.md`.

## What was found

- **Name the header before the value.** Spiliotopoulos et al. 2005,
  [Experimentation on Spoken Format of Tables](https://dspiliot.github.io/publications/Spiliotopoulos%20et%20al.%20-%202005%20-%20Experimentation%20on%20Spoken%20Format%20of%20Tables%20in%20Auditory%20User%20Interfaces.pdf).
  Greek, human readers (not TTS), 5 blind and 5 sighted listeners who wrote
  the table down again. Objective score out of 5:

  | Table | Cells in a row | Header before each value |
  |---|---|---|
  | simple (one header row) | 4.4 | 4.4 |
  | complex (nested blocks, subtotals) | 2.0 | 4.0 |

  For the simple table only the listeners' own rating differed (3.3 against
  4.0). Pauses that worked: a short one between header and value (0.6–1.1 s),
  a longer one between pairs (about 2 s), the longest at the end of a row.
  These were listeners taking dictation; for plain listening they are surely
  too long. Pitch helped too.
  A larger follow-up with synthetic speech exists
  ([2010](https://doi.org/10.1007/s10209-009-0165-0)), not read.
- **Once or always.** CSS 2
  [aural style sheets](https://www.w3.org/TR/CSS2/aural.html), appendix A.11
  (deprecated): `speak-header: once | always` — the header before a run of
  cells, or before every cell.
- **Screen readers**
  ([tink.uk](https://tink.uk/how-screen-readers-navigate-data-tables/), NVDA
  and JAWS): on entering a table they say its name and size; moving sideways
  they say the column header, moving down the row header; the listener is
  expected to remember the other one.
- **Human narrators.** Swedish talking-book library,
  [recording guidelines 2025](https://www.mtm.se/app/uploads/2025/06/Riktlinjer-for-inlasning-av-Talbok-och-Talbok-med-text-i-format-Daisy-2.02_2025-06-11.pdf),
  3.14 and 4.6.12: from the whole to the details; headers first; by rows or by
  columns as the narrator sees fit; repeat headers where the thread would be
  lost; a very simple list-like table may be read straight through; for a
  table shown only as an example of layout a short description is enough;
  "Table … End of table".
- **A way out.** [EPUB 3.3, 9.4](https://www.w3.org/TR/epub-33/): tables and
  lists are "escapable" — the listener may start one and then jump past it.
- **Skipping by default.** Zotero 10
  [Read Aloud](https://forums.zotero.org/discussion/132831/available-for-beta-testing-smarter-read-aloud)
  skips tables, figures and equations.
- **Summaries instead of cells** for voice interfaces:
  [Zhang et al., SIGIR 2020](https://arxiv.org/abs/2005.11490) (only the
  search summary was read). Needs a language model.
- Nothing was found in Russian on how to read a table aloud, only on table
  markup for screen readers.

- **The shape of a table does not say how to read it.** Yesilada et al. 2004,
  [Rendering tables in audio](https://doi.org/10.1145/1028630.1028635). Two
  tables of the same shape need different reading: a list of words with their
  pronunciation is fine row by row; "advantages | disadvantages" read row by
  row is nearly impossible to follow (it is two lists side by side). Empty
  cells make a listener lose the column. Their table browser EVITA moves by
  cell, row and column and tells on request the caption, the size and the
  headers; in a pilot (9 sighted, 1 visually impaired, synthetic speech)
  users liked choosing a cell by the header names better than by numbers.
  Their other way, rewriting a table as a list to suit its purpose, was not
  evaluated.
- **The same complaint about Firefox's own reader.**
  [Support thread 1330415](https://support.mozilla.org/en-US/questions/1330415),
  2021: in an 11x4 table of numbers "Forward" went to the next cell and getting
  to the end was clunky; asked for a way to skip a table or to start from a
  chosen place.

## Ideas for us (not agreed)

Today a table that is read goes cell by cell without headers.

1. A row as one phrase with the column names, the first column without one;
   short pauses inside a row, a longer one between rows. Tables that are lists
   side by side (long texts, no row headers) are read column by column.
2. At the start the caption, the size and the column names; "end of table" at
   the end.
3. A button or key to leave the table.
4. "Table skipped" says the caption and the number of rows.
5. A setting: column names always / only for wide tables / never.
6. To try later: a table browser like EVITA, moving by cell, row and column,
   with the caption, size and headers on request.
