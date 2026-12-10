# Quire

An ebook reader that feels like a real book: pages curl under your finger, the book has weight and
wear, a lamp lights the desk, text is typeset with Knuth-Plass line breaking, and you can write in the
margins with a pen. Your books stand on a bookshelf. For Linux, Windows and macOS (Electron + WebGL2).

## Download

Builds for Linux (AppImage), Windows (installer) and macOS (dmg, Intel and Apple Silicon) are on the
[Releases](../../releases) page. They are not code-signed: on Windows, SmartScreen asks you to confirm
("More info" → "Run anyway"); on macOS, right-click the app and choose Open the first time.
On Linux, `chmod +x Quire-*.AppImage` and run it.

## Run from source

```sh
npm install
npm run build
npm run read -- ~/Books/some-book.epub   # or .pdf .mobi .azw3 .fb2 .cbz
```

Without a file it reopens the last book. Ctrl+O opens a file; dropping one on the window works too.
Reading position, dog-ears, ribbon, paper and wear are remembered per book in `~/.config/quire/quire.db`
(SQLite). Your book files are never modified.

## Build the installers

`npm run dist` builds for the platform you are on, into `dist/` (`npm run dist:linux` for just the
AppImage). The installers register Quire for EPUB, MOBI, AZW3, FB2, CBZ and PDF ("Open with"); they don't
make it the default app. Pushing a tag `v*` builds all three platforms on GitHub Actions and publishes a
release (`.github/workflows/release.yml`).

## The bookshelf

The shelf button (bottom right) or Esc (with nothing else open) goes to the bookshelf; Esc again goes
back to the book. The shelf holds every book in `~/Books` (created on first run and watched: books you
add, rename or remove show up by themselves), the books of a Calibre library in `~/Calibre Library` if
there is one (titles, authors and covers from its `metadata.db`, read-only), and every book you have
opened from anywhere else. Books you are reading stand face out on the top shelf, most recent first; the
rest stand spine out by author. Drag, scroll or use the arrow keys to move along the case. Tap a spine and
the book slides out and turns to show its cover, with how far you have read; tap it again or "Read" to open
it. Titles, authors and covers come from the book files (EPUB, FB2) and are cached in Quire's database.

## Sound

Paper sounds are synthesized as you go (no recordings): the rustle follows how fast the page actually
moves, a page lands with a soft flap, riffled leaves flick past, a folded corner crackles, books slide on
the shelf. Settings (gear) → Sound: paper sounds on/off and volume, and an ambience (rain, fireplace,
quiet room) with its own volume.

## Turning pages

| Input | What happens |
|---|---|
| Drag a page (touch, pen, mouse) | The page curls and follows the finger 1:1, grabbed wherever you touched it |
| Let go | A flick turns the page; otherwise it lands on whichever side is closer, or falls back |
| Two-finger horizontal swipe (touchpad) | Drags the page like a finger |
| Tap/click near a page's outer edge | Animated turn |
| → ↓ PageDown Space / ← ↑ PageUp Backspace | Animated turn |
| Mouse wheel | One turn per wheel burst |
| F3 | FPS overlay (counts only frames where a page is moving) |

Landscape windows show a two-page spread (cover alone on the right); portrait windows show one page.

## The book

