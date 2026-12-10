// The HUD over the cathedral: the places, search, the room's sign, the focus card, the reticle and its tip, the player
// card, and the settings button. Plain markup (the scene drives it by id); its words in the interface's language.
import { ts, tip } from './i18n';
import { tx } from '../../i18n';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const room = (k: string, on = false) =>
  `<button id="go-${k}" aria-pressed="${on}">${esc(ts('room.' + k))}<small>${esc(ts('room.' + k + '.sub'))}</small></button>`;
const gear =
  '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';

// (back to the classic pages: a way out of a room — lucide's log-out)
const leave =
  '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>';

// (the pager's arrows: lucide's chevrons)
const chev = (d: string) =>
  `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;

export const hudHtml = () => `
<canvas id="world" aria-label="${esc(ts('canvas'))}"></canvas>
<div class="veil" id="veil"></div>
<div class="loading" id="loading">${esc(ts('loading'))}</div>
<div class="hud player card" data-mosaic aria-label="${esc(ts('room.listening.sub'))}">
    <button class="btn solid" id="pp" aria-label="${esc(tx('s.play'))}">▶</button>
    <div class="t"><b id="p-title">${esc(ts('nothing'))}</b><span id="p-sub"></span><div class="bar" id="p-seek" role="slider" tabindex="0" aria-label="${esc(ts('seek'))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i id="p-bar"></i></div></div>
    <button class="btn hp" id="hp" aria-pressed="true" title="${esc(ts('phones.onHelp'))}">${esc(ts('phones.on'))}</button>
    <span class="extras" id="p-extra"></span>
    <button class="btn mini" id="rest" title="${esc(tip('sp.rest'))}" aria-label="${esc(ts('rest'))}"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M19.5 14.2A7.8 7.8 0 0 1 9.8 4.5 7.8 7.8 0 1 0 19.5 14.2z"/></svg></button>
    <button class="btn mini" id="mini" aria-pressed="false" title="${esc(tip('s.mini'))}" aria-label="${esc(tx('s.mini'))}"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"><rect x="4.5" y="6" width="15" height="12" rx="2.8"/><rect x="11.75" y="11.25" width="5" height="4" rx="1.1" fill="currentColor" stroke="none"/></svg></button>
</div>
<header class="hud top card" data-mosaic>
  <span class="mark">Cadenza</span>
  <nav class="places" aria-label="${esc(ts('places'))}">${room('gallery', true)}${room('atrium')}${room('lists')}${room('listening')}${room('settings')}</nav>
  <div class="tools">
    <div class="search">
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.5-3.5"></path></svg>
      <input id="q" type="search" placeholder="${esc(ts('search'))}" aria-label="${esc(ts('search'))}" autocomplete="off">
      <kbd>/</kbd>
      <ul class="results card" id="results" data-mosaic data-presence hidden></ul>
    </div>
    <button class="cfg" id="leave" aria-label="${esc(tx('s.space.leave'))}" title="${esc(tx('s.space.leave'))}">${leave}</button>
    <span class="winbtns" id="hud-acts"></span>
    <button class="cfg" id="cfg" aria-label="${esc(tx('s.settings'))}" title="${esc(tx('s.settings'))} ( , )">${gear}</button>
    <span class="winbtns" id="win-btns"></span>
  </div>
</header>
<div class="hud now" id="now"></div>
<div class="hud seekf" id="seekf"></div>
<div class="hud radio-keys" id="radio-keys" hidden><button class="btn" id="radio-tune">${esc(ts('radio.change'))}</button><button class="btn" id="radio-drop">${esc(ts('radio.putDown'))}</button></div>
<div class="hud pager card" id="pager" data-mosaic hidden><button class="cfg" id="pg-prev" aria-label="${esc(ts('pagePrev'))}" title="${esc(ts('pagePrev'))}">${chev('m15 18-6-6 6-6')}</button><span id="pg-n"></span><button class="cfg" id="pg-next" aria-label="${esc(ts('pageNext'))}" title="${esc(ts('pageNext'))}">${chev('m9 18 6-6-6-6')}</button></div>
<div class="hud sign" id="sign" style="opacity:0"><i>The Gallery</i><b>${esc(ts('room.gallery'))} · ${esc(ts('room.gallery.sub'))}</b><u></u></div>
<div class="hud focus card" id="focus" data-mosaic data-presence hidden>
  <div class="eyebrow" id="f-eye"></div>
  <h2 id="f-title"></h2>
  <p id="f-meta"></p>
  <ol id="f-list" hidden></ol>
  <div class="row"><button class="btn solid" id="f-play">${esc(tx('s.play'))}</button><button class="btn" id="f-close">${esc(ts('keep'))}</button></div>
</div>
<div class="hud subs" id="subs" aria-live="polite"></div>
<div class="hud tip card" id="tip" hidden></div>
<div class="hud reticle" id="reticle" hidden></div>`;
