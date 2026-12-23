// Links from the console to Dawood's own jobs sites, not to the sites that first posted a job.
// Shared by the live console, its first render and scripts/fetch-demo.mjs.

/** Names this page as the visit's source in analytics. The sites' canonical links leave it out. */
export const REF = '?utm_source=resume&utm_medium=referral';

/** @param {string} id */
export const jobUrl = (id) => `https://jobs.engdawood.com/jobs/${encodeURIComponent(id)}${REF}`;

/** @param {string} id @param {string} lang */
export const saudiJobUrl = (id, lang) => `https://saudi-jobs.engdawood.com${lang === 'en' ? '/en' : ''}/jobs/${encodeURIComponent(id)}${REF}`;
