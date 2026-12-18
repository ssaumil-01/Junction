# Junction

A fog alarm for connecting trains in India. Give it your two train numbers. It watches both trains, tells you if you'll still make the change (even across stations in the same city), alerts your phone when that changes, and shows the latest time to cancel for a better refund.

> Not an official Indian Railways service. Always confirm on NTES or call 139.

Built for WeMakeDevs × AWS Winter Hacks 2026.

## Status

Work in progress.

## Stack

AWS serverless in `ap-south-1`: Lambda (Node.js 22), API Gateway HTTP API, DynamoDB, EventBridge Scheduler, SES, SSM Parameter Store, CloudWatch, Amplify Hosting. Infrastructure is in `template.yaml` (AWS SAM).

## Develop

```bash
npm install          # all workspaces
npm test -w api      # backend tests
npm run lint -w api
npm run build:sam    # sam validate + sam build (uses the project's esbuild)
sam deploy
```

## License

MIT, see [LICENSE](LICENSE).
