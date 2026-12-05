# Peek

Peek is a shared task list with live collaboration, a collapsible side chat, and just enough corporate theater.

## Run locally

```bash
npm install
cp .env.example .env
npm start
```

Open `http://localhost:3000`. Create a list, then share a Viewer, Editor, or Boss link. Lists and invitations are stored locally under `data/rooms/`; existing room files are kept when the server starts. Set `PEEK_DATA_DIR` if you want to keep the data directory outside the project.

## Access levels

- **Viewer** can see the task list only.
- **Editor** can edit tasks and use the side chat.
- **Boss** can use the side chat. Boss messages are highlighted red, but task permissions are off by default.
- The list owner can allow bosses to add tasks and/or edit tasks in **Settings**.

Anyone with a share link can use its access level. Treat invite links like keys.

## Emoji attribution

The loading animation uses Google's Noto Emoji “Peeking” asset from the [Noto Emoji collection](https://googlefonts.github.io/noto-emoji-files/). Animated Noto Emoji assets are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

Application pages and scripts are always requested fresh to prevent outdated browser caches. Existing service workers remove their old app-shell caches and unregister themselves.

## Email invitations

Peek uses Resend to deliver an invite link. Add your credentials to `.env`:

```dotenv
RESEND_API_KEY=re_your_key
RESEND_FROM_EMAIL=Peek <invites@your-verified-domain.com>
PUBLIC_URL=https://your-peek-host.example
```

Set `RESEND_FROM_EMAIL` to a sender address verified with Resend, and set `PUBLIC_URL` to the public base URL of your deployment. Without these values, link sharing still works and the email form will report that email delivery is not configured. Never commit `.env`.

## Tests

```bash
npm test
```
