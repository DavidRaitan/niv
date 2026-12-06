# niv-ask

Niv's shared Ask service. People with an access code can use Ask in Niv's reader without their own Cloudflare key.

It runs on the Cloudflare account you deploy it to. Workers AI's free allowance (10,000 Neurons a day) is shared by every project on that account. A separate free Cloudflare account for Niv keeps it from using up your other projects' allowance.

Deploy (once):

```bash
cd worker/niv-ask
npx wrangler login
npx wrangler deploy
npx wrangler secret put NIV_CODES
```

At the last prompt, type the access code (several codes: separate them with commas). `wrangler deploy` prints the address, for example `https://niv-ask.<name>.workers.dev`; put it in `ASK_SHARED_URL` in `background.js`.

How it answers (2026-12-06):

- Gemma 4 first, then GLM 4.7 Flash with a shorter document. Thinking is off for both (`enable_thinking: false`); with thinking on, the models spent the whole token budget thinking and answered nothing.
- `max_tokens` defaults to 1200 (256-2000). An answer cut at the limit is continued once; if it is still cut, the reply says `truncated: true`.
- The reply starts at once with spaces (one every 5 s) and ends with the JSON, so Chrome does not stop Niv's background worker while it waits. Wrong code or bad request: 401/400/403 as usual. A model error after the start: `{ error, status }` in a 200 body (429 = the daily AI Gateway limit).
- Every AI call goes through the `ai-budget` AI Gateway.

Test locally without the real code: `npx wrangler dev --var NIV_CODES:<any test code>`.
