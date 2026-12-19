# Junction

**A fog alarm for connecting trains in India.** Train apps tell you one train is late. Junction watches both of your trains and tells you whether you'll still make the change, and what to do if you won't.

**Try it:** https://junction.amplify.app (best on an Android phone, no sign-up)

> Not an official Indian Railways service. Always confirm on NTES or call 139.

| Type two train numbers | Get warned early | Know your refund deadline | In Hindi too |
|---|---|---|---|
| <img src="screens/setup.png" width="200" alt="Setup screen with two train numbers, boarding station and date"> | <img src="screens/status.png" width="200" alt="Status screen: You'll probably miss train 2, with a Replay of recorded data banner"> | <img src="screens/decide.png" width="200" alt="Decide by 8:20 pm, Mon 21 Dec, with the refund rule and its source"> | <img src="screens/status-hi.png" width="200" alt="The same status screen in Hindi"> |

The second and fourth screens replay a real journey recorded on 19 Dec 2026. Replays always carry the yellow banner.

## The problem

Winter fog makes trains in North India run hours late. Many people get home on two trains, so one late train means a missed second one. Most find out on the platform. Since 2026, a confirmed ticket cancelled less than 8 hours before departure gets no refund, so finding out late also costs money.

## What it does

- **Watches both trains** and says in plain words whether you'll make the change.
- **Finds where you change**, including between stations in one city, such as Hazrat Nizamuddin to New Delhi.
- **Alerts your phone** when the answer changes, even with the screen off. Email is optional.
- **Shows a "Decide by" time**: the last moment to cancel train 2 before you lose more money, with a link to the rule.
- **Lists later trains** you could still catch.
- **Gives family a link** to follow along. They can't change anything.
- **Works in English and Hindi**, and shows the last known status when you're offline.

## How it works

```mermaid
flowchart LR
  phone["Phone<br/>web app"]
  amplify["Amplify Hosting"]
  api["API Gateway<br/>HTTP API"]
  apifn["Lambda<br/>API"]
  sched["EventBridge Scheduler<br/>every 5 min"]
  watcher["Lambda<br/>watcher"]
  db[("DynamoDB")]
  ssm["SSM Parameter Store"]
  rail["RailRadar API<br/>train data"]
  push["Web Push"]
  ses["SES email"]
  cw["CloudWatch<br/>dashboard and alarm"]

  amplify -->|app files| phone
  phone -->|create and view trips| api --> apifn
  apifn <--> db
  apifn --> rail
  sched --> watcher
  watcher <--> db
  watcher --> rail
  watcher --> push --> phone
  watcher --> ses
  ssm -.->|secrets| apifn
  ssm -.->|secrets| watcher
  watcher -.->|logs and metrics| cw
  apifn -.->|logs and metrics| cw
```

1. Every 5 minutes the watcher picks the trains that are due a check. Ten people on one train cost one lookup, not ten.
2. For each trip it works out the spare time: **train 2's expected departure − train 1's expected arrival − time needed to change**.
3. The spare time becomes a status:

   | Spare time | Status |
   |---|---|
   | 30 min or more | On track |
   | 10 to 29 min | Tight but likely OK |
   | 0 to 9 min | At risk |
   | Less than 0 | You'll probably miss train 2 |

4. A small change must show up in two checks in a row before the status moves, so you don't get alerts that flip back and forth. Big jumps and cancellations count at once.

Checks run every 30 minutes when the change is more than 12 hours away, every 15 minutes from 12 hours, and every 5 minutes in the last 4 hours.

## AWS services

| Service | What it does here |
|---|---|
| **Lambda** (Node.js 22, arm64) | One function for the API, one for the train watcher |
| **EventBridge Scheduler** | Starts the watcher every 5 minutes |
| **DynamoDB** | Trips, trains being watched, recent readings and caches in one table. Old data deletes itself |
| **API Gateway** (HTTP API) | Public API with CORS and rate limits |
| **SES** | Email alerts |
| **SSM Parameter Store** | API key and push keys, never in the repo |
| **CloudWatch** | Logs, the `cnj-demo` dashboard, and an alarm if the watcher fails or stops |
| **Amplify Hosting** | Hosts the web app and deploys on every push to `main` |
| **SAM / CloudFormation** | The whole backend is in [`template.yaml`](template.yaml) |

## Privacy

- No accounts. Your trip is opened by a private link. The server stores only a hash of its key.
- A PNR is used once to fill in the form. It is never stored or logged.
- Trips delete themselves about two days after the journey ends.

## Run it yourself

You need Node.js 22 or newer.

```bash
npm install
npm test -w api                  # backend tests
npm test -w web                  # web tests
npm run lint -w api
```

To run the web app against a deployed API, create `web/.env.development.local` with `VITE_API_URL=https://your-api-url`, then:

```bash
npm run dev -w web               # http://localhost:5173
```

### Deploy the backend

You also need the AWS CLI, the SAM CLI, a [RailRadar](https://railradar.in) API key, and a sender address verified in SES. The examples use `ap-south-1` (Mumbai).

1. Make push keys with `npx web-push generate-vapid-keys`, then save these values:

   ```bash
   aws ssm put-parameter --region ap-south-1 --name /cnj/railradar/apiKey --type SecureString --value "..."
   aws ssm put-parameter --region ap-south-1 --name /cnj/vapid/publicKey  --type String       --value "..."
   aws ssm put-parameter --region ap-south-1 --name /cnj/vapid/privateKey --type SecureString --value "..."
   aws ssm put-parameter --region ap-south-1 --name /cnj/ratelimit/salt   --type SecureString --value "a long random text"
   aws ssm put-parameter --region ap-south-1 --name /cnj/ses/from         --type String       --value "you@example.com"
   ```

2. Build and deploy. Set `AllowedOrigins` to your own web address when asked.

   ```bash
   npm run build:sam
   sam deploy --guided
   ```

### Deploy the web app

Connect the repo in Amplify with `web` as the app root, and set `VITE_API_URL` to the `ApiUrl` printed by SAM.

## Project layout

```
api/src/core       risk, refund deadline and connection rules (no network calls)
api/src/handlers   the two Lambda functions
api/src/providers  train data: live, recorded replay, and a fake one for tests
api/src/data       refund rules with sources, city stations, change times
web/src            the web app (React, Vite, installable)
scripts            data check and replay tools
template.yaml      all backend resources
```

## Known limits

- Train data comes from RailRadar, not from Indian Railways, and can be late or wrong.
- Times to change stations are estimates. Station pairs without a known time use a rough 70 minutes.
- Refund guidance was checked against official sources on 19 Dec 2026. Rules can change, so check IRCTC before you cancel.
- Phone alerts are tested on Android with Chrome only.
- Email alerts reach only verified addresses while the SES account is in its sandbox.

## Credits

Train data: [RailRadar](https://railradar.in). Built with React, React Router, Vite, vite-plugin-pwa and web-push. Typeface: [Public Sans](web/public/fonts/OFL.txt) (SIL Open Font License).

Built by [Saumil Srivastava](https://github.com/ssaumil-01) for WeMakeDevs × AWS Winter Hacks 2026.

## License

MIT, see [LICENSE](LICENSE).
