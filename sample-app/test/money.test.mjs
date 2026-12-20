import test from "node:test";
import assert from "node:assert/strict";
import { formatMoney, parseMoney } from "../src/money.js";

test("formatMoney formats positive cents", () => {
  assert.equal(formatMoney(123456, "USD"), "US$1,234.56");
});

test("formatMoney uses CAD by default", () => {
  assert.equal(formatMoney(500), "$5.00");
});

test("parseMoney handles symbols and thousands separators", () => {
  assert.equal(parseMoney("$1,234.56"), 123456);
});

test("parseMoney handles currency code prefix", () => {
  assert.equal(parseMoney("CAD 500.00"), 50000);
});

test("parseMoney handles a plain decimal string", () => {
  assert.equal(parseMoney("1234.56"), 123456);
});

test("parseMoney rejects garbage", () => {
  assert.throws(() => parseMoney("abc"));
});
