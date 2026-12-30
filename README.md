# WA Notifier

A small Node.js service (whatsapp-web.js) that sends WhatsApp notifications to you and your groups.
It runs on the VPS and listens **only on localhost** (`127.0.0.1`), so no public IP or domain is needed.
Other apps on the same server call it over HTTP.

> **Read section 7 first.** whatsapp-web.js is an unofficial library. Using it can violate WhatsApp's Terms of Service and may get your number banned.

## 1. Install Google Chrome (Ubuntu 24.04)

```bash
sudo apt-get update
sudo apt-get install -y wget gnupg ca-certificates
wget -qO- https://dl.google.com/linux/linux_signing_key.pub | sudo gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg
echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] http://dl.google.com/linux/chrome/deb/ stable main" | sudo tee /etc/apt/sources.list.d/google-chrome.list
sudo apt-get update
sudo apt-get install -y google-chrome-stable
google-chrome-stable --version
```

## 2. Install the project

```bash
sudo mkdir -p /opt/wa-notifier && sudo chown $USER /opt/wa-notifier
cp -r wa-notifier/* /opt/wa-notifier/
cd /opt/wa-notifier
npm install --omit=dev
cp .env.example .env
nano .env
```

In `.env`:

- `API_KEY`: a long random string. Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
- `PORT`: defaults to `3447` if not set. Use this port in every request below.
- `HOST`: keep `127.0.0.1`.
- `PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome-stable`: uses the Chrome from step 1.

## 3. Link WhatsApp (first run only)

```bash
cd /opt/wa-notifier
node src/index.js
```

A QR code appears in the terminal. On your phone: **WhatsApp → Settings → Linked devices → Link a device**, then scan it.
Wait for `WhatsApp client ready`, then press Ctrl+C. The session is saved in `data/`, so you only scan once.

## 4. Run with pm2

```bash
sudo npm install -g pm2
cd /opt/wa-notifier
mkdir -p logs
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup        # run the command it prints, once
```

Useful commands (use the pm2 id or name from `pm2 list`):

```bash
pm2 list
pm2 logs wa-notifier --lines 100 --nostream
pm2 restart wa-notifier    # after editing .env or code
pm2 stop wa-notifier
```

Notes:

- Keep one instance only. WhatsApp keeps one linked session, and two copies will interfere with each other.
- Run pm2 **or** the systemd unit in `deploy/`, not both.
- Stop the pm2 process before running `node src/index.js` by hand. Otherwise two processes share the same session.

### Automatic recovery

If Chrome loses the WhatsApp page (error `Attempted to use detached Frame`, `Target closed` or `Session closed`), the service exits so pm2 starts it again. You don't need to restart it or scan the QR code. If it happens often, check memory with `free -h` and add swap, or update the library (see Troubleshooting).

## 5. Find your group IDs

```bash
curl -s http://127.0.0.1:3447/groups -H "X-API-Key: YOUR_KEY"
```

Copy the `id` values that end in `@g.us`.

## 6. API reference (for other apps)

Base URL: `http://127.0.0.1:3447`
Every request except `/health` needs the header `X-API-Key: YOUR_KEY`.

| Method | Path         | Purpose                                                 |
| ------ | ------------ | ------------------------------------------------------- |
| GET    | `/health`    | No key needed. Returns `{ok, ready}`.                   |
| GET    | `/status`    | Returns `{ready, qrPending}`.                           |
| GET    | `/groups`    | Lists groups with their `id`.                           |
| POST   | `/notify`    | Sends one message.                                      |
| POST   | `/broadcast` | Sends the same message to many targets.                 |
| POST   | `/webhook`   | Event endpoint for other apps (title, source, targets). |

### Target format

- Personal number: `08123456789` or `+628123456789`. A leading `0` is converted to `62`.
- Group: the full id, for example `120363000000000000@g.us`.

### Responses

- `200`: sent. Each result has `ok`, `id` and `to`.
- `400`: `to` and `message` are required (or `targets` for `/broadcast`).
- `401`: missing or wrong `X-API-Key`.
- `503`: not sent. The WhatsApp client isn't ready. Safe to retry later.
- `502` with `"unconfirmed": true`: WhatsApp did not confirm the message. **It may have been delivered.** Do not retry automatically, or the recipient may get it twice.

`/broadcast` and `/webhook` wait 1.5 seconds between targets. Each target has its own result, so one failure doesn't stop the rest.

### Examples

**Send one message**

```bash
curl -X POST http://127.0.0.1:3447/notify \
  -H "Content-Type: application/json" -H "X-API-Key: YOUR_KEY" \
  -d '{"to":"08123456789","message":"Server backup finished"}'
```

