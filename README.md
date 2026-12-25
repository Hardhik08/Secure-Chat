# Secure Chat

A private chat for two people. Messages are end-to-end encrypted, never stored, and shown as moving dots, so a screenshot captures only noise.

Built with Flask, Flask-SocketIO, MySQL and plain HTML, CSS and JavaScript.

## How it works

1. Each visitor gets a new 16-character ID. There are no accounts.
2. Enter someone's ID, or send them a one-time invite link or QR code. The chat opens only after the receiver accepts.
3. Both people see the same safety code. Compare it on a call to rule out interception.
4. Messages arrive sealed. Hold the button to read one, for as long as you need. Long messages come in parts: let go once the bar is full to move on. After the last part the message is destroyed. An opened message left alone for 2 minutes is destroyed too.
5. When either person leaves, the chat ends for both and both IDs are deleted. A dropped connection gets 10 seconds to come back.

Press Esc twice to end the chat and blank the page. The dots also hide when the window loses focus.

## Run it

You need Python 3.10 or newer and MySQL 8.

```
python -m venv .venv
.venv\Scripts\activate          (macOS/Linux: source .venv/bin/activate)
pip install -r requirements.txt
copy .env.example .env          (macOS/Linux: cp .env.example .env)
```

Put your MySQL login in `.env`, then:

```
python app.py
```

Open http://127.0.0.1:5000 in two windows. The database and its tables are created on first run. `/demo` shows the moving dots on their own, with controls for text size, dot size and speed.

### On a phone

Browsers allow encryption only over HTTPS or on localhost. In `.env`, set `HOST=0.0.0.0` and `HTTPS=1`, restart, and open `https://<your computer's IP address>:5000` on both devices. The certificate is self-signed, so the browser shows a warning first.

## What it protects against

| Threat | Result |
| --- | --- |
| Screenshot | Only random dots |
| Phone photo | Random dots; a slow exposure can leave faint letter edges |
| Screen recording or phone video | **Not protected.** Playback shows the same movement you see |
| Server or database being read | Encrypted messages in transit only; nothing is stored |
| Server swapping encryption keys | The safety codes differ, if both people compare them |
| The other person | They can always copy down or film what they read |

The server necessarily sees IP addresses, and when encrypted messages are sent and how big they are. It does not log them.

## What MySQL holds

Live IDs, pending requests, invite links and blocks. IDs are stored as keyed hashes, and the key exists only in the server's memory, so old MySQL logs can't show who talked to whom. Rows are deleted when a person leaves, and all of them are cleared when the server starts. There is no messages table.

## Accessibility

Each person can set their own text size and dot speed during a chat. If the text is hard to see, try slower dots and larger text first.

Messages are drawn, not written into the page, so screen readers cannot read them. With reduced motion turned on, the dots move only while there is something to read.

## Tests

```
set TEST_DB_PORT=3306
set TEST_DB_PASSWORD=yourpassword
pytest
node --test tests/crypto.test.mjs tests/dots.test.mjs
```

The server tests create and use a separate `secure_chat_test` database.

## Deploying

Run exactly one server process, because live connections are kept in memory. Put it behind HTTPS, and set `TRUSTED_PROXIES` to the number of proxies in front of it so rate limits see real addresses.
