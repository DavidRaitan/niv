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
