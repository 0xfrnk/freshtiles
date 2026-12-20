/**
 * FreshTiles – behaviour for the theme. Everything here is an extra: without the
 * script an even tile grid remains and FreshRSS works as usual.
 *
 * - replaces thumbnails that are too small for the tile with an image from the article,
 *   removes those that do not load or are just pixels or icons
 * - staggered grid: each tile spans as many grid rows as it is high
 * - feature tile: the first article image of a day becomes a wide tile
 * - page heading with unread counter in the toolbar
 * - closes the reading pane with Esc, the close button or a click outside
 * - opens articles linked in another one (in a digest, for example) on top of it
 * - names the feeds in the citations of the extension Daily Digest
 * - switches filters, feeds, categories and searches without a reload
 */
/* globals context, enforce_referrer_allowlist, init_column_categories, init_load_more, load_more, mark_read_queue,
	pending_entries, send_mark_queue_tick, send_mark_read_queue_timeout, toggle_aside_click, toggle_bigMarkAsRead_button */
(function () {
	'use strict';

	const THUMB = '.flux_header li.thumbnail img';
	/** Images narrower than this count as a tracking pixel or icon. */
	const MIN_THUMB_WIDTH = 120;
	/** Minimum width for an image to stay sharp as a feature tile across two columns. */
	const MIN_FEATURE_WIDTH = 560;
	/** Height of a grid row in px; must match --freshtiles-row in freshtiles.css. */
	const ROW = 4;
	/** Up to this width the sidebar lies on top of the content (as in FreshRSS’ main.js). */
	const NARROW = '(max-width: 840px)';

	const lang = document.documentElement.lang || 'en';

	/** Texts that FreshRSS does not provide; languages without an entry get English. */
	const TEXTS = {
		de: { unread: 'ungelesen', close: 'Schließen (Esc)', back: 'Zurück (Esc)' },
		en: { unread: 'unread', close: 'Close (Esc)', back: 'Back (Esc)' },
	};
	const texts = TEXTS[lang.split('-')[0]] ?? TEXTS.en;

	/** @type {HTMLElement|null} */
	let stream = null;
	/** @type {ResizeObserver|null} */
	let sizes = null;
	let gap = 0;
	let streamWidth = 0;
	/**
	 * An article on top of the one that links to it
	 * @type {{article: HTMLElement, below: HTMLElement}|null}
	 */
	let over = null;

	/**
	 * Checks a thumbnail as soon as it is loaded or has failed: if the tile enlarges it, a
	 * sharper image from the article takes its place. Too small, and it is removed; large
	 * enough, and the first article of a day becomes the feature tile. Only the first
	 * one: it starts a new grid row, so the wide tile does not leave a gap.
	 * @param {HTMLImageElement} img
	 */
	async function checkThumb(img) {
		if (!img.complete) {
			return;
		}
		// The first image of the article, or a later one that states a sufficient width
		const other = [...img.closest('.flux').querySelectorAll('.flux_content .text img')].find((el, i) =>
			el.src !== img.src && (i === 0 || el.getAttribute('width') >= MIN_FEATURE_WIDTH));
		/** Factor by which the tile enlarges an image. */
		const zoom = (el) => Math.max(img.clientWidth / el.naturalWidth, img.clientHeight / el.naturalHeight);
		if (other && zoom(img) > 1) {
			const larger = new Image();
			larger.src = other.src;
			await larger.decode().catch(() => {});
			if (larger.naturalWidth >= MIN_FEATURE_WIDTH && zoom(larger) < zoom(img)) {
				img.src = larger.src; // Loads again and returns here
				return;
			}
		}
		if (img.naturalWidth < MIN_THUMB_WIDTH) {
			img.remove();
		} else if (img.naturalWidth >= MIN_FEATURE_WIDTH) {
			img.closest('.transition + .flux, #panel > .flux:first-child')?.classList.add('freshtiles-feature');
		}
	}

	// load and error do not bubble, so listen in the capture phase.
	for (const type of ['load', 'error']) {
		document.addEventListener(type, (e) => {
			if (e.target instanceof HTMLImageElement && e.target.matches(THUMB)) {
				checkThumb(e.target);
			}
		}, true);
	}

	/**
	 * Sets the row span of a grid element according to its height.
	 * @param {Element} el
	 * @param {number} [height]
	 */
	function fit(el, height) {
		if (!el.isConnected || el.parentElement !== stream) {
			return;
		}
		const h = height ?? el.getBoundingClientRect().height;
		const value = h > 0 ? 'span ' + Math.ceil((h + gap) / ROW) : '';
		if (el.style.gridRowEnd !== value) {
			el.style.gridRowEnd = value;
		}
	}

	/** Reads the number of columns and the gap of the grid again. */
	function measureStream() {
		const style = getComputedStyle(stream);
		gap = parseFloat(style.columnGap) || 0;
		const cols = String(style.gridTemplateColumns.split(' ').filter(Boolean).length);
		if (stream.dataset.freshtilesCols !== cols) {
			stream.dataset.freshtilesCols = cols;
		}
	}

	/**
	 * Prepares a new element in the article stream.
	 * @param {Node} el
	 */
	function prepare(el) {
		if (!(el instanceof HTMLElement) || el.parentElement !== stream) {
			return;
		}
		sizes.observe(el);
		el.querySelectorAll(THUMB).forEach(checkThumb);
		nameSources(el);
	}

	/**
	 * Daily Digest cites articles by number and names the feeds only in the list of
	 * sources at the end. Citations that are missing there keep their number.
	 * @param {HTMLElement} el
	 */
	function nameSources(el) {
		const feeds = new Map();
		el.querySelectorAll('.daily-digest details ul a').forEach((a) => {
			feeds.set(a.href, a.closest('ul').previousElementSibling?.querySelector('strong')?.textContent);
		});
		el.querySelectorAll('.daily-digest sup a[title]').forEach((a) => {
			a.textContent = feeds.get(a.href) || a.textContent;
		});
	}

	/**
	 * Sets the spans at once instead of waiting for the ResizeObserver: read all
	 * heights, then write (a single layout pass). Otherwise one frame would show the
	 * elements on top of each other.
	 * @param {Element[]} elements
	 */
	function fitNow(elements) {
		const heights = elements.map((el) => el.getBoundingClientRect().height);
		elements.forEach((el, i) => fit(el, heights[i]));
	}

	/** @returns {HTMLElement|null} the article opened in the reading pane */
	function activeArticle() {
		return over?.article ?? document.querySelector(':is(#stream.normal, #panel) > .flux.active');
	}

	/** Closes the open article with FreshRSS’ own toggle, or the one on top. */
	function closeArticle() {
		if (over) {
			endOver();
			return;
		}
		const header = activeArticle()?.querySelector('.flux_header');
		if (header) {
			header.click();
		}
	}

	/** The close button leads back as long as another article lies below. */
	function labelClose() {
		const close = document.querySelector('.freshtiles-close');
		close.title = over ? texts.back : texts.close;
		close.setAttribute('aria-label', close.title);
	}

	/**
	 * Address of the article behind a clicked link, if it belongs to this instance. Such
	 * links search for the ID of the article.
	 * @param {MouseEvent} e
	 * @returns {URL|null}
	 */
	function linkedArticle(e) {
		const link = e.target instanceof Element && e.target.closest('.flux.active .content .text a[href]');
		if (!link || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !URL.canParse(link.href)) {
			return null;
		}
		const url = new URL(link.href);
		return isStreamUrl(url) && /^e:\d+$/.test(url.searchParams.get('search')) ? url : null;
	}

	/**
	 * Opens an article on top of the open one. If it is not part of the view, it comes from
	 * the server and stays in the page without a tile for as long as it is open.
	 * @param {URL} url
	 */
	async function openOver(url) {
		const below = over?.below ?? activeArticle();
		const id = 'flux_' + url.searchParams.get('search').slice(2);
		let article = document.getElementById(id);
		if (!article) {
			try {
				url.searchParams.set('a', 'normal');
				const res = await fetch(url, { credentials: 'same-origin' });
				const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
				article = document.adoptNode(doc.getElementById(id));
			} catch {
				location.href = url; // Shows what FreshRSS has to say about it
				return;
			}
			article.classList.add('freshtiles-guest');
		}
		// Meanwhile closed, or clicked twice
		if (!below.classList.contains('active') || over?.article.id === id) {
			return;
		}
		if (over) {
			endOver();
		}
		if (!article.isConnected) {
			if (typeof enforce_referrer_allowlist === 'function') {
				enforce_referrer_allowlist(article);
			}
			below.after(article);
		}
		// FreshRSS closes the current article when opening another; without the mark it stays open
		below.classList.remove('current');
		over = { article, below };
		article.classList.add('freshtiles-over');
		article.querySelector('.flux_header').click();
		overClosed.observe(article, { attributeFilter: ['class'] });
		labelClose();
	}

	/** FreshRSS can close the article on top as well, with its shortcuts for example. */
	const overClosed = new MutationObserver(() => {
		if (over && !over.article.classList.contains('active')) {
			endOver();
		}
	});

	/** Closes the article on top and leaves the one below open. */
	function endOver() {
		const { article, below } = over;
		over = null;
		overClosed.disconnect();
		article.classList.remove('active', 'current', 'freshtiles-over');
		// A shortcut may have opened another article instead
		const other = stream.querySelector(':scope > .flux.current');
		if (!other) {
			below.classList.add('current');
		} else if (other !== below) {
			below.classList.remove('active');
		}
		if (article.classList.contains('freshtiles-guest')) {
			settleMarks().catch(() => {}).then(() => {
				if (over?.article !== article) {
					article.remove();
				}
			});
		}
		labelClose();
	}

	/**
	 * Fades in the text of an article opened with the arrows, instead of sliding in the
	 * reading pane again. The pane itself stays opaque; otherwise the grid would shine
	 * through.
	 * @param {Element} article
	 */
	function fadeContent(article) {
		const content = article.querySelector('.flux_content');
		if (!content) {
			return;
		}
		content.getAnimations().forEach((animation) => animation.cancel());
		// Set in freshtiles.css; the browser always gives the duration in seconds
		const css = getComputedStyle(content);
		const timing = {
			duration: parseFloat(css.transitionDuration) * 1000,
			easing: css.transitionTimingFunction,
		};
		for (const child of content.children) {
			child.animate({ opacity: [0, 1] }, timing);
		}
	}

	/** @returns {HTMLElement|null} title element of the active entry in the sidebar */
	function activeNavTitle() {
		return document.querySelector('#aside_feed .item.feed.active .item-title') ||
			document.querySelector('#aside_feed .tree-folder.active > .tree-folder-title .title');
	}

	/**
	 * Shows name and unread count of the current selection in the toolbar.
	 * The count is left out where FreshRSS hides it in the sidebar, too.
	 */
	function updateHeading() {
		const nav = document.querySelector('.nav_menu');
		const source = activeNavTitle();
		let box = nav?.querySelector('.freshtiles-heading');
		if (!nav || !source || !document.getElementById('stream')) {
			box?.remove();
			return;
		}
		if (!box) {
			box = document.createElement('div');
			box.className = 'freshtiles-heading';
			box.append(document.createElement('h2'), document.createElement('span'));
			box.firstChild.className = 'freshtiles-heading-title';
			box.lastChild.className = 'freshtiles-heading-count';
			const toggle = nav.querySelector('#nav_menu_toggle_aside');
			if (toggle) {
				toggle.after(box);
			} else {
				nav.prepend(box);
			}
		}
		const name = source.textContent.replace(/\s*\(\d+\)\s*$/, '').trim();
		// FreshRSS separates thousands with a narrow space
		const unread = 'unreadHide' in source.dataset ? 0 : Number((source.dataset.unread ?? '').replace(/\D/g, ''));
		box.firstChild.textContent = name;
		box.lastChild.textContent = unread > 0 ? unread.toLocaleString(lang) + ' ' + texts.unread : '';
	}

	/* === Switching without a reload
	 * Filters, feeds, categories and searches load the new view in the background; only
	 * the grid, the toolbar, the list in the sidebar, the search fields and the title are
	 * replaced. If anything unexpected happens, or if the browser does not support the
	 * Navigation API, the page loads normally.
	 * To turn this off: localStorage.setItem('freshtiles-nav', 'off').
	 * Uses globals from FreshRSS’ main.js: context, pending_entries, mark_read_queue,
	 * send_mark_queue_tick, send_mark_read_queue_timeout, load_more, init_load_more,
	 * init_column_categories, toggle_bigMarkAsRead_button, enforce_referrer_allowlist, toggle_aside_click. */

	/** Stay in the toolbar: FreshRSS binds events directly to them */
	const NAV_KEEP = '#nav_menu_toggle_aside, #nav_menu_actualize, .freshtiles-heading';

	/** @type {NavigateEvent|null} the most recent switch */
	let latest = null;

	/**
	 * Whether the address is a normal view of this instance (feed, category, filter).
	 * Extensions can offer one under their own controller, its action is “normal” as well.
	 * @param {URL} url
	 * @returns {boolean}
	 */
	function isStreamUrl(url) {
		const c = url.searchParams.get('c');
		const a = url.searchParams.get('a');
		return url.origin === location.origin && url.pathname === location.pathname &&
			(a === 'normal' || (!a && (!c || c === 'index')));
	}

	/**
	 * Sends collected read marks at once and waits until FreshRSS has an answer for
	 * all pending marks (favourites included): the answer looks up the tiles by ID,
	 * and after the replacement they would be missing.
	 * @returns {Promise<void>} rejects after 5 s without an answer
	 */
	async function settleMarks() {
		if (typeof pending_entries === 'undefined') {
			throw new Error('marks');
		}
		if (mark_read_queue.length > 0) {
			clearTimeout(send_mark_read_queue_timeout);
			send_mark_queue_tick(null);
		}
		const until = Date.now() + 5000;
		while (Object.keys(pending_entries).length > 0) {
			if (Date.now() > until) {
				throw new Error('marks');
			}
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
	}

	/** @returns {boolean} whether FreshRSS is loading more tiles (they would end up in the new view) */
	function loadingMore() {
		return typeof load_more !== 'undefined' && load_more;
	}

	/**
	 * Copies the hidden fields of the search (view, feed, filter), so that a search
	 * looks in the new view.
	 * @param {Document} doc
	 */
	function syncSearch(doc) {
		const form = document.getElementById('search')?.form;
		const next = doc.getElementById('search');
		if (!form || !next?.form) {
			return;
		}
		const fields = 'input[type="hidden"]:not([name="_csrf"])';
		form.querySelectorAll(fields).forEach((input) => input.remove());
		form.prepend(...[...next.form.querySelectorAll(fields)].map((input) => document.adoptNode(input)));
		document.getElementById('search').value = next.getAttribute('value') ?? '';
	}

	/**
	 * Replaces the current view with the one from doc.
	 * @param {Document} doc
	 * @throws {Error} if doc does not fit (nothing has been changed by then)
	 */
	function swap(doc) {
		const aside = document.getElementById('aside_feed');
		const feeds = aside?.querySelector('#sidebar');
		const nav = document.querySelector('.nav_menu');
		const nextStream = doc.querySelector('#stream.normal');
		const nextAside = doc.getElementById('aside_feed');
		const nextFeeds = nextAside?.querySelector('#sidebar');
		const nextNav = doc.querySelector('.nav_menu');
		if (!feeds || !nav || !nextStream || !nextFeeds || !nextNav ||
			typeof init_load_more !== 'function' || typeof init_column_categories !== 'function') {
			throw new Error('structure');
		}
		// Same session, otherwise forms and marks would be invalid
		const vars = JSON.parse(doc.getElementById('jsonVars')?.textContent || '{}');
		if (!vars.context?.csrf || vars.context.csrf !== context.csrf) {
			throw new Error('session');
		}

		// Sorting, for example, depends on the view
		Object.assign(context, vars.context);
		document.title = doc.title;
		syncSearch(doc);

		[...nav.children].filter((el) => !el.matches(NAV_KEEP)).forEach((el) => el.remove());
		const groups = [...nextNav.children].filter((el) => !el.matches(NAV_KEEP)).map((el) => document.adoptNode(el));
		const anchor = nav.querySelector('.freshtiles-heading') ?? nav.querySelector('#nav_menu_toggle_aside');
		if (anchor) {
			anchor.after(...groups);
		} else {
			nav.prepend(...groups);
		}

		// Loaded feed icons move to the new list, as new ones would flicker
		document.adoptNode(nextFeeds);
		for (const icon of nextFeeds.querySelectorAll('.feed .favicon')) {
			const loaded = document.getElementById(icon.closest('.feed').id)?.querySelector('.favicon');
			if (loaded?.src === icon.src) {
				icon.replaceWith(loaded);
			}
		}
		// FreshRSS listens on the list itself; only its entries are replaced
		aside.classList.toggle('state_unread', nextAside.classList.contains('state_unread'));
		feeds.replaceChildren(...nextFeeds.childNodes);
		// Unfolds remembered categories and restores the scroll position, as on page load
		init_column_categories();
		// On mobile the sidebar lies on top of the content: close it after a selection
		if (window.matchMedia(NARROW).matches && aside.classList.contains('visible') &&
			typeof toggle_aside_click === 'function') {
			toggle_aside_click(false);
		}

		const fresh = document.adoptNode(nextStream);
		if (typeof enforce_referrer_allowlist === 'function') {
			enforce_referrer_allowlist(fresh);
		}
		over = null;
		labelClose();
		// As on page load: measure in the normal grid, then switch
		stream.className = fresh.className;
		stream.replaceChildren(...fresh.childNodes);
		window.scrollTo({ top: 0, behavior: 'instant' });
		fitNow([...stream.children]);
		stream.classList.add('freshtiles-masonry');

		init_load_more(stream);
		// Extensions process new articles on this event, as when FreshRSS loads more
		document.body.dispatchEvent(new Event('freshrss:load-more', { bubbles: true }));
		if (typeof toggle_bigMarkAsRead_button === 'function') {
			toggle_bigMarkAsRead_button();
		}
		updateHeading();
	}

	/**
	 * Opens the first article of the new view, so that the reading pane stays open. The
	 * backdrop and the buttons were already there and do not fade in again.
	 */
	function continueReading() {
		stream.querySelector(':scope > .flux > .flux_header')?.click();
		const article = activeArticle();
		if (!article) {
			return;
		}
		fadeContent(article);
		document.getAnimations()
			.filter((animation) => animation.animationName === 'freshtiles-fade')
			.forEach((animation) => animation.finish());
	}

	/**
	 * Fetches the view of a navigation and puts it into the page. Its address is already
	 * in the address bar, so if something goes wrong, a reload is enough.
	 * @param {NavigateEvent} e
	 */
	async function load(e) {
		latest = e;
		stream.classList.add('freshtiles-loading');
		try {
			await settleMarks();
			if (loadingMore()) {
				throw new Error('load more');
			}
			const res = await fetch(e.destination.url, { credentials: 'same-origin', signal: e.signal });
			if (!res.ok || !isStreamUrl(new URL(res.url))) {
				throw new Error('response');
			}
			const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
			e.signal.throwIfAborted();
			if (loadingMore() || Object.keys(pending_entries).length > 0) {
				throw new Error('busy');
			}
			// At the end of a list, the arrows of FreshRSS go on to another feed
			const reading = e.navigationType === 'push' && activeArticle() !== null;
			swap(doc);
			if (reading) {
				continueReading();
			}
		} catch (err) {
			if (!e.signal.aborted) {
				console.warn('FreshTiles: in-page navigation aborted (' + err.message + '), loading normally');
				location.reload();
			}
		} finally {
			if (latest === e) {
				stream.classList.remove('freshtiles-loading');
			}
		}
	}

	/**
	 * Takes over links, searches, back and forward between normal views.
	 * @param {NavigateEvent} e
	 */
	function onNavigate(e) {
		if (e.canIntercept && !e.hashChange && !e.formData && e.downloadRequest === null &&
			e.navigationType !== 'reload' && isStreamUrl(new URL(e.destination.url))) {
			e.intercept({ handler: () => load(e), scroll: 'manual' });
		}
	}

	/** Sets up the page and then reveals it (freshtiles.css holds it back until then). */
	function init() {
		try {
			setup();
		} finally {
			document.documentElement.classList.add('freshtiles-ready');
		}
	}

	function setup() {
		updateHeading();
		const aside = document.getElementById('aside_feed');
		if (aside) {
			new MutationObserver(updateHeading).observe(aside, {
				subtree: true,
				attributes: true,
				attributeFilter: ['data-unread', 'class'],
			});
		}

		const close = document.createElement('button');
		close.type = 'button';
		close.className = 'freshtiles-close';
		close.addEventListener('click', closeArticle);
		document.body.append(close);
		labelClose();

		// The arrows of FreshRSS: remember the open article before their own handler
		// runs (capture), compare afterwards (bubbling).
		const arrows = document.getElementById('nav_entries');
		let previous = null;
		arrows?.addEventListener('click', () => {
			previous = activeArticle();
		}, true);
		arrows?.addEventListener('click', () => {
			const article = activeArticle();
			if (previous && article && article !== previous) {
				fadeContent(article);
			}
		});

		document.addEventListener('keydown', (e) => {
			if (e.key !== 'Escape' || e.defaultPrevented || !activeArticle()) {
				return;
			}
			if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]')) {
				return;
			}
			// An open dropdown (via :target) takes precedence.
			if (document.querySelector('.dropdown-target:target')) {
				return;
			}
			e.preventDefault();
			// Otherwise FreshRSS would also close the window of the global view
			e.stopPropagation();
			closeArticle();
		}, true);

		// The dimmed background is a pseudo-element of body or of the window.
		document.addEventListener('click', (e) => {
			const url = linkedArticle(e);
			if (url) {
				e.preventDefault();
				openOver(url);
			} else if ((e.target === document.body || e.target === stream) && activeArticle()) {
				closeArticle();
			}
		});

		// The window of the global view (#panel) is filled by FreshRSS after a click
		stream = document.querySelector('#stream.normal, #panel');
		if (!stream) {
			return;
		}

		// FreshRSS scrolls to the tile when opening and closing. Here the article
		// appears in the reading pane, so the grid stays in place on clicks; otherwise
		// the tiles scrolled past would count as read, depending on the settings.
		// Remember before stream.onclick (capture), reset afterwards (bubbling at document).
		const inWindow = stream.id === 'panel';
		const scroller = inWindow ? stream : document.scrollingElement;
		let keepY = null;
		stream.addEventListener('click', (e) => {
			keepY = e.target instanceof Element && e.target.closest('.flux_header') ? scroller.scrollTop : null;
		}, true);
		document.addEventListener('click', () => {
			if (keepY !== null && scroller.scrollTop !== keepY) {
				scroller.scrollTop = keepY;
			}
			keepY = null;
		});

		// Where the window grows from, and its heading (both used in freshtiles.css)
		document.addEventListener('click', (e) => {
			const link = e.target instanceof Element && e.target.closest('.open-panel');
			if (link) {
				stream.style.transformOrigin = e.clientX + 'px ' + e.clientY + 'px';
				stream.dataset.title = link.textContent.trim();
			}
		});

		sizes = new ResizeObserver((entries) => {
			for (const entry of entries) {
				if (entry.target === stream) {
					const width = entry.contentRect.width;
					if (width !== streamWidth) {
						streamWidth = width;
						measureStream();
					}
				} else {
					fit(entry.target, entry.borderBoxSize?.[0]?.blockSize);
				}
			}
		});
		measureStream();
		sizes.observe(stream);
		const children = [...stream.children];
		children.forEach(prepare);
		// Measure in the normal grid (same column width, align-items: start),
		// and only then switch to the staggered one
		fitNow(children);
		stream.classList.add('freshtiles-masonry');

		new MutationObserver((records) => {
			for (const record of records) {
				record.addedNodes.forEach((node) => {
					// Tiles that arrive after page load fade in (animation in freshtiles.css)
					if (node instanceof Element && node.classList.contains('flux')) {
						node.classList.add('freshtiles-new');
					}
					prepare(node);
				});
				record.removedNodes.forEach((node) => {
					if (node instanceof Element) {
						sizes.unobserve(node);
					}
				});
			}
		}).observe(stream, { childList: true });

		if (!inWindow && localStorage.getItem('freshtiles-nav') !== 'off' && 'navigation' in window) {
			window.navigation.addEventListener('navigate', onNavigate);
		}
	}

	// FreshRSS loads theme scripts async; DOMContentLoaded may already be over.
	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', init);
	} else {
		init();
	}
})();
