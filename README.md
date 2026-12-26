# ER Moto

Real-time chat app in Banglish: 1-to-1 chat, group chat (max 50 members), profile with photo, image and voice messages, emoji, typing indicator, online presence, unread counts and browser notifications. It runs as an installable PWA.

## Architecture (Vercel + Supabase)

| Part | Where |
| --- | --- |
| Frontend (static files in `public/`) | Vercel |
| Database (Postgres) | Supabase |
| Login / signup | Supabase Auth (username + password) |
| Real-time messages, typing, presence | Supabase Realtime |
| Image and voice files | Supabase Storage, bucket `chat-media` |

The database schema, Row Level Security policies and RPC functions are in `supabase/migrations/0001_init.sql`.

Only the **publishable** key is used in the browser (`public/config.js`). Access is controlled by RLS. Never put the `service_role` or `sb_secret_` key in the frontend or in Git.

## Project layout

```
public/
  index.html           app shell
  style.css            theme and layout
  app.js               frontend (supabase-js)
  config.js            Supabase URL + publishable key
  vendor/supabase.js   supabase-js browser bundle
  sw.js                service worker (offline shell, PWA)
  manifest.webmanifest PWA manifest
  logo.svg, icon-*.png app icons
supabase/migrations/
  0001_init.sql        schema, RLS, RPCs, realtime, storage bucket
vercel.json            static deploy config (outputDirectory: public)
server.js, db.js       OLD local Express + Socket.IO + SQLite server (legacy, see below)
```

## Setting up a Supabase project

1. Create a project at supabase.com.
2. Apply the migration: run `supabase/migrations/0001_init.sql` in the SQL editor, or use `supabase db push` with the Supabase CLI.
3. Authentication → URL Configuration: set **Site URL** to your Vercel URL (for example `https://er-moto.vercel.app`).
4. Authentication: email provider on, **Confirm email** off (the app creates accounts with a username, not a real email). If you turn confirm on, signup will not log the user in.
5. Put your project URL and publishable key in `public/config.js`.

Usernames are turned into internal addresses like `rahim_01@users.ermoto.app`, so no real email is needed.

## Deploying to Vercel

```
npx vercel --prod
```

or import the GitHub repo in the Vercel dashboard. There is no build step, because `vercel.json` serves `public/` as static files.

## Running locally

```
npx serve public
```

Open the printed URL. The app talks to Supabase directly, so the internet must be available.

## Legacy local server

`server.js` and `db.js` are the earlier Express + Socket.IO + SQLite version. They run on a normal server (`npm start`) with the data in `data/`. They **cannot** run on Vercel, because Vercel serverless functions do not keep a live socket connection or a local database file. Keep them only as a local or self-hosted fallback.

## Limits

- Username: 3–20 characters, `a-z`, `0-9`, `_`
- Display name: 1–40 characters; bio: up to 160 characters
- Message: up to 4000 characters
- Group: 2–50 members, name 1–50 characters
- Image: sent after resizing to 1600 px, JPEG, max 5 MB
- Voice: max 10 MB
- Delete: only your own messages. Deleted messages keep a "deleted" marker.

## Security notes

- Passwords are handled by Supabase Auth (hashed). The app never stores them.
- RLS allows reading only your own conversations, messages and members. Only the sender can delete a message (via the `delete_message` RPC).
- Storage uploads must go in your own `<user-id>/` folder.
- If a password or key was ever pasted in chat or a commit, rotate it in the Supabase dashboard.
