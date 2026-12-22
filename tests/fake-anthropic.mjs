// A local stand-in for the Anthropic API, for trying the app without spending anything.
// Run it, then start the app with ANTHROPIC_TEST_URL=http://127.0.0.1:4010
// Keys: sk-ant-good works, sk-ant-slip gives one bad answer per step first, sk-ant-poor has no credit,
// sk-ant-rate is limited, sk-ant-stuck fails the weights step every time.
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const BRIEF = {
  summary: "Juniper Street Coffee is an independent neighborhood café selling espresso drinks, drip coffee and baked goods, with a small catering line for nearby offices. Most sales are small card payments at the counter.",
  businessModel: "restaurant", products: ["Espresso drinks", "Drip coffee", "Pastries", "Office catering"], yearsInBusiness: 6,
  industries: [
    { code: "722515", title: "Snack and Nonalcoholic Beverage Bars", confidence: 0.9 },
    { code: "722513", title: "Limited-Service Restaurants", confidence: 0.4 },
  ],
  reasoning: "The menu is mainly coffee and light snacks bought at a counter.", sources: ["https://example.com/juniper-street-coffee"],
  states: ["OH"], geography: "One location. Winter weather and nearby office attendance both move foot traffic.",
  revenue: { payer: "Walk-in consumers and a few local offices", trigger: "A sale at the counter, or a delivered catering order", structure: "Paid in full by card, settled the next business day", range: "$5 to $18 a ticket, $300 to $700 a catering order" },
  cashFlow: {
    pattern: "REGULAR", note: "Card settlements land every business day, and Monday carries the weekend.",
    components: [
      { name: "Card settlements", trigger: "Counter sales", amount: "$1,300 to $4,300 a day", timing: "Next business day", blockedBy: "Slow foot traffic or a processor hold" },
      { name: "Catering", trigger: "Delivered order", amount: "$300 to $700", timing: "Weekly", blockedBy: "A client pausing office orders" },
    ],
  },
  margin: { lowPct: 60, highPct: 70, costs: ["Coffee and dairy", "Labor", "Rent"], sustainableRemittancePct: 9, calculation: "65% gross margin less about 56% in labor, rent and other fixed costs leaves about 9% of daily revenue." },
  cycle: { lowDays: 1, highDays: 3, stages: ["Order", "Payment", "Settlement"], note: "Ingredients are bought a few days before the sale that pays for them." },
  products_mca: ["DAILY_ACH", "PROCESSOR_SPLIT"],
  macro: [
    { factor: "Green coffee prices", impact: "HIGH", mechanism: "Dearer beans shrink the margin that daily payments come out of." },
    { factor: "Minimum wage increases", impact: "MEDIUM", mechanism: "Payroll takes more of each week's deposits, so less is left on debit days." },
  ],
};
const RISKS = {
  costs: [
    { name: "Rent", sharePct: 11, rigidity: "FIXED_DATE", deferrable: "NO", collision: "The first of the month, just after month-end payroll" },
    { name: "Payroll", sharePct: 36, rigidity: "FIXED_DATE", deferrable: "NO", collision: "Every other Friday" },
    { name: "Ingredients", sharePct: 27, rigidity: "DEMAND_DRIVEN", deferrable: "PARTIALLY", collision: "Twice a week" },
  ],
  failures: [
    { name: "Second advance on falling sales", startsWith: "Sales slip and the owner fills the gap with another advance", steps: [
      { label: "REVENUE_SHOCK", what: "Daily card settlements drift down for two or three months.", signal: "Each month's card deposits are smaller than the last" },
      { label: "OBLIGATION_COLLISION", what: "A second funder's daily debit starts on top of the first.", signal: "Two funders debiting on the same day" },
      { label: "BALANCE_DEPLETION", what: "Debits take each day's settlement before suppliers are paid.", signal: "The balance falls right after each deposit" },
      { label: "NSF_EVENT", what: "A daily debit is returned unpaid.", signal: "A returned item or an NSF fee" },
    ] },
    { name: "Payroll and rent in the same week", startsWith: "A slow week lands before payday and the first of the month", steps: [
      { label: "REVENUE_SHOCK", what: "Bad weather cuts foot traffic for a week.", signal: "A week of settlements well below normal" },
      { label: "OBLIGATION_COLLISION", what: "Payroll and rent leave within a few days of each other.", signal: "Two large debits within three days" },
      { label: "BALANCE_DEPLETION", what: "The account runs near zero until Monday's settlement.", signal: "Several days close close to zero" },
      { label: "NSF_EVENT", what: "The next daily debit finds no money.", signal: "A returned debit" },
    ] },
  ],
  amplifiers: [
    { name: "Thin cash cushion", how: "With only days of cash, one slow week is enough to miss a debit.", actsOn: "FM2-S3", signal: "Low balances through the month" },
    { name: "Stacked funders", how: "Every extra funder takes a share of the same daily settlement.", actsOn: "FM1-S2", signal: "New funder names in the debits" },
  ],
  nodes: [
    ...[["FM1-S1", "Sales drift down"], ["FM1-S2", "A second daily debit starts"], ["FM1-S3", "Debits drain each settlement"], ["FM1-S4", "A debit is returned"],
      ["FM2-S1", "A slow week"], ["FM2-S2", "Payroll and rent collide"], ["FM2-S3", "Balance near zero"], ["FM2-S4", "A debit is returned"],
      ["AMP1", "Thin cash cushion"], ["AMP2", "Stacked funders"], ["REV-card-settlements", "Daily card settlements"], ["COST-payroll", "Payroll"], ["COST-rent", "Rent"]]
      .map(([code, description]) => ({ code, description })),
  ],
};
const INCLUDE = {
  survival_horizon_days: [["AMP1", "FM2-S3"], 12], near_zero_balance_exposure: [["FM2-S3", "AMP1"], 11], weighted_log_revenue_slope: [["FM1-S1"], 11],
  daily_remittance_burden_ratio: [["FM1-S2", "FM1-S3"], 11], active_funder_count: [["AMP2", "FM1-S2"], 9], new_mca_positions_count: [["FM1-S2", "AMP2"], 8],
  debt_related_nsf_rate: [["FM1-S4", "FM2-S4"], 9], worst_30d_coverage_ratio: [["FM1-S3"], 8], weekly_revenue_cv: [["FM2-S1"], 6], free_cashflow_debt_coverage_ratio: [["FM1-S3"], 6],
  post_deposit_balance_decay_speed: [["FM1-S3"], 5], fixed_cost_intensity_ratio: [["COST-payroll", "COST-rent"], 4],
};
const EXCLUDED = {
  revenue_quality: "Card settlements arrive daily here, so this moves without a sale being lost.", debt_impact: "A closer measure of the daily debits is already included.",
  inflows: "It reflects how the processor pays out, not how the café is doing.", outflows: "It describes normal café spending and would flag healthy shops too.",
  net_cashflows_balances: "Days of cash and near-zero days already cover this.",
};
const CONTEXT = `# Institutional Knowledge Context: Juniper Street Coffee

*Sources: 2 documents. Scope: bank-statement-derived metrics only. New deal.*

<!-- BEGIN PART A: FOR METRIC PICKER -->
## 1. Summary for the Metric Picker
- Days of cash on hand matters more than growth for cafés (2b).
- Failed food service deals took a second advance while sales were falling (2a).
- **Overall evidence strength for this merchant:** \`moderate\`. It rests on a food service section and three similar cases.
- **Merchant-specific evidence found:** \`some\`, 3 similar of 5 case records.

## 2. Merchant- and category-specific evidence
### 2a. Industry behavior visible in bank data
- The deals that fail take a second advance while sales are falling. *(Source: [doc:d2] sample-deal-notes.md, closing note; medium; category-specific (food service))*
### 2b. Metrics that matter more, or less, for this merchant type
| Metric concept | Inventory name | Effect | Why (as stated) | Source | Confidence | Specificity |
|---|---|---|---|---|---|---|
| Days of cash on hand | survival_horizon_days | up-weight | The number of days covered by the cash on hand matters more than month-to-month growth | [doc:d1] sample-credit-policy.md, 4.2 | high | category-specific (restaurants and cafes) |
| Top source share | top_revenue_source_share | not informative | One source holding most of the deposits is normal there and is not a warning sign | [doc:d1] sample-credit-policy.md, 4.1 | high | category-specific (restaurants and cafes) |
### 2c. Closest analogs and case evidence
3 similar of 5 case records.
- NL-1042, bakery café: approved at half the usual amount. Balance sat near zero on 9 days a month. Went bad in month four. *(Source: [doc:d2] sample-deal-notes.md, NL-1042; low; informal; category-specific (food service))*
- NL-1077, coffee shop: declined. A second funder had come in six weeks after the first and daily debits had doubled. *(Source: [doc:d2] sample-deal-notes.md, NL-1077; low; informal; merchant-specific)*

## 3. Lender-wide drivers (not tailored to this merchant)
None found.

## 4. Knock-outs and hard limits on bank-derived metrics
| Rule | Metric concept | Inventory name | Condition (exact) | Exceptions | Effect | Source | Confidence | Specificity |
|---|---|---|---|---|---|---|---|---|
| Funder limit | Active funders | active_funder_count | more than 3 active funders | none stated | not funded | [doc:d1] sample-credit-policy.md, 2.1 | high | lender-wide |
| Remittance cap | Daily remittance | daily_remittance_burden_ratio | must not exceed 12% of average daily core revenue | none stated | not funded | [doc:d1] sample-credit-policy.md, 2.2 | high | category-specific (restaurants and cafes) |

## 5. Binning guidance stated in the documents
| Metric concept | Inventory name | Cutoffs / tiers exactly as stated | Applies when | Source | Confidence | Specificity |
|---|---|---|---|---|---|---|
| Days of cash on hand | survival_horizon_days | Under 3; 3 to under 7; 7 to under 15; 15 or more | always | [doc:d1] sample-credit-policy.md, 5 | high | lender-wide |

## 6. Blind spots and candidate metrics
- Look for a new funder and a falling trend together. *(Source: [doc:d2] sample-deal-notes.md, closing note; medium; category-specific (food service))*

## 7. Rules in flux and contradictions (in-scope only)
None found.
<!-- END PART A -->

<!-- BEGIN PART B: REVIEWER NOTES (NOT FOR METRIC PICKER) -->
## B2. What was searched and not found
- No seasonality guidance for cafés.
<!-- END PART B -->`;
const nominate = (code, importance, confidence, direction, documentId, quote, rationale, bins) =>
  ({ code, importance, confidence, direction, specificity: "category-specific (food service)", rationale, documentId, quote, ...(bins && { bins }) });