| Input | What happens |
|---|---|
| Drag along a page stack (the layered edges outside the pages) | Riffles: leaves flip by, a preview shows the page, you land where you let go. Down the outer edge: top = here, bottom = the end of that side. Along the bottom edge: from the spine outward |
| Pull a top outer corner a short way inward and down, let go | Folds a dog-ear. It stays, and shows as a notch in the page stack |
| Tap a dog-ear | Unfolds it |
| Drag the ribbon's tail up onto the pages, or hold it (½ s) | Lays the ribbon in the open pages |
| Pull the ribbon's tail down, away from the book | Jumps to the ribbon's page from anywhere |
| Gear, bottom right | Light (warm lamp, daylight, candle, night), paper (fresh cream, yellowed paperback, glossy, recycled) and wear on/off |
| "Aa", bottom right | Typography: typeface (or the book's own), size, leading, margins. The open book re-typesets as you drag |
| Lamp knob (the small glow on the desk) | Drag it: every shadow, the curl highlight and the paper sheen follow the light |
| Tilt the laptop/tablet, or move the mouse | The view leans slightly: lifted paper, its shadow, the page stacks and the sheen shift. The text never moves |

Light and the lamp position are app-wide (they are your reading room); paper and wear are per book.
Tilt comes from the accelerometer, read from `/sys/bus/iio` (iio-sensor-proxy only reports coarse
orientation); without one, the mouse leans the view.

## Pen, notes, footnotes

| Input | What happens |
|---|---|
| Hold a finger or the mouse on text (½ s), then drag | Selects; on release a menu offers four highlight colours, Note, Define, Copy. Double-click selects a word |
| Pen on a page | Writes in ink, anywhere: margins, between lines, over the text. Pressure sets the line width. Ink is anchored to the text beside it, so it moves with its line when the book is re-typeset |
| A short pen line under some words | Becomes a highlight of those words |
| Pen eraser end (or eraser button) | Erases ink and highlights it passes over |
| Pen barrel button held, drag | Selects text |
| Hand on the screen while writing | Ignored: touches while the pen is on or near the screen (0.7 s) don't count |
| Tap a highlight | Change its colour, write a note, define, copy, remove |
| Note | A paper slip to write on; it then sticks out of the page's outer edge — tap it to read or edit |
| Tap a footnote reference | The footnote slides out on a paper slip, in place; contents and other links turn to their page |
| Ctrl+Z / Esc | Undo the last highlight, note, stroke or erase / close a slip or menu |
| Gear → Notes | Export highlights and notes as Markdown (by chapter, with your notes under each quote) |

Define uses WordNet 3.1 (English), bundled and offline. Notes, ink and highlights live in Quire's
database, never in the book file. PDFs can't be annotated yet (they have no typeset text).

Typography is app-wide. Reflowable books are set like a printed book: Knuth–Plass line breaking
with hyphenation, mirrored margins (wider at the spine), running headers (book title on the left,
chapter on the right), page numbers in the outer corners, and a drop cap with an ornament where a
chapter begins. PDFs keep their own pages.

Wear builds up by itself: the spine creases where you spend the most reading time, and the outer
edges of often-turned pages darken. Paper and wear are per book; a new book starts with your last choice.

## How it works

- `src/renderer/typesetter/` runs in an offscreen window: foliate-js parses the book, each section is
  flowed into CSS columns one page wide, and the main process (`src/main/typesetter.ts`) rasterizes
  one page at a time. Sections are measured in order and the reader starts once the section at the
  reading position is ready; the rest is typeset in the background.
- Typesetting (`src/renderer/typesetter/justify.ts`, `knuth.ts`): every justified paragraph is broken
  as a whole by Knuth–Plass. Words are measured with a canvas in the section's document (so embedded
  fonts count); hyphenation points come from Hyphenopoly's TeX patterns (Chromium on Linux has no
  hyphenation dictionaries) and, as in TeX, are only used for paragraphs that cannot be set evenly
  without them. The chosen breaks are fixed in the DOM as `<br>`s plus per-line `word-spacing`, with
  `nowrap` so the browser cannot break elsewhere. Widows and orphans are left to CSS (2 lines).
  Facing pages get mirrored margins by sliding recto pages over by the margin difference.
- Annotations (`src/renderer/notes.ts`, `book/annotations.ts`, `typesetter/anchors.ts`) are anchored by
  section + count of non-whitespace characters, which survives re-typesetting (CFIs/DOM paths don't:
  line breaking splits text nodes). The typesetter draws highlights under the text and ink over it
  into the page image, so marks curl with the page; the reader window only shows the selection and
  the stroke being written on an overlay canvas. Hit tests and selections jump the typesetter's queue
  ahead of page renders. Note slips are WebGL strips tucked under the page's outer edge.
- After a size or typography change only the reading section is typeset first; the other sections'
  page counts are guessed from the previous layout and corrected (keeping your place) once the
  background typesetting reaches the reading position.
- PDFs are rendered with pdf.js directly in the reader window.
- `src/renderer/turn/curl.ts` explains the curl model: the page wraps around a cylinder whose axis is
  solved so the grabbed point stays under the finger; the spine edge stays bound.
- `src/renderer/render/` draws it with WebGL2: a 96x96 mesh deformed in the vertex shader, analytic
  shadows (flap and cylinder), paper grain, show-through of the other side, gutter dip and shading.
- Page stacks are drawn in the desk pass (each sheet below the top page is offset a little outward and
  down); dog-ears are a fold reflected in the page shader; the ribbon tail is a verlet chain
  (`src/renderer/turn/ribbon.ts`). Bookmarks, ribbon and wear are stored by location (section +
  fraction), so they survive re-layout (`src/renderer/book/state.ts`, `src/main/db.ts`).
- Page textures are prefetched while you read. Background typesetting pauses while a page moves
  (it competes for the GPU) and resumes 300 ms after it stops.

## Tests

Put test books in `testbooks/` (gitignored), then:

- `npm run selftest` — offscreen, fixed 1280x820 window. Drives the real input handlers with synthetic
  pointer events, checks the reading position, dog-ears, riffles, ribbon and saved state after each
  gesture, saves screenshots to `out/selftest/`. Test runs use an in-memory database.
- `npm run typeshots` — typesetting and annotation checks (selection, highlight, note slip, pen ink and
  underline, palm rejection, eraser, undo, dictionary, export, footnotes, links) with screenshots in
  `out/type/`. `python3 scripts/make-footnote-epub.py` first writes the footnote test book.
- `npm run shelfshots` — the shelf and sound checks (library scan, Calibre library, face-out books,
  pull-out and card, panning, opening a book, a book added to and removed from the watched folder,
  page rustle, ambiences), on a generated library of 200 books (`scripts/make-shelf-books.py`), with
  screenshots in `out/shelf/`.
- `npm run bench` — fullscreen on the real display. Frame times for animated turns and drags, gliding
  along the shelf and pulling books out, memory.

## Licence

Quire is MIT licensed (`LICENSE`). Bundled: foliate-js (MIT, `vendor/foliate-js`), pdf.js (Apache 2.0),
Hyphenopoly (MIT), WordNet 3.1 (WordNet licence, Princeton University), and the typefaces Alegreya, Lora,
Libre Baskerville, Source Serif 4 and Noto Serif (SIL Open Font License 1.1, texts in
`src/renderer/public/fonts/`).
