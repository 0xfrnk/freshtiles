/**
 * FreshTiles – Verhalten zum Theme. Alles hier ist Zugabe: Ohne das Skript bleibt
 * ein gleichmäßiges Kachelraster und FreshRSS funktioniert unverändert.
 *
 * - schaltet Dark Reader ab (das Theme hat eine eigene dunkle Variante)
 * - entfernt Vorschaubilder, die nicht laden oder nur Pixel/Icons sind
 * - versetztes Raster: jede Kachel belegt so viele Rasterzeilen wie sie hoch ist
 * - Aufmacher: erstes Artikelbild eines Tages wird zur breiten Kachel
 * - relative Zeitangaben („vor 5 Min.“), volles Datum als Tooltip
 * - Seitentitel mit Ungelesen-Zähler in der Werkzeugleiste
 * - Lesebereich schließen per Esc, Schließen-Knopf oder Klick daneben
 * - Filter, Feeds und Kategorien wechseln ohne Neuladen
 */
/* globals context, enforce_referrer_allowlist, init_load_more, load_more, load_more_posts:writable, mark_read_queue, pending_entries,
	send_mark_queue_tick, send_mark_read_queue_timeout, toggle_aside_click, toggle_bigMarkAsRead_button, url_load_more:writable */
(function () {
	'use strict';

	// Dark Reader würde die dunkle Variante ein zweites Mal umfärben.
	// Das Meta-Tag ist sein offizieller Abschalter für Seiten mit eigenem Dark Mode.
	if (!document.querySelector('meta[name="darkreader-lock"]')) {
		const lock = document.createElement('meta');
		lock.name = 'darkreader-lock';
		document.head.append(lock);
	}

	const THUMB = '.flux_header li.thumbnail img';
	/** Bilder unter dieser Breite gelten als Tracking-Pixel oder Icon. */
	const MIN_THUMB_WIDTH = 120;
	/** Mindestbreite, damit ein Bild als Aufmacher über zwei Spalten nicht verpixelt. */
	const MIN_FEATURE_WIDTH = 560;
	/** Höhe einer Rasterzeile in px; muss zu --freshtiles-row in freshtiles.css passen. */
	const ROW = 4;
	/** Ab hier liegt die Seitenleiste über dem Inhalt (wie in FreshRSS’ main.js). */
	const NARROW = '(max-width: 840px)';
	/** So lange wartet der Pfeil „Nächster Artikel“ höchstens aufs Nachladen. */
	const LOAD_TIMEOUT = 10000;

	const lang = document.documentElement.lang || 'en';
	const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto', style: 'short' });
	// UTC, weil wallClock() die Zeitzone schon eingerechnet hat
	const fmtTime = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
	const fmtWeekday = new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' });
	const fmtDay = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', timeZone: 'UTC' });
	const fmtDayYear = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

	/** Texte, die FreshRSS nicht mitliefert; Sprachen ohne Eintrag bekommen Englisch. */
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
	 * Ruft cb auf, sobald das Bild geladen ist (sofort, wenn es schon da ist).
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
	 * Entfernt ein geladenes Vorschaubild, wenn es zu klein ist.
	 * @param {HTMLImageElement} img
	 */
	function checkThumb(img) {
		if (img.complete && img.naturalWidth < MIN_THUMB_WIDTH) {
			img.remove();
		}
	}

	// load/error steigen nicht auf, deshalb in der Capture-Phase lauschen.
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
	 * Verschiebt einen Zeitpunkt so, dass seine UTC-Felder die Ortszeit in der
	 * Zeitzone aus den FreshRSS-Einstellungen zeigen (die des Browsers kann abweichen).
	 * @param {Date} date
	 * @param {string} iso Zeitangabe von FreshRSS mit Versatz, z. B. „…T17:12:00+01:00“
	 * @returns {Date}
	 */
	function wallClock(date, iso) {
		const [, sign, hours, minutes] = iso.match(/([+-])(\d\d):(\d\d)$/) ?? ['', '+', '0', '0'];
		return new Date(date.getTime() + Number(sign + '1') * (hours * 60 + Number(minutes)) * 60000);
	}

	/**
	 * Kurze, relative Zeitangabe zu einem Datum; beide Werte aus wallClock().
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
	 * Ersetzt die Datumsangabe einer Kachel oder Aktionsleiste durch eine relative.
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
	 * Setzt den Zeilen-Span eines Rasterelements nach seiner Höhe.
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

	/** Liest Spaltenzahl und Abstand des Rasters neu. */
	function measureStream() {
		const style = getComputedStyle(stream);
		gap = parseFloat(style.columnGap) || 0;
		const cols = String(style.gridTemplateColumns.split(' ').filter(Boolean).length);
		if (stream.dataset.freshtilesCols !== cols) {
			stream.dataset.freshtilesCols = cols;
		}
	}

	/**
	 * Macht den ersten Artikel eines Tages zum Aufmacher, wenn er ein großes Bild
	 * hat. Nur der erste: Er beginnt eine neue Rasterzeile, die breite Kachel
	 * reißt so keine Lücke.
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
	 * Bereitet ein neues Element im Artikelstrom vor.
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
	 * Setzt die Spans sofort statt erst per ResizeObserver: alle Höhen lesen,
	 * dann schreiben (ein Layoutdurchlauf). Sonst zeigt ein Zwischenbild die
	 * Elemente übereinander.
	 * @param {Element[]} elements
	 */
	function fitNow(elements) {
		const heights = elements.map((el) => el.getBoundingClientRect().height);
		elements.forEach((el, i) => fit(el, heights[i]));
	}

	/** @returns {HTMLElement|null} der im Lesebereich geöffnete Artikel */
	function activeArticle() {
		return document.querySelector('#stream.normal > .flux.active');
	}

	/** Schließt den geöffneten Artikel über FreshRSS’ eigenen Umschalter. */
	function closeArticle() {
		const header = activeArticle()?.querySelector('.flux_header');
		if (header) {
			header.click();
		}
	}

	/**
	 * Vorheriger oder nächster Artikel im Strom; Tagestrenner zählen nicht.
	 * @param {Element} article
	 * @param {number} dir -1 zurück, 1 vor
	 * @returns {HTMLElement|null}
	 */
	function neighbor(article, dir) {
		let el = article;
		do {
			el = dir < 0 ? el.previousElementSibling : el.nextElementSibling;
		} while (el && !el.classList.contains('flux'));
		return el;
	}

	/** @returns {boolean} ob FreshRSS noch eine weitere Seite nachladen kann */
	function canLoadMore() {
		return typeof url_load_more === 'string' && url_load_more !== '';
	}

	/** Sperrt die Pfeile am Anfang und Ende der Liste und während des Nachladens. */
	function updateStepButtons() {
		const current = activeArticle();
		if (!current || !prevButton || !nextButton) {
			return;
		}
		prevButton.disabled = stepping || neighbor(current, -1) === null;
		nextButton.disabled = stepping || (neighbor(current, 1) === null && !canLoadMore());
	}

	/**
	 * Lädt die nächste Seite über FreshRSS und wartet auf den Artikel nach article.
	 * @param {Element} article
	 * @returns {Promise<HTMLElement|null>} null, wenn nichts kam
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
	 * Öffnet den vorherigen oder nächsten Artikel im Lesebereich, wie ein Klick
	 * auf dessen Kachel (markiert also nach denselben Einstellungen als gelesen).
	 * @param {number} dir -1 zurück, 1 vor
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
		// Raster hinter dem Lesebereich folgt, damit die Kachel beim Schließen sichtbar ist
		target.scrollIntoView({ block: 'nearest' });
		// Beim Blättern fährt der Lesebereich nicht erneut herein. Er selbst bleibt
		// deckend, nur sein Inhalt blendet über; sonst schiene das Raster durch.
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

	/** @returns {HTMLElement|null} Titel-Element des aktiven Eintrags in der Seitenleiste */
	function activeNavTitle() {
		return document.querySelector('#aside_feed .item.feed.active .item-title') ||
			document.querySelector('#aside_feed .tree-folder.active > .tree-folder-title .title');
	}

	/**
	 * Zeigt Name und Ungelesen-Zahl der aktuellen Auswahl in der Werkzeugleiste.
	 * Die Zahl entfällt, wo FreshRSS sie auch in der Seitenleiste ausblendet.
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
		// FreshRSS trennt Tausender mit einem schmalen Leerzeichen
		const unread = 'unreadHide' in source.dataset ? 0 : Number((source.dataset.unread ?? '').replace(/\D/g, ''));
		box.firstChild.textContent = name;
		box.lastChild.textContent = unread > 0 ? unread.toLocaleString(lang) + ' ' + texts.unread : '';
	}

	/**
	 * Übernimmt den gespeicherten Zustand der Seitenleiste vorab. FreshRSS setzt
	 * ihn erst, wenn main.js läuft (init_nav_menu); bis dahin stünde die Leiste
	 * da und Werkzeugleiste und Raster sprängen danach um ihre Breite. Gleiche
	 * Regel wie dort, main.js findet den Zustand danach schon vor.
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

	/* === Wechsel ohne Neuladen
	 * Filter, Feeds und Kategorien laden die neue Ansicht im Hintergrund; getauscht
	 * werden nur Raster, Werkzeugleiste, Markierungen der Seitenleiste, Suchfelder
	 * und Titel. Bei allem Unerwarteten lädt die Seite normal neu. Abschalten:
	 * localStorage.setItem('freshtiles-nav', 'off').
	 * Nutzt Globale aus FreshRSS’ main.js: context, pending_entries, mark_read_queue,
	 * send_mark_queue_tick, send_mark_read_queue_timeout, load_more, init_load_more,
	 * toggle_bigMarkAsRead_button, enforce_referrer_allowlist, toggle_aside_click. */

	/** Bereiche, deren Links eine andere Ansicht ins Raster holen */
	const NAV_SCOPE = '#nav_menu_actions, #aside_feed, #new-article';
	/** Bleiben in der Werkzeugleiste: FreshRSS bindet Ereignisse direkt an sie */
	const NAV_KEEP = '#nav_menu_toggle_aside, #nav_menu_actualize, .freshtiles-heading';
	/** Feed-Menüs, die FreshRSS erst beim ersten Klick aus einer Vorlage einsetzt */
	const LAZY_MENU = 'ul.dropdown-menu, a.dropdown-close';

	/** Adresse der angezeigten Ansicht ohne Anker */
	let shownUrl = '';
	/** @type {AbortController|null} laufender Wechsel */
	let pending = null;

	/**
	 * @param {string} href
	 * @returns {string} Adresse ohne Anker
	 */
	function withoutHash(href) {
		return href.split('#')[0];
	}

	/**
	 * Ob die Adresse eine Normalansicht dieser Instanz ist (Feed, Kategorie, Filter).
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
	 * Schickt gesammelte Gelesen-Markierungen sofort ab und wartet, bis FreshRSS
	 * alle laufenden Markierungen (auch Favoriten) beantwortet hat: Die Antwort
	 * sucht die Kacheln per ID, nach dem Austausch fehlten sie.
	 * @returns {Promise<void>} schlägt nach 5 s ohne Antwort fehl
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

	/** @returns {boolean} ob FreshRSS gerade Kacheln nachlädt (die landeten sonst in der neuen Ansicht) */
	function loadingMore() {
		return typeof load_more !== 'undefined' && load_more;
	}

	/**
	 * Ordnet zwei gleich aufgebaute Bäume einander zu.
	 * @param {Element} a vorhandenes Element
	 * @param {Element} b Gegenstück aus der neuen Seite
	 * @param {Array<Element[]>} [pairs]
	 * @returns {Array<Element[]>} Paare [vorhanden, neu]
	 * @throws {Error} wenn der Aufbau abweicht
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
	 * Ob ein Attribut der Seitenleiste dem Browser gehört: FreshRSS merkt sich
	 * aufgeklappte Kategorien selbst (Klasse und Höhe der Liste, Pfeil-Icon).
	 * @param {Element} el
	 * @param {string} name
	 * @returns {boolean}
	 */
	function isClientState(el, name) {
		return (el.matches('ul.tree-folder-items') && (name === 'class' || name === 'style')) ||
			((name === 'src' || name === 'alt') && el.closest('.dropdown-toggle') !== null);
	}

	/**
	 * Überträgt die Attribute der neuen Seitenleiste (aktiver Eintrag, Zähler,
	 * Links mit Filter) auf die vorhandene; ausgeblendet bleibt ausgeblendet.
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
	 * Kategorien, deren Auswahl sich ändert, und ob FreshRSS sie danach offen
	 * zeigen würde (Einstellung „Kategorien aufklappen“). Vor syncAside lesen.
	 * @param {Array<Element[]>} pairs
	 * @returns {Array<[Element, boolean]>} [Kategorie, soll offen sein]
	 */
	function changedCategories(pairs) {
		return pairs
			.filter(([el, next]) => el.matches('li.tree-folder.category') &&
				el.classList.contains('active') !== next.classList.contains('active'))
			.map(([el, next]) => [el, next.querySelector(':scope > ul.tree-folder-items')?.classList.contains('active') === true]);
	}

	/**
	 * Klappt Kategorien wie beim Seitenaufbau auf oder zu, über den Pfeil von
	 * FreshRSS: so laufen dessen Animation und Merkfunktion mit.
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
	 * Übernimmt die versteckten Felder der Suche (Ansicht, Feed, Filter), damit
	 * eine Suche in der neuen Ansicht sucht.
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
	 * Tauscht die angezeigte Ansicht gegen die aus doc.
	 * @param {Document} doc
	 * @throws {Error} wenn doc nicht passt (dann ist noch nichts verändert)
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
		// Gleiche Sitzung, sonst wären Formulare und Markierungen ungültig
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
		// Mobil liegt die Seitenleiste über dem Inhalt: nach der Auswahl schließen
		if (window.matchMedia(NARROW).matches && aside.classList.contains('visible') &&
			typeof toggle_aside_click === 'function') {
			toggle_aside_click(false);
		}

		const fresh = document.adoptNode(nextStream);
		if (typeof enforce_referrer_allowlist === 'function') {
			enforce_referrer_allowlist(fresh);
		}
		// Wie beim Seitenaufbau: im normalen Raster messen, dann umschalten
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
		// FreshRSS stellt die gemerkte Scrollhöhe der Seitenleiste beim nächsten
		// echten Seitenaufbau wieder her; hier ist sie nie verlassen worden
		sessionStorage.removeItem('FreshRSS_sidebar_scrollTop');
	}

	/**
	 * Öffnet eine Normalansicht ohne Neuladen; geht etwas schief, normal.
	 * @param {string} href
	 * @param {boolean} push neuer Verlaufseintrag (nicht bei Zurück/Vor)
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
	 * Fängt Klicks auf Filter, Feeds und Kategorien ab. Läuft nach FreshRSS’
	 * eigenen Handlern (Bubbling): Was die verhindert haben, bleibt unberührt.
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

	/** Zurück und Vor zwischen Ansichten, ebenfalls ohne Neuladen. */
	function onPopState() {
		if (withoutHash(location.href) !== shownUrl) {
			go(location.href, false);
		}
	}

	/** Richtet die Seite ein und gibt sie danach frei (freshtiles.css hält sie bis dahin zurück). */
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
			// Ein offenes Dropdown (per :target) hat Vorrang.
			if (document.querySelector('.dropdown-target:target')) {
				return;
			}
			e.preventDefault();
			closeArticle();
		});

		// Der abgedunkelte Hintergrund ist ein Pseudo-Element von body.
		document.addEventListener('click', (e) => {
			if (e.target === document.body && activeArticle()) {
				closeArticle();
			}
		});

		stream = document.querySelector('#stream.normal');
		if (!stream || stream.classList.contains('alert-warn')) {
			return;
		}

		// FreshRSS scrollt beim Öffnen und Schließen zur Kachel. Der Artikel
		// erscheint hier im Lesebereich, also bleibt das Raster bei Klicks stehen;
		// sonst gälten die überscrollten Kacheln je nach Einstellung als gelesen.
		// Merken vor stream.onclick (Capture), zurücksetzen danach (Bubbling an document).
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
		// Im normalen Raster messen (gleiche Spaltenbreite, align-items: start),
		// erst dann aufs versetzte umschalten
		fitNow(children);
		stream.classList.add('freshtiles-masonry');

		new MutationObserver((records) => {
			for (const record of records) {
				record.addedNodes.forEach((node) => {
					// Nur nachgeladene Kacheln blenden ein (Animation in freshtiles.css)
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

	// FreshRSS lädt Theme-Skripte async; DOMContentLoaded kann schon vorbei sein.
	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', init);
	} else {
		init();
	}
})();