const PICKS = {
  nominations: [
    nominate("survival_horizon_days", 0.3, 0.9, "HIGHER_IS_SAFER", "d1", "The number of days covered by the cash on hand matters more than month-to-month growth", "Your policy puts days of cash ahead of growth for cafés.", [
      { boundary: "< 3", score: 15, description: "Under 3 days" }, { boundary: ">= 3 AND < 7", score: 40, description: "3 to under 7 days" },
      { boundary: ">= 7 AND < 15", score: 70, description: "7 to under 15 days" }, { boundary: ">= 15", score: 95, description: "15 days or more" }]),
    nominate("new_mca_positions_count", 0.25, 0.7, "HIGHER_IS_RISKIER", "d2", "The deals that fail take a second advance while sales are falling.", "Your notes tie failed food service deals to a second advance."),
    nominate("weighted_log_revenue_slope", 0.2, 0.7, "HIGHER_IS_SAFER", "d2", "Look for a new funder and a falling trend together.", "Your notes pair falling sales with a new funder."),
    nominate("near_zero_balance_exposure", 0.15, 0.4, "HIGHER_IS_RISKIER", "d2", "Balance sat near zero on 9 days a month.", "A similar café that ran near zero went bad in month four."),
    nominate("daily_remittance_burden_ratio", 0.1, 0.8, "HIGHER_IS_RISKIER", "d1", "must not exceed 12% of average daily core revenue", "Your policy caps daily payments at a lower share for cafés."),
    nominate("revenue_hhi", 0.1, 0.5, "HIGHER_IS_RISKIER", "d1", "Concentrated revenue is a serious concern", "This quote is not in the documents, so it must be dropped."),
  ],
  gates: [
    { rule: "Funder limit", condition: "more than 3 active funders", metricCode: "active_funder_count", documentId: "d1", quote: "more than 3 active funders" },
    { rule: "Remittance cap", condition: "must not exceed 12% of average daily core revenue", metricCode: "daily_remittance_burden_ratio", documentId: "d1", quote: "must not exceed 12% of average daily core revenue" },
  ],
  exclusions: [{ code: "top_revenue_source_share", reason: "Normal for cafés", documentId: "d1", quote: "One source holding most of the deposits is normal there" }],
};
const THEMES = [
  ["Cash on hand", /survival|liquidity|coverage_of_fixed/], ["Cash left after everything", /margin|net_cashflow/], ["Days near zero", /near_zero|low_balance|negative_day|deficit/], ["Swings in the balance", /balance_trend|end_of_period/], ["Sales direction", /slope|growth|momentum|direction|carryover|retention|gap_index/],
  ["Weight of daily payments", /remittance|payback|mca_cost|intensity_score|frequency_intensity/], ["Funders stacking up", /funder|new_mca|lender_density|overlap|split_funding|net_new_debt|pct_mca|same_day_funding/],
  ["Returned payments", /nsf|overdraft|irregularity|partial_payment/], ["Room to cover payments", /coverage|shortfall|payment_stress/], ["How steady sales are", /cv$|volatil|variance|iqr|mad_|spike|persist|sign_change|hhi|source|concentration_index/],
  ["Swings in the balance", /drawdown|amplitude|recovery|balance_cv|trend|burn|decay|shock|extraction|compression/], ["Fixed costs", /expense|fixed_cost|outflow|debit|transaction|cash_withdrawal/], ["Everything else", /./],
];
const DIRECTION_SAFE = /survival|coverage|slope|recovery|horizon|decay|margin|surplus|retention|carryover|persistence|liquidity|consistency|repeat|stability/;
const BANDS = {
  active_funder_count: [["< 1", 100, "No funder is being repaid."], [">= 1 AND < 2", 80, "One funder is being repaid."], [">= 2 AND < 3", 45, "Two funders share the same daily settlement."], [">= 3", 10, "Three or more funders share the same daily settlement."]],
  new_mca_positions_count: [["< 1", 100, "No new advance in the period."], [">= 1 AND < 2", 65, "One new advance in the period."], [">= 2 AND < 3", 30, "Two new advances in the period."], [">= 3", 5, "Three or more new advances in the period."]],
  survival_horizon_days: [["< 3", 15, "Cash covers less than 3 days of spending."], [">= 3 AND < 7", 40, "Cash covers 3 to 7 days of spending."], [">= 7 AND < 15", 70, "Cash covers one to two weeks of spending."], [">= 15", 95, "Cash covers more than two weeks of spending."]],
  daily_remittance_burden_ratio: [["< 0.03", 95, "Daily payments barely touch daily sales."], [">= 0.03 AND < 0.08", 75, "Daily payments take a modest share of sales."], [">= 0.08 AND < 0.12", 50, "Daily payments are close to what a café can carry."], [">= 0.12 AND < 0.2", 25, "Daily payments take more than thin café margins allow."], [">= 0.2", 5, "Daily payments take a fifth of sales or more."]],
  weighted_log_revenue_slope: [["< -0.1", 10, "Sales are falling more than 10% a month."], [">= -0.1 AND < -0.03", 35, "Sales are slipping month after month."], [">= -0.03 AND < 0.02", 70, "Sales are about flat."], [">= 0.02", 95, "Sales are growing."]],
  near_zero_balance_exposure: [["< 0.02", 95, "The balance almost never runs near zero."], [">= 0.02 AND < 0.1", 70, "A few days a quarter close near zero."], [">= 0.1 AND < 0.25", 35, "Several days a month close near zero."], [">= 0.25", 8, "The account runs near zero much of the time."]],
  debt_related_nsf_rate: [["< 0.005", 95, "Debt payments clear."], [">= 0.005 AND < 0.02", 65, "The odd debt payment is returned."], [">= 0.02 AND < 0.06", 30, "Debt payments are returned regularly."], [">= 0.06", 5, "Debt payments often come back unpaid."]],
};
const table = (text) => JSON.parse(text.slice(text.lastIndexOf("):\n") + 3));

