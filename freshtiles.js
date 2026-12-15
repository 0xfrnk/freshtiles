/**
 * FreshTiles – behaviour for the theme. Everything here is an extra: without the
 * script an even tile grid remains and FreshRSS works as usual.
 *
 * - turns off Dark Reader (the theme has a dark variant of its own)
 * - removes thumbnails that do not load or are just pixels or icons
 * - staggered grid: each tile spans as many grid rows as it is high
 * - feature tile: the first article image of a day becomes a wide tile
 * - relative times (“5 min. ago”), full date as a tooltip
 * - page heading with unread counter in the toolbar
 * - closes the reading pane with Esc, the close button or a click outside
 * - switches filters, feeds and categories without a reload
 */
/* globals context, enforce_referrer_allowlist, init_load_more, load_more, load_more_posts, mark_read_queue, pending_entries,
	send_mark_queue_tick, send_mark_read_queue_timeout, toggle_aside_click, toggle_bigMarkAsRead_button, url_load_more */
(function () {
	'use strict';

	// Dark Reader would recolour the dark variant a second time.
	// The meta tag is its official switch for pages with a dark mode of their own.
	if (!document.querySelector('meta[name="darkreader-lock"]')) {
		const lock = document.createElement('meta');
		lock.name = 'darkreader-lock';
		document.head.append(lock);
	}

	const THUMB = '.flux_header li.thumbnail img';
	/** Images narrower than this count as a tracking pixel or icon. */
	const MIN_THUMB_WIDTH = 120;
	/** Minimum width for an image to stay sharp as a feature tile across two columns. */
	const MIN_FEATURE_WIDTH = 560;
	/** Height of a grid row in px; must match --freshtiles-row in freshtiles.css. */
	const ROW = 4;
	/** Up to this width the sidebar lies on top of the content (as in FreshRSS’ main.js). */
	const NARROW = '(max-width: 840px)';
	/** Longest time the “Next article” arrow waits for more articles to load. */
	const LOAD_TIMEOUT = 10000;

	const lang = document.documentElement.lang || 'en';
	const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto', style: 'short' });
	// UTC, because wallClock() has already applied the time zone
	const fmtTime = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
	const fmtWeekday = new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' });
	const fmtDay = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', timeZone: 'UTC' });
	const fmtDayYear = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

	/** Texts that FreshRSS does not provide; languages without an entry get English. */
	const TEXTS = {
		de: { unread: 'ungelesen', prev: 'Vorheriger Artikel', next: 'Nächster Artikel', close: 'Schließen (Esc)' },
		en: { unread: 'unread', prev: 'Previous article', next: 'Next article', close: 'Close (Esc)' },
	};
	const texts = TEXTS[lang.split('-')[0]] ?? TEXTS.en;

	/** @type {HTMLElement|null} */
	let stream = null;
	/** @type {ResizeObserver|null} */
	let sizes = null;
	let gap = 0;
	let streamWidth = 0;
	/** @type {HTMLButtonElement|null} */
	let prevButton = null;
	/** @type {HTMLButtonElement|null} */
	let nextButton = null;
	let stepping = false;

	/**
	 * Calls cb as soon as the image is loaded (at once if it already is).
	 * @param {HTMLImageElement} img
	 * @param {Function} cb
	 */
	function whenLoaded(img, cb) {
		if (img.complete) {
			cb();
		} else {
			img.addEventListener('load', () => cb(), { once: true });
		}
	}

	/**
	 * Removes a loaded thumbnail if it is too small.
	 * @param {HTMLImageElement} img
	 */
	function checkThumb(img) {
		if (img.complete && img.naturalWidth < MIN_THUMB_WIDTH) {
			img.remove();
		}
	}

	// load and error do not bubble, so listen in the capture phase.
	document.addEventListener('load', (e) => {
		if (e.target instanceof HTMLImageElement && e.target.matches(THUMB)) {
			checkThumb(e.target);
		}
	}, true);

	document.addEventListener('error', (e) => {
		if (e.target instanceof HTMLImageElement && e.target.matches(THUMB)) {
			e.target.remove();
		}
	}, true);

	/**
	 * Shifts a point in time so that its UTC fields show the local time in the time
	 * zone from the FreshRSS settings (the one of the browser may differ).
	 * @param {Date} date
	 * @param {string} iso time from FreshRSS including the offset, e.g. “…T17:12:00+01:00”
	 * @returns {Date}
	 */
	function wallClock(date, iso) {
		const [, sign, hours, minutes] = iso.match(/([+-])(\d\d):(\d\d)$/) ?? ['', '+', '0', '0'];
		return new Date(date.getTime() + Number(sign + '1') * (hours * 60 + Number(minutes)) * 60000);
	}

	/**
	 * Short relative time for a date; both values come from wallClock().
	 * @param {Date} date
	 * @param {Date} now
	 * @returns {string}
	 */
	function relative(date, now) {
		const seconds = (now - date) / 1000;
		if (seconds < 60) {
			return rtf.format(0, 'second');
		}
		if (seconds < 3600) {
			return rtf.format(-Math.round(seconds / 60), 'minute');
		}
		const today = new Date(now);
		today.setUTCHours(0, 0, 0, 0);
		if (date >= today) {
			return rtf.format(-Math.round(seconds / 3600), 'hour');
		}
		const yesterday = new Date(today);
		yesterday.setUTCDate(today.getUTCDate() - 1);
		if (date >= yesterday) {
			return rtf.format(-1, 'day') + ', ' + fmtTime.format(date);
		}
		const weekAgo = new Date(today);
		weekAgo.setUTCDate(today.getUTCDate() - 6);
		if (date >= weekAgo) {
			return fmtWeekday.format(date) + ', ' + fmtTime.format(date);
		}
		return (date.getUTCFullYear() === now.getUTCFullYear() ? fmtDay : fmtDayYear).format(date);
	}

	/**
	 * Replaces the date on a tile or action bar with a relative one.
	 * @param {HTMLTimeElement} time
	 * @param {Date} now
	 */
	function applyRelative(time, now) {
		const iso = time.getAttribute('datetime');
		const date = new Date(iso);
		if (Number.isNaN(date.getTime())) {
			return;
		}
		if (!time.dataset.freshtilesFull) {
			time.dataset.freshtilesFull = time.textContent.trim();
			time.title = time.dataset.freshtilesFull;
		}
		const text = relative(wallClock(date, iso), wallClock(now, iso));
		if (time.textContent !== text) {
			time.textContent = text;
		}
	}

	/**
	 * @param {ParentNode} root
	 */
	function updateTimes(root) {
		const now = new Date();
		root.querySelectorAll(':is(.flux_header, .bottom) time[datetime]').forEach((t) => applyRelative(t, now));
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
	 * Turns the first article of a day into the feature tile if it has a large image.
	 * Only the first one: it starts a new grid row, so the wide tile does not leave
	 * a gap.
	 * @param {Element} transition
	 */
	function markFeature(transition) {
		const card = transition.nextElementSibling;
		const img = card?.classList.contains('flux') ? card.querySelector(THUMB) : null;
		if (!img) {
			return;
		}
		whenLoaded(img, () => {
			if (img.isConnected && img.naturalWidth >= MIN_FEATURE_WIDTH) {
				card.classList.add('freshtiles-feature');
			}
		});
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
		if (el.classList.contains('transition')) {
			markFeature(el);
		}
		updateTimes(el);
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
		return document.querySelector('#stream.normal > .flux.active');
	}

	/** Closes the open article with FreshRSS’ own toggle. */
	function closeArticle() {
		const header = activeArticle()?.querySelector('.flux_header');
		if (header) {
			header.click();
		}
	}

	/**
	 * Previous or next article in the stream; day separators do not count.
	 * @param {Element} article
	 * @param {number} dir -1 back, 1 forward
	 * @returns {HTMLElement|null}
	 */
	function neighbor(article, dir) {
		let el = article;
		do {
			el = dir < 0 ? el.previousElementSibling : el.nextElementSibling;
		} while (el && !el.classList.contains('flux'));
		return el;
	}

	/** @returns {boolean} whether FreshRSS can load another page */
	function canLoadMore() {
		return typeof url_load_more === 'string' && url_load_more !== '';
	}

	/** Disables the arrows at the start and end of the list and while loading more. */
	function updateStepButtons() {
		const current = activeArticle();
		if (!current || !prevButton || !nextButton) {
			return;
		}
		prevButton.disabled = stepping || neighbor(current, -1) === null;
		nextButton.disabled = stepping || (neighbor(current, 1) === null && !canLoadMore());
	}

	/**
	 * Loads the next page through FreshRSS and waits for the article after the given one.
	 * @param {Element} article
	 * @returns {Promise<HTMLElement|null>} null if nothing arrived
	 */
	function loadNext(article) {
		return new Promise((resolve) => {
			const finish = (el) => {
				observer.disconnect();
				clearTimeout(timer);
				resolve(el);
			};
			const observer = new MutationObserver(() => {
				const next = neighbor(article, 1);
				if (next) {
					finish(next);
				}
			});
			const timer = setTimeout(() => finish(null), LOAD_TIMEOUT);
			observer.observe(stream, { childList: true });
			load_more_posts();
		});
	}

	/**
	 * Opens the previous or next article in the reading pane, like a click on its
	 * tile (so it is marked as read according to the same settings).
	 * @param {number} dir -1 back, 1 forward
	 */
	async function step(dir) {
		const current = activeArticle();
		if (!current || stepping) {
			return;
		}
		let target = neighbor(current, dir);
		if (!target && dir > 0 && canLoadMore()) {
			stepping = true;
			updateStepButtons();
			try {
				target = await loadNext(current);
			} finally {
				stepping = false;
			}
		}
		if (!target || activeArticle() !== current) {
			updateStepButtons();
			return;
		}
		target.querySelector('.flux_header')?.click();
		// The grid behind the reading pane follows, so that the tile is visible after closing
		target.scrollIntoView({ block: 'nearest' });
		// When paging, the reading pane does not slide in again. The pane itself stays
		// opaque and only its content fades; otherwise the grid would shine through.
		const content = target.querySelector('.flux_content');
		if (content) {
			content.getAnimations().forEach((animation) => animation.cancel());
			if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
				const css = getComputedStyle(content);
				const timing = {
					duration: parseFloat(css.getPropertyValue('--freshtiles-fast')) * 1000,
					easing: css.getPropertyValue('--freshtiles-ease'),
				};
				for (const child of content.children) {
					child.animate({ opacity: [0, 1] }, timing);
				}
			}
		}
	}

	/**
	 * @param {string} className
	 * @param {string} title
	 * @param {Function} onClick
	 * @returns {HTMLButtonElement}
	 */
	function makeButton(className, title, onClick) {
		const button = document.createElement('button');
		button.type = 'button';
		button.className = className;
		button.title = title;
		button.setAttribute('aria-label', title);
		button.addEventListener('click', onClick);
		return button;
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

	/**
	 * Applies the saved state of the sidebar early. FreshRSS only sets it once
	 * main.js runs (init_nav_menu); until then the sidebar would be visible, and
	 * toolbar and grid would jump by its width afterwards. Same rule as there, so
	 * main.js finds the state already in place.
	 */
	function applyAsideState() {
		const aside = document.querySelector('.aside');
		const toggle = document.querySelector('#nav_menu_toggle_aside button');
		const main = document.getElementById('stream');
		const view = ['normal', 'reader'].find((v) => main?.classList.contains(v));
		if (!aside || !toggle || !view || window.matchMedia(NARROW).matches) {
			return;
		}
		if (sessionStorage.getItem(`FreshRSS_aside-toggled_${view}`) === '0' && toggle.classList.contains('active')) {
			toggle.classList.remove('active');
			aside.classList.remove('visible');
			aside.classList.add('is-hidden');
		}
	}

	/* === Switching without a reload
	 * Filters, feeds and categories load the new view in the background; only the
	 * grid, the toolbar, the highlights in the sidebar, the search fields and the
	 * title are replaced. If anything unexpected happens, the page loads normally.
	 * To turn this off: localStorage.setItem('freshtiles-nav', 'off').
	 * Uses globals from FreshRSS’ main.js: context, pending_entries, mark_read_queue,
	 * send_mark_queue_tick, send_mark_read_queue_timeout, load_more, init_load_more,
	 * toggle_bigMarkAsRead_button, enforce_referrer_allowlist, toggle_aside_click. */

	/** Areas whose links bring another view into the grid */
	const NAV_SCOPE = '#nav_menu_actions, #aside_feed, #new-article';
	/** Stay in the toolbar: FreshRSS binds events directly to them */
	const NAV_KEEP = '#nav_menu_toggle_aside, #nav_menu_actualize, .freshtiles-heading';
	/** Feed menus that FreshRSS only inserts from a template on the first click */
	const LAZY_MENU = 'ul.dropdown-menu, a.dropdown-close';

	/** Address of the current view without the hash */
	let shownUrl = '';
	/** @type {AbortController|null} switch in progress */
	let pending = null;

	/**
	 * @param {string} href
	 * @returns {string} address without the hash
	 */
	function withoutHash(href) {
		return href.split('#')[0];
	}

	/**
	 * Whether the address is a normal view of this instance (feed, category, filter).
	 * @param {URL} url
	 * @returns {boolean}
	 */
	function isStreamUrl(url) {
		const c = url.searchParams.get('c');
		const a = url.searchParams.get('a');
		return url.origin === location.origin && url.pathname === location.pathname &&
			(!c || c === 'index') && (!a || a === 'normal');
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
	 * Matches two trees of the same structure with each other.
	 * @param {Element} a existing element
	 * @param {Element} b counterpart from the new page
	 * @param {Array<Element[]>} [pairs]
	 * @returns {Array<Element[]>} pairs of [existing, new]
	 * @throws {Error} if the structure differs
	 */
	function pairUp(a, b, pairs = []) {
		let kids = [...a.children];
		if (kids.length !== b.children.length && !b.querySelector(':scope > ul.dropdown-menu')) {
			kids = kids.filter((el) => !el.matches(LAZY_MENU));
		}
		if (a.tagName !== b.tagName || kids.length !== b.children.length) {
			throw new Error('aside');
		}
		pairs.push([a, b]);
		kids.forEach((el, i) => pairUp(el, b.children[i], pairs));
		return pairs;
	}

	/**
	 * Whether an attribute in the sidebar belongs to the browser: FreshRSS itself
	 * remembers unfolded categories (class and height of the list, arrow icon).
	 * @param {Element} el
	 * @param {string} name
	 * @returns {boolean}
	 */
	function isClientState(el, name) {
		return (el.matches('ul.tree-folder-items') && (name === 'class' || name === 'style')) ||
			((name === 'src' || name === 'alt') && el.closest('.dropdown-toggle') !== null);
	}

	/**
	 * Copies the attributes of the new sidebar (active entry, counters, links with
	 * filters) to the existing one; a hidden sidebar stays hidden.
	 * @param {Array<Element[]>} pairs
	 */
	function syncAside(pairs) {
		const aside = pairs[0][0];
		const hidden = aside.classList.contains('is-hidden');
		const visible = aside.classList.contains('visible');
		for (const [el, next] of pairs) {
			for (const name of el.getAttributeNames()) {
				if (!next.hasAttribute(name) && !isClientState(el, name)) {
					el.removeAttribute(name);
				}
			}
			for (const name of next.getAttributeNames()) {
				const value = next.getAttribute(name);
				if (el.getAttribute(name) !== value && !isClientState(el, name)) {
					el.setAttribute(name, value);
				}
			}
		}
		aside.classList.toggle('is-hidden', hidden);
		aside.classList.toggle('visible', visible);
	}

	/**
	 * Categories whose selection changes, and whether FreshRSS would show them
	 * unfolded afterwards (setting “Categories to unfold”). Read before syncAside.
	 * @param {Array<Element[]>} pairs
	 * @returns {Array<[Element, boolean]>} [category, should be open]
	 */
	function changedCategories(pairs) {
		return pairs
			.filter(([el, next]) => el.matches('li.tree-folder.category') &&
				el.classList.contains('active') !== next.classList.contains('active'))
			.map(([el, next]) => [el, next.querySelector(':scope > ul.tree-folder-items')?.classList.contains('active') === true]);
	}

	/**
	 * Folds or unfolds categories as on page load, using the arrow of FreshRSS: that
	 * way its animation and its memory of the state work as well.
	 * @param {Array<[Element, boolean]>} changes
	 */
	function foldCategories(changes) {
		for (const [category, open] of changes) {
			const isOpen = category.querySelector(':scope > ul.tree-folder-items')?.classList.contains('active') === true;
			if (isOpen !== open) {
				category.querySelector(':scope > .tree-folder-title > button.dropdown-toggle')?.click();
			}
		}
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
		const nav = document.querySelector('.nav_menu');
		const nextStream = doc.querySelector('#stream.normal');
		const nextAside = doc.getElementById('aside_feed');
		const nextNav = doc.querySelector('.nav_menu');
		if (!aside || !nav || !nextStream || !nextAside || !nextNav ||
			nextStream.classList.contains('alert-warn') || typeof init_load_more !== 'function') {
			throw new Error('structure');
		}
		// Same session, otherwise forms and marks would be invalid
		const vars = JSON.parse(doc.getElementById('jsonVars')?.textContent || '{}');
		if (!vars.context?.csrf || vars.context.csrf !== context.csrf) {
			throw new Error('session');
		}
		const pairs = pairUp(aside, nextAside);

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

		const folds = changedCategories(pairs);
		syncAside(pairs);
		foldCategories(folds);
		// On mobile the sidebar lies on top of the content: close it after a selection
		if (window.matchMedia(NARROW).matches && aside.classList.contains('visible') &&
			typeof toggle_aside_click === 'function') {
			toggle_aside_click(false);
		}

		const fresh = document.adoptNode(nextStream);
		if (typeof enforce_referrer_allowlist === 'function') {
			enforce_referrer_allowlist(fresh);
		}
		// As on page load: measure in the normal grid, then switch
		stream.className = fresh.className;
		stream.replaceChildren(...fresh.childNodes);
		window.scrollTo({ top: 0, behavior: 'instant' });
		const elements = [...stream.children];
		elements.forEach(prepare);
		fitNow(elements);
		stream.classList.add('freshtiles-masonry');

		init_load_more(stream);
		if (typeof toggle_bigMarkAsRead_button === 'function') {
			toggle_bigMarkAsRead_button();
		}
		updateHeading();
		// On the next real page load FreshRSS restores the saved scroll position of the
		// sidebar; here the sidebar was never left
		sessionStorage.removeItem('FreshRSS_sidebar_scrollTop');
	}

	/**
	 * Opens a normal view without a reload; if something goes wrong, with one.
	 * @param {string} href
	 * @param {boolean} push new history entry (not for back and forward)
	 */
	async function go(href, push) {
		pending?.abort();
		const ctrl = new AbortController();
		pending = ctrl;
		stream.classList.add('freshtiles-loading');
		try {
			await settleMarks();
			if (loadingMore()) {
				throw new Error('load more');
			}
			const res = await fetch(href, { credentials: 'same-origin', signal: ctrl.signal });
			const url = new URL(res.url);
			if (!res.ok || !isStreamUrl(url)) {
				throw new Error('response');
			}
			const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
			if (ctrl.signal.aborted) {
				return;
			}
			if (loadingMore() || Object.keys(pending_entries).length > 0) {
				throw new Error('busy');
			}
			swap(doc);
			if (push) {
				history.pushState(null, '', url.href);
			}
			shownUrl = withoutHash(location.href);
		} catch (err) {
			if (!ctrl.signal.aborted) {
				console.warn('FreshTiles: in-page navigation aborted (' + err.message + '), loading normally');
				location.assign(href);
			}
		} finally {
			if (pending === ctrl) {
				pending = null;
				stream.classList.remove('freshtiles-loading');
			}
		}
	}

	/**
	 * Catches clicks on filters, feeds and categories. Runs after FreshRSS’ own
	 * handlers (bubbling): whatever they have prevented stays untouched.
	 * @param {MouseEvent} e
	 */
	function onNavClick(e) {
		if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
			return;
		}
		const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
		if (!link || !link.closest(NAV_SCOPE) || link.target || link.hasAttribute('download') ||
			link.getAttribute('href').startsWith('#')) {
			return;
		}
		const url = new URL(link.href, location.href);
		if (!isStreamUrl(url) || (url.hash && withoutHash(url.href) === shownUrl)) {
			return;
		}
		e.preventDefault();
		go(url.href, true);
	}

	/** Back and forward between views, also without a reload. */
	function onPopState() {
		if (withoutHash(location.href) !== shownUrl) {
			go(location.href, false);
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
		applyAsideState();
		updateHeading();
		const aside = document.getElementById('aside_feed');
		if (aside) {
			new MutationObserver(updateHeading).observe(aside, {
				subtree: true,
				attributes: true,
				attributeFilter: ['data-unread', 'class'],
			});
		}

		document.querySelectorAll(THUMB).forEach(checkThumb);

		const bar = document.createElement('div');
		bar.className = 'freshtiles-reader-bar';
		prevButton = makeButton('freshtiles-prev', texts.prev, () => step(-1));
		nextButton = makeButton('freshtiles-next', texts.next, () => step(1));
		bar.append(prevButton, nextButton, makeButton('freshtiles-close', texts.close, closeArticle));
		document.body.append(bar);
		document.addEventListener('freshrss:openArticle', updateStepButtons);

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
			closeArticle();
		});

		// The dimmed background is a pseudo-element of body.
		document.addEventListener('click', (e) => {
			if (e.target === document.body && activeArticle()) {
				closeArticle();
			}
		});

		stream = document.querySelector('#stream.normal');
		if (!stream || stream.classList.contains('alert-warn')) {
			return;
		}

		// FreshRSS scrolls to the tile when opening and closing. Here the article
		// appears in the reading pane, so the grid stays in place on clicks; otherwise
		// the tiles scrolled past would count as read, depending on the settings.
		// Remember before stream.onclick (capture), reset afterwards (bubbling at document).
		let keepY = null;
		stream.addEventListener('click', (e) => {
			keepY = e.target instanceof Element && e.target.closest('.flux_header') ? window.scrollY : null;
		}, true);
		document.addEventListener('click', () => {
			if (keepY !== null && window.scrollY !== keepY) {
				window.scrollTo(0, keepY);
			}
			keepY = null;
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
					// Only tiles loaded later fade in (animation in freshtiles.css)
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

		setInterval(() => updateTimes(stream), 60000);

		if (localStorage.getItem('freshtiles-nav') !== 'off') {
			shownUrl = withoutHash(location.href);
			document.addEventListener('click', onNavClick);
			window.addEventListener('popstate', onPopState);
		}
	}

	// FreshRSS loads theme scripts async; DOMContentLoaded may already be over.
	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', init);
	} else {
		init();
	}
})();
