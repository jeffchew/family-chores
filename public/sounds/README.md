# Custom Reward & Achievement Sounds

By default, Family Chores synthesizes four built-in celebration chimes directly in the browser with the Web Audio API (`coin`, `treasure`, `fanfare`, and `celebrate`), so no audio files are required and offline playback works automatically.

## Overriding a built-in sound

Drop an `.mp3` file into `public/sounds/` matching one of the built-in keys:

- `public/sounds/coin.mp3` — replaces **Coin chime**
- `public/sounds/treasure.mp3` — replaces **Treasure sparkle**
- `public/sounds/fanfare.mp3` — replaces **Victory fanfare**
- `public/sounds/celebrate.mp3` — replaces **Celebration**

Rebuild or restart `npm run dev` — Vite automatically bundles and precaches the file for offline playback, and `src/web/sounds.ts` switches that slot to your `.mp3` with no code changes.

## Adding new custom sounds

Drop any lower-case kebab-case file named `custom-<name>.mp3` into `public/sounds/`, for example:

- `public/sounds/custom-applause.mp3` → appears in the Reward sound picker as **Applause**
- `public/sounds/custom-level-up.mp3` → appears in the Reward sound picker as **Level up**

Rebuild or redeploy. No code edits or database migrations are needed.

Keep custom audio files small (under ~100 KB, 1–3 seconds) so the PWA offline precache stays fast, and only use audio you own or have permission to use in your private household deployment.
