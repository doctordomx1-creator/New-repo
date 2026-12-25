# ER Moto 💬

Real-time chat app — account toiri, profile, 1-to-1 ar group chat, online status, typing indicator, unread count, message delete.

## Features

- **Account:** Register / Login (password securely hashed with scrypt), 30 din session
- **Profile:** Display name, username, bio (160 chars), profile photo (auto crop & resize), logout
- **Chat:** 1-to-1 direct message ar group chat (max 50 jon)
- **Real-time:** Socket.IO diye instant message, online/offline, "typing..." indicator
- **Database:** SQLite (ekta file, setup lage na)
- **Unread badge**, message history (purono message load), date separator
- **Safe:** HTML inject protection, rate limit (10 sec e max 15 message), membership check
- **Mobile friendly** responsive UI, Bengali/English dui e kaj kore

## Setup (local)

Requirement: **Node.js 22.13 ba newer**

```bash
npm install
npm start
```

Then browser e khulo: `http://localhost:3000`

Custom port / database path:

```bash
PORT=8080 DB_PATH=./data/ermoto.db npm start
```

Database default location: `data/ermoto.db` (git e commit hoy na).

## Project structure

```
server.js      Express API + Socket.IO realtime server
db.js          SQLite schema & connection (node:sqlite)
public/
  index.html   Entry page
  style.css    UI styling
  app.js       Frontend logic (vanilla JS)
```

## API (short)

| Method | Route | Kaj |
|---|---|---|
| POST | `/api/auth/register` | Account toiri |
| POST | `/api/auth/login` | Login |
| POST | `/api/auth/logout` | Logout |
| GET / PUT | `/api/me` | Profile dekha / update |
| GET | `/api/users?q=` | User search |
| GET | `/api/users/:id` | User profile |
| GET / POST | `/api/conversations` | Chat list / notun direct ba group chat |
| GET / POST | `/api/conversations/:id/messages` | Message history / pathano |
| POST | `/api/conversations/:id/read` | Read mark |
| DELETE | `/api/messages/:id` | Nijer message delete |

Socket events: `message:new`, `message:deleted`, `typing`, `presence`, `conversation:new`, `user:updated`.

## Notes

- Production e deploy korar agey `PORT` ar `DB_PATH` env set koro, ar persistent disk e database rakho.
- Password reset feature ekhono nai.
