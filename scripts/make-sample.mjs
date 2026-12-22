// Writes public/sample-ledger.csv: four invented months at an invented café.
import { writeFileSync } from "node:fs";

let seed = 11;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const near = (mid, spread) => Math.round((mid + (rand() - 0.5) * 2 * spread) * 100) / 100;
const lines = [];
let order = 0;
const add = (date, description, amount, counterparty, code, category) => lines.push({ date, description, amount, counterparty, code, category, order: order++ });
const day = (m, d) => `2026-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const MOOD = { 8: 1.08, 9: 1.05, 10: 0.99, 11: 0.94 };

for (const month of [8, 9, 10, 11]) {
  const last = new Date(Date.UTC(2026, month, 0)).getUTCDate();
  for (let d = 1; d <= last; d++) {
    const date = day(month, d), dow = new Date(`${date}T00:00:00Z`).getUTCDay(), weekday = dow > 0 && dow < 6;
    if (weekday) {
      const card = near(dow === 1 ? 3950 : 1690, 330) * MOOD[month];
      add(date, `SQUARE INC DES:DEPOSIT ID:T3${1000 + order}`, Math.round(card * 100) / 100, "Square", "INC_SALE_OF_GOODS", "Income - Sale of Goods");
    }
    if (dow === 5) add(date, "COUNTER DEPOSIT BRANCH 114", near(620, 140), "Counter deposit", "INC_CHECK_DEPOSITS", "Income - Check Deposits");
    if (dow === 3) add(date, "ACH CREDIT LARKSPUR CO-WORKING CATERING", near(480, 90), "Larkspur Co-Working", "INC_SALE_OF_GOODS", "Income - Sale of Goods");
    if (dow === 2 || dow === 5) add(date, "BLUE HERON ROASTERS AR PAYMENT", -near(1530, 230), "Blue Heron Roasters", "EXP_COGS", "Expense - COGS");
    if (dow === 4) add(date, "GREENFIELD DAIRY COOP ACH", -near(880, 120), "Greenfield Dairy", "EXP_COGS", "Expense - COGS");
    if (dow === 5 && Math.ceil(d / 7) % 2 === 1) add(date, `GUSTO PAYROLL ${8800 + d}`, -near(9650, 420), "Gusto", "EXP_PAYROLL", "Expense - Payroll");
    if (weekday && month >= 9) add(date, "COPPERLINE CAPITAL DAILY PMT", -189, "Copperline Capital", "EXP_MCA_REPAYMENT", "Expense - MCA Repayment");
    if (weekday && (month === 11 || (month === 10 && d >= 14))) add(date, "BRIGHT QUAY ADVANCE ACH DEBIT", -146, "Bright Quay Advance", "EXP_MCA_REPAYMENT", "Expense - MCA Repayment");
  }
  add(day(month, 1), "ACH DEBIT ELM STREET PROPERTIES RENT", -5200, "Elm Street Properties", "EXP_RENT", "Expense - Rent");
  add(day(month, 9), "CITY POWER AND LIGHT", -near(940, 80), "City Power and Light", "EXP_UTILITIES", "Expense - Utilities");
  add(day(month, 12), "NORTHBANK INSURANCE PREMIUM", -418.5, "Northbank Insurance", "EXP_INSURANCE", "Expense - Insurance");
  add(day(month, 15), "SQUARE SOFTWARE SUBSCRIPTION", -139, "Square Software", "EXP_SOFTWARE_AND_SUBSCRIPTIONS", "Expense - Software and Subscriptions");
  add(day(month, 20), "STATE SALES TAX WEB PMT", -near(2350, 160), "State Sales Tax", "EXP_TAXES", "Expense - Taxes");
  add(day(month, last), "MONTHLY SERVICE CHARGE", -28, "Bank fee", "EXP_BANK_FEES", "Expense - Bank Fees");
}
add(day(8, 28), "WIRE IN COPPERLINE CAPITAL REF 0041", 18000, "Copperline Capital", "INC_LOAN_INFLOWS", "Income - Loan Inflows");
add(day(10, 13), "WIRE IN BRIGHT QUAY ADVANCE REF 7719", 12000, "Bright Quay Advance", "INC_LOAN_INFLOWS", "Income - Loan Inflows");
add(day(9, 17), "ESPRESSO MACHINE REPAIR MARCO SERVICE", -2140, "Marco Service", "EXP_REPAIRS_AND_MAINTENANCE", "Expense - Repairs and Maintenance");
add(day(10, 22), "RESTAURANT SUPPLY DEPOT", -3275.4, "Restaurant Supply Depot", "EXP_EQUIPMENT_AND_CAPEX", "Expense - Equipment & Capex");
add(day(11, 19), "OWNER TRANSFER TO SAVINGS 4471", -2500, "Owner transfer", "EXP_TRANSFERS", "Expense - Transfers");
add(day(11, 24), "NSF RETURNED ITEM FEE", -35, "Bank fee", "EXP_BANK_FEES", "Expense - Bank Fees");

lines.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
let cents = 720000, low = Infinity;
const out = ["Date,Description,Amount,Balance,Counterparty,Category,Category code"];
for (const l of lines) {
  cents += Math.round(l.amount * 100);
  low = Math.min(low, cents);
  out.push([l.date, l.description, l.amount.toFixed(2), (cents / 100).toFixed(2), l.counterparty, l.category, l.code].map((v) => (/[",]/.test(v) ? `"${v}"` : v)).join(","));
}
writeFileSync("public/sample-ledger.csv", out.join("\n") + "\n");
console.log(lines.length, "lines, ends at", cents / 100, "lowest", low / 100);
