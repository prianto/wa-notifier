# WA Notifier

A small Node.js service (whatsapp-web.js) that sends WhatsApp notifications to you and your groups.
It runs on the VPS and listens **only on localhost** (`127.0.0.1`), so no public IP or domain is needed.
Other apps on the same server call it through HTTP.

## 1. Install (on the VPS)

```bash
# Requires Node.js 18+ and Chromium (or the libs puppeteer needs)
# Google Chrome from Google's apt repo (Ubuntu 24.04)
sudo apt-get update
sudo apt-get install -y wget gnupg ca-certificates
wget -qO- https://dl.google.com/linux/linux_signing_key.pub | sudo gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg
echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] http://dl.google.com/linux/chrome/deb/ stable main" | sudo tee /etc/apt/sources.list.d/google-chrome.list
sudo apt-get update
sudo apt-get install -y google-chrome-stable
google-chrome-stable --version

sudo mkdir -p /opt/wa-notifier && sudo chown $USER /opt/wa-notifier
cp -r wa-notifier/* /opt/wa-notifier/
cd /opt/wa-notifier
npm install --omit=dev
cp .env.example .env
nano .env            # set API_KEY to a long random string
```

The `.env` file sets `PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome-stable`, so the service uses the Chrome installed above.

## 2. First run: link WhatsApp

```bash
node src/index.js
```

A QR code appears in the terminal. On your phone: **WhatsApp → Settings → Linked devices → Link a device** and scan it.
When you see `WhatsApp client ready`, stop it with Ctrl+C, then start it with pm2 in step 3. The session is saved in `data/`, so you only scan once.

## 3. Run it with pm2

Install pm2 once on the VPS:

```bash
sudo npm install -g pm2
```

Start the service from the project folder:

```bash
cd /opt/wa-notifier
mkdir -p logs
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup        # run the command it prints, once, so pm2 starts on reboot
```

Useful commands:

```bash
pm2 status                 # is it running?
pm2 logs wa-notifier       # live logs
pm2 restart wa-notifier    # after editing .env or code
pm2 stop wa-notifier
```

Note: `instances` stays at 1. WhatsApp keeps one linked session, so do not scale it out.

### Alternative: systemd

If you prefer systemd, use `deploy/wa-notifier.service` instead:

```bash
sudo cp deploy/wa-notifier.service /etc/systemd/system/
sudo nano /etc/systemd/system/wa-notifier.service   # set User=
sudo systemctl daemon-reload
sudo systemctl enable --now wa-notifier
sudo journalctl -u wa-notifier -f
```

Run only one of pm2 or systemd, not both, or two copies will try to use the same WhatsApp session.

## 4. Find your group IDs

```bash
curl -s http://127.0.0.1:3100/groups -H "X-API-Key: YOUR_KEY"
```

Copy the `id` values that end in `@g.us`.

## 5. API reference (for other apps)

Base URL: `http://127.0.0.1:3100`
Every request (except `/health`) needs the header `X-API-Key: YOUR_KEY`.

| Method | Path         | Purpose                                                |
| ------ | ------------ | ------------------------------------------------------ |
| GET    | `/health`    | Public check, no key needed. Returns `{ok, ready}`.    |
| GET    | `/status`    | `{ready, qrPending}`                                   |
| GET    | `/groups`    | List groups with their `id`                            |
| POST   | `/notify`    | Send one message                                       |
| POST   | `/broadcast` | Send the same message to many targets                  |
| POST   | `/webhook`   | Event endpoint for other apps (title, source, targets) |

### Target format

- Personal number: `08123456789` or `+628123456789` (Indonesian `0` is converted to `62`)
- Group: the full id, for example `120363000000000000@g.us`

### Examples

**Send one notification**

```bash
curl -X POST http://127.0.0.1:3100/notify \
  -H "Content-Type: application/json" -H "X-API-Key: YOUR_KEY" \
  -d '{"to":"08123456789","message":"Server backup finished"}'
```

**Send to me and my groups**

```bash
curl -X POST http://127.0.0.1:3100/broadcast \
  -H "Content-Type: application/json" -H "X-API-Key: YOUR_KEY" \
  -d '{"targets":["08123456789","120363000000000000@g.us"],"message":"Deploy done"}'
```

**Webhook from another app (recommended)**

```bash
curl -X POST http://127.0.0.1:3100/webhook \
  -H "Content-Type: application/json" -H "X-API-Key: YOUR_KEY" \
  -d '{"to":["08123456789","120363000000000000@g.us"],"title":"Alert","source":"billing-app","message":"Invoice #123 is overdue"}'
```

### Using it from code

**Node.js (fetch)**

```js
async function notify(to, message, title, source) {
  const res = await fetch("http://127.0.0.1:3100/webhook", {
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
$ch = curl_init('http://127.0.0.1:3100/webhook');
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
requests.post(
    "http://127.0.0.1:3100/webhook",
    headers={"X-API-Key": os.environ["WA_API_KEY"]},
    json={"to": ["08123456789"], "title": "Alert", "source": "py-job", "message": "Job finished"},
    timeout=30,
)
```

Note: the other apps must run on the same VPS (because the API listens on 127.0.0.1 only).

## Notes and limits

- This uses an unofficial WhatsApp library. Your number can be restricted if you send spam or
  message people who have not contacted you. Keep volume low and only send to people who expect it.
- Bots in groups: the linked account is your own account, so messages are sent as you.
- Keep `API_KEY` secret. Anyone who has it can send messages from your WhatsApp.
