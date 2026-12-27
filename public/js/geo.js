// The phone's location, for clock-in / clock-out and attendance spot checks.
import { html, icon, post, modal, toast } from './core.js';

/** Resolves { lat, lng, accuracy } or throws an Error with a message a person can act on. */
export function locate({ timeout = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(new Error('This phone or browser cannot share its location. Use another phone or update the browser.'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy) }),
      (e) => reject(new Error(e.code === 1
        ? 'Location is blocked for this app. Allow location in your browser or phone settings (Site settings → Location), then try again.'
        : e.code === 3 ? 'Finding your location took too long. Turn on GPS / precise location and try again.'
          : 'Your location could not be found. Turn on GPS / precise location and try again.')),
      { enableHighAccuracy: true, timeout, maximumAge: 0 },
    );
  });
}

let open = null;
/** Ask the staff member to confirm they are at work. Shown once per spot check. */
export async function presencePrompt(checkId) {
  if (open === checkId) return;
  open = checkId;
  const answered = await modal({
    title: 'Spot check',
    body: html`<div class="stack tight"><div class="callout">${icon('mappin')}<div>Please confirm you're at the office. Tap <b>I'm here</b> and allow location: your phone's position is checked against the office.</div></div>
      <p class="tiny muted">Not answering in time counts as a missed check, and the CEO sees it.</p></div>`,
    submit: "I'm here",
    onSubmit: async (_d, _f, close) => {
      const loc = await locate();
      const r = await post(`/attendance/checks/${checkId}`, loc, { noQueue: true });
      toast(r.on_site ? 'Thanks, you are confirmed at the office' : 'You are not at the office. This has been recorded.', r.on_site ? 'ok' : 'bad');
      close(true);
    },
  });
  // Closed without answering: ask again in a minute while the check is still open.
  if (!answered) setTimeout(() => { if (open === checkId) open = null; }, 60_000);
}
