# Scorecard

Builds a risk scorecard for one merchant from three sources, then scores the merchant's bank activity with it.

1. **Agent research** looks the business up on the web, works out how it could miss a payment and picks metrics that would show it.
2. **Your documents** (policies, deal notes) are read for what they say about this kind of merchant. Quotes are checked word for word.
3. **Your past deals** are searched for similar ones, and statistics find which metrics separated good from bad.

The evidence is pooled, look-alike metrics are merged, and each remaining metric gets a weight and scoring bands. The result is a score from 0 to 100 and a grade from A1 to E, with every point traceable.

Visitors bring their own Anthropic API key. There is no database and no configuration. Past deals never leave the browser. Metric formulas and prompts stay on the server.

## Run it

```
npm install
npm run dev
npm run check          # types, tests, build
```

To try it without spending anything, run `node tests/fake-anthropic.mjs`, start the app with `ANTHROPIC_TEST_URL=http://127.0.0.1:4010`, and use the key `sk-ant-good`.

## Files

- Transactions: a CSV with date, description, amount and category, over three full calendar months. A balance column, or an opening balance, unlocks the cash metrics.
- Past deals: see `public/sample-past-deals.csv`. Everything in `public/` is invented.
- `src/engine` holds the calculations, `src/server` the agents, `src/lib/run.ts` the order of steps.

Before publishing, run `npm run check:release`. It blocks data files, secrets and any term in the local `.release-denylist`.