function reply(system, user) {
  if (system.includes("Research one merchant")) return BRIEF;
  if (system.includes("how a business like this misses a payment")) return RISKS;
  if (system.includes("Decide for every metric")) {
    const all = table(user);
    return {
      include: Object.entries(INCLUDE).map(([code, [nodes, weight]]) => ({ code, nodes, weight })),
      exclude: all.filter((m) => !INCLUDE[m.code]).map((m) => ({ code: m.code, reason: EXCLUDED[categoryOf(m.code)] })),
    };
  }
  if (system.includes("Institutional-Context Builder")) return CONTEXT;
  if (system.includes("institutional-knowledge step")) return PICKS;
  if (system.includes("Group them and keep the best")) {
    const groups = new Map();
    for (const m of table(user)) {
      const measures = THEMES.find(([, re]) => re.test(m.code))[0];
      groups.set(measures, [...(groups.get(measures) ?? []), m]);
    }
    return { clusters: [...groups].map(([measures, members]) => {
      const keeper = [...members].sort((a, b) => b.protected - a.protected || b.importancePct - a.importancePct)[0];
      return { measures, members: members.map((m) => m.code), keeper: keeper.code, why: members.length > 1 ? `${keeper.name} carries the most evidence of the group.` : "Nothing else measures this." };
    }) };
  }
  if (system.includes("Give each metric its weight")) {
    const rows = table(user);
    let left = 100 - rows.length * 4;
    const primary = new Set([...rows].sort((a, b) => b.startingPct - a.startingPct).filter((r) => r.startingPct >= 8 && (left -= 4) >= 0).map((r) => r.code));
    return { eliminated: [], metrics: rows.map((r) => {
      const main = primary.has(r.code);
      return { code: r.code, tier: main ? "PRIMARY" : "SECONDARY", weightPct: Math.max(main ? 8 : 4, Math.round(r.startingPct)),
        tierReason: main ? "It measures a step on the way to a missed payment." : "It tends to move before a missed payment, not with it.",
        weightReason: r.protected ? "Held close to the share its evidence earned." : "Set from how directly it bears on a missed payment." };
    }) };
  }
  if (system.includes("define the bands")) {
    return { metrics: table(user).map((m) => {
      if (m.fixed) return { code: m.code, bins: m.fixed.map((f) => ({ ...f, description: f.score >= 80 ? "Among the healthiest similar businesses." : f.score >= 60 ? "Better than most similar businesses." : f.score >= 40 ? "About typical for similar businesses." : f.score >= 20 ? "Weaker than most similar businesses." : "Among the weakest similar businesses." })) };
      const known = BANDS[m.code];
      if (known) return { code: m.code, bins: known.map(([boundary, score, description]) => ({ boundary, score, description })) };
      const safe = DIRECTION_SAFE.test(m.code);
      return { code: m.code, bins: [["< 0.25", 90], [">= 0.25 AND < 0.5", 65], [">= 0.5 AND < 1", 40], [">= 1", 15]].map(([boundary, score], i) => ({ boundary, score: safe ? 105 - score : score, description: ["Low for a café.", "Within the usual range for a café.", "High for a café.", "Far above the usual range for a café."][i] })) };
    }) };
  }
  throw new Error("unknown prompt");
}

