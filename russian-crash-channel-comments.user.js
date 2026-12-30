// ==UserScript==
// @name         Russian Crash Channel — Мнение экспертов
// @namespace    https://github.com/russiancrashchannel-comments
// @version      1.0.1
// @description  Добавляет кнопку «Мнение экспертов» под видео канала @russiancrashchannel6171: определяет номер текущей аварии с кадра и фильтрует живые комментарии YouTube (можно листать, лайкать, отвечать).
// @author       Antigravity
// @match        https://www.youtube.com/*
// @match        https://m.youtube.com/*
// @run-at       document-idle
// @grant        GM_addStyle
// @grant        unsafeWindow
// ==/UserScript==

(function () {
    'use strict';

    const TARGET_HANDLE = 'russiancrashchannel6171';
    const TARGET_HANDLE_RE = /\/@russiancrashchannel6171(?:\/|\?|#|$)/i;
    const STORAGE_KEY_CHANNEL_ID = 'rcc_channel_id';
    const STORAGE_KEY_VIEW_MODE = 'rcc_view_mode'; // 'drawer' | 'inline'
    const AUTO_LOAD_LIMIT = 200; // Initial auto-load cap (user can click «Загрузить все»)

    // =========================================================================
    // 1. State
    // =========================================================================
    const state = {
        videoId: null,
        isTargetChannel: false,
        panelOpen: false,
        viewMode: safeGetStorage(STORAGE_KEY_VIEW_MODE) || 'drawer',
        crashNumber: null,
        ocrConfidence: 0,
        ocrStatus: 'idle', // 'idle' | 'ok' | 'low' | 'not_found' | 'no_video'
        previewDataUrl: null,
        autoLoading: false,
        loadAllRequested: false,
        loadStopRequested: false,
        totalLoadedThreads: 0,
        matchedThreads: 0,
        allCommentsLoaded: false,
        observer: null,
        filterTimer: null,
        loaderTimer: null,
        navCheckTimer: null,
        channelPollCount: 0,
        buttonEl: null,
        buttonWrapEl: null,
        barEl: null,
        emptyEl: null,
        commentsEl: null,
    };

    function safeGetStorage(key) {
        try {
            return localStorage.getItem(key);
        } catch {
            return null;
        }
    }

    function safeSetStorage(key, val) {
        try {
            localStorage.setItem(key, val);
        } catch {
            // ignore storage errors
        }
    }

    // =========================================================================
    // 2. Styles (native YouTube dark/light theme via CSS variables)
    // =========================================================================
    const CSS = `
        /* Trigger button wrapper under video */
        .rcc-btn-wrap {
            display: inline-flex;
            align-items: center;
            gap: 8px;
            margin: 8px 0 4px 0;
            flex-wrap: wrap;
        }

        .rcc-expert-btn {
            display: inline-flex;
            align-items: center;
            gap: 8px;
            height: 36px;
            padding: 0 16px;
            border: 1px solid var(--yt-spec-10-percent-layer, rgba(255, 255, 255, 0.14));
            border-radius: 18px;
            background: var(--yt-spec-badge-chip-background, rgba(255, 255, 255, 0.1));
            color: var(--yt-spec-text-primary, #f1f1f1);
            font-family: "Roboto", "Arial", sans-serif;
            font-size: 14px;
            font-weight: 500;
            line-height: 1;
            cursor: pointer;
            transition: background 0.15s ease, border-color 0.15s ease, transform 0.08s ease;
            user-select: none;
            white-space: nowrap;
        }

        .rcc-expert-btn:hover {
            background: var(--yt-spec-button-chip-background-hover, rgba(255, 255, 255, 0.2));
        }

        .rcc-expert-btn:active {
            transform: scale(0.98);
        }

        .rcc-expert-btn.rcc-active {
            background: #cc0000;
            border-color: #ff4e45;
            color: #fff;
        }

        .rcc-expert-btn.rcc-active:hover {
            background: #b30000;
        }

        .rcc-expert-btn svg {
            width: 18px;
            height: 18px;
            flex-shrink: 0;
        }

        /* Drawer mode: keeps #comments in its exact DOM parent (no Polymer detach!) */
        body.rcc-drawer-open ytd-watch-flexy #secondary,
        body.rcc-drawer-open #secondary {
            visibility: hidden !important;
            pointer-events: none !important;
        }

        body.rcc-drawer-open ytd-watch-flexy #primary,
        body.rcc-drawer-open #primary {
            position: relative !important;
            z-index: 2019 !important;
        }

        #comments.rcc-drawer-mode {
            position: fixed !important;
            top: 56px !important;
            right: 0 !important;
            bottom: 0 !important;
            width: clamp(380px, 33vw, 520px) !important;
            max-width: 100vw !important;
            margin: 0 !important;
            padding: 0 14px 28px 14px !important;
            box-sizing: border-box !important;
            overflow-y: auto !important;
            overflow-x: hidden !important;
            z-index: 2019 !important;
            background: var(--yt-spec-base-background, #0f0f0f) !important;
            border-left: 1px solid var(--yt-spec-10-percent-layer, rgba(255, 255, 255, 0.14)) !important;
            box-shadow: -8px 0 32px rgba(0, 0, 0, 0.45) !important;
        }

        /* Keep inline comments area clean */
        #comments.rcc-inline-mode {
            position: relative !important;
        }

        /* Ensure #comments native header (Sort / Add comment) can be collapsed nicely */
        #comments.rcc-panel-active.rcc-hide-yt-header #sections > #header {
            display: none !important;
        }

        /* Sticky control bar inside #comments */
        .rcc-bar {
            position: sticky;
            top: 0;
            z-index: 30;
            margin: 0 -14px 12px -14px;
            padding: 12px 14px 10px 14px;
            background: var(--yt-spec-base-background, #0f0f0f);
            border-bottom: 1px solid var(--yt-spec-10-percent-layer, rgba(255, 255, 255, 0.14));
            font-family: "Roboto", "Arial", sans-serif;
            color: var(--yt-spec-text-primary, #f1f1f1);
            box-sizing: border-box;
        }

        #comments.rcc-inline-mode .rcc-bar {
            top: 56px;
            margin: 0 0 12px 0;
            border: 1px solid var(--yt-spec-10-percent-layer, rgba(255, 255, 255, 0.14));
            border-radius: 12px;
        }

        .rcc-bar-top {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            margin-bottom: 10px;
        }

        .rcc-bar-title {
            display: flex;
            align-items: center;
            gap: 8px;
            font-size: 15px;
            font-weight: 700;
            line-height: 1.2;
        }

        .rcc-bar-title-dot {
            width: 8px;
            height: 8px;
            border-radius: 50%;
            background: #ff4e45;
            flex-shrink: 0;
        }

        .rcc-bar-actions {
            display: flex;
            align-items: center;
            gap: 4px;
        }

        .rcc-icon-btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 30px;
            height: 30px;
            border: none;
            border-radius: 50%;
            background: transparent;
            color: var(--yt-spec-text-secondary, #aaa);
            cursor: pointer;
            transition: background 0.15s ease, color 0.15s ease;
            font-size: 15px;
            padding: 0;
        }

        .rcc-icon-btn:hover {
            background: var(--yt-spec-badge-chip-background, rgba(255, 255, 255, 0.12));
            color: var(--yt-spec-text-primary, #f1f1f1);
        }

        .rcc-controls-row {
            display: flex;
            align-items: center;
            gap: 8px;
            flex-wrap: wrap;
        }

        .rcc-stepper {
            display: inline-flex;
            align-items: center;
            border: 1px solid var(--yt-spec-10-percent-layer, rgba(255, 255, 255, 0.2));
            border-radius: 18px;
            overflow: hidden;
            background: var(--yt-spec-additive-background, rgba(255, 255, 255, 0.06));
            height: 32px;
        }

        .rcc-step-btn {
            width: 30px;
            height: 32px;
            border: none;
            background: transparent;
            color: var(--yt-spec-text-primary, #f1f1f1);
            font-size: 16px;
            font-weight: 600;
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            padding: 0;
        }

        .rcc-step-btn:hover {
            background: var(--yt-spec-badge-chip-background, rgba(255, 255, 255, 0.14));
        }

        .rcc-num-label {
            font-size: 12px;
            font-weight: 600;
            color: var(--yt-spec-text-secondary, #aaa);
            padding-left: 6px;
            user-select: none;
        }

        .rcc-num-input {
            width: 44px;
            height: 30px;
            border: none;
            outline: none;
            background: transparent;
            color: var(--yt-spec-text-primary, #f1f1f1);
            font-size: 14px;
            font-weight: 700;
            text-align: center;
            font-family: inherit;
            -moz-appearance: textfield;
        }

        .rcc-num-input::-webkit-outer-spin-button,
        .rcc-num-input::-webkit-inner-spin-button {
            -webkit-appearance: none;
            margin: 0;
        }

        .rcc-pill-btn {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            height: 30px;
            padding: 0 11px;
            border: 1px solid var(--yt-spec-10-percent-layer, rgba(255, 255, 255, 0.16));
            border-radius: 15px;
            background: var(--yt-spec-badge-chip-background, rgba(255, 255, 255, 0.09));
            color: var(--yt-spec-text-primary, #f1f1f1);
            font-size: 12px;
            font-weight: 500;
            cursor: pointer;
            font-family: inherit;
            white-space: nowrap;
            transition: background 0.15s ease;
        }

        .rcc-pill-btn:hover {
            background: var(--yt-spec-button-chip-background-hover, rgba(255, 255, 255, 0.18));
        }

        .rcc-pill-btn.rcc-pill-accent {
            background: rgba(255, 78, 69, 0.18);
            border-color: rgba(255, 78, 69, 0.45);
            color: #ff8a84;
        }

        html:not([dark]) .rcc-pill-btn.rcc-pill-accent {
            background: rgba(204, 0, 0, 0.1);
            border-color: rgba(204, 0, 0, 0.35);
            color: #b30000;
        }

        .rcc-preview-wrap {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            margin-left: auto;
        }

        .rcc-preview-img {
            height: 28px;
            max-width: 110px;
            object-fit: cover;
            border-radius: 4px;
            border: 1px solid var(--yt-spec-10-percent-layer, rgba(255, 255, 255, 0.25));
            background: #111;
            display: block;
        }

        .rcc-status-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            margin-top: 8px;
            font-size: 12px;
            color: var(--yt-spec-text-secondary, #aaa);
            flex-wrap: wrap;
        }

        .rcc-status-main {
            display: inline-flex;
            align-items: center;
            gap: 6px;
        }

        .rcc-ocr-note {
            margin-top: 6px;
            padding: 6px 10px;
            border-radius: 8px;
            font-size: 12px;
            line-height: 1.35;
            background: rgba(255, 193, 7, 0.12);
            color: #ffd54f;
            border: 1px solid rgba(255, 193, 7, 0.3);
        }

        html:not([dark]) .rcc-ocr-note {
            background: #fff8e1;
            color: #8a5a00;
            border-color: #ffe082;
        }

        .rcc-progress-track {
            width: 100%;
            height: 2px;
            margin-top: 8px;
            background: var(--yt-spec-10-percent-layer, rgba(255, 255, 255, 0.1));
            border-radius: 2px;
            overflow: hidden;
        }

        .rcc-progress-bar {
            height: 100%;
            width: 35%;
            background: #ff4e45;
            border-radius: 2px;
            animation: rcc-indeterminate 1.2s infinite ease-in-out;
        }

        @keyframes rcc-indeterminate {
            0% { transform: translateX(-110%); }
            100% { transform: translateX(310%); }
        }

        /* Hidden non-matching comment threads */
        ytd-comment-thread-renderer.rcc-hidden {
            display: none !important;
        }

        /* Subtle highlight for matching threads */
        ytd-comment-thread-renderer.rcc-matched {
            position: relative;
            border-left: 3px solid #ff4e45 !important;
            padding-left: 10px !important;
            margin-bottom: 14px !important;
            border-radius: 2px;
        }

        ytd-comment-thread-renderer.rcc-matched-reply-only {
            border-left-color: #ffa726 !important;
        }

        .rcc-match-badge {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            margin: 0 0 6px 0;
            padding: 2px 8px;
            border-radius: 10px;
            font-family: "Roboto", "Arial", sans-serif;
            font-size: 11px;
            font-weight: 600;
            background: rgba(255, 78, 69, 0.16);
            color: #ff8a84;
            width: fit-content;
        }

        html:not([dark]) .rcc-match-badge {
            background: rgba(204, 0, 0, 0.08);
            color: #b30000;
        }

        .rcc-match-badge.rcc-reply-badge {
            background: rgba(255, 167, 38, 0.18);
            color: #ffcc80;
        }

        html:not([dark]) .rcc-match-badge.rcc-reply-badge {
            background: rgba(230, 126, 34, 0.12);
            color: #9c4d00;
        }

        /* Empty state */
        .rcc-empty {
            margin: 18px 0;
            padding: 18px 16px;
            border-radius: 12px;
            background: var(--yt-spec-additive-background, rgba(255, 255, 255, 0.05));
            border: 1px dashed var(--yt-spec-10-percent-layer, rgba(255, 255, 255, 0.2));
            color: var(--yt-spec-text-secondary, #aaa);
            font-family: "Roboto", "Arial", sans-serif;
            font-size: 13px;
            line-height: 1.5;
            text-align: center;
        }

        .rcc-empty strong {
            color: var(--yt-spec-text-primary, #f1f1f1);
        }

        .rcc-empty .rcc-pill-btn {
            margin-top: 10px;
        }
    `;

    function injectStyles() {
        if (typeof GM_addStyle === 'function') {
            GM_addStyle(CSS);
        } else {
            const s = document.createElement('style');
            s.textContent = CSS;
            document.head.appendChild(s);
        }
    }

    // =========================================================================
    // 3. Channel detection (strictly @russiancrashchannel6171)
    // =========================================================================
    function getCurrentVideoId() {
        const url = new URL(location.href);
        if (url.pathname === '/watch') {
            return url.searchParams.get('v');
        }
        return null;
    }

    function checkTargetChannelForVideo(videoId) {
        if (!videoId) return false;

        const savedChannelId = safeGetStorage(STORAGE_KEY_CHANNEL_ID);

        // 1) Check live movie_player response (verify videoId matches to avoid stale SPA data)
        try {
            const player = document.getElementById('movie_player');
            const rawPlayer = (player && player.wrappedJSObject) || player;
            const resp = rawPlayer && typeof rawPlayer.getPlayerResponse === 'function'
                ? rawPlayer.getPlayerResponse()
                : null;
            if (resp && resp.videoDetails && resp.videoDetails.videoId === videoId) {
                const ownerUrl = resp.microformat?.playerMicroformatRenderer?.ownerProfileUrl || '';
                const chId = resp.videoDetails.channelId || '';
                if (TARGET_HANDLE_RE.test(ownerUrl)) {
                    if (chId) safeSetStorage(STORAGE_KEY_CHANNEL_ID, chId);
                    return true;
                }
                if (ownerUrl && ownerUrl.includes('youtube.com/')) {
                    // Explicit different channel handle/URL
                    if (savedChannelId && chId && chId === savedChannelId) return true;
                    return false;
                }
                if (savedChannelId && chId && chId === savedChannelId) return true;
            }
        } catch {
            // ignore Xray/player access errors
        }

        // 2) Check ytd-watch-flexy metadata DOM (ensure video-id attribute matches)
        const flexy = document.querySelector('ytd-watch-flexy');
        const flexyVid = flexy ? flexy.getAttribute('video-id') : null;
        if (!flexyVid || flexyVid === videoId) {
            const ownerLinks = document.querySelectorAll(
                'ytd-watch-metadata #owner ytd-video-owner-renderer a[href], ' +
                '#above-the-fold #owner a[href], ' +
                '#upload-info #channel-name a[href]'
            );
            for (const a of ownerLinks) {
                const href = a.getAttribute('href') || '';
                if (TARGET_HANDLE_RE.test(href)) return true;
                if (savedChannelId && href.includes('/channel/' + savedChannelId)) return true;
            }
            if (ownerLinks.length > 0) {
                // Owner DOM is present and does not match target channel
                const hasHandleOrChannel = Array.from(ownerLinks).some(a => {
                    const h = a.getAttribute('href') || '';
                    return h.startsWith('/@') || h.startsWith('/channel/');
                });
                if (hasHandleOrChannel) return false;
            }
        }

        return null; // undetermined yet (still loading)
    }

    // =========================================================================
    // 4. Crash Number OCR (Zero-dependency Canvas Template Matcher)
    //    Verified on @russiancrashchannel6171 overlay frame + multi-font blur tests
    // =========================================================================
    const TMPL_W = 12;
    const TMPL_H = 16;
    let digitTemplates = null;

    function buildNormalizedVector(gray, w, h) {
        let mn = 255;
        let mx = 0;
        for (let i = 0; i < gray.length; i++) {
            const v = gray[i];
            if (v < mn) mn = v;
            if (v > mx) mx = v;
        }
        const range = mx - mn;

        // Soft contrast normalization (suppresses dark bar noise while preserving AA edges)
        const soft = new Float32Array(gray.length);
        if (range > 5) {
            for (let i = 0; i < gray.length; i++) {
                const t = (gray[i] - mn) / range;
                if (t < 0.35) soft[i] = 0;
                else if (t > 0.65) soft[i] = 1;
                else soft[i] = (t - 0.35) / 0.3;
            }
        }

        // Bilinear stretch resize to TMPL_W x TMPL_H
        const out = new Float32Array(TMPL_W * TMPL_H);
        let mean = 0;
        for (let ty = 0; ty < TMPL_H; ty++) {
            const sy = ((ty + 0.5) * h) / TMPL_H - 0.5;
            const y0 = Math.max(0, Math.min(h - 1, Math.floor(sy)));
            const y1 = Math.max(0, Math.min(h - 1, y0 + 1));
            const wy = Math.max(0, Math.min(1, sy - y0));

            for (let tx = 0; tx < TMPL_W; tx++) {
                const sx = ((tx + 0.5) * w) / TMPL_W - 0.5;
                const x0 = Math.max(0, Math.min(w - 1, Math.floor(sx)));
                const x1 = Math.max(0, Math.min(w - 1, x0 + 1));
                const wx = Math.max(0, Math.min(1, sx - x0));

                const v00 = soft[y0 * w + x0];
                const v10 = soft[y0 * w + x1];
                const v01 = soft[y1 * w + x0];
                const v11 = soft[y1 * w + x1];
                const val = (v00 * (1 - wx) + v10 * wx) * (1 - wy) +
                    (v01 * (1 - wx) + v11 * wx) * wy;
                out[ty * TMPL_W + tx] = val;
                mean += val;
            }
        }

        mean /= out.length;
        let sq = 0;
        for (let i = 0; i < out.length; i++) {
            out[i] -= mean;
            sq += out[i] * out[i];
        }
        const mag = Math.sqrt(sq) || 1;
        for (let i = 0; i < out.length; i++) {
            out[i] /= mag;
        }

        return { vec: out, ar: w / Math.max(h, 1) };
    }

    function getDigitTemplates() {
        if (digitTemplates) return digitTemplates;
        digitTemplates = Array.from({ length: 10 }, () => []);

        const fonts = [
            '700 48px "Arial", "Liberation Sans", sans-serif',
            '400 48px "Arial", "Liberation Sans", sans-serif',
            '700 48px "DejaVu Sans", "Liberation Sans", sans-serif',
            '400 48px "DejaVu Sans", "Liberation Sans", sans-serif',
            '600 48px "Roboto", "Inter", "Segoe UI", sans-serif',
            '500 48px "Verdana", "Tahoma", sans-serif',
            '700 48px "Segoe UI", "Roboto", sans-serif',
        ];

        const c = document.createElement('canvas');
        c.width = 96;
        c.height = 96;
        const ctx = c.getContext('2d', { willReadFrequently: true });

        for (const font of fonts) {
            for (let d = 0; d <= 9; d++) {
                ctx.fillStyle = '#000';
                ctx.fillRect(0, 0, c.width, c.height);
                ctx.fillStyle = '#fff';
                ctx.font = font;
                ctx.textBaseline = 'top';
                ctx.fillText(String(d), 16, 16);

                const id = ctx.getImageData(0, 0, c.width, c.height).data;
                let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
                for (let y = 0; y < c.height; y++) {
                    for (let x = 0; x < c.width; x++) {
                        if (id[(y * c.width + x) * 4] > 16) {
                            if (x < x0) x0 = x;
                            if (x > x1) x1 = x;
                            if (y < y0) y0 = y;
                            if (y > y1) y1 = y;
                        }
                    }
                }
                if (x1 < x0 || y1 < y0) continue;

                const bw = x1 - x0 + 1;
                const bh = y1 - y0 + 1;
                const gray = new Float32Array(bw * bh);
                for (let y = 0; y < bh; y++) {
                    for (let x = 0; x < bw; x++) {
                        gray[y * bw + x] = id[((y0 + y) * c.width + (x0 + x)) * 4];
                    }
                }
                digitTemplates[d].push(buildNormalizedVector(gray, bw, bh));
            }
        }
        return digitTemplates;
    }

    function matchDigit(gray, w, h) {
        const templates = getDigitTemplates();
        const glyph = buildNormalizedVector(gray, w, h);

        let bestDigit = -1;
        let bestScore = -2;
        for (let d = 0; d <= 9; d++) {
            for (const tmpl of templates[d]) {
                let dot = 0;
                const a = glyph.vec;
                const b = tmpl.vec;
                for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
                const arDiff = Math.abs(glyph.ar - tmpl.ar) / Math.max(glyph.ar, tmpl.ar, 0.01);
                const score = dot - 0.28 * Math.max(0, arDiff - 0.18);
                if (score > bestScore) {
                    bestScore = score;
                    bestDigit = d;
                }
            }
        }
        return { digit: bestDigit, score: bestScore };
    }

    function percentile(arr, p) {
        if (arr.length === 0) return 0;
        const sorted = Array.from(arr).sort((a, b) => a - b);
        const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1))));
        return sorted[idx];
    }

    function makePreviewDataUrl(sourceCanvas, sy, sh, maxW) {
        const cropW = Math.min(sourceCanvas.width, maxW || sourceCanvas.width);
        const pCanvas = document.createElement('canvas');
        pCanvas.width = Math.max(1, cropW);
        pCanvas.height = Math.max(1, sh);
        const pCtx = pCanvas.getContext('2d');
        pCtx.drawImage(sourceCanvas, 0, sy, cropW, sh, 0, 0, cropW, sh);
        try {
            return pCanvas.toDataURL('image/png');
        } catch {
            return null;
        }
    }

    function detectCrashNumberFromVideo() {
        const video =
            document.querySelector('#movie_player video.html5-main-video') ||
            document.querySelector('video.html5-main-video') ||
            document.querySelector('video');

        if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
            return { status: 'no_video', number: null, confidence: 0, previewDataUrl: null };
        }

        const vw = video.videoWidth;
        const vh = video.videoHeight;

        // Crop bottom-left overlay area (crash number sits at x≈0.002..0.06, y≈0.84..0.89)
        const sx = 0;
        const sy = Math.floor(vh * 0.78);
        const sw = Math.floor(vw * 0.16);
        const sh = Math.floor(vh * 0.18);

        // Keep crop reasonably sized (scale up small resolutions slightly for cleaner segmentation)
        const scale = vh < 720 ? Math.min(2, 720 / vh) : 1;
        const cw = Math.max(1, Math.round(sw * scale));
        const ch = Math.max(1, Math.round(sh * scale));

        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });

        try {
            ctx.drawImage(video, sx, sy, sw, sh, 0, 0, cw, ch);
        } catch {
            return { status: 'no_video', number: null, confidence: 0, previewDataUrl: null };
        }

        let imgData;
        try {
            imgData = ctx.getImageData(0, 0, cw, ch);
        } catch {
            return { status: 'no_video', number: null, confidence: 0, previewDataUrl: null };
        }

        const px = imgData.data;
        const scanLeftW = Math.floor(cw * 0.75); // focus on left 12% of video width for band stats

        // 1) Profile each row to locate white text on dark semi-transparent bar
        //    while ignoring the blue logo bar above and green subtitle line below.
        const rowStats = [];
        for (let y = 0; y < ch; y++) {
            const neutralLums = [];
            let blueCount = 0;
            let greenCount = 0;
            let darkCount = 0;
            let whiteCount = 0;

            for (let x = 0; x < scanLeftW; x++) {
                const i = (y * cw + x) * 4;
                const r = px[i], g = px[i + 1], b = px[i + 2];
                const lum = 0.299 * r + 0.587 * g + 0.114 * b;
                const chroma = Math.max(r, g, b) - Math.min(r, g, b);

                if (b > 90 && b - r > 32 && b - g > 20) {
                    blueCount++;
                } else if (g > 105 && g - r > 28 && g - b > 24) {
                    greenCount++;
                } else {
                    neutralLums.push(lum);
                    if (lum < 110 && chroma < 40) darkCount++;
                    if (lum > 155 && chroma < 45) whiteCount++;
                }
            }

            const blueRatio = blueCount / scanLeftW;
            const greenRatio = greenCount / scanLeftW;
            const darkRatio = darkCount / scanLeftW;
            const whiteRatio = whiteCount / scanLeftW;
            const bgLum = neutralLums.length ? percentile(neutralLums, 0.2) : 128;

            // Count sharp bright pixels on the LEFT edge (where the crash number lives)
            let edgeWhite = 0;
            const edgeEnd = Math.min(cw, Math.floor(cw * 0.55));
            for (let x = 0; x < edgeEnd; x++) {
                const i = (y * cw + x) * 4;
                const r = px[i], g = px[i + 1], b = px[i + 2];
                const lum = 0.299 * r + 0.587 * g + 0.114 * b;
                const chroma = Math.max(r, g, b) - Math.min(r, g, b);
                if (chroma < 48 && lum > bgLum + 55 && lum > 135) {
                    edgeWhite++;
                }
            }

            const isTextRow =
                blueRatio < 0.28 &&
                greenRatio < 0.18 &&
                darkRatio > 0.22 &&
                edgeWhite >= 3 &&
                whiteRatio > 0.02 &&
                whiteRatio < 0.72;

            rowStats.push({ y, blueRatio, greenRatio, darkRatio, whiteRatio, edgeWhite, bgLum, isTextRow });
        }

        // Find the bottom-most row of the blue Russian Crash logo bar (if present)
        let lastBlueRow = -1;
        for (let y = 0; y < ch; y++) {
            if (rowStats[y].blueRatio >= 0.35) lastBlueRow = y;
        }

        // Group contiguous candidate text rows into bands
        const minLineH = Math.max(5, Math.round(ch * 0.055));
        const maxLineH = Math.round(ch * 0.32);
        const bands = [];
        let start = -1;
        for (let y = 0; y <= ch; y++) {
            const ok = y < ch && rowStats[y].isTextRow;
            if (ok && start === -1) {
                start = y;
            } else if (!ok && start !== -1) {
                const end = y - 1;
                const h = end - start + 1;
                if (h >= minLineH && h <= maxLineH) {
                    bands.push({ y0: start, y1: end, h });
                }
                start = -1;
            }
        }

        // Expected normalized y inside crop: 0.850..0.880 of vh mapped into 0.78..0.96 -> ≈ 0.39..0.55 of ch
        const targetBandCenterY = ch * ((0.865 - 0.78) / 0.18);

        // Score & sort candidate bands
        bands.sort((a, b) => {
            const scoreBand = (band) => {
                const center = (band.y0 + band.y1) / 2;
                let s = 0;
                // Prefer bands below the blue logo bar
                if (lastBlueRow >= 0 && band.y0 >= lastBlueRow) s += 40;
                if (lastBlueRow >= 0 && band.y1 <= lastBlueRow) s -= 60;
                // Prefer expected vertical position
                s -= Math.abs(center - targetBandCenterY) * 0.6;
                // Slight preference for typical text line height
                const idealH = ch * ((0.022) / 0.18);
                s -= Math.abs(band.h - idealH) * 0.8;
                return s;
            };
            return scoreBand(b) - scoreBand(a);
        });

        // Fallback preview region around expected badge position
        const fallbackPreview = makePreviewDataUrl(
            canvas,
            Math.max(0, Math.floor(ch * 0.30)),
            Math.min(ch, Math.floor(ch * 0.42)),
            Math.floor(cw * 0.65)
        );

        let bestResult = null;

        for (const band of bands.slice(0, 3)) {
            const pad = Math.max(1, Math.round(band.h * 0.12));
            const by0 = Math.max(0, band.y0 - pad);
            const by1 = Math.min(ch - 1, band.y1 + pad);
            const bh = by1 - by0 + 1;

            // Build neutral luminance buffer suppressing blue/green pixels
            const neutralBuf = new Float32Array(cw * bh);
            const bgSamples = [];
            const fgSamples = [];
            for (let y = 0; y < bh; y++) {
                for (let x = 0; x < cw; x++) {
                    const i = ((by0 + y) * cw + x) * 4;
                    const r = px[i], g = px[i + 1], b = px[i + 2];
                    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
                    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
                    const isColored = chroma > 50 || (g - r > 22 && g - b > 20) || (b - r > 28 && b - g > 18);
                    const val = isColored ? 0 : lum;
                    neutralBuf[y * cw + x] = val;
                    if (!isColored && x < scanLeftW) {
                        bgSamples.push(lum);
                        if (lum > 140) fgSamples.push(lum);
                    }
                }
            }

            if (bgSamples.length < 20 || fgSamples.length < 10) continue;
            const bgLum = percentile(bgSamples, 0.25);
            const fgLum = percentile(fgSamples, 0.9);
            if (fgLum - bgLum < 45) continue;

            const thresh = bgLum + 0.40 * (fgLum - bgLum);

            // Column ink projection
            const colActive = new Uint8Array(cw);
            for (let x = 0; x < cw; x++) {
                let ink = 0;
                for (let y = 0; y < bh; y++) {
                    if (neutralBuf[y * cw + x] > thresh) ink++;
                }
                if (ink >= 1) colActive[x] = 1;
            }

            // Segment horizontal runs
            const rawComps = [];
            let cx0 = -1;
            for (let x = 0; x <= cw; x++) {
                if (x < cw && colActive[x]) {
                    if (cx0 === -1) cx0 = x;
                } else if (cx0 !== -1) {
                    rawComps.push({ x0: cx0, x1: x - 1 });
                    cx0 = -1;
                }
            }

            // Extract tight bounding box for each component, splitting overly wide touching digits
            const comps = [];
            for (const rc of rawComps) {
                // Skip far-left edge artifact if it's a 1px sliver right at x=0
                if (rc.x0 === 0 && rc.x1 === 0) continue;

                // Stop searching far right (past 11% of video width)
                if (rc.x0 > cw * 0.72) break;

                const subRuns = splitWideRun(neutralBuf, cw, bh, rc.x0, rc.x1, thresh, band.h);
                for (const sr of subRuns) {
                    let y0 = bh, y1 = -1;
                    for (let y = 0; y < bh; y++) {
                        for (let x = sr.x0; x <= sr.x1; x++) {
                            if (neutralBuf[y * cw + x] > thresh) {
                                if (y < y0) y0 = y;
                                if (y > y1) y1 = y;
                            }
                        }
                    }
                    if (y1 < y0) continue;
                    comps.push({
                        x0: sr.x0,
                        x1: sr.x1,
                        y0,
                        y1,
                        w: sr.x1 - sr.x0 + 1,
                        h: y1 - y0 + 1,
                    });
                }
            }

            if (comps.length === 0) continue;

            // Find the crash number components from the left up to the dot '.'
            const lineHeight = band.h;
            const firstOffset = comps[0].x0;
            // Real crash number starts near the left edge of the frame (within ~4% of video width)
            if (firstOffset > cw * 0.30) continue;

            // Compute baseline from tall components
            const tallComps = comps.filter(c => c.h >= lineHeight * 0.65);
            if (tallComps.length === 0) continue;
            const lineTop = Math.min(...tallComps.map(c => c.y0));
            const lineBot = Math.max(...tallComps.map(c => c.y1));
            const actualH = Math.max(1, lineBot - lineTop + 1);

            let digits = '';
            let minScore = 1;
            let foundDot = false;
            let prevX1 = null;

            for (let k = 0; k < comps.length; k++) {
                const c = comps[k];
                const gap = prevX1 === null ? 0 : c.x0 - prevX1;

                // Large gap after reading at least 1 digit = start of city name
                if (digits.length >= 1 && gap > actualH * 0.68) {
                    break;
                }

                // Detect dot '.' right after 1..3 digits
                const isDot =
                    c.h <= actualH * 0.44 &&
                    c.w <= actualH * 0.50 &&
                    c.y0 >= lineTop + actualH * 0.48 &&
                    c.y1 >= lineBot - actualH * 0.35;

                if (isDot && digits.length >= 1) {
                    foundDot = true;
                    break;
                }

                // Skip tiny stray noise specks before first digit
                if (digits.length === 0 && (c.h < actualH * 0.45 || c.w * c.h < 6)) {
                    continue;
                }

                // Only accept up to 3 digits for crash numbers
                if (digits.length >= 3) {
                    digits = '';
                    break;
                }

                // Reject components that are clearly too short to be digits
                if (c.h < actualH * 0.65) {
                    if (digits.length >= 1) break;
                    continue;
                }

                // Extract cropped grayscale buffer for this digit
                const gBuf = new Float32Array(c.w * c.h);
                for (let y = 0; y < c.h; y++) {
                    for (let x = 0; x < c.w; x++) {
                        gBuf[y * c.w + x] = neutralBuf[(c.y0 + y) * cw + (c.x0 + x)];
                    }
                }

                const m = matchDigit(gBuf, c.w, c.h);
                if (m.digit < 0) {
                    digits = '';
                    break;
                }
                digits += String(m.digit);
                if (m.score < minScore) minScore = m.score;
                prevX1 = c.x1;
            }

            if (!digits) continue;
            const parsedNum = parseInt(digits, 10);
            if (!Number.isFinite(parsedNum) || parsedNum <= 0 || parsedNum > 999) continue;

            // Bonus confidence when the trailing dot '.' is explicitly seen
            const effectiveScore = foundDot ? minScore : minScore - 0.08;
            const previewUrl = makePreviewDataUrl(
                canvas,
                Math.max(0, by0 - 4),
                Math.min(ch - Math.max(0, by0 - 4), bh + 8),
                Math.min(cw, Math.max(Math.floor(cw * 0.52), (prevX1 || 0) + 40))
            );

            if (!bestResult || effectiveScore > bestResult.effectiveScore) {
                bestResult = {
                    number: parsedNum,
                    confidence: minScore,
                    effectiveScore,
                    foundDot,
                    previewDataUrl: previewUrl || fallbackPreview,
                };
            }
        }

        if (!bestResult) {
            return { status: 'not_found', number: null, confidence: 0, previewDataUrl: fallbackPreview };
        }

        if (bestResult.effectiveScore >= 0.48) {
            return {
                status: 'ok',
                number: bestResult.number,
                confidence: bestResult.confidence,
                previewDataUrl: bestResult.previewDataUrl,
            };
        }

        if (bestResult.effectiveScore >= 0.34) {
            return {
                status: 'low',
                number: bestResult.number,
                confidence: bestResult.confidence,
                previewDataUrl: bestResult.previewDataUrl,
            };
        }

        return { status: 'not_found', number: null, confidence: bestResult.confidence, previewDataUrl: fallbackPreview };
    }

    function splitWideRun(buf, cw, bh, x0, x1, thresh, lineH) {
        const w = x1 - x0 + 1;
        // Normal digit width is at most ~0.95 * lineH; split only if clearly two touching glyphs
        if (w <= lineH * 1.10 || w < 10) {
            return [{ x0, x1 }];
        }
        const midStart = x0 + Math.floor(w * 0.30);
        const midEnd = x0 + Math.floor(w * 0.70);
        let minInk = Infinity;
        let splitX = -1;
        for (let x = midStart; x <= midEnd; x++) {
            let ink = 0;
            for (let y = 0; y < bh; y++) {
                if (buf[y * cw + x] > thresh) ink++;
            }
            if (ink < minInk) {
                minInk = ink;
                splitX = x;
            }
        }
        if (splitX > x0 + 1 && splitX < x1 - 1 && minInk <= Math.max(2, Math.floor(lineH * 0.25))) {
            return [
                ...splitWideRun(buf, cw, bh, x0, splitX - 1, thresh, lineH),
                ...splitWideRun(buf, cw, bh, splitX + 1, x1, thresh, lineH),
            ];
        }
        return [{ x0, x1 }];
    }

    // =========================================================================
    // 5. Comment Matching Logic
    // =========================================================================
    // Note: JS \b is ASCII-only and does NOT work with Cyrillic letters — use (?![а-яёa-z0-9]) instead!
    const CYR_END = '(?![а-яёa-z0-9])';
    const UNIT_WORDS =
        'км(?:\\/ч)?|сек(?:унд[а-яё]*)?|мин(?:ут[а-яё]*)?|час(?:а|ов|ы)?|дн(?:я|ей)|день|сут(?:ок|ки)?|нед(?:ел[яиьюей]*)?|мес(?:яц[аев]*)?|лет|год(?:а|ов|у|ы)?|век(?:а|е|ов)?|руб(?:лей|ля|ль)?|тыс\\.?|млн|млрд|%|процент[а-яё]*|мет(?:р|ра|ров|ры)|см|мм|кг|тонн[а-яё]*|град(?:ус[а-яё]*)?|°|л\\.?с\\.?|литр[а-яё]*|раз(?:а)?';

    const UNIT_LOOKAHEAD = '(?!\\d|\\s*(?:' + UNIT_WORDS + ')' + CYR_END + ')';
    const PROSE_UNIT_LOOKAHEAD =
        '(?!\\d|\\s*(?:' + UNIT_WORDS + '|машин[а-яё]*|человек[а-яё]*|люд(?:ей|и)|полос[а-яё]*)' + CYR_END + ')';

    function buildMatchersForNumber(target) {
        const n = String(target);
        // Allow optional leading zero for single-digit crash numbers (e.g. "08." for 8)
        const numPat = target < 10 ? '(?:0?' + n + ')' : n;

        return [
            // 1. Explicit symbol markers anywhere: №23, № 23, #23
            new RegExp('(?:№|#)\\s*' + numPat + '(?!\\d)', 'i'),

            // 2. Keyword BEFORE number anywhere: "номер 23", "эпизод 23", "ролик 23", "дтп 23", "сюжет 23"
            new RegExp(
                '(?:номер(?:ом|а|у|е)?|под\\s+номером|эпизод(?:а|е|у)?|сюжет(?:а|е|у)?|ролик(?:а|е|у)?|клип(?:а|е|у)?|выпуск(?:а|е|у)?|момент(?:а|е|у)?|фрагмент(?:а|е|у)?|дтп|авар(?:ия|ии|ию|ией))\\s+(?:№\\s*|#\\s*)?' +
                numPat + '(?!\\d|\\.\\d|:\\d)',
                'i'
            ),

            // 3. Number BEFORE crash keyword anywhere: "по 21 ролику", "21-й ролик", "21 видео", "21 дтп"
            new RegExp(
                '(?<![:\\d.,])' + numPat +
                '(?:[-–]?[ймягоуе]{1,2})?\\s+' +
                '(?:ролик[а-яё]*|видео|видос[а-яё]*|сюжет[а-яё]*|эпизод[а-яё]*|момент[а-яё]*|фрагмент[а-яё]*|клип[а-яё]*|выпуск[а-яё]*|случа[а-яё]*|дтп|авар[а-яё]*|номер[а-яё]*)' +
                CYR_END,
                'i'
            ),

            // 4. Start of line (after optional @mention or bullet) with punctuation:
            //    "23.", "23.бензин", "23.. жесть", "24- вот", "8 - рег", "19)", "23:", "23,", "23. 100%"
            new RegExp(
                '^' + numPat + '(?:\\s*(?:[.)\\-–—:;,](?!\\d)|\\.(?=\\.))|\\s*[.)\\-–—:;,]\\s+)',
                'i'
            ),

            // 5. Start of line with space: "19 проверяйте крепления", "24 за факи", "19 Точно"
            new RegExp(
                '^' + numPat + '\\s+' + UNIT_LOOKAHEAD,
                'i'
            ),

            // 6. Start of line standalone number: "23"
            new RegExp('^' + numPat + '\\s*$', 'i'),

            // 7. Start of line ordinal: "21-й", "21-го", "21го"
            new RegExp('^' + numPat + '[-–]?[ймягоуе]{1,2}(?=\\s|[.,:;!?)—–-]|$)', 'i'),

            // 8. Start of line list: "19, 23 - оба", "19 и 23", "19/23"
            new RegExp(
                '^(?:\\d{1,3}\\s*(?:,|\\/|\\+|&|и)\\s*)+' + numPat +
                '(?!\\d|\\.\\d|:\\d)(?=\\s|[.,:;!?)—–-]|$)' + UNIT_LOOKAHEAD,
                'i'
            ),

            // 9. Start of line with conversational Russian lead-in: "По 23:", "Про 19", "На 8 рег уснул", "А вот 23"
            new RegExp(
                '^(?:(?:а|и|но|ну|вот|про|по|в|о|об|на|с|к|для|насч[её]т|касаемо|по\\s+поводу|что\\s+до|коммент\\s+к|вопрос\\s+по|имхо\\s+по)\\s+)+' +
                numPat + '(?!\\d|\\.\\d|:\\d)(?=\\s|[.,:;!?)—–-]|$)' + PROSE_UNIT_LOOKAHEAD,
                'i'
            ),

            // 10. Multi-crash on a single line after sentence punctuation: "7 норм. 23. жесть"
            new RegExp(
                '(?:^|[.!?;|]\\s+)' + numPat + '\\s*[.):\\-–—]\\s*(?!\\d)',
                'i'
            ),
        ];
    }

    function textMatchesCrashNumber(rawText, matchers) {
        if (!rawText) return false;
        // Split on newlines, semicolons, pipes, and double slashes
        const lines = rawText.split(/\r?\n|;|\||\/\//);
        for (let line of lines) {
            line = line.trim();
            if (!line) continue;
            // Strip leading @mention (common in replies like "@user 23. согласен", supports Cyrillic handles too)
            line = line.replace(/^(?:@[а-яё\w.\-]+\s+)+/iu, '').trim();
            // Strip simple leading bullet symbols
            line = line.replace(/^[•·*▸►—–\-]\s*/, '').trim();
            if (!line) continue;

            for (const re of matchers) {
                if (re.test(line)) return true;
            }
        }
        return false;
    }

    // =========================================================================
    // 6. DOM Helpers & Comment Filtering (100% live YouTube nodes!)
    // =========================================================================
    function getCommentsContainer() {
        return document.querySelector('ytd-comments#comments');
    }

    function getCommentSectionContents() {
        const comments = getCommentsContainer();
        if (!comments) return null;
        return comments.querySelector('ytd-item-section-renderer#sections > #contents') ||
            comments.querySelector('ytd-item-section-renderer > #contents');
    }

    function getCommentThreads() {
        const contents = getCommentSectionContents();
        if (!contents) return [];
        return Array.from(contents.querySelectorAll(':scope > ytd-comment-thread-renderer'));
    }

    function getThreadParentText(thread) {
        // Note: modern YouTube wraps #comment inside a container div, so never use ':scope > #comment'
        const candidates = thread.querySelectorAll(
            'ytd-comment-view-model#comment #content-text, ' +
            '#comment #content-text, ' +
            'ytd-comment-view-model #content-text, ' +
            'ytd-comment-renderer #content-text'
        );
        for (const node of candidates) {
            if (!node.closest('ytd-comment-replies-renderer')) {
                return node.textContent || '';
            }
        }
        return '';
    }

    function getThreadReplyTexts(thread) {
        const repliesContainer = thread.querySelector('ytd-comment-replies-renderer');
        if (!repliesContainer) return [];
        return Array.from(repliesContainer.querySelectorAll('#content-text')).map(node => node.textContent || '');
    }

    function clearThreadDecorations(thread) {
        thread.classList.remove('rcc-hidden', 'rcc-matched', 'rcc-matched-reply-only');
        const oldBadge = thread.querySelector(':scope > .rcc-match-badge');
        if (oldBadge) oldBadge.remove();
    }

    function ensureMatchBadge(thread, isReplyOnly, num) {
        let badge = thread.querySelector(':scope > .rcc-match-badge');
        const desiredText = isReplyOnly ? `№${num} · в ответе` : `Авария №${num}`;
        if (!badge) {
            badge = document.createElement('div');
            badge.className = 'rcc-match-badge';
            thread.insertBefore(badge, thread.firstChild);
        }
        badge.textContent = desiredText;
        badge.classList.toggle('rcc-reply-badge', isReplyOnly);
    }

    function hasFixedContainingBlock(el) {
        let cur = el ? el.parentElement : null;
        while (cur && cur !== document.documentElement) {
            const st = getComputedStyle(cur);
            if (
                (st.transform && st.transform !== 'none') ||
                (st.filter && st.filter !== 'none') ||
                (st.perspective && st.perspective !== 'none') ||
                (st.contain && (st.contain.includes('paint') || st.contain.includes('layout') || st.contain.includes('strict')))
            ) {
                return true;
            }
            cur = cur.parentElement;
        }
        return false;
    }

    function applyFilter() {
        if (!state.panelOpen) return;

        const comments = getCommentsContainer();
        if (!comments) return;

        const threads = getCommentThreads();
        state.totalLoadedThreads = threads.length;

        const num = state.crashNumber;
        if (!num || !Number.isFinite(num) || num <= 0) {
            for (const thread of threads) {
                clearThreadDecorations(thread);
            }
            state.matchedThreads = threads.length;
            updateBarUI();
            updateEmptyState();
            return;
        }

        const matchers = buildMatchersForNumber(num);
        let matched = 0;

        for (const thread of threads) {
            const parentMatch = textMatchesCrashNumber(getThreadParentText(thread), matchers);
            let replyMatch = false;
            if (!parentMatch) {
                const replyTexts = getThreadReplyTexts(thread);
                replyMatch = replyTexts.some(t => textMatchesCrashNumber(t, matchers));
            }

            if (parentMatch || replyMatch) {
                thread.classList.remove('rcc-hidden');
                thread.classList.add('rcc-matched');
                thread.classList.toggle('rcc-matched-reply-only', !parentMatch && replyMatch);
                ensureMatchBadge(thread, !parentMatch && replyMatch, num);
                matched++;
            } else {
                thread.classList.add('rcc-hidden');
                thread.classList.remove('rcc-matched', 'rcc-matched-reply-only');
                const oldBadge = thread.querySelector(':scope > .rcc-match-badge');
                if (oldBadge) oldBadge.remove();
            }
        }

        state.matchedThreads = matched;
        updateBarUI();
        updateEmptyState();
    }

    function scheduleFilter() {
        if (state.filterTimer) return;
        state.filterTimer = setTimeout(() => {
            state.filterTimer = null;
            applyFilter();
        }, 120);
    }

    // =========================================================================
    // 7. Auto-load YouTube's native comment continuations
    // =========================================================================
    function isUserTypingInComments() {
        const ae = document.activeElement;
        if (!ae || !state.commentsEl) return false;
        if (!state.commentsEl.contains(ae)) return false;
        const tag = (ae.tagName || '').toLowerCase();
        return tag === 'input' || tag === 'textarea' || ae.isContentEditable;
    }

    function checkAllCommentsLoaded() {
        const contents = getCommentSectionContents();
        if (!contents) return false;
        const cont = contents.querySelector(':scope > ytd-continuation-item-renderer');
        const threads = getCommentThreads();
        // Comments section initialized with at least 1 thread and no continuation left
        if (threads.length > 0 && !cont) return true;
        // Zero comments header ("0 Comments" / "0 комментариев")
        const countEl = state.commentsEl?.querySelector('ytd-comments-header-renderer #count .count-text, ytd-comments-header-renderer #count');
        if (countEl && /^\s*0\s+(?:comment|коммент)/i.test(countEl.textContent || '') && !cont) {
            return true;
        }
        // Comments disabled / empty message
        const msg = state.commentsEl?.querySelector('ytd-message-renderer');
        if (msg && msg.offsetParent !== null && threads.length === 0) return true;
        return false;
    }

    function triggerContinuationOnce() {
        const comments = state.commentsEl || getCommentsContainer();
        if (!comments) return false;

        // If #comments hasn't bootstrapped its first section yet, wake up YouTube observers
        const contents = getCommentSectionContents();
        if (!contents) {
            window.dispatchEvent(new Event('scroll'));
            return true;
        }

        const cont = contents.querySelector(':scope > ytd-continuation-item-renderer');
        if (!cont) return false;

        // Try Polymer's triggerContinuation_ method if available (zero scroll jump!)
        try {
            const rawCont = cont.wrappedJSObject || cont;
            if (rawCont && typeof rawCont.triggerContinuation_ === 'function') {
                rawCont.triggerContinuation_();
                return true;
            }
            const inner = cont.querySelector('tp-yt-paper-spinner, #button, ytd-button-renderer');
            if (inner && inner.getBoundingClientRect().top > window.innerHeight && !isUserTypingInComments()) {
                // Only scroll inside drawer mode (doesn't disturb video watching)
                if (state.viewMode === 'drawer' && comments.classList.contains('rcc-drawer-mode')) {
                    const prevTop = comments.scrollTop;
                    comments.scrollTop = comments.scrollHeight;
                    setTimeout(() => {
                        if (state.panelOpen && comments.classList.contains('rcc-drawer-mode') && !isUserTypingInComments()) {
                            comments.scrollTop = Math.min(prevTop, comments.scrollHeight);
                        }
                    }, 80);
                }
            }
        } catch {
            // fallback below
        }

        // Dispatch a synthetic scroll event on window to nudge YouTube's IntersectionObserver
        try {
            window.dispatchEvent(new Event('scroll'));
        } catch {
            // ignore
        }
        return true;
    }

    function startAutoLoad(loadAll = false) {
        if (!state.panelOpen) return;
        state.loadStopRequested = false;
        state.loadAllRequested = loadAll;
        state.autoLoading = true;
        updateBarUI();

        let lastCount = -1;
        let staleTicks = 0;

        const stop = (allDone) => {
            state.autoLoading = false;
            if (allDone) state.allCommentsLoaded = true;
            if (state.loaderTimer) {
                clearTimeout(state.loaderTimer);
                state.loaderTimer = null;
            }
            updateBarUI();
            updateEmptyState();
        };

        const tick = () => {
            if (!state.panelOpen || state.loadStopRequested) {
                stop(false);
                return;
            }

            if (isUserTypingInComments()) {
                // Pause gently while user is composing a reply
                state.loaderTimer = setTimeout(tick, 1000);
                return;
            }

            const threads = getCommentThreads();
            state.totalLoadedThreads = threads.length;

            if (checkAllCommentsLoaded()) {
                applyFilter();
                stop(true);
                return;
            }

            const limit = state.loadAllRequested ? Infinity : AUTO_LOAD_LIMIT;
            if (threads.length >= limit) {
                applyFilter();
                stop(false);
                return;
            }

            if (threads.length === lastCount) {
                staleTicks++;
            } else {
                staleTicks = 0;
                lastCount = threads.length;
                applyFilter();
            }

            // Give YouTube time to respond; stop after ~12s of no new comments
            if (staleTicks >= 16) {
                const contents = getCommentSectionContents();
                const hasCont = contents && contents.querySelector(':scope > ytd-continuation-item-renderer');
                stop(!hasCont);
                return;
            }

            triggerContinuationOnce();
            state.loaderTimer = setTimeout(tick, staleTicks === 0 ? 450 : 750);
        };

        tick();
    }

    function stopAutoLoad() {
        state.loadStopRequested = true;
        state.autoLoading = false;
        if (state.loaderTimer) {
            clearTimeout(state.loaderTimer);
            state.loaderTimer = null;
        }
        updateBarUI();
    }

    function observeComments() {
        if (state.observer) {
            state.observer.disconnect();
            state.observer = null;
        }
        const comments = state.commentsEl || getCommentsContainer();
        if (!comments) return;

        state.observer = new MutationObserver(() => {
            if (!state.panelOpen) return;
            scheduleFilter();
        });
        state.observer.observe(comments, { childList: true, subtree: true });
    }

    // =========================================================================
    // 8. UI Construction (Control Bar + Trigger Button + Empty State)
    // =========================================================================
    function clearEl(el) {
        while (el.firstChild) el.removeChild(el.firstChild);
    }

    function el(tag, attrs, ...children) {
        const node = document.createElement(tag);
        if (attrs) {
            for (const [k, v] of Object.entries(attrs)) {
                if (k === 'className') node.className = v;
                else if (k === 'text') node.textContent = v;
                else if (v !== null && v !== undefined) node.setAttribute(k, String(v));
            }
        }
        for (const ch of children) {
            if (ch !== null && ch !== undefined) {
                node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
            }
        }
        return node;
    }

    function createExpertButton() {
        const wrap = document.createElement('div');
        wrap.className = 'rcc-btn-wrap';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rcc-expert-btn';
        btn.title = 'Определить номер аварии на кадре и показать комментарии к ней';

        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '2');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        const path = document.createElementNS(svgNS, 'path');
        path.setAttribute('d', 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z');
        svg.appendChild(path);
        for (const cx of ['9', '12', '15']) {
            const c = document.createElementNS(svgNS, 'circle');
            c.setAttribute('cx', cx);
            c.setAttribute('cy', '10');
            c.setAttribute('r', '1');
            c.setAttribute('fill', 'currentColor');
            svg.appendChild(c);
        }

        const label = el('span', { text: 'Мнение экспертов' });
        btn.appendChild(svg);
        btn.appendChild(label);

        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (state.panelOpen) {
                closePanel();
            } else {
                openPanel();
            }
        });

        wrap.appendChild(btn);
        state.buttonWrapEl = wrap;
        state.buttonEl = btn;
        return wrap;
    }

    function insertButtonUnderVideo() {
        if (state.buttonWrapEl && state.buttonWrapEl.isConnected) return true;

        // Place directly inside #above-the-fold right after #top-row (never collapsed into YouTube's "..." overflow menu!)
        const aboveFold = document.querySelector('ytd-watch-metadata #above-the-fold') ||
            document.querySelector('#above-the-fold');
        if (!aboveFold) return false;

        const topRow = aboveFold.querySelector('#top-row');
        const wrap = createExpertButton();
        if (topRow && topRow.parentElement === aboveFold) {
            topRow.insertAdjacentElement('afterend', wrap);
        } else {
            aboveFold.appendChild(wrap);
        }
        return true;
    }

    function removeButton() {
        if (state.buttonWrapEl && state.buttonWrapEl.parentElement) {
            state.buttonWrapEl.remove();
        }
        state.buttonWrapEl = null;
        state.buttonEl = null;
    }

    function createControlBar() {
        const numInput = el('input', {
            type: 'number',
            className: 'rcc-num-input',
            min: '1',
            max: '999',
            placeholder: '?',
            inputmode: 'numeric',
            'aria-label': 'Номер аварии',
        });

        const bar = el('div', { className: 'rcc-bar' },
            el('div', { className: 'rcc-bar-top' },
                el('div', { className: 'rcc-bar-title' },
                    el('span', { className: 'rcc-bar-title-dot' }),
                    el('span', { text: 'Мнение экспертов' })
                ),
                el('div', { className: 'rcc-bar-actions' },
                    el('button', { type: 'button', className: 'rcc-icon-btn', 'data-rcc-act': 'toggle-yt-header', title: 'Показать/скрыть сортировку и поле нового комментария', text: '☰' }),
                    el('button', { type: 'button', className: 'rcc-icon-btn', 'data-rcc-act': 'toggle-mode', title: 'Переключить: боковая панель / вместо комментариев', text: '◫' }),
                    el('button', { type: 'button', className: 'rcc-icon-btn', 'data-rcc-act': 'close', title: 'Закрыть (Esc)', text: '✕' })
                )
            ),
            el('div', { className: 'rcc-controls-row' },
                el('div', { className: 'rcc-stepper' },
                    el('button', { type: 'button', className: 'rcc-step-btn', 'data-rcc-act': 'dec', title: 'Предыдущая авария', text: '−' }),
                    el('span', { className: 'rcc-num-label', text: '№' }),
                    numInput,
                    el('button', { type: 'button', className: 'rcc-step-btn', 'data-rcc-act': 'inc', title: 'Следующая авария', text: '+' })
                ),
                el('button', { type: 'button', className: 'rcc-pill-btn', 'data-rcc-act': 'rescan', title: 'Заново считать номер аварии с текущего кадра видео', text: '↻ С кадра' }),
                el('div', { className: 'rcc-preview-wrap', 'data-rcc-slot': 'preview' })
            ),
            el('div', { className: 'rcc-status-row' },
                el('span', { className: 'rcc-status-main', 'data-rcc-slot': 'status' }),
                el('span', { 'data-rcc-slot': 'load-actions' })
            ),
            el('div', { 'data-rcc-slot': 'note' }),
            el('div', { 'data-rcc-slot': 'progress' })
        );

        // Wire events
        numInput.addEventListener('input', () => {
            const val = parseInt(numInput.value, 10);
            if (Number.isFinite(val) && val > 0 && val <= 999) {
                state.crashNumber = val;
                state.ocrStatus = 'manual';
            } else {
                state.crashNumber = null;
            }
            applyFilter();
        });
        numInput.addEventListener('keydown', (e) => {
            e.stopPropagation(); // prevent YouTube shortcuts like 'f', 'k', numbers seeking video!
        });
        numInput.addEventListener('keyup', (e) => e.stopPropagation());
        numInput.addEventListener('keypress', (e) => e.stopPropagation());

        bar.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-rcc-act]');
            if (!btn) return;
            const act = btn.getAttribute('data-rcc-act');

            if (act === 'close') {
                closePanel();
            } else if (act === 'dec') {
                const next = Math.max(1, (state.crashNumber || 2) - 1);
                setCrashNumber(next, 'manual');
            } else if (act === 'inc') {
                const next = Math.min(999, (state.crashNumber || 0) + 1);
                setCrashNumber(next, 'manual');
            } else if (act === 'rescan') {
                runFrameDetection();
                applyFilter();
            } else if (act === 'toggle-mode') {
                state.viewMode = state.viewMode === 'drawer' ? 'inline' : 'drawer';
                safeSetStorage(STORAGE_KEY_VIEW_MODE, state.viewMode);
                applyViewModeClasses();
            } else if (act === 'toggle-yt-header') {
                if (state.commentsEl) {
                    state.commentsEl.classList.toggle('rcc-hide-yt-header');
                }
            } else if (act === 'load-all') {
                startAutoLoad(true);
            } else if (act === 'stop-load') {
                stopAutoLoad();
            }
        });

        state.barEl = bar;
        return bar;
    }

    function setCrashNumber(num, sourceStatus) {
        state.crashNumber = num;
        if (sourceStatus) state.ocrStatus = sourceStatus;
        if (state.barEl) {
            const inp = state.barEl.querySelector('.rcc-num-input');
            if (inp && document.activeElement !== inp) {
                inp.value = num ? String(num) : '';
            }
        }
        applyFilter();
    }

    function runFrameDetection() {
        const res = detectCrashNumberFromVideo();
        state.ocrStatus = res.status;
        state.ocrConfidence = res.confidence || 0;
        state.previewDataUrl = res.previewDataUrl || null;
        if (res.number !== null) {
            state.crashNumber = res.number;
        } else {
            state.crashNumber = null;
        }
        if (state.barEl) {
            const inp = state.barEl.querySelector('.rcc-num-input');
            if (inp) inp.value = state.crashNumber ? String(state.crashNumber) : '';
        }
        updateBarUI();
    }

    function updateBarUI() {
        if (!state.barEl) return;

        const inp = state.barEl.querySelector('.rcc-num-input');
        if (inp && document.activeElement !== inp) {
            inp.value = state.crashNumber ? String(state.crashNumber) : '';
        }

        // Toggle mode icon tooltip
        const modeBtn = state.barEl.querySelector('[data-rcc-act="toggle-mode"]');
        if (modeBtn) {
            modeBtn.textContent = state.viewMode === 'drawer' ? '▤' : '◫';
            modeBtn.title = state.viewMode === 'drawer'
                ? 'Показать вместо комментариев под видео'
                : 'Открыть боковой панелью справа от видео';
        }

        // Preview thumbnail
        const previewSlot = state.barEl.querySelector('[data-rcc-slot="preview"]');
        clearEl(previewSlot);
        if (state.previewDataUrl) {
            const img = el('img', {
                className: 'rcc-preview-img',
                src: state.previewDataUrl,
                alt: 'Фрагмент кадра',
                title: 'Область кадра, из которой считан номер аварии',
            });
            previewSlot.appendChild(img);
        }

        // Status text
        const statusSlot = state.barEl.querySelector('[data-rcc-slot="status"]');
        if (state.crashNumber) {
            statusSlot.textContent = `Найдено: ${state.matchedThreads} • Загружено: ${state.totalLoadedThreads}`;
        } else {
            statusSlot.textContent = `Показаны все (${state.totalLoadedThreads})`;
        }

        // Load actions
        const loadSlot = state.barEl.querySelector('[data-rcc-slot="load-actions"]');
        clearEl(loadSlot);
        if (state.autoLoading) {
            const stopBtn = el('button', { type: 'button', className: 'rcc-pill-btn', 'data-rcc-act': 'stop-load', text: '⏸ Стоп' });
            loadSlot.appendChild(stopBtn);
        } else if (!state.allCommentsLoaded) {
            const moreBtn = el('button', {
                type: 'button',
                className: 'rcc-pill-btn rcc-pill-accent',
                'data-rcc-act': 'load-all',
                text: state.totalLoadedThreads >= AUTO_LOAD_LIMIT ? '⬇ Загрузить все' : '⬇ Загрузить ещё',
            });
            loadSlot.appendChild(moreBtn);
        } else {
            loadSlot.appendChild(el('span', { text: '✓ Все загружены' }));
        }

        // OCR note
        const noteSlot = state.barEl.querySelector('[data-rcc-slot="note"]');
        clearEl(noteSlot);
        if (state.ocrStatus === 'no_video') {
            noteSlot.appendChild(el('div', {
                className: 'rcc-ocr-note',
                text: 'Видео ещё не загрузилось — введите номер аварии вручную или нажмите «↻ С кадра».',
            }));
        } else if (state.ocrStatus === 'not_found') {
            noteSlot.appendChild(el('div', {
                className: 'rcc-ocr-note',
                text: 'Номер аварии на текущем кадре не распознан. Введите его вручную или перемотайте на кадр с плашкой и нажмите «↻ С кадра».',
            }));
        } else if (state.ocrStatus === 'low') {
            noteSlot.appendChild(el('div', {
                className: 'rcc-ocr-note',
                text: `Низкая уверенность распознавания (№${state.crashNumber}). Сверьте с превью справа и при необходимости поправьте.`,
            }));
        }

        // Progress bar
        const progSlot = state.barEl.querySelector('[data-rcc-slot="progress"]');
        clearEl(progSlot);
        if (state.autoLoading) {
            progSlot.appendChild(el('div', { className: 'rcc-progress-track' }, el('div', { className: 'rcc-progress-bar' })));
        }
    }

    function updateEmptyState() {
        const comments = state.commentsEl;
        if (!comments) return;

        // Check if comments are disabled
        const disabledMsg = comments.querySelector('ytd-message-renderer');
        const commentsDisabled = disabledMsg && disabledMsg.offsetParent !== null && state.totalLoadedThreads === 0;

        if (!state.panelOpen || !state.crashNumber || state.matchedThreads > 0 || commentsDisabled) {
            if (state.emptyEl) state.emptyEl.remove();
            return;
        }

        if (!state.emptyEl) {
            const el = document.createElement('div');
            el.className = 'rcc-empty';
            el.addEventListener('click', (e) => {
                if (e.target.closest('[data-rcc-act="empty-load-all"]')) {
                    startAutoLoad(true);
                }
            });
            state.emptyEl = el;
        }

        clearEl(state.emptyEl);
        if (state.autoLoading || state.totalLoadedThreads === 0) {
            state.emptyEl.append(
                'Ищем комментарии об аварии ',
                el('strong', { text: `№${state.crashNumber}` }),
                '...',
                document.createElement('br'),
                'Загружено комментариев: ',
                el('strong', { text: String(state.totalLoadedThreads) })
            );
        } else if (!state.allCommentsLoaded) {
            state.emptyEl.append(
                'Среди загруженных ',
                el('strong', { text: String(state.totalLoadedThreads) }),
                ' комментариев пока нет упоминаний аварии ',
                el('strong', { text: `№${state.crashNumber}` }),
                '.',
                document.createElement('br'),
                el('button', { type: 'button', className: 'rcc-pill-btn rcc-pill-accent', 'data-rcc-act': 'empty-load-all', text: '⬇ Загрузить все комментарии' })
            );
        } else {
            state.emptyEl.append(
                'Комментариев об аварии ',
                el('strong', { text: `№${state.crashNumber}` }),
                ' не найдено (проверено всех комментариев: ',
                el('strong', { text: String(state.totalLoadedThreads) }),
                ').'
            );
        }

        if (state.barEl && state.barEl.parentElement === comments) {
            if (state.barEl.nextSibling !== state.emptyEl) {
                state.barEl.insertAdjacentElement('afterend', state.emptyEl);
            }
        }
    }

    function applyViewModeClasses() {
        const comments = state.commentsEl;
        if (!comments) return;

        let effectiveMode = state.viewMode;
        if (effectiveMode === 'drawer' && (window.innerWidth < 960 || hasFixedContainingBlock(comments))) {
            effectiveMode = 'inline';
        }

        const isDrawer = effectiveMode === 'drawer';
        comments.classList.add('rcc-panel-active');
        comments.classList.toggle('rcc-drawer-mode', isDrawer);
        comments.classList.toggle('rcc-inline-mode', !isDrawer);
        document.body.classList.toggle('rcc-drawer-open', isDrawer);

        if (!isDrawer) {
            comments.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        updateBarUI();
    }

    // =========================================================================
    // 9. Open / Close Panel
    // =========================================================================
    function openPanel() {
        const comments = getCommentsContainer();
        if (!comments) {
            alert('Не удалось найти блок комментариев YouTube на этой странице.');
            return;
        }

        state.commentsEl = comments;
        state.panelOpen = true;
        state.allCommentsLoaded = false;

        if (state.buttonEl) state.buttonEl.classList.add('rcc-active');

        // Run OCR on the current video frame
        runFrameDetection();

        // Insert control bar directly at the top of #comments
        if (!state.barEl) createControlBar();
        comments.insertBefore(state.barEl, comments.firstChild);
        comments.classList.add('rcc-hide-yt-header');

        applyViewModeClasses();
        observeComments();
        applyFilter();

        // Focus manual input automatically if OCR couldn't read the number
        if (!state.crashNumber && state.barEl) {
            const inp = state.barEl.querySelector('.rcc-num-input');
            if (inp) setTimeout(() => inp.focus(), 80);
        }

        // Kick off comment loading (YouTube fetches lazily until #comments enters viewport!)
        startAutoLoad(false);
    }

    function closePanel() {
        if (!state.panelOpen && !state.barEl) return;
        state.panelOpen = false;
        stopAutoLoad();

        if (state.observer) {
            state.observer.disconnect();
            state.observer = null;
        }
        if (state.filterTimer) {
            clearTimeout(state.filterTimer);
            state.filterTimer = null;
        }

        if (state.buttonEl) state.buttonEl.classList.remove('rcc-active');

        if (state.barEl && state.barEl.parentElement) state.barEl.remove();
        if (state.emptyEl && state.emptyEl.parentElement) state.emptyEl.remove();

        document.body.classList.remove('rcc-drawer-open');
        const comments = state.commentsEl || getCommentsContainer();
        if (comments) {
            comments.classList.remove(
                'rcc-panel-active',
                'rcc-drawer-mode',
                'rcc-inline-mode',
                'rcc-hide-yt-header'
            );
            for (const thread of getCommentThreads()) {
                clearThreadDecorations(thread);
            }
        }
        state.commentsEl = null;
    }

    // Close panel cleanly on Escape (unless typing inside an input/reply box)
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && state.panelOpen) {
            const ae = document.activeElement;
            const inInput = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable);
            if (!inInput) {
                closePanel();
            }
        }
    });

    // Update drawer/inline layout on resize
    window.addEventListener('resize', () => {
        if (state.panelOpen) applyViewModeClasses();
    });

    // =========================================================================
    // 10. YouTube SPA Navigation Lifecycle
    // =========================================================================
    function resetForNavigation() {
        if (state.navCheckTimer) {
            clearTimeout(state.navCheckTimer);
            state.navCheckTimer = null;
        }
        closePanel();
        removeButton();
        state.isTargetChannel = false;
        state.crashNumber = null;
        state.ocrStatus = 'idle';
        state.previewDataUrl = null;
        state.totalLoadedThreads = 0;
        state.matchedThreads = 0;
        state.allCommentsLoaded = false;
        state.channelPollCount = 0;
    }

    function evaluateCurrentPage() {
        const videoId = getCurrentVideoId();
        if (videoId !== state.videoId) {
            resetForNavigation();
            state.videoId = videoId;
        }
        if (!videoId) return;

        const match = checkTargetChannelForVideo(videoId);
        if (match === true) {
            state.isTargetChannel = true;
            if (!insertButtonUnderVideo()) {
                // #above-the-fold not rendered yet — retry shortly
                state.navCheckTimer = setTimeout(evaluateCurrentPage, 350);
            }
            return;
        }

        if (match === false) {
            state.isTargetChannel = false;
            removeButton();
            closePanel();
            return;
        }

        // Still undetermined (DOM/player still hydrating) — poll gently up to ~15s
        if (state.channelPollCount < 30) {
            state.channelPollCount++;
            state.navCheckTimer = setTimeout(evaluateCurrentPage, 500);
        }
    }

    document.addEventListener('yt-navigate-start', () => {
        const nextVid = getCurrentVideoId();
        if (nextVid !== state.videoId) {
            resetForNavigation();
            state.videoId = nextVid;
        }
    });

    document.addEventListener('yt-navigate-finish', () => {
        evaluateCurrentPage();
    });

    // Fallback: watch URL changes in case yt-navigate-finish doesn't fire (e.g. m.youtube.com)
    let lastHref = location.href;
    const hrefInterval = setInterval(() => {
        if (location.href !== lastHref) {
            lastHref = location.href;
            evaluateCurrentPage();
        } else if (state.isTargetChannel && (!state.buttonWrapEl || !state.buttonWrapEl.isConnected)) {
            insertButtonUnderVideo();
        }
    }, 1000);
    // Keep linter happy
    void hrefInterval;

    // Initial run
    injectStyles();
    evaluateCurrentPage();
})();
