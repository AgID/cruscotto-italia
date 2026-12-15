/**
 * SEC-02: qualificazione del sottoinsieme supportato
 * degli header Content-Type e Accept.
 */

import { describe, expect, it } from "vitest";

import {
  acceptsJson,
  isJsonContentType,
} from "../../worker/src/lib/http-headers.js";

describe("SEC-02: Content-Type", () => {
  it.each([
    "application/json",
    "Application/JSON",
    " application/json ",
    "application/json;charset=utf-8",
    "application/json; charset=UTF-8",
    'application/json; charset="utf-8"',
    "application/json ; charset = utf-8",
    "application/json;\tcharset=utf-8",
  ])("accetta %j", (value) => {
    expect(isJsonContentType(value)).toBe(true);
  });

  it.each([
    null,
    "",
    "text/plain",
    "application/jsonp",
    "application/json, application/json",
    "application/json; charset=iso-8859-1",
    "application/json; charset=utf-16",
    "application/json; charset=",
    "application/json; charset",
    "application/json; charset=utf-8; charset=utf-8",
    "application/json; charset=utf-8; charset=utf-16",
    "application/json; unknown=value",
    "application/json;",
    'application/json; charset="utf-8',
  ])("rifiuta %j", (value) => {
    expect(isJsonContentType(value)).toBe(false);
  });
});

describe("SEC-02: Accept e fattori di qualita", () => {
  it.each([
    null,
    "application/json",
    "application/json;q=1",
    "application/json;q=1.000",
    "application/json;q=0.001",
    "application/json;q=0.5",
    "application/json;q=1.",
    "application/json;Q=0.5",
    "application/json; q = 0.5",
    "application/*",
    "*/*",
    "application/json, text/event-stream",
    "text/html, application/json;q=0.5",
    "application/json;q=1, application/*;q=0",
    "application/json;q=1, */*;q=0",
    "application/*;q=1, */*;q=0",
    "application/json;q=0.5, application/json;q=1",
  ])("accetta %j", (value) => {
    expect(acceptsJson(value)).toBe(true);
  });

  it.each([
    "",
    "text/html",
    "text/event-stream",
    "application/json;q=0",
    "application/json;q=0.000",
    "application/json;q=0.",
    "application/json;q=-1",
    "application/json;q=2",
    "application/json;q=1.001",
    "application/json;q=0.0001",
    "application/json;q=NaN",
    "application/json;q=Infinity",
    "application/json;q=.5",
    "application/json;q=1e0",
    'application/json;q="1"',
    "application/json;q=",
    "application/json;q",
    "application/json;q=1;q=0",
    "application/json;q=0;q=1",
    "application/json;q=0, */*;q=1",
    "*/*;q=1, application/json;q=0",
    "application/*;q=0, */*;q=1",
    "application/json;q=1, application/json;q=0",
    "application/json;q=0, application/json;q=1",
    "application/json;q=invalid, */*",
    "application/json;unknown=value",
    "application/json;",
  ])("rifiuta %j", (value) => {
    expect(acceptsJson(value)).toBe(false);
  });
});
