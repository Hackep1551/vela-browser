function pageTool(action) {
  'use strict';
  if (window !== top || !document.body || !/^https?:$/.test(location.protocol)) return {};
  const players = document.querySelectorAll('video,audio');
  // Keep a page alive if our bounded scan cannot rule out active media.
  if (action === 'idle' && players.length > 48) return { ok: false };
  const media = Array.prototype.slice.call(players, 0, 48);
  const playing = (m) => !m.paused && !m.ended;
  if (action === 'idle') {
    // Do not inspect input values. Keeping a tab is always preferable to losing edits.
    return {
      ok:
        document.readyState === 'complete' &&
        !document.hasFocus() &&
        !media.some((m) => playing(m) || m.srcObject || (m.currentTime > 0 && !m.ended)) &&
        !document.pictureInPictureElement &&
        document.designMode !== 'on' &&
        !document.querySelector(
          'textarea,input:not([type="hidden"]):not([type="submit"]):not([type="button"]),select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],iframe,object,embed,canvas,[data-vela-keep-alive]'
        ),
    };
  }
  if (['media', 'play', 'pause'].includes(action)) {
    const m = media.find(playing) || media.find((m) => m.currentSrc);
    if (!m) return {};
    if (action === 'pause') media.filter(playing).forEach((el) => el.pause());
    if (action === 'play') m.play().catch(() => {});
    return { ok: true, playing: media.some(playing) };
  }
  if (document.querySelector('input[type="password"],[autocomplete*="cc-"],[autocomplete="one-time-code"]'))
    return {};
  const omit =
    'script,style,noscript,template,input,textarea,button,select,form,option,nav,header,footer,aside,[role=textbox],[role=searchbox],[aria-hidden=true],[contenteditable],[hidden]';
  const plain = (el) =>
    el && !el.closest(omit) && el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
  const clean = (t) =>
    String(t || '')
      .trim()
      .replace(/\s+/gu, ' ');
  let text = '';
  if (action === 'selection') {
    const sel = window.getSelection();
    const root = sel && sel.rangeCount === 1 && !sel.isCollapsed && sel.getRangeAt(0).commonAncestorContainer;
    const parent = root && (root.nodeType === 1 ? root : root.parentElement);
    if (plain(parent) && !document.activeElement?.closest('textarea,input,[contenteditable]'))
      text = clean(sel.toString()).slice(0, 2500);
  } else if (action === 'transcript') {
    for (const m of media)
      for (const track of m.textTracks || []) {
        if (!['captions', 'subtitles'].includes(track.kind) || !track.cues?.length || text) continue;
        for (let i = 0; i < Math.min(600, track.cues.length) && text.length < 5500; i++) {
          const cue = track.cues[i],
            t = Math.floor(cue.startTime);
          text += Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0') + ' ' + clean(cue.text) + '\n';
        }
      }
    if (!text)
      for (const el of document.querySelectorAll(
        'ytd-transcript-segment-renderer, transcript-segment-view-model'
      )) {
        if (plain(el)) text += clean(el.innerText) + '\n';
        if (text.length > 5400) break;
      }
  } else if (action === 'excerpt') {
    const tree = document.createTreeWalker(
      document.querySelector('article,main,[role="main"]') || document.body,
      NodeFilter.SHOW_TEXT
    );
    for (let i = 0, n; i < 2600 && text.length < 3200 && (n = tree.nextNode()); i++) {
      if (!n.nodeValue.trim() || !plain(n.parentElement)) continue;
      text += clean(n.nodeValue.slice(0, 3200)) + ' ';
    }
    text = text.slice(0, 3200);
  }
  return { ok: !!text, text: text.trim().slice(0, 5500) };
}
