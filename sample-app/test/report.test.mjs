import test from "node:test";
import assert from "node:assert/strict";
import { monthlySummary, categoryTotals } from "../src/report.js";

test("monthlySummary groups entries by month and sorts descending", () => {
  const entries = [
    { date: "2024-01-15T12:00:00Z", cents: 1000 },
    { date: "2024-01-20T12:00:00Z", cents: 2000 },
    { date: "2024-02-10T12:00:00Z", cents: 500 },
  ];
  const result = monthlySummary(entries);
  assert.equal(result.length, 2);
  assert.deepEqual(result[0], { month: "2024-01", cents: 3000 });
  assert.deepEqual(result[1], { month: "2024-02", cents: 500 });
});

test("categoryTotals groups by category and sorts descending", () => {
  const entries = [
    { category: "Food", cents: 100 },
    { category: "Transport", cents: 300 },
    { category: "Food", cents: 200 },
  ];
  const result = categoryTotals(entries);
  assert.equal(result.length, 2);
  assert.deepEqual(result[0], { category: "Food", cents: 300 });
  assert.deepEqual(result[1], { category: "Transport", cents: 300 });
});

test("categoryTotals handles empty entries", () => {
  assert.deepEqual(categoryTotals([]), []);
});