**Send to you and your groups**

```bash
curl -X POST http://127.0.0.1:3447/broadcast \
  -H "Content-Type: application/json" -H "X-API-Key: YOUR_KEY" \
  -d '{"targets":["08123456789","120363000000000000@g.us"],"message":"Deploy done"}'
```

**Webhook from another app (recommended)**

```bash
curl -X POST http://127.0.0.1:3447/webhook \
  -H "Content-Type: application/json" -H "X-API-Key: YOUR_KEY" \
  -d '{"to":["08123456789","120363000000000000@g.us"],"title":"Alert","source":"billing-app","message":"Invoice #123 is overdue"}'
```

The webhook message is formatted as:

```
*Alert*
_from: billing-app_
Invoice #123 is overdue
```

### Calling it from code

Set `WA_API_KEY` in the calling app's environment. The other app must run on the same VPS.

**Node.js (fetch)**

```js
async function notify(to, message, title, source) {
  const res = await fetch("http://127.0.0.1:3447/webhook", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": process.env.WA_API_KEY,
    },
    body: JSON.stringify({ to, message, title, source }),
  });
  return res.json();
}
```

**PHP**

```php
$ch = curl_init('http://127.0.0.1:3447/webhook');
curl_setopt_array($ch, [
  CURLOPT_POST => true,
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'X-API-Key: ' . getenv('WA_API_KEY')],
  CURLOPT_POSTFIELDS => json_encode([
    'to' => ['08123456789'],
    'title' => 'Alert',
    'source' => 'my-php-app',
    'message' => 'Something happened',
  ]),
]);
$response = curl_exec($ch);
```

**Python**

```python
import requests, os
r = requests.post(
    "http://127.0.0.1:3447/webhook",
    headers={"X-API-Key": os.environ["WA_API_KEY"]},
    json={"to": ["08123456789"], "title": "Alert", "source": "py-job", "message": "Job finished"},
    timeout=60,
)
print(r.json())
```

## 7. Terms of Service and risk

**Read this before you use the service.**

- whatsapp-web.js is an **unofficial** library. It automates WhatsApp Web, and WhatsApp's Terms of Service do not allow unofficial or automated clients. No setup can guarantee zero risk. Accounts get banned for this, and a ban can be permanent.
- The rules below reduce the risk. They do not remove it.

**Rules to keep the risk as low as possible:**

1. Message only people who know you and expect your messages: yourself and groups you are already in and that agreed to receive these notifications.
2. Do not send to strangers, do not add people to groups, and do not send unsolicited messages or marketing.
3. Keep volume low. Send only real alerts, not logs or heartbeats. The `/broadcast` and `/webhook` endpoints already wait 1.5 seconds between messages. Do not lower that delay.
4. Send the same text to many groups only when needed, and do not send identical messages in a loop.
5. Do not use this for bulk messaging, scraping, or automated replies to other people.
6. Use a number you can afford to lose. Do not use your main personal number if you can avoid it.
7. Keep the session stable. Do not run several copies or log the account in from other clients on the same server.

**Compliant alternative:** WhatsApp Business Platform (Cloud API) from Meta. It is the official route for automated notifications. It requires a Meta Business account and a verified business, and it uses pre-approved message templates. Messages to people who haven't messaged you in the last 24 hours must use a template. This service would then call Meta's API instead of WhatsApp Web.

## 8. Troubleshooting

| Symptom                                | Check                                                                                                                                                          |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WhatsApp client not ready` (503)      | `curl -s http://127.0.0.1:3447/status -H "X-API-Key: KEY"`. If `qrPending` is `true`, link the device again (section 3).                                       |
| `Attempted to use detached Frame`      | Automatic restart should handle it. If it repeats, check `free -h` and run `npm update whatsapp-web.js` in `/opt/wa-notifier`, then `pm2 restart wa-notifier`. |
| `Failed to launch the browser process` | Check the path with `google-chrome-stable --version` and the `PUPPETEER_EXECUTABLE_PATH` value in `.env`.                                                      |
| `401 unauthorized`                     | The `X-API-Key` header must match `API_KEY` in `.env`. Restart after changing `.env`.                                                                          |
| Service keeps restarting               | `pm2 logs wa-notifier --lines 100 --nostream`.                                                                                                                 |

## Files

- `src/index.js`: the service
- `ecosystem.config.cjs`: pm2 config
- `deploy/wa-notifier.service`: systemd alternative
- `.env.example`: settings template