let categories = {};
const categoryOf = (code) => categories[code] ?? "revenue_quality";
const slips = new Set();

export async function startFake(catalog, port = 4010, wait = 500) {
  categories = Object.fromEntries(catalog.map((m) => [m.code, m.category]));
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    const send = (status, value) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    const fail = (status, type, message) => send(status, { type: "error", error: { type, message } });
    const key = req.headers.authorization?.replace("Bearer ", "") ?? req.headers["x-api-key"];
    if (key === "sk-ant-rate") return fail(429, "rate_limit_error", "slow down");
    if (!["sk-ant-good", "sk-ant-poor", "sk-ant-slip", "sk-ant-stuck"].includes(key)) return fail(401, "authentication_error", "invalid x-api-key");
    if (req.url.startsWith("/v1/models")) return send(200, { data: [], has_more: false, first_id: null, last_id: null });
    if (key === "sk-ant-poor") return fail(400, "invalid_request_error", "Your credit balance is too low");

    const r = JSON.parse(body);
    // Settings the current models refuse.
    if ("temperature" in r || r.thinking || r.messages.at(-1).role !== "user" || !r.stream) return fail(400, "invalid_request_error", "unsupported setting");
    const first = r.messages[0].content;
    const user = typeof first === "string" ? first : first.map((b) => b.text ?? "").join("\n");
    await new Promise((done) => setTimeout(done, wait));
    const answer = reply(r.system, user);
    let text = typeof answer === "string" ? answer : JSON.stringify(answer);
    if (key === "sk-ant-slip" && r.messages.length === 1 && !slips.has(r.system)) {
      slips.add(r.system);
      text = text.slice(0, text.length / 2);
    }
    if (key === "sk-ant-stuck" && r.system.includes("Give each metric its weight")) text = "I cannot do that.";

    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const usage = { input_tokens: Math.round(body.length / 4), output_tokens: 1, server_tool_use: { web_search_requests: r.tools ? 2 : 0 } };
    event("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: r.model, content: [], stop_reason: null, stop_sequence: null, usage } });
    const blocks = r.tools ? [{ type: "text", text: "Searching {first}." }, { type: "server_tool_use", id: "s1", name: "web_search", input: {} }, { type: "text", text }] : [{ type: "text", text }];
    blocks.forEach((block, index) => {
      event("content_block_start", { index, content_block: block.type === "text" ? { type: "text", text: "" } : block });
      if (block.type === "text") event("content_block_delta", { index, delta: { type: "text_delta", text: block.text } });
      event("content_block_stop", { index });
    });
    event("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: Math.round(text.length / 4) } });
    event("message_stop", {});
    res.end();
  });
  await new Promise((ready) => server.listen(port, "127.0.0.1", ready));
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { readFileSync } = await import("node:fs");
  await startFake(JSON.parse(readFileSync(new URL("../src/data/catalog.json", import.meta.url))));
  console.log("Stand-in ready on http://127.0.0.1:4010");
}
