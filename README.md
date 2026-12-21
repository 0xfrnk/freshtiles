# FreshTiles

A theme for [FreshRSS](https://github.com/FreshRSS/FreshRSS): your feeds as a
masonry grid of tiles, articles in a reading pane that slides in from the side.
Dark and light.

<img src="screenshots/grid-dark.webp" alt="Article grid in the dark variant, with a large feature tile and smaller tiles next to it" width="49%"> <img src="screenshots/grid-light.webp" alt="The same article grid in the light variant" width="49%">

<img src="screenshots/reader-dark.webp" alt="Reading pane in the dark variant, with an open article over the dimmed grid" width="49%"> <img src="screenshots/reader-light.webp" alt="The same reading pane in the light variant" width="49%">

<img src="screenshots/mobile-light.webp" alt="Single-column layout on a phone" width="300">

## Features

- Tiles are as tall as their content and keep their order, row by row.
  The first article of a day becomes a wide feature tile if its image is large
  enough and the grid has at least three columns.
- If the thumbnail of a feed is too small for its tile, a larger image from the
  article takes its place.
- If a feed supplies the image of an article twice, as a thumbnail and in full size,
  only the larger one appears below the text.
- Articles open in a reading pane with a progress line. Close it with Esc, the
  × button or a click next to it; the arrows go to the previous and next article.
- If an article links to another one in your FreshRSS, that one opens on top of it.
  Esc, the arrow button or a click next to it leads back.
- Filters, feeds, categories, labels and searches switch without reloading the page.
  Pages that do load, such as the settings, fade into each other.
- Dark and light variant, following the system setting.
- Single-column layout on small screens.
- Right-to-left layout for Arabic, Hebrew and Persian.
- Without JavaScript you still get a regular tile grid.

## Requirements

Tested with **FreshRSS 1.31.0**, in Chrome and Firefox 159. Only the
current FreshRSS version is tested. Safari is untested.

The CSS needs Chrome 123, Firefox 121 or Safari 17.5 or later.

Switching without a reload needs the Navigation API (Chrome 105, Firefox 147,
Safari 26.2 or later); older browsers load each page as usual. It also relies on
internals of FreshRSS’ `main.js`. If a later version changes them, the page loads
normally instead and the browser console says why.

The fade between pages works in Chrome, which may skip it now and then. Firefox 159
does not support it and changes pages without a fade.

## Installation

The theme belongs in `p/themes/freshtiles` of your FreshRSS installation.

```sh
cd /path/to/FreshRSS/p/themes
git clone https://github.com/0xfrnk/freshtiles.git
```

With Docker, clone it anywhere and mount it into the container. The themes folder
depends on the image:

```yaml
volumes:
  # freshrss/freshrss
  - ./freshtiles:/var/www/FreshRSS/p/themes/freshtiles:ro
  # lscr.io/linuxserver/freshrss
  - ./freshtiles:/app/www/p/themes/freshtiles:ro
```

Then choose “FreshTiles” under *Configuration → Display → Theme*. To update, run
`git pull` in the theme folder.

## Settings

All options under *Configuration → Display* work. A few notes:

- **Automatic dark mode:** “Auto” follows the system, “No” keeps the theme dark.
- **Thumbnail:** landscape is 16:9, square 1:1, portrait 3:4. The feature tile is
  always 2:1 below a window width of 1600 px; above that, landscape becomes 4:3.
- **Content width** applies to the reading pane and the reader view.
- **Navigation buttons:** the arrows in the reading pane are the ones FreshRSS shows
  in the sidebar. If you turn the buttons off, the arrows are gone there as well.
- **Relative dates:** the theme shows dates the way FreshRSS does. If you prefer
  “5 hours ago”, install the
  [Date Format](https://github.com/aledeg/xExtension-DateFormat) extension and turn
  on relative dates there. It is tested with FreshTiles.
- **Show articles unfolded by default** (*Configuration → Reading*) only applies to the
  reader view and without JavaScript; from the tiles, articles open in the reading pane.
- **Language:** the theme’s own labels exist in English and German; all other
  languages fall back to English.

Clicking a feed, category, label or filter, or searching, only replaces the tiles,
the toolbar and the feed list instead of loading the whole page. If that causes
trouble, you can turn it off for your browser: open the browser console (F12), run
`localStorage.setItem('freshtiles-nav', 'off')` and reload the page. To turn it back
on, run `localStorage.removeItem('freshtiles-nav')` and reload again.

## Extensions

The theme has additions for
[Daily Digest](https://github.com/stdAri/xExtension-DailyDigest), which has an AI
write summaries of new articles (written for version 0.4.1):

- The sources in a summary show the name of the feed instead of a number. A click
  opens the article on top of the summary instead of in a new tab, and closing it
  leads back to the same place.
- An icon next to the name opens the original. It replaces the word “Original”.

[Af_Readability](https://github.com/Niehztog/freshrss-af-readability) fetches the full
text of an article, but not the styles of the website, so an image gallery may arrive as a
bulleted list (seen with version 0.6). The theme shows the images without bullets and
their captions below them instead of behind a toggle; older browsers keep the toggle.
This works for any article with such a gallery, with or without the extension.

[Front Page](https://github.com/0xfrnk/xExtension-FrontPage) adds a front page with the
latest articles of each category. It brings its own styles for this theme.

## Customising

Colours, radii, spacing and transition times are CSS variables named `--freshtiles-*`
at the top of `freshtiles.css`. Colours are pairs, `light-dark(light, dark)`; the
accent is `--freshtiles-accent`.

`freshtiles.rtl.css` is generated. Rebuild it after every change to
`freshtiles.css`:

```sh
npx rtlcss@4.3.0 freshtiles.css freshtiles.rtl.css
```

CSS, JavaScript and icons follow the lint rules of FreshRSS (`.stylelintrc.json`,
`eslint.config.js` and `svgo.config.mjs` in its repository).

## License

[AGPL-3.0](LICENSE), like FreshRSS. Copyright © 2026 0xfrnk.

The icons in `icons/` are taken from or modelled on [Lucide](https://lucide.dev),
see [icons/LICENSE.txt](icons/LICENSE.txt).
